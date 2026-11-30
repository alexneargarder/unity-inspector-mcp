#!/usr/bin/env node

import { spawn, spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { appendFileSync, chmodSync, openSync, closeSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'fs';
import os from 'os';
import { fileURLToPath } from 'url';
import path from 'path';

import { INSTANCE_HELP_RE, INSTANCE_ID_ENV, INSTANCE_PROBE_TIMEOUT_MS, INSTANCE_STOP_TIMEOUT_MS, SESSION_ID_RE, instanceConfig } from './lib/instance.js';
import { goneInstanceMarker, removeSessionStores } from './lib/session-stores.js';
import { WRAPPER_CODE_FILES, changedSince } from './lib/stale-code.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = process.env.UNITY_INSPECTOR_MCP_CHILD || path.join(__dirname, 'index.js');
const NODE_PATH = process.execPath;
function defaultLogDir() {
  if (process.platform === 'win32') return os.tmpdir();
  // nix-shell points TMPDIR at a directory it deletes when its command exits
  const stateHome = process.env.XDG_STATE_HOME && path.isAbsolute(process.env.XDG_STATE_HOME)
    ? process.env.XDG_STATE_HOME
    : path.join(os.homedir(), '.local', 'state');
  return path.join(stateHome, 'unity-inspector-mcp');
}
const LOG_OVERRIDE = process.env.UNITY_INSPECTOR_MCP_WRAPPER_LOG || '';
const LOG_FILE = LOG_OVERRIDE || path.join(defaultLogDir(), `mcp-wrapper-${process.pid}.log`);
const LOG_MODE = 0o600;
const OLD_LOG_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const OLD_LOG_DIRS = process.platform === 'win32' ? [path.dirname(LOG_FILE)] : [path.dirname(LOG_FILE), '/tmp'];
const OWN_INSTANCE_FLAG = '--own-instance';
const OWN_INSTANCE = process.argv[2] === OWN_INSTANCE_FLAG;
const ID_FD_ENV = 'UNITY_INSPECTOR_MCP_ID_FD';
const OWN_CLAIM_FILE = path.join(path.dirname(LOG_FILE), `mcp-wrapper-${process.pid}.claim`);
// Where instances live is the launcher's to report and the server's to ask for; this wrapper is
// told the path of the owner.pid the server wrote rather than deriving one of its own
const CLAIM_FILE = OWN_INSTANCE ? OWN_CLAIM_FILE : (process.env.UNITY_INSPECTOR_MCP_CLAIM_FILE || OWN_CLAIM_FILE);

const MAX_RAPID_DEATHS = 3;
const DEATH_WINDOW_MS = 30000;
const START_TIMEOUT_MS = 10000;
const CHILD_STOP_GRACE_MS = 3000;
// On Windows kill() is abrupt, so the child's own stdin-end shutdown is the only graceful one it has
const WINDOWS_STDIN_GRACE_MS = 2500;

function millisecondsSetting(name, fallback) {
  // An empty setting is an unset one, not the zero Number('') would make of it
  const configured = String(process.env[name] ?? '').trim();
  const value = configured === '' ? NaN : Number(configured);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const STOP_WAIT_MS = millisecondsSetting('UNITY_INSPECTOR_MCP_STOP_WAIT_MS', 15000);
const STOP_POLL_MS = 500;
const REAP_FLAG = '--reap';
const REAP_OWN_INSTANCE_FLAG = '--reap-own-instance';
const OWN_CHILD_KILL_WAIT_MS = millisecondsSetting('UNITY_INSPECTOR_MCP_CHILD_KILL_WAIT_MS', CHILD_STOP_GRACE_MS);
const WRAPPER_POLL_MS = 250;

const SERVER_INFO = { name: 'unity-inspector-mcp', version: '1.0.0' };

const RESTART_TOOL = {
  name: "restart_server",
  description: "Restart the Unity Inspector MCP server to pick up code changes in index.js. Use after modifying the MCP server source.",
  inputSchema: { type: "object", properties: {} },
};

const FORGOTTEN_TARGET = 'A game target declared with launch_game { remote } is forgotten by a restart and has to be declared again.';

let ownInstanceId = null;
let child = null;
let initMessage = null;
let respawnUntold = false;
let pendingRequests = new Map();
let outstandingRequests = new Map();
let restarting = false;
let shuttingDown = false;
let serverDown = false;
let wrapperRequests = 0;
const deathTimestamps = [];

let stderrBroken = false;
let stdoutBroken = false;

// A write to a pipe the parent took with it fails asynchronously, and unheard it is an uncaught exception
process.stderr.on('error', (err) => {
  if (stderrBroken) return;
  stderrBroken = true;
  log(`Parent's stderr is gone (${err.code ?? err.message}) — logging to the file alone`);
});

process.stdout.on('error', (err) => {
  if (stdoutBroken) return;
  stdoutBroken = true;
  log(`Parent's stdout is gone (${err.code ?? err.message}) — dropping everything bound for the client`);
});

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  if (!stderrBroken) {
    try { process.stderr.write(`[wrapper] ${line}\n`); } catch { stderrBroken = true; }
  }
  try { appendFileSync(LOG_FILE, line + '\n', { mode: LOG_MODE }); } catch {}
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function setUpLogFile() {
  if (!LOG_OVERRIDE) {
    try {
      mkdirSync(path.dirname(LOG_FILE), { recursive: true, mode: 0o700 });
      chmodSync(path.dirname(LOG_FILE), 0o700);
    } catch {}
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const isOld = (file) => {
    try {
      const stat = statSync(file);
      return (uid === null || stat.uid === uid) && Date.now() - stat.mtimeMs > OLD_LOG_AGE_MS;
    } catch (err) {
      return err.code === 'ENOENT';
    }
  };
  for (const dir of [...new Set(OLD_LOG_DIRS)]) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name);
      const match = /^mcp-wrapper-(\d+)\.(log|claim)$/.exec(name);
      if (!match || file === LOG_FILE || file === CLAIM_FILE || pidAlive(Number(match[1]))) continue;
      if (match[2] === 'claim' && !isOld(path.join(dir, `mcp-wrapper-${match[1]}.log`))) continue;
      if (isOld(file)) {
        try { unlinkSync(file); } catch {}
      }
    }
  }
  try { chmodSync(LOG_FILE, LOG_MODE); } catch {}
}

function openChildStderr() {
  try {
    return openSync(LOG_FILE, 'a', LOG_MODE);
  } catch (err) {
    log(`Cannot open ${LOG_FILE} (${err.code ?? err.message}) — the server's stderr goes nowhere`);
    return null;
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function childEnv() {
  if (ownInstanceId === null) return { ...process.env, UNITY_INSPECTOR_MCP_CLAIM_FILE: CLAIM_FILE };
  const env = { ...process.env, [INSTANCE_ID_ENV]: ownInstanceId };
  delete env.UNITY_INSPECTOR_MCP_CLAIM_FILE;
  return env;
}

function recordChild(proc) {
  if (proc.pid === undefined) return;
  const identity = processIdentity(proc.pid) ?? { pid: String(proc.pid), startTime: null };
  const tmp = `${CLAIM_FILE}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${identity.pid}${identity.startTime === null ? '' : ` ${identity.startTime}`}\n`, { mode: LOG_MODE });
    renameSync(tmp, CLAIM_FILE);
  } catch (err) {
    log(`Could not record server ${proc.pid} in ${CLAIM_FILE}: ${err.code ?? err.message}`);
  }
}

function spawnChild() {
  if (shuttingDown) throw new Error('The wrapper is shutting down');
  const stderrFd = openChildStderr();
  const proc = spawn(NODE_PATH, [SERVER_PATH], {
    stdio: ['pipe', 'pipe', stderrFd ?? 'ignore'],
    cwd: __dirname,
    env: childEnv(),
  });
  if (stderrFd !== null) closeSync(stderrFd);
  if (ownInstanceId !== null) recordChild(proc);
  child = proc;
  proc.closed = new Promise((resolve) => proc.once('close', resolve));

  let buffer = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (data) => {
    buffer += data;
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      if (!line.trim()) continue;
      handleChildMessage(line, proc);
    }
  });

  proc.on('exit', (code, signal) => {
    log(`Child exited (code=${code}, signal=${signal})`);
  });

  // 'close' comes once the child's stdout is drained, so every answer it wrote is in by then
  proc.on('close', () => {
    if (child === proc) child = null;
    if (proc.stopping) return;
    if (!restarting && !shuttingDown) autoRespawn();
    failOutstanding(exitedMessage(), proc);
  });

  proc.on('error', (err) => {
    log(`Child error: ${err.message}`);
    if (child === proc) child = null;
  });

  return proc;
}

