import { NO_OP_LAUNCH_CMD } from './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import { existsSync, readdirSync, readFileSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { writeStubLauncher } from './support/stub-launcher.js';
import { until } from './support/until.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const isLinux = process.platform === 'linux';
const TIMEOUT_MS = 60000;
// What `nix-shell --run "<command>"` does around the command: bash runs it in the foreground and deletes the temp dir it named once bash exits
const NIX_SHELL_LIKE = 'trap \'rm -rf "$TMPDIR"\' EXIT; "$@"; :';

async function shellRun(t, command, env, prepare = async () => {}) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'check-signals-')));
  const shellTmp = path.join(dir, 'shell-tmp');
  const root = path.join(dir, 'instances');
  await fs.mkdir(shellTmp);
  await fs.mkdir(root);
  const launcher = await writeStubLauncher(path.join(dir, 'bin'), root);
  await fs.writeFile(path.join(root, 'needs-tmp'), '');
  await prepare(dir);
  // Under node --test this names the runner's channel, which would keep the child's own node:test, loaded by session.js, waiting on it
  const { NODE_TEST_CONTEXT, ...inherited } = process.env;
  const shell = spawn('bash', ['-c', NIX_SHELL_LIKE, 'bash', ...command(dir)], {
    cwd: dir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...inherited,
      ...env(dir),
      TMPDIR: shellTmp,
      XDG_STATE_HOME: path.join(dir, 'state'),
      STUB_INSTANCES_ROOT: root,
      BROFORCE_LAUNCH_CMD: NO_OP_LAUNCH_CMD,
      BROFORCE_STOP_CMD: NO_OP_LAUNCH_CMD,
    },
  });
  let stdout = '';
  let stderr = '';
  shell.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
  shell.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
  let closed = false;
  // The pipes close once the last process holding them, the node the shell started, has exited
  shell.stderr.once('close', () => { closed = true; });
  t.after(async () => {
    try { process.kill(-shell.pid, 'SIGKILL'); } catch {}
    await fs.rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    root,
    launcher,
    shell,
    stdout: () => stdout,
    stderr: () => stderr,
    closed: () => closed,
    launcherCalls: async () => (await fs.readFile(path.join(root, 'calls.log'), 'utf8').catch(() => '')).split('\n').filter(Boolean),
  };
}

