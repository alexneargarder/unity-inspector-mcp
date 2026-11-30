import './support/session.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { execFileSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import os from 'os';
import path from 'path';

import { alive, startWrapper } from './support/wrapper-harness.js';
import { writeStubLauncher } from './support/stub-launcher.js';

const isLinux = process.platform === 'linux';
const SESSION = 'own-wrapper-session-5c1d';
const MINTED = new RegExp(`^${SESSION}-[0-9a-f]{8}$`);
const OWN = { args: ['--own-instance'] };

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'own-wrapper-instances-'));
const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'own-wrapper-launcher-bin-'));
const launcher = await writeStubLauncher(binDir, root);

test.after(() => fs.rm(root, { recursive: true, force: true }));
test.after(() => fs.rm(binDir, { recursive: true, force: true }));

const callsLog = path.join(root, 'calls.log');
const CONTROL_FILES = ['stop-fails', 'remove-fails', 'stop-held', 'stop-holding', 'stop-released', 'no-instance-mode', 'help-fails'];

const ownEnv = {
  CLAUDE_SESSION_ID: SESSION,
  BROFORCE_INSTANCE_CMD: launcher,
  // Long enough that a takeover wait, were there one, would outlast every test here
  UNITY_INSPECTOR_MCP_STOP_WAIT_MS: '30000',
};

beforeEach(async () => {
  await fs.rm(callsLog, { force: true });
  for (const name of CONTROL_FILES) await fs.rm(path.join(root, name), { force: true });
});

async function launcherCalls() {
  try {
    return (await fs.readFile(callsLog, 'utf8')).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

const instanceCalls = async () => (await launcherCalls()).filter((call) => call.startsWith('instance '));

function environOf(pid) {
  const env = {};
  for (const entry of readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
    const at = entry.indexOf('=');
    if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return env;
}

// The same line the wrapper writes: a pid and field 22 of /proc/<pid>/stat
function identityOf(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return `${pid} ${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}\n`;
}

const ownClaimFile = (w) => path.join(w.logDir, `mcp-wrapper-${w.proc.pid}.claim`);

const exited = (w) => new Promise((resolve) => {
  if (w.proc.exitCode !== null || w.proc.signalCode !== null) resolve();
  else w.proc.on('exit', resolve);
});

// The wrapper's own reaper is its child too, so the server is told apart by what it runs
const runsServer = (pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('stub-child.js');
  } catch {
    return false;
  }
};

async function serverPid(w, other = null) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const pid = w.childPids().map(Number).find(runsServer);
    if (pid !== undefined && pid !== other) return pid;
    await w.sleep(25);
  }
  assert.fail('the wrapper started no new server');
}

async function startOwn(t, env = {}, options = {}) {
  const w = startWrapper({ ...ownEnv, ...env }, { ...OWN, ...options });
  t.after(() => w.stop());
  await w.initialize(0);
  const server = await serverPid(w);
  const id = environOf(server).UNITY_INSPECTOR_INSTANCE_ID;
  assert.match(id, MINTED);
  return { w, server, id };
}

async function seedInstance(id) {
  await fs.mkdir(path.join(root, id, 'profile'), { recursive: true });
}

async function waitForFile(file, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  return existsSync(file);
}

const stopAndRemove = (id) => [`instance ${id} stop`, `instance ${id} remove`];

test('an own-instance wrapper mints <session id>-<8 hex> over an inherited instance id and keeps it across restart_server and a crash respawn, recording each server in its own claim file', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { w, server: first, id } = await startOwn(t, {
    UNITY_INSPECTOR_INSTANCE_ID: 'inherited-instance-id',
    STUB_CHILD_WRITES_CLAIM: '1',
  });

  const env = environOf(first);
  assert.notEqual(id, 'inherited-instance-id');
  assert.equal(env.CLAUDE_SESSION_ID, SESSION);
  assert.equal(env.UNITY_INSPECTOR_MCP_CLAIM_FILE, undefined, 'the server was handed a claim file to write');
  assert.equal(readFileSync(ownClaimFile(w), 'utf8'), identityOf(first));

  w.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'restart_server', arguments: {} } });
  assert.ok((await w.waitFor((m) => m.id === 1, 15000))?.result, 'restart_server did not answer');
  const restarted = await serverPid(w, first);
  assert.equal(environOf(restarted).UNITY_INSPECTOR_INSTANCE_ID, id);
  assert.equal(readFileSync(ownClaimFile(w), 'utf8'), identityOf(restarted));

  const changes = () => w.messages.filter((m) => m.method === 'notifications/tools/list_changed').length;
  const before = changes();
  process.kill(restarted, 'SIGKILL');
  const deadline = Date.now() + 15000;
  while (changes() === before && Date.now() < deadline) await w.sleep(25);
  assert.ok(changes() > before, 'the server was never respawned');
  const respawned = await serverPid(w, restarted);
  assert.equal(environOf(respawned).UNITY_INSPECTOR_INSTANCE_ID, id);
  assert.equal(readFileSync(ownClaimFile(w), 'utf8'), identityOf(respawned));

  assert.equal(existsSync(w.claimFile), false, 'the inherited UNITY_INSPECTOR_MCP_CLAIM_FILE was written');
});

