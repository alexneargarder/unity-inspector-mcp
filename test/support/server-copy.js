import { cpSync, symlinkSync, utimesSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

export function copyServerTree(dest, entries = []) {
  for (const entry of ['index.js', 'wrapper.js', 'lib', 'package.json', ...entries]) {
    cpSync(path.join(REPO, entry), path.join(dest, entry), { recursive: true });
  }
  const sdk = fileURLToPath(import.meta.resolve('@modelcontextprotocol/sdk/server/index.js'));
  symlinkSync(sdk.slice(0, sdk.lastIndexOf(`${path.sep}@modelcontextprotocol`)), path.join(dest, 'node_modules'));
}

export function makeStale(root) {
  const now = new Date();
  utimesSync(path.join(root, 'lib/log-delta.js'), now, now);
}
