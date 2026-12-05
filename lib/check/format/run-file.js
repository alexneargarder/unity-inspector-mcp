import {
  CHECK_ID, OUTPUT_NAME, PLAY_ID, SIDE, VERDICTS,
  array, boolean, commit, integer, isPlainObject, keyPath, literal, map, nullable, object, oneOf, optional,
  relativePath, sha256, string, text, timestamp, validate,
} from './shape.js';

const comparison = object({
  output: string(OUTPUT_NAME),
  roles: array(string(SIDE), { min: 2, max: 2 }),
  same: boolean,
  differences: array(string(), { max: 50 }),
  verdict: oneOf(VERDICTS),
  report: relativePath,
  repeat: optional(integer(2)),
  with: optional(string(PLAY_ID)),
});

const take = object({
  proven: optional(boolean),
  complete: boolean,
  expected: array(object({ text: string(), holds: boolean })),
  outputs: map(OUTPUT_NAME, object({ kind: oneOf(['still', 'clip', 'frames', 'events', 'results']), file: relativePath, sha256 })),
});

const runFile = object({
  format: literal(1),
  id: text,
  check: string(CHECK_ID),
  endedAt: timestamp,
  builds: map(SIDE, object({
    ref: text,
    commit,
    dirty: boolean,
    overlay: nullable(commit),
    label: string(/^.{1,40}$/su, 'a string of 1 to 40 characters'),
  })),
  plays: map(PLAY_ID, object({
    setup: array(string()),
    takes: map(SIDE, take),
    comparisons: optional(array((value, at, problems) => {
      comparison(value, at, problems);
      if (isPlainObject(value) && 'repeat' in value && 'with' in value) problems.push(`${at}: gives both "repeat" and "with"`);
    })),
  })),
});

export function validateRunFile(value) {
  const problems = validate(runFile, value);
  if (!isPlainObject(value) || !isPlainObject(value.plays)) return problems;
  for (const [play, entry] of Object.entries(value.plays)) {
    if (!isPlainObject(entry) || !Array.isArray(entry.comparisons)) continue;
    entry.comparisons.forEach((item, i) => {
      if (isPlainObject(item) && typeof item.with === 'string' && !Object.hasOwn(value.plays, item.with)) {
        problems.push(`${keyPath('$.plays', play)}.comparisons[${i}].with: ${JSON.stringify(item.with)} is no play of this run file`);
      }
    });
  }
  return problems;
}
