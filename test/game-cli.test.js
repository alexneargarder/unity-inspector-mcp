import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync, spawn } from 'child_process';
import { createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';
import fs from 'fs/promises';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { socketOwner } from '../game.js';
import { alive } from './support/wrapper-harness.js';
import { writeEndpointRecord, writeStubLauncher } from './support/stub-launcher.js';
import { fakeRemoteFs, remoteFsHandler } from './support/remote-fs.js';
import { reply, serveConnection, startStubServer } from './support/stub-server.js';
import { copyServerTree, makeStale } from './support/server-copy.js';

const isLinux = process.platform === 'linux';
const REPO = fileURLToPath(new URL('..', import.meta.url));
const GAME = path.join(REPO, 'game.js');
const FENCED_SERVER = path.join(REPO, 'test', 'support', 'fenced-server.js');
const STUB_CHILD = path.join(REPO, 'test', 'support', 'stub-child.js');
const SESSION = 'game-cli-session-7a3f';
const MINTED = new RegExp(`^${SESSION}-[0-9a-f]{8}$`);

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-instances-')));
const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-bin-'));
const stageRoot = path.join(root, 'stages');
const launcher = await writeStubLauncher(binDir, root);
test.after(() => fs.rm(root, { recursive: true, force: true }));
test.after(() => fs.rm(binDir, { recursive: true, force: true }));

const ownStartTicks = () => {
  const stat = readFileSync('/proc/self/stat', 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
};
// The launcher's watcher is a process on this machine; the test's own process stands in for it
const WATCH = isLinux ? `${process.pid} ${ownStartTicks()}` : '1 1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, timeoutMs = 20000, what = 'the condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(50);
  }
  assert.fail(`${what} did not hold within ${timeoutMs}ms`);
}

const runsFromThisCheckout = (pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(REPO);
  } catch {
    return false;
  }
};
const childrenOf = (pid) => execSync(`pgrep -P ${pid} || true`).toString().trim().split('\n').filter(Boolean).map(Number);
function treeOf(pid) {
  const found = [];
  for (const child of childrenOf(pid)) found.push(child, ...treeOf(child));
  return found;
}

function exitOf(proc) {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) resolve(proc.exitCode);
    else proc.once('exit', (code) => resolve(code));
  });
}

function collect(proc) {
  const out = { stdout: '', stderr: '' };
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (text) => { out.stdout += text; });
  proc.stderr.on('data', (text) => { out.stderr += text; });
  return out;
}

const baseEnv = (dir) => ({
  ...process.env,
  CLAUDE_SESSION_ID: SESSION,
  BROFORCE_INSTANCE_CMD: launcher,
  STUB_INSTANCES_ROOT: root,
  STUB_STAGE_ROOT: stageRoot,
  UNITY_INSPECTOR_MCP_CHILD: FENCED_SERVER,
  FENCED_SERVER_WATCH: WATCH,
  XDG_STATE_HOME: dir,
});

