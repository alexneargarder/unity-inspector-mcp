import { realpathSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

export function isMainModule(metaUrl) {
  if (process.argv[1] === undefined) return false;
  try {
    // Node resolves its main entry as require() does, so `node <file>` without its .js runs that file
    const entry = createRequire(metaUrl).resolve(path.resolve(process.argv[1]));
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}
