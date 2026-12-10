import './support/session.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import fs from 'fs/promises';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { instanceListJsonl, removeEndpointRecord, seedInstanceDir, useStubLauncher, writeEndpointRecord } from './support/stub-launcher.js';
import { fakeProcReader, recordingKill, recordingProcReader } from './support/fake-proc.js';
import { RESPAWN_CEILING_MS, RESTART_CEILING_MS, alive, startWrapper } from './support/wrapper-harness.js';
import { LAUNCHER_QUERY_TIMEOUT_MS } from '../lib/instance.js';
import { refusedPort, reply, startStubBesideLoopback, startStubServer } from './support/stub-server.js';
import { cancelAtEnd, until } from './support/until.js';
import { fakeRemoteFs, remoteFsHandler } from './support/remote-fs.js';
import { answerProbe, sweepCeiling } from './support/capture-probe.js';

const isLinux = process.platform === 'linux';
const SESSION = 'placed-session-5c2e';
// The server canonicalizes the instances root the launcher reports, and TMPDIR can be a symlink
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'placed-instances-')));
const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'placed-launcher-bin-'));
const { instanceDir } = await useStubLauncher({ session: SESSION, root, binDir });

const {
  configureLaunchTiming,
  handleToolCall,
  instanceLaunchRefusal,
  instanceOwnsGame,
  pointClientAtTarget,
  resetTargetResolution,
  resolveTarget,
  sessionInstance,
  setTarget,
  unityClient,
} = await import('../index.js');
const {
  LINUX_GAME_COMM,
  activeUmmLog,
  gameBuild,
  gameStartTime,
  invalidateGameProcessScan,
  isGameRunning,
  ownedGameProcesses,
  ownsProcess,
  parseEndpointRecord,
  readEndpointRecord,
  resetInstanceModeProbe,
  runningGameDir,
  setCommandSpawner,
  setKillSignaler,
  setProcReader,
  userGameOutOfReach,
} = await import('../lib/game-process.js');
const { launchOutputFile } = await import('../lib/session-stores.js');
const { NO_PROGRESS_MS, REMOTE_GONE_MESSAGE } = await import('../lib/unity-client.js');
const { READER_TYPE, logMirrorPaths } = await import('../lib/remote-files.js');

const isReaderRead = (line) => line.method === 'inspect_component' && line.params?.componentType === READER_TYPE;
const GUARD_PADDING = `${'-'.repeat(300)}\n`;
const lastSyncAppended = (remote) => {
  const sync = remote.callsOf('logSync').at(-1);
  const read = remote.calls.slice(remote.calls.lastIndexOf(sync)).find((call) => call.op === 'logRead' && call.params.kind === 0);
  return (read ? read.params.offset : sync.params.starts[0]) > 0;
};

test.after(() => setProcReader(null));
test.after(() => setKillSignaler());
test.after(() => unityClient.disconnect());
test.after(() => fs.rm(root, { recursive: true, force: true }));
test.after(() => fs.rm(binDir, { recursive: true, force: true }));

const endpointFile = path.join(instanceDir, 'endpoint');
const tokenOf = (seed) => createHash('sha256').update(seed).digest('hex');
const hold = (record) => `the configured launcher holds instance ${SESSION}'s connection to its game on another machine, and its endpoint record ${record}`;

// The launcher's watcher is a process on this machine; the test's own process stands in for it
const ownStartTicks = () => {
  const stat = readFileSync('/proc/self/stat', 'utf8');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
};
const WATCH_PID = process.pid;
const WATCH = isLinux ? `${WATCH_PID} ${ownStartTicks()}` : '1 1';
const liveWatcher = () => fakeProcReader({ [WATCH_PID]: { comm: 'node', startTicks: Number(WATCH.split(' ')[1]) } });

beforeEach(async () => {
  resetInstanceModeProbe();
  resetTargetResolution();
  setProcReader(liveWatcher());
  unityClient.disconnect();
  process.env.CLAUDE_SESSION_ID = SESSION;
  await fs.rm(instanceDir, { recursive: true, force: true });
  await fs.rm(path.join(root, 'calls.log'), { force: true });
  await fs.rm(path.join(root, 'tokens'), { recursive: true, force: true });
  for (const name of CONTROLS) await fs.rm(path.join(root, name), { force: true });
  configureLaunchTiming({ portWaitMs: 10000, instanceBudgetMs: 180000, startConfirmMs: 15000, startStableMs: 150, startPollMs: 50, launchOutputMs: 15000 });
});

const CONTROLS = ['stop-refused', 'allocated-port', 'endpoint-watch', 'endpoint-host', 'endpoint-port', 'endpoint-token', 'endpoint-state', 'endpoint-reason', 'endpoint-malformed', 'endpoint-stale', 'endpoint-unreachable', 'endpoint-stop-leaves', 'endpoint-token-late', 'endpoint-token-copy', 'endpoint-token-copied', 'held-launch', 'cap-refusals', 'cap-refusal-times', 'cap-refusal-pids', 'outlive-launch', 'outlive-server-gone', 'outlive-wrote', 'outlive-release', 'outlive-finished', 'stop-leaves-lost', 'launch-lost-on-term', 'launch-pid'];
const control = (name, contents) => fs.writeFile(path.join(root, name), contents);
const call = (name, args = {}) => handleToolCall({ params: { name, arguments: args } });
const calledInTest = (t, name, args = {}) => cancelAtEnd(t, (signal) => handleToolCall({ params: { name, arguments: args } }, { signal }));
const commandInTest = (t, timeoutMs) => cancelAtEnd(t, (signal) => unityClient.runCall(signal, () => unityClient.sendCommand('list_campaigns', {}, timeoutMs)));

function payload(response) {
  const text = response.content.map((c) => c.text).join('\n');
  assert.ok(!text.startsWith('Error: '), text);
  const body = JSON.parse(text);
  assert.equal(Boolean(response.isError), body.success === false, `isError goes with success: false: ${text}`);
  return body;
}

test('an endpoint record is read by the declared remote\'s own rules', () => {
  const file = '/x/endpoint';
  const line = (record) => JSON.stringify(record);

  assert.deepEqual(parseEndpointRecord(line({ host: 'example.lan', port: 9123, tokenFile: '/t/token', watch: '12 34', state: 'up' }), file), {
    file, watch: '12 34', state: 'up', reason: null, host: 'example.lan', port: 9123, tokenFile: '/t/token',
  });
  assert.deepEqual(parseEndpointRecord(line({ host: '[::1]', port: 1, tokenFile: '/t', watch: '1 2', state: 'lost', reason: 'the link went down' }), file), {
    file, watch: '1 2', state: 'lost', reason: 'the link went down', host: '::1', port: 1, tokenFile: '/t',
  });
  // A vanilla game's record has no address, and is a record all the same
  assert.deepEqual(parseEndpointRecord(`${line({ watch: '12 34', state: 'up' })}\n`, file), {
    file, watch: '12 34', state: 'up', reason: null,
  });

  const problemOf = (text) => parseEndpointRecord(text, file).problem;
  assert.match(problemOf('{"watch":'), /not JSON/);
  assert.match(problemOf('[1]'), /not a JSON object/);
  assert.match(problemOf('{"watch":"12 34",\n"state":"up"}'), /not one line/);
  assert.match(problemOf(line({ watch: '12', state: 'up' })), /watch/);
  assert.match(problemOf(line({ watch: '12 34', state: 'running' })), /state/);
  assert.match(problemOf(line({ watch: '12 34', state: 'lost', reason: 'one\ntwo' })), /reason/);
  assert.match(problemOf(line({ host: 'h', port: 9123, watch: '12 34', state: 'up' })), /host and port without tokenFile/);
  // The address is checked by the rules a declared remote's is, in its words
  assert.match(problemOf(line({ host: 'http://h', port: 9123, tokenFile: '/t', watch: '1 2', state: 'up' })), /^its host must be a host name or address alone/);
  assert.match(problemOf(line({ host: 'h', port: 70000, tokenFile: '/t', watch: '1 2', state: 'up' })), /^its port must be an integer from 1 to 65535/);
  assert.match(problemOf(line({ host: 'h', port: 9123, tokenFile: 'token', watch: '1 2', state: 'up' })), /^its tokenFile must be an absolute path on this machine/);
  // A null address field is an absent one, as a null tool argument is
  assert.deepEqual(parseEndpointRecord(line({ host: null, port: null, tokenFile: null, watch: '12 34', state: 'up' }), file), {
    file, watch: '12 34', state: 'up', reason: null,
  });
  assert.match(problemOf(line({ host: 'h', port: 9123, tokenFile: null, watch: '12 34', state: 'up' })), /^it gives host and port without tokenFile$/);
  assert.match(problemOf(line({ host: null, port: 9123, tokenFile: '/t', watch: '12 34', state: 'up' })), /^it gives port and tokenFile without host$/);
  for (const text of ['{"watch":', '[1]']) {
    const broken = parseEndpointRecord(text, file);
    assert.deepEqual([broken.file, broken.watch, broken.state, broken.reason, broken.host], [file, null, null, null, undefined]);
  }
});

test('the record is carried on the memoized config as placed, never remote, and updated in place', { timeout: 30000, skip: !isLinux }, async () => {
  await resolveTarget();
  const config = sessionInstance();
  assert.equal(config.endpointFile, endpointFile);
  assert.equal(config.placed, null, 'an instance with no record is a local one');

  const tokenFile = path.join(root, 'tokens', 'placed.token');
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: 9123, tokenFile, watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  await pointClientAtTarget();
  assert.equal(sessionInstance(), config, 'the record went onto a copy');
  assert.deepEqual(config.placed, { file: endpointFile, watch: WATCH, state: 'up', reason: null, host: '127.0.0.1', port: 9123, tokenFile });
  assert.equal(config.remote, undefined, 'an instance with a record was made a declared remote');
  assert.equal(unityClient.gameConfig, config);

  // Memoized as the process scan is, then read again
  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'lost', reason: 'gone quiet' });
  await readEndpointRecord(config);
  assert.equal(config.placed.state, 'up', 'a read inside the memo window went back to the file');
  invalidateGameProcessScan();
  await readEndpointRecord(config);
  assert.deepEqual(config.placed, { file: endpointFile, watch: WATCH, state: 'lost', reason: 'gone quiet' });

  await writeEndpointRecord(instanceDir, '{"watch": "12');
  invalidateGameProcessScan();
  await readEndpointRecord(config);
  assert.match(config.placed.problem, /not JSON/);
  assert.equal(config.placed.host, undefined, 'a record that does not parse has no address');

  await removeEndpointRecord(instanceDir);
  invalidateGameProcessScan();
  await readEndpointRecord(config);
  assert.equal(config.placed, null);
});

test('an instance with a record is out of this machine\'s reach, address or none, and never a declared remote', { timeout: 30000, skip: !isLinux }, async () => {
  await resolveTarget();
  const config = sessionInstance();
  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  await readEndpointRecord(config);

  const reason = `the configured launcher holds instance ${SESSION}'s game on another machine, whose processes this server cannot see`;
  assert.equal(userGameOutOfReach(config), reason);
  assert.equal(config.remote, undefined);
  assert.throws(() => ownsProcess({ pid: 1, cwd: config.workDir }, config), new RegExp(`^Error: No local process belongs to instance ${SESSION}: `));
  await assert.rejects(ownedGameProcesses(config), /Cannot list the game's processes: the configured launcher holds/);

  const { reader, calls } = recordingProcReader({});
  assert.equal(await gameStartTime(config, reader), null);
  assert.equal(await runningGameDir(config, { reader }), null);
  assert.equal(await activeUmmLog(config, { reader }), null);
  assert.equal(await gameBuild(config, { reader }), null);
  assert.deepEqual(calls, [], 'a process-table read was made for an instance on another machine');

  await removeEndpointRecord(instanceDir);
  invalidateGameProcessScan();
  await readEndpointRecord(config);
  assert.equal(userGameOutOfReach(config), null, 'an instance with no record is in reach again');
});

const recordAt = async (config, record) => {
  if (record === null) await removeEndpointRecord(instanceDir);
  else await writeEndpointRecord(instanceDir, record);
  invalidateGameProcessScan();
  return isGameRunning(config);
};

test('liveness comes from the record: up with a live watcher runs, anything else is unknown, and no record is the local scan', { timeout: 30000, skip: !isLinux }, async () => {
  await resolveTarget();
  const config = sessionInstance();
  const { reader, calls } = recordingProcReader({ [WATCH_PID]: { comm: 'node', startTicks: Number(WATCH.split(' ')[1]) } });
  setProcReader(reader);

  assert.equal(await recordAt(config, { watch: WATCH, state: 'up' }), true);
  assert.equal(await recordAt(config, { watch: WATCH, state: 'lost', reason: 'no answer' }), null);
  assert.equal(await recordAt(config, { watch: `${WATCH_PID} 1`, state: 'up' }), null, 'a recycled watcher pid read as alive');
  assert.equal(await recordAt(config, { watch: '999999999 1', state: 'up' }), null, 'a dead watcher read as a live game');
  assert.equal(await recordAt(config, '{"watch":'), null);
  assert.ok(calls.length > 0 && calls.every((call) => call === 'stat'), `read ${calls.join(', ')} for an instance with a record`);

  calls.length = 0;
  assert.equal(await recordAt(config, null), false, 'an instance with no record is not read from the process table');
  assert.ok(calls.includes('pids'));
});

test('a record is a game this instance owns, so the claim runs with no game in the process table', { timeout: 30000, skip: !isLinux }, async () => {
  await fs.mkdir(instanceDir, { recursive: true });
  await resolveTarget();
  const config = sessionInstance();
  await fs.rm(config.ownerFile, { force: true });
  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'up' });
  invalidateGameProcessScan();

  assert.equal(await instanceOwnsGame(config), true);
  await pointClientAtTarget();
  assert.match(await fs.readFile(config.ownerFile, 'utf8'), /^\d+ \d+\n$/, 'the instance was not claimed');
});

