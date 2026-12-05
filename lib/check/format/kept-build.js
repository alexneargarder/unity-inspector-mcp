import {
  absolutePath, array, boolean, commit, isPlainObject, literal, mvid, nullable, object, oneOf, optional, relativePath, sha256, text, validate,
} from './shape.js';

const file = (value, at, problems) => {
  object({ path: relativePath, sha256, mvid: optional(mvid) }, { open: true })(value, at, problems);
  if (isPlainObject(value) && typeof value.path === 'string' && /\.dll$/i.test(value.path) && !('mvid' in value)) {
    problems.push(`${at}: a DLL is missing "mvid"`);
  }
};

const keptBuild = object({
  recordVersion: literal(1),
  id: text,
  path: absolutePath,
  commit,
  dirty: boolean,
  buildFiles: object({ overlaid: boolean, templatesCommit: optional(nullable(commit)) }, { open: true }),
  mods: array(object({ kind: oneOf(['Mods', 'BroMaker_Storage']), folder: text, files: array(file) }, { open: true }), { min: 1 }),
}, { open: true });

export function validateKeptBuild(value) {
  const problems = validate(keptBuild, value);
  const files = value?.buildFiles;
  if (isPlainObject(files) && files.overlaid === true) {
    if (!('templatesCommit' in files)) problems.push('$.buildFiles: overlaid but missing "templatesCommit"');
    else if (files.templatesCommit === null) commit(null, '$.buildFiles.templatesCommit', problems);
  }
  return problems;
}
