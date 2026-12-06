import { array, isPlainObject, map, object, oneOf, optional, string, text, validate } from './shape.js';

const KNOWN_ID = /^[a-z0-9-]{1,64}$/;
const LOG_SEVERITIES = ['error', 'warning', 'exception', 'flood'];
const PATTERN_USE = /\\[^]|\[(?:\\[^]|[^\]\\])*\]|\(\?&([^)]*)\)/g;

export const resolvePatterns = (value, patterns) => value.replace(PATTERN_USE, (whole, name) => (name === undefined ? whole : `(?:${patterns.get(name)})`));

const regex = (patterns) => (value, at, problems) => {
  if (typeof value !== 'string' || value === '') {
    problems.push(`${at}: must be a regular expression, got ${JSON.stringify(value)}`);
    return;
  }
  const unknown = [...value.matchAll(PATTERN_USE)].map(([, name]) => name).filter((name) => name !== undefined && !patterns?.has(name));
  if (unknown.length > 0) {
    problems.push(`${at}: names ${unknown.map((name) => `(?&${name})`).join(', ')}, ${patterns ? 'a pattern no known-lines file defines' : 'but a pattern names no other pattern'}`);
    return;
  }
  try {
    new RegExp(resolvePatterns(value, patterns));
  } catch (err) {
    problems.push(`${at}: does not compile: ${err.message}`);
  }
};

export function validateKnownLines(value, patterns) {
  const pattern = regex(patterns);
  const lines = array(object({
    id: string(KNOWN_ID),
    source: optional(text),
    severity: optional(oneOf([...LOG_SEVERITIES, 'issue'])),
    match: pattern,
    frame: optional(pattern),
    stack: optional(pattern),
    why: text,
  }));
  const problems = validate(isPlainObject(value) ? object({ patterns: map(KNOWN_ID, regex(null)), lines }) : lines, value);
  const seen = new Set();
  const list = isPlainObject(value) ? value.lines : value;
  (Array.isArray(list) ? list : []).forEach((line, i) => {
    if (!isPlainObject(line) || typeof line.id !== 'string') return;
    if (seen.has(line.id)) problems.push(`${isPlainObject(value) ? '$.lines' : '$'}[${i}].id: ${JSON.stringify(line.id)} names an earlier line too`);
    seen.add(line.id);
  });
  return problems;
}
