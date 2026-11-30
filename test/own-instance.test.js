import { LAUNCH_RECORDS_SCRATCH, REMOTE_FILES_SCRATCH, TEST_RESULTS_SCRATCH } from './support/session.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { useStubLauncher } from './support/stub-launcher.js';
import { fakeProcReader, recordingKill, recordingProcReader } from './support/fake-proc.js';
import { startWrapper } from './support/wrapper-harness.js';
import { reply, startStubServer } from './support/stub-server.js';
import { fakeRemoteFs, remoteFsHandler } from './support/remote-fs.js';

const isLinux = process.platform === 'linux';
const SESSION = 'own-session-4d1b';
const INSTANCE = `${SESSION}-9c07e2aa`;
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'own-instances-')));
const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'own-launcher-bin-'));
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'own-instance-scratch-'));
const { launcher, stageRoot } = await useStubLauncher({ session: SESSION, root, binDir });
const instanceDir = path.join(root, INSTANCE);

// Listing the tools asks the user's launch command for its --help, which launches nothing
const userLaunchMarker = path.join(scratch, 'user-game-launched');
const userLauncher = path.join(scratch, 'user-launcher.sh');
await fs.writeFile(userLauncher, `case "$1" in --help|--args-help) exit 0;; esac\n: > '${userLaunchMarker}'\n`);
process.env.BROFORCE_LAUNCH_CMD = `sh ${userLauncher}`;

const {
  activeTarget,
  buildToolList,
  configureLaunchTiming,
  handleToolCall,
  resetTargetResolution,
  setServerPlatform,
  unityClient,
} = await import('../index.js');
const { LINUX_GAME_COMM, invalidateGameProcessScan, resetInstanceModeProbe, setKillSignaler, setProcReader } = await import('../lib/game-process.js');
const { NO_INSTANCE_REASONS, instanceConfig, sessionFolder, sessionInstanceId } = await import('../lib/instance.js');
const { launchOutputFile } = await import('../lib/session-stores.js');
const { logMirrorPaths } = await import('../lib/remote-files.js');

const tokenOf = (seed) => createHash('sha256').update(seed).digest('hex');
const ownStartTicks = () => {
  const stat = readFileSync('/proc/self/stat', 'utf8');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
};
const WATCH = isLinux ? `${process.pid} ${ownStartTicks()}` : '1 1';
const WATCHER = { [process.pid]: { comm: 'node', startTicks: Number(WATCH.split(' ')[1]) } };
const USER_GAME = { 4242: { comm: LINUX_GAME_COMM, cwd: '/home/player/Broforce', startTicks: 100 } };
const CONTROLS = ['calls.log', 'launch-session.log', 'endpoint-watch', 'endpoint-port', 'endpoint-token', 'no-instance-mode', 'tokens', 'help-fails', 'list-fails-after'];

let kill = recordingKill();

test.after(async () => {
  unityClient.disconnect();
  setProcReader(null);
  setKillSignaler(null);
  setServerPlatform();
  delete process.env.UNITY_INSPECTOR_INSTANCE_ID;
  for (const dir of [root, binDir, scratch]) await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  setServerPlatform('linux');
  resetInstanceModeProbe();
  resetTargetResolution();
  unityClient.disconnect();
  process.env.CLAUDE_SESSION_ID = SESSION;
  process.env.UNITY_INSPECTOR_INSTANCE_ID = INSTANCE;
  process.env.BROFORCE_INSTANCE_CMD = launcher;
  setProcReader(fakeProcReader({ ...WATCHER, ...USER_GAME }));
  kill = recordingKill();
  setKillSignaler(kill);
  await fs.rm(instanceDir, { recursive: true, force: true });
  await fs.rm(path.join(root, SESSION), { recursive: true, force: true });
  for (const name of CONTROLS) await fs.rm(path.join(root, name), { recursive: true, force: true });
  await fs.rm(userLaunchMarker, { force: true });
  configureLaunchTiming({ portWaitMs: 600, instanceBudgetMs: 6000, startConfirmMs: 600, startStableMs: 150, startPollMs: 50 });
});

