import fs from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';

import { LOG_NAMES, archiveLogFiles, endedLogs, validateEnded } from './format/archive.js';

const ENDED_WAIT_MS = 120000;
const ENDED_POLL_MS = 500;

export async function copyLaunchArchive({ instanceDir, seq, destDir, resultsRoot, placed }) {
  const archive = path.join(instanceDir, 'launches', String(seq));
  const deadline = Date.now() + ENDED_WAIT_MS;
  let ended = null;
  for (;;) {
    try {
      const value = JSON.parse(await fs.readFile(path.join(archive, 'ended'), 'utf-8'));
      if (validateEnded(value).length === 0) ended = value;
    } catch {}
    const left = deadline - Date.now();
    if (ended || left <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(ENDED_POLL_MS, left)));
  }

  await fs.mkdir(destDir, { recursive: true });
  const hasHostLog = await fs.access(path.join(archive, 'host-launch.log')).then(() => true, () => false);
  const files = archiveLogFiles({ placed: placed || hasHostLog });
  const names = [...new Set([...Object.values(files), 'launch.log'])];
  const copies = {};
  for (const name of names) {
    let bytes;
    try {
      bytes = await fs.readFile(path.join(archive, name));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    const dest = path.join(destDir, name);
    await fs.writeFile(dest, bytes);
    copies[name] = {
      path: path.relative(resultsRoot, dest).split(path.sep).join('/'),
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }

  const { missing, cut } = ended ? endedLogs(ended.logs) : { missing: LOG_NAMES, cut: [] };
  const logs = {};
  for (const key of LOG_NAMES) logs[key] = missing.includes(key) || cut.includes(key) ? 'missing' : copies[files[key]] ?? 'missing';
  return { logs };
}
