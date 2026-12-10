import { randomBytes } from 'crypto';
import path from 'path';

import {
  CODE_MARK, READER_TYPE, TRANSFER_MAX_BYTES, listCode, readCode, readerCode, removeDirCode, screenshotHandle, sentinelCode, statCode, writeCode,
} from '../../lib/remote-files.js';
import { LOG_READ_MAX_BYTES } from '../../lib/log-delta.js';
import { answerSweepHold } from './capture-probe.js';
import { reply } from './stub-server.js';

const BUILDERS = {
  read: ({ segments, registrations }) => readCode(segments, registrations),
  stat: ({ paths, ids, lease }) => statCode(paths, ids, lease),
  write: writeCode,
  removeDir: ({ path: folder, pruneParent }) => removeDirCode(folder, { pruneParent }),
  list: listCode,
  sentinel: sentinelCode,
  reader: () => readerCode(),
};
const GUARD = 256;
const newToken = () => randomBytes(32).toString('hex');

// The game's filesystem as the stub mod sees it: each transfer's code is checked against its builder and answered as the game would,
// and so is each member read of the resident reader; `hooks[op]` runs before an answer and may change the files, and `onLease` takes each lease a read renews
export function fakeRemoteFs({
  persistentDataPath = '/game/home/.config/unity3d/Free Lives/Broforce',
  dataPath = '/game/Broforce/Broforce_Data',
  ummLog = '/game/Broforce/Broforce_Data/Managed/UnityModManager/Log.txt',
  temporaryCachePath = '/game/home/.cache/unity3d/Free Lives/Broforce',
  modPath = '/game/home/Broforce/Mods/Unity Inspector Mod',
  processId = 7310,
  machine = { files: new Map(), clock: Date.parse('2026-05-01T00:00:00Z') },
} = {}) {
  const { files } = machine;
  const remote = {
    token: newToken(),
    hello: (params) => (params.token === remote.token ? 'accept' : 'refuse'),
    relaunch() {
      remote.token = newToken();
      remote.reader = null;
      remote.reads.clear();
      return remote.token;
    },
    reader: null,
    readerIds: 0,
    reads: new Map(),
    onLease: null,
    files,
    machine,
    calls: [],
    hooks: {},
    fail: {},
    persistentDataPath,
    dataPath,
    ummLog,
    temporaryCachePath,
    modPath,
    processId,
    playerLog: path.posix.join(persistentDataPath, 'Player.log'),
    now: () => machine.clock,
    write(file, bytes, mtimeMs = (machine.clock += 1000)) {
      files.set(file, { bytes: Buffer.from(bytes), mtimeMs });
    },
    append(file, bytes) {
      const old = files.get(file)?.bytes ?? Buffer.alloc(0);
      remote.write(file, Buffer.concat([old, Buffer.from(bytes)]));
    },
    bytesOf: (file) => files.get(file)?.bytes ?? null,
    callsOf: (op) => remote.calls.filter((call) => call.op === op),
    fetchedBytes: (op) => remote.callsOf(op).reduce((sum, call) => sum + call.bytes, 0),
    record(op, params) {
      remote.hooks[op]?.(params);
      if (remote.fail[op]) throw new Error(remote.fail[op]);
      const call = { op, params, bytes: 0 };
      remote.calls.push(call);
      return call;
    },
    handle(code) {
      const first = code.slice(0, code.indexOf('\n'));
      if (!first.startsWith(`${CODE_MARK} `)) return null;
      const [, op, json] = /^\/\/ remote-files (\w+) (.*)$/.exec(first);
      const params = JSON.parse(json);
      if (op === 'write') params.data = /System\.Convert\.FromBase64String\("([A-Za-z0-9+/=]*)"\)/.exec(code)[1];
      if (BUILDERS[op](params) !== code) throw new Error(`the ${op} code differs from what its builder makes`);
      return ANSWERS[op](remote, params, remote.record(op, params));
    },
    member({ instanceId, path: objectPath, componentType, memberPath }) {
      if (componentType !== READER_TYPE) return null;
      if (objectPath !== undefined) {
        remote.record('locate', { path: objectPath });
        return remote.reader === null
          ? { refused: `GameObject not found: ${objectPath}` }
          : { success: true, memberPath, value: READER_TYPE, instanceId: remote.reader };
      }
      if (remote.reader === null || instanceId !== remote.reader) return { refused: `No GameObject or component has instanceId ${instanceId}` };
      const [member, ...indexes] = memberPath.split('.');
      let value;
      try {
        const numbers = indexes.map(Number);
        if (!numbers.every((index) => Number.isInteger(index) && index >= 0 && index < 2 ** 31 - 1)) throw new Error(`${memberPath} has a segment that is no int index`);
        value = MEMBERS[member](remote, numbers);
      } catch (err) {
        value = `!IOException: ${err.message}`;
      }
      return { success: true, memberPath, value, instanceId };
    },
  };
  return remote;
}

