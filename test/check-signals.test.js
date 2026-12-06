import { NO_OP_LAUNCH_CMD } from './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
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

async function startCheck(t, { holds = [], instances = 1 } = {}) {
  const fakeOf = (dir) => path.join(dir, 'fake');
  const run = await shellRun(t, (dir) => [
    process.execPath, '--import', path.join(REPO, 'test', 'support', 'check-child.js'), path.join(REPO, 'game.js'),
    'check', path.join(dir, 'c.check.json'), '--out', path.join(dir, 'out'), '--instances', String(instances),
  ], (dir) => ({ FAKE_GAME_SERVER_DIR: fakeOf(dir), CHECK_CHILD_SESSION: 'signal-session', CHECK_CHILD_INSTANCE_CMD: path.join(dir, 'bin', 'stub-launcher') }), async (dir) => {
    await fs.mkdir(fakeOf(dir));
    for (const point of holds) await fs.writeFile(path.join(fakeOf(dir), `hold-${point}`), '');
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

test('a check run started through a nix-shell-like shell tears everything down on SIGHUP to the shell\'s process group mid-take', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const run = await startCheck(t, { holds: ['take'] });
  await until(() => run.reached('take'), t, null, 'the run reaching its take');
  process.kill(-run.shell.pid, 'SIGHUP');
  await assertTornDown(t, run, 1);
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