const call = (name, args = {}) => handleToolCall({ params: { name, arguments: args } });
const textOf = (response) => response.content.map((c) => c.text).join('\n');
const control = (name, contents) => fs.writeFile(path.join(root, name), contents);
const launcherCalls = async () => (await fs.readFile(path.join(root, 'calls.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
const under = (file, dir) => assert.ok(file.startsWith(`${dir}${path.sep}`), `${file} is not under ${dir}`);

function payload(response) {
  const text = response.content[0].text;
  assert.ok(!text.startsWith('Error: '), text);
  const body = JSON.parse(text);
  assert.equal(Boolean(response.isError), body.success === false, `isError goes with success: false: ${text}`);
  return body;
}

async function placedGame(t) {
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, 'the game started\n');
  const gamePath = '/game/home/Broforce/Mods/Unity Inspector Mod/Screenshots/screenshot_own.png';
  remote.write(gamePath, 'the game\'s own bytes');
  const stub = await startStubServer(remoteFsHandler(remote, {
    take_screenshot: (request, socket) => reply(socket, request.id, { success: true, path: gamePath }),
    game_state: { scene: 'Test Evan2', isInGame: false },
  }));
  t.after(() => stub.close());
  await control('endpoint-watch', WATCH);
  await control('endpoint-port', String(stub.port));
  await control('endpoint-token', `${tokenOf(INSTANCE)}\n`);
  return { stub, gamePath };
}

test('UNITY_INSPECTOR_INSTANCE_ID is the instance id and the session folder, and a malformed one is never dropped for CLAUDE_SESSION_ID', () => {
  const options = { platform: 'linux', warn: () => assert.fail('a malformed UNITY_INSPECTOR_INSTANCE_ID was warned about as dropped') };
  const env = (id) => ({ CLAUDE_SESSION_ID: SESSION, UNITY_INSPECTOR_INSTANCE_ID: id, BROFORCE_INSTANCE_CMD: launcher });

  assert.deepEqual(sessionInstanceId(env(INSTANCE), options), { id: INSTANCE, reason: null });
  assert.equal(sessionFolder(env(INSTANCE), 4242), INSTANCE);
  assert.equal(instanceConfig(env(INSTANCE), options).id, INSTANCE);
  assert.deepEqual(instanceConfig(env(INSTANCE), options).launchArgs, ['instance', INSTANCE, 'launch']);

  for (const bad of ['', '   ', 'has spaces', 'x'.repeat(65), 'slash/id']) {
    const answer = sessionInstanceId(env(bad), options);
    assert.equal(answer.id, null, bad);
    assert.match(answer.reason, /^UNITY_INSPECTOR_INSTANCE_ID is not a usable instance id \(".*" does not match /, bad);
    assert.equal(instanceConfig(env(bad), options).isAgentInstance, false, bad);
    assert.equal(sessionFolder(env(bad), 4242), 'pid-4242', `${bad} fell back to the session's own folder`);
  }
});

test('the instance id names the instance and every per-instance folder, and the launcher still gets the session id', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { stub, gamePath } = await placedGame(t);

  const launched = payload(await call('launch_game'));
  assert.equal(launched.success, true, launched.message);
  assert.equal(launched.target, 'instance');
  assert.deepEqual(launched.instance, { id: INSTANCE, port: stub.port });
  const calls = await launcherCalls();
  assert.ok(calls.includes(`instance ${INSTANCE} launch`), calls.join(' | '));
  assert.ok(!calls.some((line) => line.includes(`instance ${SESSION} `)), calls.join(' | '));
  assert.equal((await fs.readFile(path.join(root, 'launch-session.log'), 'utf8')).trim(), SESSION,
    'the launcher\'s environment lost the session\'s CLAUDE_SESSION_ID');
  assert.equal(launched.remote.tokenFile, path.join(root, 'tokens', `${INSTANCE}.token`));

  assert.equal(launchOutputFile('instance'), path.join(LAUNCH_RECORDS_SCRATCH, `${INSTANCE}.instance.stderr`));
  assert.ok(existsSync(launchOutputFile('instance')), 'the launcher\'s capture was not made');
  assert.ok(existsSync(path.join(LAUNCH_RECORDS_SCRATCH, `${INSTANCE}.json`)), 'the launch record is not the instance\'s');
  assert.ok(!existsSync(path.join(LAUNCH_RECORDS_SCRATCH, `${SESSION}.json`)));

  const state = payload(await call('game_state'));
  assert.equal(state.target, 'instance');
  assert.equal(state.instance.id, INSTANCE);
  assert.equal(state.instance.root, instanceDir);
  assert.equal(state.instance.stage, path.join(stageRoot, INSTANCE, 'UMM'));

  const folder = path.join(REMOTE_FILES_SCRATCH, INSTANCE);
  const tail = payload(await call('read_log'));
  assert.equal(tail.path, logMirrorPaths(`127.0.0.1:${stub.port}`).player);
  under(tail.path, folder);
  assert.equal(tail.content, 'the game started');

  const shot = payload(await call('take_screenshot'));
  assert.equal(shot.gamePath, gamePath);
  under(shot.path, path.join(folder, 'screenshots'));

  const script = path.join(scratch, 'own-ping.json');
  await fs.writeFile(script, JSON.stringify({ name: 'own-ping', steps: [{ command: 'ping' }] }));
  const run = payload(await call('run_test_script', { script }));
  assert.equal(run.passed, true, JSON.stringify(run));
  under(run.resultsFile, path.join(TEST_RESULTS_SCRATCH, INSTANCE));
});

const NO_INSTANCE_CASES = [
  {
    cause: 'no launcher configured',
    reason: NO_INSTANCE_REASONS.noLauncher,
    set: () => { delete process.env.BROFORCE_INSTANCE_CMD; },
  },
  {
    cause: 'a launcher without instance mode',
    reason: 'the configured launcher offers no instance mode',
    set: () => control('no-instance-mode', ''),
  },
  {
    cause: 'a malformed id',
    reason: `UNITY_INSPECTOR_INSTANCE_ID is not a usable instance id ("has spaces" does not match`,
    set: () => { process.env.UNITY_INSPECTOR_INSTANCE_ID = 'has spaces'; },
  },
  {
    cause: 'an empty id',
    reason: `UNITY_INSPECTOR_INSTANCE_ID is not a usable instance id ("" does not match`,
    set: () => { process.env.UNITY_INSPECTOR_INSTANCE_ID = ''; },
  },
  {
    cause: 'not Linux',
    reason: NO_INSTANCE_REASONS.notLinux,
    set: () => { setServerPlatform('darwin'); },
  },
];

const TARGET_FREE = new Set(['list_scripts', 'list_test_scripts']);
const toolArgs = () => ({
  ping: {},
  list_gameobjects: {},
  inspect_gameobject: { path: '/Player' },
  inspect_component: { path: '/Player', componentType: 'Transform' },
  query_gameobjects: { namePattern: 'Player' },
  inspect_player: {},
  list_enemies: {},
  take_screenshot: {},
  execute_code: { code: '1' },
  modify_component: { path: '/Player', component: 'Transform', properties: { x: 1 } },
  teleport_player: { x: 1, y: 1 },
  set_player_health: { health: 1 },
  spawn_entity: { type: 'Mook', x: 1, y: 1 },
  trace_spawns: { action: 'read' },
  set_game_speed: { speed: 1 },
  list_campaigns: {},
  go_to_level: { campaignIndex: 0, levelIndex: 0 },
  swap_bro: { broName: 'Rambro' },
  list_bros: {},
  restart_level: {},
  simulate_input: { action: 'jump' },
  list_test_scripts: {},
  wait_for_game: { timeout: 0 },
  game_state: {},
  read_log: {},
  run_test_script: { script: path.join(scratch, 'fence.json') },
  execute_script: { path: path.join(scratch, 'Fence.cs') },
  list_scripts: {},
  unload_script: { path: 'Fence' },
  capture_animations: { out: path.join(scratch, 'fence-capture'), timeout: 1 },
  launch_game: {},
  stop_game: {},
});

async function assertUserGameUntouched(calls, what) {
  assert.deepEqual(calls, [], `${what} read the process table`);
  assert.deepEqual(kill.calls, [], `${what} sent a signal`);
  assert.equal(existsSync(userLaunchMarker), false, `${what} ran the user's game's launch command`);
}

test('with no usable instance every game tool is refused with the reason, game_state answers target: null, and nothing reads or signals the user\'s game', { timeout: 120000, skip: !isLinux }, async () => {
  await fs.writeFile(path.join(scratch, 'fence.json'), JSON.stringify({ name: 'fence', steps: [{ command: 'ping' }] }));
  await fs.writeFile(path.join(scratch, 'Fence.cs'), 'public static class Fence { public static void Main() {} }\n');
  const args = toolArgs();
  const tools = (await buildToolList()).map((tool) => tool.name);
  assert.deepEqual(tools.filter((name) => !(name in args)), [], 'a tool this test does not call');

  for (const { cause, reason, set } of NO_INSTANCE_CASES) {
    setServerPlatform('linux');
    resetInstanceModeProbe();
    resetTargetResolution();
    process.env.UNITY_INSPECTOR_INSTANCE_ID = INSTANCE;
    process.env.BROFORCE_INSTANCE_CMD = launcher;
    await fs.rm(path.join(root, 'no-instance-mode'), { force: true });
    await set();
    const { reader, calls } = recordingProcReader(USER_GAME);
    setProcReader(reader);
    kill = recordingKill();
    setKillSignaler(kill);

    const state = payload(await call('game_state'));
    assert.equal(state.target, null, cause);
    assert.equal(state.success, undefined, `${cause}: game_state with no target is an error reply`);
    assert.equal(state.instance, null, cause);
    assert.ok(state.instanceReason.startsWith(reason), `${cause}: ${state.instanceReason}`);
    assert.ok(state.message.includes(reason), `${cause}: ${state.message}`);
    assert.match(state.message, /^This server serves only its own game instance, which UNITY_INSPECTOR_INSTANCE_ID names, and has none: /, cause);

    for (const name of tools) {
      if (name === 'game_state') continue;
      const response = await call(name, args[name]);
      if (TARGET_FREE.has(name)) {
        assert.ok(!response.isError, `${cause}: ${name} needs no game and was refused: ${textOf(response)}`);
        continue;
      }
      assert.equal(response.isError, true, `${cause}: ${name} was not refused: ${textOf(response)}`);
      assert.ok(textOf(response).includes(reason), `${cause}: ${name} did not name the reason: ${textOf(response)}`);
      assert.notEqual(activeTarget(), 'steam', `${cause}: ${name} moved the target to the user's game`);
    }
    const steam = await call('launch_game', { steam: true });
    assert.equal(steam.isError, true, cause);
    assert.match(textOf(steam), /steam: true is refused: this server serves only its own game instance/, cause);
    await assertUserGameUntouched(calls, cause);
  }
});

for (const { cause, control: file, contents, reason } of [
  {
    cause: "the launcher's --help fails",
    control: 'help-fails',
    contents: '1',
    reason: /the configured launcher did not answer `--help`[^.]*, so whether it can run that instance is unknown/,
  },
  {
    cause: "the launcher's list cannot be read",
    control: 'list-fails-after',
    contents: '0',
    reason: /`[^`]* instance list --json` could not be read, so where it keeps its instances is unknown/,
  },
]) {
  test(`while ${cause}, game_state answers target: null and ping, launch_game {} and stop_game are refused, with nothing reaching the user's game`, { timeout: 60000, skip: !isLinux }, async () => {
    await control(file, contents);
    const { reader, calls } = recordingProcReader(USER_GAME);
    setProcReader(reader);

    const state = payload(await call('game_state'));
    assert.equal(state.target, null, cause);
    assert.match(JSON.stringify(state), reason, cause);

    for (const name of ['ping', 'launch_game', 'stop_game']) {
      const response = await call(name, {});
      assert.equal(response.isError, true, `${name} was not refused: ${textOf(response)}`);
      assert.match(textOf(response), reason, name);
      assert.notEqual(activeTarget(), 'steam', `${name} moved the target to the user's game`);
    }
    await assertUserGameUntouched(calls, cause);
  });
}

test('steam: true is refused while the instance is served, and the target stays on it',{ timeout: 30000, skip: !isLinux }, async (t) => {
  await placedGame(t);
  assert.equal(payload(await call('launch_game')).success, true);

  for (const extra of [{}, { restart: true }, { launchArgs: '' }]) {
    const refused = await call('launch_game', { steam: true, ...extra });
    assert.equal(refused.isError, true);
    assert.equal(textOf(refused), 'Error: launch_game\'s steam: true is refused: this server serves only its own game ' +
      'instance, which UNITY_INSPECTOR_INSTANCE_ID names, never the user\'s game. Nothing was launched or changed.');
    assert.equal(activeTarget(), 'instance');
  }
  assert.equal(existsSync(userLaunchMarker), false);
});

test('in own-instance mode no tool reads the user\'s game or signals anything while its instance runs on another machine', { timeout: 120000, skip: !isLinux }, async (t) => {
  await placedGame(t);
  await fs.writeFile(path.join(scratch, 'fence.json'), JSON.stringify({ name: 'fence', steps: [{ command: 'ping' }] }));
  await fs.writeFile(path.join(scratch, 'Fence.cs'), 'public static class Fence { public static void Main() {} }\n');
  assert.equal(payload(await call('launch_game')).success, true);
  const { reader, calls } = recordingProcReader({ ...WATCHER, ...USER_GAME });
  setProcReader(reader);
  invalidateGameProcessScan();
  const args = toolArgs();
  const tools = (await buildToolList()).map((tool) => tool.name).filter((name) => name !== 'stop_game');

  await call('launch_game', { steam: true });
  for (const name of [...tools, 'stop_game']) {
    await call(name, args[name]);
    assert.equal(activeTarget(), 'instance', `${name} moved the target`);
  }
  await assertUserGameUntouched(calls.filter((read) => read !== 'stat'), 'a tool');
  assert.ok((await launcherCalls()).includes(`instance ${INSTANCE} stop`), 'stop_game did not go through the launcher');
});

test('a declared remote is allowed, and launch_game {} goes back to the instance, never the user\'s game', { timeout: 60000, skip: !isLinux }, async (t) => {
  const remoteToken = tokenOf('declared');
  const declaredFile = path.join(scratch, 'declared.token');
  await fs.writeFile(declaredFile, `${remoteToken}\n`);
  const declaredGame = await startStubServer((request, socket) => reply(socket, request.id, {}));
  t.after(() => declaredGame.close());
  const remote = { host: '127.0.0.1', port: declaredGame.port, tokenFile: declaredFile };

  const declared = payload(await call('launch_game', { remote }));
  assert.equal(declared.success, true, declared.message);
  assert.equal(declared.target, 'remote');
  assert.equal(payload(await call('ping')).success, undefined);
  assert.equal(declaredGame.hellos.length, 1);

  const { stub } = await placedGame(t);
  const back = payload(await call('launch_game'));
  assert.equal(back.success, true, back.message);
  assert.equal(back.target, 'instance');
  assert.deepEqual(back.instance, { id: INSTANCE, port: stub.port });
  assert.equal(existsSync(userLaunchMarker), false);

  resetTargetResolution();
  delete process.env.BROFORCE_INSTANCE_CMD;
  assert.equal(payload(await call('launch_game', { remote })).target, 'remote');
  const refused = await call('launch_game');
  assert.equal(refused.isError, true);
  assert.match(textOf(refused), /^Error: Nothing was launched\. This server serves only its own game instance, which UNITY_INSPECTOR_INSTANCE_ID names, and has none: BROFORCE_INSTANCE_CMD is not set/);
  assert.equal(activeTarget(), 'remote');
  assert.equal(existsSync(userLaunchMarker), false);
});

const FENCED_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'support', 'fenced-server.js');

