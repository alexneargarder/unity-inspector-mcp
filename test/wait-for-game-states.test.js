import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { startStubServer, reply } from './support/stub-server.js';
import { fakeProcReader } from './support/fake-proc.js';
import { cancelAtEnd, until } from './support/until.js';
import { LINUX_GAME_COMM, isGameRunning, setProcReader } from '../lib/game-process.js';

// The port must be set before index.js is imported: the module-level client reads it at construction
let onPing = () => {};
const stub = await startStubServer((request, socket) => onPing(request, socket));
process.env.UNITY_INSPECTOR_PORT = String(stub.port);

const { configureLaunchTiming, handleToolCall, unityClient } = await import('../index.js');
const { TOKEN_FILE_ENV } = await import('../lib/unity-client.js');

test.after(() => stub.close());

function textOf(response) {
  return response.content.map((c) => c.text).join('\n');
}

async function waitForGame(t, args) {
  const started = Date.now();
  const response = await cancelAtEnd(t, (signal) => handleToolCall({ params: { name: 'wait_for_game', arguments: args } }, { signal }));
  return { payload: JSON.parse(textOf(response)), elapsed: Date.now() - started };
}

test('a port that accepts but never answers is connected-unresponsive', { timeout: 30000 }, async (t) => {
  onPing = () => {};
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  const budget = 1000;
  const { payload, elapsed } = await waitForGame(t, { timeout: budget / 1000, interval: 0.05 });

  assert.equal(payload.success, false);
  assert.equal(payload.state, 'connected-unresponsive', payload.message);
  assert.equal(payload.attempts, 1);
  assert.match(payload.lastError, /Command timeout after \d+ms/);
  assert.match(payload.message, new RegExp(`Port ${stub.port} accepts connections but ping got no reply`));
  assert.match(payload.message, /after \d+(\.\d+)?s \(1 attempts\)/);
  assert.ok(elapsed < budget + 6000, `overran the budget: ${elapsed}ms for a ${budget}ms wait`);
  assert.ok(stub.connectionCount >= 1);
});

test('a port that closes the connection is connection-dropped', { timeout: 30000 }, async (t) => {
  onPing = (_request, socket) => socket.destroy();
  const tables = process.platform === 'linux'
    ? [{ 900: { comm: LINUX_GAME_COMM, cwd: '/tmp' } }, {}]
    : [null];
  t.after(() => setProcReader(null));

  for (const table of tables) {
    if (table) setProcReader(fakeProcReader(table));
    const expected = (await isGameRunning()) === false ? 'no-process' : 'connection-dropped';

    const { payload } = await waitForGame(t, { timeout: 0.3, interval: 0.05 });

    assert.equal(payload.success, false);
    assert.equal(payload.state, expected, payload.message);
    assert.ok(payload.attempts >= 1);
    assert.doesNotMatch(payload.lastError, /Command timeout/, 'a dropped socket is not a silent one');
    assert.match(
      payload.message,
      expected === 'no-process' ? /connection dropped and no Broforce process/ : /accepted a connection that was then closed/,
    );
  }
});

test('a connected client keeps its socket through wait_for_game', { timeout: 30000 }, async (t) => {
  onPing = (request, socket) => reply(socket, request.id, { message: 'pong' });

  const ping = await handleToolCall({ params: { name: 'ping', arguments: {} } });
  assert.match(textOf(ping), /pong/);
  const connectionsBefore = stub.connectionCount;

  const { payload } = await waitForGame(t, { interval: 0.05 });

  assert.equal(payload.success, true, payload.message);
  assert.match(payload.message, /Game is ready \(1 attempts/);
  assert.equal(stub.connectionCount, connectionsBefore, 'wait_for_game reconnected instead of reusing the live socket');
});

test('launch_game finding the game already running keeps the live socket', { timeout: 30000 }, async () => {
  onPing = (request, socket) => reply(socket, request.id, { message: 'pong' });

  const ping = await handleToolCall({ params: { name: 'ping', arguments: {} } });
  assert.match(textOf(ping), /pong/);
  const connectionsBefore = stub.connectionCount;

  const response = await handleToolCall({ params: { name: 'launch_game', arguments: {} } });
  const payload = JSON.parse(textOf(response));

  assert.equal(payload.alreadyRunning, true, payload.message);
  assert.equal(stub.connectionCount, connectionsBefore, 'launch_game reconnected instead of pinging over the live socket');
});

test('a game whose main thread does not answer is main-thread-hung, not ready', { timeout: 30000 }, async (t) => {
  onPing = (request, socket) => reply(socket, request.id, { message: 'pong', mainThreadAnswered: false, frame: 120 });
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));

  const { payload } = await waitForGame(t, { timeout: 0.3, interval: 0.05 });

  assert.equal(payload.success, false);
  assert.equal(payload.state, 'main-thread-hung', payload.message);
  assert.match(payload.message, /main thread is not running frames/);
  assert.match(payload.lastError, /main thread did not answer/);

  let pings = 0;
  onPing = (request, socket) => reply(socket, request.id, request.method === 'ping' ? { message: 'pong', mainThreadAnswered: ++pings > 2, frame: 121 } : {});
  const recovered = (await waitForGame(t, { interval: 0.05 })).payload;
  assert.equal(recovered.success, true, recovered.message);
  assert.equal(pings, 3, 'a hung main thread is polled again');
});

