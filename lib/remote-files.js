import { createHash, randomInt } from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import { SESSION_ID_RE } from './instance.js';
import { GUARD_BYTES, LOG_READ_MAX_BYTES, readGuard } from './log-delta.js';
import { remoteFilesDir, remoteFilesRoot } from './session-stores.js';
import { COMMAND_FAILED } from './unity-client.js';

export const TRANSFER_MAX_BYTES = 2 * 1024 * 1024;
export const WRITE_CHUNK_BYTES = 96 * 1024;
export const SCREENSHOTS_KEEP = 50;
export const REMOTE_SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
export const CODE_MARK = '// remote-files';
const LOG_KINDS = ['player', 'umm'];
export const LOG_MIRROR_NAMES = { player: 'Player.log', umm: 'Log.txt' };
const READS_SLOT = 'UnityInspector.RemoteFiles.Reads';
const READER_SLOT = 'UnityInspector.RemoteFiles.Reader';
const READ_FIELDS = 6;

// A JSON string literal is a valid C# one, once the line separators C# ends a line at are escaped
export const csString = (value) => JSON.stringify(String(value)).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

let lastPrune = 0;

export async function pruneRemoteSessions(root, keep, { idleMs = REMOTE_SESSION_IDLE_MS, nowMs = Date.now() } = {}) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const folder = path.join(root, entry.name);
    if (!entry.isDirectory() || folder === keep || !SESSION_ID_RE.test(entry.name)) continue;
    try {
      if (nowMs - (await fs.lstat(folder)).mtimeMs >= idleMs) await fs.rm(folder, { recursive: true, force: true });
    } catch {}
  }
}

// The session folder's own mtime is what the prune reads, and writes deeper down never move it
async function localFolder(...parts) {
  const root = remoteFilesRoot();
  const session = remoteFilesDir();
  const folder = path.join(session, ...parts);
  await fs.mkdir(folder, { recursive: true });
  const now = new Date();
  await fs.utimes(session, now, now).catch(() => {});
  if (Date.now() - lastPrune >= PRUNE_EVERY_MS) {
    lastPrune = Date.now();
    await pruneRemoteSessions(root, session);
  }
  return folder;
}

const header = (op, params) => `${CODE_MARK} ${op} ${JSON.stringify(params)}`;
const csStrings = (values) => `new string[] { ${values.map((value) => (value === null ? 'null' : csString(value))).join(', ')} }`;
const csLongs = (values) => `new long[] { ${values.map((value) => `${Math.trunc(value)}L`).join(', ')} }`;
const EPOCH_MS = (time) => `((${time}.Ticks - 621355968000000000L) / 10000L)`;
const MTIME_MS = (file) => EPOCH_MS(`System.IO.File.GetLastWriteTimeUtc(${file})`);
const DIR_MTIME_MS = (dir) => EPOCH_MS(`System.IO.Directory.GetLastWriteTimeUtc(${dir})`);
const JSON_TEXT = (value) => `${value}.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"")`;

function readInto(stream, into, at, count) {
  return [
    `byte[] ${into} = new byte[(int)System.Math.Max(0L, System.Math.Min(${count}, ${stream}.Length - (${at})))];`,
    `${stream}.Seek(${at}, System.IO.SeekOrigin.Begin);`,
    `int ${into}Got = 0;`,
    `while (${into}Got < ${into}.Length) { int n = ${stream}.Read(${into}, ${into}Got, ${into}.Length - ${into}Got); if (n <= 0) break; ${into}Got += n; }`,
    `if (${into}Got < ${into}.Length) { byte[] cut = new byte[${into}Got]; System.Array.Copy(${into}, cut, ${into}Got); ${into} = cut; }`,
  ];
}

const openShared = (variable, file) =>
  `using (System.IO.FileStream ${variable} = new System.IO.FileStream(${file}, System.IO.FileMode.Open, System.IO.FileAccess.Read, System.IO.FileShare.ReadWrite))`;

export const LIVE_SWEEP_SLOT = 'UnityInspector.AnimationCapture.Live';
export const leaseSeconds = (leaseMs) => `${(leaseMs / 1000).toFixed(1)}f`;

export function liveRule(token) {
  return [
    `object[] live = System.AppDomain.CurrentDomain.GetData(${csString(LIVE_SWEEP_SLOT)}) as object[];`,
    'string held = null;',
    'if (live != null && live.Length == 2 && (live[0] as UnityEngine.GameObject) != null) held = "" + live[1];',
    `if (live != null && live.Length == 3 && live[0] is string && live[2] is float && (string)live[0] != ${token}`
      + ' && (float)live[2] > UnityEngine.Time.realtimeSinceStartup) held = "" + live[1];',
  ];
}

export const leaseEntry = (token, out, seconds) => `new object[] { ${token}, ${out}, UnityEngine.Time.realtimeSinceStartup + ${seconds} }`;

export function leaseStatements(token, out, seconds) {
  return [
    ...liveRule(token),
    `bool mine = held == null || (live.Length == 2 && ("" + live[1]) == ${out});`,
    `if (mine) System.AppDomain.CurrentDomain.SetData(${csString(LIVE_SWEEP_SLOT)}, ${leaseEntry(token, out, seconds)});`,
  ];
}

const register = (id, kind, file, start, end, extra) =>
  `reads[${id}] = new object[] { ${csString(kind)}, ${file}, (long)(${start}), (long)(${end}), ${TRANSFER_MAX_BYTES}L, ${extra} };`;
const leaseValue = (lease) => (lease ? `new object[] { ${csString(lease.token)}, ${csString(lease.out)}, ${leaseSeconds(lease.leaseMs)} }` : 'null');

const renewal = (lease) => (lease ? leaseStatements(csString(lease.token), csString(lease.out), leaseSeconds(lease.leaseMs)) : []);