async function closedWithin(proc, ms) {
  let timer;
  const expired = new Promise((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  const closed = await Promise.race([proc.closed.then(() => true), expired]);
  clearTimeout(timer);
  return closed;
}

async function stopChild(proc = child) {
  if (!proc) return;
  proc.stopping = true;

  try { proc.stdin.end(); } catch {}
  let closed = process.platform === 'win32' && await closedWithin(proc, WINDOWS_STDIN_GRACE_MS);
  if (!closed) {
    try { proc.kill('SIGTERM'); } catch {}
    closed = await closedWithin(proc, CHILD_STOP_GRACE_MS);
  }
  if (!closed) {
    try { proc.kill('SIGKILL'); } catch {}
    await closedWithin(proc, CHILD_STOP_GRACE_MS);
  }

  if (child === proc) child = null;
  failOutstanding(
    'The Unity Inspector MCP server was restarted before answering this request, and the command may ' +
    "already have run in the game. Check the game's state before retrying.",
    proc,
  );
}

function writeTo(proc, msg) {
  if (proc && proc.stdin && proc.stdin.writable) {
    proc.stdin.write(msg + '\n');
    return true;
  }
  return false;
}

function askChild(proc, id, line, { timeoutMessage, exitMessage }) {
  return new Promise((resolve, reject) => {
    const settle = (fn) => {
      clearTimeout(timeout);
      proc.off('close', closed);
      if (pendingRequests.get(id)?.callback === answered) pendingRequests.delete(id);
      fn();
    };
    const answered = (response) => settle(() => resolve(response));
    const closed = () => settle(() => reject(new Error(exitMessage)));
    const timeout = setTimeout(() => settle(() => reject(new Error(timeoutMessage))), START_TIMEOUT_MS);

    proc.once('close', closed);
    pendingRequests.set(id, { proc, callback: answered });
    if (!writeTo(proc, line)) settle(() => reject(new Error('Child is not accepting input')));
  });
}

async function startChild() {
  pendingRequests.clear();
  const proc = spawnChild();

  if (!initMessage) return null;

  const initId = JSON.parse(initMessage).id;
  const listId = `wrapper-tools-list-${++wrapperRequests}`;

  try {
    await askChild(proc, initId, initMessage, {
      timeoutMessage: 'Init timeout',
      exitMessage: 'Child exited during initialize',
    });
    // Send initialized notification (required by MCP protocol)
    writeTo(proc, JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));

    const listing = await askChild(proc, listId, JSON.stringify({ jsonrpc: '2.0', id: listId, method: 'tools/list', params: {} }), {
      timeoutMessage: 'The new server did not list its tools in time',
      exitMessage: 'Child exited while listing its tools',
    });
    if (listing.error) throw new Error(`The new server could not list its tools: ${listing.error.message}`);
    const tools = listing.result?.tools;
    if (!Array.isArray(tools) || tools.length === 0) throw new Error('The new server listed no tools');
    return tools.length;
  } catch (err) {
    await stopChild(proc);
    throw err;
  }
}

let transition = Promise.resolve();
let pendingTransitions = 0;

function exclusively(step) {
  pendingTransitions++;
  const run = transition.then(step, step).finally(() => { pendingTransitions--; });
  transition = run.catch(() => {});
  return run;
}

async function autoRespawn() {
  const now = Date.now();
  while (deathTimestamps.length > 0 && now - deathTimestamps[0] > DEATH_WINDOW_MS) {
    deathTimestamps.shift();
  }
  deathTimestamps.push(now);

  if (deathTimestamps.length >= MAX_RAPID_DEATHS) {
    serverDown = true;
    log(`Child died ${deathTimestamps.length} times within ${DEATH_WINDOW_MS / 1000}s — not respawning. Use restart_server to try again.`);
    return;
  }

  log(`Child died unexpectedly — respawning (death ${deathTimestamps.length} of ${MAX_RAPID_DEATHS})`);
  await exclusively(respawnChild);
}

async function respawnChild() {
  if (shuttingDown) return;
  if (child) {
    log('Auto-respawn skipped — a child is already running');
    return;
  }

  try {
    await startChild();
    serverDown = false;
    respawnUntold = true;
    log('Auto-respawn complete');
    if (initMessage) {
      sendToParent(JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/tools/list_changed",
      }));
    }
  } catch (err) {
    log(`Auto-respawn failed: ${err.message}`);
    serverDown = true;
  }
}

