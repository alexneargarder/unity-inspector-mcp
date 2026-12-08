import { LAUNCH_RECORDS_SCRATCH, NOT_WSL, NO_OP_LAUNCH_CMD, TEST_RESULTS_SCRATCH } from './support/session.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { STUB_GAME_ROOT, fakeInspector, instanceListJsonl, seedInstanceDir, useStubLauncher, writeEndpointRecord, writeStubStopCommand } from './support/stub-launcher.js';
import { conditionalProcReader, fakeFileSystem, fakeProcReader } from './support/fake-proc.js';
import { reply, startStubServer } from './support/stub-server.js';
import { cancelAtEnd, until } from './support/until.js';

const isLinux = process.platform === 'linux';
const SESSION = 'launch-session-a41f';
// The server canonicalizes the instances root the launcher reports, and TMPDIR can be a symlink
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'instances-')));
const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'launcher-bin-'));
const { instanceDir, launcher, stagePath } = await useStubLauncher({ session: SESSION, root, binDir });

const {
  activeTarget,
  adoptRunningInstance,
  buildToolList,
  configureLaunchTiming,
  discoverInstancesRoot,
  handleToolCall,
  instanceLaunchRefusal,
  instanceModeAvailable,
  launchLogTail,
  resetTargetResolution,
  resolveTarget,
  sessionInstance,
  setServerPlatform,
  unityClient,
  userGame,
} = await import('../index.js');
const INSTANCE_BUDGET_CEILING_MS = configureLaunchTiming().instanceBudgetMs;
const LAUNCH_POLL_CEILING_MS = configureLaunchTiming().launchPollMs;
const { LINUX_GAME_COMM, forgetGameDataLocations, gameDataLocations, instanceModeChecked, instanceProbeFailure, invalidateGameProcessScan, lastSpawnOptions, parseStatStartTicks, probeLauncherHelp, resetInstanceModeProbe, setCommandSpawner, setKillSignaler, setKillTiming, setProcReader, setStderrDrainProgram } = await import('../lib/game-process.js');
const { launchOutputFile, launchRecordFile, launchRecordsRoot } = await import('../lib/session-stores.js');
const { claudeSession, ownInstanceSessionProblem, sessionFolder, sessionInstanceId } = await import('../lib/instance.js');
const { forgetLaunchRecords, launchRecordsWritten } = await import('../lib/launch-record.js');

const inspector = await fakeInspector();
test.after(() => inspector.close());
test.after(() => setProcReader(null));
test.after(() => setKillSignaler());
test.after(() => fs.rm(root, { recursive: true, force: true }));
test.after(() => fs.rm(binDir, { recursive: true, force: true }));

const callsLog = path.join(root, 'calls.log');
const portFile = path.join(instanceDir, 'port');
const endpointFile = path.join(instanceDir, 'endpoint');
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const neitherWritten = `neither an inspector port has been written to ${portFile} nor an endpoint record to ${endpointFile}, so there is nothing to connect to.`;
const control = (name, contents) => fs.writeFile(path.join(root, name), contents);
const clearControl = (name) => fs.rm(path.join(root, name), { force: true });

const slowLaunchFinished = () => until(async () =>
  (await fs.readFile(path.join(instanceDir, 'launch.log'), 'utf8').catch(() => '')).includes('launch: set up'));

async function launcherCalls() {
  try {
    return (await fs.readFile(callsLog, 'utf8')).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

beforeEach(async () => {
  resetInstanceModeProbe();
  resetTargetResolution();
  setProcReader(fakeProcReader({}));
  unityClient.disconnect();
  configureLaunchTiming({ capPollMs: 50, capWaitMs: 120000, portWaitMs: 10000, instanceBudgetMs: INSTANCE_BUDGET_CEILING_MS, launchCommandMs: 600000, vanillaExitWaitMs: 45000, rootRetryMs: 15000, probeRetryMs: 15000, startConfirmMs: 15000, startStableMs: 150, startPollMs: 50, launchOutputMs: 60000 });
  process.env.CLAUDE_SESSION_ID = SESSION;
  await fs.rm(instanceDir, { recursive: true, force: true });
  await fs.rm(callsLog, { force: true });
  for (const name of ['cap-refusals', 'launch-fails', 'skip-port', 'slow-launch', 'slow-fail', 'stderr-only', 'decoy-port', 'bad-port', 'list-fails-after', 'list.json', 'stop-leaves-survivor', 'user-game-stopped', 'owner-at-launch', 'slow-help', 'creates-nothing', 'stop-fails', 'help-fails', 'no-instance-mode', 'hang-help', 'create-late', 'launch-terminated', 'stop-refused', 'held-launch', 'cap-refusal-times', 'held-until-stop', 'held-stopped', 'stop-held', 'stop-holding', 'stop-released', 'cap-refusal-pids', 'empties-log', 'port-then-fail', 'port-then-fail-released', 'help-fails-count']) await clearControl(name);
  await control('allocated-port', String(inspector.port));
});

function payload(response) {
  const text = response.content.map((c) => c.text).join('\n');
  assert.ok(!text.startsWith('Error: '), text);
  const body = JSON.parse(text);
  assert.equal(Boolean(response.isError), body.success === false, `isError goes with success: false: ${text}`);
  return body;
}

// The instance's paths come from the root the launcher reports, which resolving the target settles
const rootedInstance = async () => {
  await resolveTarget();
  return sessionInstance();
};

const calledInTest = (t, name, args = {}) => cancelAtEnd(t, (signal) => handleToolCall({ params: { name, arguments: args } }, { signal }));
const launch = (t, args = {}) => calledInTest(t, 'launch_game', args);
const stop = (t, args = {}) => calledInTest(t, 'stop_game', args);

const withoutSessionId = () => {
  delete process.env.CLAUDE_SESSION_ID;
  resetTargetResolution();
};

const instanceGameOnceLaunched = (pid = 4242) => setProcReader(conditionalProcReader({}, {
  when: async () => (await launcherCalls()).some(call => call.startsWith(`instance ${SESSION} launch`)),
  extra: { [pid]: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } },
}));

test('with an instance launcher configured, launch_game and stop_game speak of this session\'s instance', { timeout: 30000, skip: !isLinux }, async () => {
  await resolveTarget();
  const tools = await buildToolList();
  const tool = (name) => tools.find((entry) => entry.name === name);
  assert.match(tool('launch_game').description, /by default this session's own game instance \(own profile, saves and port\), with steam: true the user's game/);
  assert.match(tool('launch_game').inputSchema.properties.launchArgs.description, /the instance launch by default, the user's game's with steam: true/);
  assert.match(tool('stop_game').inputSchema.properties.remove.description, /delete this session's instance/);
});

test('launch_game starts this session\'s instance and reads the allocated port back', { timeout: 30000, skip: !isLinux }, async (t) => {
  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.equal(result.target, 'instance');
  assert.equal(result.launchCommand, `${launcher} instance ${SESSION} launch`);
  assert.deepEqual(result.instance, { id: SESSION, port: inspector.port, seq: null });
  assert.equal(result.logs.umm, path.join(instanceDir, 'profile/UMM/Core/Log.txt'));
  assert.equal(result.logs.player, path.join(instanceDir, 'home/unity3d/Free Lives/Broforce/Player.log'));

  // The port came from the launcher, and the client is now pointed at it
  assert.equal(unityClient.port, inspector.port);
  assert.equal((await fs.readFile(path.join(instanceDir, 'port'), 'utf8')).trim(), String(inspector.port));

  // stdout carries the MCP protocol, so the launcher's stdout and stderr both go to the drain, never to this process
  const spawned = lastSpawnOptions();
  assert.equal(spawned.stdio[0], 'ignore');
  assert.equal(typeof spawned.stdio[2], 'number');
  assert.equal(spawned.stdio[1], spawned.stdio[2]);
  assert.equal(typeof spawned.drainPid, 'number');
  assert.ok(existsSync(launchOutputFile('instance')), 'the instance launcher\'s capture was not made');
  assert.equal(path.basename(launchOutputFile('instance')), `${SESSION}.instance.stderr`);

  const calls = await launcherCalls();
  assert.deepEqual(calls.slice(0, 2), ['--help', 'instance list --json'],
    'the launcher is asked for its instance mode, then for where it keeps its instances');
  assert.ok(calls.includes(`instance ${SESSION} launch`), calls.join(' | '));
  assert.ok(!calls.some(call => call.includes('--port')), 'the server never asks for a port');
});

// A mod whose answer to the launch's scene-load read is `pending`, null once the game's own startup loads are done
async function startingInspector(t) {
  const mod = { pending: 'the game is still on its LoadingScreen scene', reads: 0 };
  const server = await startStubServer((request, socket) => {
    if (request.method !== 'execute_code') return reply(socket, request.id, {});
    mod.reads++;
    reply(socket, request.id, { success: true, result: mod.pending, resultSet: true, output: '' });
  });
  t.after(() => server.close());
  await control('allocated-port', String(server.port));
  return mod;
}

test('launch_game answers only once the game\'s own startup scene loads are done', { timeout: 30000, skip: !isLinux }, async (t) => {
  const mod = await startingInspector(t);
  const call = launch(t);

  await until(() => mod.reads >= 2, t, call, 'a second scene-load read');
  mod.pending = null;
  const result = payload(await call);

  assert.equal(result.success, true, result.message);
  assert.ok(mod.reads >= 3, `${mod.reads} reads`);
});

test('a launch whose startup scene loads never settle fails at the instance budget, naming what is pending', { timeout: 30000, skip: !isLinux }, async (t) => {
  const mod = await startingInspector(t);
  const instanceBudgetMs = 1500;
  configureLaunchTiming({ instanceBudgetMs });

  const started = Date.now();
  const result = payload(await launch(t));

  assert.equal(result.success, false, result.message);
  assert.equal(result.state, 'unsettled');
  assert.match(result.message, /The game answers, but its scene loads had not settled after [\d.]+s \(\d+ attempts\): the game is still on its LoadingScreen scene/);
  assert.match(result.message, /call wait_for_game to keep waiting for it/);
  assert.ok(Date.now() - started >= instanceBudgetMs, `answered ${Date.now() - started}ms in`);
  assert.ok(mod.reads >= 2, `${mod.reads} reads`);
});

test('a launch that finds the instance already running names the game it would have started', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(portFile, String(inspector.port));
  setProcReader(fakeProcReader({
    900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 },
  }));

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.equal(result.alreadyRunning, true);
  // The game already running is the one this launch would have started, so it is named the same way
  assert.deepEqual(result.instance, { id: SESSION, port: inspector.port });
  assert.deepEqual(result.logs, {
    umm: path.join(instanceDir, 'profile/UMM/Core/Log.txt'),
    player: path.join(instanceDir, 'home/unity3d/Free Lives/Broforce/Player.log'),
  });
  assert.ok(!(await launcherCalls()).includes(`instance ${SESSION} launch`), 'and nothing was launched');
});

function launchSpawns(t) {
  const spawns = [];
  setCommandSpawner((command, args, options) => {
    if (args.includes('launch')) spawns.push(Date.now());
    return spawn(command, args, options);
  });
  t.after(() => setCommandSpawner());
  return spawns;
}

test('a launch that writes no port is reported rather than waited out', { timeout: 90000, skip: !isLinux }, async (t) => {
  await control('skip-port', '1');
  const instanceBudgetMs = 60000;
  configureLaunchTiming({ instanceBudgetMs, portWaitMs: 600 });
  const spawns = launchSpawns(t);

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.equal(result.state, 'no-port');
  // The launch command's own elapsed time, not the port wait it was never held up by
  assert.match(result.message, new RegExp(`finished after \\d+\\.\\ds and ${escaped(neitherWritten)}`));
  assert.ok(Date.now() - spawns[0] < instanceBudgetMs, `answered ${Date.now() - spawns[0]}ms after the launch command started`);
});

function heldLauncher(t) {
  const held = { child: null, calledAt: null };
  setCommandSpawner((command, args, options) => {
    if (!args.includes('launch')) return spawn(command, args, options);
    held.calledAt = Date.now();
    held.child = spawn(command, args, options);
    return held.child;
  });
  t.after(async () => {
    setCommandSpawner();
    const { child } = held;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    process.kill(-child.pid, 'SIGKILL');
    await exited;
  });
  return held;
}

test('an instance launch command still running past the instance budget with no game is waited for, up to the ceiling', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('held-launch', '1.5');
  configureLaunchTiming({ instanceBudgetMs: 300 });

  const started = Date.now();
  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.deepEqual(result.instance, { id: SESSION, port: inspector.port, seq: null });
  assert.ok(Date.now() - started >= 1500, `the wait ended ${Date.now() - started}ms in, before the launch command did`);

  await control('held-launch', '600');
  await fs.rm(instanceDir, { recursive: true, force: true });
  const { instanceBudgetMs, launchCommandMs, startPollMs } = configureLaunchTiming({ launchCommandMs: 800, portWaitMs: 600 });
  const table = fakeProcReader({});
  const looks = [];
  setProcReader({ ...table, pids: async () => { looks.push(Date.now()); return table.pids(); } });
  const held = heldLauncher(t);
  const atCeiling = payload(await launch(t));
  const repliedAt = Date.now();
  assert.equal(atCeiling.success, false, atCeiling.message);
  assert.equal(atCeiling.state, 'no-port');
  const reported = Number(atCeiling.message.match(/was still running after ([\d.]+)s and was left to finish/)?.[1]);
  assert.ok(reported >= launchCommandMs / 1000, atCeiling.message);
  // The ceiling counts from the wait's start, at least the instance budget before its first look, and the wait ends at its first look past it, so only a look already under way there comes after it
  const firstLook = looks.find((at) => at >= held.calledAt + instanceBudgetMs);
  const pastCeiling = looks.filter((at) => at >= firstLook - instanceBudgetMs + launchCommandMs + startPollMs && at <= repliedAt);
  assert.ok(pastCeiling.length <= 1, `the wait looked for the game ${pastCeiling.length} times past its ceiling: ${atCeiling.message}`);
});

test('an instance launch command whose game is seen is waited for no longer than the instance budget', { timeout: 90000, skip: !isLinux }, async (t) => {
  await control('held-launch', '600');
  const held = heldLauncher(t);
  setProcReader(conditionalProcReader({}, {
    when: async () => held.child !== null,
    extra: { 4242: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } },
  }));
  configureLaunchTiming({ instanceBudgetMs: 300, portWaitMs: 600 });

  const result = payload(await launch(t));

  assert.equal(result.success, false, result.message);
  assert.equal(result.state, 'no-port');
  assert.match(result.message, /was still running after 0\.3s and was left to finish/);
});

const capRefusalTimes = async () =>
  (await fs.readFile(path.join(root, 'cap-refusal-times'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map(Number);
const instanceLaunches = async () => (await launcherCalls()).filter(call => call === `instance ${SESSION} launch`).length;

test('a launch refused at the cap launches again every capPollMs, reading no list, until a slot frees', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('cap-refusals', '2');
  configureLaunchTiming({ capPollMs: 400, capWaitMs: 120000 });
  await resolveTarget();
  const listsBefore = (await launcherCalls()).filter(call => call === 'instance list --json').length;

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.equal(result.instance.port, inspector.port);
  assert.equal(await instanceLaunches(), 3);
  const [first, second] = await capRefusalTimes();
  const third = Number((await fs.stat(portFile)).mtimeMs);
  assert.ok(second - first >= 390, `the second launch came ${second - first}ms after the first refusal`);
  assert.ok(third - second >= 390, `the third launch came ${third - second}ms after the second refusal`);
  // The success reply's own runningInstances is the only list read the launch makes
  assert.equal((await launcherCalls()).filter(call => call === 'instance list --json').length, listsBefore + 1);
  assert.ok(Array.isArray(result.runningInstances));
});

test('a cap that never frees ends at capWaitMs, quoting the launcher\'s last refusal and naming no running instances', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('cap-refusals', '99');
  const capPollMs = 100;
  configureLaunchTiming({ capPollMs, capWaitMs: 120000 });

  const launching = launch(t);
  await until(async () => (await capRefusalTimes()).length >= 3, t, launching);
  // The cap loop reads capWaitMs at each check, and its wait starts after the first refusal
  const capWaitMs = Date.now() - (await capRefusalTimes())[0] + capPollMs;
  configureLaunchTiming({ capWaitMs });
  const result = payload(await launching);
  const repliedAt = Date.now();

  assert.equal(result.success, false);
  assert.equal(result.state, 'cap-reached');
  const launches = await instanceLaunches();
  assert.ok(launches >= 3, `only ${launches} launches in the wait`);
  const refusals = await capRefusalTimes();
  assert.equal(refusals.length, launches);
  const waited = result.message.match(/ over (\d+\.\d)s, /);
  assert.ok(waited, result.message);
  const longestGap = Math.max(...refusals.slice(1).map((time, i) => time - refusals[i]));
  const afterLastRefusal = repliedAt - refusals.at(-1);
  assert.ok(Number(waited[1]) * 1000 <= capWaitMs + longestGap + afterLastRefusal + 50, `the cap wait overran: ${waited[1]}s against a ${capWaitMs}ms capWaitMs, refusals at most ${longestGap}ms apart and the reply ${afterLastRefusal}ms after the last`);
  assert.ok(launches <= Math.floor(capWaitMs / capPollMs) + 2, `${launches} launches in a ${capWaitMs}ms wait polled every ${capPollMs}ms`);
  assert.match(result.message, new RegExp(`^The configured launcher was at its instance cap and refused each of its ${launches} launches over \\d+\\.\\ds, so instance ${SESSION} was not started\\.`));
  assert.ok(result.message.endsWith(
    `\n\nLast lines of the launcher's output:\nError: cap reached: 2 of 2 slots in use by: busy-one, busy-two (refusal ${launches})`,
  ), result.message);
  assert.equal(result.runningInstances, undefined);
});

test('a launcher that fails ends the wait at once and reports its own log', { timeout: 90000, skip: !isLinux }, async (t) => {
  await control('launch-fails', '1');
  const instanceBudgetMs = 60000;
  configureLaunchTiming({ instanceBudgetMs });
  const spawns = launchSpawns(t);

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.equal(result.state, 'launcher-failed', result.message);
  assert.match(result.message, /exited with status 3/);
  assert.match(result.message, /the display could not be created/);
  assert.doesNotMatch(result.message, /raw game noise/);
  assert.ok(Date.now() - spawns[0] < instanceBudgetMs, `answered ${Date.now() - spawns[0]}ms after the launch command started`);
});

test('a launch a stop of the instance ended is reported in the launcher\'s own words', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('launch-terminated', '1');

  const result = payload(await launch(t));

  assert.equal(result.success, false, result.message);
  assert.equal(result.state, 'launcher-failed', result.message);
  assert.ok(
    result.message.includes(`launch: terminated by SIGTERM (a stop or remove of instance ${SESSION} sends one)`),
    result.message,
  );
});