test('an own-instance wrapper trims the session id before it mints the id', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { server, id } = await startOwn(t, { CLAUDE_SESSION_ID: ` \t${SESSION} \n` });

  assert.match(id, MINTED);
  assert.equal(environOf(server).CLAUDE_SESSION_ID, ` \t${SESSION} \n`, 'the server was handed another session id');
});

test('a second own-instance wrapper of the same session mints an id of its own', { timeout: 60000, skip: !isLinux }, async (t) => {
  const one = await startOwn(t);
  const two = await startOwn(t);

  assert.notEqual(one.id, two.id);
});

const SESSION_RE = '/^[A-Za-z0-9_-]{1,64}$/';
const tooLong = 'a'.repeat(56);
for (const [label, session, refusal] of [
  ['an unset', undefined, 'wrapper.js --own-instance mints its instance id from CLAUDE_SESSION_ID, which is not set'],
  ['a malformed', 'not a session id', `wrapper.js --own-instance mints its instance id from CLAUDE_SESSION_ID, and "not a session id" does not match ${SESSION_RE}`],
  ['a too long', tooLong, `wrapper.js --own-instance cannot mint an instance id from CLAUDE_SESSION_ID "${tooLong}": with its 9-character suffix it would not match ${SESSION_RE}`],
]) {
  test(`an own-instance wrapper with ${label} session id refuses to start, spawning nothing`, { timeout: 30000, skip: !isLinux }, async (t) => {
    const starts = path.join(root, `starts-${label.replace(/\W/g, '-')}`);
    await fs.rm(starts, { force: true });
    const env = { ...ownEnv, STUB_CHILD_START_COUNTER: starts };
    if (session === undefined) delete env.CLAUDE_SESSION_ID;
    else env.CLAUDE_SESSION_ID = session;
    const w = startWrapper(env, OWN);
    t.after(() => w.stop());

    await exited(w);

    assert.equal(w.proc.exitCode, 1);
    assert.equal(w.stderr(), `${refusal}\n`);
    assert.equal(existsSync(starts), false, 'a server was started');
    assert.equal(w.readLog(), '', 'the wrapper went on to start up');
    assert.deepEqual(await launcherCalls(), []);
  });
}

test('a graceful end by a signal leaves the claim file to the reaper, which stops and removes the minted id with no takeover wait and then deletes it', { timeout: 60000, skip: !isLinux }, async (t) => {
  // A kill wait far shorter than the pause below, so a reaper that did not wait for the wrapper would act inside it
  const { w, server, id } = await startOwn(t, { UNITY_INSPECTOR_MCP_CHILD_KILL_WAIT_MS: '200' });
  await seedInstance(id);
  await fs.writeFile(path.join(root, 'stop-held'), '');

  const reaper = w.reaperPid();
  assert.ok(reaper !== null && alive(reaper), `no reaper was started with the wrapper:\n${w.readLog()}`);
  await w.sleep(1500);
  assert.deepEqual(await launcherCalls(), [], 'the reaper acted while the wrapper still ran');
  assert.equal(alive(server), true, 'the reaper killed the server while the wrapper still ran');

  const done = exited(w);
  w.proc.kill('SIGTERM');
  await done;
  const ended = Date.now();
  assert.ok(await waitForFile(path.join(root, 'stop-holding')), 'the reaper never stopped the instance');
  assert.ok(Date.now() - ended < 10000, `the stop waited ${Date.now() - ended}ms after the wrapper ended`);
  assert.equal(existsSync(ownClaimFile(w)), true, 'the claim file was gone before the reaper had stopped the instance');
  await fs.writeFile(path.join(root, 'stop-released'), '');
  assert.ok(await w.waitForReaper(), 'the reaper never finished');

  assert.deepEqual(await instanceCalls(), stopAndRemove(id));
  assert.equal(existsSync(path.join(root, id)), false, 'the instance was not removed');
  assert.equal(existsSync(ownClaimFile(w)), false, 'the claim file was left behind');
  const log = w.readLog();
  assert.doesNotMatch(log, /Handed instance/, 'the shutdown handed the instance off as well');
  assert.equal(log.match(/to reaper/g).length, 1);
  assert.match(log, new RegExp(`Removed instance ${id}, \\d+ms after wrapper ${w.proc.pid} ended`));
});