async function startCheck(t, { holds = [], instances = 1, controls = () => ({}) } = {}) {
  const fakeOf = (dir) => path.join(dir, 'fake');
  const run = await shellRun(t, (dir) => [
    process.execPath, '--import', path.join(REPO, 'test', 'support', 'check-child.js'), path.join(REPO, 'game.js'),
    'check', path.join(dir, 'c.check.json'), '--out', path.join(dir, 'out'), '--instances', String(instances),
  ], (dir) => ({ FAKE_GAME_SERVER_DIR: fakeOf(dir), CHECK_CHILD_SESSION: 'signal-session', CHECK_CHILD_INSTANCE_CMD: path.join(dir, 'bin', 'stub-launcher') }), async (dir) => {
    await fs.mkdir(fakeOf(dir));
    for (const point of holds) await fs.writeFile(path.join(fakeOf(dir), `hold-${point}`), '');
    for (const [name, text] of Object.entries(controls(dir))) await fs.writeFile(path.join(dir, 'instances', name), text);
    await fs.writeFile(path.join(dir, 'c.check.json'), JSON.stringify({ check: 'c', sides: ['head', 'base'], plays: [{ id: 'p', steps: [{ command: 'ping' }] }] }));
  });
  const fake = fakeOf(run.dir);
  const calls = async () => (await fs.readFile(path.join(fake, 'calls.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {
    ...run,
    calls,
    reached: (point) => existsSync(path.join(fake, `at-${point}`)),
    release: (point) => fs.writeFile(path.join(fake, `release-${point}`), ''),
  };
}

async function assertTornDown(t, run, started) {
  await until(run.closed, t, null, 'the end of game.js check');
  const summary = JSON.parse(await fs.readFile(path.join(run.dir, 'out', 'summary.json'), 'utf8'));
  assert.equal(summary.status, 'canceled', run.stderr());
  const calls = await run.calls();
  const ids = calls.filter((call) => call.start).map((call) => call.start);
  assert.equal(ids.length, started, run.stderr());
  for (const id of ids) {
    const removed = calls.findIndex((call) => call.id === id && call.name === 'stop_game' && call.args?.remove === true);
    const ended = calls.findIndex((call) => call.end === id);
    assert.ok(removed !== -1 && ended > removed, `server ${id} was not removed and then ended: ${JSON.stringify(calls)}`);
    assert.ok((await run.launcherCalls()).includes(`instance ${id} residue --json`), `instance ${id}'s residue was never read`);
  }
  assert.deepEqual(summary.leftovers, { ok: true }, run.stderr());
  assert.equal(existsSync(path.join(run.dir, 'shell-tmp')), false, 'the shell never deleted its temp dir, so the run never met a deleted one');
}

const STAGES = [
  {
    stage: 'before any server starts',
    holds: ['start-1'],
    started: 1,
    at: (run) => run.reached('start-1'),
    release: (run) => run.release('start-1'),
  },
  {
    stage: 'while servers start',
    holds: ['start-2'],
    instances: 2,
    started: 2,
    at: async (run) => run.reached('start-2') && (await run.calls()).some((call) => call.start),
    release: (run) => run.release('start-2'),
  },
  { stage: 'mid-take', holds: ['take'], started: 1, at: (run) => run.reached('take'), release: async () => {} },
  { stage: 'during teardown', holds: ['remove'], started: 1, at: (run) => run.reached('remove'), release: (run) => run.release('remove') },
];

const SENDS = [
  { input: 'SIGTERM to the shell\'s process group', send: (run) => process.kill(-run.shell.pid, 'SIGTERM'), seen: 'SIGTERM arrived' },
  { input: 'SIGTERM to the shell alone', send: (run) => process.kill(run.shell.pid, 'SIGTERM'), seen: 'is gone: ending as on SIGHUP' },
];

for (const { input, send, seen } of SENDS) {
  for (const { stage, holds, instances, started, at, release } of STAGES) {
    test(`a check run started through a nix-shell-like shell tears everything down on ${input} ${stage}`, { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
      const run = await startCheck(t, { holds, instances });
      await until(() => at(run), t, null, `the run reaching the point ${stage}`);
      send(run);
      await until(() => run.stderr().includes(seen), t, null, 'the run noticing the signal');
      await release(run);
      await assertTornDown(t, run, started);
    });
  }
}

test('a check run killed during its teardown after a stop signal leaves a canceled summary', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startCheck(t, { holds: ['take', 'remove'] });
  const summaryFile = path.join(run.dir, 'out', 'summary.json');
  await until(() => run.reached('take'), t, null, 'the run reaching its take');
  process.kill(-run.shell.pid, 'SIGTERM');
  await until(() => run.reached('remove'), t, null, 'the teardown reaching the instance removal it is held at');
  await until(() => existsSync(summaryFile), t, null, 'the summary written at the signal, with the teardown held');
  process.kill(-run.shell.pid, 'SIGKILL');
  await until(run.closed, t, null, 'the end of game.js check');
  const summary = JSON.parse(await fs.readFile(summaryFile, 'utf8'));
  assert.equal(summary.status, 'canceled', run.stderr());
  assert.equal(summary.leftovers, null);
  assert.equal(existsSync(path.join(run.dir, 'out', 'leftovers.json')), false);
  assert.deepEqual(summary.plays.map((play) => [play.status, play.tries]).sort(), [['canceled', 1], ['not run', 0]], JSON.stringify(summary.plays));
  assert.equal(summary.counts.takes, 1);
  assert.equal(summary.counts.tries, 1);
});

test('a check run started through a nix-shell-like shell tears everything down on SIGHUP to the shell\'s process group mid-take', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startCheck(t, { holds: ['take'] });
  await until(() => run.reached('take'), t, null, 'the run reaching its take');
  process.kill(-run.shell.pid, 'SIGHUP');
  await assertTornDown(t, run, 1);
});

