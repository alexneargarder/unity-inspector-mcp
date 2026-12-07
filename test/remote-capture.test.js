import { NO_LISTENER_PORT, NO_TOKEN_FILE } from './support/session.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { recordingKill, recordingProcReader } from './support/fake-proc.js';
import { fakeRemoteFs, remoteFsHandler } from './support/remote-fs.js';
import { reply, startStubServer } from './support/stub-server.js';
import { answerProbe, sweepCeiling, teardownParts } from './support/capture-probe.js';
import { fakeSlot } from './support/claim-slot.js';
import { cancelAtEnd, until } from './support/until.js';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-capture-'));

const { handleToolCall, resetTargetResolution, setLaunchResolver, shutdownServer, unityClient } = await import('../index.js');
const { DEFAULT_TIMEOUT_MS, SCRIPT_NAME } = await import('../lib/animation-capture.js');
const { LINUX_GAME_COMM, setKillSignaler, setProcReader } = await import('../lib/game-process.js');

const LOCAL_GAME = { 4242: { comm: LINUX_GAME_COMM, cwd: '/home/player/Broforce', startTicks: 100 } };

test.after(async () => {
  unityClient.disconnect();
  setProcReader(null);
  setKillSignaler(null);
  setLaunchResolver();
  await fs.rm(scratch, { recursive: true, force: true });
});

beforeEach(() => {
  resetTargetResolution();
  unityClient.disconnect();
  setProcReader(recordingProcReader(LOCAL_GAME).reader);
  setKillSignaler(recordingKill());
  setLaunchResolver(async () => {
    throw new Error('a launch was resolved on a remote target');
  });
  process.env.UNITY_INSPECTOR_PORT = NO_LISTENER_PORT;
  process.env.UNITY_INSPECTOR_TOKEN_FILE = NO_TOKEN_FILE;
  delete process.env.UNITY_INSPECTOR_HOST;
  delete process.env.UNITY_INSPECTOR_LOG;
});

const call = (name, args = {}, options = {}) => handleToolCall({ params: { name, arguments: args } }, options);

const LIVE = {
  scene: 'Test Evan2', isInGame: true, levelFinished: false, pauseState: 'UnPaused', levelIndex: 0, timeScale: 1,
  players: [{ playerIndex: 0, broName: 'Rambo(Clone) [local]', className: 'Rambro', isAlive: true, state: 'alive', piloting: null }],
};

const STATES = [
  { name: 'running', step: { field: 'frame', values: [0, 1] }, expect: { sheet: 'main', row: 2, cols: [0, 1] } },
];

test('a server shut down during a remote level sweep unloads the capture script once the seeding is out, even when the sweep ends meanwhile', { timeout: sweepCeiling({ level: { campaignIndex: 1, levelIndex: 0 }, settleMs: 0, timeoutMs: DEFAULT_TIMEOUT_MS }, 1, { remote: true }) }, async (t) => {
  const dir = await fs.mkdtemp(path.join(scratch, 'sweep-'));
  const statesPath = path.join(dir, 'states.json');
  await fs.writeFile(statesPath, JSON.stringify({ states: STATES }));
  let frozen = false;
  let letRunAnswer;
  const runAnswered = new Promise((resolve) => { letRunAnswer = resolve; });
  t.after(() => letRunAnswer());
  let sweepEnded = null;
  const remote = fakeRemoteFs({ temporaryCachePath: path.join(scratch, 'game-cache') });
  const slot = fakeSlot();
  const seen = [];
  const handler = remoteFsHandler(remote, {
    execute_code: (request, socket) => {
      if (teardownParts(request)?.includes(`unload ${SCRIPT_NAME}`)) {
        slot.entry = null;
        frozen = false;
        return reply(socket, request.id, { success: true, resultSet: true, result: '' });
      }
      return answerProbe(request, socket)
        || reply(socket, request.id, { success: true, resultSet: true, result: request.params.code.includes('SceneLoader.IsSceneLoading') ? null : slot.answer(request.params.code) });
    },
    game_state: LIVE,
    execute_script: (request, socket) => {
      slot.entry = { kind: 'sweep', out: request.params.args.outDir };
      frozen = true;
      reply(socket, request.id, { success: true });
    },
    unload_script: (request, socket) => {
      if (slot.entry?.kind === 'sweep') slot.entry = null;
      frozen = false;
      reply(socket, request.id, { success: true });
    },
  });
  const stub = await startStubServer(async (request, socket) => {
    seen.push(request);
    if (request.method === 'lockstep' && request.params.action === 'run') await runAnswered;
    else if (teardownParts(request)) await sweepEnded;
    return handler(request, socket);
  });
  t.after(() => stub.close());
  const tokenFile = path.join(scratch, `token-${stub.port}`);
  await fs.writeFile(tokenFile, createHash('sha256').update(String(stub.port)).digest('hex'));
  const declared = JSON.parse((await call('launch_game', { remote: { host: '127.0.0.1', port: stub.port, tokenFile } })).content[0].text);
  assert.equal(declared.success, true, declared.message);

  const sweep = cancelAtEnd(t, (signal) => call('capture_animations', { out: path.join(dir, 'out'), states: statesPath, level: '1:0', settle: 0 }, { signal }));
  sweepEnded = sweep.then(() => {}, () => {});
  await until(() => seen.some((request) => request.method === 'lockstep' && request.params.action === 'run'), t, sweep);
  const exits = [];
  let atExit = null;
  const quiet = t.mock.method(console, 'error', () => {});
  await shutdownServer('SIGTERM', { exit: (code) => { exits.push(code); atExit = { seen: seen.slice(), frozen }; } });
  quiet.mock.restore();

  assert.deepEqual(exits, [0]);
  assert.deepEqual(atExit.seen.map(teardownParts).filter(Boolean), [['unhook', `unload ${SCRIPT_NAME}`, 'speed 1']], 'the shutdown took the seeding out and unloaded the capture script');
  assert.equal(atExit.frozen, false, 'the game runs again');
  await sweep;
});