test('after a SIGKILL of the wrapper the reaper waits for its server to go before it stops and removes the instance', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { w, server, id } = await startOwn(t, { STUB_CHILD_SLOW_STOP_MS: '1500' });
  await seedInstance(id);

  const done = exited(w);
  w.proc.kill('SIGKILL');
  await done;
  let stopWhileServerRan = false;
  const deadline = Date.now() + 20000;
  while (alive(w.reaperPid()) && Date.now() < deadline) {
    if ((await instanceCalls()).length > 0 && alive(server)) stopWhileServerRan = true;
    await w.sleep(25);
  }

  assert.equal(stopWhileServerRan, false, 'the instance was stopped while its server still ran');
  assert.equal(alive(server), false);
  assert.deepEqual(await instanceCalls(), stopAndRemove(id));
  assert.doesNotMatch(w.readLog(), /Killed server/);
  assert.equal(existsSync(ownClaimFile(w)), false, 'the claim file was left behind');
});

test('after a SIGKILL of the wrapper\'s whole process group the reaper still stops and removes the instance', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { w, server, id } = await startOwn(t, {}, { detached: true });
  await seedInstance(id);

  const done = exited(w);
  process.kill(-w.proc.pid, 'SIGKILL');
  await done;
  assert.ok(await w.waitForReaper(), 'the reaper never finished');

  assert.equal(alive(server), false);
  assert.deepEqual(await instanceCalls(), stopAndRemove(id));
  assert.equal(existsSync(ownClaimFile(w)), false, 'the claim file was left behind');
});

test('a server still running past the kill wait after its wrapper ended is killed before the instance stop', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { w, server, id } = await startOwn(t, { STUB_CHILD_IGNORE_STOP: '1', UNITY_INSPECTOR_MCP_CHILD_KILL_WAIT_MS: '800' });
  t.after(() => {
    try { process.kill(server, 'SIGKILL'); } catch {}
    w.stop();
  });
  await seedInstance(id);

  const done = exited(w);
  w.proc.kill('SIGKILL');
  await done;
  assert.ok(await w.waitForReaper(), 'the reaper never finished');

  assert.equal(alive(server), false, 'the server outlived its wrapper');
  assert.deepEqual(await instanceCalls(), stopAndRemove(id));
  const log = w.readLog();
  const killed = log.match(new RegExp(`Killed server ${server}, still running (\\d+)ms after wrapper ${w.proc.pid} ended`));
  assert.ok(killed, `the reaper did not kill the server:\n${log}`);
  assert.ok(Number(killed[1]) >= 800, `the server was killed ${killed[1]}ms after its wrapper ended`);
  assert.ok(log.indexOf('Killed server') < log.indexOf(`Stopped instance ${id}`), 'the instance was stopped first');
});

for (const [label, spoil, problem] of [
  ['a missing', (file) => fs.rm(file, { force: true }), 'there is no claim file'],
  ['an unreadable', async (file) => { await fs.rm(file, { force: true }); await fs.mkdir(file); }, 'the claim file cannot be read \\(EISDIR\\)'],
]) {
  test(`${label} claim file leaves no server to wait for, and still the stop and remove`, { timeout: 60000, skip: !isLinux }, async (t) => {
    const { w, id } = await startOwn(t);
    await seedInstance(id);
    await spoil(ownClaimFile(w));

    const done = exited(w);
    w.proc.kill('SIGTERM');
    await done;
    assert.ok(await w.waitForReaper(), 'the reaper never finished');

    assert.deepEqual(await instanceCalls(), stopAndRemove(id));
    assert.match(w.readLog(), new RegExp(`No server of instance ${id} to wait for: ${problem}`));
  });
}