test('a failed launch quotes this launch\'s launch.log and then the launcher\'s output, and the log alone with no drain', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('launch-terminated', '1');
  const reason = `launch: terminated by SIGTERM (a stop or remove of instance ${SESSION} sends one)`;
  const launchLog = path.join(instanceDir, 'launch.log');

  const result = payload(await launch(t));
  assert.equal(result.state, 'launcher-failed', result.message);
  assert.ok(result.message.endsWith(
    `\n\nLast lines of ${launchLog}:\n[2026-01-02 03:04:05] ${reason}` +
    `\n\nLast lines of the launcher's output:\nError: ${reason}`,
  ), result.message);

  setStderrDrainProgram([path.join(binDir, 'no-such-drain')]);
  t.after(() => setStderrDrainProgram());
  await fs.rm(launchLog);
  const undrained = payload(await launch(t));
  assert.equal(undrained.state, 'launcher-failed', undrained.message);
  assert.equal(lastSpawnOptions().stdio, 'ignore');
  assert.ok(undrained.message.endsWith(`\n\nLast lines of ${launchLog}:\n[2026-01-02 03:04:05] ${reason}`), undrained.message);
});

test('a vanilla launch on an instance reports the game started without mods', { timeout: 30000, skip: !isLinux }, async (t) => {
  instanceGameOnceLaunched();
  t.after(() => setProcReader(null));
  const result = payload(await launch(t, { vanilla: true }));

  assert.equal(result.success, true, result.message);
  assert.equal(result.vanilla, true);
  assert.match(result.message, new RegExp(`instance ${SESSION}`));
  assert.match(result.message, /nothing will answer/i);
  assert.ok((await launcherCalls()).includes(`instance ${SESSION} launch --vanilla`));
});

test('a vanilla launch waits on the launch command, not on an inspector', { timeout: 90000, skip: !isLinux }, async (t) => {
  // The launcher is still running when the budget runs out, and no port is ever written
  await control('slow-launch', '1');
  instanceGameOnceLaunched();
  t.after(() => setProcReader(null));
  t.after(slowLaunchFinished);
  const portWaitMs = 60000;
  configureLaunchTiming({ instanceBudgetMs: 500, portWaitMs });
  const spawns = launchSpawns(t);

  const result = payload(await launch(t, { vanilla: true }));

  assert.equal(result.success, true, result.message);
  assert.equal(result.vanilla, true);
  // The instance's own budget is the one spent, and the one reported
  assert.match(result.message, /still running after 0.5s and was left to finish/);
  assert.doesNotMatch(result.message, /45s/, 'the reported wait is not the one that was spent');
  // A port wait would run its whole length, since this launcher writes no port
  assert.ok(Date.now() - spawns[0] < portWaitMs, `the vanilla launch waited for a port, answering ${Date.now() - spawns[0]}ms after its command started`);
});

test('a vanilla launch at the cap is reported as the cap, not as a launch', { timeout: 30000, skip: !isLinux }, async (t) => {
  configureLaunchTiming({ capPollMs: 1, capWaitMs: 60 });
  await control('cap-refusals', '99');

  const result = payload(await launch(t, { vanilla: true }));

  assert.equal(result.success, false, result.message);
  assert.equal(result.state, 'cap-reached');
  assert.match(result.message, /Last lines of the launcher's output:\nError: cap reached: 2 of 2 slots in use by: busy-one, busy-two/);
});

test('a vanilla launch whose launcher fails late is still reported as a failure', { timeout: 30000, skip: !isLinux }, async (t) => {
  // It fails after the user's-game vanilla budget would have given up, but inside the instance's
  await control('slow-fail', '1');
  configureLaunchTiming({ vanillaExitWaitMs: 200 });

  const result = payload(await launch(t, { vanilla: true }));

  assert.equal(result.success, false, result.message);
  assert.equal(result.state, 'launcher-failed');
  assert.match(result.message, /exited with status 3/);
  assert.match(result.message, /the display could not be created/);
});

test('a live pidfile refuses a second game on the instance', { timeout: 30000, skip: !isLinux }, async () => {
  const config = await rootedInstance();
  const reader = fakeProcReader({ 4242: { comm: LINUX_GAME_COMM, cwd: config.workDir, startTicks: 100 } });

  const refusal = await instanceLaunchRefusal(config, {
    reader,
    fileSystem: fakeFileSystem({ [config.pidfile]: '4242' }),
  });
  assert.match(refusal, /pid 4242/);
  assert.match(refusal, /restart: true/);

  // A pidfile naming a process that is not this instance's game is stale, and no refusal
  assert.equal(
    await instanceLaunchRefusal(config, { reader, fileSystem: fakeFileSystem({ [config.pidfile]: '999' }) }),
    null,
  );
  assert.equal(await instanceLaunchRefusal(config, { reader, fileSystem: fakeFileSystem() }), null);
});

test('the log messages on an instance name its own two logs and no environment variable', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { findLogPath, resolveLogFile } = await import('../index.js');
  await fs.rm(instanceDir, { recursive: true, force: true });

  const missing = await handleToolCall({ params: { name: 'read_log', arguments: {} } });
  const text = missing.content.map((c) => c.text).join('\n');
  assert.equal(missing.isError, true, text);
  assert.match(text, new RegExp(`No log file for instance ${SESSION} yet`));
  assert.match(text, /profile\/UMM\/Core\/Log\.txt/);
  assert.match(text, /Player\.log/);
  assert.match(text, /Each appears only once the instance's game writes it, Unity Mod Manager's log only in a game with mods;/);
  assert.doesNotMatch(text, /UNITY_INSPECTOR_LOG/, 'a variable the instance target ignores was advised');

  // A log older than the running game is stale, and says so in the instance's own terms
  const ummLog = path.join(instanceDir, 'profile/UMM/Core/Log.txt');
  await fs.mkdir(path.dirname(ummLog), { recursive: true });
  await fs.writeFile(ummLog, 'an earlier run wrote this\n');
  const anHourAgo = new Date(Date.now() - 3600_000);
  await fs.utimes(ummLog, anHourAgo, anHourAgo);

  const resolved = await resolveLogFile(async () => null, async () => Date.now());
  assert.equal(resolved.path, ummLog);
  assert.equal(resolved.stale, true);
  assert.match(resolved.warning, new RegExp(`Neither of instance ${SESSION}'s logs has been written since it started`));
  assert.doesNotMatch(resolved.warning, /UNITY_INSPECTOR_LOG/);
  assert.equal(await findLogPath(async () => null, async () => null), ummLog);

  const playerLog = path.join(instanceDir, 'home/unity3d/Free Lives/Broforce/Player.log');
  await fs.mkdir(path.dirname(playerLog), { recursive: true });
  await fs.writeFile(playerLog, 'this run\n');
  await fs.writeFile(ummLog, 'this run too\n');
  const started = Date.now() - 60_000;
  assert.equal(await findLogPath(async () => null, async () => started), playerLog);
  assert.equal(await findLogPath(async () => null, async () => null), playerLog);

  await fs.utimes(playerLog, anHourAgo, anHourAgo);
  assert.equal(await findLogPath(async () => null, async () => started), ummLog, 'a player log the game no longer writes gives way');

  await fs.rm(ummLog, { force: true });
  const stalePlayer = await resolveLogFile(async () => null, async () => Date.now());
  assert.equal(stalePlayer.path, playerLog);
  assert.equal(stalePlayer.stale, true);
  assert.match(stalePlayer.warning, new RegExp(`Neither of instance ${SESSION}'s logs`));
  assert.doesNotMatch(stalePlayer.warning, /UNITY_INSPECTOR_LOG/);
});

test('the launch.log tail keeps the launcher lines and drops the game noise', async () => {
  const launchLog = path.join(instanceDir, 'launch.log');
  await fs.mkdir(path.dirname(launchLog), { recursive: true });

  const launcherLines = Array.from({ length: 25 }, (_, i) => `[2026-01-02 03:04:${String(i).padStart(2, '0')}] launch: step ${i}`);
  const noise = ['Fallback handler could not load library', 'NullReferenceException: Player.Start', ''];
  await fs.writeFile(launchLog, [...launcherLines, ...noise].join('\n'));

  const tail = await launchLogTail(await rootedInstance());
  const lines = tail.split('\n');

  assert.equal(lines.length, 20);
  assert.equal(lines[0], launcherLines[5]);
  assert.equal(lines.at(-1), launcherLines.at(-1));
  for (const line of lines) assert.match(line, /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /);
});

test('the launch.log tail is read from the end of a log the game filled, never whole', async () => {
  const { readFileTail } = await import('../index.js');
  const launchLog = path.join(instanceDir, 'launch.log');
  await fs.mkdir(path.dirname(launchLog), { recursive: true });
  const early = '[2026-01-02 03:04:05] launch: requested';
  const late = '[2026-01-02 03:04:09] launch: game pid 4242';
  await fs.writeFile(launchLog, `${early}\n${'game noise\n'.repeat(400000)}${late}\n`);

  const read = await readFileTail(launchLog, 1024);
  assert.ok(Buffer.byteLength(read) <= 1024);
  assert.ok(read.startsWith('game noise\n'), 'the read began mid-line');
  assert.equal(await launchLogTail(await rootedInstance()), late);
});

// The wrapper's pid and its start time, the line the wrapper compares itself against at shutdown
const OWNER_LINE_RE = new RegExp(`^${process.ppid} \\d+$`);
const ownerFile = path.join(instanceDir, 'owner.pid');

const startTicksOf = async (pid) => {
  const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
};

async function deadOwnerLine() {
  const { spawn } = await import('child_process');
  const child = spawn('sleep', ['5'], { stdio: 'ignore' });
  const line = `${child.pid} ${await startTicksOf(child.pid)}`;
  child.kill('SIGKILL');
  await new Promise((resolve) => child.once('exit', resolve));
  return line;
}

async function liveNewerOwner(t) {
  const { spawn } = await import('child_process');
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  return `${child.pid} ${await startTicksOf(child.pid)}`;
}

test('the id of an instance that already exists is claimed before its launcher runs', { timeout: 30000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);

  const result = payload(await launch(t));
  assert.equal(result.success, true, result.message);

  // The stub copies the file it found when launch ran, so the claim cannot have come afterwards
  const atLaunch = (await fs.readFile(path.join(root, 'owner-at-launch'), 'utf8')).trim();
  assert.match(atLaunch, OWNER_LINE_RE);
  assert.equal((await fs.readFile(ownerFile, 'utf8')).trim(), atLaunch);
});

test('a brand-new id launches, and is claimed once the launcher has created it', { timeout: 30000, skip: !isLinux }, async (t) => {
  await assert.rejects(fs.access(instanceDir), 'the id was not new to begin with');

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  // The launcher creates the instance it was asked for, which a claim made first would have denied it
  await fs.access(path.join(instanceDir, 'profile'));
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
  await assert.rejects(
    fs.access(path.join(root, 'owner-at-launch')),
    'the directory was claimed before the launcher could create it',
  );
});

test('a launcher that creates nothing leaves nothing claimed', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('creates-nothing', '1');

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.match(result.message, /exited with status 3/);
  await assert.rejects(fs.access(instanceDir), 'the claim created the directory the launcher refused to');
});

test('a launcher that fails after creating a brand-new id still leaves it claimed', { timeout: 30000, skip: !isLinux }, async (t) => {
  await assert.rejects(fs.access(instanceDir), 'the id was not new to begin with');
  await control('launch-fails', '1');

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.match(result.message, /exited with status 3/);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('a brand-new id claimed at the cap stays claimed once the freed slot launches', { timeout: 30000, skip: !isLinux }, async (t) => {
  await assert.rejects(fs.access(instanceDir), 'the id was not new to begin with');
  await control('cap-refusals', '1');

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('the ownership claim never creates the instance directory', { timeout: 30000, skip: !isLinux }, async () => {
  const { writeOwnerFile } = await import('../index.js');
  // The root has to be known for there to be a path to claim at all
  await resolveTarget();
  assert.equal(sessionInstance().ownerFile, ownerFile);

  assert.equal(await writeOwnerFile(sessionInstance()), null);
  await assert.rejects(fs.access(instanceDir), 'the claim created the instance directory');
});

test('the server records where it claimed the id, for the wrapper that stops it', { timeout: 30000, skip: !isLinux }, async (t) => {
  const claimFile = path.join(root, 'wrapper.claim');
  process.env.UNITY_INSPECTOR_MCP_CLAIM_FILE = claimFile;
  t.after(async () => {
    delete process.env.UNITY_INSPECTOR_MCP_CLAIM_FILE;
    await fs.rm(claimFile, { force: true });
  });
  await seedInstanceDir(instanceDir);

  const result = payload(await launch(t));
  assert.equal(result.success, true, result.message);
  // The wrapper knows no instances root, so this is the only path it can stop the instance by
  assert.equal((await fs.readFile(claimFile, 'utf8')).trim(), ownerFile);

  payload(await stop(t));
  await assert.rejects(fs.access(ownerFile));
  await assert.rejects(fs.access(claimFile), 'the claim outlived the owner file it named');
});

test('a server that finds its instance already running claims it', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  setProcReader(fakeProcReader({
    4242: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 },
  }));
  t.after(() => setProcReader(null));

  // The working directory is what settles it: nothing was launched from here
  assert.equal(await resolveTarget(), 'instance');
  await adoptRunningInstance();

  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('at startup the id is taken whenever the instance directory exists, game or none', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(ownerFile, `1 ${await startTicksOf(1)}\n`);
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));

  await resolveTarget();
  await adoptRunningInstance();

  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE, 'the older wrapper kept the id');
});

test('the id is claimed as soon as the root is known', { timeout: 30000, skip: !isLinux }, async (t) => {
  // The launcher takes its time over `--help`, and the old wrapper's takeover wait is running out
  await control('slow-help', '');
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  setProcReader(fakeProcReader({
    4242: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 },
  }));
  t.after(() => setProcReader(null));

  const started = Date.now();
  const resolved = resolveTarget();

  let claimedAt = null;
  while (claimedAt === null && Date.now() - started < 15000) {
    try {
      await fs.access(ownerFile);
      claimedAt = Date.now();
    } catch {
      await new Promise((done) => setTimeout(done, 25));
    }
  }

  assert.ok(claimedAt !== null, 'the id was never claimed');
  // Far inside the 15s the old wrapper waits before stopping the game it still thinks it owns
  assert.ok(claimedAt - started < 12000, `the claim took ${claimedAt - started}ms`);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
  assert.equal(await resolved, 'instance');

  // Nothing was launched: the claim followed the probe and the list the root came from, and no
  // command after them
  assert.deepEqual(await launcherCalls(), ['--help', 'instance list --json']);
});