function readsPrelude() {
  return [
    `System.Collections.Hashtable reads = System.AppDomain.CurrentDomain.GetData(${csString(READS_SLOT)}) as System.Collections.Hashtable;`,
    `if (reads == null) { reads = new System.Collections.Hashtable(); System.AppDomain.CurrentDomain.SetData(${csString(READS_SLOT)}, reads); }`,
  ];
}

export function readCode(segments, registrations = []) {
  return [
    header('read', registrations.length > 0 ? { segments, registrations } : { segments }),
    `string[] paths = ${csStrings(segments.map((segment) => segment.path))};`,
    `long[] offsets = ${csLongs(segments.map((segment) => segment.offset))};`,
    `long[] lengths = ${csLongs(segments.map((segment) => segment.length))};`,
    'System.Text.StringBuilder json = new System.Text.StringBuilder("{");',
    'for (int i = 0; i < paths.Length; i++) {',
    '  if (i > 0) json.Append(",");',
    '  json.Append("\\"" + i + "\\":");',
    '  string encoded = null;',
    '  try {',
    `    ${openShared('file', 'paths[i]')} {`,
    ...readInto('file', 'data', 'offsets[i]', 'lengths[i]').map((line) => `      ${line}`),
    '      encoded = System.Convert.ToBase64String(data);',
    '    }',
    '  } catch (System.Exception) { encoded = null; }',
    '  json.Append(encoded == null ? "null" : "\\"" + encoded + "\\"");',
    '}',
    ...(registrations.length > 0
      ? [
        ...readsPrelude(),
        ...registrations.map(({ id, path: file, start, end, lease }) => register(Math.trunc(id), 'file', csString(file), `${Math.trunc(start)}L`, `${Math.trunc(end)}L`, leaseValue(lease))),
        ...renewal(registrations.find((registration) => registration.lease)?.lease),
      ]
      : []),
    'json.Append("}");',
    'return json.ToString();',
  ].join('\n');
}

export function statCode(paths, ids, lease = null) {
  return [
    header('stat', { paths, ids, ...(lease ? { lease } : {}) }),
    `string[] paths = ${csStrings(paths)};`,
    `int[] ids = new int[] { ${ids.map((id) => Math.trunc(id)).join(', ')} };`,
    ...readsPrelude(),
    'System.Text.StringBuilder json = new System.Text.StringBuilder("{");',
    'for (int i = 0; i < paths.Length; i++) {',
    '  if (i > 0) json.Append(",");',
    '  long length = System.IO.File.Exists(paths[i]) ? new System.IO.FileInfo(paths[i]).Length : -1L;',
    `  if (length > 0) ${register('ids[i]', 'file', 'paths[i]', '0L', 'length', leaseValue(lease))}`,
    '  json.Append("\\"" + i + "\\":" + (length >= 0 ? "" + length : "null"));',
    '}',
    ...renewal(lease),
    'json.Append("}");',
    'return json.ToString();',
  ].join('\n');
}

export function writeCode({ path: file, append, data }) {
  return [
    header('write', { path: file, append }),
    `string path = ${csString(file)};`,
    `byte[] bytes = System.Convert.FromBase64String(${csString(data)});`,
    'string folder = System.IO.Path.GetDirectoryName(path);',
    'if (!string.IsNullOrEmpty(folder)) System.IO.Directory.CreateDirectory(folder);',
    `using (System.IO.FileStream file = new System.IO.FileStream(path, System.IO.FileMode.${append ? 'Append' : 'Create'}, System.IO.FileAccess.Write, System.IO.FileShare.Read)) {`,
    '  file.Write(bytes, 0, bytes.Length);',
    '}',
    'return "" + new System.IO.FileInfo(path).Length;',
  ].join('\n');
}

export function removeDirCode(folder, { pruneParent = false } = {}) {
  return [
    header('removeDir', { path: folder, pruneParent }),
    `string path = ${csString(folder)};`,
    'string result = "absent";',
    'if (System.IO.Directory.Exists(path)) {',
    '  System.IO.Directory.Delete(path, true);',
    '  result = "removed";',
    '}',
    ...(pruneParent
      ? [
        'string parent = System.IO.Path.GetDirectoryName(path);',
        'try {',
        '  if (!string.IsNullOrEmpty(parent) && System.IO.Directory.Exists(parent) && System.IO.Directory.GetFileSystemEntries(parent).Length == 0) System.IO.Directory.Delete(parent, false);',
        '} catch (System.Exception) {}',
      ]
      : []),
    'return result;',
  ].join('\n');
}