const slice = (bytes, offset, length) => bytes.subarray(Math.min(offset, bytes.length), Math.min(bytes.length, offset + length));

function logPath(remote, kind) {
  if (kind === 1) return remote.files.has(remote.ummLog) ? remote.ummLog : null;
  let chosen = null;
  for (const candidate of [
    path.posix.join(remote.persistentDataPath, 'Player.log'),
    path.posix.join(remote.persistentDataPath, 'output_log.txt'),
    path.posix.join(remote.dataPath, 'output_log.txt'),
  ]) {
    const file = remote.files.get(candidate);
    if (file && (!chosen || file.mtimeMs > remote.files.get(chosen).mtimeMs)) chosen = candidate;
  }
  return chosen;
}

const MEMBERS = {
  Chunk(remote, [id, index]) {
    const entry = remote.reads.get(id);
    const params = { segments: [{ path: entry?.path ?? '', offset: (entry?.start ?? 0) + index * TRANSFER_MAX_BYTES, length: 0 }], id };
    const call = remote.record('read', params);
    if (entry?.kind !== 'file') return '!gone';
    if (entry.lease) remote.onLease?.(entry.lease);
    const forget = (value) => {
      remote.reads.delete(id);
      return value;
    };
    const bytes = remote.files.get(entry.path)?.bytes;
    if (!bytes) return forget('!missing');
    const at = params.segments[0].offset;
    const data = slice(bytes, at, entry.end >= 0 ? Math.min(TRANSFER_MAX_BYTES, entry.end - at) : TRANSFER_MAX_BYTES);
    params.segments[0].length = data.length;
    call.bytes = data.length;
    const value = data.toString('base64');
    return (entry.end >= 0 ? at + TRANSFER_MAX_BYTES < entry.end : data.length === TRANSFER_MAX_BYTES) ? value : forget(value);
  },
  Sentinel(remote, [id]) {
    const entry = remote.reads.get(id);
    remote.record('sentinel', { path: entry?.path, ...entry?.names, id });
    return entry?.kind === 'sentinel' ? sentinelOf(remote, entry.path, entry.names) : '!gone';
  },
  Drop(remote, [id]) {
    remote.record('drop', { id });
    remote.reads.delete(id);
    return 'dropped';
  },
  Logs(remote, [playerHigh, playerLow, ummHigh, ummLow]) {
    const asked = [playerHigh * 2 ** 30 + playerLow, ummHigh * 2 ** 30 + ummLow];
    const call = remote.record('logSync', { starts: [] });
    let budget = TRANSFER_MAX_BYTES;
    const out = {};
    ['player', 'umm'].forEach((kind, i) => {
      const file = logPath(remote, i);
      if (!file) {
        out[kind] = null;
        return;
      }
      const { bytes, mtimeMs } = remote.files.get(file);
      const start = asked[i] <= bytes.length && bytes.length - asked[i] <= LOG_READ_MAX_BYTES + GUARD ? asked[i] : Math.max(0, bytes.length - LOG_READ_MAX_BYTES);
      const data = slice(bytes, start, Math.min(bytes.length - start, budget));
      budget -= data.length;
      call.params.starts[i] = start;
      call.bytes += data.length;
      out[kind] = {
        path: file, size: bytes.length, mtime: mtimeMs, start, data: data.toString('base64'), tail: bytes.subarray(Math.max(0, bytes.length - GUARD)).toString('base64'),
      };
    });
    return JSON.stringify(out);
  },
  Log(remote, [kind, endHigh, endLow, back]) {
    const end = endHigh * 2 ** 30 + endLow;
    const offset = end - back;
    const call = remote.record('logRead', { kind, offset, end });
    const file = logPath(remote, kind);
    if (!file) return 'null';
    const { bytes, mtimeMs } = remote.files.get(file);
    const data = slice(bytes, offset, Math.min(TRANSFER_MAX_BYTES, back));
    const tailAt = Math.max(0, end - GUARD);
    call.bytes = data.length;
    return JSON.stringify({
      path: file, size: bytes.length, mtime: mtimeMs, data: data.toString('base64'), tail: bytes.subarray(tailAt, Math.min(bytes.length, end)).toString('base64'),
    });
  },
  Screenshot(remote, [handle, index]) {
    const call = remote.record('screenshot', { handle, index });
    const folder = path.posix.join(remote.modPath, 'Screenshots');
    const file = [...remote.files.keys()].find((name) => path.posix.dirname(name) === folder && screenshotHandle(path.posix.basename(name)) === handle);
    if (!file) return '!missing';
    const data = slice(remote.files.get(file).bytes, index * TRANSFER_MAX_BYTES, TRANSFER_MAX_BYTES);
    call.bytes = data.length;
    return JSON.stringify({ name: path.posix.basename(file), data: data.toString('base64') });
  },
};