test('a stage root the launcher reports is carried on the config', { timeout: 30000, skip: !isLinux }, async (t) => {
  const reported = process.env.STUB_STAGE_ROOT;
  process.env.STUB_STAGE_ROOT = '/srv/stage';
  t.after(() => { process.env.STUB_STAGE_ROOT = reported; });

  assert.equal(await resolveTarget(), 'instance');
  assert.equal(sessionInstance().stageRoot, '/srv/stage');
  assert.equal(sessionInstance().stagePath, `/srv/stage/${SESSION}/UMM`);
  // instancesRoot is where instances live; the launcher's own `root` in the same header is not,
  // and no path of this server's comes from it
  assert.equal(sessionInstance().instancesRoot, root);
  assert.equal(sessionInstance().root, instanceDir);
  assert.ok(!sessionInstance().root.startsWith(STUB_GAME_ROOT), sessionInstance().root);
});

test('a stage root that is not an absolute path is dropped, as a relative instances root is', { timeout: 30000, skip: !isLinux }, async (t) => {
  const reported = process.env.STUB_STAGE_ROOT;
  process.env.STUB_STAGE_ROOT = 'stages';
  t.after(() => { process.env.STUB_STAGE_ROOT = reported; });

  assert.equal(await resolveTarget(), 'instance', 'the instances root is absolute and the instance stands');
  assert.equal((await discoverInstancesRoot()).stageRoot, null);
  assert.equal(sessionInstance().stageRoot, null);
  assert.equal(sessionInstance().stagePath, null, 'resolving it against a cwd would name a directory of somebody else\'s');
  assert.equal(userGame().stageRoot, null);
});

test('a list the launcher cannot print leaves the session with no target until it can', { timeout: 30000, skip: !isLinux }, async (t) => {
  // Every read of the list is refused, the root discovery's included
  await control('list-fails-after', '0');

  assert.equal(await resolveTarget(), null);

  const state = payload(await handleToolCall({ params: { name: 'game_state', arguments: { detail: true } } }));
  assert.equal(state.target, null);
  assert.equal(state.port, null);
  assert.equal(state.success, false);
  assert.match(state.message, /no target yet/);
  assert.equal(state.instance, null);
  assert.match(state.instanceReason, /could not be read/);
  assert.match(state.instanceReason, /instance list --json/);

  const ping = await handleToolCall({ params: { name: 'ping', arguments: {} } });
  assert.equal(ping.isError, true);
  assert.match(ping.content[0].text, /no target yet/);
  assert.match(ping.content[0].text, /could not be read/);
  assert.equal(unityClient.connected, false);
  const stopped = await stop(t);
  assert.equal(stopped.isError, true);
  assert.match(stopped.content[0].text, /no target yet/);

  await clearControl('list-fails-after');
  configureLaunchTiming({ rootRetryMs: 0 });
  const settled = payload(await handleToolCall({ params: { name: 'game_state', arguments: { detail: true } } }));
  assert.equal(settled.target, 'instance');
  assert.equal(activeTarget(), 'instance');
  assert.deepEqual(settled.instance, { id: SESSION, port: null, root: instanceDir, stage: stagePath });
});

test("the user's game derives no data folders while the instances root is unknown, and its own once it is", { timeout: 30000, skip: !isLinux }, async (t) => {
  const games = fakeProcReader({
    4300: {
      comm: LINUX_GAME_COMM,
      cwd: path.join(root, 'other-session/work'),
      startTicks: 100,
      environ: [`XDG_CONFIG_HOME=${root}/other-session/home`, `DOORSTOP_TARGET_ASSEMBLY=${root}/other-session/profile/UMM/Core/UnityModManager.dll`],
    },
    4400: {
      comm: LINUX_GAME_COMM,
      cwd: '/srv/user game',
      startTicks: 100,
      environ: ['XDG_CONFIG_HOME=/srv/user config', 'DOORSTOP_TARGET_ASSEMBLY=/srv/user profile/UMM/Core/UnityModManager.dll'],
    },
  });
  forgetGameDataLocations();
  t.after(() => forgetGameDataLocations());
  const nothing = { configHomes: [], winePrefixes: [], ummLog: null, ummLogs: [] };

  // Another session's instance reads as the user's game while its root is unknown
  await control('list-fails-after', '0');
  setProcReader(games);
  assert.deepEqual(await gameDataLocations(userGame()), nothing);
  setProcReader(fakeProcReader({}));
  assert.deepEqual(await gameDataLocations(userGame()), nothing, 'nothing was remembered from that window');

  await clearControl('list-fails-after');
  configureLaunchTiming({ rootRetryMs: 0 });
  setProcReader(games);
  assert.deepEqual(await gameDataLocations(userGame()), {
    configHomes: ['/srv/user config'],
    winePrefixes: [],
    ummLog: '/srv/user profile/UMM/Core/Log.txt',
    ummLogs: ['/srv/user profile/UMM/Core/Log.txt'],
  });
});