export function listCode({ path: folder, underCache = false }) {
  const root = underCache ? `System.IO.Path.Combine(UnityEngine.Application.temporaryCachePath, ${csString(folder)})` : csString(folder);
  return [
    header('list', { path: folder, underCache }),
    `string root = ${root};`,
    `long now = ${EPOCH_MS('System.DateTime.UtcNow')};`,
    'int pid;',
    'using (System.Diagnostics.Process self = System.Diagnostics.Process.GetCurrentProcess()) { pid = self.Id; }',
    `System.Text.StringBuilder json = new System.Text.StringBuilder("{\\"root\\":\\"" + ${JSON_TEXT('root')} + "\\",\\"pid\\":" + pid + ",\\"now\\":" + now + ",\\"dirs\\":[");`,
    'bool exists = System.IO.Directory.Exists(root);',
    'string[] dirs = exists ? System.IO.Directory.GetDirectories(root) : new string[0];',
    'for (int i = 0; i < dirs.Length; i++) {',
    '  string name = System.IO.Path.GetFileName(dirs[i]);',
    '  long newest = now;',
    '  System.Text.StringBuilder runs = new System.Text.StringBuilder();',
    '  try {',
    `    newest = ${DIR_MTIME_MS('dirs[i]')};`,
    `    foreach (string top in System.IO.Directory.GetFiles(dirs[i])) newest = System.Math.Max(newest, ${MTIME_MS('top')});`,
    '    string[] subs = System.IO.Directory.GetDirectories(dirs[i]);',
    '    for (int j = 0; j < subs.Length; j++) {',
    `      long latest = ${DIR_MTIME_MS('subs[j]')};`,
    `      foreach (string inner in System.IO.Directory.GetDirectories(subs[j], "*", System.IO.SearchOption.AllDirectories)) latest = System.Math.Max(latest, ${DIR_MTIME_MS('inner')});`,
    `      foreach (string inner in System.IO.Directory.GetFiles(subs[j], "*", System.IO.SearchOption.AllDirectories)) latest = System.Math.Max(latest, ${MTIME_MS('inner')});`,
    '      newest = System.Math.Max(newest, latest);',
    `      runs.Append((j > 0 ? "," : "") + "{\\"name\\":\\"" + ${JSON_TEXT('System.IO.Path.GetFileName(subs[j])')} + "\\",\\"newest\\":" + latest + "}");`,
    '    }',
    '  } catch (System.Exception) { newest = now; }',
    `  json.Append((i > 0 ? "," : "") + "{\\"name\\":\\"" + ${JSON_TEXT('name')} + "\\",\\"newest\\":" + newest + ",\\"dirs\\":[" + runs + "]}");`,
    '}',
    'json.Append("],\\"files\\":[");',
    'string[] files = exists ? System.IO.Directory.GetFiles(root) : new string[0];',
    'for (int i = 0; i < files.Length; i++) {',
    '  string name = System.IO.Path.GetFileName(files[i]);',
    `  json.Append((i > 0 ? "," : "") + "\\"" + ${JSON_TEXT('name')} + "\\"");`,
    '}',
    'json.Append("]}");',
    'return json.ToString();',
  ].join('\n');
}

function sentinelLines() {
  return [
    'string failure = null;',
    'try {',
    '  if (System.IO.File.Exists(error)) {',
    `    ${openShared('file', 'error')} {`,
    ...readInto('file', 'data', '0L', 'file.Length').map((line) => `      ${line}`),
    '      failure = System.Convert.ToBase64String(data);',
    '    }',
    '  }',
    '} catch (System.Exception) { failure = null; }',
    `string stamp = System.IO.File.Exists(progress) ? ${MTIME_MS('progress')} + ":" + new System.IO.FileInfo(progress).Length : null;`,
    'string sentinel = "{\\"error\\":" + (failure == null ? "null" : "\\"" + failure + "\\"")',
    '  + ",\\"done\\":" + (System.IO.File.Exists(done) ? "true" : "false")',
    '  + ",\\"progress\\":" + (stamp == null ? "null" : "\\"" + stamp + "\\"") + "}";',
  ];
}

export function sentinelCode({ path: folder, done, error, progress, id }) {
  const registered = Number.isInteger(id);
  return [
    header('sentinel', { path: folder, done, error, progress, ...(registered ? { id } : {}) }),
    `string folder = ${csString(folder)};`,
    `string done = System.IO.Path.Combine(folder, ${csString(done)});`,
    `string error = System.IO.Path.Combine(folder, ${csString(error)});`,
    `string progress = System.IO.Path.Combine(folder, ${csString(progress)});`,
    ...sentinelLines(),
    ...(registered
      ? [...readsPrelude(), register(id, 'sentinel', 'folder', '0L', '-1L', `new string[] { ${csString(done)}, ${csString(error)}, ${csString(progress)} }`)]
      : []),
    'return sentinel;',
  ].join('\n');
}