async function placedGame(t, handler, { port = 0 } = {}) {
  const token = tokenOf(`${SESSION}-${Math.random()}`);
  const tokenFile = path.join(root, 'tokens', `${SESSION}.token`);
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  await fs.writeFile(tokenFile, `${token}\n`);
  const stub = await startStubServer(handler, { port });
  t.after(() => stub.close());
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: stub.port, tokenFile, watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  return { stub, token, tokenFile };
}

const watcherReader = () => recordingProcReader({ [WATCH_PID]: { comm: 'node', startTicks: Number(WATCH.split(' ')[1]) } });
const statsAfter = (calls, from) => calls.slice(from).filter((call) => call === 'stat').length;

test('a record removed during a command is the game gone, in the crash wording', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const { stub } = await placedGame(t, () => {});
  await resolveTarget();

  const command = commandInTest(t, 15000);
  await until(() => stub.lines.length === 1, t, command);
  const seen = calls.length;
  await until(() => statsAfter(calls, seen) >= 1, t, command);
  await removeEndpointRecord(instanceDir);
  await assert.rejects(command, /^Error: Game process died — the command likely caused a crash$/);
});

test('a record gone lost, a dead watcher or a malformed record during a command gives no crash verdict', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const { stub, tokenFile } = await placedGame(t, () => {});
  await resolveTarget();
  const address = { host: '127.0.0.1', port: stub.port, tokenFile };
  unityClient.silenceWindowMs = 3000;
  t.after(() => { unityClient.silenceWindowMs = NO_PROGRESS_MS; });

  for (const record of [
    { ...address, watch: WATCH, state: 'lost', reason: 'the connection dropped' },
    { ...address, watch: '999999999 1', state: 'up' },
    '{"host":',
  ]) {
    await writeEndpointRecord(instanceDir, { ...address, watch: WATCH, state: 'up' });
    invalidateGameProcessScan();
    const sent = stub.lines.length;
    const command = commandInTest(t, 3000);
    await until(() => stub.lines.length === sent + 1, t, command);
    const seen = calls.length;
    await until(() => statsAfter(calls, seen) >= 1, t, command);
    await writeEndpointRecord(instanceDir, record);
    await assert.rejects(command, /^Error: Command timeout after 3000ms/, `a crash verdict for ${JSON.stringify(record)}`);
  }
});

test('a close is settled by rereading the record for up to 6s, so a removal inside that reads as a crash', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  let closedAt = null;
  const { stub } = await placedGame(t, (request, socket) => {
    closedAt = calls.length;
    socket.destroy();
  });
  await resolveTarget();

  // A record that stays is a game that kept running, which only the whole 6s settles
  let started = Date.now();
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}, 15000), (err) => {
    assert.equal(err.message, `The connection to instance ${SESSION}'s game was closed while the command ran, so the command ` +
      `may have run: ${hold('reads up')}. Check the game before repeating it.`);
    assert.doesNotMatch(err.message, REMOTE_GONE_MESSAGE);
    return true;
  });
  assert.ok(Date.now() - started >= 5500, `the settle ended after ${Date.now() - started}ms`);

  started = Date.now();
  closedAt = null;
  const command = commandInTest(t, 15000);
  await until(() => closedAt !== null, t, command);
  // Past the second a local game's settle takes, by the settle's own rereads
  await until(() => statsAfter(calls, closedAt) >= 8, t, command);
  assert.ok(Date.now() - started > 1000);
  await removeEndpointRecord(instanceDir);
  await assert.rejects(command, /game likely crashed|the command likely caused a crash/);
  assert.equal(stub.lines.length, 2);
});

test('a record removed as the connection closes, before the crash poll first looks, is the settle\'s crash verdict', { timeout: 30000, skip: !isLinux }, async (t) => {
  setProcReader(watcherReader().reader);
  let removed = null;
  const { stub } = await placedGame(t, (request, socket) => {
    socket.destroy();
    removed = removeEndpointRecord(instanceDir);
  });
  await resolveTarget();
  await unityClient.connect();

  const command = commandInTest(t, 15000);
  await until(() => removed !== null, t, command);
  await removed;
  await assert.rejects(command, /^Error: Connection closed — game likely crashed$/);
  assert.equal(stub.lines.length, 1);
});

test('the client goes to the record\'s address with the token from its tokenFile, read again on every connect', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { stub, token, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, { campaigns: [] }));
  await resolveTarget();

  assert.equal(unityClient.port, stub.port);
  assert.equal(unityClient.pointedHost, '127.0.0.1');
  await unityClient.sendCommand('list_campaigns', {});
  assert.deepEqual(stub.hellos.map((hello) => hello.token), [token]);

  const next = tokenOf('the token the launcher copied after the game restarted its server');
  await fs.writeFile(tokenFile, `${next}\n`);
  unityClient.disconnect();
  await unityClient.sendCommand('list_campaigns', {});
  assert.deepEqual(stub.hellos.map((hello) => hello.token), [token, next]);
  assert.equal(stub.lines.length, 2);
});

test('the socket is keyed on the record\'s host, so a local game on the same port number gets a fresh one', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { stub } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();
  await unityClient.sendCommand('list_campaigns', {});
  assert.equal(stub.connectionCount, 1);

  await removeEndpointRecord(instanceDir);
  await fs.writeFile(path.join(instanceDir, 'port'), String(stub.port));
  setProcReader(fakeProcReader({ 900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
  await pointClientAtTarget();
  assert.equal(unityClient.port, stub.port);
  assert.equal(unityClient.pointedHost, null);
  assert.equal(unityClient.isConnected(), false, 'the socket to the game on another machine was kept for the local one');
});

async function launcherPlacesGame(t, { stale = false } = {}) {
  const token = tokenOf(`launched-${Math.random()}`);
  const stub = await startStubServer((request, socket) => reply(socket, request.id, {}));
  t.after(() => stub.close());
  await control('endpoint-watch', WATCH);
  await control('endpoint-port', String(stub.port));
  await control('endpoint-token', `${token}\n`);
  if (stale) await control('endpoint-stale', '');
  return { stub, token, tokenFile: path.join(root, 'tokens', `${SESSION}.token`) };
}

test('a launch that writes an endpoint record answers on the record\'s address, with its token', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { stub, token, tokenFile } = await launcherPlacesGame(t);
  const result = payload(await calledInTest(t, 'launch_game'));

  assert.equal(result.success, true, result.message);
  assert.equal(result.target, 'instance');
  assert.deepEqual(result.instance, { id: SESSION, port: stub.port, seq: null });
  assert.deepEqual(result.remote, { host: '127.0.0.1', port: stub.port, tokenFile });
  assert.deepEqual(result.logs, logMirrorPaths(`127.0.0.1:${stub.port}`));
  assert.equal(unityClient.port, stub.port);
  assert.equal(unityClient.pointedHost, '127.0.0.1');
  assert.deepEqual(stub.hellos.map((hello) => hello.token), [token]);
  assert.equal(sessionInstance().remote, undefined);
  assert.match(await fs.readFile(sessionInstance().ownerFile, 'utf8'), /^\d+ \d+\n$/);
});

test('an endpoint record older than the launch is an earlier run\'s and is not taken', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { stub } = await launcherPlacesGame(t, { stale: true });
  configureLaunchTiming({ portWaitMs: 600 });
  const result = payload(await calledInTest(t, 'launch_game'));

  assert.equal(result.success, false);
  assert.equal(result.state, 'no-port');
  assert.match(result.message, new RegExp(`the endpoint record at ${endpointFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is an earlier run's, written \\d+\\.\\ds before this launch started`));
  assert.equal(stub.hellos.length, 0, 'the earlier run\'s address was connected to');
});

test('a port file written since the spawn is still taken for a local instance', { timeout: 30000, skip: !isLinux }, async (t) => {
  const stub = await startStubServer((request, socket) => reply(socket, request.id, {}));
  t.after(() => stub.close());
  await control('allocated-port', String(stub.port));
  const result = payload(await calledInTest(t, 'launch_game'));

  assert.equal(result.success, true, result.message);
  assert.deepEqual(result.instance, { id: SESSION, port: stub.port, seq: null });
  assert.equal(result.remote, undefined);
  assert.equal(sessionInstance().placed, null);
  assert.equal(unityClient.pointedHost, null);
});

test('wait_for_game reads the record again on every attempt, so one written mid-wait is answered', { timeout: 30000, skip: !isLinux }, async (t) => {
  await resolveTarget();
  const token = tokenOf('a record written mid-wait');
  const tokenFile = path.join(root, 'tokens', `${SESSION}.token`);
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  await fs.writeFile(tokenFile, `${token}\n`);
  const stub = await startStubServer((request, socket) => reply(socket, request.id, { mainThreadAnswered: true }));
  t.after(() => stub.close());

  // The first attempt finds no record and no port, and points the client at none
  unityClient.pointAt({ port: null });
  const waiting = calledInTest(t, 'wait_for_game', { interval: 0.25 });
  await until(() => unityClient.noPortMessage !== null, t, waiting);
  assert.equal(stub.hellos.length, 0);
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: stub.port, tokenFile, watch: WATCH, state: 'up' });
  const result = payload(await waiting);
  assert.equal(result.success, true, result.message);
  assert.deepEqual(stub.hellos.map((hello) => hello.token), [token]);
});

test('game_state names the record\'s address beside the instance, and nothing for a vanilla game\'s record', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { stub, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, { scene: 'Test Evan2' }));
  await resolveTarget();

  const state = payload(await call('game_state', { detail: true }));
  assert.equal(state.target, 'instance');
  assert.deepEqual(state.remote, { host: '127.0.0.1', port: stub.port, tokenFile });
  assert.deepEqual(state.logs, logMirrorPaths(`127.0.0.1:${stub.port}`));
  assert.equal(state.port, stub.port);
  assert.equal(state.instance.port, stub.port);
  assert.equal(state.scene, 'Test Evan2');

  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  const vanilla = JSON.parse((await call('game_state', { detail: true })).content[0].text);
  assert.equal(vanilla.target, 'instance');
  assert.equal(vanilla.remote, undefined);
  assert.equal(vanilla.port, null);
});

test('a running instance the launcher lists with a null port is running with no port', { timeout: 30000, skip: !isLinux }, async (t) => {
  t.after(() => fs.rm(path.join(root, 'list.json'), { force: true }));
  await control('list.json', instanceListJsonl([
    { id: 'placed-vanilla', running: true, port: null, last_launch: 1788687953 },
    { id: 'placed-modded', running: true, port: 9123, last_launch: 1788687954 },
  ]));
  await resolveTarget();

  const state = JSON.parse((await call('game_state', { detail: true })).content[0].text);
  assert.deepEqual(state.runningInstances, [
    { id: 'placed-vanilla', port: null, last_launch: 1788687953, stale: 0 },
    { id: 'placed-modded', port: 9123, last_launch: 1788687954, stale: 0 },
  ]);
  assert.equal(JSON.parse((await call('game_state')).content[0].text).runningInstances, undefined, 'only detail lists the running instances');
});

test('a listed instance carrying host, state and reason is read for its id, running, port, last_launch and stale alone', { timeout: 30000, skip: !isLinux }, async (t) => {
  t.after(() => fs.rm(path.join(root, 'list.json'), { force: true }));
  const header = instanceListJsonl([]);
  const row = { id: 'placed-lost', running: 1, pid: null, port: 9124, display: null, last_launch: 1788687955, stale: 0, host: 'example.lan', state: 'lost', reason: 'the link went down' };
  await control('list.json', `${header}${JSON.stringify(row)}\n`);
  await resolveTarget();

  const state = JSON.parse((await call('game_state', { detail: true })).content[0].text);
  assert.deepEqual(state.runningInstances, [{ id: 'placed-lost', port: 9124, last_launch: 1788687955, stale: 0, host: 'example.lan' }]);
});

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.js');
const ownerLineOf = (pid) => {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return `${pid} ${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}\n`;
};