function sendToChild(msg) {
  return writeTo(child, msg);
}

function sendToParent(msg) {
  if (stdoutBroken) return;
  try { process.stdout.write(msg + '\n'); } catch { stdoutBroken = true; }
}

function serverDownMessage() {
  if (pendingTransitions > 0) {
    return 'The Unity Inspector MCP server (index.js) is restarting. Retry the call in a few seconds.';
  }
  return `The Unity Inspector MCP server (index.js) is not running${serverDown ? ' and could not be respawned' : ''}. ` +
    `See ${LOG_FILE} for the child's output, fix the problem, then call restart_server.`;
}

function exitedMessage() {
  const state = pendingTransitions > 0
    ? 'The server is restarting.'
    : `The server is not running${serverDown ? ' and could not be respawned' : ''}; fix the problem, then call restart_server.`;
  return `The Unity Inspector MCP server process exited before answering this request (see ${LOG_FILE}). ` +
    'The command may already have run in the game, and repeating it may crash the server again: ' +
    `check the log before retrying. ${state}`;
}

function replyError(id, message) {
  sendToParent(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } }));
}

function replyWithoutChild(id, request, message) {
  if (request.method === 'initialize') {
    sendToParent(JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: request.protocolVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: SERVER_INFO,
      },
    }));
    return;
  }
  if (request.method === 'tools/list') {
    sendToParent(JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [RESTART_TOOL] } }));
    return;
  }
  replyError(id, message);
}