function readerSource(hash) {
  const reads = `System.AppDomain.CurrentDomain.GetData(${csString(READS_SLOT)}) as System.Collections.Hashtable`;
  const list = `RemoteFileReads_${hash}`;
  const indent = (lines, depth) => lines.map((line) => `${' '.repeat(depth)}${line}`);
  return [
    `public class RemoteFileReader_${hash} : UnityEngine.MonoBehaviour`,
    '{',
    `    private static string Version { get { return ${csString(hash)}; } }`,
    `    private static System.Collections.IList Logs { get { return new ${list}(10, 0, 0, 0); } }`,
    `    private static System.Collections.IList Chunk { get { return new ${list}(0, 0, 0, 0); } }`,
    `    private static System.Collections.IList Sentinel { get { return new ${list}(1, 0, 0, 0); } }`,
    `    private static System.Collections.IList Drop { get { return new ${list}(2, 0, 0, 0); } }`,
    `    private static System.Collections.IList Log { get { return new ${list}(4, 0, 0, 0); } }`,
    `    private static System.Collections.IList Screenshot { get { return new ${list}(7, 0, 0, 0); } }`,
    '}',
    '',
    `public class ${list} : System.Collections.ArrayList`,
    '{',
    '    private readonly int op;',
    '    private readonly int a;',
    '    private readonly int b;',
    '    private readonly int c;',
    '',
    `    public ${list}(int op, int a, int b, int c)`,
    '    {',
    '        this.op = op;',
    '        this.a = a;',
    '        this.b = b;',
    '        this.c = c;',
    '    }',
    '',
    '    public override int Count { get { return int.MaxValue; } }',
    '',
    '    public override object this[int index]',
    '    {',
    '        get',
    '        {',
    '            try',
    '            {',
    `                if (op == 0) return new ${list}(3, index, 0, 0);`,
    '                if (op == 3) return ReadChunk(a, index);',
    '                if (op == 1) return ReadSentinel(index);',
    '                if (op == 2)',
    '                {',
    '                    Forget(index);',
    '                    return "dropped";',
    '                }',
    `                if (op == 4) return new ${list}(5, index, 0, 0);`,
    `                if (op == 5) return new ${list}(6, a, index, 0);`,
    `                if (op == 6) return new ${list}(9, a, b, index);`,
    '                if (op == 9) return ReadLog(a, b, c, index);',
    `                if (op == 10) return new ${list}(11, index, 0, 0);`,
    `                if (op == 11) return new ${list}(12, a, index, 0);`,
    `                if (op == 12) return new ${list}(13, a, b, index);`,
    '                if (op == 13) return ReadLogs(a, b, c, index);',
    `                if (op == 7) return new ${list}(8, index, 0, 0);`,
    '                return ReadScreenshot(a, index);',
    '            }',
    '            catch (System.Exception ex)',
    '            {',
    '                return "!" + ex.GetType().Name + ": " + ex.Message;',
    '            }',
    '        }',
    '    }',
    '',
    '    private static void Forget(int id)',
    '    {',
    `        System.Collections.Hashtable reads = ${reads};`,
    '        if (reads != null) reads.Remove(id);',
    '    }',
    '',
    '    private static object[] Entry(int id, string kind)',
    '    {',
    `        System.Collections.Hashtable reads = ${reads};`,
    '        object[] entry = reads == null ? null : reads[id] as object[];',
    `        return entry == null || entry.Length != ${READ_FIELDS} || (entry[0] as string) != kind ? null : entry;`,
    '    }',
    '',
    '    private static string ReadChunk(int id, int index)',
    '    {',
    '        object[] entry = Entry(id, "file");',
    '        if (entry == null) return "!gone";',
    '        object[] lease = entry[5] as object[];',
    '        if (lease != null)',
    '        {',
    '            string leaseToken = (string)lease[0];',
    '            string leaseOut = (string)lease[1];',
    '            float leaseSeconds = (float)lease[2];',
    ...indent(leaseStatements('leaseToken', 'leaseOut', 'leaseSeconds'), 12),
    '        }',
    '        long chunk = (long)entry[4];',
    '        long at = (long)entry[2] + index * chunk;',
    '        long end = (long)entry[3];',
    '        string result = null;',
    '        try',
    '        {',
    `            ${openShared('file', '(string)entry[1]')}`,
    '            {',
    ...indent(readInto('file', 'data', 'at', 'end >= 0 ? System.Math.Min(chunk, end - at) : chunk'), 16),
    '                result = System.Convert.ToBase64String(data);',
    '                if (end >= 0 ? at + chunk < end : data.Length == chunk) return result;',
    '            }',
    '        }',
    '        catch (System.IO.FileNotFoundException) { result = "!missing"; }',
    '        catch (System.IO.DirectoryNotFoundException) { result = "!missing"; }',
    '        Forget(id);',
    '        return result;',
    '    }',
    '',
    '    private static string ReadSentinel(int id)',
    '    {',
    '        object[] entry = Entry(id, "sentinel");',
    '        if (entry == null) return "!gone";',
    '        string folder = (string)entry[1];',
    '        string[] names = (string[])entry[5];',
    '        string done = System.IO.Path.Combine(folder, names[0]);',
    '        string error = System.IO.Path.Combine(folder, names[1]);',
    '        string progress = System.IO.Path.Combine(folder, names[2]);',
    ...indent(sentinelLines(), 8),
    '        return sentinel;',
    '    }',
    '',
    '    private static string LogPath(int kind)',
    '    {',
    '        if (kind == 1)',
    '        {',
    '            string umm = UnityModManagerNet.UnityModManager.Logger.filepath;',
    '            return umm != null && System.IO.File.Exists(umm) ? umm : null;',
    '        }',
    '        if (kind != 0) return null;',
    '        string persistent = UnityEngine.Application.persistentDataPath;',
    '        string[] candidates = new string[] {',
    '          System.IO.Path.Combine(persistent, "Player.log"),',
    '          System.IO.Path.Combine(persistent, "output_log.txt"),',
    '          System.IO.Path.Combine(UnityEngine.Application.dataPath, "output_log.txt"),',
    '          UnityEngine.Application.platform == UnityEngine.RuntimePlatform.OSXPlayer',
    '            ? System.IO.Path.Combine(System.Environment.GetEnvironmentVariable("HOME") ?? "", "Library/Logs/Unity/Player.log") : null,',
    '        };',
    '        string player = null;',
    '        long newest = 0;',
    '        foreach (string candidate in candidates)',
    '        {',
    '            if (candidate == null || !System.IO.File.Exists(candidate)) continue;',
    '            long written = System.IO.File.GetLastWriteTimeUtc(candidate).Ticks;',
    '            if (player == null || written > newest) { player = candidate; newest = written; }',
    '        }',
    '        return player;',
    '    }',
    '',
    '    private static string ReadLogs(int playerHigh, int playerLow, int ummHigh, int ummLow)',
    '    {',
    '        long[] asked = new long[] { (long)playerHigh * 1073741824L + playerLow, (long)ummHigh * 1073741824L + ummLow };',
    '        string[] kinds = new string[] { "player", "umm" };',
    `        long budget = ${TRANSFER_MAX_BYTES}L;`,
    '        System.Text.StringBuilder json = new System.Text.StringBuilder("{");',
    '        for (int i = 0; i < 2; i++)',
    '        {',
    '            if (i > 0) json.Append(",");',
    '            json.Append("\\"" + kinds[i] + "\\":");',
    '            string path = LogPath(i);',
    '            if (path == null)',
    '            {',
    '                json.Append("null");',
    '                continue;',
    '            }',
    `            long mtime = ${MTIME_MS('path')};`,
    `            ${openShared('file', 'path')}`,
    '            {',
    '                long size = file.Length;',
    `                long start = asked[i] <= size && size - asked[i] <= ${LOG_READ_MAX_BYTES + GUARD_BYTES}L ? asked[i] : System.Math.Max(0L, size - ${LOG_READ_MAX_BYTES}L);`,
    ...indent(readInto('file', 'data', 'start', 'System.Math.Min(size - start, budget)'), 16),
    '                budget -= data.Length;',
    `                long tailAt = System.Math.Max(0L, size - ${GUARD_BYTES}L);`,
    ...indent(readInto('file', 'tail', 'tailAt', 'size - tailAt'), 16),
    `                json.Append("{\\"path\\":\\"" + ${JSON_TEXT('path')} + "\\",\\"size\\":" + size + ",\\"mtime\\":" + mtime + ",\\"start\\":" + start`,
    '                    + ",\\"data\\":\\"" + System.Convert.ToBase64String(data) + "\\",\\"tail\\":\\"" + System.Convert.ToBase64String(tail) + "\\"}");',
    '            }',
    '        }',
    '        return json.Append("}").ToString();',
    '    }',
    '',
    '    private static string ReadLog(int kind, int endHigh, int endLow, int back)',
    '    {',
    '        string path = LogPath(kind);',
    '        if (path == null) return "null";',
    '        long end = (long)endHigh * 1073741824L + endLow;',
    '        long offset = end - back;',
    `        long mtime = ${MTIME_MS('path')};`,
    `        ${openShared('file', 'path')}`,
    '        {',
    ...indent(readInto('file', 'data', 'offset', `System.Math.Min(${TRANSFER_MAX_BYTES}L, (long)back)`), 12),
    `            long tailAt = System.Math.Max(0L, (long)end - ${GUARD_BYTES}L);`,
    ...indent(readInto('file', 'tail', 'tailAt', 'end - tailAt'), 12),
    `            return "{\\"path\\":\\"" + ${JSON_TEXT('path')} + "\\",\\"size\\":" + file.Length + ",\\"mtime\\":" + mtime`,
    '                + ",\\"data\\":\\"" + System.Convert.ToBase64String(data) + "\\",\\"tail\\":\\"" + System.Convert.ToBase64String(tail) + "\\"}";',
    '        }',
    '    }',
    '',
    '    private static int NameHandle(string name)',
    '    {',
    '        uint hash = 2166136261u;',
    '        for (int i = 0; i < name.Length; i++) hash = unchecked((hash ^ name[i]) * 16777619u);',
    '        return (int)(hash & 0x3FFFFFFFu);',
    '    }',
    '',
    '    private static string ReadScreenshot(int handle, int index)',
    '    {',
    '        System.Type main = typeof(ScriptContext).Assembly.GetType("Unity_Inspector_Mod.Main");',
    '        System.Reflection.FieldInfo field = main == null ? null : main.GetField("mod", System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);',
    '        UnityModManagerNet.UnityModManager.ModEntry mod = field == null ? null : field.GetValue(null) as UnityModManagerNet.UnityModManager.ModEntry;',
    '        if (mod == null) return "!the Unity Inspector Mod\'s folder could not be read";',
    '        string folder = System.IO.Path.Combine(mod.Path, "Screenshots");',
    '        if (!System.IO.Directory.Exists(folder)) return "!missing";',
    '        foreach (string shot in System.IO.Directory.GetFiles(folder))',
    '        {',
    '            string name = System.IO.Path.GetFileName(shot);',
    '            if (NameHandle(name) != handle) continue;',
    `            ${openShared('file', 'shot')}`,
    '            {',
    ...indent(readInto('file', 'data', `(long)index * ${TRANSFER_MAX_BYTES}L`, `${TRANSFER_MAX_BYTES}L`), 16),
    `                return "{\\"name\\":\\"" + ${JSON_TEXT('name')} + "\\",\\"data\\":\\"" + System.Convert.ToBase64String(data) + "\\"}";`,
    '            }',
    '        }',
    '        return "!missing";',
    '    }',
    '}',
  ].join('\n');
}