test('own-instance mode outlives a restart of the server process with the same environment', { timeout: 120000, skip: !isLinux }, async (t) => {
  const w = startWrapper({
    UNITY_INSPECTOR_MCP_CHILD: FENCED_SERVER,
    UNITY_INSPECTOR_INSTANCE_ID: INSTANCE,
    BROFORCE_INSTANCE_CMD: '',
  });
  t.after(() => w.stop());
  assert.ok(await w.initialize(0), 'the server never answered initialize');
  let nextId = 1;
  const callServer = async (name, args = {}) => {
    const id = nextId++;
    w.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const answer = await w.waitFor((m) => m.id === id, 30000);
    assert.ok(answer?.result, `${name} got no answer: ${JSON.stringify(answer)}`);
    return answer.result;
  };
  const stillOwnInstance = async () => {
    const state = JSON.parse((await callServer('game_state')).content[0].text);
    assert.equal(state.target, null);
    assert.match(state.message, /serves only its own game instance.*BROFORCE_INSTANCE_CMD is not set/);
    const ping = await callServer('ping');
    assert.equal(ping.isError, true);
    assert.match(textOf(ping), /serves only its own game instance/);
    assert.match(textOf(await callServer('launch_game', { steam: true })), /steam: true is refused/);
  };

  await stillOwnInstance();
  assert.match((await callServer('restart_server')).content[0].text, /"success":true/);
  await stillOwnInstance();
  assert.equal(existsSync(userLaunchMarker), false);
});

