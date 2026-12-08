import { createHash, randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { tokenizeCommand } from '../command-line.js';
import { compareCheck } from '../compare.js';
import { judgeExpect } from '../compare/expect.js';
import { startGameServer } from '../game-server.js';
import { classSource } from '../script-include.js';
import { failureLine } from '../script-library.js';
import { STALE_CODE_NOTICE_START } from '../stale-code.js';
import { accountLaunch, knownLinesFiles, loadKnownLines } from './accounting.js';
import { serverCheckout } from './code-copy.js';
import { copyLaunchArchive } from './archive.js';
import { resolveBuilds, writeBuildSet } from './builds.js';
import { LOG_NAMES } from './format/archive.js';
import { playSides } from './format/check-file.js';
import { validateKeptBuild } from './format/kept-build.js';
import { validateReceipt } from './format/receipt.js';
import { validatePlay } from './format/results.js';
import { isPlainObject } from './format/shape.js';
import { judgeIdentity } from './identity.js';
import { readIssues } from './issues.js';
import { leftovers } from './leftovers.js';
import { writePlayScript } from './play-script.js';
import { countedTry, writeRunFile } from './run-file.js';
import { sha256File, tryOutputs } from './try-files.js';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const GAME_GONE = /Game process died|game likely crashed|Game is not running/;
const IDENTITY_RANK = { ok: 0, unknown: 1, mismatch: 2 };
const STOPPED_STATES = new Set(['cap-reached', 'no-process', 'stopped']);
const CAP_PAUSE_MS = 60000;
const PENDING_ASKS = 3;
const PENDING_ASK_MARGIN_MS = 1000;
const REFRESH_SLOTS = 2 ** 22;
const TABLE_SLOTS_MIN = 2 ** 16;
const TABLE_SLOTS_MAX = 2 ** 29;
const LOG_LINES_KEPT = 5;
const FILES_NAMED = 3;
export const SCAN_MARK = '// check runner object-table read';
// Fixed addresses of the one Linux build (non-PIE) whose build id this checks; reading an unmapped address crashes the game, so every range is checked against /proc/self/maps first
export const SCAN_CODE = [
  SCAN_MARK,
  'string tableMaps;',
  'try { tableMaps = System.IO.File.ReadAllText("/proc/self/maps"); } catch (System.Exception tableError) { return "unreadable /proc/self/maps: " + tableError.Message; }',
  'System.Collections.Generic.List<ulong[]> tableRanges = new System.Collections.Generic.List<ulong[]>();',
  'foreach (string line in tableMaps.Split(\'\\n\')) {',
  '  string[] fields = line.Split(\' \');',
  '  if (fields.Length < 2 || fields[1].Length < 1 || fields[1][0] != \'r\') continue;',
  '  string[] bounds = fields[0].Split(\'-\');',
  '  if (bounds.Length == 2) tableRanges.Add(new ulong[] { System.Convert.ToUInt64(bounds[0], 16), System.Convert.ToUInt64(bounds[1], 16) });',
  '}',
  'System.Func<ulong, ulong, bool> tableReadable = (at, length) => {',
  '  if (at + length < at) return false;',
  '  foreach (ulong[] range in tableRanges) if (at >= range[0] && at + length <= range[1]) return true;',
  '  return false;',
  '};',
  'if (!tableReadable(0x4002bcUL, 20UL)) return "unreadable another game binary (build id unmapped)";',
  'System.Text.StringBuilder tableBuildId = new System.Text.StringBuilder();',
  'for (int i = 0; i < 20; i++) tableBuildId.Append(System.Runtime.InteropServices.Marshal.ReadByte(new System.IntPtr(0x4002bcL + i)).ToString("x2"));',
  'if (tableBuildId.ToString() != "01301665574134862e392ff04ba781dbbb849100") return "unreadable another game binary (build id " + tableBuildId + ")";',
  'if (!tableReadable(0x24e1fd0UL, 8UL)) return "unreadable the table pointer at 0x24e1fd0";',
  'long tableHeader = System.Runtime.InteropServices.Marshal.ReadInt64(new System.IntPtr(0x24e1fd0L));',
  'if (!tableReadable((ulong)tableHeader, 20UL)) return "unreadable the table header at 0x" + tableHeader.ToString("x");',
  'System.IntPtr tableAt = new System.IntPtr(tableHeader);',
  'return "table " + (uint)System.Runtime.InteropServices.Marshal.ReadInt32(tableAt, 8) + " " + (uint)System.Runtime.InteropServices.Marshal.ReadInt32(tableAt, 12) + " " + (uint)System.Runtime.InteropServices.Marshal.ReadInt32(tableAt, 16);',
].join('\n');

const log = (line) => {
  try { process.stderr.write(`${line}\n`); } catch {}
};

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.part`, `${JSON.stringify(value, null, 2)}\n`);
  await fs.rename(`${file}.part`, file);
}

const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));

const slashed = (name) => name.split(path.sep).join('/');

const replyError = (reply, what) => {
  if (reply?.success === false || typeof reply?.error === 'string') return reply.error ?? `${what} failed`;
  if (reply?.mainThreadAnswered === false) return "the game's main thread did not answer";
  return null;
};

export async function runChecks({ checks, values, argv, out, server = serverCheckout() }) {
  const run = {
    runId: randomUUID(),
    startedAt: new Date(),
    canceled: null,
    summarized: false,
    earlySummary: null,
    failure: null,
    stopped: null,
    stoppedExit: null,
    stale: null,
    launches: [],
    nextLaunch: 1,
    capWaitMs: 0,
    recoveries: [],
    timing: { buildMs: 0, launchMs: 0, pickMs: 0 },
    picks: 0,
    tries: 0,
    tryMs: new Map(),
  };
  const only = values.only === undefined ? null : new Set(values.only.split(','));
  const defaultTries = values.tries === undefined ? 1 : Number(values.tries);
  const capWaitMs = (values['cap-wait'] === undefined ? 30 : Number(values['cap-wait'])) * 60000;
  const labels = Object.fromEntries((values.label ?? []).map((label) => [label.slice(0, label.indexOf('=')), label.slice(label.indexOf('=') + 1)]));
  const activeCalls = new Set();
  const stopping = () => run.canceled ?? run.failure ?? run.stopped ?? run.stale;
  const stopReason = () => (run.canceled ? `${run.canceled} arrived` : run.stale ? 'a server ran stale code' : run.failure ? 'the runner failed' : run.stopped ?? 'the run stopped');
  const accounts = { knownLines: new Map(), issues: new Map(), launches: [], unread: [] };
  const failures = [];
  const judge = async (owner, point, handler) => {
    try {
      const value = (await handler()) ?? {};
      if (value.ok === false) failures.push({ owner, point, reason: value.reason ?? null });
      return value;
    } catch (err) {
      failures.push({ owner, point, reason: `threw: ${err.message}` });
      return {};
    }
  };

  const wakers = new Set();
  const pickers = new Set();
  const changed = () => {
    for (const picker of [...pickers]) picker();
  };
  const wake = () => {
    for (const waker of [...wakers]) waker();
    changed();
  };
  const halt = (why) => {
    for (const active of activeCalls) {
      if (!active.cancellable || active.canceledBy) continue;
      active.canceledBy = why;
      active.sent.cancel(`${why} at the check run`);
    }
    wake();
  };

  const instances = [];

  const summaryOf = ({ compare, afterSummary, early = false }) => {
    const rows = checks.flatMap((check) => check.rows).map((row) => (!early ? row
      : row.inFlight ? { ...row, status: 'canceled', signature: 'canceled' }
        : row.status === 'pending' ? { ...row, status: 'not run', reason: stopReason() } : row));
    const expected = {
      held: rows.reduce((sum, row) => sum + row.expected.held, 0),
      failed: rows.reduce((sum, row) => sum + row.expected.failed, 0),
    };
    const sides = {};
    for (const side of [...new Set(checks.flatMap((check) => check.sides))]) {
      const named = new Set(rows.filter((row) => row.side === side).flatMap((row) => row.launches));
      const launches = [...run.launches].sort((a, b) => a.n - b.n).filter((record) => record.side === side || named.has(record.n) || record.ended.includes(side));
      const gamed = launches.filter((record) => record.ranGame || record.identity !== 'unknown');
      const worst = gamed.reduce((found, record) => (IDENTITY_RANK[record.identity] > IDENTITY_RANK[found] ? record.identity : found), gamed.length > 0 ? 'ok' : 'unknown');
      sides[side] = { label: labels[side] ?? side, launches: launches.map((record) => record.n), identity: worst in IDENTITY_RANK ? worst : 'unknown' };
    }
    return {
      runId: run.runId,
      status: 'failed',
      exit: EXIT_FAILED,
      checks: checks.map((check) => ({ id: check.id, file: check.file, sha256: check.sha256 ?? null })),
      server,
      argv,
      startedAt: run.startedAt.toISOString(),
      endedAt: null,
      instances: instances.map((instance) => ({ slot: instance.slot, id: instance.id, endedAt: instance.endedAt?.toISOString() ?? null })),
      sides,
      plays: rows.map(({ check, play, side, take, status, expected: counts, tries, signature, reason }) => ({ check, play, side, take, status, expected: counts, tries, signature, reason })),
      expected,
      recoveries: run.recoveries,
      timing: run.timing,
      counts: {
        plays: new Set(rows.map((row) => `${row.check}/${row.play}`)).size,
        takes: rows.filter((row) => row.tries > 0).length,
        notRun: rows.filter((row) => row.status === 'not run').length,
        tries: run.tries,
        launches: run.launches.length,
        switches: run.launches.filter((record) => record.reason === 'switch').length,
        recoveries: run.launches.filter((record) => record.reason === 'recover').length,
        refreshes: run.launches.filter((record) => record.reason === 'refresh').length,
        picks: run.picks,
        capWaitMs: run.capWaitMs,
      },
      compare,
      accounting: null,
      leftovers: null,
      ...afterSummary,
    };
  };

  const onSignal = (signal) => {
    if (run.canceled || run.summarized) return;
    run.canceled = signal;
    log(`${signal} arrived: canceling the running calls and ending the run`);
    // A kill of every process of the run can follow the signal by seconds
    run.earlySummary = (async () => {
      try {
        await writeJson(path.join(out, 'summary.json'), { ...summaryOf({ compare: null, afterSummary: {}, early: true }), status: 'canceled', exit: EXIT_FAILED });
      } catch (err) {
        log(`Writing the summary at ${signal} failed: ${err.message}`);
      }
    })();
    halt(`${signal} arrived`);
    for (const instance of instances) {
      if (!instance.launched && !instance.unstopped && !instance.launching) continue;
      instance.stoppedAtSignal = callTool(instance, 'stop_game', {}, { cancellable: false }).then(
        ({ reply }) => { if (reply.success === false) log(`stop_game on instance ${instance.id} at ${signal}: ${reply.message ?? reply.error ?? 'stop_game failed'}`); },
        (err) => log(`stop_game on instance ${instance.id} at ${signal}: ${err.message}`),
      );
    }
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);

  const fail = (err) => {
    run.failure ??= err.stack ?? err.message;
    log(`The check run failed: ${err.stack ?? err.message}`);
    halt('the runner failed');
  };

  const callTool = async (instance, tool, args, { cancellable = true } = {}) => {
    if (cancellable && (run.canceled || run.stale)) return { canceled: run.canceled ? `${run.canceled} arrived` : 'a stale-code notice arrived', refused: true };
    const active = { sent: instance.server.request('tools/call', { name: tool, arguments: args }), cancellable, canceledBy: null };
    activeCalls.add(active);
    const message = await active.sent.answered;
    activeCalls.delete(active);
    if (message === null) {
      if (active.canceledBy) return { canceled: active.canceledBy };
      throw new Error(`The server of instance ${instance.id} ended before it answered ${tool}`);
    }
    if (message.error) throw new Error(`${tool} on instance ${instance.id}: ${message.error.message ?? JSON.stringify(message.error)}`);
    const [text = '', ...notices] = (message.result?.content ?? []).filter((item) => item?.type === 'text').map((item) => item.text);
    let reply = null;
    try {
      reply = JSON.parse(text);
    } catch {}
    if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) reply = { success: false, error: text.replace(/^Error: /, '') || 'the reply was empty' };
    for (const notice of notices) {
      log(`instance ${instance.id}: ${notice}`);
      if (notice.startsWith(STALE_CODE_NOTICE_START)) {
        run.stale ??= notice;
        wake();
      }
    }
    if (GAME_GONE.test(String(reply.error ?? reply.message ?? ''))) instance.gone = true;
    return { reply };
  };

  const callReply = async (instance, tool, args, { cancellable = true } = {}) => {
    const answer = await callTool(instance, tool, args, { cancellable });
    if (answer.canceled) throw new Error(`${tool} was canceled: ${answer.canceled}`);
    return answer.reply;
  };

  const beforeStop = (instance, { cancellable = true } = {}) => judge('launch-accounting', 'beforeStop', async () => {
    const stash = `${instance.id}\u0000${instance.launched.n}`;
    const read = instance.gone
      ? { issues: null, note: 'the game was gone before the Issues read', ok: true }
      : await readIssues((code) => callReply(instance, 'execute_code', { code }, { cancellable }));
    accounts.issues.set(stash, read);
  });

  const afterStop = (instance, launched) => judge('launch-accounting', 'afterStop', async () => {
    const { dir, host } = instance;
    const stash = `${instance.id}\u0000${launched.n}`;
    const read = accounts.issues.get(stash) ?? { issues: null, note: 'no Issues read was made before this launch ended', ok: true };
    accounts.issues.delete(stash);

    const { n, folder, seq } = launched;
    if (seq === null && !launched.ok) return undefined;

    let logs = Object.fromEntries(LOG_NAMES.map((name) => [name, 'missing']));
    let texts = null;
    if (seq !== null) {
      ({ logs } = await copyLaunchArchive({
        instanceDir: dir,
        seq,
        destDir: path.join(folder, 'logs'),
        resultsRoot: out,
        placed: host !== os.hostname(),
      }));
      texts = {};
      for (const name of LOG_NAMES) texts[name] = logs[name] === 'missing' ? null : await fs.readFile(path.join(out, logs[name].path), 'utf-8');
    }
    // The Windows player writes no Player.log, and no output a launcher sees
    if (launched.platform === 'WindowsPlayer') {
      for (const name of ['player', 'output']) if (logs[name] === 'missing') logs[name] = 'absent';
    }

    const checksDir = path.join(out, 'checks');
    const names = await fs.readdir(checksDir, { recursive: true }).catch((err) => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    const tries = [];
    for (const name of names) {
      if (!/^[^/]+\/plays\/[^/]+\/[^/]+\/take\d+\/try\d+\/play\.json$/.test(slashed(name))) continue;
      const tried = JSON.parse(await fs.readFile(path.join(checksDir, name), 'utf-8'));
      if (tried.launch === n && tried.check !== launched.check.id) tries.push(tried);
    }
    tries.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const taken = new Set();
    const knownLines = [];
    for (const one of [launched.check, ...new Set(tries.map((tried) => checks.find((check) => check.id === tried.check)))]) {
      const fresh = accounts.knownLines.get(one.file).filter((line) => !taken.has(line.file));
      for (const line of fresh) taken.add(line.file);
      knownLines.push(...fresh);
    }
    const accounting = accountLaunch({
      launch: n, logs, texts, issues: read.issues, issuesNote: read.note, knownLines,
    });
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'accounting.json'), `${JSON.stringify(accounting, null, 2)}\n`);
    accounts.launches.push(accounting);
    if (!read.ok) accounts.unread.push(n);

    const missing = LOG_NAMES.filter((name) => accounting.logs[name] === 'missing');
    const counts = [
      accounting.newCount > 0 ? `${accounting.newCount} new log ${accounting.newCount === 1 ? 'entry or Issue' : 'entries or Issues'}` : null,
      missing.length > 0 ? `${missing.length} missing ${missing.length === 1 ? 'log' : 'logs'} (${missing.join(', ')})` : null,
    ].filter(Boolean);
    const reasons = [
      counts.length > 0 ? `launch ${n} has ${counts.join(' and ')}` : null,
      read.ok ? null : `launch ${n}'s Issues list was not read: ${read.note}`,
    ].filter(Boolean);
    return reasons.length === 0 ? undefined : { ok: false, reason: reasons.join('; ') };
  });

  const stopUnstopped = async (instance, { atEnd = false } = {}) => {
    const answer = await callTool(instance, 'stop_game', {}, { cancellable: !atEnd });
    const failed = answer.reply === undefined ? `stop_game was canceled: ${answer.canceled}`
      : answer.reply.success === false ? String(answer.reply.message ?? answer.reply.error ?? 'stop_game failed') : null;
    if (failed !== null && !atEnd) return failed;
    const launches = instance.unstopped;
    instance.unstopped = null;
    for (const launched of launches) await afterStop(instance, launched);
    return failed;
  };

  const stopFailure = (answer, failed) => (answer.reply === undefined ? `stop_game was canceled: ${answer.canceled}` : failed(answer.reply) ? String(answer.reply.message ?? answer.reply.error ?? 'stop_game failed') : null);

  const stopInstance = async (instance, { atEnd = false } = {}) => {
    const cancellable = !atEnd;
    await instance.stoppedAtSignal;
    if (instance.launched) {
      if (!instance.launched.canceled && !instance.launched.beforeStopped && !instance.stoppedAtSignal) {
        await beforeStop(instance, { cancellable });
        instance.launched.beforeStopped = true;
      }
      const failed = stopFailure(await callTool(instance, 'stop_game', {}, { cancellable }), (reply) => reply.success === false);
      if (failed !== null) {
        if (!atEnd) return failed;
        log(`stop_game on instance ${instance.id}: ${failed}`);
      }
      const launched = instance.launched;
      instance.launched = null;
      await afterStop(instance, launched);
    }
    if (instance.unstopped) {
      const failed = await stopUnstopped(instance, { atEnd });
      if (failed !== null) {
        if (!atEnd) return failed;
        log(`stop_game on instance ${instance.id}: ${failed}`);
      }
    }
    return null;
  };

  const removeInstance = async (instance, { atEnd = false } = {}) => {
    const stopped = await stopInstance(instance, { atEnd });
    if (stopped !== null) return stopped;
    const failed = stopFailure(await callTool(instance, 'stop_game', { remove: true }, { cancellable: !atEnd }), (reply) => reply.success === false || reply.removed !== true);
    if (failed !== null) {
      if (!atEnd) return failed;
      log(`stop_game { remove: true } on instance ${instance.id}: ${failed}`);
      return failed;
    }
    instance.words = null;
    instance.lastSeq = null;
    return null;
  };

  const launch = async (instance, queue, reason) => {
    const { check, side, comp } = queue;
    if (instance.unstopped) {
      if (stopping()) return { n: null, error: null };
      const failed = await stopUnstopped(instance);
      if (failed !== null) {
        log(`instance ${instance.id}'s game may still run and could not be stopped: ${failed}`);
        return { n: null, error: stopping() ? null : `the game of an earlier failed launch could not be stopped: ${failed}` };
      }
    }
    const previous = instance.launched;
    if (previous && !previous.beforeStopped) {
      await beforeStop(instance);
      previous.beforeStopped = true;
    }
    if (stopping()) return { n: null, error: null };
    const n = run.nextLaunch++;
    const folder = path.join(out, 'launches', String(n));
    const startedAt = new Date();
    log(`launch ${n}: ${reason} launch of instance ${instance.id} for ${comp.name}`);
    const call = async (args) => {
      const at = Date.now();
      const given = await callTool(instance, 'launch_game', args);
      if (!given.refused) run.timing.launchMs += Date.now() - at;
      return given;
    };
    const outcome = (given) => {
      const reply = given.reply ?? { success: false, message: `canceled: ${given.canceled}` };
      const ok = reply.success === true;
      const unnumbered = !Number.isSafeInteger(reply.instance?.seq);
      const mayRun = !ok && given.canceled === undefined && !STOPPED_STATES.has(reply.state) && !(reply.state === 'launcher-failed' && unnumbered);
      return { reply, ok, mayRun };
    };
    let answer = await call(reason === 'first' ? { launchArgs: comp.launchArgs } : { restart: true, launchArgs: comp.launchArgs });
    if (answer.refused) return { n: null, error: null };
    let answeredAt = Date.now();
    await fs.mkdir(folder, { recursive: true });
    const record = { n, side, reason, identity: 'unknown', ended: [] };
    run.launches.push(record);
    instance.words ??= comp.words;
    let { reply, ok, mayRun } = outcome(answer);
    instance.launched = null;
    const heldPrevious = previous && mayRun ? previous : null;
    if (previous && !mayRun) await afterStop(instance, previous);

    const capWaits = [];
    let capDeadline = null;
    let capOut = false;
    while (reply.state === 'cap-reached' && !stopping()) {
      capDeadline ??= Date.now() + capWaitMs;
      if (Date.now() + CAP_PAUSE_MS > capDeadline) {
        log(`launch ${n}: the launcher was still at its cap when --cap-wait ran out`);
        capOut = true;
        break;
      }
      log(`launch ${n}: the launcher is at its cap; launching again in ${CAP_PAUSE_MS / 1000}s`);
      const at = new Date();
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wakers.delete(done);
          resolve();
        };
        const timer = setTimeout(done, CAP_PAUSE_MS);
        wakers.add(done);
      });
      const waited = Date.now() - at.getTime();
      capWaits.push({ at: at.toISOString(), ms: waited });
      run.capWaitMs += waited;
      if (stopping()) break;
      const again = await call({ launchArgs: comp.launchArgs });
      if (again.refused) break;
      answeredAt = Date.now();
      answer = again;
      ({ reply, ok, mayRun } = outcome(answer));
    }
    const ms = answeredAt - startedAt.getTime();
    const error = ok ? null : String(reply.message ?? reply.error ?? 'the launch failed');

    let seq = Number.isSafeInteger(reply.instance?.seq) ? reply.instance.seq : null;
    if (seq === null && !ok) {
      let archived = [];
      try {
        archived = readdirSync(path.join(instance.dir, 'launches')).filter((name) => /^\d+$/.test(name)).map(Number);
      } catch {}
      const top = Math.max(-1, ...archived);
      if (top >= 0 && (instance.lastSeq === null || top > instance.lastSeq)) seq = top;
    }
    if (seq !== null) instance.lastSeq = seq;
    const listedHost = (given) => {
      const entry = Array.isArray(given?.runningInstances) ? given.runningInstances.find((one) => one?.id === instance.id) : undefined;
      if (isPlainObject(entry)) return typeof entry.host === 'string' && entry.host !== '' ? entry.host : os.hostname();
      return typeof given?.instance?.host === 'string' && given.instance.host !== '' ? given.instance.host : null;
    };
    const host = listedHost(reply) ?? listedHost((await callTool(instance, 'game_state', { detail: true })).reply);
    if (host !== null) {
      instance.host = host;
      instance.placed = true;
    }
    if (ok) instance.gone = false;
    const launched = { n, folder, seq, ok, error, check, side, key: comp.key, canceled: answer.canceled !== undefined };
    const file = path.join(folder, 'launch.json');
    const written = {
      launch: n,
      instance: { slot: instance.slot, id: instance.id },
      side,
      composition: comp.name,
      reason,
      host: instance.host,
      launchArgs: comp.launchArgs,
      buildSet: comp.buildSet,
      seq,
      startedAt: startedAt.toISOString(),
      readyAt: ok ? new Date(startedAt.getTime() + ms).toISOString() : null,
      ms,
      capWaits,
      identity: 'unknown',
      scans: [],
      error,
    };
    await writeJson(file, written);
    Object.assign(launched, { file, written, played: false });
    if (ok || launched.canceled) instance.launched = launched;
    if (!ok) log(`launch ${n} failed: ${error}`);

    const after = await judge('loaded-builds', 'afterLaunch', async () => {
      let receipt = null;
      try {
        const composed = path.join(instance.dir, 'composed');
        const text = await fs.readFile(composed, 'utf8');
        const problems = validateReceipt(text);
        if (problems.length > 0) throw new Error(`${composed}: ${problems.join('; ')}`);
        const [header, ...receiptEntries] = text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
        if (seq == null) {
          receipt = { error: `the launch printed no launch number, and the receipt is from launch ${header.launch}` };
        } else if (header.launch !== seq) {
          receipt = { error: `the receipt is from launch ${header.launch}, not this launch's ${seq}` };
        } else {
          receipt = { header, entries: receiptEntries };
          await fs.writeFile(path.join(folder, 'receipt.jsonl'), text);
        }
      } catch (err) {
        if (err.code !== 'ENOENT') receipt = { error: err.message };
      }

      let result;
      if (ok === false) {
        result = judgeIdentity({ launch: n, failedOutput: String(error ?? ''), receipt });
      } else {
        const records = new Map();
        for (const { record: kept } of receipt?.entries ?? []) {
          if (kept == null || records.has(kept)) continue;
          try {
            const parsed = JSON.parse(await fs.readFile(kept, 'utf8'));
            const problems = validateKeptBuild(parsed);
            records.set(kept, problems.length > 0 ? { error: problems.join('; ') } : parsed);
          } catch (err) {
            records.set(kept, { error: err.message });
          }
        }

        const folderHashes = {};
        const manifests = {};
        for (const entry of comp.entries) {
          if (entry.mask === true || typeof entry.folder !== 'string') continue;
          if (entry.record == null && !entry.into.startsWith('Config/') && !(entry.folder in folderHashes)) {
            try {
              const hashes = {};
              for (const name of (await fs.readdir(entry.folder, { recursive: true })).sort()) {
                if (!/\.dll$/i.test(name)) continue;
                const dllFile = path.join(entry.folder, name);
                if (!(await fs.stat(dllFile)).isFile()) continue;
                hashes[slashed(name)] = createHash('sha256').update(await fs.readFile(dllFile)).digest('hex');
              }
              folderHashes[entry.folder] = hashes;
            } catch (err) {
              folderHashes[entry.folder] = { error: err.message };
            }
          }
          if (entry.into.startsWith('BroMaker_Storage/')) {
            try {
              const listed = [];
              for (const name of (await fs.readdir(entry.folder, { recursive: true })).sort()) {
                if (!path.basename(name).endsWith('.mod.json')) continue;
                const manifestFile = path.join(entry.folder, name);
                if (!(await fs.stat(manifestFile)).isFile()) continue;
                let manifest;
                try {
                  manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
                } catch (err) {
                  throw new Error(`${manifestFile}: ${err.message}`);
                }
                if (manifest === null) continue;
                if (typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error(`${manifestFile}: not a JSON object`);
                // Newtonsoft matches keys case-insensitively, a later duplicate overwriting an earlier one
                const key = Object.keys(manifest).filter((k) => k.toLowerCase() === 'assemblies').pop();
                const assemblies = key === undefined ? null : manifest[key];
                if (assemblies === null) continue;
                if (!Array.isArray(assemblies)) throw new Error(`${manifestFile}: Assemblies is not an array`);
                for (const listedEntry of assemblies) {
                  if (typeof listedEntry !== 'string' || listedEntry === '') continue;
                  const relative = path.relative(entry.folder, path.resolve(path.dirname(manifestFile), listedEntry.replace(/\\/g, '/')));
                  if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
                  const dll = slashed(relative);
                  if (!listed.includes(dll)) listed.push(dll);
                }
              }
              manifests[entry.into] = listed;
            } catch (err) {
              manifests[entry.into] = { error: err.message };
            }
          }
        }

        let loaded = null;
        let loadedError = null;
        try {
          const read = await callReply(instance, 'execute_code', { code: `${classSource('LoadedBuilds')}return LoadedBuilds.Read();` });
          loadedError = replyError(read, 'the read');
          if (loadedError === null) {
            if (typeof read?.result !== 'string') throw new Error('the read returned no text');
            loaded = JSON.parse(read.result);
            launched.platform = loaded?.platform;
            await fs.writeFile(path.join(folder, 'loaded.json'), read.result);
          }
        } catch (err) {
          loadedError = err.message;
        }

        result = judgeIdentity({ launch: n, receipt, records, composition: comp.entries, folderHashes, manifests, loaded, loadedError });

        const logLines = new Map();
        for (const mismatch of result.mismatches) {
          if (!mismatch.file.startsWith('Mods/') || !mismatch.problem.startsWith('not loaded')) continue;
          const id = loaded.modEntries?.find((mod) => mod.folder === mismatch.file.split('/')[1])?.id;
          if (!id) continue;
          if (!logLines.has(id)) {
            let found;
            try {
              const logged = await callReply(instance, 'read_log', { filter: id, lines: 200 });
              const failed = replyError(logged, 'the log read');
              if (failed !== null) throw new Error(failed);
              if (typeof logged?.content !== 'string') throw new Error('the log read returned no text');
              const lines = logged.content.split('\n').map((line) => line.trim()).filter((line) => /error|exception/i.test(line)).slice(0, LOG_LINES_KEPT);
              found = lines.length > 0
                ? `; Unity Mod Manager's log: ${lines.join(' | ')}`
                : `; Unity Mod Manager's log holds no error or exception line naming ${id}`;
            } catch (err) {
              found = `; Unity Mod Manager's log could not be read: ${err.message}`;
            }
            logLines.set(id, found);
          }
          mismatch.problem += logLines.get(id);
        }
      }

      await fs.writeFile(path.join(folder, 'identity.json'), `${JSON.stringify(result, null, 2)}\n`);

      if (result.identity === 'ok') return { launch: { identity: 'ok' } };
      if (result.identity === 'mismatch') {
        const files = [...new Set(result.mismatches.map((mismatch) => mismatch.file))];
        const named = files.slice(0, FILES_NAMED).join(', ') + (files.length > FILES_NAMED ? `, and ${files.length - FILES_NAMED} more` : '');
        const why = `the launch did not run the builds the side names: ${files.length} file${files.length === 1 ? ' differs' : 's differ'} (${named})`;
        return { ok: false, reason: why, endSide: why, launch: { identity: 'mismatch' } };
      }
      if (ok === false) return { launch: { identity: 'unknown' } };
      return { ok: false, reason: `the launch's builds are not proven: ${result.reason}`, launch: { identity: 'unknown' } };
    });
    if (after.launch) {
      Object.assign(written, after.launch);
      await writeJson(file, written);
    }
    record.identity = written.identity;
    record.ranGame = ok || seq !== null;
    if (mayRun) instance.unstopped = [...(heldPrevious ? [heldPrevious] : []), launched];
    else if (!ok && !launched.canceled) await afterStop(instance, launched);
    if (after.endSide) {
      const ended = `loaded-builds: ${after.endSide}`;
      instance.endedComps.set(comp.key, { reason: ended, record });
      if (!queue.ended) {
        queue.ended = ended;
        record.ended.push(side);
      }
    }
    return { n, error, capOut };
  };

  const settleCheck = async (check, { atEnd = false } = {}) => {
    if (check.settled || check.rows.length === 0) return;
    if (!atEnd && !queues.every((queue) => queue.check !== check || queue.done)) return;
    const allRan = only === null && check.rows.every((row) => row.status === 'complete' || row.status === 'incomplete');
    if (!allRan && !atEnd) return;
    check.settled = true;
    const endedAt = new Date();
    const ran = [];
    for (const row of check.rows.filter((one) => one.tries > 0)) {
      try {
        const counted = await countedTry(row.takeDir);
        if (counted !== null) ran.push({ row, counted });
      } catch (err) {
        log(`${row.takeDir} has no readable try: ${err.message}`);
      }
    }
    await judge('expect', 'afterSides', async () => {
      const readJsonOrNull = (file) => readJson(file).catch(() => null);
      const plays = new Map(check.plays.map((play) => [play.id, play]));
      const loaded = new Map();
      const judgedTake = (play, side, take) => {
        const dir = path.join(out, 'checks', check.id, 'plays', play, side, `take${take}`);
        if (!loaded.has(dir)) {
          loaded.set(dir, (async () => {
            const counted = await countedTry(dir);
            if (counted === null) return null;
            return {
              counted,
              take: {
                tryDir: counted.dir, args: counted.play.args, script: await readJsonOrNull(path.join(dir, 'script.json')), results: await readJsonOrNull(path.join(counted.dir, 'results.json')),
              },
            };
          })());
        }
        return loaded.get(dir);
      };

      const unjudged = [];
      for (const { row: { play: id, side, take } } of ran) {
        const items = plays.get(id)?.expect;
        if (!Array.isArray(items) || items.length === 0) continue;
        try {
          const own = await judgedTake(id, side, take);
          if (own === null) continue;
          const leftOut = (other) => only !== null && !only.has(`${check.id}/${other}`);
          const others = new Map();
          for (const item of items) {
            const other = item?.to?.play;
            if (typeof other === 'string' && !leftOut(other) && !others.has(other)) others.set(other, (await judgedTake(other, side, 1))?.take ?? null);
          }
          const expected = await judgeExpect(items, side, own.take, (other) => others.get(other) ?? null, leftOut);
          const play = { ...own.counted.play, expected };
          const problems = validatePlay(play);
          if (problems.length > 0) throw new Error(`its play.json would be malformed: ${problems.join('; ')}`);
          await fs.writeFile(path.join(own.counted.dir, 'play.json'), `${JSON.stringify(play, null, 2)}\n`);
        } catch (err) {
          unjudged.push(`take ${take} of ${id} on ${side}: ${err.message}`);
        }
      }
      if (unjudged.length > 0) throw new Error(`expect could not judge ${unjudged.join('; ')}`);
    });
    await judge('comparer', 'afterSides', async () => {
      const checkDir = path.join(out, 'checks', check.id);
      const { pairs, unexpected } = await compareCheck({ checkDir, runDir: out, check: check.value, sides: check.sides });
      if (!(unexpected > 0)) return undefined;
      const reports = pairs.filter((pair) => !pair.ok).map((pair) => path.relative(out, path.join(checkDir, ...pair.path.split('/'))).split(path.sep).join('/'));
      return { ok: false, reason: `${unexpected} ${unexpected === 1 ? 'pair is' : 'pairs are'} not as expected: ${reports.join(', ')}` };
    });
    for (const { row, counted } of ran) {
      try {
        const expected = (await readJson(path.join(counted.dir, 'play.json'))).expected ?? [];
        row.expected = { held: expected.filter((item) => item?.holds === true).length, failed: expected.filter((item) => item?.holds === false).length };
      } catch {}
    }
    if (allRan) {
      await writeRunFile({
        out,
        runId: run.runId,
        check: check.value,
        sides: check.sides,
        labels,
        builds: Object.fromEntries(check.sides.map((side) => [side, check.builds[side].builds])),
        endedAt: endedAt.toISOString(),
      });
    }
  };

  const queues = [];
  for (const check of checks) {
    check.rows = [];
    check.host = null;
    for (const side of check.sides) {
      const rows = [];
      for (const play of check.plays) {
        if (only !== null && !only.has(`${check.id}/${play.id}`)) continue;
        if (!playSides(play, check.sides).includes(side)) continue;
        for (let take = 1; take <= 1 + (play.repeat ?? 0); take++) {
          rows.push({ check: check.id, play: play.id, side, take, status: 'pending', expected: { held: 0, failed: 0 }, tries: 0, signature: null, reason: null, launches: [] });
        }
      }
      check.rows.push(...rows);
      if (rows.length > 0) queues.push({ check, side, rows, comp: null, ended: null, taken: false, done: false });
    }
  }

  try {
    await fs.mkdir(out, { recursive: true });
    for (const check of checks) {
      const copy = path.join(out, 'checks', check.id, 'check.json');
      await fs.mkdir(path.dirname(copy), { recursive: true });
      await fs.copyFile(check.file, copy);
      check.sha256 = await sha256File(check.file);
      const named = (check.value.knownLines ?? []).map((name) => path.resolve(path.dirname(check.file), name));
      accounts.knownLines.set(check.file, loadKnownLines(knownLinesFiles(REPO_ROOT, named)));
    }

    let buildStartedAt = null;
    let buildEndedAt = null;
    for (const check of checks) {
      if (stopping()) break;
      check.builds = Object.fromEntries(check.sides.map((side) => [side, { builds: {}, entries: [] }]));
      if (!check.hasRoles) continue;
      const result = await resolveBuilds({ out, plan: check.buildPlan });
      if (result.buildStartedAt != null) {
        buildStartedAt = Math.min(buildStartedAt ?? result.buildStartedAt, result.buildStartedAt);
        buildEndedAt = Math.max(buildEndedAt ?? result.buildEndedAt, result.buildEndedAt);
      }
      if (!result.ok) {
        log(result.message);
        run.stopped = `the builds of ${check.id} failed`;
        run.stoppedExit = result.exit;
        break;
      }
      for (const side of check.sides) check.builds[side] = result.sides[side];
    }
    if (buildStartedAt !== null) run.timing.buildMs = buildEndedAt - buildStartedAt;

    for (const queue of stopping() ? [] : queues) {
      const { check, side } = queue;
      const { entries } = check.builds[side];
      const words = check.value.launch?.args ?? '';
      let buildSet = null;
      let launchArgs = words;
      if (entries.length > 0) {
        buildSet = path.join(out, 'checks', check.id, 'sides', side, 'build-set.json');
        await writeBuildSet(buildSet, { check: check.id, side, entries, only: check.value.only === true });
        const tokens = tokenizeCommand(words);
        const at = tokens.indexOf('--');
        tokens.splice(at === -1 ? tokens.length : at, 0, '--build-set', buildSet);
        launchArgs = tokens.map((word) => (/^[A-Za-z0-9_./=:,+@%-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`)).join(' ');
      }
      queue.comp = {
        name: `${check.id}/${side}`,
        key: JSON.stringify({ entries, words, only: check.value.only === true }),
        entries,
        words,
        launchArgs,
        buildSet,
      };
    }

    if (!stopping()) {
      const count = Math.max(1, Math.min(values.instances === undefined ? 1 : Number(values.instances), queues.length));
      const started = await Promise.all(Array.from({ length: count }, () => startGameServer({ detached: true, uncutReplies: true })));
      for (const [slot, one] of started.entries()) {
        if (one.error) {
          log(one.error);
          continue;
        }
        const { server } = one;
        const dir = server.state?.instance?.root ?? null;
        const pending = dir === null && isPlainObject(server.state?.instancePending);
        const instance = {
          slot, id: server.id, server, dir, instancesRoot: dir === null ? null : path.dirname(dir), host: os.hostname(), placed: false,
          launched: null, unstopped: null, stoppedAtSignal: null, lastSeq: null, words: null, gone: false, pendingRecovery: null, silent: new Map(), endedComps: new Map(),
          queue: null, launching: false, ended: false, unusable: dir === null && !pending, pendingState: pending ? server.state : null, endedAt: null,
        };
        instances.push(instance);
        if (dir === null && !pending) log(`The server of ${server.id} has no instance: ${server.state?.instanceReason ?? server.state?.message ?? 'its game_state named none'}`);
      }
      if (instances.length === 0) {
        run.stopped = 'no server started';
        run.stoppedExit = EXIT_USAGE;
      } else if (instances.every((instance) => instance.unusable)) {
        run.stopped = 'no server with an instance started';
        run.stoppedExit = EXIT_USAGE;
      }
    }
  } catch (err) {
    fail(err);
  }

  const hostAllows = (instance, one) => {
    if (!instance.placed || one.check.host === null || instance.host === one.check.host) return true;
    return !instances.some((other) => other !== instance && !other.ended && !other.endedComps.has(one.comp.key) && other.placed && other.host === one.check.host);
  };

  await Promise.all(instances.map(async (instance) => {
    if (!instance.unusable) {
      try {
        for (let asks = 1; instance.pendingState !== null && !stopping();) {
          const state = instance.pendingState;
          const why = state.instanceReason ?? state.message ?? 'its game_state named none';
          if (asks >= PENDING_ASKS) {
            log(`The server of ${instance.id} has no instance after ${asks} asks of its launcher: ${why}`);
            instance.unusable = true;
            break;
          }
          const waitMs = (Number(state.instancePending.retryInMs) || 0) + PENDING_ASK_MARGIN_MS;
          log(`The server of ${instance.id} has no instance yet: ${why}; asking again in ${Math.ceil(waitMs / 1000)}s`);
          await new Promise((resolve) => {
            const done = () => {
              clearTimeout(timer);
              wakers.delete(done);
              resolve();
            };
            const timer = setTimeout(done, waitMs);
            wakers.add(done);
          });
          if (stopping()) break;
          const answer = await callTool(instance, 'game_state', { detail: true });
          if (answer.canceled) break;
          asks++;
          const root = answer.reply.instance?.root;
          if (typeof root === 'string' && root !== '') {
            Object.assign(instance, { dir: root, instancesRoot: path.dirname(root), pendingState: null });
            log(`The server of ${instance.id} has its instance after ${asks} asks of its launcher`);
          } else if (isPlainObject(answer.reply.instancePending)) {
            instance.pendingState = answer.reply;
          } else {
            log(`The server of ${instance.id} has no instance: ${answer.reply.instanceReason ?? answer.reply.message ?? 'its game_state named none'}`);
            instance.unusable = true;
          }
        }
        if (instance.unusable && !stopping() && instances.every((other) => other.unusable)) {
          run.stopped = 'no server with an instance started';
          run.stoppedExit = EXIT_USAGE;
          wake();
        }
        while (!instance.unusable && instance.pendingState === null && !stopping()) {
          let candidates = queues.filter((one) => {
            if (one.taken) return false;
            if (instance.placed && one.check.host === null && instances.some((other) => other !== instance && other.launching && other.queue?.check === one.check)) return false;
            const takers = instances.filter((other) => other !== instance && !other.ended && !other.endedComps.has(one.comp.key));
            if (instance.endedComps.has(one.comp.key) && takers.length > 0) return false;
            return hostAllows(instance, one);
          });
          const ownWords = candidates.filter((one) => one.comp.words === instance.words);
          if (instance.words !== null && ownWords.length > 0) candidates = ownWords;
          if (!instance.placed) {
            const free = candidates.filter((one) => !instances.some((other) => other !== instance && other.queue?.check === one.check));
            if (free.length > 0) candidates = free;
          }
          const queue = candidates.find((one) => one.comp.key === instance.launched?.key)
            ?? candidates.reduce((longest, one) => {
              const left = one.rows.filter((row) => row.status === 'pending').reduce((sum, row) => {
                const mean = [[row.check, row.play], [row.check], []].map((key) => run.tryMs.get(JSON.stringify(key))).find(Boolean);
                return sum + (mean ? mean.ms / mean.n : 1);
              }, 0);
              return longest === null || left > longest.left ? { queue: one, left } : longest;
            }, null)?.queue;
          if (!queue) {
            if (!queues.some((one) => !one.done && !instance.endedComps.has(one.comp.key) && one.rows.some((row) => row.status === 'pending'))) break;
            let picked;
            const woken = new Promise((resolve) => {
              picked = () => {
                pickers.delete(picked);
                resolve();
              };
              pickers.add(picked);
            });
            if ((instance.launched || instance.unstopped) && !queues.some((one) => one.comp.words === instance.words && hostAllows(instance, one) && one.rows.some((row) => row.status === 'pending'))) {
              log(`instance ${instance.id} waits with no pending queue of its launch words open to it; stopping its game`);
              const failed = await stopInstance(instance);
              if (failed === null) {
                pickers.delete(picked);
                continue;
              }
              if (!stopping()) log(`instance ${instance.id}'s game could not be stopped while it waits: ${failed}`);
            }
            await woken;
            continue;
          }
          const offHostAllowed = instance.placed && queue.check.host !== null && instance.host !== queue.check.host;
          queue.taken = true;
          instance.queue = queue;
          const endedHere = instance.endedComps.get(queue.comp.key);
          if (endedHere && !queue.ended) {
            queue.ended = endedHere.reason;
            endedHere.record?.ended.push(queue.side);
          }
          if (!queue.ended && instance.launched?.key !== queue.comp.key) {
            instance.pendingRecovery = null;
            instance.launching = true;
            let launched = null;
            try {
              if (instance.words !== null && instance.words !== queue.comp.words) {
                log(`instance ${instance.id} was created with other launch words than ${queue.check.id}'s; removing it to launch ${queue.comp.name} fresh`);
                const failed = await removeInstance(instance);
                if (failed !== null && !stopping()) {
                  const reason = `the instance could not be removed to launch with other launch words: ${failed}`;
                  instance.endedComps.set(queue.comp.key, { reason, record: null });
                  queue.ended ??= reason;
                }
              }
              if (!queue.ended && !stopping()) launched = await launch(instance, queue, instance.launched ? 'switch' : 'first');
            } finally {
              instance.launching = false;
            }
            if (launched?.capOut && instances.some((other) => other !== instance && !other.ended)) {
              log(`instance ${instance.id} got no slot within --cap-wait and ends, leaving ${queue.comp.name} to the other instances`);
              queue.taken = false;
              instance.ended = true;
              break;
            }
            if (launched && launched.error !== null) queue.ended ??= launched.error;
          }
          if (!queue.ended && instance.launched?.key === queue.comp.key) {
            queue.check.host ??= instance.host;
            changed();
            if (!offHostAllowed && instance.host !== queue.check.host) {
              log(`instance ${instance.id}'s game runs on ${instance.host}, not on ${queue.check.host} where ${queue.check.id} runs; ${queue.comp.name} goes back to the other instances`);
              queue.taken = false;
              instance.queue = null;
              continue;
            }
          }
          for (const row of queue.rows) {
            if (queue.ended || stopping()) break;
            if (row.status !== 'pending') continue;
            if (row.take === 1 && instance.launched?.played && !instance.pendingRecovery) {
              const launched = instance.launched;
              let slots = null;
              let error = null;
              try {
                const answer = await callTool(instance, 'execute_code', { code: SCAN_CODE });
                const { reply } = answer;
                if (answer.canceled) error = `canceled: ${answer.canceled}`;
                else if (reply.success === false || reply.error !== undefined) error = String(reply.error ?? reply.message ?? 'the read failed');
                else {
                  const { result } = reply;
                  const [, ...fields] = /^table (\d+) (\d+) (\d+)$/.exec(typeof result === 'string' ? result : '') ?? [];
                  if (typeof result === 'string' && result.startsWith('unreadable ')) error = result;
                  else if (fields.length === 0) error = `the read answered ${JSON.stringify(result ?? null)}, not a table reading`;
                  else {
                    const [mask, live, free] = fields.map(Number);
                    const count = mask / 8 + 1;
                    let why = null;
                    if (mask % 8 !== 0) why = `its mask ${mask} is not a multiple of 8`;
                    else if (count < TABLE_SLOTS_MIN || count > TABLE_SLOTS_MAX || (count & (count - 1)) !== 0) why = `${count} slots is not a power of two from ${TABLE_SLOTS_MIN} to ${TABLE_SLOTS_MAX}`;
                    else if (live < 1) why = 'it holds no live entry';
                    else if (live + free > count) why = `${live} live and ${free} free entries exceed its ${count} slots`;
                    if (why === null) slots = count;
                    else error = `the table reading ${JSON.stringify(result)} is implausible: ${why}`;
                  }
                }
              } catch (err) {
                error = err.message;
              }
              launched.written.scans.push({ check: queue.check.id, play: row.play, slots, error });
              await writeJson(launched.file, launched.written);
              if (error !== null) log(`launch ${launched.n}: the object-table read decides nothing: ${error}`);
              else if (slots >= REFRESH_SLOTS) {
                log(`launch ${launched.n}: the object table holds ${slots} slots; restarting before ${queue.check.id}/${row.play}`);
                const { error: failed } = await launch(instance, queue, 'refresh');
                if (failed !== null) queue.ended ??= `the refresh restart failed: ${failed}`;
              }
            }
            const { check, side } = queue;
            const { script: derived, steps: filledSteps } = check.prepared[row.play][side];
            const play = check.plays.find((one) => one.id === row.play);
            const scriptPath = await writePlayScript({ out, check: check.id, play: row.play, side, take: row.take, script: derived });
            const records = [...derived.steps, ...(derived.cleanup ?? [])].some((step) => isPlainObject(step?.record));
            const takeDir = path.dirname(scriptPath);
            row.takeDir = takeDir;
            const args = { ...(play.args ?? {}), ...(play.sideArgs?.[side] ?? {}) };
            const signatures = [];
            let unchanging = null;

            for (let k = 1; k <= (play.tries ?? defaultTries); k++) {
              if (!queue.ended && !stopping() && instance.pendingRecovery) {
                const entry = instance.pendingRecovery;
                instance.pendingRecovery = null;
                const { n, error } = await launch(instance, queue, 'recover');
                entry.launch = n;
                if (error !== null) queue.ended ??= `the recovery restart failed: ${error}`;
              }
              if (queue.ended || stopping()) {
                if (row.tries > 0) row.reason ??= queue.ended ?? stopReason();
                break;
              }
              const tryDir = path.join(takeDir, `try${k}`);
              await fs.mkdir(records ? path.join(tryDir, 'records') : tryDir, { recursive: true });
              const startedAt = new Date();
              const launchN = instance.launched.n;
              instance.launched.played = true;
              instance.launched.beforeStopped = false;
              if (!row.launches.includes(launchN)) row.launches.push(launchN);
              log(`${check.id}/${row.play} on ${side}, take ${row.take} try ${k}`);
              row.tries = k;
              row.inFlight = true;
              run.tries++;
              let answer;
              try {
                answer = await callTool(instance, 'run_test_script', { script: scriptPath, ...(records ? { clip: path.join(tryDir, 'records') } : {}) });
              } finally {
                row.inFlight = false;
              }
              const ms = Date.now() - startedAt.getTime();
              const playJson = {
                check: check.id, play: row.play, side, take: row.take, try: k, launch: launchN, startedAt: startedAt.toISOString(), ms,
                complete: false, signature: null, canceled: false, args, expected: [], records: [], files: [],
              };

              if (answer.canceled) {
                await writeJson(path.join(tryDir, 'results.json'), { canceled: answer.canceled });
                const outputs = await tryOutputs({ tryDir, full: {}, steps: filledSteps });
                Object.assign(playJson, { signature: 'canceled', canceled: true, records: outputs.records, files: outputs.files });
                await writeJson(path.join(tryDir, 'play.json'), playJson);
                Object.assign(row, { status: 'canceled', signature: 'canceled' });
                break;
              }

              for (const key of [[check.id, row.play], [check.id], []]) {
                const sum = run.tryMs.get(JSON.stringify(key)) ?? { ms: 0, n: 0 };
                run.tryMs.set(JSON.stringify(key), { ms: sum.ms + ms, n: sum.n + 1 });
              }
              const { reply: full } = answer;
              await writeJson(path.join(tryDir, 'results.json'), full);

              const complete = (full.error === undefined || full.error === null) && full.canceled === undefined
                && Number.isInteger(full.totalSteps) && full.successfulSteps === full.totalSteps;
              const masked = (text) => String(text).replace(/[0-9]+/g, '#');
              const failedStep = (Array.isArray(full.results) ? full.results : []).find((step) => step?.success === false);
              const signature = complete ? null
                : full.error !== undefined && full.error !== null ? masked(full.error)
                  : failedStep ? `step ${failedStep.step} ${failedStep.command}: ${masked(failureLine(failedStep).error)}`
                    : full.canceled !== undefined ? 'canceled' : 'incomplete';
              const compileError = failedStep && [failedStep.error, failedStep.commandError, failedStep.result?.error, failedStep.result?.compilerErrors].flat().flatMap((text) => String(text ?? '').split('\n')).find((line) => /error CS\d{4}/.test(line));
              if (full.refused === true) unchanging = `take ${row.take} was refused: ${String(full.error).split('\n')[0]}`;
              else if (compileError) unchanging = `take ${row.take}'s step ${failedStep.step} ${failedStep.command} did not compile: ${compileError.trim()}`;
              let cause = (Array.isArray(full.cleanup) ? full.cleanup : []).some((step) => step?.success === false) ? 'cleanup'
                : full.lockstep !== undefined ? 'lockstep'
                  : full.levelSeedHook !== undefined ? 'levelSeedHook' : null;
              let silent = null;
              if (!complete || cause !== null) {
                const pong = await callTool(instance, 'ping', {});
                if (!pong.canceled) {
                  const { reply: pinged } = pong;
                  if (pinged.success === false || pinged.error !== undefined) silent = pinged.error ?? pinged.message ?? 'ping failed';
                  else if (pinged.mainThreadAnswered === false) silent = 'the game\'s main thread did not answer';
                }
                if (silent !== null) cause = 'silent';
              }
              for (const step of Array.isArray(full.results) ? full.results : []) {
                if (step?.command !== 'swap_bro') continue;
                run.picks++;
                run.timing.pickMs += Number(step.duration) || 0;
              }

              const outputs = await tryOutputs({ tryDir, full, steps: filledSteps });
              for (const problem of outputs.problems) log(problem);
              Object.assign(playJson, { complete, signature, records: outputs.records, files: outputs.files });
              await writeJson(path.join(tryDir, 'play.json'), playJson);
              Object.assign(row, { status: complete ? 'complete' : 'incomplete', signature });
              log(`${check.id}/${row.play} on ${side}, take ${row.take} try ${k}: ${complete ? 'complete' : `incomplete: ${signature}`}`);

              if (cause !== null) {
                const entry = { launch: null, after: { check: check.id, play: row.play, side, take: row.take, try: k }, cause };
                run.recoveries.push(entry);
                instance.pendingRecovery = entry;
                log(`${check.id}/${row.play} on ${side}, take ${row.take} try ${k} left the game to recover from (${cause}${silent ? `: ${silent}` : ''})`);
                if (cause === 'silent') {
                  const silentGames = (instance.silent.get(queue.comp.key) ?? 0) + 1;
                  instance.silent.set(queue.comp.key, silentGames);
                  if (silentGames >= 2) {
                    const reason = `the game went silent twice on instance ${instance.id}`;
                    instance.endedComps.set(queue.comp.key, { reason, record: null });
                    queue.ended ??= reason;
                  }
                }
              }
              if (complete || silent !== null || unchanging !== null || (signature !== null && signatures.at(-1) === signature)) break;
              signatures.push(signature);
            }
            for (const later of unchanging === null ? [] : queue.rows) {
              if (later.play !== row.play || later.status !== 'pending') continue;
              later.status = 'not run';
              later.reason = unchanging;
            }
            if (row.status === 'pending') row.reason = queue.ended ?? stopReason();
          }
          const key = queue.comp.key;
          if (queue.ended && !stopping() && instance.endedComps.has(key) && queue.rows.some((row) => row.status === 'pending') && instances.some((other) => other !== instance && !other.ended && !other.endedComps.has(key))) {
            log(`${queue.comp.name} ended on instance ${instance.id} (${queue.ended}); its remaining plays go back to the other instances`);
            queue.ended = null;
            queue.taken = false;
            for (const row of queue.rows) {
              if (row.status === 'pending') row.reason = null;
            }
            instance.queue = null;
            changed();
            continue;
          }
          for (const row of queue.rows) {
            if (row.status !== 'pending') continue;
            row.status = 'not run';
            row.reason ??= queue.ended ?? stopReason();
          }
          queue.done = true;
          changed();
          if (!stopping()) await settleCheck(queue.check);
          instance.queue = null;
        }
      } catch (err) {
        fail(err);
      }
    }
    instance.ended = true;
    instance.queue = null;
    changed();
    try {
      await removeInstance(instance, { atEnd: true });
    } catch (err) {
      run.failure ??= `ending instance ${instance.id}: ${err.message}`;
      log(`Ending instance ${instance.id} failed: ${err.message}`);
    }
    const exit = await instance.server.end();
    instance.endedAt = exit?.at ?? new Date();
  }));

  for (const check of checks) {
    for (const row of check.rows) {
      if (row.status !== 'pending') continue;
      row.status = 'not run';
      row.reason ??= stopReason();
    }
  }
  for (const check of checks) {
    try {
      await settleCheck(check, { atEnd: true });
    } catch (err) {
      run.failure ??= `ending check ${check.id}: ${err.message}`;
      log(`Ending check ${check.id} failed: ${err.message}`);
    }
  }

  let compare = null;
  for (const check of checks) {
    let report;
    try {
      report = await readJson(path.join(out, 'checks', check.id, 'compare.json'));
    } catch {
      continue;
    }
    compare ??= { ok: true, unexpected: 0 };
    compare.ok &&= report.ok === true;
    compare.unexpected += Number(report.unexpected) || 0;
  }

  const afterRun = await judge('launch-accounting', 'afterRun', async () => {
    const newTotal = accounts.launches.reduce((sum, launch) => sum + launch.newCount, 0);
    const missing = accounts.launches.filter((launch) => Object.values(launch.logs).includes('missing')).map((launch) => launch.launch);
    const accounting = { launches: accounts.launches.map((launch) => launch.launch).sort((a, b) => a - b), newTotal, ok: newTotal === 0 && missing.length === 0 && accounts.unread.length === 0 };
    await fs.mkdir(out, { recursive: true });
    await fs.writeFile(path.join(out, 'accounting.json'), `${JSON.stringify(accounting, null, 2)}\n`);

    const serverEnds = {};
    for (const { id, endedAt } of instances) if (Number.isFinite(endedAt.getTime())) serverEnds[id] = endedAt.getTime();
    const left = await leftovers(instances.map(({ id }) => id), { serverEnds });
    await fs.writeFile(path.join(out, 'leftovers.json'), `${JSON.stringify(left, null, 2)}\n`);

    const reasons = [];
    if (!accounting.ok) {
      reasons.push(`accounting: ${newTotal} new log ${newTotal === 1 ? 'entry or Issue' : 'entries or Issues'}${missing.length > 0 ? `, a missing log in launch ${missing.join(', ')}` : ''}${accounts.unread.length > 0 ? `, an Issues list not read in launch ${accounts.unread.join(', ')}` : ''}`);
    }
    for (const instance of left.instances) {
      if (instance.ok === true) continue;
      const things = [
        instance.residue?.length ? `${instance.residue.length} residue ${instance.residue.length === 1 ? 'entry' : 'entries'}` : null,
        instance.stores.length > 0 ? `the per-id ${instance.stores.length === 1 ? 'store' : 'stores'} ${instance.stores.join(', ')}` : null,
      ].filter(Boolean);
      if (things.length > 0) reasons.push(`leftovers: instance ${instance.id} left ${things.join(' and ')}`);
      if (instance.residue === null) reasons.push(`leftovers: instance ${instance.id}'s residue could not be read: ${instance.error}`);
    }
    return {
      ok: accounting.ok && left.ok,
      ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
      summary: { accounting: { ok: accounting.ok, new: accounting.newTotal }, leftovers: { ok: left.ok } },
    };
  });

  const summary = summaryOf({ compare, afterSummary: afterRun.summary });

  if (run.canceled) {
    Object.assign(summary, { status: 'canceled', exit: EXIT_FAILED });
  } else if (run.failure) {
    Object.assign(summary, { status: 'failed', exit: EXIT_FAILED });
  } else if (run.stopped || run.stale) {
    Object.assign(summary, { status: 'stopped', exit: run.stoppedExit ?? EXIT_FAILED });
  } else {
    const passed = summary.plays.every((row) => row.status === 'complete') && summary.expected.failed === 0 && run.recoveries.length === 0
      && failures.length === 0 && (compare === null || compare.ok);
    Object.assign(summary, { status: passed ? 'passed' : 'failed', exit: passed ? EXIT_OK : EXIT_FAILED });
  }
  for (const failure of failures) log(`${failure.owner}'s ${failure.point} verdict is not ok${failure.reason ? `: ${failure.reason}` : ''}`);
  if (run.stale) log(`The run stopped: ${run.stale}`);
  summary.endedAt = new Date().toISOString();
  run.summarized = true;
  await run.earlySummary;
  await writeJson(path.join(out, 'summary.json'), summary);
  log(`The check run ${summary.status}: ${path.join(out, 'summary.json')}`);
  for (const signal of SIGNALS) process.off(signal, onSignal);
  return summary.exit;
}