const READER_HASH = createHash('sha256').update(readerSource('@hash@')).digest('hex').slice(0, 16);
export const READER_TYPE = `RemoteFileReader_${READER_HASH}`;
const READER_PATH = '/UnityInspectorRemoteFileReader';

export function readerCode() {
  return [
    header('reader', { hash: READER_HASH }),
    readerSource(READER_HASH),
    `object[] readerSlot = System.AppDomain.CurrentDomain.GetData(${csString(READER_SLOT)}) as object[];`,
    'UnityEngine.GameObject readerHost = readerSlot != null && readerSlot.Length == 2 ? readerSlot[1] as UnityEngine.GameObject : null;',
    `if (readerHost != null && (readerSlot[0] as string) == ${csString(READER_HASH)}) return "" + readerHost.GetInstanceID();`,
    'if (readerHost != null) UnityEngine.Object.Destroy(readerHost);',
    `readerHost = new UnityEngine.GameObject(${csString(READER_PATH.slice(1))});`,
    'readerHost.tag = "Unpausable";',
    'UnityEngine.Object.DontDestroyOnLoad(readerHost);',
    `readerHost.AddComponent<${READER_TYPE}>();`,
    `System.AppDomain.CurrentDomain.SetData(${csString(READER_SLOT)}, new object[] { ${csString(READER_HASH)}, readerHost });`,
    'return "" + readerHost.GetInstanceID();',
  ].join('\n');
}

export const screenshotHandle = (name) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) hash = Math.imul((hash ^ name.charCodeAt(i)) >>> 0, 16777619) >>> 0;
  return hash & 0x3fffffff;
};