// Every process a serve started, killed at the test's end whatever state the test left it in
async function startServe(t, { args = [], env = {}, stateDir = null } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-'));
  const logFile = path.join(dir, 'wrapper.log');
  const proc = spawn(process.execPath, [GAME, 'serve', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...baseEnv(stateDir ?? dir), UNITY_INSPECTOR_MCP_WRAPPER_LOG: logFile, ...env },
  });
  const known = new Set([proc.pid]);
  const readLog = () => {
    try {
      return readFileSync(logFile, 'utf8');
    } catch {
      return '';
    }
  };
  const reaperPid = () => Number(readLog().match(/to reaper (\d+)/)?.[1] ?? 0) || null;
  t.after(async () => {
    for (const pid of [...known]) for (const child of treeOf(pid)) known.add(child);
    if (reaperPid() !== null) known.add(reaperPid());
    for (const pid of known) {
      if (alive(pid) && runsFromThisCheckout(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
    await fs.rm(dir, { recursive: true, force: true });
  });
  const out = collect(proc);
  const exited = exitOf(proc);
  const serve = {
    proc,
    dir,
    stateDir: stateDir ?? dir,
    out,
    exited,
    readLog,
    reaperPid,
    async ready() {
      await until(() => out.stdout.includes('\n') || proc.exitCode !== null, 60000, `serve's ready line (stderr: ${out.stderr})`);
      assert.ok(out.stdout.includes('\n'), `serve exited before its ready line:\n${out.stderr}`);
      for (const pid of treeOf(proc.pid)) known.add(pid);
      return JSON.parse(out.stdout.split('\n')[0]);
    },
    run: (cliArgs, options = {}) => runGame(cliArgs, { stateDir: serve.stateDir, ...options }),
    async reaperDone() {
      await until(() => reaperPid() !== null && !alive(reaperPid()), 30000, 'the reaper\'s end');
    },
  };
  return serve;
}

async function runGame(args, { stateDir, input = null, onStart = null } = {}) {
  const proc = spawn(process.execPath, [GAME, ...args], {
    stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, XDG_STATE_HOME: stateDir },
  });
  const out = collect(proc);
  if (input !== null) proc.stdin.end(input);
  if (onStart) await onStart(proc, out);
  const code = await exitOf(proc);
  return { code, ...out };
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A process that dies holding its socket leaves the file behind
async function deadSocket(socketPath) {
  const dead = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socketPath)}, () => process.kill(process.pid, 'SIGKILL'))`]);
  await exitOf(dead);
  assert.ok(statSync(socketPath).isSocket(), 'the dead server left no socket');
}

async function liveSocket(t, socketPath) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.end('alive\n');
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await new Promise((resolve) => server.listen(socketPath, resolve));
  return server;
}

function answerAt(socketPath) {
  return new Promise((resolve, reject) => {
    let text = '';
    const socket = net.connect(socketPath);
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
}

const tokenOf = (seed) => createHash('sha256').update(seed).digest('hex');

// A game on another machine as the launcher leaves it: the record and the token copy, at a fake inspector
async function placeGame(id, port) {
  const tokenFile = path.join(root, 'tokens', `${id}.token`);
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  await fs.writeFile(tokenFile, `${tokenOf(id)}\n`);
  await fs.mkdir(path.join(root, id, 'profile'), { recursive: true });
  await writeEndpointRecord(path.join(root, id), { host: '127.0.0.1', port, tokenFile, watch: WATCH, state: 'up' });
  // The server keeps a read of the record for 750ms, and serve's own game_state read it as absent
  await sleep(1000);
}

// A fake inspector that answers execute_code with its own name and the code, or holds the code `hold` for holdMs or until release()
async function inspector(t, name, { holdMs = null } = {}) {
  const state = { hello: 'accept', hellos: [], firstLines: [], lines: [] };
  const closes = [];
  const sockets = new Set();
  const timers = new Set();
  const held = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => {
      sockets.delete(socket);
      closes.push(Date.now());
    });
    serveConnection(socket, state, (request, served) => {
      const answer = () => reply(served, request.id, `${name} ran ${request.params?.code}`);
      if (request.params?.code !== 'hold') return answer();
      if (holdMs !== null) timers.add(setTimeout(answer, holdMs));
      else held.add(answer);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    for (const timer of timers) clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    server.close(resolve);
  }));
  const release = () => {
    for (const answer of held) answer();
    held.clear();
  };
  return { port: server.address().port, lines: state.lines, closes, release };
}

// game_state asks a game that answers for its version through execute_code
const codesSent = (fake) => fake.lines
  .filter((line) => line.method === 'execute_code' && !line.params.code.startsWith('return VersionNumber'))
  .map((line) => line.params.code);
async function heldInGame(fake, proc, out) {
  await until(() => codesSent(fake).includes('hold') || proc.exitCode !== null, 30000, 'the held command reaching the game');
  assert.equal(proc.exitCode, null, `the call ended before the game held it:\n${out.stdout}${out.stderr}`);
}
const instanceCalls = async (id) => (await fs.readFile(path.join(root, 'calls.log'), 'utf8').catch(() => ''))
  .split('\n').filter((line) => line.startsWith(`instance ${id} `));
const stopAndRemove = (id) => [`instance ${id} stop`, `instance ${id} remove`];
const reaped = (serve, id) => new RegExp(`Removed instance ${id}, \\d+ms after wrapper \\d+ ended`).test(serve.readLog());
const reapedGone = (serve, id) => new RegExp(`Instance ${id} is already gone: its server saw ${root}/${id} gone and nothing has launched it since, \\d+ms after wrapper \\d+ ended\n.*Removed the server files of instance ${id}, `).test(serve.readLog());

test('serve stays in the foreground after one ready line naming its minted id, its stage and a 0600 socket named by the id\'s last 8 hex digits', { timeout: 120000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t);
  const ready = await serve.ready();

  assert.deepEqual(Object.keys(ready), ['id', 'stage', 'socket']);
  assert.match(ready.id, MINTED);
  assert.equal(ready.stage, path.join(stageRoot, ready.id, 'UMM'));
  assert.equal(ready.socket, path.join(serve.dir, 'unity-inspector-mcp', 'games', `${ready.id.slice(-8)}.sock`));
  const stat = statSync(ready.socket);
  assert.ok(stat.isSocket());
  assert.equal(stat.mode & 0o777, 0o600);

  await sleep(1500);
  assert.equal(serve.proc.exitCode, null, 'serve did not stay in the foreground');
  assert.equal(serve.out.stdout, `${JSON.stringify(ready)}\n`);

  // With no game running game_state answers as an error, its fields printed all the same
  const state = await serve.run(['call', ready.id, 'game_state', '{}']);
  assert.equal(state.code, 1, state.stdout + state.stderr);
  assert.equal(JSON.parse(state.stdout).instance.id, ready.id, 'the ready line names an id the server does not serve');
});

test('with no launcher configured serve still prints its ready line, naming its minted id and a null stage', { timeout: 120000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t, { env: { BROFORCE_INSTANCE_CMD: undefined } });
  const ready = await serve.ready();

  assert.deepEqual(Object.keys(ready), ['id', 'stage', 'socket']);
  assert.match(ready.id, MINTED);
  assert.equal(ready.stage, null);

  serve.proc.kill('SIGTERM');
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
  assert.match(serve.readLog(), new RegExp(`Instance ${ready.id} has nothing to stop: BROFORCE_INSTANCE_CMD is not set`));
});

test('serve kills a wrapper that has not exited within its end wait, and exits', { timeout: 120000, skip: !isLinux }, async (t) => {
  // The stub server ignores the wrapper's stop, which holds the wrapper 3s, past serve's 500ms wait
  const serve = await startServe(t, { env: { UNITY_INSPECTOR_MCP_CHILD: STUB_CHILD, STUB_CHILD_IGNORE_STOP: '1', UNITY_INSPECTOR_MCP_WRAPPER_END_WAIT_MS: '500' } });
  await serve.ready();
  const wrapper = treeOf(serve.proc.pid).find((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('wrapper.js\0--own-instance');
    } catch {
      return false;
    }
  });
  assert.ok(wrapper, 'serve started no wrapper');

  const signaled = Date.now();
  serve.proc.kill('SIGTERM');
  assert.equal(await serve.exited, 0);
  assert.ok(Date.now() - signaled < 2500, `serve took ${Date.now() - signaled}ms to end`);
  assert.equal(alive(wrapper), false, 'the wrapper outlived serve');
  await serve.reaperDone();
  assert.doesNotMatch(serve.readLog(), /Wrapper exiting/, 'the wrapper ended on its own');
});

test('serve --socket listens there, replaces a dead leftover socket and refuses a path a live server holds, starting nothing', { timeout: 120000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-sockets-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const leftover = path.join(dir, 'leftover.sock');
  await deadSocket(leftover);

  const serve = await startServe(t, { args: ['--socket', leftover] });
  const ready = await serve.ready();
  assert.equal(ready.socket, leftover);
  assert.equal(statSync(leftover).mode & 0o777, 0o600);
  const state = await serve.run(['call', '--socket', leftover, 'game_state', '{}']);
  assert.equal(state.code, 1, state.stdout + state.stderr);
  assert.equal(JSON.parse(state.stdout).instance.id, ready.id);

  const held = path.join(dir, 'held.sock');
  await liveSocket(t, held);
  const refused = await startServe(t, { args: ['--socket', held] });
  assert.equal(await refused.exited, 1);
  assert.equal(refused.out.stdout, '');
  assert.match(refused.out.stderr, new RegExp(`A game.js server already listens on ${escapeRe(held)}`));
  assert.equal(refused.readLog(), '', 'a wrapper was started for a path it could not listen on');
  assert.equal(await answerAt(held), 'alive\n', 'the live server\'s socket was removed');
});

test('serve --socket refuses a path that exists and is not a socket before it starts anything, and leaves the file as it was', { timeout: 60000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-sockets-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'notasocket.txt');
  await fs.writeFile(file, 'data\n');
  const callsLog = path.join(root, 'calls.log');
  const callsBefore = await fs.readFile(callsLog, 'utf8').catch(() => '');

  const refused = await startServe(t, { args: ['--socket', file] });
  assert.equal(await refused.exited, 1);
  assert.equal(refused.out.stdout, '');
  assert.match(refused.out.stderr, new RegExp(`^${escapeRe(file)} exists and is not a socket$`, 'm'));
  assert.deepEqual(await fs.readdir(refused.dir), [], 'a wrapper was started: it wrote its log or its claim');
  assert.equal(await fs.readFile(callsLog, 'utf8').catch(() => ''), callsBefore, 'the launcher was called');
  assert.equal(await fs.readFile(file, 'utf8'), 'data\n');
});

test('a serve whose --socket path is taken after its first check refuses it and leaves it: a live server\'s socket still answering, a file as it was', { timeout: 120000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-sockets-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // The stub child holds initialize until the gate appears, so the path is taken between serve's two checks
  const takenWhileHeld = async (socketPath, take) => {
    const gate = path.join(dir, `${path.basename(socketPath)}.gate`);
    const serve = await startServe(t, { args: ['--socket', socketPath], env: { UNITY_INSPECTOR_MCP_CHILD: STUB_CHILD, STUB_CHILD_INIT_GATE: gate } });
    await until(() => serve.readLog() !== '' || serve.proc.exitCode !== null, 30000, 'the wrapper\'s start');
    assert.equal(serve.proc.exitCode, null, `serve ended before it was held:\n${serve.out.stderr}`);
    await take();
    await fs.writeFile(gate, '');
    assert.equal(await serve.exited, 1, serve.out.stderr);
    assert.equal(serve.out.stdout, '');
    await serve.reaperDone();
    return serve;
  };

  const livePath = path.join(dir, 'live.sock');
  const lost = await takenWhileHeld(livePath, () => liveSocket(t, livePath));
  assert.match(lost.out.stderr, new RegExp(`^Cannot listen on ${escapeRe(livePath)}: A game\\.js server already listens on ${escapeRe(livePath)}$`, 'm'));
  assert.equal(await answerAt(livePath), 'alive\n', 'the live server\'s socket was removed');

  const filePath = path.join(dir, 'file.txt');
  const refused = await takenWhileHeld(filePath, () => fs.writeFile(filePath, 'data\n'));
  assert.match(refused.out.stderr, new RegExp(`^Cannot listen on ${escapeRe(filePath)}: ${escapeRe(filePath)} exists and is not a socket$`, 'm'));
  assert.equal(await fs.readFile(filePath, 'utf8'), 'data\n');
});

test('serve removes its socket only once it listens there: never a file it never claimed, as at a signal before the listen, nor a path it refused', { timeout: 30000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-sockets-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const file = path.join(dir, 'file.txt');
  await fs.writeFile(file, 'data\n');
  socketOwner(file).release();
  assert.equal(await fs.readFile(file, 'utf8'), 'data\n', 'an end before the listen removed the file');
  const fileOwner = socketOwner(file);
  await assert.rejects(fileOwner.claim(), { message: `${file} exists and is not a socket` });
  fileOwner.release();
  assert.equal(await fs.readFile(file, 'utf8'), 'data\n', 'an end after the refusal removed the file');

  const livePath = path.join(dir, 'live.sock');
  await liveSocket(t, livePath);
  const liveOwner = socketOwner(livePath);
  await assert.rejects(liveOwner.claim(), { message: `A game.js server already listens on ${livePath}` });
  liveOwner.release();
  assert.equal(await answerAt(livePath), 'alive\n', 'an end after the refusal removed the live server\'s socket');

  const leftover = path.join(dir, 'leftover.sock');
  await deadSocket(leftover);
  const owner = socketOwner(leftover);
  await owner.claim();
  assert.equal(existsSync(leftover), false, 'the dead leftover socket was kept');
  const server = net.createServer();
  t.after(() => server.close());
  await owner.listen(server);
  assert.ok(statSync(leftover).isSocket());
  owner.release();
  assert.equal(existsSync(leftover), false, 'the end left the socket it listened on');
});

test('a dead socket another serve replaces with a live one while it is checked is refused, never unlinked', { timeout: 30000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-sockets-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const socketPath = path.join(dir, 'raced.sock');
  await deadSocket(socketPath);

  let checks = 0;
  const live = async (checked) => {
    checks += 1;
    if (checks === 1) {
      // The other serve's claim and listen land after this check found the socket dead
      await fs.unlink(checked);
      await liveSocket(t, checked);
      return false;
    }
    return answerAt(checked).then(() => true, () => false);
  };
  await assert.rejects(socketOwner(socketPath, { live }).claim(), { message: `A game.js server already listens on ${socketPath}` });
  assert.equal(checks, 2);
  assert.equal(await answerAt(socketPath), 'alive\n', 'the other serve\'s live socket was removed');
});

test('serve ignores a client line of null, a number, an array or no JSON at all, and answers the next call', { timeout: 120000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();

  const raw = net.connect(socket);
  t.after(() => raw.destroy());
  raw.on('error', () => {});
  let received = '';
  raw.setEncoding('utf8');
  raw.on('data', (text) => { received += text; });
  await new Promise((resolve) => raw.once('connect', resolve));
  raw.write('null\n42\n[1,2]\n"text"\nnot json\n{"jsonrpc":"2.0","id":7,"method":"tools/list","params":{}}\n');
  await until(() => received.includes('\n') || serve.proc.exitCode !== null, 30000, 'the answer to the raw connection\'s tools/list');
  assert.equal(serve.proc.exitCode, null, `serve ended on a garbage line:\n${serve.out.stderr}`);
  const answer = JSON.parse(received.split('\n')[0]);
  assert.equal(answer.id, 7);
  assert.ok(answer.result.tools.some((tool) => tool.name === 'game_state'));

  const state = await serve.run(['call', id, 'game_state', '{}']);
  assert.equal(state.code, 1, state.stdout + state.stderr);
  assert.equal(JSON.parse(state.stdout).instance.id, id);
});

test('two calls in flight on one connection are each answered there under their own id, the unheld one first', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();
  await placeGame(id, fake.port);

  const raw = net.connect(socket);
  t.after(() => raw.destroy());
  raw.on('error', () => {});
  let received = '';
  raw.setEncoding('utf8');
  raw.on('data', (text) => { received += text; });
  const answers = () => received.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  await new Promise((resolve) => raw.once('connect', resolve));
  raw.write([
    { jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'execute_code', arguments: { code: 'hold' } } },
    { jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'list_test_scripts', arguments: {} } },
  ].map((message) => `${JSON.stringify(message)}\n`).join(''));

  await until(() => answers().length > 0 && codesSent(fake).includes('hold'), 30000, 'the unheld call\'s answer with the other held in the game');
  assert.deepEqual(answers().map((answer) => answer.id), [42]);
  assert.ok(JSON.parse(answers()[0].result.content[0].text).scripts.some((script) => script.name === 'bros.json'), received);

  fake.release();
  await until(() => answers().length > 1, 30000, 'the held call\'s answer');
  assert.deepEqual(answers().map((answer) => answer.id), [42, 41]);
  assert.match(answers()[1].result.content[0].text, /game-a ran hold/);
});

test('call by id and by --socket takes inline, @file and stdin arguments, prints the result\'s text and exits 0, 1 or 2', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();
  await placeGame(id, fake.port);

  const inline = await serve.run(['call', id, 'execute_code', '{"code":"inline"}']);
  assert.equal(inline.code, 0, inline.stderr);
  assert.match(inline.stdout, /game-a ran inline/);
  assert.equal(inline.stderr, '');

  const argsFile = path.join(serve.dir, 'args.json');
  await fs.writeFile(argsFile, '{"code":"from a file"}');
  const fromFile = await serve.run(['call', '--socket', socket, 'execute_code', `@${argsFile}`]);
  assert.equal(fromFile.code, 0, fromFile.stderr);
  assert.match(fromFile.stdout, /game-a ran from a file/);

  const fromStdin = await serve.run(['call', id.slice(-8), 'execute_code', '-'], { input: '{"code":"from stdin"}' });
  assert.equal(fromStdin.code, 0, fromStdin.stderr);
  assert.match(fromStdin.stdout, /game-a ran from stdin/);
  assert.deepEqual(codesSent(fake), ['inline', 'from a file', 'from stdin']);

  const refused = await serve.run(['call', id, 'ping', '{"bogus":1}']);
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /bogus/);

  for (const bad of [
    ['call', id, 'ping', 'not json'],
    ['call', id, 'ping', '[1]'],
    ['call', id, 'ping'],
    ['call', 'not-an-id!', 'ping', '{}'],
    ['call', id, 'ping', `@${path.join(serve.dir, 'missing.json')}`],
    ['fetch', id],
  ]) {
    const usage = await serve.run(bad);
    assert.equal(usage.code, 2, bad.join(' '));
    assert.equal(usage.stdout, '', bad.join(' '));
    assert.match(usage.stderr, /^Usage:\n {2}node game\.js serve /m, bad.join(' '));
  }

  const nobody = await serve.run(['call', '0badf00d', 'ping', '{}']);
  assert.equal(nobody.code, 2);
  assert.match(nobody.stderr, /^No game\.js server answers at .*0badf00d\.sock: ENOENT$/m);
  assert.deepEqual(codesSent(fake), ['inline', 'from a file', 'from stdin'], 'a refused call reached the game');
});

const staleNotice = (advice) => `The server's code changed on disk after this server started (lib/log-delta.js), so it is running older code than its checkout${advice}`;
const FORGOTTEN_TARGET = 'A game target declared with launch_game { remote } is forgotten by a restart and has to be declared again.';

