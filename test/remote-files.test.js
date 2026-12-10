import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { UnityInspectorClient } from '../lib/unity-client.js';
import { TRANSFER_MAX_BYTES, logMirrorPaths, pullFiles, pullScreenshot, withLogMirrors } from '../lib/remote-files.js';
import { fakeRemoteFs, remoteFsHandler } from './support/remote-fs.js';
import { startStubServer } from './support/stub-server.js';

test('a pull stops at a read the game never answers, failing every file left with its reason', { timeout: 20000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-files-test-'));
  const remote = fakeRemoteFs();
  const names = ['first.bin', 'second.bin'].map((name) => path.posix.join(remote.temporaryCachePath, name));
  for (const name of names) remote.write(name, Buffer.alloc(1536 * 1024, 7));
  let reads = 0;
  const handler = remoteFsHandler(remote);
  const stub = await startStubServer((request, socket) => {
    if (request.method === 'inspect_component' && request.params.memberPath.startsWith('Chunk.') && ++reads === 1) return socket.destroy();
    return handler(request, socket);
  });
  const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port });
  t.after(async () => {
    client.disconnect();
    await stub.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const { pulled, failed } = await pullFiles(client, names.map((gamePath) => ({ gamePath, localPath: path.join(dir, path.posix.basename(gamePath)) })));
  assert.deepEqual(pulled, []);
  assert.deepEqual(failed.map((entry) => entry.gamePath), names);
  assert.equal(failed[1].reason, failed[0].reason, 'the file left unread fails with the unanswered read\'s reason');
  assert.equal(reads, 1, 'no read follows the one the game never answered');
});

const patterned = (size, seed) => {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4096) bytes[i] = (i / 4096 + seed) % 251;
  return bytes;
};

async function stubGame(t, remote) {
  const requests = [];
  const handler = remoteFsHandler(remote);
  const stub = await startStubServer((request, socket) => {
    requests.push(request);
    return handler(request, socket);
  });
  const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port });
  t.after(async () => {
    client.disconnect();
    await stub.close();
  });
  const compiles = () => requests.filter((request) => request.method === 'execute_code').length;
  const chunkReads = () => requests.filter((request) => request.method === 'inspect_component' && /^Chunk\./.test(request.params.memberPath)).length;
  return { client, compiles, chunkReads };
}

test('a pull of a file many transfers long compiles no more code in the game than one of a single transfer', { timeout: 20000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-files-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const pull = async (size) => {
    const remote = fakeRemoteFs();
    const gamePath = path.posix.join(remote.temporaryCachePath, `${size}.bin`);
    const bytes = patterned(size, 0);
    remote.write(gamePath, bytes);
    const game = await stubGame(t, remote);
    const localPath = path.join(dir, `${size}.bin`);
    const { failed } = await pullFiles(game.client, [{ gamePath, localPath }]);
    assert.deepEqual(failed, []);
    assert.ok((await fs.readFile(localPath)).equals(bytes), `the ${size}-byte file arrived changed`);
    return { compiles: game.compiles(), reads: game.chunkReads() };
  };

  const one = await pull(1000);
  const seven = await pull(6 * TRANSFER_MAX_BYTES + 1);
  assert.equal(seven.compiles, one.compiles, `a seven-transfer file took ${seven.compiles} execute_code calls, a one-transfer file ${one.compiles}`);
  assert.equal(seven.reads, 7, 'each transfer is one member read');
});

test('log syncs and screenshot pulls compile nothing in the game once its file reader is installed', { timeout: 30000 }, async (t) => {
  const modPath = '/game/home/Broforce/Mods/Unity Inspector Mod';
  const remote = fakeRemoteFs({ modPath });
  const shots = path.posix.join(modPath, 'Screenshots');
  remote.write(remote.playerLog, patterned(3 * TRANSFER_MAX_BYTES, 1));
  remote.write(remote.ummLog, '[UMM] loaded\n');
  const game = await stubGame(t, remote);
  const endpoint = 'reader-test:1';

  const shot = async (name, bytes) => {
    remote.write(path.posix.join(shots, name), bytes);
    const local = await pullScreenshot(game.client, `${shots}/${name}`);
    assert.ok((await fs.readFile(local)).equals(bytes), `${name} arrived changed`);
  };
  await withLogMirrors(game.client, endpoint);
  assert.equal(game.compiles(), 1, 'the first sync installs the reader and compiles nothing else');
  for (let i = 0; i < 3; i++) {
    remote.append(remote.playerLog, `line ${i}\n`);
    remote.append(remote.ummLog, `[UMM] line ${i}\n`);
    await withLogMirrors(game.client, endpoint);
    await shot(`screenshot_${i}.png`, patterned(i === 0 ? TRANSFER_MAX_BYTES + 5 : 300, i));
  }
  assert.equal(game.compiles(), 1, `later syncs and pulls sent ${game.compiles() - 1} execute_code calls`);
  const mirror = logMirrorPaths(endpoint);
  const player = remote.bytesOf(remote.playerLog);
  assert.ok((await fs.readFile(mirror.player)).equals(player.subarray(player.length - (await fs.stat(mirror.player)).size)), 'the player log mirror is not the log\'s tail');
  assert.equal(await fs.readFile(mirror.umm, 'utf8'), remote.bytesOf(remote.ummLog).toString());
});