async function runCode(client, code, what) {
  let reply;
  try {
    reply = await client.sendCommand('execute_code', { code });
  } catch (err) {
    throw Object.assign(err, { unanswered: true });
  }
  if (!reply || reply.success !== true || typeof reply.result !== 'string') {
    const cause = reply?.error ?? (reply?.mainThreadAnswered === false ? "the game's main thread did not answer" : 'no result came back');
    throw Object.assign(new Error(`${what} failed in the game: ${cause}`), { unanswered: reply?.mainThreadAnswered === false });
  }
  return reply.result;
}

const newReadId = () => randomInt(0, 2 ** 31 - 1);
const READ_PROBLEMS = {
  gone: 'the game no longer held it for reading',
  missing: 'missing on the game\'s machine',
  changed: 'it changed or vanished while it was read',
};
const STALE_READER = /No GameObject or component has instanceId|not found on GameObject/;
const readers = new WeakMap();

async function inspectReader(client, params) {
  try {
    return await client.sendCommand('inspect_component', { ...params, componentType: READER_TYPE });
  } catch (err) {
    if (err.code === COMMAND_FAILED) return { success: false, error: err.message };
    throw Object.assign(err, { unanswered: true });
  }
}

async function readMember(client, memberPath, what) {
  if (!readers.has(client)) readers.set(client, new Map());
  const known = readers.get(client);
  for (let attempt = 0; ; attempt++) {
    let id = attempt > 0 ? undefined : known.get(client.tokenDigest ?? null);
    if (id === undefined) {
      const found = await inspectReader(client, { path: READER_PATH, memberPath: 'Version' });
      if (found?.success === true && Number.isInteger(found.instanceId)) {
        id = found.instanceId;
      } else {
        if (found?.mainThreadAnswered === false) {
          throw Object.assign(new Error("Finding the game's file reader failed in the game: the game's main thread did not answer"), { unanswered: true });
        }
        const text = await runCode(client, readerCode(), 'Installing the game\'s file reader');
        if (!/^-?\d+$/.test(text)) throw new Error(`Installing the game's file reader answered ${JSON.stringify(text)}`);
        id = Number(text);
      }
      // Read once the commands have connected: before that the digest can be a previous connection's
      known.set(client.tokenDigest ?? null, id);
    }
    const reply = await inspectReader(client, { instanceId: id, memberPath });
    if (reply?.success === true && typeof reply.value === 'string') return reply.value;
    if (attempt === 0 && STALE_READER.test(String(reply?.error))) continue;
    const cause = reply?.error ?? (reply?.mainThreadAnswered === false ? "the game's main thread did not answer" : 'no value came back');
    throw Object.assign(new Error(`${what} failed in the game: ${cause}`), { unanswered: reply?.mainThreadAnswered === false });
  }
}

const problemOf = (value) => READ_PROBLEMS[value.slice(1)] ?? value.slice(1);

class RemoteRead {
  constructor(client, id, gamePath) {
    Object.assign(this, { client, id, gamePath, open: true });
  }

  async chunk(index, last = false) {
    let value;
    try {
      value = await readMember(this.client, `Chunk.${this.id}.${index}`, `Reading ${this.gamePath} on the game's machine`);
    } catch (err) {
      if (err.unanswered) this.open = false;
      throw err;
    }
    if (!value.startsWith('!')) {
      if (last) this.open = false;
      return { data: Buffer.from(value, 'base64') };
    }
    if (READ_PROBLEMS[value.slice(1)]) this.open = false;
    return { problem: problemOf(value) };
  }

  async drop() {
    if (!this.open) return;
    this.open = false;
    await readMember(this.client, `Drop.${this.id}`, `Releasing ${this.gamePath} on the game's machine`).catch(() => {});
  }
}

export async function readSegments(client, segments, { registrations = [], what = 'Reading files on the game\'s machine' } = {}) {
  const held = registrations.map((registration) => ({ ...registration, id: newReadId() }));
  const reply = JSON.parse(await runCode(client, readCode(segments, held), what));
  return {
    chunks: segments.map((_, index) => {
      const value = reply[String(index)];
      return typeof value === 'string' ? Buffer.from(value, 'base64') : null;
    }),
    reads: held.map(({ id, path: gamePath }) => new RemoteRead(client, id, gamePath)),
  };
}

async function writeWhole(localPath, bytes) {
  const part = `${localPath}.part`;
  await fs.mkdir(path.dirname(localPath), { recursive: true });
  await fs.writeFile(part, bytes);
  await fs.rename(part, localPath);
}

export async function pullFiles(client, files, { lease = null } = {}) {
  const failed = [];
  const fail = (file, reason) => {
    if (!failed.some((entry) => entry.gamePath === file.gamePath)) failed.push({ gamePath: file.gamePath, reason });
  };
  if (files.length === 0) return { pulled: [], failed };

  const ids = files.map(() => newReadId());
  const sizes = JSON.parse(await runCode(client, statCode(files.map((file) => file.gamePath), ids, lease), 'Listing files on the game\'s machine'));
  const parts = files.map(() => []);
  let unanswered = null;
  for (const [index, file] of files.entries()) {
    if (unanswered) {
      fail(file, unanswered.message);
      continue;
    }
    const size = sizes[String(index)];
    if (!Number.isInteger(size)) {
      fail(file, READ_PROBLEMS.missing);
      continue;
    }
    const read = new RemoteRead(client, ids[index], file.gamePath);
    for (let offset = 0, chunk = 0; offset < size; offset += TRANSFER_MAX_BYTES, chunk++) {
      const length = Math.min(TRANSFER_MAX_BYTES, size - offset);
      let got;
      try {
        got = await read.chunk(chunk, offset + length >= size);
      } catch (err) {
        fail(file, err.message);
        if (err.unanswered) unanswered = err;
        else await read.drop();
        break;
      }
      if (got.problem !== undefined || got.data.length !== length) {
        fail(file, got.problem ?? READ_PROBLEMS.changed);
        await read.drop();
        break;
      }
      parts[index].push(got.data);
    }
  }

  const pulled = [];
  for (const [index, file] of files.entries()) {
    if (failed.some((entry) => entry.gamePath === file.gamePath)) continue;
    try {
      await writeWhole(file.localPath, Buffer.concat(parts[index]));
      pulled.push(file.localPath);
    } catch (err) {
      fail(file, `writing ${file.localPath} failed: ${err.message}`);
    }
  }
  return { pulled, failed };
}