test('a launcher that answers after startup has its running instance claimed and served', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('help-fails', '1');
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  await fs.writeFile(portFile, String(inspector.port));
  setProcReader(fakeProcReader({ 4242: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
  t.after(() => setProcReader(null));

  assert.equal(await resolveTarget(), null);
  await assert.rejects(fs.access(ownerFile), 'a game nothing could place was claimed');

  await clearControl('help-fails');
  configureLaunchTiming({ probeRetryMs: 0 });
  payload(await handleToolCall({ params: { name: 'ping', arguments: {} } }));

  assert.equal(activeTarget(), 'instance');
  assert.equal(unityClient.port, inspector.port);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

// A game of the user's own, and a signaler that records what it was sent and lets the process die
function gameRunning(pid, cwd, signaled) {
  const alive = new Set([pid]);
  setProcReader(fakeProcReader({ [pid]: { comm: LINUX_GAME_COMM, cwd, startTicks: 100 } }));
  setKillSignaler((target, signal) => {
    if (signal !== 0) signaled.push(`${signal} ${target}`);
    if (!alive.has(target)) {
      const error = new Error('ESRCH');
      error.code = 'ESRCH';
      throw error;
    }
    if (signal === 'SIGTERM') alive.delete(target);
    return true;
  });
}

const userGameRunning = (signaled) => gameRunning(800, '/home/x/.local/share/broforce-linux', signaled);
const foreignInstanceRunning = (signaled) => gameRunning(800, path.join(root, 'other-session', 'work'), signaled);

const clearProcessStubs = () => {
  setProcReader(null);
  setKillSignaler();
  setKillTiming();
};
const SURVIVOR_KILL_TIMING = { graceMs: 300, confirmMs: 300 };

test('a stop after the root is discovered acts on the config that knows it', { timeout: 40000, skip: !isLinux }, async (t) => {
  withoutSessionId();
  await control('list-fails-after', '0');
  const signaled = [];
  // Another session's instance game, which only the discovered root tells from the user's own
  foreignInstanceRunning(signaled);
  t.after(clearProcessStubs);

  assert.equal(await resolveTarget(), 'steam');
  assert.equal(userGame().instancesRoot, null);

  // The launcher answers again, and the stop is the first call to ask it
  await clearControl('list-fails-after');
  configureLaunchTiming({ rootRetryMs: 0 });

  const stopped = payload(await stop(t));

  assert.deepEqual(signaled, [], "another session's instance was signaled");
  assert.equal(stopped.success, false, stopped.message);
  assert.match(stopped.message, /No Broforce process is running for the user's game/);
});

test('with no launcher configured the user\'s game is stopped as it always was', { timeout: 40000, skip: !isLinux }, async (t) => {
  const configured = process.env.BROFORCE_INSTANCE_CMD;
  delete process.env.BROFORCE_INSTANCE_CMD;
  resetTargetResolution();
  const signaled = [];
  userGameRunning(signaled);
  t.after(() => {
    process.env.BROFORCE_INSTANCE_CMD = configured;
    clearProcessStubs();
  });

  assert.equal(await resolveTarget(), 'steam');
  const stopped = payload(await stop(t));

  assert.equal(stopped.success, true, stopped.message);
  assert.deepEqual(signaled, ['SIGTERM 800']);
});

test('off Linux the user\'s game is stopped as it always was', { timeout: 40000, skip: !isLinux }, async (t) => {
  setServerPlatform('darwin');
  const signaled = [];
  userGameRunning(signaled);
  t.after(() => {
    setServerPlatform();
    clearProcessStubs();
  });

  assert.equal(await resolveTarget(), 'steam');
  const stopped = payload(await stop(t));

  assert.equal(stopped.success, true, stopped.message);
  assert.deepEqual(signaled, ['SIGTERM 800']);
});

test('a launcher with no instance mode leaves the stop alone', { timeout: 40000, skip: !isLinux }, async (t) => {
  await control('no-instance-mode', '1');
  const signaled = [];
  userGameRunning(signaled);
  t.after(clearProcessStubs);

  assert.equal(await resolveTarget(), 'steam');
  assert.equal(instanceModeChecked(), false);
  const stopped = payload(await stop(t));

  assert.equal(stopped.success, true, stopped.message);
  assert.deepEqual(signaled, ['SIGTERM 800']);
  // There are no instances to be confused with, so the launcher was never asked for a list
  assert.deepEqual((await launcherCalls()).filter(call => call.includes('list')), []);
});

test('a launch of the user\'s game is held back while the instances root is unknown', { timeout: 40000, skip: !isLinux }, async (t) => {
  await control('list-fails-after', '0');
  const signaled = [];
  // A game in another session's instance, which without the root reads as the user's own
  foreignInstanceRunning(signaled);

  // A launch command that leaves a mark, so "nothing was launched" is a fact and not an absence
  const marker = path.join(root, 'user-game-launched');
  const script = path.join(binDir, 'stub-user-launch');
  await fs.writeFile(script, `#!/bin/sh\n: > '${marker}'\nexit 0\n`, { mode: 0o755 });
  process.env.BROFORCE_LAUNCH_CMD = script;
  setProcReader(conditionalProcReader({
    800: { comm: LINUX_GAME_COMM, cwd: path.join(root, 'other-session', 'work'), startTicks: 100 },
  }, {
    when: () => fs.access(marker).then(() => true, () => false),
    extra: { 801: { comm: LINUX_GAME_COMM, cwd: '/home/x/.local/share/broforce-linux', startTicks: 200 } },
  }));
  t.after(async () => {
    process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD;
    clearProcessStubs();
    await fs.rm(marker, { force: true });
  });

  const held = payload(await launch(t, { steam: true, vanilla: true }));

  assert.equal(held.success, false, held.message);
  assert.equal(held.state, 'root-unknown');
  assert.match(held.message, /instances root is unknown/);
  assert.match(held.message, /cannot tell whether the user's game is running/);
  await assert.rejects(fs.access(marker), 'a game was launched over an instance nothing could place');

  // A plain launch never falls back to the user's game while the session's own instance is pending
  const plain = await launch(t, { vanilla: true });
  assert.equal(plain.isError, true);
  assert.match(plain.content[0].text, /^Error: Nothing was launched\. This server has no target yet: .*instance list --json` could not be read/);
  await assert.rejects(fs.access(marker));

  // The launcher answers again, the foreign process is placed where it belongs, and the launch runs
  await clearControl('list-fails-after');
  configureLaunchTiming({ rootRetryMs: 0 });

  const launched = payload(await launch(t, { steam: true, vanilla: true }));
  assert.equal(launched.success, true, launched.message);
  assert.equal(launched.target, 'steam');
  await fs.access(marker);
  assert.deepEqual(signaled, []);
});

test('game_state recovers the root for a session with no instance of its own', { timeout: 30000, skip: !isLinux }, async (t) => {
  delete process.env.CLAUDE_SESSION_ID;
  resetTargetResolution();
  await control('list-fails-after', '0');
  t.after(() => { process.env.CLAUDE_SESSION_ID = SESSION; });

  assert.equal(await resolveTarget(), 'steam');
  const unknown = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  assert.match(unknown.instanceReason, /neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set/);
  assert.equal(userGame().instancesRoot, null);

  await clearControl('list-fails-after');
  configureLaunchTiming({ rootRetryMs: 0 });

  const recovered = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  // The reason is still the session's own missing id, and the root came back all the same
  assert.match(recovered.instanceReason, /neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set/);
  assert.equal(userGame().instancesRoot, root);
});

test('a launcher that could not answer --help holds the stop back too', { timeout: 40000, skip: !isLinux }, async (t) => {
  withoutSessionId();
  await control('help-fails', '1');
  const signaled = [];
  // A game in another session's instance: with no verdict there is no root, and no way to tell
  foreignInstanceRunning(signaled);
  t.after(clearProcessStubs);

  assert.equal(await resolveTarget(), 'steam');

  const held = payload(await stop(t));
  assert.equal(held.success, false, held.message);
  assert.equal(held.unknown, true);
  assert.match(held.message, /did not answer `--help`/);
  assert.deepEqual(signaled, []);

  // The retry is what changes the answer, not the wait: while the launcher keeps failing, so does it
  configureLaunchTiming({ probeRetryMs: 0 });
  const retried = payload(await stop(t));
  assert.equal(retried.success, false, retried.message);
  assert.match(retried.message, /did not answer `--help`/);
  assert.deepEqual(signaled, []);

  // The launcher answers, and the process it can now place is not the user's game
  await clearControl('help-fails');
  const settled = payload(await stop(t));
  assert.equal(settled.success, false, settled.message);
  assert.match(settled.message, /No Broforce process is running for the user's game/);
  assert.deepEqual(signaled, [], "another session's instance was signaled");
});

test('game_state alone drives the probe retry and the discovery after it', { timeout: 40000, skip: !isLinux }, async () => {
  await control('help-fails', '1');
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(portFile, '9931');

  assert.equal(await resolveTarget(), null);
  const unanswered = payload(await handleToolCall({ params: { name: 'game_state', arguments: { detail: true } } }));
  assert.equal(unanswered.instance, null);
  assert.equal(unanswered.target, null);
  assert.match(unanswered.instanceReason, /did not answer `--help` \(it exited with status 3/);

  await clearControl('help-fails');
  configureLaunchTiming({ probeRetryMs: 0 });

  // One reply later the launcher has been asked again, and the list after it
  const answered = payload(await handleToolCall({ params: { name: 'game_state', arguments: { detail: true } } }));
  assert.equal(answered.instanceReason, undefined, answered.instanceReason);
  assert.equal(answered.target, 'instance');
  assert.deepEqual(answered.instance, { id: SESSION, port: null, root: instanceDir, stage: stagePath });
  assert.deepEqual((await launcherCalls()).filter(call => call === '--help'), ['--help', '--help']);
  assert.ok((await launcherCalls()).includes('instance list --json'));
  const compact = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  assert.deepEqual(compact.instance, { id: SESSION, port: null }, 'without detail the instance names no folders');
});

test('a config taken before the root was known gains it', { timeout: 30000, skip: !isLinux }, async () => {
  withoutSessionId();
  await control('list-fails-after', '0');

  assert.equal(await resolveTarget(), 'steam');
  // Both of these are handed out while the root is unknown, and neither is asked for again
  const captured = userGame();
  const pointedAt = unityClient.gameConfig;
  assert.equal(captured.instancesRoot, null);

  await clearControl('list-fails-after');
  configureLaunchTiming({ rootRetryMs: 0 });
  assert.equal((await discoverInstancesRoot()).instancesRoot, root);

  assert.equal(captured.instancesRoot, root, 'a config handed out before the root was known went stale');
  assert.equal(pointedAt.instancesRoot, root, "the client's own game config went stale");
});

test('a --help that could not answer is asked again once the cooldown is up', { timeout: 30000, skip: !isLinux }, async () => {
  await control('help-fails', '1');

  assert.equal(await instanceModeAvailable(), false);
  assert.equal(instanceModeChecked(), null, 'a launcher that never answered was written off');

  // The launcher answers again, but the failure is this fresh
  await clearControl('help-fails');
  assert.equal(await instanceModeAvailable(), false, 'the launcher was asked again inside the cooldown');
  assert.deepEqual(await launcherCalls(), ['--help']);

  configureLaunchTiming({ probeRetryMs: 0 });
  assert.equal(await instanceModeAvailable(), true);
  assert.equal(instanceModeChecked(), true);
  assert.deepEqual(await launcherCalls(), ['--help', '--help']);
});

test('a --help that never answers is given up on inside the probe\'s budget', { timeout: 30000, skip: !isLinux }, async () => {
  await control('hang-help', '1');

  assert.equal(await probeLauncherHelp(launcher, [], { timeoutMs: 1000 }), false);

  assert.equal(instanceProbeFailure(), 'it did not finish within 1s');
  assert.equal(instanceModeChecked(), null, 'a launcher that never answered left a verdict behind');
});

test('a session-end stop leaves the instance to a newer wrapper still claiming it past the takeover window', { timeout: 30000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reap-adopt-'));
  const identity = (proc) => {
    const stat = readFileSync(`/proc/${proc.pid}/stat`, 'utf8');
    return { pid: String(proc.pid), startTime: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] };
  };
  const [owner, adopter] = [spawn('sleep', ['60']), spawn('sleep', ['60'])].map((proc) => ({ proc, ...identity(proc) }));
  const marker = path.join(launchRecordsRoot(), `${sessionFolder()}.adopting`);
  const claimFile = path.join(dir, 'wrapper.claim');
  const log = path.join(dir, 'wrapper.log');
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(ownerFile, `${owner.pid} ${owner.startTime}\n`);
  await fs.mkdir(path.dirname(marker), { recursive: true });
  await fs.writeFile(marker, `${adopter.pid} ${adopter.startTime}\n`);
  await fs.writeFile(claimFile, ownerFile);

  const job = { owner: { pid: owner.pid, startTime: owner.startTime }, child: null, trigger: 'test', startedAt: Date.now() - 20000 };
  const reaper = spawn(process.execPath, [fileURLToPath(new URL('../wrapper.js', import.meta.url)), '--reap', JSON.stringify(job)], {
    env: { ...process.env, UNITY_INSPECTOR_MCP_CLAIM_FILE: claimFile, UNITY_INSPECTOR_MCP_WRAPPER_LOG: log },
    stdio: 'ignore',
  });
  let exited = false;
  const exit = new Promise((resolve) => reaper.once('exit', () => { exited = true; resolve(); }));
  t.after(async () => {
    if (exited) return;
    reaper.kill('SIGKILL');
    await exit;
  });
  t.after(async () => {
    owner.proc.kill();
    adopter.proc.kill();
    await fs.rm(marker, { force: true });
    await fs.rm(dir, { recursive: true, force: true });
  });
  const logged = () => fs.readFile(log, 'utf8').catch(() => '');
  await until(async () => exited || /is claiming instance/.test(await logged()), t);
  await fs.writeFile(ownerFile, `${adopter.pid} ${adopter.startTime}\n`);
  await exit;

  assert.deepEqual((await launcherCalls()).filter((call) => call.includes('stop')), [], await logged());
  assert.match(await logged(), /was taken over/);
});

test('a launch of the user\'s game is held back while --help goes unanswered', { timeout: 40000, skip: !isLinux }, async (t) => {
  await control('help-fails', '1');
  const signaled = [];
  foreignInstanceRunning(signaled);
  t.after(clearProcessStubs);

  const held = payload(await launch(t, { steam: true, vanilla: true }));

  assert.equal(held.success, false, held.message);
  assert.equal(held.state, 'root-unknown');
  assert.match(held.message, /did not answer `--help`/);
  assert.deepEqual((await launcherCalls()).filter(call => call.includes('list')), [],
    'the list was asked for by a launcher that had answered nothing');
  assert.deepEqual(signaled, []);
});

test('a launch decides from one read of the launcher, so a --help retry landing mid-call never reaches the user\'s game', { timeout: LAUNCH_POLL_CEILING_MS + 30000, skip: !isLinux }, async (t) => {
  configureLaunchTiming({ probeRetryMs: 0 });
  const marker = path.join(root, 'user-game-launched');
  const script = path.join(binDir, 'stub-user-launch');
  await fs.writeFile(script, `#!/bin/sh\n: > '${marker}'\nexit 0\n`, { mode: 0o755 });
  process.env.BROFORCE_LAUNCH_CMD = script;
  const signaled = [];
  userGameRunning(signaled);
  t.after(async () => {
    process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD;
    clearProcessStubs();
    await fs.rm(marker, { force: true });
  });

  for (const failing of [1, 2, 3, 4]) {
    resetInstanceModeProbe();
    resetTargetResolution();
    unityClient.disconnect();
    await fs.rm(instanceDir, { recursive: true, force: true });
    await control('help-fails-count', String(failing));

    const reply = await launch(t, { restart: true });
    const text = reply.content.map((c) => c.text).join('\n');
    if (reply.isError && text.startsWith('Error: ')) {
      assert.match(text, new RegExp(`^Error: Nothing was launched\\. This server has no target yet: this session has instance ${SESSION} of its own, and the configured launcher did not answer \`--help\``),
        `${failing} failing --help: ${text}`);
    } else {
      const launched = payload(reply);
      assert.equal(launched.success, true, `${failing} failing --help: ${launched.message}`);
      assert.equal(launched.target, 'instance', `${failing} failing --help: ${text}`);
      assert.equal(launched.instance.id, SESSION);
    }
    await assert.rejects(fs.access(marker), `${failing} failing --help: the user's game was launched from a session with an instance of its own`);
    assert.deepEqual(signaled, [], `${failing} failing --help: the user's game was signaled`);
  }
});

test('a --help that answered and named no instance mode is never asked again', { timeout: 30000, skip: !isLinux }, async () => {
  await control('no-instance-mode', '1');

  assert.equal(await instanceModeAvailable(), false);
  assert.equal(instanceModeChecked(), false, 'a launcher that answered left no verdict');

  // Nothing about that answer expires: this launcher has no instance mode, and asking again would
  // hand `instance` to a launcher that reads it as a profile name
  configureLaunchTiming({ probeRetryMs: 0 });
  await clearControl('no-instance-mode');
  assert.equal(await instanceModeAvailable(), false);
  assert.deepEqual(await launcherCalls(), ['--help']);
});

test('a launcher that could not answer is asked again once the cooldown is up', { timeout: 30000, skip: !isLinux }, async () => {
  await control('list-fails-after', '0');

  assert.equal(await resolveTarget(), null);
  assert.equal(userGame().instancesRoot, null, 'a root came from a list nothing could read');

  // The launcher is healthy again, but the failure is this fresh
  await clearControl('list-fails-after');
  assert.equal((await discoverInstancesRoot()).instancesRoot, null, 'the launcher was asked again inside the cooldown');

  configureLaunchTiming({ rootRetryMs: 0 });
  assert.equal((await discoverInstancesRoot()).instancesRoot, root);
  // The user's game is every process outside that root, and now it knows which
  assert.equal(userGame().instancesRoot, root);
});

test('the user\'s game is not stopped by process while the instances root is unknown', { timeout: 40000, skip: !isLinux }, async (t) => {
  withoutSessionId();
  await control('list-fails-after', '0');
  // A game of another session's instance, which nothing here can tell from the user's own
  setProcReader(fakeProcReader({
    800: { comm: LINUX_GAME_COMM, cwd: path.join(root, 'other-session', 'work'), startTicks: 100 },
  }));
  const signaled = [];
  setKillSignaler((pid, signal) => {
    if (signal !== 0) signaled.push(`${signal} ${pid}`);
    return true;
  });
  t.after(() => {
    setProcReader(null);
    setKillSignaler();
  });

  assert.equal(await resolveTarget(), 'steam');

  const stopped = payload(await stop(t));
  assert.equal(stopped.success, false, stopped.message);
  assert.equal(stopped.unknown, true);
  assert.match(stopped.message, /instances root is unknown/);
  assert.match(stopped.message, /could not be read/);
  assert.deepEqual(signaled, [], "another session's instance was signaled");

  // A launch is held at the same gate, one step earlier: it cannot tell whether the game it would
  // restart is the user's, so it stops nothing and launches nothing
  const relaunch = payload(await launch(t, { steam: true, restart: true, vanilla: true }));
  assert.equal(relaunch.success, false, relaunch.message);
  assert.equal(relaunch.state, 'root-unknown');
  assert.match(relaunch.message, /instances root is unknown/);
  assert.deepEqual(signaled, []);
});

test('off Linux the launcher is asked nothing at all', { timeout: 30000, skip: !isLinux }, async (t) => {
  setServerPlatform('darwin');
  t.after(() => setServerPlatform());

  assert.equal(await resolveTarget(), 'steam');
  assert.deepEqual(await launcherCalls(), [], 'a launcher was run off Linux');

  const state = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  assert.equal(state.target, 'steam');
  assert.equal(state.instance, null);
  assert.match(state.instanceReason, /not on Linux/);
});

test('a header with no instancesRoot leaves the session with no target and launches nothing', { timeout: 30000, skip: !isLinux }, async (t) => {
  // The launcher's own game root is not where it keeps instances, and the server takes nothing from it
  await control('list.json', `{"root":"${STUB_GAME_ROOT}","cap":8}\n`);

  assert.equal(await resolveTarget(), null);

  const state = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  assert.equal(state.target, null);
  assert.equal(state.instance, null);
  assert.match(state.instanceReason, /reports no absolute instancesRoot/);
  assert.match(state.instanceReason, /instance list --json/);
  // A target that never became an instance launched nothing through the launcher
  assert.deepEqual((await launcherCalls()).filter(call => call.includes('launch')), []);

  // And a launch never falls back to the user's game, refusing with the same reason
  const attempted = await launch(t, { vanilla: true });
  assert.equal(attempted.isError, true);
  assert.ok(attempted.content[0].text.startsWith('Error: Nothing was launched. This server has no target yet: '), attempted.content[0].text);
  assert.ok(attempted.content[0].text.includes(state.instanceReason), attempted.content[0].text);
});

test('a launch claims the id while its slow launch command is still running', { timeout: 30000, skip: !isLinux }, async (t) => {
  await assert.rejects(fs.access(instanceDir), 'the id was not new to begin with');
  await control('slow-launch', '1');
  configureLaunchTiming({ portWaitMs: 600 });

  const pending = launch(t);
  let owner = '';
  await until(async () => (owner = await fs.readFile(ownerFile, 'utf8').catch(() => '')) !== '', t, pending, 'the id\'s claim');
  assert.match(owner.trim(), OWNER_LINE_RE);

  const result = payload(await pending);
  assert.equal(result.success, false);
  assert.equal(result.state, 'no-port');
});

test('stop_game gives the instance id up again', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(ownerFile, `${process.ppid} 1\n`);

  payload(await stop(t));

  await assert.rejects(fs.access(ownerFile), 'a confirmed stop left the instance owned');
});

test('stop_game with no game left still tidies the instance up', { timeout: 30000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);
  const result = payload(await stop(t));

  // Nothing was stopped, but the tidy-up this call asked the launcher for is what succeeded
  assert.equal(result.success, true, result.message);
  assert.equal(result.target, 'instance');
  assert.match(result.message, new RegExp(`No Broforce process is running for instance ${SESSION}`));
  assert.match(result.message, /tidied the instance up/);
  // The launcher's stop tears the display down and clears the pidfile, which is worth doing anyway
  assert.ok((await launcherCalls()).includes(`instance ${SESSION} stop`), 'the display was left standing');
});

test('a tidy-up the launcher refused is not a success', { timeout: 30000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);
  await control('stop-fails', '1');

  const result = payload(await stop(t));

  assert.equal(result.success, false, result.message);
  assert.match(result.message, new RegExp(`No Broforce process is running for instance ${SESSION}`));
  assert.match(result.message, /exited 4/);
  assert.doesNotMatch(result.message, /tidied the instance up/);
});

for (const [label, survives] of [['falls back to the signal', false], ['and a signal that fails, is no stop', true]]) {
  test(`a stop the launcher refused for want of the id's lock, with the game still running, ${label}`, { timeout: 40000, skip: !isLinux }, async (t) => {
    const refusal = `instance ${SESSION}: a launch of this id (pid 4242) still holds ${root}/.lock-${SESSION} after 12s; nothing was stopped`;
    await control('stop-refused', refusal);
    const alive = new Set([901]);
    const signaled = [];
    setProcReader(fakeProcReader({ 901: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
    setKillSignaler((pid, signal) => {
      if (signal !== 0) signaled.push(`${signal} ${pid}`);
      if (!alive.has(pid)) {
        const error = new Error('ESRCH');
        error.code = 'ESRCH';
        throw error;
      }
      if (signal !== 0 && !survives) alive.delete(pid);
      return true;
    });
    setKillTiming(SURVIVOR_KILL_TIMING);
    t.after(() => {
      setProcReader(null);
      setKillSignaler();
      setKillTiming();
    });
    await fs.mkdir(instanceDir, { recursive: true });

    const result = payload(await stop(t));

    assert.equal(result.success, !survives, result.message);
    assert.ok(result.message.includes(refusal), result.message);
    assert.ok(signaled.includes('SIGTERM 901'), 'the game was left running with no attempt to stop it');
    assert.equal(Boolean(result.unknown), survives);
    if (survives) assert.match(result.message, /Could not stop/);
    else assert.match(result.message, /by signal/);
  });
}

test('stop_game with remove deletes the instance through the launcher', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(path.join(instanceDir, 'port'), String(inspector.port));

  const result = payload(await stop(t, { remove: true }));

  assert.equal(result.removed, true, result.message);
  assert.ok((await launcherCalls()).includes(`instance ${SESSION} remove`));
  await assert.rejects(fs.access(instanceDir), 'the instance directory outlived remove');
});

for (const { input, pidfile } of [
  { input: 'its game.pid names the game', pidfile: true },
  { input: 'a launch still in progress has written no game.pid', pidfile: false },
]) {
  test(`stop_game asks the launcher to stop the game before any scan of the process table when ${input}`, { timeout: 30000, skip: !isLinux }, async (t) => {
    await seedInstanceDir(instanceDir);
    await fs.writeFile(path.join(instanceDir, 'port'), String(inspector.port));
    if (pidfile) await fs.writeFile(path.join(instanceDir, 'game.pid'), '901\n');
    const game = { 901: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } };
    setProcReader(fakeProcReader(game));
    await rootedInstance();
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    let scans = 0;
    setProcReader({ ...fakeProcReader(game), pids: async () => { scans++; await released; return []; } });
    setKillSignaler(() => { throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); });
    t.after(() => {
      release();
      setProcReader(null);
      setKillSignaler();
    });

    const stopping = calledInTest(t, 'stop_game');
    await until(async () => scans > 0 || (await launcherCalls()).includes(`instance ${SESSION} stop`), t, null, 'a scan or the launcher stop');
    assert.ok((await launcherCalls()).includes(`instance ${SESSION} stop`), `stop_game scanned the process table ${scans} times before it asked the launcher to stop`);
    release();
    await stopping;
  });
}

test('a launcher that has not finished is not a launcher that wrote no port', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('slow-launch', '1');
  t.after(slowLaunchFinished);
  configureLaunchTiming({ instanceBudgetMs: 500, launchCommandMs: 500, portWaitMs: 300 });

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.equal(result.state, 'no-port');
  assert.match(result.message, new RegExp(`still running after 0.5s and was left to finish, and ${escaped(neitherWritten)}`));
  assert.doesNotMatch(result.message, /finished without writing/);
});

test('a stop that left a process behind removes nothing', { timeout: 40000, skip: !isLinux }, async (t) => {
  const workDir = path.join(instanceDir, 'work');
  const alive = new Set([901, 902]);
  const signaled = [];
  // 902 survives everything, as a process whose kill was refused would
  const kill = (pid, signal) => {
    if (signal !== 0) signaled.push(`${signal} ${pid}`);
    if (!alive.has(pid)) {
      const error = new Error('ESRCH');
      error.code = 'ESRCH';
      throw error;
    }
    if (signal === 'SIGKILL' && pid !== 902) alive.delete(pid);
    return true;
  };

  setProcReader(fakeProcReader({
    901: { comm: LINUX_GAME_COMM, cwd: workDir, startTicks: 100 },
    902: { comm: LINUX_GAME_COMM, cwd: workDir, startTicks: 200 },
  }));
  setKillSignaler(kill);
  setKillTiming(SURVIVOR_KILL_TIMING);
  t.after(() => {
    setProcReader(null);
    setKillSignaler();
    setKillTiming();
  });
  await fs.mkdir(instanceDir, { recursive: true });

  const result = payload(await stop(t, { remove: true }));

  assert.equal(result.success, false, 'a stop that left a game running reported success');
  assert.equal(result.removed, false, result.message);
  assert.match(result.message, /pid 902 is still running\. Instance/, result.message);
  assert.match(result.message, /not removed/);
  assert.deepEqual((await launcherCalls()).filter(call => call.includes('remove')), [], 'a live game was removed');
  assert.ok(signaled.includes('SIGKILL 902'), signaled.join(', '));
  await fs.access(instanceDir);
});

test('a port file from an earlier run is not this launch\'s allocation', { timeout: 30000, skip: !isLinux }, async (t) => {
  // Somebody else's game now answers on the port this instance was given last time
  const stranger = await fakeInspector();
  t.after(() => stranger.close());
  await seedInstanceDir(instanceDir);
  await fs.writeFile(portFile, String(stranger.port));
  const anHourAgo = new Date(Date.now() - 3600_000);
  await fs.utimes(portFile, anHourAgo, anHourAgo);

  await control('slow-launch', '1');
  t.after(slowLaunchFinished);
  configureLaunchTiming({ instanceBudgetMs: 500, launchCommandMs: 500, portWaitMs: 400 });

  const result = payload(await launch(t));

  assert.equal(result.success, false, 'a stranger\'s game was adopted as this launch');
  assert.equal(result.state, 'no-port');
  assert.match(result.message, /still running after 0.5s/);
  assert.notEqual(unityClient.port, stranger.port, 'the client was pointed at the stale port');
});

test('a launch leaves the launcher\'s pidfile alone', { timeout: 30000, skip: !isLinux }, async (t) => {
  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  // The pidfile names a game that has not chdir'd into work/ yet, and asking who owns the instance
  // on every poll attempt must not delete it
  assert.equal((await fs.readFile(path.join(instanceDir, 'game.pid'), 'utf8')).trim(), '4242');
});

test('a launcher that refuses before it writes a log still says why', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('stderr-only', '1');

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.match(result.message, /exited with status 3/);
  assert.match(result.message, /Last lines of the launcher's output/);
  assert.match(result.message, /no display could be created/);
  await assert.rejects(fs.access(path.join(instanceDir, 'launch.log')), 'the launcher wrote a log after all');
});

test('a restart that could not stop the game launches nothing', { timeout: 40000, skip: !isLinux }, async (t) => {
  const workDir = path.join(instanceDir, 'work');
  const alive = new Set([911]);
  const kill = (pid, signal) => {
    if (!alive.has(pid)) {
      const error = new Error('ESRCH');
      error.code = 'ESRCH';
      throw error;
    }
    return true;
  };

  setProcReader(fakeProcReader({ 911: { comm: LINUX_GAME_COMM, cwd: workDir, startTicks: 100 } }));
  setKillSignaler(kill);
  setKillTiming(SURVIVOR_KILL_TIMING);
  t.after(() => {
    setProcReader(null);
    setKillSignaler();
    setKillTiming();
  });

  const result = payload(await launch(t, { restart: true }));

  assert.equal(result.success, false, result.message);
  assert.equal(result.state, 'stop-failed');
  assert.deepEqual(result.survivors, [911]);
  assert.match(result.message, /nothing was launched/);
  assert.match(result.message, /still running\. Stop pid 911/, result.message);
  assert.deepEqual(
    (await launcherCalls()).filter(call => call.endsWith(' launch')),
    [],
    'a second game was launched into an instance that still holds the first',
  );
});

test('a failed launch quotes only the launch.log lines it wrote', { timeout: 30000, skip: !isLinux }, async (t) => {
  const launchLog = path.join(instanceDir, 'launch.log');
  const own = '[2026-01-02 03:04:05] launch: refused, the display could not be created';
  await seedInstanceDir(instanceDir);
  await control('launch-fails', '1');

  // Earlier launches refused before the launcher empties the log, so their lines are still above this one's
  const earlier = Array.from({ length: 18 }, (_, i) => `[2026-01-02 03:03:${String(i).padStart(2, '0')}] Error: cap reached: 1 of 1 slots in use`);
  await fs.writeFile(launchLog, `${earlier.join('\n')}\n`);
  const kept = payload(await launch(t));
  assert.equal(kept.state, 'launcher-failed', kept.message);
  assert.ok(kept.message.endsWith(`\n\nLast lines of ${launchLog}:\n${own}`), kept.message);

  // A launcher that empties the log after the spawn leaves only this launch's lines, whatever the log held before
  await control('empties-log', '1');
  for (const before of [earlier.join('\n'), earlier[0]]) {
    await fs.writeFile(launchLog, `${before}\n`);
    const emptied = payload(await launch(t, { launchArgs: '' }));
    assert.equal(emptied.state, 'launcher-failed', emptied.message);
    assert.ok(emptied.message.endsWith(`\n\nLast lines of ${launchLog}:\n${own}`), emptied.message);
  }
});

test('a failed launcher\'s reply gives its run time, no poll\'s', { timeout: 30000, skip: !isLinux }, async (t) => {
  const lives = [];
  setCommandSpawner((command, args, options) => {
    const child = spawn(command, args, options);
    if (args.includes('launch')) {
      const life = { spawnedAt: Date.now(), exitedAt: null };
      lives.push(life);
      child.once('exit', () => { life.exitedAt = Date.now(); });
    }
    return child;
  });
  t.after(() => setCommandSpawner());
  // Between the launcher's own lifetime and its exit counted from the call, give or take the reply's rounding
  const assertRunTime = (message, calledAt) => {
    const { spawnedAt, exitedAt } = lives.at(-1);
    const runTime = Number(message.match(/failed: the launcher exited with status 3 after (\d+\.\d)s\./)?.[1]);
    assert.ok(runTime >= (exitedAt - spawnedAt) / 1000 - 0.06 && runTime <= (exitedAt - calledAt) / 1000 + 0.06,
      `${message}: the launcher ran ${exitedAt - spawnedAt}ms and exited ${exitedAt - calledAt}ms into the call`);
  };

  await control('slow-fail', '1');
  let calledAt = Date.now();
  const before = payload(await launch(t));
  assert.equal(before.state, 'launcher-failed', before.message);
  assert.match(before.message, new RegExp(`^\`${escaped(launcher)} instance ${SESSION} launch\` failed: the launcher exited with status 3 after \\d+\\.\\ds\\.`));
  assertRunTime(before.message, calledAt);
  assert.doesNotMatch(before.message, /attempts/);
  assert.equal(before.attempts, undefined);
  assert.equal('lastError' in before, false, 'a poll that could not have succeeded gives no lastError');

  // One still running when its port is read fails during the poll, which did run
  await clearControl('slow-fail');
  await control('port-then-fail', '1');
  const table = conditionalProcReader({}, {
    when: async () => lives.length >= 2,
    extra: { 4242: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } },
  });
  // The first table read after the launcher's spawn comes once the wait on the launcher has used its budget, so only the poll after it gets the ceiling
  setProcReader({
    ...table,
    pids: async () => {
      if (lives.length >= 2) configureLaunchTiming({ instanceBudgetMs: INSTANCE_BUDGET_CEILING_MS });
      return table.pids();
    },
  });
  t.after(() => setProcReader(null));
  inspector.hello = 'close';
  t.after(() => { inspector.hello = 'accept'; });
  configureLaunchTiming({ instanceBudgetMs: 700 });
  const hellos = inspector.hellos.length;
  calledAt = Date.now();
  const launching = launch(t, { launchArgs: '' });
  // The next beforeEach deletes the release inside the launcher's poll, so the cleanup waits for its exit
  t.after(async () => {
    await control('port-then-fail-released', '');
    await until(() => lives.every((life) => life.exitedAt !== null), 20000);
  });
  await until(() => inspector.hellos.length > hellos, t, launching);
  await control('port-then-fail-released', '');
  const during = payload(await launching);
  assert.equal(during.state, 'launcher-failed', during.message);
  assertRunTime(during.message, calledAt);
  assert.doesNotMatch(during.message, /attempts/);
  assert.equal(during.attempts, undefined);
  assert.equal(during.lastError, 'Connection closed before it was established');
});

test('an earlier run\'s launch log is not this launch\'s account', { timeout: 30000, skip: !isLinux }, async (t) => {
  const launchLog = path.join(instanceDir, 'launch.log');
  await seedInstanceDir(instanceDir);
  await fs.writeFile(launchLog, '[2026-01-02 03:04:05] launch: ready\n');
  const anHourAgo = new Date(Date.now() - 3600_000);
  await fs.utimes(launchLog, anHourAgo, anHourAgo);

  // This launcher refuses before it has anything to write, so its stderr is all there is
  await control('stderr-only', '1');
  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.match(result.message, /Last lines of the launcher's output/);
  assert.match(result.message, /no display could be created/);
  assert.doesNotMatch(result.message, /launch: ready/, 'an earlier run\'s log was reported as this launch\'s');
});

test('a port left behind by a cap refusal is not the relaunch\'s allocation', { timeout: 30000, skip: !isLinux }, async (t) => {
  const decoy = await fakeInspector();
  t.after(() => decoy.close());

  await control('cap-refusals', '1');
  await control('decoy-port', String(decoy.port));

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  // The refusal wrote a port after the first spawn, so only re-anchoring on the relaunch rejects it
  assert.equal(result.instance.port, inspector.port);
  assert.notEqual(result.instance.port, decoy.port, 'the refusal\'s leftover port was adopted');
  assert.equal(unityClient.port, inspector.port);
});

test('a port file this launch wrote but cannot be read is its own failure', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('bad-port', '1');
  configureLaunchTiming({ portWaitMs: 600 });

  const result = payload(await launch(t));

  assert.equal(result.success, false);
  assert.equal(result.state, 'no-port');
  assert.match(result.message, /does not hold a usable port: 'not-a-port'/);
  assert.doesNotMatch(result.message, /earlier run/, 'a file this launch wrote is not an earlier run\'s');
  assert.doesNotMatch(result.message, /-\d+(\.\d+)?s before this launch/, 'the file was dated with a negative age');
});

test('a decoy port from a cap refusal is not adopted when the relaunch writes none', { timeout: 30000, skip: !isLinux }, async (t) => {
  const decoy = await fakeInspector();
  t.after(() => decoy.close());

  await control('cap-refusals', '1');
  await control('decoy-port', String(decoy.port));
  await control('skip-port', '1');
  configureLaunchTiming({ portWaitMs: 600 });

  const result = payload(await launch(t));

  // The relaunch wrote nothing, so the only port on disk is the one the refusal left behind
  assert.equal(result.success, false, 'the refusal\'s leftover port was adopted');
  assert.equal(result.state, 'no-port');
  assert.notEqual(unityClient.port, decoy.port);
  assert.match(result.message, /earlier run's allocation/);
});

test('a launch that changes target says the other game is still running', { timeout: 30000, skip: !isLinux }, async (t) => {
  // A Broforce process outside the instances root is the user's game, and the instance launch leaves it alone
  setProcReader(fakeProcReader({
    800: { comm: LINUX_GAME_COMM, cwd: '/home/x/.local/share/broforce-linux', startTicks: 100 },
  }));
  t.after(() => setProcReader(null));

  const { setTarget } = await import('../index.js');
  await setTarget('steam');

  const result = payload(await launch(t));

  assert.equal(result.target, 'instance');
  assert.equal(result.success, true, result.message);
  assert.match(result.targetNote, /still running/);
  assert.match(result.targetNote, /user's game/);
});

test('stop_game on the user\'s game with none running signals nothing', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { setTarget } = await import('../index.js');
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  await setTarget('steam');

  const result = payload(await stop(t));

  assert.equal(result.success, false, result.message);
  assert.equal(result.target, 'steam');
  assert.equal(result.message, "No Broforce process is running for the user's game, so nothing was signaled.");
});

// The user's game is the Broforce process outside the instances root; the configured stop command is
// what makes it go away, which the fake /proc reader follows
function userGameReader(root) {
  const base = fakeProcReader({
    800: { comm: LINUX_GAME_COMM, cwd: '/home/x/.local/share/broforce-linux', startTicks: 100 },
  });
  return {
    ...base,
    async pids() {
      try {
        await fs.access(path.join(root, 'user-game-stopped'));
        return [];
      } catch {
        return base.pids();
      }
    },
  };
}

test('the user\'s game is stopped with the configured stop command', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { setTarget } = await import('../index.js');
  const stopCommand = await writeStubStopCommand(binDir, root);
  process.env.BROFORCE_STOP_CMD = stopCommand;
  setProcReader(userGameReader(root));
  setKillSignaler(() => true);
  t.after(() => {
    delete process.env.BROFORCE_STOP_CMD;
    setProcReader(null);
    setKillSignaler();
  });

  await setTarget('steam');
  const result = payload(await stop(t));

  assert.equal(result.success, true, result.message);
  assert.equal(result.target, 'steam');
  assert.match(result.message, new RegExp(stopCommand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok((await launcherCalls()).some(call => call.startsWith('stop ')), (await launcherCalls()).join(' | '));
});

test('a stop command that leaves the user\'s game running falls back to the signal', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { setTarget } = await import('../index.js');
  const stopCommand = await writeStubStopCommand(binDir, root);
  await control('stop-leaves-survivor', '1');
  process.env.BROFORCE_STOP_CMD = stopCommand;
  setProcReader(userGameReader(root));
  const signaled = [];
  setKillSignaler((pid, signal) => {
    if (signal !== 0) signaled.push(signal);
    return true;
  });
  setKillTiming(SURVIVOR_KILL_TIMING);
  t.after(() => {
    delete process.env.BROFORCE_STOP_CMD;
    setProcReader(null);
    setKillSignaler();
    setKillTiming();
  });

  await setTarget('steam');
  const result = payload(await stop(t));

  assert.ok((await launcherCalls()).some(call => call.startsWith('stop ')), 'the stop command never ran');
  assert.match(result.message, /still running/);
  assert.deepEqual(signaled, ['SIGTERM', 'SIGKILL']);
});

test('remove is refused while the server is pointed at the user\'s game', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { setTarget } = await import('../index.js');
  await setTarget('steam');
  assert.equal(activeTarget(), 'steam');

  const response = await stop(t, { remove: true });
  const text = response.content.map((c) => c.text).join('\n');

  assert.equal(response.isError, true, text);
  assert.match(text, /remove: true/);
  // Nothing was stopped and nothing was removed
  assert.deepEqual((await launcherCalls()).filter(call => call.includes('remove')), []);
});

test('a launch onto the user\'s game says the instance\'s game is still running', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  setProcReader(fakeProcReader({
    900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 },
  }));
  t.after(() => setProcReader(null));

  assert.equal(await resolveTarget(), 'instance');
  const marker = path.join(root, 'user-game-launched');
  const script = path.join(binDir, 'stub-user-launch');
  await fs.writeFile(script, `#!/bin/sh\n: > '${marker}'\nexit 0\n`, { mode: 0o755 });
  process.env.BROFORCE_LAUNCH_CMD = script;
  setProcReader(conditionalProcReader({
    900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 },
  }, {
    when: () => fs.access(marker).then(() => true, () => false),
    extra: { 801: { comm: LINUX_GAME_COMM, cwd: '/home/x/.local/share/broforce-linux', startTicks: 200 } },
  }));
  t.after(async () => {
    process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD;
    await fs.rm(marker, { force: true });
  });

  const result = payload(await launch(t, { steam: true, vanilla: true }));

  assert.equal(result.target, 'steam');
  assert.equal(result.success, true, result.message);
  assert.match(result.targetNote, /still running/);
  assert.match(result.targetNote, new RegExp(`instance ${SESSION}`));
  assert.ok(!(await launcherCalls()).some(call => call.includes(' stop')), 'the instance was stopped by the switch');
});

