import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';

import { UnityInspectorClient, commandTimeout, GO_TO_LEVEL_TIMEOUT_MS, INPUT_PLAN_POLL_MAX_MS } from '../lib/unity-client.js';
import { startStubServer, reply } from './support/stub-server.js';
import { until } from './support/until.js';

const PROGRESS_EVERY_MS = 2000;

async function heldCommandServer(t, answer) {
  const held = { request: null, socket: null };
  const stub = await startStubServer((request, socket) => {
    if (request.method === 'ping') reply(socket, request.id, { message: 'pong' });
    else if (held.request === null) Object.assign(held, { request, socket });
    else answer(request, socket);
  });
  const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port });
  t.after(async () => { client.disconnect(); await stub.close(); });
  await client.sendCommand('ping', {});
  return { held, client };
}

// Each line is read before the clock moves, so the client has seen every line the game sent by then
async function sendProgressPast(t, { held, client }, timeoutMs, call) {
  const delivered = () => client.socket?.bytesRead === held.socket.bytesWritten;
  for (let step = 1; step * PROGRESS_EVERY_MS <= timeoutMs + 2 * PROGRESS_EVERY_MS; step++) {
    held.socket.write(JSON.stringify({ id: held.request.id, progress: { cpuMs: 4000 + step * 300, frame: 900 + step * 2 } }) + '\n');
    await until(delivered, t, call, `progress line ${step} reaches the client`);
    t.mock.timers.tick(PROGRESS_EVERY_MS);
  }
}

test('a command answered past its timeout counts while its progress lines show the main thread advancing', { timeout: 60000 }, async (t) => {
  const game = await heldCommandServer(t, () => {});
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const call = game.client.sendCommand('go_to_level', { campaignIndex: 0, levelIndex: 1 });
    await until(() => game.held.request !== null, t, call, 'the go_to_level request reaches the game');
    await sendProgressPast(t, game, GO_TO_LEVEL_TIMEOUT_MS, call);
    reply(game.held.socket, game.held.request.id, { success: true, loaded: true });
    assert.deepEqual(await call, { success: true, loaded: true });
  } finally {
    t.mock.timers.reset();
  }
});

test('a held plan answered past its timeout counts while its progress lines show the frames running, and its result is fetched', { timeout: 60000 }, async (t) => {
  const plan = { action: 'right', duration: 50000 };
  const polls = [];
  const game = await heldCommandServer(t, (request, socket) => {
    polls.push(request);
    reply(socket, request.id, { success: true, action: 'right', player: 0, framesRead: 1500 });
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const timeoutMs = commandTimeout('simulate_input', plan, { lockstep: true });
    const call = game.client.sendCommand('simulate_input', plan, timeoutMs);
    await until(() => game.held.request !== null, t, call, 'the simulate_input request reaches the game');
    await sendProgressPast(t, game, timeoutMs, call);
    reply(game.held.socket, game.held.request.id, { pending: true, started: true, planId: 4, remainingMs: 0 });
    await until(() => {
      if (polls.length === 0) t.mock.timers.tick(INPUT_PLAN_POLL_MAX_MS);
      return polls.length > 0;
    }, t, call, 'the finished plan is polled for its result');
    assert.equal((await call).framesRead, 1500);
    assert.deepEqual(polls.map((r) => [r.method, r.params]), [['input_plan', { planId: 4 }]]);
  } finally {
    t.mock.timers.reset();
  }
});

test('a reply that arrives in pieces over longer than the silence window, with no progress line between them, counts', { timeout: 60000 }, async (t) => {
  const game = await heldCommandServer(t, () => {});
  game.client.silenceWindowMs = 8000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const call = game.client.sendCommand('inspect_component', { instanceId: 1, memberPath: 'Chunk.1.0' });
    await until(() => game.held.request !== null, t, call, 'the inspect_component request reaches the game');
    const line = JSON.stringify({ id: game.held.request.id, success: true, result: { value: 'x'.repeat(4000) } }) + '\n';
    const pieces = 5;
    const size = Math.ceil(line.length / pieces);
    for (let piece = 0; piece < pieces; piece++) {
      if (piece > 0) t.mock.timers.tick(5000);
      game.held.socket.write(line.slice(piece * size, (piece + 1) * size));
      await until(() => game.client.socket?.bytesRead === game.held.socket.bytesWritten, t, call, `piece ${piece + 1} reaches the client`);
    }
    assert.equal((await call).value.length, 4000);
  } finally {
    t.mock.timers.reset();
  }
});

test('a reply readable when the silence timer runs late, past a stall of the server\'s own event loop, counts', { timeout: 60000 }, async (t) => {
  const game = await heldCommandServer(t, () => {});
  game.client.silenceWindowMs = 1000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const call = game.client.sendCommand('inspect_component', { instanceId: 1, memberPath: 'Value' });
    await until(() => game.held.request !== null, t, call, 'the inspect_component request reaches the game');
    reply(game.held.socket, game.held.request.id, { value: 'answered' });
    t.mock.timers.tick(15000);
    assert.deepEqual(await call, { value: 'answered' });
  } finally {
    t.mock.timers.reset();
  }
});