function respondServerDown(parsed) {
  if (parsed.id === undefined || parsed.id === null) return;
  outstandingRequests.delete(parsed.id);
  replyWithoutChild(parsed.id, { method: parsed.method, protocolVersion: parsed.params?.protocolVersion }, serverDownMessage());
}

function failOutstanding(message, proc) {
  for (const [id, request] of [...outstandingRequests]) {
    if (request.proc !== proc) continue;
    outstandingRequests.delete(id);
    replyWithoutChild(id, request, message);
  }
}

function handleChildMessage(line, proc) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    sendToParent(line);
    return;
  }

  const id = parsed.id;
  const isResponse = id !== undefined && id !== null && parsed.method === undefined;

  if (isResponse && pendingRequests.get(id)?.proc === proc) {
    const { callback } = pendingRequests.get(id);
    pendingRequests.delete(id);
    callback(parsed);
    return;
  }

  if (isResponse) {
    const request = outstandingRequests.get(id);
    if (request?.proc !== proc) {
      log(`Dropped a response to request ${JSON.stringify(id)}, which was already answered or canceled`);
      return;
    }
    outstandingRequests.delete(id);
    if (respawnUntold && request.method === 'tools/call' && Array.isArray(parsed.result?.content)) {
      respawnUntold = false;
      parsed.result.content.push({ type: 'text', text: FORGOTTEN_TARGET });
      sendToParent(JSON.stringify(parsed));
      return;
    }
  }

  if (parsed.result && parsed.result.tools && Array.isArray(parsed.result.tools)) {
    parsed.result.tools.push(RESTART_TOOL);
    sendToParent(JSON.stringify(parsed));
    return;
  }

  sendToParent(line);
}

function handleParentMessage(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    if (!sendToChild(line)) log('Dropped non-JSON message: child is not running');
    return;
  }

  if (parsed.method === 'initialize') {
    initMessage = line;
  }

  if (parsed.method === 'notifications/cancelled') {
    outstandingRequests.delete(parsed.params?.requestId);
  }

  if (parsed.method === 'tools/call' && parsed.params?.name === 'restart_server') {
    handleRestart(parsed);
    return;
  }

  if (parsed.method !== undefined && parsed.id !== undefined && parsed.id !== null) {
    outstandingRequests.set(parsed.id, {
      proc: child,
      method: parsed.method,
      protocolVersion: parsed.params?.protocolVersion,
    });
  }

  if (!sendToChild(line)) {
    log(`Child is not running; rejecting ${parsed.method ?? 'message'}`);
    respondServerDown(parsed);
  }
}

function replyToolResult(id, text, isError) {
  sendToParent(JSON.stringify({
    jsonrpc: "2.0",
    id,
    result: {
      content: [{ type: "text", text }],
      ...(isError ? { isError: true } : {}),
    },
  }));
}