test('a call on a server whose code changed after it started prints the tool\'s reply alone on stdout and the notice on stderr', { timeout: 120000, skip: !isLinux }, async (t) => {
  const copy = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-copy-'));
  t.after(() => fs.rm(copy, { recursive: true, force: true }));
  await fs.mkdir(path.join(copy, 'test'));
  copyServerTree(copy, ['scripts', 'test/support']);
  const serve = await startServe(t, { env: { UNITY_INSPECTOR_MCP_CHILD: path.join(copy, 'test', 'support', 'fenced-server.js') } });
  const { id } = await serve.ready();
  const fresh = await serve.run(['call', id, 'list_test_scripts', '{}']);
  assert.equal(fresh.code, 0, fresh.stderr);
  assert.equal(fresh.stderr, '');

  makeStale(copy);
  const listed = await serve.run(['call', id, 'list_test_scripts', '{}']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout), JSON.parse(fresh.stdout));
  assert.equal(listed.stderr, `${staleNotice('. This call ran, so do not repeat it. Call restart_server once no other call is running.')}\n`);

  const state = await serve.run(['call', id, 'game_state', '{}']);
  assert.equal(state.code, 1, state.stdout + state.stderr);
  assert.equal(JSON.parse(state.stdout).instance.id, id);
  assert.equal(state.stderr, `${staleNotice(' and can refuse files the newer code wrote. Call restart_server once no other call is running, then repeat this call unless it may already have acted.')}\n`);

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
  assert.equal(JSON.parse(stopped.stdout).success, true, stopped.stdout);
  assert.match(stopped.stderr, /^The server's code changed on disk after this server started \(lib\/log-delta\.js\)/);
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
});