function instanceGameUntilStopped(pid) {
  const base = fakeProcReader({ [pid]: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } });
  return {
    ...base,
    async pids() {
      return (await launcherCalls()).includes(`instance ${SESSION} stop`) ? [] : base.pids();
    },
  };
}

test('a restart stops the instance\'s game through the launcher and launches it again', { timeout: 40000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  await fs.writeFile(portFile, String(inspector.port));
  setProcReader(instanceGameUntilStopped(905));
  const signaled = [];
  setKillSignaler((pid, signal) => {
    if (signal !== 0) signaled.push(`${signal} ${pid}`);
    const error = new Error('ESRCH');
    error.code = 'ESRCH';
    throw error;
  });
  t.after(clearProcessStubs);

  const result = payload(await launch(t, { restart: true }));

  assert.equal(result.success, true, result.message);
  assert.match(result.message, /restarted and ready/);
  assert.deepEqual(result.instance, { id: SESSION, port: inspector.port, seq: null });
  const calls = await launcherCalls();
  const stopAt = calls.indexOf(`instance ${SESSION} stop`);
  const launchAt = calls.indexOf(`instance ${SESSION} launch`);
  assert.ok(stopAt >= 0, calls.join(' | '));
  assert.ok(launchAt > stopAt, `the launch did not follow the stop: ${calls.join(' | ')}`);
  assert.deepEqual(signaled, [], 'the launcher\'s stop was enough, so nothing was signaled');
});

test('a restart with no game seen running still stops through the launcher, then launches', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));

  const result = payload(await launch(t, { restart: true }));

  assert.equal(result.success, true, result.message);
  assert.match(result.message, /launched and ready/, 'nothing was there to restart');
  assert.deepEqual(result.instance, { id: SESSION, port: inspector.port, seq: null });
  const calls = (await launcherCalls()).filter(call => call.startsWith(`instance ${SESSION} `));
  assert.deepEqual(calls, [`instance ${SESSION} stop`, `instance ${SESSION} launch`]);
});

