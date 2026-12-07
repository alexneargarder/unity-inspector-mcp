import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { UnityInspectorClient } from '../lib/unity-client.js';
import { pullFiles } from '../lib/remote-files.js';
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
    if (request.method === 'execute_code' && request.params.code.startsWith('// remote-files read ') && ++reads === 1) return socket.destroy();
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
