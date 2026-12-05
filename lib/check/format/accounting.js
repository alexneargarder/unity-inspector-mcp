import { array, isPlainObject, object, oneOf, optional, string, text, validate } from './shape.js';

const KNOWN_ID = /^[a-z0-9-]{1,64}$/;
const LOG_SEVERITIES = ['error', 'warning', 'exception', 'flood'];

const pattern = (value, at, problems) => {
  if (typeof value !== 'string' || value === '') {
    problems.push(`${at}: must be a regular expression, got ${JSON.stringify(value)}`);
    return;
  }
  try {
    new RegExp(value);
  } catch (err) {
    problems.push(`${at}: does not compile: ${err.message}`);
  }
};

const knownLines = array(object({
  id: string(KNOWN_ID),
  source: optional(text),
  severity: optional(oneOf([...LOG_SEVERITIES, 'issue'])),
  match: pattern,
  frame: optional(pattern),
  why: text,
}));

export function validateKnownLines(value) {
  const problems = validate(knownLines, value);
  const seen = new Set();
  (Array.isArray(value) ? value : []).forEach((line, i) => {
    if (!isPlainObject(line) || typeof line.id !== 'string') return;
    if (seen.has(line.id)) problems.push(`$[${i}].id: ${JSON.stringify(line.id)} names an earlier line too`);
    seen.add(line.id);
  });
  return problems;
}
