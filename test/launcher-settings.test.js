import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';

const { launcherSettingsFromMcpConfig } = await import('../game.js');

const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'launcher-settings-')));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' });
function repoWithWrapper(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  writeFileSync(path.join(dir, 'wrapper.js'), '');
  git(dir, 'add', 'wrapper.js');
  git(dir, 'commit', '-q', '-m', 'wrapper');
}

const main = path.join(scratch, 'main');
repoWithWrapper(main);
const worktree = path.join(scratch, 'work', 'tree');
mkdirSync(path.dirname(worktree), { recursive: true });
git(main, 'worktree', 'add', '-q', worktree);
const other = path.join(scratch, 'other');
repoWithWrapper(other);

const OWN = path.join(worktree, 'wrapper.js');
const ALL = { BROFORCE_LAUNCH_CMD: 'launch', BROFORCE_INSTANCE_CMD: 'instances', BROFORCE_STOP_CMD: 'stop' };
const entry = (wrapper, env = ALL) => ({ command: 'node', args: [wrapper], env });
const named = (servers) => (typeof servers?.command === 'string' ? { inspector: servers } : servers);

let fixture = 0;
function setup({ local, user, claudeJson, project } = {}) {
  const home = path.join(scratch, `home-${++fixture}`);
  mkdirSync(home);
  if (claudeJson !== undefined) writeFileSync(path.join(home, '.claude.json'), claudeJson);
  else if (local || user) {
    writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
      ...(user && { mcpServers: named(user) }),
      ...(local && { projects: { [main]: { mcpServers: named(local) } } }),
    }));
  }
  for (const file of [path.join(scratch, '.mcp.json'), path.join(scratch, 'work', '.mcp.json'), path.join(worktree, '.mcp.json')]) rmSync(file, { force: true });
  for (const [dir, content] of Object.entries(project ?? {})) writeFileSync(path.join(dir, '.mcp.json'), typeof content === 'string' ? content : JSON.stringify({ mcpServers: named(content) }));
  return home;
}
const read = (home, env = {}, cwd = worktree) => launcherSettingsFromMcpConfig({ env: { HOME: home, ...env }, cwd, wrapper: OWN });

test('a launcher setting already in the environment wins over the MCP entry, and one empty or blank there is taken', () => {
  const home = setup({ user: entry(OWN) });
  assert.deepEqual(read(home, { BROFORCE_LAUNCH_CMD: 'mine', BROFORCE_STOP_CMD: '' }), { BROFORCE_INSTANCE_CMD: 'instances', BROFORCE_STOP_CMD: 'stop' });
  assert.deepEqual(read(home, { BROFORCE_LAUNCH_CMD: 'mine', BROFORCE_INSTANCE_CMD: 'mine', BROFORCE_STOP_CMD: ' \t' }), { BROFORCE_STOP_CMD: 'stop' });
  assert.deepEqual(read(home, { BROFORCE_LAUNCH_CMD: 'a', BROFORCE_INSTANCE_CMD: 'b', BROFORCE_STOP_CMD: 'c' }), {});
});

test('the user scope entry fills the launcher settings', () => {
  assert.deepEqual(read(setup({ user: entry(OWN) })), ALL);
});

test('the local scope entry is the one under the main checkout of the working directory', () => {
  assert.deepEqual(read(setup({ local: entry(OWN) })), ALL);
});

test('a project .mcp.json is found in any folder above the working directory', () => {
  assert.deepEqual(read(setup({ project: { [scratch]: entry(OWN) } })), ALL);
});

test('local scope wins over project, a nearer .mcp.json over a farther one, and project over user', () => {
  const values = (name) => ({ BROFORCE_LAUNCH_CMD: name });
  const scopes = {
    local: entry(OWN, values('local')),
    user: entry(OWN, values('user')),
    project: { [scratch]: entry(OWN, values('far')), [path.join(scratch, 'work')]: entry(OWN, values('near')) },
  };
  assert.deepEqual(read(setup(scopes)), values('local'));
  assert.deepEqual(read(setup({ ...scopes, local: undefined })), values('near'));
  assert.deepEqual(read(setup({ user: scopes.user, project: { [scratch]: scopes.project[scratch] } })), values('far'));
});

test('an entry running another repository\'s wrapper.js is passed over for a lower scope\'s own entry of another name', () => {
  const home = setup({ local: { theirs: entry(path.join(other, 'wrapper.js'), { BROFORCE_LAUNCH_CMD: 'theirs' }) }, user: entry(OWN) });
  assert.deepEqual(read(home), ALL);
  assert.deepEqual(read(setup({ user: entry(path.join(other, 'wrapper.js')) })), {});
});

test('a higher scope\'s entry shadows a lower scope\'s of the same name, so the lower one is never read', () => {
  const theirs = entry(path.join(other, 'wrapper.js'), { BROFORCE_LAUNCH_CMD: 'theirs' });
  assert.deepEqual(read(setup({ local: theirs, user: entry(OWN) })), {});
  assert.deepEqual(read(setup({ project: { [path.join(scratch, 'work')]: theirs, [scratch]: entry(OWN) } })), {});
});

test('an entry running the main checkout\'s wrapper.js inside a shell command line matches from a worktree', () => {
  const server = { command: 'nix-shell', args: ['-p', 'nodejs_22', '--run', `node ${path.join(main, 'wrapper.js')}`], env: ALL };
  assert.deepEqual(read(setup({ user: server })), ALL);
});

test('a relative, ~ or symlinked path to wrapper.js resolves before it is matched', () => {
  const home = setup({ user: entry('~/link/wrapper.js') });
  symlinkSync(main, path.join(home, 'link'));
  assert.deepEqual(read(home), ALL);
  assert.deepEqual(read(setup({ user: entry('wrapper.js') }), {}, main), ALL);
});

test('${VAR} and ${VAR:-default} in the entry expand against this environment', () => {
  const server = {
    command: 'node',
    args: ['${CHECKOUT}/wrapper.js'],
    env: { BROFORCE_LAUNCH_CMD: '${TOOL} --here', BROFORCE_INSTANCE_CMD: '${UNSET_TOOL:-fallback}', BROFORCE_STOP_CMD: '${EMPTY:-unused}${UNSET_TOOL}' },
  };
  assert.deepEqual(read(setup({ user: server }), { CHECKOUT: main, TOOL: 'run', EMPTY: '' }), {
    BROFORCE_LAUNCH_CMD: 'run --here',
    BROFORCE_INSTANCE_CMD: 'fallback',
    BROFORCE_STOP_CMD: '${UNSET_TOOL}',
  });
});

test('a missing or invalid config is skipped', () => {
  assert.deepEqual(read(setup()), {});
  assert.deepEqual(read(setup({ claudeJson: '{not json', project: { [path.join(scratch, 'work')]: '[', [scratch]: entry(OWN) } })), ALL);
});

test('only the three launcher settings are taken from the entry', () => {
  assert.deepEqual(read(setup({ user: entry(OWN, { ...ALL, UNITY_INSPECTOR_PORT: '1234', PATH: '/nowhere' }) })), ALL);
});

test('CLAUDE_CONFIG_DIR holds the .claude.json read in place of the home folder\'s', () => {
  const configDir = setup({ user: entry(OWN) });
  assert.deepEqual(read(setup(), { CLAUDE_CONFIG_DIR: configDir }), ALL);
});
