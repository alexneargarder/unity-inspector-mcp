import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const tool = (name) => {
  const found = spawnSync('which', [name], { encoding: 'utf-8' });
  return found.status === 0 ? realpathSync(found.stdout.trim()) : null;
};

export const cecil = (() => {
  const mono = tool('mono');
  if (!mono || !tool('mcs')) return null;
  const gac = join(dirname(dirname(mono)), 'lib', 'mono', 'gac', 'Mono.Cecil');
  if (!existsSync(gac)) return null;
  const versions = readdirSync(gac).filter((version) => /^0\.(1\d|9\.[6-9])/.test(version)).sort();
  return versions.length > 0 ? join(gac, versions[versions.length - 1], 'Mono.Cecil.dll') : null;
})();