let restartInFlight = null;

async function handleRestart(request) {
  const args = request.params?.arguments;
  const unknown = args !== null && typeof args === 'object' && !Array.isArray(args) ? Object.keys(args) : [];
  if (unknown.length > 0) {
    const names = unknown.map((key) => `"${key}"`).join(', ');
    replyToolResult(request.id, `Error: restart_server has no argument${unknown.length > 1 ? 's' : ''} ${names}; it takes no arguments`, true);
    return;
  }

  const started = restartInFlight === null;
  restartInFlight ??= exclusively(performRestart).finally(() => { restartInFlight = null; });
  const outcome = await restartInFlight;

  replyToolResult(request.id, JSON.stringify(outcome), !outcome.success);

  if (started && outcome.success) {
    sendToParent(JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/tools/list_changed",
    }));
  }
}

function restartNote() {
  const subagents = 'A subagent already running keeps the tool list it started with, so a changed tool reaches only a new subagent.';
  const changed = changedSince(WRAPPER_CODE_FILES, performance.timeOrigin);
  if (changed.length === 0) return `${subagents} ${FORGOTTEN_TARGET}`;
  return `${subagents} ${FORGOTTEN_TARGET} ${changed.join(', ')} changed after this wrapper started and a restart does not reload the wrapper: reconnect the server in the client (/mcp in Claude Code) to load it.`;
}

async function performRestart() {
  if (shuttingDown) return { success: false, error: 'The wrapper is shutting down' };
  log('Restart requested');
  restarting = true;

  try {
    await stopChild();

    deathTimestamps.length = 0;
    serverDown = false;

    const tools = await startChild();
    respawnUntold = false;

    log('Restart complete');
    return {
      success: true,
      message: tools === null
        ? 'MCP server restarted successfully'
        : `MCP server restarted successfully, listing ${tools} tools`,
      note: restartNote(),
    };
  } catch (err) {
    log(`Restart failed: ${err.message}`);
    serverDown = true;
    return { success: false, error: `${err.message}. See ${LOG_FILE} for the server's output.` };
  } finally {
    restarting = false;
  }
}

function processIdentity(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const afterComm = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (afterComm[0] === 'Z') return null;
    return { pid: String(pid), startTime: afterComm[19] ?? null };
  } catch {
    return null;
  }
}

function ownIdentity() {
  return processIdentity(process.pid) ?? { pid: String(process.pid), startTime: null };
}

function claimedOwnerFile() {
  let line;
  try {
    line = readFileSync(CLAIM_FILE, 'utf8').trim();
  } catch (err) {
    return { ownerFile: null, error: err.code === 'ENOENT' ? null : (err.code ?? err.message) };
  }
  return { ownerFile: line || null, error: null };
}

function readOwnership(ownerFile, owner) {
  let line;
  try {
    line = readFileSync(ownerFile, 'utf8').trim();
  } catch (err) {
    return { owned: false, error: err.code === 'ENOENT' ? null : (err.code ?? err.message) };
  }
  if (!line) return { owned: false, error: null };
  const [pid, startTime] = line.split(/\s+/);
  if (pid !== owner.pid) return { owned: false, error: null };
  // A pid alone can be a recycled one; the start time is what settles it when both sides have it
  const owned = owner.startTime === null || startTime === undefined || startTime === owner.startTime;
  return { owned, error: null };
}

function handOffInstanceStop(proc, trigger, startedAt) {
  const config = instanceConfig();
  if (!config.isAgentInstance) return false;

  const job = {
    owner: ownIdentity(),
    child: proc && proc.exitCode === null && proc.signalCode === null ? processIdentity(proc.pid) : null,
    trigger,
    startedAt,
  };
  try {
    const reaper = spawn(NODE_PATH, [__filename, REAP_FLAG, JSON.stringify(job)], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, UNITY_INSPECTOR_MCP_WRAPPER_LOG: LOG_FILE, UNITY_INSPECTOR_MCP_CLAIM_FILE: CLAIM_FILE },
    });
    reaper.on('error', (err) => log(`Could not start the stop of instance ${config.id}: ${err.message}`));
    reaper.unref();
    log(`Handed instance ${config.id} to reaper ${reaper.pid}, ${Date.now() - startedAt}ms after ${trigger}`);
    return true;
  } catch (err) {
    log(`Could not start the stop of instance ${config.id}: ${err.message}`);
    return false;
  }
}