test('a launch that comes up carries the launcher\'s running instances', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('list.json', instanceListJsonl([
    { id: SESSION, running: true, pid: 4242, port: inspector.port },
    { id: 'busy-one', running: true, pid: 944835, port: 9901 },
    { id: 'idle-one', running: false, port: 9903 },
  ]));

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.deepEqual(result.runningInstances.map(entry => entry.id), [SESSION, 'busy-one']);
});

test('BROFORCE_STOP_CMD still stops the user\'s game while the instances root is unknown', { timeout: 40000, skip: !isLinux }, async (t) => {
  withoutSessionId();
  await control('list-fails-after', '0');
  const stopCommand = await writeStubStopCommand(binDir, root);
  process.env.BROFORCE_STOP_CMD = stopCommand;
  setProcReader(userGameReader(root));
  const signaled = [];
  setKillSignaler((pid, signal) => {
    if (signal !== 0) signaled.push(`${signal} ${pid}`);
    return true;
  });
  t.after(async () => {
    delete process.env.BROFORCE_STOP_CMD;
    clearProcessStubs();
    await fs.rm(path.join(root, 'user-game-stopped'), { force: true });
  });

  assert.equal(await resolveTarget(), 'steam');
  const stopped = payload(await stop(t));

  assert.equal(stopped.success, true, stopped.message);
  assert.match(stopped.message, new RegExp(stopCommand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok((await launcherCalls()).some(call => call.startsWith('stop ')), 'the stop command never ran');
  assert.deepEqual(signaled, []);

  await fs.rm(path.join(root, 'user-game-stopped'), { force: true });
  await control('stop-leaves-survivor', '1');
  setProcReader(userGameReader(root));
  const held = payload(await stop(t));
  assert.equal(held.success, false, held.message);
  assert.equal(held.unknown, true);
  assert.match(held.message, /instances root is unknown/);
  assert.deepEqual(signaled, [], 'the user\'s game was signaled while the root was unknown');
});

test('a stop that left a process behind keeps the instance claimed', { timeout: 40000, skip: !isLinux }, async (t) => {
  const workDir = path.join(instanceDir, 'work');
  setProcReader(fakeProcReader({ 912: { comm: LINUX_GAME_COMM, cwd: workDir, startTicks: 100 } }));
  setKillSignaler(() => true);
  setKillTiming(SURVIVOR_KILL_TIMING);
  t.after(clearProcessStubs);
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(ownerFile, `${process.ppid} 1\n`);

  const result = payload(await stop(t));

  assert.equal(result.success, false, result.message);
  assert.match(result.message, /912/);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('a launch canceled while it waits to launch again at the cap wakes at once and launches nothing more', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { LAUNCH_OUTPUT_MARK } = await import('../index.js');
  await resolveTarget();
  await control('cap-refusals', '99');
  const capPollMs = 20000;
  configureLaunchTiming({ capPollMs, capWaitMs: 120000 });
  const controller = new AbortController();
  const launching = handleToolCall({ params: { name: 'launch_game', arguments: {} } }, { signal: controller.signal });
  t.after(() => {
    controller.abort();
    return launching;
  });
  // The marker reaches the capture once the server has seen the refusal's exit and gone to its pause
  await until(async () => (await fs.readFile(launchOutputFile('instance'), 'utf8').catch(() => '')).includes(LAUNCH_OUTPUT_MARK), t, launching);
  controller.abort();

  const response = await launching;
  const [refusedAt] = await capRefusalTimes();
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /launch_game was canceled/);
  assert.ok(Date.now() - refusedAt < capPollMs, `the pause ran its ${capPollMs}ms after the cancellation`);
  await assertNoLaunchAfterCancel();
  assert.equal(await instanceLaunches(), 1, 'the launcher was called more than once');
});

async function assertNoLaunchAfterCancel() {
  const launches = async () => (await launcherCalls()).filter(call => call === `instance ${SESSION} launch`).length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  const settled = await launches();
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(await launches(), settled, 'a launch ran after the cancellation');
}

test('a launch that fails validation leaves the target where it was', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  assert.equal(await resolveTarget(), 'instance');

  const badArgs = await launch(t, { steam: true, launchArgs: "--profile='My Mods" });
  assert.equal(badArgs.isError, true);
  assert.match(badArgs.content[0].text, /Invalid launchArgs/);
  assert.equal(activeTarget(), 'instance', 'a launch refused before it ran moved the target');

  process.env.BROFORCE_LAUNCH_CMD = path.join(binDir, 'no-such-launch-command');
  t.after(() => { process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD; });
  const unspawnable = await launch(t, { steam: true });
  assert.equal(unspawnable.isError, true);
  assert.match(unspawnable.content[0].text, /Failed to launch Broforce/);
  assert.equal(activeTarget(), 'instance', 'a launch that could not spawn moved the target');
});

test('a target switch is refused while another tool call on the target is still running', { timeout: 30000, skip: !isLinux }, async (t) => {
  assert.equal(await resolveTarget(), 'instance');
  const controller = new AbortController();
  const waiting = handleToolCall({ params: { name: 'wait_for_game', arguments: { timeout: 60, interval: 1 } } }, { signal: controller.signal });
  t.after(() => {
    controller.abort();
    return waiting;
  });

  const refused = await launch(t, { steam: true, vanilla: true });
  assert.equal(refused.isError, true, refused.content[0].text);
  assert.match(refused.content[0].text, /wait_for_game is still running/);
  assert.equal(activeTarget(), 'instance');

  controller.abort();
  assert.match((await waiting).content[0].text, /wait for the game was canceled/);
  // The user's game comes up once its launch command has run, which ends the launch's wait to confirm it
  const marker = path.join(root, 'user-game-launched');
  const script = path.join(binDir, 'stub-user-launch');
  await fs.writeFile(script, `#!/bin/sh\n: > '${marker}'\nexit 0\n`, { mode: 0o755 });
  process.env.BROFORCE_LAUNCH_CMD = script;
  setProcReader(conditionalProcReader({}, {
    when: () => fs.access(marker).then(() => true, () => false),
    extra: { 801: { comm: LINUX_GAME_COMM, cwd: '/home/x/.local/share/broforce-linux', startTicks: 200 } },
  }));
  t.after(async () => {
    process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD;
    await fs.rm(marker, { force: true });
  });
  const allowed = payload(await launch(t, { steam: true, vanilla: true }));
  assert.equal(allowed.success, true, allowed.message);
  assert.equal(allowed.target, 'steam');
});

test('a relaunch at the cap that fails some other way ends the loop at once as the launcher failure it is', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('cap-refusals', '1');
  await control('launch-fails', '1');
  const capWaitMs = 20000;
  configureLaunchTiming({ capPollMs: 100, capWaitMs });

  const result = payload(await launch(t));
  const [refusedAt] = await capRefusalTimes();

  assert.equal(result.state, 'launcher-failed', result.message);
  assert.match(result.message, /exited with status 3/);
  assert.match(result.message, /the display could not be created/);
  assert.ok(Date.now() - refusedAt < capWaitMs, `the cap wait ran ${Date.now() - refusedAt}ms of its ${capWaitMs}ms`);
  assert.equal(await instanceLaunches(), 2);
});