test('the first call after a crash respawn prints the tool\'s reply alone on stdout and the forgotten-target sentence on stderr, and the next call none', { timeout: 120000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t);
  const { id } = await serve.ready();
  const child = treeOf(serve.proc.pid).find((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('fenced-server.js');
    } catch {
      return false;
    }
  });
  assert.ok(child, 'serve started no server process');
  process.kill(child, 'SIGKILL');
  await until(() => serve.readLog().includes('Auto-respawn complete'), 30000, 'the respawn');

  const first = await serve.run(['call', id, 'list_test_scripts', '{}']);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  assert.ok(JSON.parse(first.stdout).scripts.some((script) => script.name === 'bros.json'), first.stdout);
  assert.equal(first.stderr, `${FORGOTTEN_TARGET}\n`);

  const next = await serve.run(['call', id, 'list_test_scripts', '{}']);
  assert.equal(next.code, 0, next.stdout + next.stderr);
  assert.deepEqual(JSON.parse(next.stdout), JSON.parse(first.stdout));
  assert.equal(next.stderr, '');
});

test('a call signaled before its answer cancels its command in the server, and the server answers the next call', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id } = await serve.ready();
  await placeGame(id, fake.port);

  const canceled = await serve.run(['call', id, 'execute_code', '{"code":"hold"}'], {
    onStart: async (proc, out) => {
      await heldInGame(fake, proc, out);
      proc.kill('SIGINT');
    },
  });
  assert.equal(canceled.code, 1);
  assert.match(canceled.stderr, /^Canceled: SIGINT arrived before execute_code was answered$/m);
  // The server drops the connection a canceled command runs on, which is how the game hears of it
  await until(() => fake.closes.length > 0, 10000, 'the canceled command\'s connection closing');

  const next = await serve.run(['call', id, 'execute_code', '{"code":"after"}']);
  assert.equal(next.code, 0, next.stderr);
  assert.match(next.stdout, /game-a ran after/);
});

test('a call whose server ends without answering it exits 2, saying the connection closed', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();
  await placeGame(id, fake.port);

  const held = await serve.run(['call', id, 'execute_code', '{"code":"hold"}'], {
    onStart: async (proc, out) => {
      await heldInGame(fake, proc, out);
      serve.proc.kill('SIGKILL');
    },
  });
  assert.equal(held.code, 2, held.stderr);
  assert.equal(held.stdout, '');
  assert.match(held.stderr, new RegExp(`^The server at ${escapeRe(socket)} closed the connection before answering execute_code$`, 'm'));
  await serve.reaperDone();
});