function stillRunning(identity) {
  if (process.platform !== 'linux') return pidAlive(Number(identity.pid));
  const now = processIdentity(identity.pid);
  return now !== null && (identity.startTime === null || now.startTime === identity.startTime);
}

async function waitForServerGone(identity, from, graceMs, ending) {
  if (!identity) return;
  const graceEnds = from + graceMs;
  while (stillRunning(identity) && Date.now() < graceEnds) await delay(100);
  if (!stillRunning(identity)) return;

  try { process.kill(Number(identity.pid), 'SIGKILL'); } catch {}
  log(`Killed server ${identity.pid}, still running ${Date.now() - from}ms after ${ending}`);
  const killEnds = Date.now() + CHILD_STOP_GRACE_MS;
  while (stillRunning(identity) && Date.now() < killEnds) await delay(100);
}

function runInstanceCommand(config, args, [verb, doing, done], since) {
  const result = spawnSync(config.launchCommand, args, {
    stdio: 'ignore',
    timeout: INSTANCE_STOP_TIMEOUT_MS,
  });
  if (result.error?.code === 'ETIMEDOUT') {
    log(`${doing} instance ${config.id} did not finish within ${INSTANCE_STOP_TIMEOUT_MS / 1000}s, ${since()}`);
  } else if (result.error) {
    log(`Could not run the configured launcher to ${verb} instance ${config.id}: ${result.error.message}, ${since()}`);
  } else if (result.status !== 0) {
    const ending = result.status === null ? `signal ${result.signal}` : `status ${result.status}`;
    log(`${doing} instance ${config.id} exited with ${ending}, ${since()}`);
  } else {
    log(`${done} instance ${config.id}, ${since()}`);
    return true;
  }
  return false;
}

const STOP_WORDS = ['stop', 'Stopping', 'Stopped'];
const REMOVE_WORDS = ['remove', 'Removing', 'Removed'];

async function reap({ owner, child: server, trigger, startedAt }) {
  const config = instanceConfig();
  const since = () => `${Date.now() - startedAt}ms after ${trigger}`;

  await waitForServerGone(server, startedAt, CHILD_STOP_GRACE_MS, 'the session ended');

  const claim = claimedOwnerFile();
  if (claim.error) {
    log(`Could not read the owner claim for instance ${config.id}: ${claim.error} — leaving it alone`);
    return;
  }
  const ownerFile = claim.ownerFile;

  const ownership = ownerFile === null ? { owned: false, error: null } : readOwnership(ownerFile, owner);
  if (!ownership.owned) {
    log(ownership.error
      ? `Could not read owner.pid for instance ${config.id}: ${ownership.error} — leaving it alone`
      : `Instance ${config.id} is not owned by this wrapper — leaving it alone`);
    return;
  }

  log(`Instance ${config.id} is owned by this wrapper — waiting for a takeover until ${STOP_WAIT_MS}ms after ${trigger}, ${since()}`);
  const deadline = startedAt + STOP_WAIT_MS;
  while (Date.now() < deadline) {
    await delay(Math.min(STOP_POLL_MS, Math.max(0, deadline - Date.now())));
    if (!readOwnership(ownerFile, owner).owned) {
      log(`Instance ${config.id} was taken over ${since()} — leaving it running`);
      return;
    }
  }

  runInstanceCommand(config, config.stopArgs, STOP_WORDS, since);
}

function claimedChild(claimFile) {
  let line;
  try {
    line = readFileSync(claimFile, 'utf8').trim();
  } catch (err) {
    return { child: null, problem: err.code === 'ENOENT' ? 'there is no claim file' : `the claim file cannot be read (${err.code ?? err.message})` };
  }
  const match = /^(\d+)(?:\s+(\d+))?$/.exec(line);
  if (!match) return { child: null, problem: `the claim file holds ${JSON.stringify(line.slice(0, 80))}` };
  return { child: { pid: match[1], startTime: match[2] ?? null }, problem: null };
}