test('a stop that exits non-zero gives no remove', { timeout: 60000, skip: !isLinux }, async (t) => {
  await fs.writeFile(path.join(root, 'stop-fails'), '');
  const { w, id } = await startOwn(t);
  await seedInstance(id);

  const done = exited(w);
  w.proc.kill('SIGTERM');
  await done;
  assert.ok(await w.waitForReaper(), 'the reaper never finished');

  assert.deepEqual(await instanceCalls(), [`instance ${id} stop`]);
  assert.match(w.readLog(), new RegExp(`Stopping instance ${id} exited with status 4, \\d+ms after wrapper ${w.proc.pid} ended`));
  assert.equal(existsSync(path.join(root, id)), true);
  assert.equal(existsSync(ownClaimFile(w)), false, 'the claim file was left behind');
});

for (const [label, setUp, reason] of [
  ['no launcher configured', (env) => { delete env.BROFORCE_INSTANCE_CMD; }, 'BROFORCE_INSTANCE_CMD is not set'],
  ['a launcher without instance mode', () => fs.writeFile(path.join(root, 'no-instance-mode'), ''), "the configured launcher's --help names no instance mode"],
  ['a launcher whose --help fails', () => fs.writeFile(path.join(root, 'help-fails'), ''), "the configured launcher's --help exited with status 3"],
]) {
  test(`with ${label} the wrapper still starts, and its reaper stops nothing`, { timeout: 60000, skip: !isLinux }, async (t) => {
    const env = { ...ownEnv };
    await setUp(env);
    const w = startWrapper(env, OWN);
    t.after(() => w.stop());
    assert.ok(await w.initialize(0), 'the wrapper did not start');

    const done = exited(w);
    w.proc.kill('SIGTERM');
    await done;
    assert.ok(await w.waitForReaper(), 'the reaper never finished');

    assert.deepEqual(await instanceCalls(), [], 'a launcher was handed an instance verb');
    assert.match(w.readLog(), new RegExp(`Instance ${SESSION}-[0-9a-f]{8} has nothing to stop: ${reason}`));
    assert.equal(existsSync(ownClaimFile(w)), false, 'the claim file was left behind');
  });
}

test('without the flag the server gets no instance id of the wrapper\'s, the wrapper\'s claim file is the inherited one, and the session-end hand-off runs', { timeout: 60000, skip: !isLinux }, async (t) => {
  const w = startWrapper({ CLAUDE_SESSION_ID: SESSION, BROFORCE_INSTANCE_CMD: launcher });
  t.after(() => w.stop());
  await w.initialize(0);
  const env = environOf(await serverPid(w));

  assert.equal(env.UNITY_INSPECTOR_INSTANCE_ID, undefined);
  assert.equal(env.UNITY_INSPECTOR_MCP_CLAIM_FILE, w.claimFile);
  assert.equal(w.reaperPid(), null, 'a reaper was started before the session ended');

  w.proc.stdin.end();
  assert.ok(await w.waitForLog(new RegExp(`Handed instance ${SESSION} to reaper \\d+`)), 'the session end handed nothing off');
  assert.ok(await w.waitForReaper(), 'the reaper never finished');
});

const ID_FD = 'UNITY_INSPECTOR_MCP_ID_FD';

test('an own-instance wrapper hands its id over on UNITY_INSPECTOR_MCP_ID_FD, and neither its server nor its reaper inherits the setting', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { w, server, id } = await startOwn(t, { [ID_FD]: '3' }, { idPipe: true });

  const deadline = Date.now() + 5000;
  while (w.idText() === '' && Date.now() < deadline) await w.sleep(25);
  assert.equal(w.idText(), `${id}\n`);
  assert.equal(environOf(server)[ID_FD], undefined, 'the server inherited the setting');
  const reaper = w.reaperPid();
  assert.ok(reaper !== null && alive(reaper), `no reaper is running:\n${w.readLog()}`);
  assert.equal(environOf(reaper)[ID_FD], undefined, 'the reaper inherited the setting');
});