// A --help or `instance list --json` that outlasts its budget leaves a server with no target until its retry 15s later answers
const ADOPT_CEILING_MS = 4 * LAUNCHER_QUERY_TIMEOUT_MS + 2 * 15000;

test('restart_server and a crash respawn adopt the instance from its directory and record, and claim it', { timeout: RESTART_CEILING_MS + RESPAWN_CEILING_MS + 3 * ADOPT_CEILING_MS + 60000, skip: !isLinux }, async (t) => {
  const { stub, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, { scene: 'Test Evan2' }));
  await fs.mkdir(path.join(instanceDir, 'profile'), { recursive: true });
  const ownerFile = path.join(instanceDir, 'owner.pid');

  const w = startWrapper({ UNITY_INSPECTOR_MCP_CHILD: SERVER_PATH });
  t.after(() => w.stop());
  assert.ok(await w.initialize(0), 'the server never answered initialize');
  let nextId = 1;
  const callServer = async (name, args = {}) => {
    const id = nextId++;
    w.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    await until(() => w.messages.some((m) => m.id === id), t);
    const answer = w.messages.find((m) => m.id === id);
    assert.ok(answer.result, `${name} got no result: ${JSON.stringify(answer)}`);
    return answer.result;
  };
  const adopted = async (servers) => {
    let state;
    await until(async () => {
      state = JSON.parse((await callServer('game_state')).content[0].text);
      return state.target !== null;
    }, t);
    assert.equal(state.target, 'instance', state.instanceReason);
    assert.deepEqual(state.remote, { host: '127.0.0.1', port: stub.port, tokenFile });
    assert.equal(state.scene, 'Test Evan2', 'the game on the record\'s address was not reached');
    assert.equal(stub.hellos.length, servers, 'each server connects once');
    assert.equal(await fs.readFile(ownerFile, 'utf8'), ownerLineOf(w.proc.pid), 'the instance was not claimed for the wrapper');
  };

  await adopted(1);

  await fs.rm(ownerFile);
  assert.match((await callServer('restart_server')).content[0].text, /"success":true/);
  await adopted(2);

  await fs.rm(ownerFile);
  const listChanges = () => w.messages.filter((m) => m.method === 'notifications/tools/list_changed').length;
  const changes = listChanges();
  const noRespawn = () => w.readLog().match(/^.*(?:Auto-respawn (?:failed|skipped)|not respawning).*$/m)?.[0];
  process.kill(Number(w.childPids()[0]), 'SIGKILL');
  await until(() => listChanges() > changes || noRespawn(), t);
  assert.ok(listChanges() > changes, `the server was never respawned: ${noRespawn()}`);
  await adopted(3);
});

const FENCED_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'support', 'fenced-server.js');
const exists = (name) => fs.access(path.join(root, name)).then(() => true, () => false);

test('a launch outlives a restart_server in its middle: never signaled, its stderr drained, the launcher\'s lock quoted, its record adopted', { timeout: 120000, skip: !isLinux }, async (t) => {
  const { stub, tokenFile } = await launcherPlacesGame(t);
  await control('outlive-launch', '');
  await fs.mkdir(path.join(instanceDir, 'profile'), { recursive: true });
  const launchLog = path.join(instanceDir, 'launch.log');
  const capture = launchOutputFile('instance');

  const w = startWrapper({ UNITY_INSPECTOR_MCP_CHILD: FENCED_SERVER, FENCED_SERVER_WATCH: WATCH, FENCED_SERVER_LAUNCH_TIMING: JSON.stringify({ launchOutputMs: 15000 }) });
  t.after(async () => {
    w.stop();
    await control('outlive-server-gone', '');
    await control('outlive-release', '');
    // A launcher the test let go of finishes at once; one a failure killed never will
    await until(() => exists('outlive-finished'), 20000).catch(() => {});
  });
  assert.ok(await w.initialize(0), 'the server never answered initialize');
  let nextId = 1;
  const send = (name, args = {}) => {
    const id = nextId++;
    w.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return id;
  };
  const callServer = async (name, args = {}) => {
    const id = send(name, args);
    await until(() => w.messages.some((m) => m.id === id), t);
    return w.messages.find((m) => m.id === id).result;
  };

  const firstServer = Number(w.childPids()[0]);
  const launching = send('launch_game');
  await until(async () => (await fs.readFile(launchLog, 'utf8').catch(() => '')).includes('launch: copying the stage'), t);
  assert.match((await callServer('restart_server')).content[0].text, /"success":true/);
  assert.equal(alive(firstServer), false, 'the server that started the launch is still running');
  assert.ok(w.messages.some((m) => m.id === launching), 'the launch the restart cut short was never answered');

  // Its stderr outlives the server: a pipe that server read would have ended the launcher at this write
  await control('outlive-server-gone', '');
  await until(() => exists('outlive-wrote'), t);
  await until(async () => (await fs.readFile(capture, 'utf8').catch(() => '')).includes('after the server that started it went'), t);

  const portless = await callServer('list_campaigns');
  assert.equal(portless.isError, true, portless.content[0].text);
  assert.match(portless.content[0].text, /no game of this instance is running/);

  const second = JSON.parse((await callServer('launch_game')).content[0].text);
  assert.equal(second.success, false, second.message);
  assert.equal(second.state, 'launcher-failed', second.message);
  assert.ok(second.message.endsWith(
    `\n\nLast lines of ${launchLog}:\n[2026-01-02 03:04:05] launch: instance ${SESSION} is already being launched` +
    `\n\nLast lines of the launcher's output:\nError: instance ${SESSION} is already being launched by another process; nothing was started`,
  ), second.message);

  await control('outlive-release', '');
  await until(() => exists('outlive-finished'), t);
  // The server reads the record again once its read of the instance's state is past its memo
  let state;
  await until(async () => {
    state = JSON.parse((await callServer('game_state')).content[0].text);
    return state.remote !== undefined;
  }, t);
  assert.equal(state.target, 'instance');
  assert.deepEqual(state.remote, { host: '127.0.0.1', port: stub.port, tokenFile });
  assert.equal(stub.hellos.length, 1, 'the game the first launch placed was not reached');
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} launch`], 'the launch was stopped or signaled through the launcher');
});

async function onlyTheWatcherRead(t, record, wait) {
  const kill = recordingKill();
  setKillSignaler(kill);
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  await writeEndpointRecord(instanceDir, record);
  // Such a directory holds no game.pid; one left there must not be read
  await fs.writeFile(path.join(instanceDir, 'game.pid'), `${WATCH_PID}\n`);
  invalidateGameProcessScan();

  await call('game_state');
  await calledInTest(t, 'wait_for_game', wait);
  await calledInTest(t, 'launch_game');
  await call('list_campaigns');
  await call('stop_game');
  assert.ok(calls.length > 0, 'the watcher was never read');
  assert.deepEqual([...new Set(calls)], ['stat'], `read ${calls.join(', ')} for ${JSON.stringify(record)}`);
  assert.deepEqual(kill.calls, []);
}

test('no tool reads the process table but the watcher\'s stat, or signals anything, for an instance whose record\'s game answers', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { tokenFile, stub } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await onlyTheWatcherRead(t, { host: '127.0.0.1', port: stub.port, tokenFile, watch: WATCH, state: 'up' }, {});
});

test('no tool reads the process table but the watcher\'s stat, or signals anything, for an instance whose record is a vanilla game\'s', { timeout: 60000, skip: !isLinux }, async (t) => {
  await onlyTheWatcherRead(t, { watch: WATCH, state: 'up' }, { timeout: 0 });
});

// An inspector that does not answer takes a launch on to the check for a second game
test('no tool reads the process table but the watcher\'s stat, or signals anything, for an instance whose record\'s inspector does not answer', { timeout: 60000, skip: !isLinux }, async (t) => {
  const tokenFile = path.join(root, 'tokens', `${SESSION}.token`);
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  await fs.writeFile(tokenFile, `${tokenOf(SESSION)}\n`);
  await onlyTheWatcherRead(t, { host: '127.0.0.1', port: 1, tokenFile, watch: WATCH, state: 'up' }, { timeout: 0 });
});

const callsLog = async () => (await fs.readFile(path.join(root, 'calls.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
const verbs = async () => (await callsLog()).map((line) => line.split(' ').slice(1, 3).join(' ')).filter((verb) => verb !== '' && verb !== 'list --json');
const readRecord = async () => JSON.parse(await fs.readFile(endpointFile, 'utf8'));
const UNREACHABLE = 'the other machine did not answer within 10s';

test('stop_game stops an instance on another machine through the launcher: an exit 0 with the record gone is a stop', { timeout: 30000, skip: !isLinux }, async (t) => {
  await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();
  const kill = recordingKill();
  setKillSignaler(kill);

  const result = payload(await call('stop_game'));
  assert.equal(result.success, true, result.message);
  assert.equal(result.target, 'instance');
  assert.equal(result.unknown, undefined);
  assert.match(result.message, new RegExp(`^Stopped instance ${SESSION}, whose game the configured launcher held on another machine, with \`.* instance ${SESSION} stop\``));
  assert.deepEqual(await verbs(), [`${SESSION} stop`]);
  await assert.rejects(fs.stat(endpointFile), { code: 'ENOENT' });
  assert.deepEqual(kill.calls, []);
});