function signalEveryProcess(rootPid, signal) {
  const children = new Map();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    let stat;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
    } catch {
      continue;
    }
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    children.set(parent, [...(children.get(parent) ?? []), Number(entry)]);
  }
  const pids = [rootPid];
  for (let at = 0; at < pids.length; at++) pids.push(...(children.get(pids[at]) ?? []));
  for (const pid of pids) {
    try { process.kill(pid, signal); } catch {}
  }
  return pids;
}

test('a check run whose every process gets SIGTERM at once mid-launch stops and removes its instance through its own server before ending it', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await shellRun(t, (dir) => [
    process.execPath, path.join(REPO, 'game.js'), 'check', path.join(dir, 'c.check.json'), '--out', path.join(dir, 'out'),
  ], (dir) => ({
    CLAUDE_SESSION_ID: 'signal-every-session',
    BROFORCE_INSTANCE_CMD: path.join(dir, 'bin', 'stub-launcher'),
    UNITY_INSPECTOR_MCP_CHILD: path.join(REPO, 'test', 'support', 'fenced-server.js'),
    UNITY_INSPECTOR_MCP_WRAPPER_LOG: path.join(dir, 'wrapper.log'),
  }), async (dir) => {
    await fs.writeFile(path.join(dir, 'instances', 'held-until-stop'), '');
    await fs.writeFile(path.join(dir, 'c.check.json'), JSON.stringify({ check: 'c', sides: ['head'], plays: [{ id: 'p', steps: [{ command: 'ping' }] }] }));
  });
  const launching = async () => (await run.launcherCalls()).find((call) => / launch$/.test(call));
  await until(async () => (await launching()) && existsSync(path.join(run.root, (await launching()).split(' ')[1], 'launch.log')), t, null, 'the launch the stub holds');
  const id = (await launching()).split(' ')[1];
  const signaled = signalEveryProcess(run.shell.pid, 'SIGTERM');
  assert.ok(signaled.length >= 5, `the run's processes were not all found: ${signaled.join(' ')}`);

  await until(() => /The check run |Ending instance .* failed/.test(run.stderr()), t, null, 'the run ending its instance');
  assert.doesNotMatch(run.stderr(), /Ending instance .* failed/);
  await until(run.closed, t, null, 'the end of game.js check');
  const calls = await run.launcherCalls();
  assert.ok(calls.includes(`instance ${id} stop`) && calls.includes(`instance ${id} remove`), `${calls.join(' | ')}\n${run.stderr()}`);
  const summary = JSON.parse(await fs.readFile(path.join(run.dir, 'out', 'summary.json'), 'utf8'));
  assert.equal(summary.status, 'canceled', run.stderr());
});

for (const { input, send } of SENDS) {
  test(`a check run stops its game at ${input}, before the run's end reads anything from it`, { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
    const run = await startCheck(t, { holds: ['take'] });
    await until(() => run.reached('take'), t, null, 'the run reaching its take');
    send(run);
    await assertTornDown(t, run, 1);
    const calls = (await run.calls()).filter((call) => call.name);
    const take = calls.findIndex((call) => call.name === 'run_test_script');
    assert.deepEqual(calls.slice(take + 1).map((call) => `${call.name}${call.args?.remove ? ' remove' : ''}`), ['stop_game', 'stop_game', 'stop_game remove']);
  });
}

