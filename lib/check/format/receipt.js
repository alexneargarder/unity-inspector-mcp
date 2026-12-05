import {
  ROLE,
  absolutePath, array, boolean, integer, isPlainObject, jsonLines, mvid, nullable, number, object, oneOf, relativePath, sha256, string, text,
} from './shape.js';

const header = object({ composed: number(0), stage: nullable(text), buildSet: nullable(absolutePath), launch: integer(0) }, { open: true });

const entry = object({
  kind: oneOf(['Mods', 'BroMaker_Storage', 'Config', 'Core']),
  name: text,
  source: oneOf(['default', 'stage', 'build-set']),
  path: nullable(text),
  buildId: nullable(string()),
  builtAt: nullable(string()),
  masked: boolean,
  role: nullable(string(ROLE)),
  record: nullable(absolutePath),
  dlls: array(object({ path: relativePath, sha256, mvid }, { open: true })),
}, { open: true });

export function validateReceipt(text) {
  return jsonLines(text, 'composed', (value, at, problems, i) => {
    if (i === 0) {
      header(value, at, problems);
      return;
    }
    entry(value, at, problems);
    if (!isPlainObject(value)) return;
    const empty = Array.isArray(value.dlls) && value.dlls.length === 0;
    if (value.masked === true && (value.source !== 'build-set' || value.path !== null || value.record !== null || !empty)) {
      problems.push(`${at}: a masked entry must have source build-set, a null path and record, and no dlls`);
    }
    if (value.kind === 'Config' && !empty) problems.push(`${at}: a Config entry must list no dlls`);
  }).concat(typeof text === 'string' && text.trim() === '' ? ['composed: has no header line'] : []);
}