test('a stop that cannot reach the other machine is unknown, quoting the launcher, with no signal and the record left lost', { timeout: 30000, skip: !isLinux }, async (t) => {
  await fs.mkdir(instanceDir, { recursive: true });
  await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();
  await control('endpoint-unreachable', UNREACHABLE);
  const kill = recordingKill();
  setKillSignaler(kill);
  const { reader, calls } = watcherReader();
  setProcReader(reader);

  const result = payload(await call('stop_game'));
  assert.equal(result.success, false);
  assert.equal(result.unknown, true);
  assert.match(result.message, new RegExp(`^Could not confirm that instance ${SESSION}'s game, which the configured launcher holds on another machine, stopped: \`.* instance ${SESSION} stop\` exited 1 \\(stop: ${UNREACHABLE}\\)\\. Nothing on this machine was signaled\\.$`));
  assert.doesNotMatch(result.message, /user's game/);
  assert.deepEqual(kill.calls, []);
  assert.deepEqual(calls.filter((call) => call !== 'stat'), [], 'a process-table read was made for an instance on another machine');
  assert.deepEqual(await readRecord(), { ...(await readRecord()), state: 'lost', reason: UNREACHABLE });
  assert.match(await fs.readFile(path.join(instanceDir, 'owner.pid'), 'utf8'), /^\d+ \d+\n$/, 'a stop that did not stop gave the instance up');
});

test('a stop that exits 0 but leaves the record is unknown, naming the record', { timeout: 30000, skip: !isLinux }, async (t) => {
  await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();
  await control('endpoint-stop-leaves', '');
  const kill = recordingKill();
  setKillSignaler(kill);

  const result = payload(await call('stop_game'));
  assert.equal(result.success, false);
  assert.equal(result.unknown, true);
  assert.match(result.message, new RegExp(`stopped: \`.* instance ${SESSION} stop\` exited 0 but left the endpoint record at ${endpointFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(state up\\)\\. Nothing on this machine was signaled\\.$`));
  assert.deepEqual(kill.calls, []);
});

test('stop_game { remove: true } skips the remove after a stop that failed, and removes after one that stopped', { timeout: 30000, skip: !isLinux }, async (t) => {
  await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();
  setKillSignaler(recordingKill());
  await control('endpoint-unreachable', UNREACHABLE);

  const failed = payload(await call('stop_game', { remove: true }));
  assert.equal(failed.success, false);
  assert.equal(failed.removed, false);
  assert.match(failed.message, new RegExp(`Instance ${SESSION} was not removed, since the stop did not succeed\\.$`));
  assert.deepEqual(await verbs(), [`${SESSION} stop`]);
  assert.equal((await readRecord()).state, 'lost');

  await fs.rm(path.join(root, 'endpoint-unreachable'));
  const stopped = payload(await call('stop_game', { remove: true }));
  assert.equal(stopped.success, true, stopped.message);
  assert.equal(stopped.removed, true);
  assert.deepEqual(await verbs(), [`${SESSION} stop`, `${SESSION} stop`, `${SESSION} remove`]);
  await assert.rejects(fs.stat(instanceDir), { code: 'ENOENT' });
});

const LOST = 'the connection to the other machine dropped before the game was placed';
const recordPattern = () => endpointFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unconfirmedFromNoRecord = (state) => `Could not confirm that instance ${SESSION}'s game, which the configured launcher now holds on another machine, ` +
  `stopped: the endpoint record at ${recordPattern()} \\(state ${state}\\) appeared during the stop\\. `;
const ownerClaim = () => fs.readFile(path.join(instanceDir, 'owner.pid'), 'utf8');

test('a stop of an instance with no record whose launcher stop leaves a lost one is unknown, keeps the claim and removes nothing', { timeout: 30000, skip: !isLinux }, async () => {
  await seedInstanceDir(instanceDir);
  await resolveTarget();
  assert.match(await ownerClaim(), /^\d+ \d+\n$/);
  await control('stop-leaves-lost', LOST);
  const kill = recordingKill();
  setKillSignaler(kill);

  const result = payload(await call('stop_game'));
  assert.equal(result.success, false);
  assert.equal(result.unknown, true);
  assert.match(result.message, new RegExp(`^${unconfirmedFromNoRecord(`lost: ${LOST}`)}No Broforce process is running for instance ${SESSION} ` +
    `\\(\`.* instance ${SESSION} stop\` exited 1 \\(stop: ${LOST}\\)\\)\\.$`));
  assert.match(await ownerClaim(), /^\d+ \d+\n$/, 'a stop that left a lost record gave the instance up');
  assert.deepEqual(kill.calls, []);

  await removeEndpointRecord(instanceDir);
  invalidateGameProcessScan();
  const removal = payload(await call('stop_game', { remove: true }));
  assert.equal(removal.success, false);
  assert.equal(removal.unknown, true);
  assert.equal(removal.removed, false);
  assert.match(removal.message, new RegExp(`Instance ${SESSION} was not removed, since the stop did not succeed\\.$`));
  assert.deepEqual(await verbs(), [`${SESSION} stop`, `${SESSION} stop`]);
  assert.equal((await readRecord()).state, 'lost');
  assert.match(await ownerClaim(), /^\d+ \d+\n$/);
});

test('a stop of an instance with no record that exits 0 but leaves a lost one is unknown, not a tidy-up', { timeout: 30000, skip: !isLinux }, async () => {
  await seedInstanceDir(instanceDir);
  await resolveTarget();
  await control('stop-leaves-lost', LOST);
  await control('endpoint-stop-leaves', '');
  setKillSignaler(recordingKill());

  const result = payload(await call('stop_game'));
  assert.equal(result.success, false);
  assert.equal(result.unknown, true);
  assert.match(result.message, new RegExp(`^${unconfirmedFromNoRecord(`lost: ${LOST}`)}No Broforce process is running for instance ${SESSION}; ` +
    `\`.* instance ${SESSION} stop\` tidied the instance up\\.$`));
  assert.match(await ownerClaim(), /^\d+ \d+\n$/);
});

const STAND_IN_PID = 4343;
const GUEST_STOP_FAILED = 'the forced stop in the guest exited 137';
const standInGame = async () => {
  const config = sessionInstance();
  await fs.writeFile(config.pidfile, `${STAND_IN_PID}\n`);
  setProcReader(fakeProcReader({
    [WATCH_PID]: { comm: 'node', startTicks: Number(WATCH.split(' ')[1]) },
    [STAND_IN_PID]: { comm: 'launcher', cwd: config.workDir },
  }));
  return config;
};
const standInStopUnconfirmed = () => new RegExp(`^Could not confirm that instance ${SESSION}'s game, which the configured launcher holds on another machine, ` +
  `stopped: \`.* instance ${SESSION} stop\` exited 1 \\(Error: ${GUEST_STOP_FAILED}\\)\\. Nothing on this machine was signaled\\.`);

test('a failed stop of an instance with no record whose game.pid names the launcher\'s stand-in is unknown, signals nothing, keeps the claim and launches nothing', { timeout: 30000, skip: !isLinux }, async (t) => {
  await seedInstanceDir(instanceDir);
  await resolveTarget();
  const config = await standInGame();
  await control('stop-refused', GUEST_STOP_FAILED);
  const kill = recordingKill();
  setKillSignaler(kill);

  const result = payload(await call('stop_game', { remove: true }));
  assert.equal(result.success, false);
  assert.equal(result.unknown, true, result.message);
  assert.equal(result.removed, false);
  assert.match(result.message, standInStopUnconfirmed());
  assert.deepEqual(kill.calls, []);
  assert.match(await ownerClaim(), /^\d+ \d+\n$/, 'a stop that did not stop gave the instance up');
  assert.equal((await fs.readFile(config.pidfile, 'utf8')).trim(), String(STAND_IN_PID));

  const refused = payload(await calledInTest(t, 'launch_game', { restart: true }));
  assert.equal(refused.state, 'stop-failed', refused.message);
  assert.deepEqual(await verbs(), [`${SESSION} stop`, `${SESSION} stop`]);
  assert.deepEqual(kill.calls, []);
});

test('a launch\'s check for a game already running leaves a game.pid naming the launcher\'s stand-in, so a failed stop after it is unknown', { timeout: 30000, skip: !isLinux }, async () => {
  await seedInstanceDir(instanceDir);
  await resolveTarget();
  const config = await standInGame();
  await control('stop-refused', GUEST_STOP_FAILED);
  setKillSignaler(recordingKill());

  assert.equal(await instanceLaunchRefusal(config), null);
  assert.equal((await fs.readFile(config.pidfile, 'utf8').catch(() => 'deleted')).trim(), String(STAND_IN_PID));
  const result = payload(await call('stop_game'));
  assert.equal(result.unknown, true, result.message);
  assert.match(result.message, standInStopUnconfirmed());
});

test('a stop_game during a launch_game, whose cut-off launch leaves a lost record, is unknown and keeps the claim', { timeout: 30000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  await control('launch-lost-on-term', LOST);
  await control('endpoint-unreachable', UNREACHABLE);
  let launcher = null;
  setCommandSpawner((command, args, options) => {
    const child = spawn(command, args, options);
    if (args.includes('launch')) launcher = child;
    return child;
  });
  t.after(() => setCommandSpawner());
  const launching = calledInTest(t, 'launch_game');
  // A launch no stop reached holds for two minutes, so the cleanup ends it as a stop's TERM does
  // The launcher is unref'd, so only a timer keeps the loop up for its exit
  t.after(async () => {
    if (!launcher) return;
    launcher.kill('SIGTERM');
    await until(() => launcher.exitCode !== null || launcher.signalCode !== null, 20000);
  });
  await until(async () => (await fs.readFile(path.join(root, 'launch-pid'), 'utf8').catch(() => '')).trim() !== '' &&
    Boolean(await ownerClaim().catch(() => null)), t);

  const result = payload(await call('stop_game'));
  const launched = payload(await launching);
  assert.equal(launched.state, 'stopped');
  assert.equal(result.success, false);
  assert.equal(result.unknown, true);
  assert.match(result.message, new RegExp(`^${unconfirmedFromNoRecord(`lost: ${UNREACHABLE}`)}No Broforce process is running for instance ${SESSION} ` +
    `\\(\`.* instance ${SESSION} stop\` exited 1 \\(stop: ${UNREACHABLE}\\)\\)\\.$`));
  assert.match(await ownerClaim(), /^\d+ \d+\n$/, 'a stop that left a lost record gave the instance up');
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} stop`]);
  assert.equal((await readRecord()).state, 'lost');
});

test('restart on an instance with a record stops it through the launcher first, and launches nothing when that stop did not stop', { timeout: 60000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  await launcherPlacesGame(t);
  assert.equal(payload(await calledInTest(t, 'launch_game')).success, true);

  const restarted = payload(await calledInTest(t, 'launch_game', { restart: true }));
  assert.equal(restarted.success, true, restarted.message);
  assert.match(restarted.message, /^Game restarted and ready/);
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} stop`, `${SESSION} launch`]);

  await control('endpoint-unreachable', UNREACHABLE);
  const refused = payload(await calledInTest(t, 'launch_game', { restart: true }));
  assert.equal(refused.success, false);
  assert.equal(refused.state, 'stop-failed');
  assert.match(refused.message, new RegExp(`could not be stopped, so nothing was launched: Could not confirm that instance ${SESSION}'s game.*exited 1 \\(stop: ${UNREACHABLE}\\)`));
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} stop`, `${SESSION} launch`, `${SESSION} stop`]);
});

test('a restart of an instance with no record whose stop leaves a lost one launches nothing, saying the stop could not be confirmed', { timeout: 30000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  await seedInstanceDir(instanceDir);
  await control('stop-leaves-lost', LOST);

  const refused = payload(await calledInTest(t, 'launch_game', { restart: true }));
  assert.equal(refused.success, false);
  assert.equal(refused.state, 'stop-failed');
  assert.match(refused.message, new RegExp(`could not be stopped, so nothing was launched: ${unconfirmedFromNoRecord(`lost: ${LOST}`)}`));
  assert.deepEqual(await verbs(), [`${SESSION} stop`]);
});

test('a plain launch on a lost record goes to the launcher, which settles it or refuses in its own words', { timeout: 60000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  await launcherPlacesGame(t);
  assert.equal(payload(await calledInTest(t, 'launch_game')).success, true);
  const lost = { ...(await readRecord()), state: 'lost', reason: 'the connection dropped' };

  await writeEndpointRecord(instanceDir, lost);
  invalidateGameProcessScan();
  await control('endpoint-unreachable', UNREACHABLE);
  const refused = payload(await calledInTest(t, 'launch_game'));
  assert.equal(refused.success, false);
  assert.equal(refused.state, 'launcher-failed');
  assert.equal(refused.target, 'instance');
  assert.match(refused.message, new RegExp(`launch: the game of instance ${SESSION} on another machine could not be reached to settle its lost record: ${UNREACHABLE}`));
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} launch`]);

  await fs.rm(path.join(root, 'endpoint-unreachable'));
  invalidateGameProcessScan();
  const settled = payload(await calledInTest(t, 'launch_game'));
  assert.equal(settled.success, true, settled.message);
  assert.equal((await readRecord()).state, 'up');

  await writeEndpointRecord(instanceDir, lost);
  invalidateGameProcessScan();
  const restarted = payload(await calledInTest(t, 'launch_game', { restart: true }));
  assert.equal(restarted.success, true, restarted.message);
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} launch`, `${SESSION} launch`, `${SESSION} stop`, `${SESSION} launch`]);
});

const errorText = (response) => {
  assert.equal(response.isError, true);
  return response.content[0].text;
};

const VANILLA_RELAUNCH = 'launch_game { restart: true, launchArgs: "--keep-here", vanilla: false }';

test('a vanilla game\'s record answers every game tool in the vanilla wording, after a restart too', { timeout: 60000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  await control('endpoint-watch', WATCH);
  const launched = payload(await calledInTest(t, 'launch_game', { vanilla: true, launchArgs: '--keep-here' }));
  assert.equal(launched.success, true, launched.message);
  assert.equal(launched.vanilla, true);
  assert.deepEqual(Object.keys(await readRecord()).sort(), ['state', 'watch']);

  const vanillaWording = `The game of instance ${SESSION} was launched without mods (vanilla), so no inspector runs in it. ` +
    `Relaunch it with ${VANILLA_RELAUNCH} to drive it.`;
  assert.equal(errorText(await call('list_campaigns')), `Error: ${vanillaWording}`);

  resetTargetResolution();
  const state = JSON.parse((await call('game_state')).content[0].text);
  assert.equal(state.target, 'instance');
  assert.equal(state.port, null);
  assert.equal(state.remote, undefined);
  assert.equal(errorText(await call('list_campaigns')), `Error: ${vanillaWording}`, 'a new server lost the vanilla wording');
  const waited = JSON.parse((await call('wait_for_game', { timeout: 0 })).content[0].text);
  assert.equal(waited.state, 'no-port');
  assert.match(waited.message, new RegExp(`^${vanillaWording.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
});

test('the relaunch a vanilla game\'s wording names is one the launch-argument gate lets through', { timeout: 60000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  await control('endpoint-watch', WATCH);
  assert.equal(payload(await calledInTest(t, 'launch_game', { vanilla: true, launchArgs: '--keep-here' })).success, true);
  assert.ok(errorText(await call('list_campaigns')).includes(`Relaunch it with ${VANILLA_RELAUNCH} to drive it.`));

  const inspector = await startStubServer((request, socket) => reply(socket, request.id, {}));
  t.after(() => inspector.close());
  await control('endpoint-port', String(inspector.port));
  await control('endpoint-token', `${tokenOf('the relaunch with mods')}\n`);
  const modded = payload(await calledInTest(t, 'launch_game', { restart: true, launchArgs: '--keep-here', vanilla: false }));
  assert.equal(modded.success, true, modded.message);
  assert.deepEqual((await callsLog()).filter((line) => / (launch|stop)( |$)/.test(line)), [
    `instance ${SESSION} launch --vanilla --keep-here`,
    `instance ${SESSION} stop`,
    `instance ${SESSION} launch --keep-here`,
  ]);
});