export async function writeRemoteFile(client, gamePath, bytes) {
  let written = 0;
  do {
    const chunk = bytes.subarray(written, written + WRITE_CHUNK_BYTES);
    const length = Number(await runCode(
      client,
      writeCode({ path: gamePath, append: written > 0, data: chunk.toString('base64') }),
      `Writing ${gamePath} on the game's machine`,
    ));
    written += chunk.length;
    if (length !== written) throw new Error(`Writing ${gamePath} on the game's machine left ${length} bytes of ${written}`);
  } while (written < bytes.length);
  return written;
}

export async function removeRemoteDir(client, gamePath, { pruneParent = false } = {}) {
  return runCode(client, removeDirCode(gamePath, { pruneParent }), `Removing ${gamePath} on the game's machine`);
}

export async function listRemoteDir(client, folder, { underCache = false } = {}) {
  return JSON.parse(await runCode(client, listCode({ path: folder, underCache }), `Listing ${folder} on the game's machine`));
}

const sentinelReading = (reply) => ({ error: reply.error === null ? null : Buffer.from(reply.error, 'base64').toString('utf-8'), done: reply.done === true, progress: reply.progress });

export async function readSentinel(client, folder, names) {
  return sentinelReading(JSON.parse(await runCode(client, sentinelCode({ path: folder, ...names }), `Reading ${folder} on the game's machine`)));
}

export function remoteSentinel(client, folder, names) {
  const what = `Reading ${folder} on the game's machine`;
  let id = null;
  return {
    async read() {
      if (id === null) {
        const next = newReadId();
        const reply = JSON.parse(await runCode(client, sentinelCode({ path: folder, ...names, id: next }), what));
        id = next;
        return sentinelReading(reply);
      }
      let value;
      try {
        value = await readMember(client, `Sentinel.${id}`, what);
      } catch (err) {
        if (err.unanswered) id = null;
        else await this.drop();
        throw err;
      }
      if (value.startsWith('!')) {
        if (value === '!gone') id = null;
        else await this.drop();
        throw new Error(`${what} failed in the game: ${problemOf(value)}`);
      }
      return sentinelReading(JSON.parse(value));
    },
    async drop() {
      if (id === null) return;
      const held = id;
      id = null;
      await readMember(client, `Drop.${held}`, what).catch(() => {});
    },
  };
}