test('an own-instance wrapper ignores a UNITY_INSPECTOR_MCP_ID_FD that is not a descriptor of 3 or more, and still keeps it from its server', { timeout: 120000, skip: !isLinux }, async (t) => {
  for (const value of ['2', '', 'three', '3.5']) {
    const { w, server, id } = await startOwn(t, { [ID_FD]: value });

    assert.equal(w.stderr().split('\n').includes(id), false, `the id was written to stderr for ${JSON.stringify(value)}`);
    assert.doesNotMatch(w.readLog(), /Could not hand instance/, `the id was written somewhere for ${JSON.stringify(value)}`);
    assert.equal(environOf(server)[ID_FD], undefined, `the server inherited ${JSON.stringify(value)}`);
    w.stop();
  }
});

test('without the flag the wrapper writes nothing to the UNITY_INSPECTOR_MCP_ID_FD descriptor, and starts, serves and hands off as without the setting', { timeout: 60000, skip: !isLinux }, async (t) => {
  const w = startWrapper({ CLAUDE_SESSION_ID: SESSION, BROFORCE_INSTANCE_CMD: launcher, [ID_FD]: '3' }, { idPipe: true });
  t.after(() => w.stop());
  assert.ok(await w.initialize(0), 'the wrapper did not start');
  const env = environOf(await serverPid(w));
  assert.equal(env.UNITY_INSPECTOR_INSTANCE_ID, undefined);
  assert.equal(env.UNITY_INSPECTOR_MCP_CLAIM_FILE, w.claimFile);

  w.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stub_tool', arguments: {} } });
  assert.equal((await w.waitFor((m) => m.id === 1))?.result?.content?.[0]?.text, 'called stub_tool');

  const done = exited(w);
  w.proc.stdin.end();
  assert.ok(await w.waitForLog(new RegExp(`Handed instance ${SESSION} to reaper \\d+`)), 'the session end handed nothing off');
  assert.ok(await w.waitForReaper(), 'the reaper never finished');
  await done;
  assert.equal(w.idText(), '', 'the wrapper wrote to the descriptor');
});

// Folders of the test's own for the server's files, named by the settings the reaper reads from the wrapper's environment
async function storeFolders(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'own-wrapper-stores-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const dirs = { launches: path.join(dir, 'launches'), results: path.join(dir, 'results'), remote: path.join(dir, 'remote') };
  return {
    env: { UNITY_INSPECTOR_LAUNCHES_DIR: dirs.launches, UNITY_INSPECTOR_TEST_RESULTS_DIR: dirs.results, UNITY_INSPECTOR_REMOTE_DIR: dirs.remote },
    // An id's launch record, both launcher captures, a FIFO a crash left, its test results and its remote copies,
    // beside the same files of the plain session id and of ids sharing a prefix with it
    async seed(id) {
      const filesOf = (owner) => [
        path.join(dirs.launches, `${owner}.json`),
        path.join(dirs.launches, `${owner}.instance.stderr`),
        path.join(dirs.launches, `${owner}.steam.stderr`),
        path.join(dirs.results, owner, 'probe-2026-01-02T03-04-05-678Z.json'),
        path.join(dirs.remote, owner, 'screenshots', 'screenshot_1.png'),
      ];
      const fifoOf = (owner) => path.join(dirs.launches, `${owner}.instance.stderr.4242-0123456789ab.fifo`);
      const owners = [id, SESSION, `${SESSION}-0badf00d`, `${id}-0badf00d`];
      for (const owner of owners) {
        for (const file of filesOf(owner)) {
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, `${owner}\n`);
        }
        execFileSync('mkfifo', ['-m', '600', fifoOf(owner)]);
      }
      return {
        own: [...filesOf(id), fifoOf(id), path.join(dirs.results, id), path.join(dirs.remote, id)],
        others: owners.slice(1).flatMap((owner) => [...filesOf(owner), fifoOf(owner)]),
      };
    },
  };
}

async function reapedWithFiles(t, setUp) {
  const stores = await storeFolders(t);
  const env = { ...ownEnv, ...stores.env };
  await setUp(env);
  const w = startWrapper(env, OWN);
  t.after(() => w.stop());
  assert.ok(await w.initialize(0), 'the wrapper did not start');
  const id = environOf(await serverPid(w)).UNITY_INSPECTOR_INSTANCE_ID;
  assert.match(id, MINTED);
  await seedInstance(id);
  const files = await stores.seed(id);

  const done = exited(w);
  w.proc.kill('SIGTERM');
  await done;
  assert.ok(await w.waitForReaper(), 'the reaper never finished');
  for (const file of files.others) assert.equal(existsSync(file), true, `${file}, another id's, was removed`);
  return { w, id, files };
}