test('a vanilla launch takes only an endpoint record written since its spawn to confirm its game started', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('endpoint-watch', WATCH);
  await control('endpoint-stale', '');
  const result = payload(await calledInTest(t, 'launch_game', { vanilla: true }));

  assert.equal(result.success, false);
  assert.equal(result.vanilla, true);
  assert.equal(result.state, 'no-process');
  assert.match(result.message, new RegExp(`exited cleanly, but the endpoint record at ${endpointFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is an earlier run's, written \\d+\\.\\ds before this launch started`));
});

test('stop_game and stop_game { remove: true } stop and remove a vanilla game on another machine through the launcher', { timeout: 30000, skip: !isLinux }, async (t) => {
  const kill = recordingKill();
  setKillSignaler(kill);
  await control('endpoint-watch', WATCH);
  assert.equal(payload(await calledInTest(t, 'launch_game', { vanilla: true })).success, true);

  const stopped = payload(await call('stop_game'));
  assert.equal(stopped.success, true, stopped.message);
  assert.match(stopped.message, new RegExp(`^Stopped instance ${SESSION}, whose game the configured launcher held on another machine`));
  await assert.rejects(fs.stat(endpointFile), { code: 'ENOENT' });

  assert.equal(payload(await calledInTest(t, 'launch_game', { vanilla: true })).success, true);
  const removed = payload(await call('stop_game', { remove: true }));
  assert.equal(removed.success, true, removed.message);
  assert.equal(removed.removed, true);
  await assert.rejects(fs.stat(instanceDir), { code: 'ENOENT' });
  assert.deepEqual(await verbs(), [`${SESSION} launch`, `${SESSION} stop`, `${SESSION} launch`, `${SESSION} stop`, `${SESSION} remove`]);
  assert.deepEqual(kill.calls, []);
});

test('a launch word in launchArgs reaches the launcher and is recorded, so a restart without it is refused, never as a declared remote', { timeout: 60000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  const { stub, tokenFile } = await launcherPlacesGame(t);
  const launched = payload(await calledInTest(t, 'launch_game', { launchArgs: '--keep-here' }));
  assert.equal(launched.success, true, launched.message);
  assert.deepEqual(launched.remote, { host: '127.0.0.1', port: stub.port, tokenFile });

  const refused = await calledInTest(t, 'launch_game', { restart: true });
  assert.match(errorText(refused), /^Error: Nothing was launched or stopped: this session's last launch of the game of instance \S+ carried launchArgs: "--keep-here", and this call gives no launchArgs\./);
  assert.doesNotMatch(errorText(refused), /launch_game takes no/);

  const restarted = payload(await calledInTest(t, 'launch_game', { restart: true, launchArgs: '--keep-here' }));
  assert.equal(restarted.success, true, restarted.message);
  assert.equal(restarted.target, 'instance');
  assert.equal(sessionInstance().remote, undefined);
  assert.deepEqual((await callsLog()).filter((line) => / (launch|stop)( |$)/.test(line)), [
    `instance ${SESSION} launch --keep-here`,
    `instance ${SESSION} stop`,
    `instance ${SESSION} launch --keep-here`,
  ]);
});

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Each reply about the connection names the launcher and quotes the record, and none reads as a dead game
const placedWording = (text) => {
  assert.doesNotMatch(text, REMOTE_GONE_MESSAGE, 'a lost connection was worded as a remote game gone');
  assert.doesNotMatch(text, /Allow remote connections|firewall|crash|nothing is listening|UNITY_INSPECTOR_TOKEN_FILE|Copy the game's current/i);
  return text;
};
const onlyWatcherStats = (calls) => assert.deepEqual([...new Set(calls)].filter((call) => call !== 'stat'), [], `read ${calls.join(', ')}`);

test('a token refused between the game\'s token change and its copy names tokenFile, and the next command after the copy is ready', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const { stub, token, tokenFile } = await launcherPlacesGame(t);
  const next = tokenOf('the token the game wrote when its inspector restarted');
  await control('endpoint-token-late', `${next}\n`);
  t.after(async () => {
    await control('endpoint-token-copy', '');
    await until(() => exists('endpoint-token-copied'), 20000).catch(() => {});
  });
  assert.equal(payload(await calledInTest(t, 'launch_game')).success, true);
  // The launch read this machine's process table before the launcher wrote the record
  calls.length = 0;

  // The mod's server restarts with a new token, and the launcher has not copied it yet
  stub.hello = (params) => (params.token === next ? 'accept' : 'refuse');
  stub.dropConnections();
  await until(() => !unityClient.isConnected(), t);
  const refused = placedWording(errorText(await call('list_campaigns')));
  assert.equal(refused, `Error: The Unity Inspector Mod refused the token in ${tokenFile}. Invalid token The configured launcher ` +
    `copies the game's new token into tokenFile ${tokenFile} within 2s of a change, and the next command reads it again: ` +
    `${hold('reads up')}.`);
  assert.equal(stub.hellos.at(-1).token, token);

  await control('endpoint-token-copy', '');
  await until(() => exists('endpoint-token-copied'), t);
  assert.deepEqual(payload(await call('list_campaigns')), {});
  assert.equal(stub.hellos.at(-1).token, next);
  onlyWatcherStats(calls);
});

test('wait_for_game begun between the game\'s token change and its copy waits for the copy, with no token failure reaching the caller', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { stub, token } = await launcherPlacesGame(t);
  const next = tokenOf('the token the game wrote when a relaunch restarted it');
  await control('endpoint-token-late', `${next}\n`);
  t.after(async () => {
    await control('endpoint-token-copy', '');
    await until(() => exists('endpoint-token-copied'), 20000).catch(() => {});
  });
  assert.equal(payload(await calledInTest(t, 'launch_game')).success, true);

  stub.hello = (params) => (params.token === next ? 'accept' : 'refuse');
  stub.dropConnections();
  await until(() => !unityClient.isConnected(), t);
  const hellosBefore = stub.hellos.length;
  const waiting = calledInTest(t, 'wait_for_game', { interval: 0.25 });
  await until(() => stub.hellos.slice(hellosBefore).filter((hello) => hello.token === token).length >= 2, t);
  await control('endpoint-token-copy', '');

  const result = payload(await waiting);
  assert.equal(result.success, true, result.message);
  assert.equal(stub.hellos.at(-1).token, next);
});

test('wait_for_game waits out a missing or malformed token file', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { stub, token, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  stub.hello = (params) => (params.token === token ? 'accept' : 'refuse');
  await resolveTarget();

  for (const [state, leave] of [['missing', () => fs.rm(tokenFile)], ['malformed', () => fs.writeFile(tokenFile, 'not a token\n')]]) {
    unityClient.disconnect();
    await leave();
    const hellosBefore = stub.hellos.length;
    const waiting = calledInTest(t, 'wait_for_game', { interval: 0.25 });
    await until(() => stub.hellos.slice(hellosBefore).filter((hello) => hello.token === null).length >= 2, t);
    await fs.writeFile(tokenFile, `${token}\n`);

    const result = payload(await waiting);
    assert.equal(result.success, true, `${state}: ${result.message}`);
    assert.equal(stub.hellos.at(-1).token, token, state);
  }
});

test('launch_game\'s readiness poll waits out a token refusal', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { stub, token } = await launcherPlacesGame(t);
  const next = tokenOf('the token the game wrote before the launcher copied it');
  await control('endpoint-token-late', `${next}\n`);
  t.after(async () => {
    await control('endpoint-token-copy', '');
    await until(() => exists('endpoint-token-copied'), 20000).catch(() => {});
  });
  stub.hello = (params) => (params.token === next ? 'accept' : 'refuse');

  const launching = calledInTest(t, 'launch_game');
  await until(() => stub.hellos.some((hello) => hello.token === token), t);
  await control('endpoint-token-copy', '');

  const launched = payload(await launching);
  assert.equal(launched.success, true, launched.message);
  assert.equal(stub.hellos.at(-1).token, next);
});

test('wait_for_game whose token copy never lands ends at its deadline in the launcher\'s token wording', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { stub, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  stub.hello = 'refuse';
  await resolveTarget();

  const started = Date.now();
  const result = JSON.parse((await call('wait_for_game', { timeout: 1.5, interval: 0.25 })).content[0].text);
  assert.ok(Date.now() - started >= 1400, `the wait ended after ${Date.now() - started}ms`);
  assert.equal(result.success, false);
  assert.equal(result.state, 'handshake-refused');
  assert.ok(result.attempts > 1, `${result.attempts} attempts`);
  assert.match(placedWording(result.message), new RegExp(`^The Unity Inspector Mod refused the token in ${escaped(tokenFile)}\\. Invalid token ` +
    `The configured launcher copies the game's new token into tokenFile ${escaped(tokenFile)} within 2s of a change, and the next ` +
    `command reads it again: ${escaped(hold('reads up'))}\\. The token was still refused after [\\d.]+s \\(${result.attempts} attempts\\)\\.$`));
});

test('a local instance and a declared remote still end the wait at the first token refusal', { timeout: 30000, skip: !isLinux }, async (t) => {
  const stub = await startStubServer((request, socket) => reply(socket, request.id, {}));
  t.after(() => stub.close());
  stub.hello = 'refuse';
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(path.join(instanceDir, 'port'), String(stub.port));
  setProcReader(fakeProcReader({ 900: { comm: LINUX_GAME_COMM, cwd: path.join(instanceDir, 'work'), startTicks: 100 } }));
  await resolveTarget();

  const local = JSON.parse((await calledInTest(t, 'wait_for_game', { interval: 0.05 })).content[0].text);
  assert.equal(local.state, 'handshake-refused', local.message);
  assert.equal(local.attempts, 1);

  const tokenFile = path.join(root, 'tokens', 'declared.token');
  await fs.mkdir(path.dirname(tokenFile), { recursive: true });
  await fs.writeFile(tokenFile, `${tokenOf('declared')}\n`);
  assert.equal(payload(await calledInTest(t, 'launch_game', { remote: { host: '127.0.0.1', port: stub.port, tokenFile } })).state, 'handshake-refused');
  const declared = JSON.parse((await calledInTest(t, 'wait_for_game', { interval: 0.05 })).content[0].text);
  assert.equal(declared.state, 'handshake-refused', declared.message);
  assert.equal(declared.attempts, 1);
});

test('a token file missing or malformed is worded for the launcher\'s copy, never the token file setting',{ timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const { stub, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  stub.hello = 'refuse';
  await resolveTarget();

  await fs.rm(tokenFile);
  assert.equal(placedWording(errorText(await call('list_campaigns'))), `Error: There is no token file at ${tokenFile} yet: the ` +
    `configured launcher copies the token of instance ${SESSION}'s game there before it writes the endpoint record, and again ` +
    `within 2s of each change. ${hold('reads up').replace(/^t/, 'T')}.`);

  await fs.writeFile(tokenFile, 'not a token\n');
  assert.match(placedWording(errorText(await call('list_campaigns'))), new RegExp(`^Error: ${escaped(tokenFile)} holds no inspector token: ` +
    `.* so the connection was refused\\. The configured launcher copies the game's new token into tokenFile ${escaped(tokenFile)} within 2s`));
  onlyWatcherStats(calls);
});

test('a connect that fails, and a close during the hello, name the launcher and quote the record', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const { stub, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();

  stub.hello = 'close';
  assert.equal(placedWording(errorText(await call('list_campaigns'))), `Error: The connection to instance ${SESSION}'s game at ` +
    `127.0.0.1:${stub.port} was closed before its handshake was answered: ${hold('reads up')}.`);

  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: 1, tokenFile, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  invalidateGameProcessScan();
  assert.equal(placedWording(errorText(await call('list_campaigns'))), `Error: Could not connect to instance ${SESSION}'s game at ` +
    `127.0.0.1:1 (ECONNREFUSED): ${hold('reads lost (the link dropped)')}.`);
  onlyWatcherStats(calls);
});

// The game ends while the call runs on: what the next connect of the same call says comes from the record as it stands then
async function recordChangedBetweenSteps(t, change) {
  const { reader } = watcherReader();
  setProcReader(reader);
  let changed = false;
  let readAtChange = null;
  const { stub } = await placedGame(t, async (request, socket) => {
    if (request.method !== 'list_campaigns' || changed) return reply(socket, request.id, {});
    changed = true;
    await change();
    readAtChange = sessionInstance().placed?.state ?? null;
    reply(socket, request.id, {});
    await stub.close();
  }, { port: await refusedPort() });
  await resolveTarget();
  const script = path.join(root, 'record-changed-between-steps.json');
  await fs.writeFile(script, JSON.stringify({
    name: 'record changed between steps',
    steps: [
      { command: 'list_campaigns', expect: { success: false }, until: { timeout: 30, interval: 0.2 } },
      { command: 'list_campaigns' },
    ],
    cleanup: [{ command: 'list_campaigns' }],
  }));
  const run = payload(await calledInTest(t, 'run_test_script', { script }));
  assert.equal(readAtChange, 'up', 'the record was read again after the change, so its wording was never stale');
  assert.equal(run.passed, false);
  assert.deepEqual(run.results.map((step) => step.step), [2], 'only the second step failed');
  return { run, stub };
}

test('a connect failing after the record went, between two steps of one run, is the local not-running wording and the game gone', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { run } = await recordChangedBetweenSteps(t, () => removeEndpointRecord(instanceDir));
  assert.equal(run.results[0].preview, 'Game is not running. Use launch_game to start it.');
  assert.doesNotMatch(JSON.stringify(run), /endpoint record reads/);
  assert.equal(run.cleanupSkipped, 'The game is gone (Game is not running. Use launch_game to start it.), so no cleanup step ran');
});