async function keepNewest(folder, keep) {
  const files = [];
  for (const name of await fs.readdir(folder)) {
    if (name.endsWith('.part')) continue;
    try {
      const stat = await fs.lstat(path.join(folder, name));
      if (stat.isFile()) files.push({ name, mtimeMs: stat.mtimeMs });
    } catch {}
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  await Promise.all(files.slice(keep).map(({ name }) => fs.rm(path.join(folder, name), { force: true })));
}

export async function pullScreenshot(client, gamePath) {
  const base = String(gamePath).split(/[\\/]/).pop();
  const name = base && base !== '.' && base !== '..' ? base : 'screenshot.png';
  try {
    const folder = await localFolder('screenshots');
    const local = path.join(folder, name);
    const parts = [];
    for (let index = 0; ; index++) {
      const value = await readMember(client, `Screenshot.${screenshotHandle(base)}.${index}`, `Reading ${gamePath} on the game's machine`);
      if (value.startsWith('!')) throw new Error(problemOf(value));
      const shot = JSON.parse(value);
      if (shot.name !== base) throw new Error(`the game's machine answered with ${shot.name} in its place`);
      const data = Buffer.from(shot.data, 'base64');
      parts.push(data);
      if (data.length < TRANSFER_MAX_BYTES) break;
    }
    await writeWhole(local, Buffer.concat(parts));
    await keepNewest(folder, SCREENSHOTS_KEEP);
    return local;
  } catch (err) {
    throw new Error(`The screenshot was taken but could not be fetched from the game's machine, where it is ${gamePath}: ${err.message}`);
  }
}

const mirrorState = new Map();
const mirrorQueues = new Map();

const endpointFolder = (endpoint) => endpoint.replace(/[^A-Za-z0-9._-]/g, '_');

export function logMirrorPaths(endpoint, dir = remoteFilesDir()) {
  const folder = path.join(dir, 'logs', endpointFolder(endpoint));
  return { player: path.join(folder, LOG_MIRROR_NAMES.player), umm: path.join(folder, LOG_MIRROR_NAMES.umm) };
}

async function mirrorRequest(mirrorPath, known) {
  const none = { known: -1, guard: Buffer.alloc(0), lastPath: null };
  if (!known) return none;
  let size;
  try {
    size = (await fs.stat(mirrorPath)).size;
  } catch {
    return none;
  }
  return { known: known.base + size, guard: await readGuard(mirrorPath, size), lastPath: known.remotePath };
}

async function rewriteInPlace(file, bytes) {
  let handle;
  try {
    handle = await fs.open(file, 'r+');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    handle = await fs.open(file, 'w');
  }
  try {
    await handle.truncate(0);
    await handle.write(bytes, 0, bytes.length, 0);
  } finally {
    await handle.close();
  }
}

const LOG_FETCH = "Fetching the game's log";
const offsetSegments = (offset) => `${Math.floor(offset / 2 ** 30)}.${offset % 2 ** 30}`;
const NO_OFFSET = `${2 ** 31 - 2}.0`;

async function syncMirrors(client, endpoint) {
  const paths = logMirrorPaths(endpoint);
  await localFolder('logs', endpointFolder(endpoint));
  const state = mirrorState.get(endpoint) ?? { player: null, umm: null, token: null };
  mirrorState.set(endpoint, state);

  let asks;
  let stats;
  let token;
  for (;;) {
    asks = {};
    for (const kind of LOG_KINDS) asks[kind] = await mirrorRequest(paths[kind], state[kind]);
    const starts = LOG_KINDS.map((kind) => {
      const { known, guard } = asks[kind];
      return known >= guard.length ? offsetSegments(known - guard.length) : NO_OFFSET;
    });
    const logs = await readMember(client, `Logs.${starts.join('.')}`, LOG_FETCH);
    // The mod rotates its token at every start; read with nothing awaited since the reply, before a next command can reconnect
    token = client.tokenDigest;
    if (logs.startsWith('!')) throw new Error(`${LOG_FETCH} failed in the game: ${problemOf(logs)}`);
    stats = JSON.parse(logs);
    if (token === state.token) break;
    state.player = null;
    state.umm = null;
    if (!LOG_KINDS.some((kind) => asks[kind].known >= 0)) break;
  }

  const fetched = {};
  for (const kind of LOG_KINDS) {
    const stat = stats[kind];
    if (!stat) continue;
    const end = stat.size;
    const shrank = new Error(
      `The remote game's log ${stat.path} shrank or was rewritten while it was being fetched, so nothing was ` +
      'read this time; the next read fetches it afresh.'
    );
    let tail = null;
    let ahead = { offset: stat.start, data: Buffer.from(stat.data, 'base64') };
    const read = async (offset) => {
      if (ahead?.offset === offset && ahead.data.length === Math.min(TRANSFER_MAX_BYTES, end - offset)) {
        const { data } = ahead;
        ahead = null;
        tail ??= Buffer.from(stat.tail, 'base64');
        return data;
      }
      const value = await readMember(client, `Log.${LOG_KINDS.indexOf(kind)}.${offsetSegments(end)}.${end - offset}`, LOG_FETCH);
      if (value.startsWith('!')) throw new Error(`${LOG_FETCH} failed in the game: ${problemOf(value)}`);
      const got = JSON.parse(value);
      const data = got === null ? null : Buffer.from(got.data, 'base64');
      const seen = got === null ? null : Buffer.from(got.tail, 'base64');
      if (got === null || got.path !== stat.path || got.size < end || data.length !== Math.min(TRANSFER_MAX_BYTES, end - offset) || (tail !== null && !seen.equals(tail))) throw shrank;
      tail ??= seen;
      return data;
    };

    let start = -1;
    let first = null;
    const { known, guard, lastPath } = asks[kind];
    if (known >= guard.length && stat.path === lastPath && known <= end && end - known <= LOG_READ_MAX_BYTES) {
      const data = await read(known - guard.length);
      if (data.subarray(0, guard.length).equals(guard)) {
        start = known;
        first = data.subarray(guard.length);
      }
    }
    const append = start >= 0;
    if (!append) {
      start = Math.max(0, end - LOG_READ_MAX_BYTES);
      tail = null;
      first = await read(start);
    }
    const parts = [first];
    for (let offset = start + first.length; offset < end; offset += TRANSFER_MAX_BYTES) parts.push(await read(offset));
    fetched[kind] = { append, start, bytes: Buffer.concat(parts) };
  }

  for (const kind of LOG_KINDS) {
    const entry = fetched[kind];
    if (!entry) {
      await fs.rm(paths[kind], { force: true });
      state[kind] = null;
      continue;
    }
    let { bytes } = entry;
    if (entry.append) {
      if (bytes.length > 0) await fs.appendFile(paths[kind], bytes);
    } else {
      let { start } = entry;
      // A window cut from a longer file starts mid-line
      if (start > 0) {
        const newline = bytes.indexOf(0x0a);
        if (newline !== -1) {
          bytes = bytes.subarray(newline + 1);
          start += newline + 1;
        }
      }
      state[kind] = null;
      await rewriteInPlace(paths[kind], bytes);
      state[kind] = { base: start, remotePath: stats[kind].path };
    }
    const mtime = new Date(stats[kind].mtime);
    await fs.utimes(paths[kind], mtime, mtime);
  }
  state.token = token;
  return paths;
}

function queued(endpoint, task) {
  const previous = mirrorQueues.get(endpoint) ?? Promise.resolve();
  const run = previous.then(task);
  const settled = run.catch(() => {});
  mirrorQueues.set(endpoint, settled);
  settled.then(() => {
    if (mirrorQueues.get(endpoint) === settled) mirrorQueues.delete(endpoint);
  });
  return run;
}

export function withLogMirrors(client, endpoint, use = async (paths) => paths) {
  return queued(endpoint, async () => use(await syncMirrors(client, endpoint)));
}

export const mirroredGame = (endpoint) => mirrorState.get(endpoint)?.token ?? null;

export function checkedLogMirrorPaths(endpoint, tokenDigest) {
  return queued(endpoint, async () => {
    const paths = logMirrorPaths(endpoint);
    if (tokenDigest === null || mirroredGame(endpoint) !== tokenDigest) {
      mirrorState.delete(endpoint);
      await Promise.all(LOG_KINDS.map((kind) => fs.rm(paths[kind], { force: true })));
    }
    return paths;
  });
}

export function removeLogMirror(endpoint) {
  return queued(endpoint, async () => {
    mirrorState.delete(endpoint);
    await fs.rm(path.dirname(logMirrorPaths(endpoint).player), { recursive: true, force: true });
  });
}