test('tools lists every tool with its description, or one tool\'s whole definition, and restart_server through call keeps the instance', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id } = await serve.ready();
  await placeGame(id, fake.port);

  const listed = await serve.run(['tools', id]);
  assert.equal(listed.code, 0, listed.stderr);
  const lines = listed.stdout.trim().split('\n');
  assert.ok(lines.length > 20, listed.stdout);
  assert.ok(lines.includes('restart_server: Restart the Unity Inspector MCP server to pick up code changes in index.js. Use after modifying the MCP server source.'));
  assert.ok(lines.some((line) => /^stop_game: \S/.test(line)));

  const one = await serve.run(['tools', id, 'stop_game']);
  assert.equal(one.code, 0, one.stderr);
  const definition = JSON.parse(one.stdout);
  assert.equal(definition.name, 'stop_game');
  assert.equal(definition.inputSchema.properties.remove.type, 'boolean');

  const missing = await serve.run(['tools', id, 'no_such_tool']);
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /no tool "no_such_tool"/);

  const restarted = await serve.run(['call', id, 'restart_server', '{}']);
  assert.equal(restarted.code, 0, restarted.stderr);
  assert.equal(JSON.parse(restarted.stdout).success, true);
  const state = await serve.run(['call', id, 'game_state', '{}']);
  assert.equal(JSON.parse(state.stdout).instance.id, id);
  const after = await serve.run(['call', id, 'execute_code', '{"code":"after the restart"}']);
  assert.equal(after.code, 0, after.stderr);
  assert.deepEqual(codesSent(fake), ['after the restart']);
});

test('stop sends stop_game { remove: true }, prints its result and ends the server, and the reaper leaves the launcher alone for the removed id', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();
  await placeGame(id, fake.port);

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.equal(JSON.parse(stopped.stdout).success, true, stopped.stdout);
  assert.deepEqual(await instanceCalls(id), stopAndRemove(id), 'stop_game { remove: true } did not reach the launcher');
  assert.equal(await serve.exited, 0);
  assert.equal(existsSync(socket), false, 'the socket was left behind');

  await serve.reaperDone();
  assert.deepEqual(await instanceCalls(id), stopAndRemove(id));
  assert.ok(reapedGone(serve, id), serve.readLog());
});

test('a stop whose client goes away before the answer still ends the server, and the reaper leaves the launcher alone for the removed id', { timeout: 120000, skip: !isLinux }, async (t) => {
  const controls = ['stop-held', 'stop-holding', 'stop-released'].map((name) => path.join(root, name));
  t.after(async () => {
    await fs.writeFile(controls[2], '');
    for (const file of controls.slice(0, 2)) await fs.rm(file, { force: true });
  });
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();
  await placeGame(id, fake.port);
  await fs.writeFile(controls[0], '');

  const stopper = await serve.run(['stop', id], {
    onStart: async (proc) => {
      await until(() => existsSync(controls[1]) || proc.exitCode !== null, 30000, 'the launcher holding the stop');
      assert.equal(proc.exitCode, null, 'the stop ended before the launcher held it');
      proc.kill('SIGKILL');
    },
  });
  assert.equal(stopper.code, null);
  await sleep(500);
  assert.equal(serve.proc.exitCode, null, 'the server ended while its stop was held');
  await fs.writeFile(controls[2], '');

  const ended = await Promise.race([serve.exited, sleep(30000).then(() => 'still running')]);
  assert.equal(ended, 0, 'the server outlived its stop');
  assert.equal(existsSync(socket), false, 'the socket was left behind');
  await serve.reaperDone();
  assert.deepEqual(await instanceCalls(id), stopAndRemove(id));
  assert.ok(reapedGone(serve, id), serve.readLog());
});

test('the idle limit ends the server, not while a call runs, and the reaper stops and removes the id', { timeout: 120000, skip: !isLinux }, async (t) => {
  // An idle limit of 9s and a call the game holds for 14s, started at once
  const fake = await inspector(t, 'game-a', { holdMs: 14000 });
  const serve = await startServe(t, { args: ['--idle', '0.15'] });
  const { id, socket } = await serve.ready();
  const readyAt = Date.now();
  await placeGame(id, fake.port);

  const held = serve.run(['call', id, 'execute_code', '{"code":"hold"}']);
  await sleep(Math.max(0, readyAt + 11000 - Date.now()));
  assert.equal(serve.proc.exitCode, null, 'the idle limit ended the server with a call running');
  const answered = await held;
  assert.equal(answered.code, 0, answered.stderr);
  assert.match(answered.stdout, /game-a ran hold/);
  const answeredAt = Date.now();

  assert.equal(await serve.exited, 0);
  assert.ok(Date.now() - answeredAt >= 7000, `the server ended ${Date.now() - answeredAt}ms after its last call`);
  assert.equal(existsSync(socket), false);
  await serve.reaperDone();
  assert.deepEqual(await instanceCalls(id), stopAndRemove(id));
  assert.ok(reaped(serve, id), serve.readLog());
});

test('a signal ends the server, failing the call it had running, and the reaper stops and removes the id', { timeout: 120000, skip: !isLinux }, async (t) => {
  const fake = await inspector(t, 'game-a');
  const serve = await startServe(t);
  const { id, socket } = await serve.ready();
  await placeGame(id, fake.port);

  const held = await serve.run(['call', id, 'execute_code', '{"code":"hold"}'], {
    onStart: async (proc, out) => {
      await heldInGame(fake, proc, out);
      serve.proc.kill('SIGTERM');
    },
  });
  assert.equal(held.code, 1);
  assert.match(held.stderr, /The game\.js server ended \(SIGTERM\) before this call was answered/);
  assert.equal(await serve.exited, 0);
  assert.equal(existsSync(socket), false);
  await serve.reaperDone();
  assert.deepEqual(await instanceCalls(id), stopAndRemove(id));
  assert.ok(reaped(serve, id), serve.readLog());
});