test('a reconnect after the record went, between two steps of one run, stays on the host the record last named', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const stub = await startStubBesideLoopback(async (request, socket) => {
    if (request.method !== 'list_bros') return reply(socket, request.id, {});
    await removeEndpointRecord(instanceDir);
    stub.dropConnections();
  });
  t.after(() => stub.close());
  await control('endpoint-watch', WATCH);
  await control('endpoint-host', '127.0.0.2');
  await control('endpoint-port', String(stub.port));
  await control('endpoint-token', `${tokenOf(`beside-${Math.random()}`)}\n`);
  assert.equal(payload(await calledInTest(t, 'launch_game')).success, true);
  assert.equal(unityClient.pointedHost, '127.0.0.2');
  const script = path.join(root, 'record-gone-between-steps.json');
  await fs.writeFile(script, JSON.stringify({
    name: 'record gone between steps',
    steps: [{ command: 'list_bros', expect: { success: false } }, { command: 'list_campaigns' }],
  }));

  const run = payload(await calledInTest(t, 'run_test_script', { script }));
  assert.equal(run.failedSteps, 0, JSON.stringify(run.results));
  assert.deepEqual(stub.lines.filter((line) => line.method !== 'execute_code').map((line) => line.method).slice(-2), ['list_bros', 'list_campaigns']);
  assert.ok(stub.connectionCount >= 2, 'the second step reused the dropped connection');
});

test('a connect failing after the record turned lost, between two steps of one run, quotes lost and its reason', { timeout: 60000, skip: !isLinux }, async (t) => {
  let address = null;
  const { run, stub } = await recordChangedBetweenSteps(t, async () => {
    address = { host: '127.0.0.1', port: sessionInstance().placed.port, tokenFile: sessionInstance().placed.tokenFile };
    await writeEndpointRecord(instanceDir, { ...address, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  });
  assert.equal(placedWording(run.results[0].preview), `Could not connect to instance ${SESSION}'s game at 127.0.0.1:${stub.port} ` +
    `(ECONNREFUSED): ${hold('reads lost (the link dropped)')}.`);
});

test('a connect that times out after the record changed, with no re-point between, is worded from the record as it stands', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const before = unityClient.connectTimeoutMs;
  unityClient.connectTimeoutMs = 300;
  t.after(() => { unityClient.connectTimeoutMs = before; });
  // A connect to this address never completes, whatever the network does with it
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    return args[1] === '192.0.2.1' ? this : connect.apply(this, args);
  };
  t.after(() => { net.Socket.prototype.connect = connect; });
  const address = { host: '192.0.2.1', port: 9123, tokenFile: path.join(root, 'tokens', `${SESSION}.token`) };
  await writeEndpointRecord(instanceDir, { ...address, watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  await resolveTarget();

  await writeEndpointRecord(instanceDir, { ...address, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}), (err) => {
    assert.equal(err.message, `Timed out connecting to Unity Inspector at 192.0.2.1:9123 after 300ms. ` +
      `${hold('reads lost (the link dropped)').replace(/^t/, 'T')}.`);
    return true;
  });

  await removeEndpointRecord(instanceDir);
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}), (err) => {
    assert.equal(err.message, 'Timed out connecting to Unity Inspector at 192.0.2.1:9123 after 300ms');
    return true;
  });
});

test('a token refused after the record changed, with no re-point between, is worded from the record as it stands', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const { stub, tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  stub.hello = 'refuse';
  await resolveTarget();

  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: stub.port, tokenFile, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}), (err) => {
    assert.equal(placedWording(err.message), `The Unity Inspector Mod refused the token in ${tokenFile}. Invalid token The configured ` +
      `launcher copies the game's new token into tokenFile ${tokenFile} within 2s of a change, and the next command reads it ` +
      `again: ${hold('reads lost (the link dropped)')}.`);
    return true;
  });

  // With the record gone the instance is a local one, whose token is in its own data folder
  await removeEndpointRecord(instanceDir);
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}), (err) => {
    assert.equal(err.message, `Found no unity-inspector-${stub.port}.token in ${sessionInstance().unityDataDir}. ` +
      'The Unity Inspector Mod writes it when its server starts.');
    return true;
  });
  assert.equal(stub.hellos.at(-1).token, null);
});

test('a vanilla game\'s record that changed with no re-point between is quoted as it stands, and once gone no record is named', { timeout: 30000, skip: !isLinux }, async () => {
  const { reader } = watcherReader();
  setProcReader(reader);
  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  await resolveTarget();

  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'lost', reason: 'the link dropped' });
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}), new RegExp(`^Error: The game of instance ${SESSION} ` +
    `was launched without mods \\(vanilla\\).* to drive it\\. ${escaped(hold('reads lost (the link dropped)').replace(/^t/, 'T'))}\\.$`));

  await removeEndpointRecord(instanceDir);
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}), new RegExp(`^Error: No inspector port is known for ` +
    `instance ${SESSION} yet — the launcher has written neither a port file nor an endpoint record for it`));
});

test('a record that turns lost in the settle after a close is quoted, with no crash wording', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  let closedAt = null;
  const { tokenFile, stub } = await placedGame(t, (request, socket) => {
    closedAt = calls.length;
    socket.destroy();
  });
  await resolveTarget();

  const command = commandInTest(t, 15000);
  await until(() => closedAt !== null, t, command);
  await until(() => statsAfter(calls, closedAt) >= 2, t, command);
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: stub.port, tokenFile, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  await assert.rejects(command, (err) => {
    assert.equal(placedWording(err.message), `The connection to instance ${SESSION}'s game was closed while the command ran, so ` +
      `the command may have run: ${hold('reads lost (the link dropped)')}. Check the game before repeating it.`);
    return true;
  });
  onlyWatcherStats(calls);
});

test('a close on a record that already reads lost is answered at once, not after the settle', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const { tokenFile, stub } = await placedGame(t, (request, socket) => socket.destroy());
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: stub.port, tokenFile, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  invalidateGameProcessScan();
  await resolveTarget();
  await unityClient.connect();

  const started = Date.now();
  await assert.rejects(unityClient.sendCommand('list_campaigns', {}, 15000), (err) => {
    assert.equal(placedWording(err.message), `The connection to instance ${SESSION}'s game was closed while the command ran, so ` +
      `the command may have run: ${hold('reads lost (the link dropped)')}. Check the game before repeating it.`);
    return true;
  });
  // The settle is 6s, so an answer inside half of it was never held for it
  assert.ok(Date.now() - started < 3000, `a lost record's close was answered after ${Date.now() - started}ms`);
  onlyWatcherStats(calls);
});

test('wait_for_game and a plain launch on a record whose inspector does not answer name the launcher and quote the record',{ timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const tokenFile = path.join(root, 'tokens', `${SESSION}.token`);
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: 1, tokenFile, watch: WATCH, state: 'lost', reason: 'the link dropped' });
  invalidateGameProcessScan();
  await resolveTarget();

  const lost = JSON.parse((await call('wait_for_game', { timeout: 0 })).content[0].text);
  assert.equal(lost.state, 'unknown');
  assert.match(placedWording(lost.message), new RegExp(`^Could not connect to port 1 after [\\d.]+s \\(1 attempts\\): ${escaped(hold('reads lost (the link dropped)'))}\\.$`));

  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: 1, tokenFile, watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  const refused = JSON.parse((await call('wait_for_game', { timeout: 0 })).content[0].text);
  assert.equal(refused.state, 'connection-refused');
  assert.match(placedWording(refused.message), new RegExp(`: ${escaped(hold('reads up'))}\\.$`));

  const launched = payload(await calledInTest(t, 'launch_game'));
  assert.equal(launched.success, false);
  assert.equal(launched.alreadyRunning, true);
  assert.equal(placedWording(launched.message), `The game of instance ${SESSION} is running on another machine, but its Unity ` +
    `Inspector Mod did not answer: ${hold('reads up')}. Use restart: true to stop and relaunch.`);
  assert.deepEqual(await verbs(), [], 'a launch went to the launcher beside a running game');
  onlyWatcherStats(calls);
});

test('a record that cannot be used, and a vanilla game\'s record gone lost, name the record in every reply', { timeout: 30000, skip: !isLinux }, async () => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  await writeEndpointRecord(instanceDir, '{"watch":');
  invalidateGameProcessScan();
  await resolveTarget();
  assert.equal(placedWording(errorText(await call('list_campaigns'))), `Error: Instance ${SESSION} has no address to connect to: ` +
    `${hold(`at ${endpointFile} cannot be used: it is not JSON`)}.`);

  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'lost', reason: 'the link dropped' });
  invalidateGameProcessScan();
  const text = placedWording(errorText(await call('list_campaigns')));
  assert.match(text, new RegExp(`^Error: The game of instance ${SESSION} was launched without mods \\(vanilla\\).* to drive it\\. ` +
    `${escaped(hold('reads lost (the link dropped)').replace(/^t/, 'T'))}\\.$`));
  onlyWatcherStats(calls);
});

test('a vanilla launch whose record reads lost confirms no start, quoting the record rather than process detection', { timeout: 30000, skip: !isLinux }, async (t) => {
  await control('endpoint-watch', WATCH);
  await control('endpoint-state', 'lost');
  await control('endpoint-reason', 'the game did not report in');
  configureLaunchTiming({ startConfirmMs: 600 });
  const result = payload(await calledInTest(t, 'launch_game', { vanilla: true }));

  assert.equal(result.vanilla, true);
  assert.ok(placedWording(result.message).endsWith(` Whether its game is running could not be checked: ${hold('reads lost (the game did not report in)')}.`), result.message);
  assert.doesNotMatch(result.message, /Process detection is unavailable/);
});

// The launcher's copies of the game's logs, where it puts them once the game has ended
const copiedPlayerLog = path.join(instanceDir, 'home', 'unity3d', 'Free Lives', 'Broforce', 'Player.log');

test('read_log reads the mirror keyed by the record\'s address, starts again at a new address, and reads the copied logs once the record is gone', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const first = fakeRemoteFs();
  first.write(first.playerLog, 'one\ntwo\n');
  const { stub, tokenFile } = await placedGame(t, remoteFsHandler(first));
  await resolveTarget();
  const mirror = logMirrorPaths(`127.0.0.1:${stub.port}`);

  const tail = payload(await call('read_log'));
  assert.deepEqual([tail.path, tail.content], [mirror.player, 'one\ntwo']);
  assert.equal(tail.stale, undefined);
  assert.equal(payload(await call('read_log', { onlyNew: true })).isBaseline, true);
  first.append(first.playerLog, 'three\n');
  const more = payload(await call('read_log', { onlyNew: true }));
  assert.deepEqual([more.isBaseline, more.content], [false, 'three']);
  assert.equal(first.callsOf('logSync').length, 3);

  // The launcher reopened the connection on another port: a mirror of its own, from a new baseline
  const second = fakeRemoteFs();
  second.write(second.playerLog, 'moved\n');
  const moved = await startStubServer(remoteFsHandler(second));
  t.after(() => moved.close());
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: moved.port, tokenFile, watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  const again = payload(await call('read_log', { onlyNew: true }));
  assert.deepEqual([again.path, again.isBaseline, again.content], [logMirrorPaths(`127.0.0.1:${moved.port}`).player, true, 'moved']);
  onlyWatcherStats(calls);

  // The launcher removed the record, and its copies of the logs fill in within a minute after
  await fs.mkdir(path.dirname(copiedPlayerLog), { recursive: true });
  await fs.writeFile(copiedPlayerLog, 'copied at the end\n');
  await removeEndpointRecord(instanceDir);
  invalidateGameProcessScan();
  const copied = payload(await call('read_log'));
  assert.deepEqual([copied.path, copied.content], [copiedPlayerLog, 'copied at the end']);
  assert.equal(second.callsOf('logSync').length, 1, 'a game whose record is gone was synced');
});