// A launcher without an instance mode reads `instance` as a profile name and launches the user's game
function instanceModeProblem(config) {
  const help = spawnSync(config.launchCommand, [...config.leadingArgs, '--help'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: INSTANCE_PROBE_TIMEOUT_MS,
  });
  if (help.error) return { problem: `the configured launcher's --help could not be run (${help.error.message})`, answered: false };
  if (help.status !== 0) return { problem: `the configured launcher's --help exited with ${help.status === null ? `signal ${help.signal}` : `status ${help.status}`}`, answered: false };
  return INSTANCE_HELP_RE.test(`${help.stdout ?? ''}${help.stderr ?? ''}`) ? null : { problem: "the configured launcher's --help names no instance mode", answered: true };
}

async function removeServerFiles(id, since) {
  let outcome;
  try {
    outcome = await removeSessionStores(id);
  } catch (err) {
    log(`Could not remove the server files of instance ${id}: ${err.message}, ${since()}`);
    return;
  }
  for (const { path: file, error } of outcome.failed) log(`Could not remove ${file}: ${error}`);
  log(outcome.failed.length === 0
    ? `Removed the server files of instance ${id}, ${since()}`
    : `Removed the server files of instance ${id} but ${outcome.failed.length} that could not be removed, ${since()}`);
}

const leaveServerFiles = (id, why, since) => log(`Left the server files of instance ${id}: ${why}, ${since()}`);

async function reapOwnInstance({ id, owner }, claimFile) {
  const config = instanceConfig({ ...process.env, [INSTANCE_ID_ENV]: id });

  while (stillRunning(owner)) await delay(WRAPPER_POLL_MS);
  const endedAt = Date.now();
  const since = () => `${Date.now() - endedAt}ms after wrapper ${owner.pid} ended`;

  const claim = claimedChild(claimFile);
  if (claim.problem) log(`No server of instance ${id} to wait for: ${claim.problem}`);
  await waitForServerGone(claim.child, endedAt, OWN_CHILD_KILL_WAIT_MS, `wrapper ${owner.pid} ended`);

  if (!config.isAgentInstance) {
    log(`Instance ${id} has nothing to stop: ${config.reason}, ${since()}`);
    await removeServerFiles(id, since);
    return;
  }
  let gone = null;
  try {
    const dir = readFileSync(goneInstanceMarker({ ...process.env, [INSTANCE_ID_ENV]: id }), 'utf8').trim();
    if (path.isAbsolute(dir) && path.basename(dir) === id && statSync(dir, { throwIfNoEntry: false }) === undefined) gone = dir;
  } catch {}
  if (gone !== null) {
    log(`Instance ${id} is already gone: its server saw ${gone} gone and nothing has launched it since, ${since()}`);
    await removeServerFiles(id, since);
    return;
  }
  const noInstanceMode = instanceModeProblem(config);
  if (noInstanceMode) {
    log(`Instance ${id} has nothing to stop: ${noInstanceMode.problem}, ${since()}`);
    if (noInstanceMode.answered) await removeServerFiles(id, since);
    else leaveServerFiles(id, 'whether the launcher runs instances is unknown', since);
    return;
  }
  if (!runInstanceCommand(config, config.stopArgs, STOP_WORDS, since)) {
    leaveServerFiles(id, 'the launcher did not stop it cleanly', since);
    return;
  }
  if (!runInstanceCommand(config, config.removeArgs, REMOVE_WORDS, since)) {
    leaveServerFiles(id, 'the launcher did not remove it cleanly', since);
    return;
  }
  await removeServerFiles(id, since);
}

function mintInstanceId() {
  const session = String(process.env.CLAUDE_SESSION_ID ?? '').trim();
  if (!session) {
    return { id: null, refusal: `wrapper.js ${OWN_INSTANCE_FLAG} mints its instance id from CLAUDE_SESSION_ID, which is not set` };
  }
  if (!SESSION_ID_RE.test(session)) {
    return { id: null, refusal: `wrapper.js ${OWN_INSTANCE_FLAG} mints its instance id from CLAUDE_SESSION_ID, and ${JSON.stringify(session)} does not match ${SESSION_ID_RE}` };
  }
  const id = `${session}-${randomBytes(4).toString('hex')}`;
  if (!SESSION_ID_RE.test(id)) {
    return { id: null, refusal: `wrapper.js ${OWN_INSTANCE_FLAG} cannot mint an instance id from CLAUDE_SESSION_ID ${JSON.stringify(session)}: with its 9-character suffix it would not match ${SESSION_ID_RE}` };
  }
  return { id, refusal: null };
}