test('two servers at once each answer by their own id from their own game, and a call held in one game holds up no other call on either server', { timeout: 180000, skip: !isLinux }, async (t) => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-shared-'));
  t.after(() => fs.rm(stateDir, { recursive: true, force: true }));
  const fakes = [await inspector(t, 'game-a'), await inspector(t, 'game-b')];
  const serves = [await startServe(t, { stateDir }), await startServe(t, { stateDir })];
  const ids = [];
  for (const serve of serves) ids.push((await serve.ready()).id);
  assert.notEqual(ids[0], ids[1]);
  await placeGame(ids[0], fakes[0].port);
  await placeGame(ids[1], fakes[1].port);

  const games = ['a', 'b', 'a', 'b'];
  const calls = await Promise.all(games.map((which, at) => runGame(
    ['call', ids[which === 'a' ? 0 : 1], 'execute_code', JSON.stringify({ code: `${which}-${at}` })],
    { stateDir },
  )));
  for (const [at, which] of games.entries()) {
    assert.equal(calls[at].code, 0, calls[at].stderr);
    assert.match(calls[at].stdout, new RegExp(`game-${which} ran ${which}-${at}\\b`));
    for (const other of [0, 1, 2, 3].filter((index) => index !== at)) {
      assert.doesNotMatch(calls[at].stdout, new RegExp(`ran ${games[other]}-${other}\\b`));
    }
  }
  assert.deepEqual(codesSent(fakes[0]).sort(), ['a-0', 'a-2']);
  assert.deepEqual(codesSent(fakes[1]).sort(), ['b-1', 'b-3']);

  let markHeld;
  const isHeld = new Promise((resolve) => { markHeld = resolve; });
  const heldCall = runGame(['call', ids[0], 'execute_code', '{"code":"hold"}'], {
    stateDir,
    onStart: async (proc, out) => {
      await heldInGame(fakes[0], proc, out);
      markHeld(proc);
    },
  });
  const heldProc = await Promise.race([isHeld, heldCall.then(() => assert.fail('the held call ended before the game held it'))]);
  const sameServer = await runGame(['call', ids[0], 'list_test_scripts', '{}'], { stateDir });
  const otherServer = await runGame(['call', ids[1], 'execute_code', '{"code":"b-during"}'], { stateDir });
  assert.equal(heldProc.exitCode, null, 'the held call ended before the other calls were answered');
  assert.equal(sameServer.code, 0, sameServer.stderr);
  assert.ok(JSON.parse(sameServer.stdout).scripts.some((script) => script.name === 'bros.json'), sameServer.stdout);
  assert.doesNotMatch(sameServer.stdout, /game-[ab] ran/);
  assert.equal(otherServer.code, 0, otherServer.stderr);
  assert.match(otherServer.stdout, /game-b ran b-during\b/);
  assert.doesNotMatch(otherServer.stdout, /hold/);

  fakes[0].release();
  const held = await heldCall;
  assert.equal(held.code, 0, held.stderr);
  assert.match(held.stdout, /game-a ran hold\b/);
  assert.doesNotMatch(held.stdout, /b-during|"scripts"/);
  assert.deepEqual(codesSent(fakes[0]).sort(), ['a-0', 'a-2', 'hold']);
  assert.deepEqual(codesSent(fakes[1]).sort(), ['b-1', 'b-3', 'b-during']);

  for (const [at, id] of ids.entries()) {
    const state = await runGame(['call', id, 'game_state', '{}'], { stateDir });
    assert.equal(JSON.parse(state.stdout).instance.id, id);
    assert.equal(JSON.parse(state.stdout).remote.port, fakes[at].port);
  }
});

test('a wrapper that refuses to start leaves serve exiting 1 with its text and no ready line, and a usage error exits 2', { timeout: 60000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t, { env: { CLAUDE_SESSION_ID: '' } });
  assert.equal(await serve.exited, 1);
  assert.equal(serve.out.stdout, '');
  assert.match(serve.out.stderr, /^wrapper\.js --own-instance mints its instance id from CLAUDE_SESSION_ID, which is not set$/m);
  assert.equal(existsSync(path.join(serve.dir, 'unity-inspector-mcp', 'games')), false);

  for (const bad of [['--idle', '0'], ['--idle', 'soon'], ['--socket', ''], ['extra']]) {
    const usage = await runGame(['serve', ...bad], { stateDir: serve.dir });
    assert.equal(usage.code, 2, bad.join(' '));
    assert.equal(usage.stdout, '');
    assert.match(usage.stderr, /^Usage:$/m);
  }
});

test('node game, without its .js, runs game.js: a bad command prints the usage error and exits 2', { timeout: 30000 }, async () => {
  for (const [args, cwd] of [[[path.join(REPO, 'game'), 'bogus'], os.tmpdir()], [['game', 'bogus'], REPO]]) {
    const proc = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = collect(proc);
    const code = await new Promise((resolve) => proc.once('close', resolve));
    assert.equal(code, 2, `node ${args.join(' ')}: ${out.stderr}`);
    assert.equal(out.stdout, '');
    assert.match(out.stderr, /^Unknown command bogus\nUsage:\n {2}node game\.js serve /);
  }
});

// A game the server must never reach: it records every connection, hello or not
async function decoyGame(t) {
  const decoy = await startStubServer((request, socket) => reply(socket, request.id, 'a decoy answered'));
  t.after(() => decoy.close());
  return decoy;
}

function assertUnreached(decoys, when) {
  for (const [at, decoy] of decoys.entries()) {
    assert.equal(decoy.connectionCount, 0, `decoy ${at} took a connection ${when}`);
    assert.deepEqual(decoy.firstLines, [], `decoy ${at} was sent a line ${when}`);
  }
}

async function snapshotDir(dir) {
  const entries = [];
  for (const name of (await fs.readdir(dir, { recursive: true })).sort()) {
    const file = path.join(dir, name);
    const stat = await fs.stat(file);
    entries.push([name, stat.mtimeMs, stat.isFile() ? await fs.readFile(file, 'utf8') : null]);
  }
  return entries;
}

// The server's own launch, through the stub launcher, of a game it places at the fake on port
async function launchOwn(t, serve, id, port) {
  const controls = { 'endpoint-watch': WATCH, 'endpoint-port': String(port), 'endpoint-token': tokenOf(`own-${id}`) };
  t.after(async () => {
    for (const name of Object.keys(controls)) await fs.rm(path.join(root, name), { force: true });
  });
  for (const [name, text] of Object.entries(controls)) await fs.writeFile(path.join(root, name), text);
  const launched = await serve.run(['call', id, 'launch_game', '{}']);
  assert.equal(launched.code, 0, launched.stdout + launched.stderr);
  assert.equal(JSON.parse(launched.stdout).success, true, launched.stdout);
}

const plainSessionCalls = async () => (await fs.readFile(path.join(root, 'calls.log'), 'utf8').catch(() => ''))
  .split('\n').filter((line) => new RegExp(`^instance ${SESSION} (stop|remove|launch|status)\\b`).test(line));