const mirrorFiles = (mirror) => Promise.all([mirror.player, mirror.umm].map((file) => fs.access(file).then(() => true, () => false)));

test('after a relaunch on the same address with a new token, the launch reply\'s and game_state\'s log paths hold none of the previous game\'s logs', { timeout: 60000, skip: !isLinux }, async (t) => {
  setKillSignaler(recordingKill());
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, 'first game\n');
  remote.write(remote.ummLog, '[UMM] first game\n');
  const stub = await startStubServer(remoteFsHandler(remote), { hello: remote.hello });
  t.after(() => stub.close());
  await control('endpoint-watch', WATCH);
  await control('endpoint-port', String(stub.port));
  await control('endpoint-token', `${remote.token}\n`);
  const mirror = logMirrorPaths(`127.0.0.1:${stub.port}`);
  assert.equal(payload(await calledInTest(t, 'launch_game')).success, true);
  assert.equal(payload(await call('read_log')).content, 'first game');

  // The same game: its mirror stays at the paths every reply gives
  const running = payload(await calledInTest(t, 'launch_game'));
  assert.deepEqual([running.alreadyRunning, running.logs], [true, mirror]);
  assert.deepEqual(payload(await call('game_state', { detail: true })).logs, mirror);
  assert.deepEqual(await mirrorFiles(mirror), [true, true], 'the running game\'s mirror was removed');

  await control('endpoint-token', `${remote.relaunch()}\n`);
  stub.dropConnections();
  await until(() => !unityClient.isConnected(), t);
  remote.write(remote.playerLog, 'second game\n');
  remote.write(remote.ummLog, '[UMM] second game\n');
  const restarted = payload(await calledInTest(t, 'launch_game', { restart: true }));
  assert.equal(restarted.success, true, restarted.message);
  assert.deepEqual(restarted.logs, mirror);
  assert.deepEqual(await mirrorFiles(mirror), [false, false], 'the launch reply named the previous game\'s logs');
  assert.deepEqual(payload(await call('game_state', { detail: true })).logs, mirror);
  assert.deepEqual(await mirrorFiles(mirror), [false, false], 'game_state named the previous game\'s logs');
  assert.equal(payload(await call('read_log')).content, 'second game');
  assert.equal(await fs.readFile(mirror.umm, 'utf8'), '[UMM] second game\n');
});

test('an instance\'s changed endpoint removes its earlier endpoint\'s mirror and leaves a declared remote\'s', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const first = fakeRemoteFs();
  first.write(first.playerLog, 'first\n');
  const { stub, tokenFile } = await placedGame(t, remoteFsHandler(first));
  await resolveTarget();
  assert.equal(payload(await call('read_log')).content, 'first');
  const firstMirror = logMirrorPaths(`127.0.0.1:${stub.port}`);

  const declared = fakeRemoteFs();
  declared.write(declared.playerLog, 'declared\n');
  const declaredStub = await startStubServer(remoteFsHandler(declared));
  t.after(() => declaredStub.close());
  const declaredToken = path.join(root, 'tokens', 'declared.token');
  await fs.writeFile(declaredToken, `${tokenOf('declared')}\n`);
  assert.equal(payload(await calledInTest(t, 'launch_game', { remote: { host: '127.0.0.1', port: declaredStub.port, tokenFile: declaredToken } })).success, true);
  assert.equal(payload(await call('read_log')).content, 'declared');
  await setTarget('instance');

  const second = fakeRemoteFs();
  second.write(second.playerLog, 'moved\n');
  const moved = await startStubServer(remoteFsHandler(second));
  t.after(() => moved.close());
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: moved.port, tokenFile, watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  assert.equal(payload(await call('read_log')).content, 'moved');
  await until(async () => !(await fs.access(path.dirname(firstMirror.player)).then(() => true, () => false)), t);
  assert.equal(await fs.readFile(logMirrorPaths(`127.0.0.1:${declaredStub.port}`).player, 'utf8'), 'declared\n');
});

test('a run_test_script whose record moves mid-run follows it for its steps, cleanup and log refresh, and names the moved address in a failure', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, 'before the run\n');
  let moveTo = null;
  // The launcher reopens a dropped forward on another port and rewrites the record before the step's next command
  const forward = (port) => remoteFsHandler(remote, {
    list_bros: async (request, socket) => {
      if (moveTo === null) return reply(socket, request.id, { on: port });
      await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: moveTo, tokenFile, watch: WATCH, state: 'up' });
      moveTo = null;
      reply(socket, request.id, { on: port });
      socket.destroy();
    },
    list_campaigns: (request, socket) => {
      remote.append(remote.playerLog, '[Runner] Exception: logged after the move\n');
      reply(socket, request.id, { on: port });
    },
  });
  const second = await startStubServer((request, socket) => forward('second')(request, socket));
  t.after(() => second.close());
  const { stub: first, tokenFile } = await placedGame(t, (request, socket) => forward('first')(request, socket));
  await resolveTarget();
  const script = path.join(root, 'moved-mid-run.json');
  await fs.writeFile(script, JSON.stringify({
    name: 'moved mid-run',
    steps: [{ command: 'list_bros', expect: { contains: ['"on": "second"'] }, until: { timeout: 30, interval: 0.2 } }, { command: 'list_campaigns' }],
    cleanup: [{ command: 'list_campaigns' }],
  }));

  moveTo = second.port;
  const run = payload(await calledInTest(t, 'run_test_script', { script }));
  assert.equal(run.passed, true, JSON.stringify(run));
  const gameCommands = (stub) => stub.lines.filter((line) => line.method !== 'execute_code' && !isReaderRead(line)).map((line) => line.method);
  assert.deepEqual(gameCommands(first), ['list_bros'], 'a command after the move went to the address the record no longer names');
  assert.deepEqual(gameCommands(second), ['list_bros', 'list_campaigns', 'list_campaigns']);
  assert.ok(second.lines.some(isReaderRead), 'the log refresh after the run went to the old address');
  assert.equal(run.logs.error, undefined, JSON.stringify(run.logs));
  assert.equal(run.logs.summary.lines, 2, JSON.stringify(run.logs));

  // The next call keys the mirror on the moved address and removes the earlier one
  assert.match(payload(await call('read_log', { lines: 1 })).content, /logged after the move/);
  const firstMirror = path.dirname(logMirrorPaths(`127.0.0.1:${first.port}`).player);
  await until(async () => !(await fs.access(firstMirror).then(() => true, () => false)), t);

  const deadPort = await refusedPort();
  const toDead = path.join(root, 'moved-to-dead.json');
  await fs.writeFile(toDead, JSON.stringify({
    name: 'moved to a dead address mid-run',
    steps: [{ command: 'list_bros', expect: { success: false }, until: { timeout: 30, interval: 0.2 } }, { command: 'list_campaigns' }],
  }));
  moveTo = deadPort;
  const failed = payload(await calledInTest(t, 'run_test_script', { script: toDead }));
  assert.equal(failed.passed, false);
  assert.match(failed.results.find((step) => step.step === 2).preview, new RegExp(`^Could not connect to instance ${SESSION}'s game at 127\\.0\\.0\\.1:${deadPort} \\(ECONNREFUSED\\): ` +
    `the configured launcher holds instance ${SESSION}'s connection to its game on another machine, and its endpoint record reads up\\.`));
});

test('read_log whose sync reaches a moved address reads the mirror of that address', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const before = fakeRemoteFs();
  before.write(before.playerLog, 'at the first address\n');
  const after = fakeRemoteFs();
  after.write(after.playerLog, 'at the moved address\n');
  const moved = await startStubServer(remoteFsHandler(after));
  t.after(() => moved.close());
  const { stub, tokenFile } = await placedGame(t, remoteFsHandler(before));
  await resolveTarget();
  assert.equal(payload(await call('read_log')).content, 'at the first address');

  // The record moves while the call still holds the address it read at its start, so only its connect sees the move
  stub.dropConnections();
  await until(() => !unityClient.isConnected(), t);
  await readEndpointRecord(sessionInstance());
  await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: moved.port, tokenFile, watch: WATCH, state: 'up' });
  assert.equal(payload(await call('read_log')).content, 'at the moved address');
});

test('read_log whose sync finds the record gone reads the instance\'s own log paths', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, 'on the other machine\n');
  const { stub } = await placedGame(t, remoteFsHandler(remote));
  await resolveTarget();
  assert.equal(payload(await call('read_log')).content, 'on the other machine');

  // The record goes while the call still holds the address it read at its start, so only its connect sees it gone
  stub.dropConnections();
  await until(() => !unityClient.isConnected(), t);
  await readEndpointRecord(sessionInstance());
  await removeEndpointRecord(instanceDir);
  assert.match(errorText(await call('read_log')), new RegExp(`^Error: No log file for instance ${SESSION} yet`));
});

test('game_state whose token read sees the record go names the instance\'s own log paths', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const { tokenFile } = await placedGame(t, (request, socket) => reply(socket, request.id, {}));
  await resolveTarget();
  let armed = true;
  const realStat = fs.stat;
  // Another call rereads the record while the log paths' token read is under way
  t.mock.method(fs, 'stat', async (file, ...rest) => {
    if (armed && file === tokenFile && new Error().stack.includes('unsyncedMirrorPaths')) {
      armed = false;
      await removeEndpointRecord(instanceDir);
      invalidateGameProcessScan();
      await readEndpointRecord(sessionInstance());
    }
    return realStat(file, ...rest);
  });

  const state = payload(await call('game_state', { detail: true }));
  assert.equal(armed, false, 'the log paths never read the token file');
  const config = sessionInstance();
  assert.deepEqual(state.logs, { umm: config.ummLog, player: config.playerLog });
});

test('a run_test_script whose record moves mid-run keeps its mirror through a read_log of the moved address, which removes the earlier one after the run', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, '[Runner] Exception: logged before the run\n');
  let moveTo = null;
  let released = false;
  const forward = (port) => remoteFsHandler(remote, {
    list_bros: async (request, socket) => {
      if (moveTo === null) return reply(socket, request.id, { on: port });
      await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: moveTo, tokenFile, watch: WATCH, state: 'up' });
      moveTo = null;
      reply(socket, request.id, { on: port });
      socket.destroy();
    },
    list_campaigns: (request, socket) => reply(socket, request.id, { released }),
    list_enemies: (request, socket) => {
      remote.append(remote.playerLog, '[Runner] Exception: logged after the move\n');
      reply(socket, request.id, { on: port });
    },
  });
  const second = await startStubServer((request, socket) => forward('second')(request, socket));
  t.after(() => second.close());
  const { stub: first, tokenFile } = await placedGame(t, (request, socket) => forward('first')(request, socket));
  await resolveTarget();
  const script = path.join(root, 'moved-mid-run-read.json');
  await fs.writeFile(script, JSON.stringify({
    name: 'moved mid-run, read meanwhile',
    steps: [
      { command: 'list_bros', expect: { contains: ['"on": "second"'] }, until: { timeout: 30, interval: 0.2 } },
      { command: 'game_state' },
      { command: 'list_campaigns', expect: { contains: ['"released": true'] }, until: { timeout: 30, interval: 0.2 } },
      { command: 'list_enemies' },
    ],
  }));

  moveTo = second.port;
  const running = calledInTest(t, 'run_test_script', { script });
  await until(() => second.lines.some((line) => line.method === 'list_campaigns'), t, running);
  // A read_log while the run waits syncs the moved address, the one every new call reads
  assert.match(payload(await call('read_log', { lines: 1 })).content, /logged before the run/);
  const firstMirror = path.dirname(logMirrorPaths(`127.0.0.1:${first.port}`).player);
  released = true;
  const run = payload(await running);
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.equal(run.logs.error, undefined, JSON.stringify(run.logs));
  assert.equal(run.logs.player.rotated, undefined, `the run's delta started its mirror over: ${JSON.stringify(run.logs)}`);
  assert.equal(run.logs.summary.lines, 1, JSON.stringify(run.logs));
  await until(async () => !(await fs.access(firstMirror).then(() => true, () => false)), t);
});

test('a run_test_script on an unmoved record keeps its mirror, so an onlyNew read from before the run reads on from its position', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, `${GUARD_PADDING}before the run\n`);
  const { stub } = await placedGame(t, remoteFsHandler(remote, {
    list_campaigns: (request, socket) => {
      remote.append(remote.playerLog, '[Runner] logged by the run\n');
      reply(socket, request.id, {});
    },
  }));
  await resolveTarget();
  const script = path.join(root, 'unmoved-run.json');
  await fs.writeFile(script, JSON.stringify({ name: 'unmoved', steps: [{ command: 'list_campaigns' }] }));
  const mirror = path.dirname(logMirrorPaths(`127.0.0.1:${stub.port}`).player);

  assert.equal(payload(await call('read_log', { onlyNew: true })).isBaseline, true);
  assert.equal(payload(await calledInTest(t, 'run_test_script', { script })).passed, true);
  assert.equal(await fs.access(mirror).then(() => true, () => false), true, 'the run removed the mirror of the address it ran on');
  const after = payload(await call('read_log', { onlyNew: true }));
  assert.deepEqual([after.isBaseline, after.content], [false, '[Runner] logged by the run']);
  assert.ok(lastSyncAppended(remote), 'the read after the run fetched the whole log again');
});