function handOverInstanceId() {
  const fd = Number(process.env[ID_FD_ENV]);
  delete process.env[ID_FD_ENV];
  if (!Number.isInteger(fd) || fd < 3) return;
  try {
    writeSync(fd, `${ownInstanceId}\n`);
    closeSync(fd);
  } catch (err) {
    log(`Could not hand instance ${ownInstanceId} over on fd ${fd}: ${err.code ?? err.message}`);
  }
}

function startOwnReaper() {
  const job = { id: ownInstanceId, owner: ownIdentity() };
  try {
    const reaper = spawn(NODE_PATH, [__filename, REAP_OWN_INSTANCE_FLAG, JSON.stringify(job), CLAIM_FILE], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, UNITY_INSPECTOR_MCP_WRAPPER_LOG: LOG_FILE },
    });
    reaper.on('error', (err) => log(`Could not start the reaper of instance ${ownInstanceId}: ${err.message}`));
    reaper.unref();
    log(`Instance ${ownInstanceId} goes to reaper ${reaper.pid} at this wrapper's end`);
  } catch (err) {
    log(`Could not start the reaper of instance ${ownInstanceId}: ${err.message}`);
  }
}

let shutdownStarted = false;

async function shutdown(trigger, exitCode = 0) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  shuttingDown = true;
  const startedAt = Date.now();
  const proc = child;

  const handedOff = ownInstanceId === null && handOffInstanceStop(proc, trigger, startedAt);
  try {
    await stopChild(proc);
  } catch (err) {
    log(`Stopping the server failed: ${err.message}`);
  }

  if (!handedOff && ownInstanceId === null) {
    try { unlinkSync(CLAIM_FILE); } catch {}
  }
  log(`Wrapper exiting, ${Date.now() - startedAt}ms after ${trigger}`);
  process.exit(exitCode);
}

const FATAL_BURST = 20;
const FATAL_WINDOW_MS = 5000;
const fatalReports = [];

// A failure that keeps being raised by whatever reports it would otherwise be reported forever,
// and a wrapper spending the session doing that never reaches its shutdown
function reportFatal(what) {
  const now = Date.now();
  while (fatalReports.length > 0 && now - fatalReports[0] > FATAL_WINDOW_MS) fatalReports.shift();
  fatalReports.push(now);

  if (fatalReports.length >= FATAL_BURST) {
    log(`${fatalReports.length} failures within ${FATAL_WINDOW_MS / 1000}s — exiting rather than reporting more. Last: ${what}`);
    if (shutdownStarted) process.exit(1);
    shutdown('repeated failures', 1);
    return;
  }

  log(what);
}

function runWrapper() {
  setUpLogFile();
  if (ownInstanceId !== null) startOwnReaper();
  let parentBuffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (data) => {
    parentBuffer += data;
    const lines = parentBuffer.split('\n');
    parentBuffer = lines.pop();

    for (const line of lines) {
      if (!line.trim()) continue;
      handleParentMessage(line);
    }
  });

  process.stdin.on('end', () => shutdown('stdin end'));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(signal));

  process.on('unhandledRejection', (reason) => {
    reportFatal(`Unhandled rejection: ${reason}`);
  });

  process.on('uncaughtException', (err) => {
    reportFatal(`Uncaught exception: ${err.message}\n${err.stack}`);
  });

  // Start
  spawnChild();
  log('Wrapper started');
}

if (process.argv[2] === REAP_FLAG) {
  reap(JSON.parse(process.argv[3]))
    .catch((err) => log(`The instance stop failed: ${err.message}`))
    .finally(() => {
      try { unlinkSync(CLAIM_FILE); } catch {}
      process.exit(0);
    });
} else if (process.argv[2] === REAP_OWN_INSTANCE_FLAG) {
  const claimFile = process.argv[4];
  reapOwnInstance(JSON.parse(process.argv[3]), claimFile)
    .catch((err) => log(`The instance stop failed: ${err.message}`))
    .finally(() => {
      try { unlinkSync(claimFile); } catch {}
      process.exit(0);
    });
} else {
  if (OWN_INSTANCE) {
    const minted = mintInstanceId();
    if (minted.refusal) {
      try { process.stderr.write(`${minted.refusal}\n`); } catch {}
      process.exit(1);
    }
    ownInstanceId = minted.id;
    handOverInstanceId();
  }
  runWrapper();
}