test('a served id reaches no game but its own: neither UNITY_INSPECTOR_PORT and UNITY_INSPECTOR_HOST nor the session id\'s own instance is dialed, before or after its own launch', { timeout: 180000, skip: !isLinux }, async (t) => {
  const decoys = [await decoyGame(t), await decoyGame(t)];
  const sessionDir = path.join(root, SESSION);
  t.after(() => fs.rm(sessionDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(sessionDir, 'profile'), { recursive: true });
  await fs.writeFile(path.join(sessionDir, 'port'), `${decoys[1].port}\n`);
  const sessionToken = path.join(sessionDir, 'session.token');
  await fs.writeFile(sessionToken, `${tokenOf(SESSION)}\n`);
  await writeEndpointRecord(sessionDir, { host: '127.0.0.1', port: decoys[1].port, tokenFile: sessionToken, watch: WATCH, state: 'up' });
  await fs.writeFile(path.join(sessionDir, 'owner.pid'), `${WATCH}\n`);
  const sessionBefore = await snapshotDir(sessionDir);
  const own = await inspector(t, 'own-game');
  const serve = await startServe(t, { env: { UNITY_INSPECTOR_PORT: String(decoys[0].port), UNITY_INSPECTOR_HOST: '127.0.0.1' } });
  const { id } = await serve.ready();
  const noPort = new RegExp(`No inspector port is known for instance ${id} yet`);

  const state = await serve.run(['call', id, 'game_state', '{}']);
  assertUnreached(decoys, 'by game_state');
  assert.doesNotMatch(state.stdout, /a decoy answered/);
  assert.equal(state.code, 1, state.stdout + state.stderr);
  const body = JSON.parse(state.stdout);
  assert.equal(body.target, 'instance');
  assert.equal(body.port, null);
  assert.match(body.message, noPort);
  const ping = await serve.run(['call', id, 'ping', '{}']);
  assert.equal(ping.code, 1, ping.stdout + ping.stderr);
  assert.match(ping.stdout, noPort);
  const waited = await serve.run(['call', id, 'wait_for_game', '{"timeout":1,"interval":0.5}']);
  assert.equal(waited.code, 1, waited.stdout + waited.stderr);
  assert.equal(JSON.parse(waited.stdout).state, 'no-port');
  assertUnreached(decoys, 'before the launch');

  await launchOwn(t, serve, id, own.port);
  const ran = await serve.run(['call', id, 'execute_code', '{"code":"mine"}']);
  assert.equal(ran.code, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /own-game ran mine/);
  const pinged = await serve.run(['call', id, 'ping', '{}']);
  assert.equal(pinged.code, 0, pinged.stdout + pinged.stderr);
  assertUnreached(decoys, 'after the launch');

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
  assertUnreached(decoys, 'after the stop');
  assert.deepEqual(await plainSessionCalls(), [], 'the launcher was handed the plain session id');
  assert.deepEqual(await snapshotDir(sessionDir), sessionBefore, 'the session id\'s own instance changed');
});

test('with no launcher configured a served id reaches no game: game_state answers target: null, and ping and wait_for_game are refused', { timeout: 120000, skip: !isLinux }, async (t) => {
  const decoy = await decoyGame(t);
  const serve = await startServe(t, { env: { BROFORCE_INSTANCE_CMD: undefined, UNITY_INSPECTOR_PORT: String(decoy.port), UNITY_INSPECTOR_HOST: '127.0.0.1' } });
  const { id } = await serve.ready();

  const state = await serve.run(['call', id, 'game_state', '{}']);
  assert.equal(state.code, 0, state.stdout + state.stderr);
  const body = JSON.parse(state.stdout);
  assert.equal(body.target, null);
  assert.ok(body.instanceReason.startsWith('BROFORCE_INSTANCE_CMD is not set'), body.instanceReason);
  for (const [tool, args] of [['ping', '{}'], ['wait_for_game', '{"timeout":1,"interval":0.5}']]) {
    const refused = await serve.run(['call', id, tool, args]);
    assert.equal(refused.code, 1, `${tool}: ${refused.stdout}${refused.stderr}`);
    assert.match(refused.stdout, /^Error: This server serves only its own game instance, which UNITY_INSPECTOR_INSTANCE_ID names, and has none: BROFORCE_INSTANCE_CMD is not set/, tool);
  }
  assertUnreached([decoy], 'with no launcher');
});

test('stop on a server with no usable instance exits 1, saying the server ended, and serve exits 0', { timeout: 120000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t, { env: { BROFORCE_INSTANCE_CMD: undefined } });
  const { id } = await serve.ready();

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 1, stopped.stdout + stopped.stderr);
  assert.match(stopped.stdout, /^Error: This server serves only its own game instance, which UNITY_INSPECTOR_INSTANCE_ID names, and has none: /);
  assert.doesNotMatch(stopped.stdout, /The game\.js server has ended/);
  assert.equal(stopped.stderr, 'The game.js server has ended. Its own instance, if it has one, is stopped and removed as the server ends.\n');
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
  assert.match(serve.readLog(), new RegExp(`Removed the server files of instance ${id}, `));
});

test('stop with nothing launched on a usable instance exits 0 with no launcher stop or remove, and serve exits 0', { timeout: 120000, skip: !isLinux }, async (t) => {
  const serve = await startServe(t);
  const { id } = await serve.ready();

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
  const answer = JSON.parse(stopped.stdout);
  assert.equal(answer.success, true, stopped.stdout);
  assert.equal(answer.removed, true, stopped.stdout);
  assert.match(answer.message, new RegExp(`^Instance ${id} is already gone: ${root}/${id} does not exist and no game or launch of it is running, so the configured launcher was not asked to stop or remove it\\.$`));
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
  assert.deepEqual(await instanceCalls(id), []);
  assert.ok(reapedGone(serve, id), serve.readLog());
});