for (const [label, setUp, calls] of [
  ['its stop and its remove both exit 0', () => {}, stopAndRemove],
  ['no launcher is configured', (env) => { delete env.BROFORCE_INSTANCE_CMD; }, () => []],
  ['the launcher\'s --help names no instance mode', () => fs.writeFile(path.join(root, 'no-instance-mode'), ''), () => []],
]) {
  test(`the reaper removes the minted id's server files, and no other id's, when ${label}`, { timeout: 60000, skip: !isLinux }, async (t) => {
    const { w, id, files } = await reapedWithFiles(t, setUp);

    assert.deepEqual(await instanceCalls(), calls(id));
    for (const file of files.own) assert.equal(existsSync(file), false, `${file} was left`);
    assert.match(w.readLog(), new RegExp(`Removed the server files of instance ${id}, \\d+ms after wrapper ${w.proc.pid} ended`));
    assert.equal(existsSync(w.logFile), true);
  });
}

for (const [label, setUp, calls, why] of [
  ['its stop exits non-zero', () => fs.writeFile(path.join(root, 'stop-fails'), ''), (id) => [`instance ${id} stop`], 'the launcher did not stop it cleanly'],
  ['its remove exits non-zero', () => fs.writeFile(path.join(root, 'remove-fails'), ''), stopAndRemove, 'the launcher did not remove it cleanly'],
  ['the launcher\'s --help fails', () => fs.writeFile(path.join(root, 'help-fails'), ''), () => [], 'whether the launcher runs instances is unknown'],
]) {
  test(`the reaper leaves the minted id's server files when ${label}`, { timeout: 60000, skip: !isLinux }, async (t) => {
    const { w, id, files } = await reapedWithFiles(t, setUp);

    assert.deepEqual(await instanceCalls(), calls(id));
    for (const file of files.own) assert.equal(existsSync(file), true, `${file} was removed`);
    assert.match(w.readLog(), new RegExp(`Left the server files of instance ${id}: ${why}, \\d+ms after wrapper ${w.proc.pid} ended`));
    assert.doesNotMatch(w.readLog(), /Removed the server files/);
  });
}

for (const [label, recreated, calls] of [
  ['asks the launcher nothing for an instance its server saw gone', false, () => []],
  ['still stops and removes an instance its server saw gone once its directory is back', true, stopAndRemove],
]) {
  test(`the reaper ${label}, and removes the record with the server files`, { timeout: 60000, skip: !isLinux }, async (t) => {
    const stores = await storeFolders(t);
    const w = startWrapper({ ...ownEnv, ...stores.env }, OWN);
    t.after(() => w.stop());
    assert.ok(await w.initialize(0), 'the wrapper did not start');
    const id = environOf(await serverPid(w)).UNITY_INSPECTOR_INSTANCE_ID;
    const files = await stores.seed(id);
    const marker = path.join(stores.env.UNITY_INSPECTOR_LAUNCHES_DIR, `${id}.gone`);
    await fs.writeFile(marker, `${path.join(root, id)}\n`);
    if (recreated) await seedInstance(id);

    const done = exited(w);
    w.proc.kill('SIGTERM');
    await done;
    assert.ok(await w.waitForReaper(), 'the reaper never finished');

    assert.deepEqual(await instanceCalls(), calls(id));
    if (!recreated) assert.deepEqual(await launcherCalls(), [], 'the launcher was asked anything');
    for (const file of [...files.own, marker]) assert.equal(existsSync(file), false, `${file} was left`);
    for (const file of files.others) assert.equal(existsSync(file), true, `${file}, another id's, was removed`);
    const log = w.readLog();
    assert.equal(new RegExp(`Instance ${id} is already gone: its server saw ${root}/${id} gone and nothing has launched it since, \\d+ms after wrapper ${w.proc.pid} ended`).test(log), !recreated, log);
    assert.match(log, new RegExp(`Removed the server files of instance ${id}, \\d+ms after wrapper ${w.proc.pid} ended`));
  });
}