test('a check run started through a nix-shell-like shell launches its game when the shell deletes its temp dir while the launch runs', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await shellRun(t, (dir) => [
    process.execPath, path.join(REPO, 'game.js'), 'check', path.join(dir, 'c.check.json'), '--out', path.join(dir, 'out'),
  ], (dir) => ({
    CLAUDE_SESSION_ID: 'vanishing-launch-session',
    BROFORCE_INSTANCE_CMD: path.join(dir, 'bin', 'stub-launcher'),
    UNITY_INSPECTOR_MCP_CHILD: path.join(REPO, 'test', 'support', 'fenced-server.js'),
    UNITY_INSPECTOR_MCP_WRAPPER_LOG: path.join(dir, 'wrapper.log'),
  }), async (dir) => {
    await fs.writeFile(path.join(dir, 'instances', 'held-until-stop'), '');
    await fs.writeFile(path.join(dir, 'instances', 'tmp-vanishes-on'), `launch ${path.join(dir, 'shell-tmp')}\n`);
    await fs.writeFile(path.join(dir, 'c.check.json'), JSON.stringify({ check: 'c', sides: ['head'], plays: [{ id: 'p', steps: [{ command: 'ping' }] }] }));
  });
  const launching = async () => (await run.launcherCalls()).find((call) => / launch$/.test(call));
  const launchLog = async () => ((await launching()) ? fs.readFile(path.join(run.root, (await launching()).split(' ')[1], 'launch.log'), 'utf8').catch(() => '') : '');
  await until(async () => (await launchLog()).includes('launch: copying the stage') || run.closed(), t, null, 'the launch the stub holds, or the end of the run');
  assert.equal(existsSync(path.join(run.dir, 'shell-tmp')), false, 'the launch never met a deleted temp dir');
  assert.match(await launchLog(), /launch: copying the stage/, run.stderr());

  const id = (await launching()).split(' ')[1];
  process.kill(-run.shell.pid, 'SIGTERM');
  await until(run.closed, t, null, 'the end of game.js check');
  const calls = await run.launcherCalls();
  assert.ok(calls.includes(`instance ${id} stop`) && calls.includes(`instance ${id} remove`), `${calls.join(' | ')}\n${run.stderr()}`);
});

test('a check run started through a nix-shell-like shell reads its leftovers when the shell deletes its temp dir while the residue read runs', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startCheck(t, { controls: (dir) => ({ 'tmp-vanishes-on': `residue ${path.join(dir, 'shell-tmp')}\n` }) });
  await until(run.closed, t, null, 'the end of game.js check');
  assert.equal(existsSync(path.join(run.dir, 'shell-tmp')), false, 'the residue read never met a deleted temp dir');
  const summary = JSON.parse(await fs.readFile(path.join(run.dir, 'out', 'summary.json'), 'utf8'));
  assert.deepEqual(summary.leftovers, { ok: true }, run.stderr());
});