// One hello and one ping on a connection of its own, as a fresh client makes them
function pingAfresh(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let buffer = '';
    const answers = [];
    socket.setEncoding('utf8');
    socket.on('error', reject);
    socket.on('data', (text) => {
      buffer += text;
      let at;
      while ((at = buffer.indexOf('\n')) !== -1) {
        answers.push(JSON.parse(buffer.slice(0, at)));
        buffer = buffer.slice(at + 1);
        if (answers.length === 1) socket.write(`${JSON.stringify({ id: 'fresh-ping', method: 'ping', params: {} })}\n`);
        else {
          socket.destroy();
          resolve(answers);
        }
      }
    });
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 'fresh-hello', method: 'hello', params: { token: null, protocol: 1 } })}\n`));
  });
}

test('stop on a declared remote exits 0, saying the server ended and the remote game was left running, which it was, and serve exits 0', { timeout: 120000, skip: !isLinux }, async (t) => {
  const remoteGame = await inspector(t, 'remote-game');
  const serve = await startServe(t);
  const { id } = await serve.ready();
  const tokenFile = path.join(serve.dir, 'remote.token');
  await fs.writeFile(tokenFile, `${tokenOf('remote')}\n`);
  const declared = await serve.run(['call', id, 'launch_game', JSON.stringify({ remote: { host: '127.0.0.1', port: remoteGame.port, tokenFile } })]);
  assert.equal(declared.code, 0, declared.stdout + declared.stderr);
  assert.equal(JSON.parse(declared.stdout).target, 'remote');
  const sentBefore = remoteGame.lines.length;

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
  assert.match(JSON.parse(stopped.stdout).message, /^Nothing was stopped: /);
  assert.equal(stopped.stderr, 'The game.js server has ended, leaving the remote game it pointed at running. Its own instance, if it has one, is stopped and removed as the server ends.\n');
  assert.equal(await serve.exited, 0);
  assert.deepEqual(remoteGame.lines.slice(sentBefore), [], 'the stop sent the remote game a command');
  assert.ok(remoteGame.lines.every((line) => !/stop|quit|exit/i.test(line.method)), JSON.stringify(remoteGame.lines));
  const [hello, ping] = await pingAfresh(remoteGame.port);
  assert.equal(hello.success, true);
  assert.equal(ping.success, true, 'the remote game no longer answers');

  await serve.reaperDone();
  assert.ok(reaped(serve, id), serve.readLog());
});

test('stop exits 1 when the launcher\'s stop of the instance fails, and serve still exits 0', { timeout: 120000, skip: !isLinux }, async (t) => {
  const control = path.join(root, 'stop-fails');
  t.after(() => fs.rm(control, { force: true }));
  const serve = await startServe(t);
  const { id } = await serve.ready();
  await fs.mkdir(path.join(root, id, 'profile'), { recursive: true });
  await fs.writeFile(control, '');

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 1, stopped.stdout + stopped.stderr);
  assert.equal(JSON.parse(stopped.stdout).success, false, stopped.stdout);
  assert.doesNotMatch(stopped.stderr, /The game\.js server has ended/);
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
});

test('stop exits 1 while the server\'s target waits on the launcher\'s --help, and serve still exits 0 with nothing stopped', { timeout: 120000, skip: !isLinux }, async (t) => {
  const control = path.join(root, 'help-fails');
  t.after(() => fs.rm(control, { force: true }));
  await fs.writeFile(control, '');
  const serve = await startServe(t);
  const { id } = await serve.ready();

  const stopped = await serve.run(['stop', id]);
  assert.equal(stopped.code, 1, stopped.stdout + stopped.stderr);
  assert.match(stopped.stdout, new RegExp(`^Error: This server has no target yet: this session has instance ${id} of its own, and the configured launcher did not answer \`--help\` \\(it exited with status 3\\)`));
  assert.doesNotMatch(stopped.stdout + stopped.stderr, /stopped and removed as the server ends/);
  assert.doesNotMatch(stopped.stderr, /The game\.js server has ended/);
  assert.equal(await serve.exited, 0);
  await serve.reaperDone();
  assert.deepEqual(await instanceCalls(id), [], 'the reaper handed the launcher an instance verb');
  assert.match(serve.readLog(), new RegExp(`Instance ${id} has nothing to stop: `));
});

const STORE_SETTINGS = ['UNITY_INSPECTOR_LAUNCHES_DIR', 'UNITY_INSPECTOR_TEST_RESULTS_DIR', 'UNITY_INSPECTOR_REMOTE_DIR'];

// Where the server keeps its files: folders the settings name, or with the settings unset their defaults in its state directory
function storeFolders(dir, { settings }) {
  const base = settings ? path.join(dir, 'stores') : path.join(dir, 'unity-inspector-mcp');
  const folders = { launches: path.join(base, 'launches'), results: path.join(base, settings ? 'results' : 'test-results'), remote: path.join(base, 'remote') };
  const env = settings
    ? { UNITY_INSPECTOR_LAUNCHES_DIR: folders.launches, UNITY_INSPECTOR_TEST_RESULTS_DIR: folders.results, UNITY_INSPECTOR_REMOTE_DIR: folders.remote }
    : Object.fromEntries(STORE_SETTINGS.map((name) => [name, undefined]));
  const of = (id) => [
    path.join(folders.launches, `${id}.json`),
    path.join(folders.launches, `${id}.instance.stderr`),
    path.join(folders.results, id),
    path.join(folders.remote, id),
  ];
  return { env, of };
}

for (const [ending, settings, end, args = []] of [
  ['a stop that succeeded', true, async (serve, id) => {
    const stopped = await serve.run(['stop', id]);
    assert.equal(stopped.code, 0, stopped.stdout + stopped.stderr);
  }],
  ['SIGTERM', true, (serve) => serve.proc.kill('SIGTERM')],
  ['a SIGKILL of serve, with the stores in their default folders,', false, (serve) => serve.proc.kill('SIGKILL')],
  ['the idle limit', true, async (serve) => assert.equal(await serve.exited, 0), ['--idle', '0.15']],
]) {
  test(`after ${ending} the reaper removes the files the server wrote for its id, and no other id's, leaving its own log`, { timeout: 180000, skip: !isLinux }, async (t) => {
    const remote = fakeRemoteFs();
    remote.write(remote.playerLog, 'a line the game logged\n');
    const game = await startStubServer(remoteFsHandler(remote));
    t.after(() => game.close());
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-stores-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const stores = storeFolders(dir, { settings });
    const serve = await startServe(t, { args, stateDir: dir, env: stores.env });
    const { id } = await serve.ready();

    await launchOwn(t, serve, id, game.port);
    const script = path.join(serve.dir, 'probe.json');
    await fs.writeFile(script, JSON.stringify({ name: 'probe', steps: [{ command: 'ping' }] }));
    const ran = await serve.run(['call', id, 'run_test_script', JSON.stringify({ script })]);
    assert.ok(JSON.parse(ran.stdout).resultsFile, ran.stdout + ran.stderr);
    const read = await serve.run(['call', id, 'read_log', '{}']);
    assert.equal(read.code, 0, read.stdout + read.stderr);
    assert.match(read.stdout, /a line the game logged/);
    for (const file of stores.of(id)) assert.equal(existsSync(file), true, `the server never wrote ${file}`);

    const others = [SESSION, `${SESSION}-0badf00d`, `${id}-0badf00d`].flatMap((other) => stores.of(other));
    for (const file of others) {
      const leaf = file.endsWith('.json') || file.endsWith('.stderr') ? file : path.join(file, 'kept');
      await fs.mkdir(path.dirname(leaf), { recursive: true });
      await fs.writeFile(leaf, 'another id\'s\n');
    }
    assert.equal(serve.proc.exitCode, null, 'the server ended before every store was written');

    await end(serve, id);
    await serve.reaperDone();
    for (const file of stores.of(id)) assert.equal(existsSync(file), false, `${file} was left`);
    for (const file of others) assert.equal(existsSync(file), true, `${file}, another id's, was removed`);
    assert.match(serve.readLog(), new RegExp(`Removed the server files of instance ${id}, \\d+ms after wrapper \\d+ ended`));
  });
}
