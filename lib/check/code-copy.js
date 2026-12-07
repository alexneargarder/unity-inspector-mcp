import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { existsSync, realpathSync } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

import { serverStateDir } from '../instance.js';
import { changedSince } from '../stale-code.js';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE_COPY_PATHS = ['package.json', 'index.js', 'wrapper.js', 'lib', 'scripts'];
const CODE_COPY_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const COPY_TRIES = 3;

export function serverCheckout() {
  try {
    const git = (...args) => execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { commit: git('rev-parse', 'HEAD').trim(), dirty: git('status', '--porcelain').trim() !== '' };
  } catch {
    return { commit: null, dirty: false };
  }
}

async function codeFiles(name) {
  const stat = await fs.lstat(path.join(REPO_ROOT, name));
  if (!stat.isDirectory()) return stat.isFile() ? [name] : [];
  const found = [];
  for (const entry of (await fs.readdir(path.join(REPO_ROOT, name))).sort()) found.push(...await codeFiles(`${name}/${entry}`));
  return found;
}

export async function copyServerCode() {
  const codeDir = path.join(serverStateDir(), 'code');
  await fs.mkdir(codeDir, { recursive: true, mode: 0o700 });
  let modules = null;
  for (let dir = REPO_ROOT; modules === null && dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'node_modules'))) modules = realpathSync(path.join(dir, 'node_modules'));
  }
  let read = null;
  for (let tries = 1; read === null; tries++) {
    const startedAt = Date.now();
    const before = serverCheckout();
    const files = [];
    const hash = createHash('sha256').update(`${modules ?? ''}\0`);
    const contents = [];
    try {
      for (const name of CODE_COPY_PATHS) files.push(...await codeFiles(name));
      for (const file of files) {
        const full = path.join(REPO_ROOT, file);
        const [bytes, { mode }] = await Promise.all([fs.readFile(full), fs.stat(full)]);
        hash.update(`${file}\0${bytes.length}\0`).update(bytes);
        contents.push({ file, bytes, mode });
      }
    } catch (err) {
      if (err.code !== 'ENOENT' || tries === COPY_TRIES) throw err;
      continue;
    }
    const server = serverCheckout();
    if (server.commit === before.commit && changedSince(files, startedAt).length === 0) read = { server, contents, key: hash.digest('hex').slice(0, 32) };
    else if (tries === COPY_TRIES) throw new Error(`the server's code in ${REPO_ROOT} kept changing while the run copied it`);
  }

  const copy = path.join(codeDir, read.key);
  if (!existsSync(copy)) {
    const temp = await fs.mkdtemp(path.join(codeDir, '.part-'));
    try {
      for (const { file, bytes, mode } of read.contents) {
        await fs.mkdir(path.dirname(path.join(temp, file)), { recursive: true });
        await fs.writeFile(path.join(temp, file), bytes, { mode });
      }
      if (modules !== null) await fs.symlink(modules, path.join(temp, 'node_modules'), 'junction');
      await fs.rename(temp, copy).catch((err) => {
        if (!existsSync(copy)) throw err;
      });
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  const now = new Date();
  await fs.utimes(copy, now, now);

  for (const name of await fs.readdir(codeDir)) {
    const old = path.join(codeDir, name);
    const stat = await fs.lstat(old).catch(() => null);
    if (stat !== null && now.getTime() - stat.mtimeMs > CODE_COPY_KEEP_MS) await fs.rm(old, { recursive: true, force: true });
  }
  return { root: copy, server: read.server };
}