test('the reaper of wrapper.js stops and removes its instance when the temp dir TMPDIR names is deleted while the stop runs', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'check-signals-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'instances');
  const shellTmp = path.join(dir, 'shell-tmp');
  await fs.mkdir(root);
  await fs.mkdir(shellTmp);
  const launcher = await writeStubLauncher(path.join(dir, 'bin'), root);
  await fs.writeFile(path.join(root, 'needs-tmp'), '');
  await fs.writeFile(path.join(root, 'tmp-vanishes-on'), `stop ${shellTmp}\n`);
  const wrapperLog = () => fs.readFile(path.join(dir, 'wrapper.log'), 'utf8').catch(() => '');
  const { NODE_TEST_CONTEXT, ...inherited } = process.env;
  const wrapper = spawn(process.execPath, [path.join(REPO, 'wrapper.js'), '--own-instance'], {
    cwd: dir,
    stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
    env: {
      ...inherited,
      TMPDIR: shellTmp,
      XDG_STATE_HOME: path.join(dir, 'state'),
      STUB_INSTANCES_ROOT: root,
      CLAUDE_SESSION_ID: 'vanishing-tmp-session',
      BROFORCE_INSTANCE_CMD: launcher,
      BROFORCE_LAUNCH_CMD: NO_OP_LAUNCH_CMD,
      BROFORCE_STOP_CMD: NO_OP_LAUNCH_CMD,
      UNITY_INSPECTOR_MCP_WRAPPER_LOG: path.join(dir, 'wrapper.log'),
      UNITY_INSPECTOR_MCP_ID_FD: '3',
    },
  });
  t.after(() => { try { wrapper.kill('SIGKILL'); } catch {} });
  let handed = '';
  wrapper.stdio[3].setEncoding('utf8').on('data', (chunk) => { handed += chunk; });
  await until(() => handed.endsWith('\n'), t, null, 'the minted id');
  const id = handed.trim();
  wrapper.stdin.end();

  await until(async () => /Removed the server files|Left the server files/.test(await wrapperLog()), t, null, `the reaper ending: ${await wrapperLog()}`);
  assert.equal(existsSync(shellTmp), false, 'the stop never met a deleted temp dir');
  assert.match(await wrapperLog(), new RegExp(`Removed the server files of instance ${id}`));
  const calls = (await fs.readFile(path.join(root, 'calls.log'), 'utf8')).split('\n');
  assert.ok(calls.includes(`instance ${id} stop`) && calls.includes(`instance ${id} remove`), calls.join(' | '));
});

async function startServe(t) {
  const run = await shellRun(t, (dir) => [process.execPath, path.join(REPO, 'game.js'), 'serve', '--socket', path.join(dir, 's.sock')], (dir) => ({
    CLAUDE_SESSION_ID: 'signal-serve-session',
    BROFORCE_INSTANCE_CMD: path.join(dir, 'bin', 'stub-launcher'),
    UNITY_INSPECTOR_MCP_WRAPPER_LOG: path.join(dir, 'wrapper.log'),
  }));
  await until(() => run.stdout().includes('"socket"'), t, null, 'the ready line');
  const { id } = JSON.parse(run.stdout().trim());
  return { ...run, id, wrapperLog: () => fs.readFile(path.join(run.dir, 'wrapper.log'), 'utf8').catch(() => '') };
}

async function assertServeTornDown(t, run) {
  await until(run.closed, t, null, 'the end of game.js serve');
  await until(async () => (await run.wrapperLog()).includes(`Removed the server files of instance ${run.id}`), t, null, `the reaper removing instance ${run.id}: ${await run.wrapperLog()}`);
  const calls = await run.launcherCalls();
  assert.ok(calls.includes(`instance ${run.id} stop`) && calls.includes(`instance ${run.id} remove`), calls.join(' | '));
  assert.equal(existsSync(path.join(run.dir, 's.sock')), false, 'the socket outlived the server');
}

test('game.js serve started through a nix-shell-like shell has its instance stopped and removed on SIGTERM to the shell\'s process group', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startServe(t);
  process.kill(-run.shell.pid, 'SIGTERM');
  await assertServeTornDown(t, run);
});

test('game.js serve started through a nix-shell-like shell ends, and has its instance stopped and removed, on SIGTERM to the shell alone', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startServe(t);
  process.kill(run.shell.pid, 'SIGTERM');
  await until(() => run.stderr().includes('is gone: ending as on SIGHUP'), t, null, 'serve noticing its shell is gone');
  await assertServeTornDown(t, run);
});

test('game.js serve whose every process gets SIGTERM at once ends, and has its instance stopped and removed by the reaper', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startServe(t);
  const signaled = signalEveryProcess(run.shell.pid, 'SIGTERM');
  assert.ok(signaled.length >= 5, `the run's processes were not all found: ${signaled.join(' ')}`);
  await until(async () => (await run.wrapperLog()).includes('Wrapper exiting'), t, null, 'the end of the wrapper');
  await assertServeTornDown(t, run);
});