test('wait_for_game waits out a scene load under way and ends unsettled when it never finishes', { timeout: 30000 }, async (t) => {
  let pending = 'a scene load is under way (scene LoadingScreen)';
  let reads = 0;
  onPing = (request, socket) => {
    if (request.method !== 'execute_code') return reply(socket, request.id, { message: 'pong' });
    reads++;
    reply(socket, request.id, { success: true, result: pending, resultSet: true, output: '' });
  };
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));

  const { payload } = await waitForGame(t, { timeout: 0.6, interval: 0.05 });
  assert.equal(payload.success, false);
  assert.equal(payload.state, 'unsettled', payload.message);
  assert.match(payload.message, /scene loads had not settled after [\d.]+s \(\d+ attempts\): a scene load is under way \(scene LoadingScreen\)/);

  reads = 0;
  const waiting = cancelAtEnd(t, (signal) => handleToolCall({ params: { name: 'wait_for_game', arguments: { interval: 0.05 } } }, { signal }));
  await until(() => reads >= 2, t, waiting, 'a second scene-load read');
  pending = null;
  const settled = JSON.parse(textOf(await waiting));
  assert.equal(settled.success, true, settled.message);
});

// A game the launcher started on its own: each new token is a new run of the game, reached without launch_game
async function newGame(t, token) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'settle-token-'));
  const file = path.join(dir, 'unity-inspector.token');
  await fs.writeFile(file, token);
  const before = process.env[TOKEN_FILE_ENV];
  process.env[TOKEN_FILE_ENV] = file;
  unityClient.disconnect();
  t.after(async () => {
    if (before === undefined) delete process.env[TOKEN_FILE_ENV];
    else process.env[TOKEN_FILE_ENV] = before;
    unityClient.disconnect();
    await fs.rm(dir, { recursive: true, force: true });
  });
}

function startingGame() {
  const game = { pending: 'the game is still on its LoadingScreen scene', methods: [] };
  onPing = (request, socket) => {
    const read = request.method === 'execute_code' && request.params.code.includes('SceneLoader');
    game.methods.push(read ? 'scene-read' : request.method);
    reply(socket, request.id, read ? { success: true, result: game.pending, resultSet: true, output: '' } : { gameObjects: [] });
  };
  return game;
}

const listObjects = (t) => cancelAtEnd(t, (signal) => handleToolCall({ params: { name: 'list_gameobjects', arguments: {} } }, { signal }));

test('the first command to a newly started game waits out its startup scene loads, once per run of the game', { timeout: 30000 }, async (t) => {
  await newGame(t, 'a'.repeat(64));
  const game = startingGame();

  const call = listObjects(t);
  await until(() => game.methods.filter((m) => m === 'scene-read').length >= 2, t, call, 'a second scene-load read');
  assert.ok(!game.methods.includes('list_gameobjects'), game.methods.join(', '));
  game.pending = null;
  const first = await call;
  assert.ok(!first.isError, textOf(first));
  assert.deepEqual(game.methods.slice(-2), ['scene-read', 'list_gameobjects']);

  game.methods.length = 0;
  assert.ok(!(await listObjects(t)).isError);
  assert.deepEqual(game.methods, ['list_gameobjects'], 'a game seen settled is not read again');

  await newGame(t, 'b'.repeat(64));
  game.methods.length = 0;
  assert.ok(!(await listObjects(t)).isError);
  assert.deepEqual(game.methods, ['scene-read', 'list_gameobjects'], 'a new run of the game is read again');
});

test('a game wait_for_game saw settled takes the next command with no read of its own', { timeout: 30000 }, async (t) => {
  await newGame(t, 'd'.repeat(64));
  const game = startingGame();
  game.pending = null;

  const { payload } = await waitForGame(t, { interval: 0.05 });
  assert.equal(payload.success, true, payload.message);
  game.methods.length = 0;
  assert.ok(!(await listObjects(t)).isError);
  assert.deepEqual(game.methods, ['list_gameobjects']);
});

test('a newly started game whose scene loads never settle fails the call, sending nothing', { timeout: 30000 }, async (t) => {
  await newGame(t, 'c'.repeat(64));
  const game = startingGame();
  const { settleWaitMs } = configureLaunchTiming({ settleWaitMs: 600 });
  t.after(() => configureLaunchTiming({ settleWaitMs }));

  const response = await listObjects(t);

  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), /The game's scene loads had not settled after [\d.]+s, so nothing was sent: the game is still on its LoadingScreen scene/);
  assert.ok(!game.methods.includes('list_gameobjects'), game.methods.join(', '));
});

test('a canceled wait_for_game stops polling and frees the connection for the next call', { timeout: 30000 }, async (t) => {
  const controller = new AbortController();
  let abortedAt = null;
  onPing = () => {
    abortedAt = performance.now();
    controller.abort();
  };
  // The ping's timeout runs on this clock, so before the test moves it only the cancel can end the ping
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let response = null;
  let answeredOnCancel;
  try {
    const waiting = handleToolCall({ params: { name: 'wait_for_game', arguments: { interval: 0.05 } } }, { signal: controller.signal })
      .then((answer) => { response = answer; });
    t.after(() => {
      controller.abort();
      return waiting;
    });
    await until(() => response !== null || (abortedAt !== null && performance.now() - abortedAt >= 10000), t);
    answeredOnCancel = response !== null;
    if (!answeredOnCancel) t.mock.timers.tick(6000);
    await waiting;
  } finally {
    t.mock.timers.reset();
  }

  assert.equal(response.isError, true);
  assert.match(textOf(response), /wait for the game was canceled/);
  assert.ok(answeredOnCancel, 'the canceled ping sat out its 6s timeout');

  onPing = (request, socket) => reply(socket, request.id, { message: 'pong' });
  const ping = await handleToolCall({ params: { name: 'ping', arguments: {} } });
  assert.match(textOf(ping), /pong/, 'the canceled ping no longer holds the connection');
});