test('read_log on a vanilla game\'s record says only its player log may arrive, and on one that cannot be used names both logs', { timeout: 30000, skip: !isLinux }, async () => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  await resolveTarget();
  const config = sessionInstance();

  assert.equal(errorText(await call('read_log')), `Error: The game of instance ${SESSION} runs on another machine without mods, ` +
    `so no inspector there can send its logs. Its player log, when its game writes one, arrives here within about a minute after it ends, ` +
    `at ${config.playerLog}.`);

  await writeEndpointRecord(instanceDir, '{"watch":');
  invalidateGameProcessScan();
  assert.equal(errorText(await call('read_log')), `Error: The game of instance ${SESSION} runs on another machine, and its endpoint ` +
    `record at ${endpointFile} cannot be used (it is not JSON), so its logs cannot be read there. The logs its game wrote arrive here within about a minute after it ends, ` +
    `at ${config.playerLog} and ${config.ummLog}.`);
  onlyWatcherStats(calls);
});

test('read_log once the record is gone and the logs are not copied yet says they arrive within about a minute after the game ends', { timeout: 30000, skip: !isLinux }, async () => {
  const { reader } = watcherReader();
  setProcReader(reader);
  await writeEndpointRecord(instanceDir, { watch: WATCH, state: 'up' });
  invalidateGameProcessScan();
  await resolveTarget();
  const config = sessionInstance();
  await removeEndpointRecord(instanceDir);
  invalidateGameProcessScan();

  const text = errorText(await call('read_log'));
  assert.match(text, new RegExp(`No log file for instance ${SESSION} yet`));
  assert.ok(text.includes(config.playerLog) && text.includes(config.ummLog), text);
  assert.ok(text.endsWith("Each appears only once the instance's game writes it, Unity Mod Manager's log only in a game with mods; " +
    'for a game on another machine those its game wrote arrive within about a minute after it ends.'), text);
});

test('a run_test_script whose record goes mid-run says its lines were not fetched, naming where its logs arrive, and carries the crash log from launch.log', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs();
  remote.write(remote.playerLog, 'before the run\n');
  const launchLog = path.join(instanceDir, 'launch.log');
  let released = false;
  let removedAt = null;
  const { stub } = await placedGame(t, remoteFsHandler(remote, {
    list_bros: (request, socket) => reply(socket, request.id, { released }),
    list_campaigns: async (request, socket) => {
      // The game ends under the command: the launcher appends its output and removes the record
      await fs.appendFile(launchLog, '[2026-01-02 03:04:05] watch: the game ended\nCaught fatal signal - signo:11\n');
      removedAt = calls.length;
      await removeEndpointRecord(instanceDir);
      socket.destroy();
    },
  }));
  await resolveTarget();
  await fs.writeFile(launchLog, '[2026-01-02 03:04:05] launch: ready on another machine\n');
  const script = path.join(root, 'gone-mid-run.json');
  await fs.writeFile(script, JSON.stringify({
    name: 'gone mid-run',
    steps: [
      { command: 'list_bros', expect: { contains: ['"released": true'] }, until: { timeout: 30, interval: 0.2 } },
      { command: 'list_campaigns' },
    ],
    cleanup: [{ command: 'list_bros' }],
  }));

  const running = calledInTest(t, 'run_test_script', { script });
  await until(() => stub.lines.some((line) => line.method === 'list_bros'), t);
  // A step's marker is synced by a read_log during the run, and the game writes more before it ends
  remote.append(remote.playerLog, '[Runner] Exception: synced during the run\n');
  assert.equal(payload(await call('read_log', { lines: 1 })).content, '[Runner] Exception: synced during the run');
  remote.append(remote.playerLog, '[Runner] Exception: written after the last sync\n');
  released = true;
  const run = payload(await running);
  const config = sessionInstance();

  assert.equal(run.passed, false);
  assert.match(run.cleanupSkipped, /^The game is gone \(Connection closed — game likely crashed\)/);
  // No sync after the steps reached the game, so a delta from the mirror would read as a run that logged nothing
  assert.equal(run.logs.error, `The game of instance ${SESSION} ended before its logs were synced after the run, so the run's lines ` +
    `were not fetched: the logs its game wrote arrive here within about a minute after it ends, at ${config.playerLog} and ${config.ummLog}`);
  assert.equal(run.logs.summary, undefined, JSON.stringify(run.logs));
  assert.deepEqual(run.logs.crashLog, { path: launchLog, lines: ['Caught fatal signal - signo:11'] });
  onlyWatcherStats(calls.slice(0, removedAt));
});

test('a screenshot of a game on another machine is pulled here, its reply naming the game\'s own path', { timeout: 30000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs();
  const gamePath = '/game/home/Broforce/Mods/Unity Inspector Mod/Screenshots/screenshot_placed.png';
  remote.write(gamePath, 'the game\'s own bytes');
  await placedGame(t, remoteFsHandler(remote, {
    take_screenshot: (request, socket) => reply(socket, request.id, { success: true, path: gamePath }),
  }));
  await resolveTarget();

  const shot = payload(await call('take_screenshot'));
  assert.equal(shot.gamePath, gamePath);
  assert.notEqual(shot.path, gamePath);
  assert.equal(await fs.readFile(shot.path, 'utf8'), 'the game\'s own bytes');
  onlyWatcherStats(calls);
});

const CAPTURE_STATES = [{ name: 'idle', step: { field: 'frame', values: [0] }, expect: { sheet: 'main', row: 1, cols: [0, 0] } }];
const LIVE_LEVEL = {
  scene: 'Test Evan2', isInGame: true, levelFinished: false, pauseState: 'UnPaused', levelIndex: 0, timeScale: 1,
  players: [{ playerIndex: 0, broName: 'Rambo(Clone) [local]', className: 'Rambro', isAlive: true, state: 'alive', piloting: null }],
};

test('capture_animations on a game on another machine takes no gameOut, sweeps in the game\'s own folder, and ends game-gone when the record goes', { timeout: 60000, skip: !isLinux }, async (t) => {
  const { reader, calls } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs({ temporaryCachePath: path.join(root, 'game-cache') });
  remote.write(remote.playerLog, 'before the sweep\n');
  let script = null;
  let removedAt = null;
  const { stub } = await placedGame(t, remoteFsHandler(remote, {
    // The claim, the lease and the release: the slot is free, and each hold is this run's
    execute_code: (request, socket) => answerProbe(request, socket) || reply(socket, request.id, {
      success: true, resultSet: true, result: request.params.code.includes('if (held == null)') ? null : true,
    }),
    game_state: LIVE_LEVEL,
    execute_script: (request, socket) => {
      script = request.params.args;
      reply(socket, request.id, { success: true });
    },
  }));
  remote.hooks.sentinel = () => {
    // The game ends after the sweep's first look: the launcher removes the record
    if (remote.callsOf('sentinel').length === 1 && removedAt === null) {
      removedAt = calls.length;
      removeEndpointRecord(instanceDir);
    }
  };
  await resolveTarget();
  const out = path.join(root, 'capture-out');
  const states = path.join(root, 'capture-states.json');
  await fs.writeFile(states, JSON.stringify({ states: CAPTURE_STATES }));

  const sent = stub.lines.length;
  const refused = errorText(await call('capture_animations', { out, states, gameOut: '/game/out' }));
  assert.match(refused, new RegExp(`^Error: capture_animations takes no gameOut on the game of instance ${SESSION}: the sweep writes into a folder of its own in the game's temporary cache`));
  assert.equal(stub.lines.length, sent, 'a refused sweep reached the game');

  const swept = payload(await calledInTest(t, 'capture_animations', { out, states }));
  assert.equal(swept.status, 'game-gone', swept.message);
  assert.ok(script.outDir.startsWith(`${path.posix.join(root, 'game-cache')}/`), `the sweep wrote into ${script.outDir}, not the game's own folder`);
  assert.ok(remote.callsOf('logSync').length > 0, 'the sweep\'s log mark did not sync the mirror');
  onlyWatcherStats(calls.slice(0, removedAt));
});

test('a sweep whose record moves keeps the mirror it started with for its log mark and tail, through a game_state of the moved address', { timeout: sweepCeiling({ timeoutMs: 4000 }, 3, { remote: true }), skip: !isLinux }, async (t) => {
  const { reader } = watcherReader();
  setProcReader(reader);
  const remote = fakeRemoteFs({ temporaryCachePath: path.join(root, 'game-cache') });
  remote.write(remote.playerLog, `${GUARD_PADDING}[Script:animation-capture] a line from an earlier sweep\n`);
  let move = null;
  let sweep = null;
  const moveRecord = async () => {
    await writeEndpointRecord(instanceDir, { host: '127.0.0.1', port: move.to, tokenFile, watch: WATCH, state: 'up' });
    move = null;
  };
  // The launcher reopens a dropped forward on another port and rewrites the record before the sweep's next command
  const forward = remoteFsHandler(remote, {
    execute_code: async (request, socket) => {
      if (answerProbe(request, socket)) return;
      const claim = request.params.code.includes('if (held == null)');
      const moving = claim && move?.at === 'claim';
      if (moving) await moveRecord();
      reply(socket, request.id, { success: true, resultSet: true, result: claim ? null : true });
      if (moving) socket.end();
    },
    game_state: LIVE_LEVEL,
    execute_script: async (request, socket) => {
      remote.append(remote.playerLog, `[Script:animation-capture] swept on the ${sweep.label} sweep\n`);
      sweep.running = true;
      const moving = move?.at === 'script';
      if (moving) await moveRecord();
      reply(socket, request.id, { success: true });
      if (moving) socket.end();
    },
  });
  const second = await startStubServer(forward);
  t.after(() => second.close());
  const { stub: first, tokenFile } = await placedGame(t, forward);
  // A call of another client while the sweep polls, on the address the record now names
  remote.hooks.sentinel = () => {
    if (sweep.running && sweep.concurrent && !sweep.read) sweep.read = call('game_state');
  };
  await resolveTarget();
  const out = path.join(root, 'capture-moved-out');
  const states = path.join(root, 'capture-moved-states.json');
  await fs.writeFile(states, JSON.stringify({ states: CAPTURE_STATES }));
  const mirrorOf = (stub) => path.dirname(logMirrorPaths(`127.0.0.1:${stub.port}`).player);
  const gone = (folder) => until(async () => !(await fs.access(folder).then(() => true, () => false)), t);

  move = { at: 'claim', to: second.port };
  sweep = { label: 'first', concurrent: false };
  const moved = payload(await calledInTest(t, 'capture_animations', { out, states, timeout: 4 }));
  assert.equal(moved.status, 'timeout', moved.message);
  assert.match(moved.logTail, /swept on the first sweep/, moved.logTail);
  assert.doesNotMatch(moved.logTail, /an earlier sweep/, moved.logTail);
  assert.equal(payload(await call('read_log', { lines: 1 })).content, '[Script:animation-capture] swept on the first sweep');
  await gone(mirrorOf(first));

  remote.append(remote.playerLog, '[Script:animation-capture] a line from before the second sweep\n');
  move = { at: 'script', to: first.port };
  sweep = { label: 'second', concurrent: true };
  const later = payload(await calledInTest(t, 'capture_animations', { out, states, timeout: 4 }));
  assert.ok(sweep.read, 'no game_state ran during the sweep');
  payload(await sweep.read);
  assert.equal(later.status, 'timeout', later.message);
  assert.match(later.logTail, /swept on the second sweep/, later.logTail);
  assert.doesNotMatch(later.logTail, /before the second sweep|first sweep/, later.logTail);
  await gone(mirrorOf(second));

  assert.equal(payload(await call('read_log', { onlyNew: true })).isBaseline, true);
  sweep = { label: 'third', concurrent: false };
  assert.equal(payload(await calledInTest(t, 'capture_animations', { out, states, timeout: 4 })).status, 'timeout');
  assert.equal(await fs.access(mirrorOf(first)).then(() => true, () => false), true, 'the sweep removed the mirror of the address it ran on');
  const after = payload(await call('read_log', { onlyNew: true }));
  assert.deepEqual([after.isBaseline, after.content], [false, '[Script:animation-capture] swept on the third sweep']);
  assert.ok(lastSyncAppended(remote), 'the read after the sweep fetched the whole log again');
});