function sentinelOf(remote, folder, { done, error, progress }) {
  const at = (name) => remote.files.get(path.posix.join(folder, name));
  const failure = at(error);
  const stamp = at(progress);
  return JSON.stringify({
    error: failure ? failure.bytes.toString('base64') : null,
    done: Boolean(at(done)),
    progress: stamp ? `${stamp.mtimeMs}:${stamp.bytes.length}` : null,
  });
}

const ANSWERS = {
  read(remote, { segments, registrations = [] }, call) {
    const out = {};
    segments.forEach((segment, i) => {
      const file = remote.files.get(segment.path);
      const data = file ? slice(file.bytes, segment.offset, segment.length) : null;
      call.bytes += data?.length ?? 0;
      out[i] = data ? data.toString('base64') : null;
    });
    for (const { id, path: file, start, end, lease = null } of registrations) remote.reads.set(id, { kind: 'file', path: file, start, end, lease });
    const lease = registrations.find((registration) => registration.lease)?.lease;
    if (lease) remote.onLease?.(lease);
    return JSON.stringify(out);
  },
  stat(remote, { paths, ids, lease = null }) {
    const sizes = Object.fromEntries(paths.map((file, i) => [i, remote.files.get(file)?.bytes.length ?? null]));
    paths.forEach((file, i) => {
      if (sizes[i] > 0) remote.reads.set(ids[i], { kind: 'file', path: file, start: 0, end: sizes[i], lease });
    });
    if (lease) remote.onLease?.(lease);
    return JSON.stringify(sizes);
  },
  reader(remote) {
    remote.reader ??= 9000 + ++remote.readerIds;
    return String(remote.reader);
  },
  write(remote, { path: file, append, data }, call) {
    const bytes = Buffer.from(data, 'base64');
    call.bytes = bytes.length;
    if (append) remote.append(file, bytes);
    else remote.write(file, bytes);
    return String(remote.files.get(file).bytes.length);
  },
  removeDir(remote, { path: folder }) {
    const under = [...remote.files.keys()].filter((file) => file.startsWith(`${folder}/`));
    for (const file of under) remote.files.delete(file);
    return under.length > 0 ? 'removed' : 'absent';
  },
  list(remote, { path: folder, underCache }) {
    const root = underCache ? path.posix.join(remote.temporaryCachePath, folder) : folder;
    const dirs = new Map();
    const files = [];
    for (const [file, { mtimeMs }] of remote.files) {
      if (!file.startsWith(`${root}/`)) continue;
      const [first, second, ...rest] = file.slice(root.length + 1).split('/');
      if (second === undefined) {
        files.push(first);
        continue;
      }
      const dir = dirs.get(first) ?? { name: first, newest: mtimeMs, runs: new Map() };
      dir.newest = Math.max(dir.newest, mtimeMs);
      if (rest.length > 0) dir.runs.set(second, Math.max(dir.runs.get(second) ?? mtimeMs, mtimeMs));
      dirs.set(first, dir);
    }
    return JSON.stringify({
      root,
      pid: remote.processId,
      now: remote.now(),
      dirs: [...dirs.values()].map(({ name, newest, runs }) => ({ name, newest, dirs: [...runs].map(([run, latest]) => ({ name: run, newest: latest })) })),
      files,
    });
  },
  sentinel(remote, { path: folder, done, error, progress, id }) {
    if (id !== undefined) remote.reads.set(id, { kind: 'sentinel', path: folder, names: { done, error, progress } });
    return sentinelOf(remote, folder, { done, error, progress });
  },
};

// A stub-server handler answering execute_code from the fake filesystem, and every other command through `others`
export function remoteFsHandler(remote, others = {}) {
  return async (request, socket) => {
    if (!others.lockstep && answerSweepHold(request, socket)) return;
    if (request.method === 'inspect_component') {
      const answer = remote.member(request.params);
      // The mod answers a caller's error as a failed response, not a result
      if (answer?.refused) return socket.write(`${JSON.stringify({ id: request.id, success: false, error: answer.refused })}\n`);
      if (answer !== null) return reply(socket, request.id, answer);
    }
    if (request.method === 'execute_code') {
      let result;
      try {
        result = remote.handle(request.params.code);
      } catch (err) {
        return reply(socket, request.id, { success: false, error: err.message });
      }
      if (result !== null) return reply(socket, request.id, { success: true, resultSet: true, result });
    }
    const answer = others[request.method];
    if (typeof answer === 'function') return answer(request, socket);
    return reply(socket, request.id, answer ?? {});
  };
}
