import './support/session.js';
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { shapePng } from '../lib/still-image.js';

async function stubStill(t, ffmpegBody) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'still-image-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.write('IHDR', 12, 'latin1');
  header.writeUInt32BE(64, 16);
  header.writeUInt32BE(32, 20);
  const input = path.join(dir, 'still.png');
  await fs.writeFile(input, header);
  const ffmpeg = path.join(dir, 'stub-ffmpeg');
  await fs.writeFile(ffmpeg, `#!/bin/sh\nfor arg; do last="$arg"; done\n${ffmpegBody}\n`, { mode: 0o755 });
  return { input, ffmpeg, output: path.join(dir, 'shaped.png') };
}

test('a still\'s crop or scale is never stopped for taking long', { timeout: 20000 }, async (t) => {
  const { input, ffmpeg, output } = await stubStill(t, 'sleep 1\nprintf shaped > "$last"');
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const shaping = shapePng({ ffmpeg, input, output, crop: [0, 0, 8, 8], scale: 2 });
  mock.timers.tick(60 * 60 * 1000);
  assert.deepEqual(await shaping, { width: 16, height: 16, edges: null });
  assert.equal(await fs.readFile(output, 'utf8'), 'shaped');
});