test('a launch that finds its instance running claims it, whoever launched it', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  await fs.writeFile(portFile, String(inspector.port));
  await fs.writeFile(ownerFile, `${await deadOwnerLine()}\n`);
  setProcReader(fakeProcReader({ 900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
  t.after(() => setProcReader(null));

  const result = payload(await launch(t));
  assert.equal(result.alreadyRunning, true, result.message);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('a live claim of a newer wrapper of the session is never written over', { timeout: 30000, skip: !isLinux }, async (t) => {
  const newer = await liveNewerOwner(t);
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  await fs.writeFile(portFile, String(inspector.port));
  await fs.writeFile(ownerFile, `${newer}\n`);
  setProcReader(fakeProcReader({ 900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
  t.after(() => setProcReader(null));

  assert.equal(await resolveTarget(), 'instance');
  payload(await handleToolCall({ params: { name: 'ping', arguments: {} } }));
  const result = payload(await launch(t));
  assert.equal(result.alreadyRunning, true, result.message);
  assert.equal((await fs.readFile(ownerFile, 'utf8')).trim(), newer, 'an older server took the id back');

  const { claimInstanceWhenCreated } = await import('../index.js');
  assert.equal(await claimInstanceWhenCreated(sessionInstance(), Promise.resolve()), null);
  assert.equal((await fs.readFile(ownerFile, 'utf8')).trim(), newer);
});

test('a startup with no instance directory takes the id once a launch elsewhere creates it', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  assert.equal(await resolveTarget(), 'instance');
  await assert.rejects(fs.access(ownerFile));

  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(ownerFile, `1 ${await startTicksOf(1)}\n`);
  await handleToolCall({ params: { name: 'ping', arguments: {} } });

  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('a game of the instance that comes up after startup is claimed by the next command', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  assert.equal(await resolveTarget(), 'instance');
  await fs.rm(ownerFile, { force: true });

  await fs.writeFile(portFile, String(inspector.port));
  setProcReader(fakeProcReader({ 900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
  payload(await handleToolCall({ params: { name: 'ping', arguments: {} } }));

  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('a server whose wrapper has died claims nothing in its name', { timeout: 30000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orphan-'));
  const child = path.join(dir, 'orphan.mjs');
  const indexUrl = new URL('../index.js', import.meta.url).href;
  const sessionUrl = new URL('./support/session.js', import.meta.url).href;
  await fs.writeFile(child, `
    import '${sessionUrl}';
    import { writeFileSync } from 'fs';
    const { writeOwnerFile } = await import('${indexUrl}');
    const parent = process.ppid;
    writeFileSync(${JSON.stringify(path.join(dir, 'ready'))}, '');
    while (process.ppid === parent) await new Promise((r) => setTimeout(r, 20));
    const config = { isAgentInstance: true, root: ${JSON.stringify(dir)}, ownerFile: ${JSON.stringify(path.join(dir, 'owner.pid'))} };
    process.stderr.write('claim=' + (await writeOwnerFile(config)) + '\\n', () => process.exit(0));
  `);
  const { spawn } = await import('child_process');
  const out = path.join(dir, 'out');
  const ready = path.join(dir, 'ready');
  await new Promise((resolve) => {
    spawn('sh', ['-c', `"${process.execPath}" "${child}" 2> "${out}" & until [ -e "${ready}" ]; do sleep 0.05; done`], { stdio: 'ignore' }).on('exit', resolve);
  });
  try {
    let text = '';
    await until(async () => /claim=/.test(text = await fs.readFile(out, 'utf8').catch(() => '')), t, null, 'the orphan\'s output');
    assert.match(text, /claim=null/, text);
    await assert.rejects(fs.access(path.join(dir, 'owner.pid')), 'an orphaned server wrote a claim');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a shutdown whose wrapper the client has already killed still claims a brand-new instance for its reaper', { timeout: 30000, skip: !isLinux }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orphan-shutdown-'));
  const child = path.join(dir, 'orphan.mjs');
  const ready = path.join(dir, 'ready');
  const instance = path.join(dir, 'instance');
  const indexUrl = new URL('../index.js', import.meta.url).href;
  const sessionUrl = new URL('./support/session.js', import.meta.url).href;
  await fs.writeFile(child, `
    import '${sessionUrl}';
    import fs from 'fs/promises';
    const { claimInstanceWhenCreated, ownerIdentity, shutdownServer } = await import('${indexUrl}');
    const identity = await ownerIdentity();
    const parent = process.ppid;
    const config = { isAgentInstance: true, root: ${JSON.stringify(instance)}, ownerFile: ${JSON.stringify(path.join(instance, 'owner.pid'))} };
    claimInstanceWhenCreated(config, new Promise(() => {}));
    await fs.writeFile(${JSON.stringify(ready)}, '');
    while (process.ppid === parent) await new Promise((r) => setTimeout(r, 20));
    const shutting = shutdownServer('SIGINT', { exit: async () => {
      const owner = await fs.readFile(config.ownerFile, 'utf8').catch(() => null);
      process.stderr.write(JSON.stringify({ identity, owner }) + '\\n', () => process.exit(0));
    } });
    await fs.mkdir(config.root);
    await shutting;
  `);
  const { spawn } = await import('child_process');
  const out = path.join(dir, 'out');
  await new Promise((resolve) => {
    spawn('sh', ['-c', `"${process.execPath}" "${child}" 2> "${out}" & while [ ! -e "${ready}" ]; do sleep 0.05; done`], { stdio: 'ignore' })
      .on('exit', resolve);
  });
  try {
    let text = '';
    await until(async () => /"identity"/.test(text = await fs.readFile(out, 'utf8').catch(() => '')), t, null, 'the orphan\'s output');
    const { identity, owner } = JSON.parse(text.split('\n').find((line) => line.includes('"identity"')));
    assert.match(String(identity), /^\d+ \d+$/);
    assert.equal(owner, `${identity}\n`, 'the brand-new instance was left unclaimed for the reaper');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a claim being written never leaves owner.pid a truncated line for another server to read', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { claimInstance } = await import('../index.js');
  await fs.mkdir(instanceDir, { recursive: true });
  await resolveTarget();
  const previous = await deadOwnerLine();
  await fs.writeFile(ownerFile, `${previous}\n`);

  // The real write truncates its file before the bytes land
  const write = fs.writeFile;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered;
  const writing = new Promise((resolve) => { entered = resolve; });
  fs.writeFile = async (file, data, options) => {
    if (String(file).startsWith(instanceDir)) {
      await write(file, '');
      entered();
      await gate;
    }
    return write(file, data, options);
  };
  t.after(() => { fs.writeFile = write; });

  const claiming = claimInstance(sessionInstance());
  await writing;
  assert.equal((await fs.readFile(ownerFile, 'utf8')).trim(), previous, 'a reader found the claim half written');
  release();
  assert.match(String(await claiming), OWNER_LINE_RE);
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('under WSL launch_game and stop_game refuse the user\'s game rather than answer for it', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { setTarget } = await import('../index.js');
  const { setWslProbe } = await import('../lib/game-process.js');
  setWslProbe(() => true);
  t.after(() => setWslProbe(NOT_WSL));
  await resolveTarget();
  await setTarget('steam');

  const launched = await launch(t, { steam: true });
  assert.equal(launched.isError, true);
  assert.match(launched.content[0].text, /cannot reach the user's game from WSL/);
  const stopped = await stop(t);
  assert.equal(stopped.isError, true);
  assert.match(stopped.content[0].text, /cannot reach the user's game from WSL/);
});

const launchLogText = () => fs.readFile(path.join(instanceDir, 'launch.log'), 'utf8').catch(() => '');
const stopEndedLaunch = (limit = 20000) => until(async () => (await launchLogText()).includes('launch: ended by a stop'), limit);
const LAUNCH_ENDED_BY_STOP = new RegExp(`^A stop_game of instance ${SESSION} ended this launch's wait for \`.* instance ${SESSION} launch\` ` +
  `after \\d+\\.\\ds\\. The launch command was left running, for the configured launcher's stop, which runs next, to end\\.$`);

test('a stop during this server\'s own launch ends the launch\'s wait on its command, then asks the launcher behind it', { timeout: 60000, skip: !isLinux }, async (t) => {
  await control('held-until-stop', '');
  t.after(async () => {
    await control('held-stopped', '');
    await stopEndedLaunch();
  });
  const launchCommandMs = 20000;
  configureLaunchTiming({ instanceBudgetMs: 300, launchCommandMs });
  const spawns = launchSpawns(t);

  let launchedFirst = false;
  const launching = launch(t).then((response) => { launchedFirst = true; return response; });
  await until(async () => (await launchLogText()).includes('launch: copying the stage'), t, launching);
  const stopped = payload(await stop(t));
  assert.ok(launchedFirst, 'the stop answered before the launch it ended');
  assert.ok(Date.now() - spawns[0] < launchCommandMs, `the stop waited on the launch's own wait, answering ${Date.now() - spawns[0]}ms after the launch command started`);

  const launched = payload(await launching);
  assert.equal(launched.success, false);
  assert.equal(launched.state, 'stopped');
  assert.match(launched.message, LAUNCH_ENDED_BY_STOP);
  assert.equal(stopped.target, 'instance');
  assert.deepEqual((await launcherCalls()).filter((call) => / (launch|stop)$/.test(call)), [`instance ${SESSION} launch`, `instance ${SESSION} stop`]);
  await stopEndedLaunch(t);
});

test('a stop between cap relaunches ends the launch at once', { timeout: 60000, skip: !isLinux }, async (t) => {
  await control('cap-refusals', '50');
  const capPollMs = 30000;
  configureLaunchTiming({ capPollMs, capWaitMs: 120000 });

  const launching = launch(t);
  // The refusal is noted before the launcher exits: the pause begins once its process is gone
  let refusedPid = 0;
  await until(async () => (refusedPid = Number((await fs.readFile(path.join(root, 'cap-refusal-pids'), 'utf8').catch(() => '')).split('\n')[0])) > 0, t, launching);
  await until(() => { try { process.kill(refusedPid, 0); return false; } catch { return true; } }, t, launching);
  payload(await stop(t));
  const launched = payload(await launching);
  const [refusedAt] = await capRefusalTimes();
  assert.ok(Date.now() - refusedAt < capPollMs, `the launch slept out its ${capPollMs}ms pause`);
  assert.equal(launched.state, 'stopped');
  assert.match(launched.message, new RegExp(`^A stop_game of instance ${SESSION} ended this launch's wait between relaunches of ` +
    `\`.* instance ${SESSION} launch\` at the configured launcher's instance cap after \\d+\\.\\ds, the launcher having refused ` +
    `its one launch\\. No launch command was left running\\.$`));
  assert.equal((await capRefusalTimes()).length, 1, 'the launch relaunched after the stop');
});

const stopHolding = (t, stopping) => until(() => existsSync(path.join(root, 'stop-holding')), t, stopping);
const launchRecorded = () => existsSync(path.join(LAUNCH_RECORDS_SCRATCH, `${SESSION}.json`));

test('a stop behind a launch queued on a held stop ends it unrun', { timeout: 60000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);
  await control('stop-held', '');
  t.after(() => control('stop-released', ''));
  const answered = [];
  const answer = (name) => (response) => { answered.push(name); return response; };

  const first = stop(t).then(answer('first stop'));
  await stopHolding(t, first);
  const launching = launch(t).then(answer('launch'));
  const second = stop(t).then(answer('second stop'));
  await control('stop-released', '');

  const launched = payload(await launching);
  assert.equal(payload(await first).target, 'instance');
  assert.equal(payload(await second).target, 'instance');
  assert.equal(launched.state, 'stopped', launched.message);
  assert.match(launched.message, new RegExp(`^A stop_game of instance ${SESSION} arrived before \`.* instance ${SESSION} launch\` was run, so nothing was launched\\.$`));
  assert.equal(await instanceLaunches(), 0, 'the launch ran its command after a stop sent behind it');
  assert.equal(launchRecorded(), false, 'a launch that ran nothing left a launch record');
  assert.ok(answered.indexOf('first stop') < answered.indexOf('launch'), answered.join(', '));
  assert.ok(answered.indexOf('first stop') < answered.indexOf('second stop'), answered.join(', '));
  assert.deepEqual((await launcherCalls()).filter((call) => / (launch|stop)$/.test(call)), [`instance ${SESSION} stop`, `instance ${SESSION} stop`]);
});

test('a stop sent before a launch never ends it', { timeout: 60000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);
  await control('stop-held', '');
  t.after(() => control('stop-released', ''));

  const stopping = stop(t);
  await stopHolding(t, stopping);
  const launching = launch(t);
  await control('stop-released', '');

  payload(await stopping);
  const launched = payload(await launching);
  assert.equal(launched.success, true, launched.message);
  assert.equal(await instanceLaunches(), 1);
  assert.deepEqual((await launcherCalls()).filter((call) => / (launch|stop)$/.test(call)), [`instance ${SESSION} stop`, `instance ${SESSION} launch`]);
});

test('a stop in the readiness poll leaves the launch to end no-process', { timeout: 60000, skip: !isLinux }, async (t) => {
  configureLaunchTiming({ instanceBudgetMs: 4000 });
  inspector.hello = 'close';
  t.after(() => { inspector.hello = 'accept'; });
  const hellos = inspector.hellos.length;
  const answered = [];

  const launching = launch(t).then((response) => { answered.push('launch'); return response; });
  await until(() => inspector.hellos.length > hellos, t, launching);
  payload(await stop(t));
  answered.push('stop');

  const launched = payload(await launching);
  assert.deepEqual(answered, ['stop', 'launch']);
  assert.equal(launched.state, 'no-process', launched.message);
  assert.deepEqual((await launcherCalls()).filter((call) => / (launch|stop)$/.test(call)), [`instance ${SESSION} launch`, `instance ${SESSION} stop`]);
});

test('an instances root reported through a symlink is the path the game\'s working directory reads', { timeout: 30000, skip: !isLinux }, async (t) => {
  const link = `${root}-link`;
  await fs.symlink(root, link);
  process.env.STUB_INSTANCES_ROOT = link;
  t.after(async () => {
    process.env.STUB_INSTANCES_ROOT = root;
    await fs.rm(link, { force: true });
  });
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  const real = await fs.realpath(root);
  setProcReader(fakeProcReader({ 900: { comm: LINUX_GAME_COMM, cwd: path.join(real, SESSION, 'work'), startTicks: 100 } }));
  t.after(() => setProcReader(null));

  assert.equal(await resolveTarget(), 'instance');
  assert.equal(sessionInstance().root, path.join(real, SESSION));
  assert.equal(userGame().instancesRoot, real);
  const { isGameRunning } = await import('../lib/game-process.js');
  assert.equal(await isGameRunning(sessionInstance()), true, 'the instance\'s own game was not recognized');
});

test('a launcher that cannot be run says why, not only that it did not answer', { timeout: 30000, skip: !isLinux }, async (t) => {
  process.env.BROFORCE_INSTANCE_CMD = path.join(binDir, 'no-such-launcher');
  resetTargetResolution();
  t.after(() => {
    process.env.BROFORCE_INSTANCE_CMD = launcher;
    resetTargetResolution();
  });

  const state = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  assert.match(state.instanceReason, /did not answer `--help` \(it could not be run \(spawn .*no-such-launcher ENOENT\)\)/);
});

test('game_state names the store and build of the game it is pointed at', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { startStubServer, reply } = await import('./support/stub-server.js');
  const game = await startStubServer((request, socket) => reply(socket, request.id,
    request.method === 'execute_code'
      ? { success: true, resultSet: true, result: '1135 2023-05-17 10:12' }
      : { scene: 'Test Evan2' }));
  t.after(() => game.close());
  const gameDir = path.join(root, 'gog', 'game');
  await fs.mkdir(gameDir, { recursive: true });
  await fs.writeFile(path.join(gameDir, 'goggame-1470490225.info'), '{"buildId":"57322851356943141"}');
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  await fs.writeFile(portFile, String(game.port));
  setProcReader(fakeProcReader({
    900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), exe: path.join(gameDir, 'Broforce.x86_64'), startTicks: 100 },
  }));
  t.after(() => setProcReader(null));

  const state = payload(await handleToolCall({ params: { name: 'game_state', arguments: {} } }));
  assert.deepEqual(state.build, {
    store: 'gog',
    storeBuild: '57322851356943141',
    gameDir,
    version: 1135,
    buildDate: '2023-05-17 10:12',
  });
});

test('a hung game is asked for no version, and one that answers later gets its version', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { startStubServer, reply } = await import('./support/stub-server.js');
  const seen = [];
  let hung = true;
  let versionFails = false;
  const game = await startStubServer((request, socket) => {
    seen.push(request.method);
    if (request.method === 'execute_code') {
      reply(socket, request.id, versionFails
        ? { success: false, error: 'Main thread action timed out after 5000ms', mainThreadAnswered: false }
        : { success: true, resultSet: true, result: '1135 2023-05-17 10:12' });
    } else {
      reply(socket, request.id, hung
        ? { mainThreadAnswered: false, error: 'The game\'s main thread did not answer' }
        : { mainThreadAnswered: true, scene: 'Test Evan2' });
    }
  });
  t.after(() => game.close());
  await fs.mkdir(path.join(instanceDir, 'work'), { recursive: true });
  await fs.writeFile(portFile, String(game.port));
  setProcReader(fakeProcReader({
    900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 },
  }));
  t.after(() => setProcReader(null));
  const ask = () => handleToolCall({ params: { name: 'game_state', arguments: {} } });

  const stalled = await ask();
  assert.ok(!stalled.isError, 'a stalled game\'s game_state is an answer, not an error');
  assert.equal(payload(stalled).mainThreadAnswered, false);
  assert.ok(!seen.includes('execute_code'), 'a hung game was asked for its version');

  hung = false;
  versionFails = true;
  assert.equal(payload(await ask()).build?.version ?? null, null);
  assert.equal(seen.filter((method) => method === 'execute_code').length, 1);

  versionFails = false;
  assert.equal(payload(await ask()).build.version, 1135, 'a failed version query was kept for the connection');
  assert.equal(seen.filter((method) => method === 'execute_code').length, 2);
  await ask();
  assert.equal(seen.filter((method) => method === 'execute_code').length, 2, 'an answered version is asked once');
});

test('two launches for opposite targets at once: the second is refused, not switched under the first', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  assert.equal(await resolveTarget(), 'instance');

  const [toSteam, toInstance] = await Promise.all([launch(t, { steam: true, vanilla: true }), launch(t, {})]);
  const refused = [toSteam, toInstance].filter(reply => reply.isError);
  assert.equal(refused.length, 1, [toSteam, toInstance].map(reply => reply.content[0].text).join('\n---\n'));
  assert.match(refused[0].content[0].text, /launch_game is still running/);
  const ran = JSON.parse((refused[0] === toSteam ? toInstance : toSteam).content[0].text);
  assert.equal(ran.target, activeTarget(), 'the launch that ran ended pointed somewhere else');
});

test('a launch does not use its allocated port past the contract\'s reservation', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  configureLaunchTiming({ instanceBudgetMs: 1500, portReservationMs: 0 });
  t.after(() => configureLaunchTiming({ portReservationMs: 180000 }));

  const hellosBefore = inspector.hellos.length;
  const expired = payload(await launch(t));
  assert.equal(expired.success, false, expired.message);
  assert.equal(expired.state, 'no-port');
  assert.equal(inspector.hellos.length, hellosBefore, 'the poll connected to a port past its reservation');
});

test('a launch uses its allocated port while the contract keeps it reserved', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));

  const reserved = payload(await launch(t));
  assert.equal(reserved.success, true, reserved.message);
});

async function runningInstanceGame() {
  const workDir = path.join(instanceDir, 'work');
  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(portFile, String(inspector.port));
  return { 900: { comm: LINUX_GAME_COMM, cwd: workDir, startTicks: 100 } };
}

async function startSweepBehind(t, release) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sweep-overlap-'));
  const before = inspector.lines.length;
  const sweep = calledInTest(t, 'capture_animations', { out: path.join(dir, 'out') });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await until(() => inspector.lines.slice(before).some((line) => line.method === 'ping'), t, sweep);
  await release();
  return { sentSince: () => inspector.lines.slice(before).map((line) => line.method) };
}

for (const [name, args] of [['simulate_input', { action: 'jump' }], ['run_test_script', { script: 'input' }]]) {
  test(`${name} held in its target wait while a sweep starts is refused`, { timeout: 30000, skip: !isLinux }, async (t) => {
    const processes = await runningInstanceGame();
    setProcReader(fakeProcReader(processes));
    assert.equal(await resolveTarget(), 'instance');

    const table = fakeProcReader(processes);
    let reachedScan;
    const reached = new Promise((resolve) => { reachedScan = resolve; });
    let releaseScan;
    const scanHeld = new Promise((resolve) => { releaseScan = resolve; });
    let first = true;
    setProcReader({
      ...table,
      async pids() {
        if (first) {
          first = false;
          reachedScan();
          await scanHeld;
        }
        return table.pids();
      },
    });
    t.after(() => {
      releaseScan();
      setProcReader(null);
    });

    const held = calledInTest(t, name, args);
    await reached;
    invalidateGameProcessScan();
    const { sentSince } = await startSweepBehind(t, releaseScan);

    const response = await held;
    assert.equal(response.isError, true, response.content[0].text);
    assert.match(response.content[0].text, new RegExp(`Cannot run ${name} while a capture_animations sweep`));
    assert.ok(!sentSince().includes(name), 'the held call reached the game beside the sweep');
  });
}

for (const name of ['execute_script', 'unload_script']) {
  test(`${name} held reading its script file while a sweep starts is refused`, { timeout: 30000, skip: !isLinux }, async (t) => {
    setProcReader(fakeProcReader(await runningInstanceGame()));
    t.after(() => setProcReader(null));
    assert.equal(await resolveTarget(), 'instance');

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sweep-overlap-fifo-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const fifo = path.join(dir, 'held.cs');
    execFileSync('mkfifo', [fifo]);
    // The read blocks until something opens the other end, which r+ does without blocking itself
    let released = null;
    const release = () => (released ??= fs.writeFile(fifo, 'public static class Held {}', { flag: 'r+' }));
    t.after(release);
    const readFile = fs.readFile;
    let reading;
    const reached = new Promise((resolve) => { reading = resolve; });
    fs.readFile = (file, ...rest) => {
      if (file === fifo) reading();
      return readFile(file, ...rest);
    };
    t.after(() => { fs.readFile = readFile; });

    const held = calledInTest(t, name, { path: fifo });
    await reached;
    const { sentSince } = await startSweepBehind(t, release);

    const response = await held;
    assert.equal(response.isError, true, response.content[0].text);
    assert.match(response.content[0].text, new RegExp(`Cannot run ${name} while a capture_animations sweep`));
    assert.ok(!sentSince().includes(name), 'the held call reached the game beside the sweep');
  });
}

test('a shutdown during a brand-new instance\'s launch waits for its creation claim', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { shutdownServer } = await import('../index.js');
  await control('create-late', '1');
  await resolveTarget();

  const launching = launch(t);
  await until(async () => (await launcherCalls()).includes(`instance ${SESSION} launch`), t, launching);
  let claimedAtExit = null;
  await shutdownServer('SIGTERM', {
    exit: () => { claimedAtExit = existsSync(ownerFile); },
  });
  await launching;

  assert.equal(claimedAtExit, true, 'the server exited before the brand-new instance was claimed');
  assert.match((await fs.readFile(ownerFile, 'utf8')).trim(), OWNER_LINE_RE);
});

test('a launch record still being written never holds back the creation claim a shutdown waits for', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { shutdownServer } = await import('../index.js');
  const { setLaunchRecordWriter } = await import('../lib/launch-record.js');
  let writing = false;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  setLaunchRecordWriter(async () => {
    writing = true;
    await held;
  });
  t.after(() => {
    release();
    setLaunchRecordWriter();
  });
  await control('create-late', '1');
  await resolveTarget();

  const launching = launch(t);
  await until(async () => writing && (await launcherCalls()).includes(`instance ${SESSION} launch`), t, launching);
  let claimedAtExit = null;
  await shutdownServer('SIGTERM', {
    exit: () => { claimedAtExit = existsSync(ownerFile); },
  });
  release();
  await launching;

  assert.equal(claimedAtExit, true, 'the record write kept the creation claim from being watched');
});

for (const args of [{}, { remove: true }]) {
  test(`stop_game ${JSON.stringify(args)} of an instance whose directory is gone asks the launcher nothing`, { timeout: 30000, skip: !isLinux }, async (t) => {
    await resolveTarget();
    const before = (await launcherCalls()).length;

    const result = payload(await stop(t, args));

    assert.equal(result.success, true, result.message);
    assert.equal(result.target, 'instance');
    assert.equal(result.message, `Instance ${SESSION} is already gone: ${instanceDir} does not exist and no game or launch of it is running, ` +
      `so the configured launcher was not asked to stop${args.remove ? ' or remove' : ''} it.`);
    assert.equal(result.removed, args.remove ? true : undefined);
    assert.deepEqual((await launcherCalls()).slice(before), []);
    assert.equal(existsSync(path.join(LAUNCH_RECORDS_SCRATCH, `${SESSION}.gone`)), false, 'a server outside own-instance mode recorded the instance gone');
  });
}

for (const [launcher, running] of [['4343 777', true], ['4343 778', false]]) {
  test(`stop_game of an instance whose directory is not there yet ${running ? 'asks the launcher while' : 'answers gone once'} a launch an earlier server started ${running ? 'still runs' : 'has ended'}`, { timeout: 30000, skip: !isLinux }, async (t) => {
    setProcReader(fakeProcReader({ 4343: { comm: 'launcher', startTicks: 777 } }));
    await fs.mkdir(path.dirname(launchRecordFile()), { recursive: true });
    await fs.writeFile(launchRecordFile(), JSON.stringify({ instance: { launchArgs: null, vanilla: false, launcher } }) + '\n');
    forgetLaunchRecords();
    await resolveTarget();
    const before = (await launcherCalls()).length;

    const result = payload(await stop(t));

    assert.equal(result.success, true, result.message);
    assert.equal(/already gone/.test(result.message), !running, result.message);
    assert.deepEqual((await launcherCalls()).slice(before).filter((call) => / (launch|stop|remove)$/.test(call)), running ? [`instance ${SESSION} stop`] : []);
  });
}

