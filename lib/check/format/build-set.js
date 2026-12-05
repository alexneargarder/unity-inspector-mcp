import {
  CHECK_ID, INTO, ROLE, SIDE,
  absolutePath, array, boolean, isPlainObject, literal, nullable, object, string, validate,
} from './shape.js';

const into = string(INTO, 'Mods/<dir>, BroMaker_Storage/<dir> or Config/<dir>');
const buildEntry = object({ role: string(ROLE), into, folder: absolutePath, record: nullable(absolutePath) });
const maskEntry = object({ role: string(ROLE), into, mask: literal(true) });

const buildSet = object({
  buildSet: literal(1),
  check: string(CHECK_ID),
  side: string(SIDE),
  only: boolean,
  entries: array((value, at, problems) => (isPlainObject(value) && 'mask' in value ? maskEntry : buildEntry)(value, at, problems)),
});

export function validateBuildSet(value) {
  const problems = validate(buildSet, value);
  const seen = new Map();
  (Array.isArray(value?.entries) ? value.entries : []).forEach((entry, i) => {
    if (!isPlainObject(entry) || typeof entry.into !== 'string') return;
    if (seen.has(entry.into)) problems.push(`$.entries[${i}].into: ${JSON.stringify(entry.into)} repeats $.entries[${seen.get(entry.into)}]'s`);
    else seen.set(entry.into, i);
  });
  return problems;
}
