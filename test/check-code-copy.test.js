import { NO_OP_LAUNCH_CMD } from './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'child_process';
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
const CODE = ['package.json', '.gitignore', 'index.js', 'wrapper.js', 'game.js', 'lib', 'scripts', 'test/support'];
const EDITED = 'lib/check/runner.js';

const git = (repo, ...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim();

async function checkout(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'check-code-copy-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'instances');
  await fs.mkdir(root);
  const launcher = await writeStubLauncher(path.join(dir, 'bin'), root);
  await fs.writeFile(path.join(dir, 'c.check.json'), JSON.stringify({ check: 'c', sides: ['head', 'base'], plays: [{ id: 'p', steps: [{ command: 'ping' }] }] }));
  const repo = path.join(dir, 'repo');
  for (const name of CODE) await fs.cp(path.join(REPO, name), path.join(repo, name), { recursive: true });
  let modules = REPO;
  while (!existsSync(path.join(modules, 'node_modules'))) {
    if (modules === path.dirname(modules)) throw new Error(`no node_modules above ${REPO}`);
    modules = path.dirname(modules);
  }
  await fs.symlink(await fs.realpath(path.join(modules, 'node_modules')), path.join(repo, 'node_modules'));
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'start');
  return { dir, root, launcher, repo };
}

const passed = { success: true, passed: true, totalSteps: 1, successfulSteps: 1, results: [{ step: 1, command: 'ping', success: true, result: 5 }] };

async function startRun(t, { dir, repo, root, launcher }, name, { holds = [] } = {}) {
  const fake = path.join(dir, `fake-${name}`);
  const out = path.join(dir, `out-${name}`);
  await fs.mkdir(fake);
  await fs.writeFile(path.join(fake, 'guard-code'), '');
  for (const point of holds) await fs.writeFile(path.join(fake, `hold-${point}`), '');
  const { NODE_TEST_CONTEXT, ...inherited } = process.env;
  const child = spawn(process.execPath, [
    '--import', path.join(repo, 'test', 'support', 'check-child.js'), path.join(repo, 'game.js'), 'check', path.join(dir, 'c.check.json'), '--out', out,
  ], {
    cwd: dir,
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...inherited,
      FAKE_GAME_SERVER_DIR: fake,
      CHECK_CHILD_RUN_TEST_SCRIPT: JSON.stringify(passed),
      CHECK_CHILD_SESSION: 'code-copy-session',
      CHECK_CHILD_INSTANCE_CMD: launcher,
      STUB_INSTANCES_ROOT: root,
      BROFORCE_LAUNCH_CMD: NO_OP_LAUNCH_CMD,
      BROFORCE_STOP_CMD: NO_OP_LAUNCH_CMD,
      XDG_STATE_HOME: path.join(dir, 'state'),
    },
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  t.after(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  });
  return {
    stderr: () => stderr,
    reached: (point) => existsSync(path.join(fake, `at-${point}`)),
    release: (point) => fs.writeFile(path.join(fake, `release-${point}`), ''),
    async ended() {
      await exited;
      const summary = JSON.parse(await fs.readFile(path.join(out, 'summary.json'), 'utf8'));
      const calls = (await fs.readFile(path.join(fake, 'calls.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
      const roots = [...new Set(calls.filter((call) => call.start).map((call) => call.code))];
      return { summary, roots };
    },
  };
}

// The fake launch leaves no logs to account, so a finished run here is `failed`, never `passed`
function assertFinished({ summary }, run) {
  assert.notEqual(summary.status, 'stopped', run.stderr());
  assert.deepEqual(summary.plays.map(({ side, status }) => [side, status]), [['head', 'complete'], ['base', 'complete']], run.stderr());
}

const edit = (repo, file, line) => fs.appendFile(path.join(repo, file), `\n// ${line}\n`);
const holdsEdit = async (root, line) => (await fs.readFile(path.join(root, EDITED), 'utf8')).includes(`// ${line}`);

test('a check run whose checkout is pulled mid-take finishes on the code it started on and records that commit, and the next run takes the new code', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const at = await checkout(t);
  const started = git(at.repo, 'rev-parse', 'HEAD');
  const first = await startRun(t, at, 'first', { holds: ['take'] });
  await until(() => first.reached('take'), t, null, 'the first run reaching its take');
  await edit(at.repo, EDITED, 'pulled');
  git(at.repo, 'commit', '-qam', 'pull');
  const pulled = git(at.repo, 'rev-parse', 'HEAD');
  await first.release('take');

  const before = await first.ended();
  assertFinished(before, first);
  assert.deepEqual(before.summary.server, { commit: started, dirty: false });
  assert.equal(before.roots.length, 1, JSON.stringify(before.roots));
  assert.notEqual(before.roots[0], at.repo, 'the run\'s server ran from the checkout itself');
  assert.equal(await holdsEdit(before.roots[0], 'pulled'), false, 'the run\'s code took the pull');

  const next = await startRun(t, at, 'next');
  const after = await next.ended();
  assertFinished(after, next);
  assert.deepEqual(after.summary.server, { commit: pulled, dirty: false });
  assert.equal(after.roots.length, 1, JSON.stringify(after.roots));
  assert.equal(await holdsEdit(after.roots[0], 'pulled'), true, 'the next run\'s code lacks the pull');
  assert.equal(await holdsEdit(before.roots[0], 'pulled'), false, 'the next run changed the first run\'s code');
});

test('a check run started from a dirty checkout runs its uncommitted files, and an edit made mid-take reaches only the next run', { timeout: TIMEOUT_MS, skip: !isLinux }, async (t) => {
  const at = await checkout(t);
  const head = git(at.repo, 'rev-parse', 'HEAD');
  await edit(at.repo, EDITED, 'before the run');
  const run = await startRun(t, at, 'dirty', { holds: ['take'] });
  await until(() => run.reached('take'), t, null, 'the run reaching its take');
  await edit(at.repo, EDITED, 'mid-take');
  await run.release('take');

  const ended = await run.ended();
  assertFinished(ended, run);
  const { summary, roots } = ended;
  assert.deepEqual(summary.server, { commit: head, dirty: true });
  assert.equal(roots.length, 1, JSON.stringify(roots));
  assert.equal(await holdsEdit(roots[0], 'before the run'), true, 'the run lacks the checkout\'s uncommitted edit');
  assert.equal(await holdsEdit(roots[0], 'mid-take'), false, 'the run took the edit made mid-take');
});