// A launcher's stat is the real one, read while the held launch keeps it alive
async function launcherIdentities(t) {
  const launchers = [];
  const stats = new Map();
  setCommandSpawner((command, args, options) => {
    const child = spawn(command, args, options);
    if (args.includes('launch')) launchers.push(child.pid);
    return child;
  });
  setProcReader({
    ...fakeProcReader({}),
    async stat(pid) {
      const text = await fs.readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
      if (text !== null) stats.set(Number(pid), text);
      return text;
    },
  });
  t.after(() => setCommandSpawner());
  return {
    launchers,
    identity(pid) {
      assert.ok(stats.has(pid), `launcher ${pid}'s stat was never read`);
      return `${pid} ${parseStatStartTicks(stats.get(pid))}`;
    },
  };
}

async function assertRecordedLauncher(seen, pid) {
  await launchRecordsWritten();
  const recorded = JSON.parse(await fs.readFile(launchRecordFile(), 'utf8')).instance?.launcher;
  assert.match(String(recorded), new RegExp(`^${pid} \\d+$`), 'the launch record does not name the launcher');
  assert.equal(recorded, seen.identity(pid));
}

test('an instance launch records its launcher\'s pid and start time', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('held-launch', '0.5');
  const seen = await launcherIdentities(t);
  await resolveTarget();

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.equal(seen.launchers.length, 1);
  await assertRecordedLauncher(seen, seen.launchers[0]);
});

test('a cap relaunch replaces the recorded launcher with the new launcher\'s identity', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('held-launch', '0.3');
  await control('cap-refusals', '1');
  const seen = await launcherIdentities(t);
  await resolveTarget();

  const result = payload(await launch(t));

  assert.equal(result.success, true, result.message);
  assert.equal(seen.launchers.length, 2);
  const refused = Number((await fs.readFile(path.join(root, 'cap-refusal-pids'), 'utf8')).trim());
  assert.equal(refused, seen.launchers[0]);
  assert.notEqual(seen.launchers[1], refused);
  await assertRecordedLauncher(seen, seen.launchers[1]);
});

test('stop_game while this server\'s launch command still runs asks the launcher, though the instance directory is not there yet', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('create-late', '1');
  t.after(() => until(async () => (await fs.readFile(path.join(instanceDir, 'launch.log'), 'utf8').catch(() => '')).includes('launch: ready')));
  await resolveTarget();

  const launching = launch(t);
  await until(async () => (await launcherCalls()).includes(`instance ${SESSION} launch`), t, launching);
  assert.equal(existsSync(instanceDir), false, 'the launcher created the instance before the stop');
  const stopped = payload(await stop(t, { remove: true }));
  const launched = payload(await launching);

  assert.equal(launched.state, 'stopped');
  assert.doesNotMatch(stopped.message, /already gone/);
  const verbs = (await launcherCalls()).filter((call) => / (launch|stop|remove)$/.test(call));
  assert.deepEqual(verbs, [`instance ${SESSION} launch`, `instance ${SESSION} stop`, `instance ${SESSION} remove`]);
});

test('game.js serve reads the stage from game_state with detail', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { startGameServer } = await import('../lib/game-server.js');
  const started = await startGameServer();
  assert.equal(started.error, undefined, started.error);
  const { server } = started;
  t.after(() => server.end());
  assert.equal(server.state.instance.root, path.join(root, server.id));
  assert.equal(server.stage, path.join(path.dirname(path.dirname(stagePath)), server.id, 'UMM'));
});

test('only a server game.js check starts reads a log over the reply limit whole: game.js serve\'s and an MCP client\'s are cut', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { startGameServer } = await import('../lib/game-server.js');
  const { REPLY_MAX_CHARS, UNCUT_REPLIES_ENV } = await import('../lib/reply-bound.js');
  const lines = Array.from({ length: 200 }, (_, i) => `[FixtureMod] [Error] line ${i} of the fixture's log ${'x'.repeat(120)}`);
  const readLog = async (dir, ask) => {
    const file = path.join(dir, 'home', 'unity3d', 'Free Lives', 'Broforce', 'Player.log');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${lines.join('\n')}\n`);
    return JSON.parse(await ask({ name: 'read_log', arguments: { lines: 200 } }));
  };
  const viaServer = (server) => async (params) => (await server.request('tools/call', params).answered).result.content[0].text;
  const saved = { [UNCUT_REPLIES_ENV]: process.env[UNCUT_REPLIES_ENV], UNITY_INSPECTOR_MCP_CHILD: process.env.UNITY_INSPECTOR_MCP_CHILD };
  process.env[UNCUT_REPLIES_ENV] = '1';
  process.env.UNITY_INSPECTOR_MCP_CHILD = fileURLToPath(new URL('./support/fenced-server.js', import.meta.url));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const checkServer = await startGameServer({ uncutReplies: true });
  assert.equal(checkServer.error, undefined, checkServer.error);
  t.after(() => checkServer.server.end());
  const whole = await readLog(checkServer.server.state.instance.root, viaServer(checkServer.server));
  assert.equal(whole.cut, undefined);
  assert.ok(JSON.stringify(whole).length > REPLY_MAX_CHARS, 'the log read passes the reply limit');
  assert.deepEqual(whole.content.split('\n').filter(Boolean), lines);

  const served = await startGameServer();
  assert.equal(served.error, undefined, served.error);
  t.after(() => served.server.end());
  const serveCut = await readLog(served.server.state.instance.root, viaServer(served.server));
  assert.ok(serveCut.cut, 'game.js serve\'s server answered the log read uncut');

  const clientCut = await readLog(instanceDir, async (params) => (await handleToolCall({ params })).content[0].text);
  assert.ok(clientCut.cut, 'an MCP client\'s server answered the log read uncut');
});

test('only a server game.js check starts answers run_test_script with its whole results: game.js serve\'s gets them compacted', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { startGameServer } = await import('../lib/game-server.js');
  const { REPLY_MAX_CHARS } = await import('../lib/reply-bound.js');
  const { startStubServer, reply } = await import('./support/stub-server.js');
  const STEPS = 20;
  const stepResult = 'x'.repeat(2000);
  const game = await startStubServer((request, socket) => reply(socket, request.id,
    request.method === 'execute_code' && String(request.params?.code).includes('fixture step') ? stepResult : null));
  t.after(() => game.close());
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'uncut-run-'));
  t.after(() => fs.rm(scratch, { recursive: true, force: true }));
  const tokenFile = path.join(scratch, 'inspector.token');
  await fs.writeFile(tokenFile, `${'a'.repeat(64)}\n`);
  const script = path.join(scratch, 'whole.json');
  await fs.writeFile(script, JSON.stringify({
    steps: Array.from({ length: STEPS }, (_, i) => ({ command: 'execute_code', params: { code: `return "fixture step ${i}";` } })),
  }));
  // An endpoint record reads running only while `watch` names a live local process with that start time
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const watch = `${process.pid} ${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
  const saved = { UNITY_INSPECTOR_MCP_CHILD: process.env.UNITY_INSPECTOR_MCP_CHILD, FENCED_SERVER_WATCH: process.env.FENCED_SERVER_WATCH };
  process.env.UNITY_INSPECTOR_MCP_CHILD = fileURLToPath(new URL('./support/fenced-server.js', import.meta.url));
  process.env.FENCED_SERVER_WATCH = watch;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const runScript = async (options) => {
    const started = await startGameServer(options);
    assert.equal(started.error, undefined, started.error);
    t.after(() => started.server.end());
    await writeEndpointRecord(started.server.state.instance.root, { host: '127.0.0.1', port: game.port, tokenFile, watch, state: 'up' });
    const call = async (name, args) => (await started.server.request('tools/call', { name, arguments: args }).answered).result.content[0].text;
    await until(async () => JSON.parse(await call('game_state', {})).remote !== undefined, t);
    return JSON.parse(await call('run_test_script', { script }));
  };

  const whole = await runScript({ uncutReplies: true });
  assert.equal(whole.successfulSteps, STEPS, JSON.stringify(whole).slice(0, 2000));
  assert.ok(JSON.stringify(whole).length > REPLY_MAX_CHARS, 'the run\'s results pass the reply limit');
  assert.deepEqual(whole.results.map(({ step, success, result }) => ({ step, success, result })),
    Array.from({ length: STEPS }, (_, i) => ({ step: i + 1, success: true, result: stepResult })));
  assert.equal(whole.resultsFile, undefined);

  const compacted = await runScript({});
  assert.equal(compacted.successfulSteps, STEPS, JSON.stringify(compacted).slice(0, 2000));
  assert.deepEqual(compacted.results, [], 'game.js serve\'s reply listed the passed steps');
  assert.equal(typeof compacted.resultsFile, 'string');
  assert.ok(JSON.stringify(compacted).length <= REPLY_MAX_CHARS);
});

const OTHER_SESSION = 'code-session-id';
const SESSION_CLASSES = [
  { input: 'only CLAUDE_CODE_SESSION_ID', env: { CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, id: OTHER_SESSION, name: 'CLAUDE_CODE_SESSION_ID' },
  { input: 'both set', env: { CLAUDE_SESSION_ID: SESSION, CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, id: SESSION, name: 'CLAUDE_SESSION_ID' },
  { input: 'neither set', env: {}, id: null, name: 'CLAUDE_SESSION_ID' },
  { input: 'CLAUDE_SESSION_ID blank beside CLAUDE_CODE_SESSION_ID', env: { CLAUDE_SESSION_ID: '  ', CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, id: OTHER_SESSION, name: 'CLAUDE_CODE_SESSION_ID' },
  { input: 'CLAUDE_SESSION_ID empty alone', env: { CLAUDE_SESSION_ID: '' }, id: null, name: 'CLAUDE_SESSION_ID' },
];

for (const { input, env, id, name } of SESSION_CLASSES) {
  test(`the server takes its session id from CLAUDE_SESSION_ID, else CLAUDE_CODE_SESSION_ID: ${input}`, () => {
    assert.deepEqual(claudeSession(env), { name, raw: id ?? '' });
    const resolved = sessionInstanceId(env, { platform: 'linux', warn: () => {} });
    assert.equal(resolved.id, id);
    if (id === null) assert.match(resolved.reason, /^neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set/);
    assert.equal(sessionFolder(env, 4242), id ?? 'pid-4242');
    assert.equal(ownInstanceSessionProblem(env), id === null ? ownInstanceSessionProblem({}) : null);
  });
}

test('a malformed CLAUDE_SESSION_ID beside a usable CLAUDE_CODE_SESSION_ID still wins, and is named', () => {
  const env = { CLAUDE_SESSION_ID: 'two words', CLAUDE_CODE_SESSION_ID: OTHER_SESSION };
  const warnings = [];
  const resolved = sessionInstanceId(env, { platform: 'linux', warn: (message) => warnings.push(message) });
  assert.equal(resolved.id, null);
  assert.match(resolved.reason, /^CLAUDE_SESSION_ID is not a usable instance id/);
  assert.match(warnings.join('\n'), /^CLAUDE_SESSION_ID="two words" does not match/);
  assert.match(ownInstanceSessionProblem(env), /^CLAUDE_SESSION_ID "two words" is unusable/);
  assert.match(ownInstanceSessionProblem({ CLAUDE_CODE_SESSION_ID: 'two words' }), /^CLAUDE_CODE_SESSION_ID "two words" is unusable/);
  assert.equal(ownInstanceSessionProblem({ CLAUDE_SESSION_ID: 'a'.repeat(55) }), null);
  assert.match(ownInstanceSessionProblem({ CLAUDE_SESSION_ID: 'a'.repeat(56) }), /CLAUDE_SESSION_ID "a{56}" is unusable: .*1 to 55 letters/);
});

const cliState = await fs.mkdtemp(path.join(os.tmpdir(), 'game-cli-state-'));
test.after(() => fs.rm(cliState, { recursive: true, force: true }));
const gameCli = (args, session) => {
  const env = { ...process.env, XDG_STATE_HOME: cliState };
  delete env.CLAUDE_SESSION_ID;
  delete env.CLAUDE_CODE_SESSION_ID;
  Object.assign(env, session, { XDG_STATE_HOME: path.join(TEST_RESULTS_SCRATCH, 'state') });
  return spawnSync(process.execPath, args, { cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), env, encoding: 'utf8', timeout: 20000 });
};
const LONG_SOCKET = path.join(os.tmpdir(), 's'.repeat(200));

const CLI_CLASSES = [
  { input: 'only CLAUDE_CODE_SESSION_ID', env: { CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, refusal: null },
  { input: 'both set, the first refused', env: { CLAUDE_SESSION_ID: 'two words', CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, refusal: /CLAUDE_SESSION_ID "two words" is unusable/ },
  { input: 'both set, the first usable', env: { CLAUDE_SESSION_ID: SESSION, CLAUDE_CODE_SESSION_ID: 'two words' }, refusal: null },
  { input: 'neither set', env: {}, refusal: /neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set: each game\.js server names its game instance after the session id/ },
  { input: 'CLAUDE_SESSION_ID blank beside CLAUDE_CODE_SESSION_ID', env: { CLAUDE_SESSION_ID: '  ', CLAUDE_CODE_SESSION_ID: OTHER_SESSION }, refusal: null },
  { input: 'CLAUDE_SESSION_ID empty alone', env: { CLAUDE_SESSION_ID: '' }, refusal: /neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set/ },
  { input: 'CLAUDE_CODE_SESSION_ID too long alone', env: { CLAUDE_CODE_SESSION_ID: 'a'.repeat(56) }, refusal: /CLAUDE_CODE_SESSION_ID "a{56}" is unusable/ },
];

for (const { input, env, refusal } of CLI_CLASSES) {
  test(`game.js serve and check, and the wrapper serve starts, read the session id from either variable: ${input}`, { skip: !isLinux }, () => {
    const serve = gameCli(['game.js', 'serve', '--socket', LONG_SOCKET], env);
    assert.equal(serve.status, 2, serve.stderr);
    assert.equal(serve.stdout, '');
    assert.match(serve.stderr, /serve and check need CLAUDE_SESSION_ID, or else CLAUDE_CODE_SESSION_ID/, 'the usage text names both settings');
    const check = gameCli(['game.js', 'check'], env);
    assert.equal(check.status, 2, check.stderr);
    assert.match(check.stderr, /no check file given/);
    if (refusal === null) {
      assert.match(serve.stderr, /over the \d+-byte socket path limit/, 'serve got past the session id');
      assert.doesNotMatch(serve.stderr + check.stderr, /is unusable|is set:/);
      return;
    }
    assert.match(serve.stderr, refusal);
    assert.doesNotMatch(serve.stderr, /socket path limit/);
    assert.match(check.stderr, refusal);
    const wrapper = gameCli(['wrapper.js', '--own-instance'], env);
    assert.equal(wrapper.status, 1, wrapper.stderr);
    assert.match(wrapper.stderr, /^wrapper\.js --own-instance cannot start: /);
    assert.match(wrapper.stderr, refusal);
  });
}

test('wrapper.js --own-instance mints its id from CLAUDE_CODE_SESSION_ID alone and hands it over on fd 3', { skip: !isLinux, timeout: 30000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wrapper-mint-'));
  const session = `${OTHER_SESSION}-mint`;
  const env = { ...process.env, XDG_STATE_HOME: path.join(dir, 'state'), UNITY_INSPECTOR_MCP_WRAPPER_LOG: path.join(dir, 'wrapper.log') };
  delete env.CLAUDE_SESSION_ID;
  delete env.BROFORCE_INSTANCE_CMD;
  env.CLAUDE_CODE_SESSION_ID = session;
  env.UNITY_INSPECTOR_MCP_ID_FD = '3';
  const wrapper = spawn(process.execPath, ['wrapper.js', '--own-instance'], {
    cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'),
    env,
    stdio: ['pipe', 'ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => wrapper.once('exit', resolve));
  const reaped = () => fs.readFile(path.join(dir, 'wrapper.log'), 'utf8').catch(() => '').then((log) => /Removed the server files of instance/.test(log));
  t.after(async () => {
    wrapper.stdin.end();
    const killer = setTimeout(() => wrapper.kill('SIGKILL'), 10000);
    await exited;
    clearTimeout(killer);
    await until(reaped, 15000);
    await fs.rm(dir, { recursive: true, force: true });
  });
  let handed = '';
  wrapper.stdio[3].setEncoding('utf8').on('data', (chunk) => { handed += chunk; });
  let stderr = '';
  wrapper.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });

  await until(() => handed.endsWith('\n'), t);
  wrapper.stdin.end();

  assert.match(handed, new RegExp(`^${session}-[0-9a-f]{8}\\n$`), stderr);
  const code = await exited;
  assert.equal(code, 0, stderr);
});