test('a stop_game { remove: true } of an instance already removed asks the launcher nothing and records it gone, and the next launch clears that record', { timeout: 60000, skip: !isLinux }, async (t) => {
  await placedGame(t);
  const marker = path.join(LAUNCH_RECORDS_SCRATCH, `${INSTANCE}.gone`);
  const instanceVerbs = async () => (await launcherCalls()).filter((line) => line.startsWith(`instance ${INSTANCE} `));

  assert.equal(payload(await call('launch_game')).success, true);
  const first = payload(await call('stop_game', { remove: true }));
  assert.equal(first.removed, true, first.message);
  assert.deepEqual(await instanceVerbs(), [`instance ${INSTANCE} launch`, `instance ${INSTANCE} stop`, `instance ${INSTANCE} remove`]);
  assert.equal(await fs.readFile(marker, 'utf8'), `${instanceDir}\n`);

  const again = payload(await call('stop_game', { remove: true }));
  assert.equal(again.success, true, again.message);
  assert.equal(again.removed, true, again.message);
  assert.equal(again.message, `Instance ${INSTANCE} is already gone: ${instanceDir} does not exist and no game or launch of it is running, ` +
    'so the configured launcher was not asked to stop or remove it.');
  assert.equal((await instanceVerbs()).length, 3, 'the launcher was asked to stop or remove an instance already gone');
  assert.equal(await fs.readFile(marker, 'utf8'), `${instanceDir}\n`);

  assert.equal(payload(await call('launch_game')).success, true);
  assert.equal(existsSync(marker), false, 'the launch left the instance recorded as gone');
});
