import path from 'path';

export const CHECK_ID = /^[a-z0-9-]{1,64}$/;
export const SIDE = /^[a-z0-9-]{1,64}$/;
export const PLAY_ID = /^[a-z0-9-]{1,64}$/;
export const ROLE = /^[a-z0-9-]{1,40}$/;
export const OUTPUT_NAME = /^[a-z0-9-]{1,64}$/;
export const RECORD_NAME = /^[a-z0-9-]{1,40}$/;
export const INTO = /^(Mods|BroMaker_Storage|Config)\/(?!\.\.?$)[^/\\]+$/;
export const VERDICTS = ['match', 'differs', 'differs-as-allowed', 'expected-difference-missing', 'incomparable'];

export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const show = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));

export const keyPath = (at, key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `${at}.${key}` : `${at}[${JSON.stringify(key)}]`);

export function validate(check, value, at = '$') {
  const problems = [];
  check(value, at, problems);
  return problems;
}

export const optional = (check) => Object.assign((value, at, problems) => check(value, at, problems), { optional: true });

export const any = () => {};

export const string = (pattern = null, what = null) => (value, at, problems) => {
  if (typeof value !== 'string' || (pattern && !pattern.test(value))) {
    problems.push(`${at}: must be ${what ?? (pattern ? `a string matching ${pattern.source}` : 'a string')}, got ${show(value)}`);
  }
};

export const text = string(/./, 'a non-empty string');

export const integer = (min = 0, max = Number.MAX_SAFE_INTEGER) => (value, at, problems) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    problems.push(`${at}: must be a whole number from ${min}${max === Number.MAX_SAFE_INTEGER ? ' up' : ` to ${max}`}, got ${show(value)}`);
  }
};

export const number = (min = -Infinity) => (value, at, problems) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    problems.push(`${at}: must be a number${min === -Infinity ? '' : ` of at least ${min}`}, got ${show(value)}`);
  }
};

export const boolean = (value, at, problems) => {
  if (typeof value !== 'boolean') problems.push(`${at}: must be true or false, got ${show(value)}`);
};

export const literal = (expected) => (value, at, problems) => {
  if (value !== expected) problems.push(`${at}: must be ${show(expected)}, got ${show(value)}`);
};

export const oneOf = (values) => (value, at, problems) => {
  if (!values.includes(value)) problems.push(`${at}: must be one of ${values.join(', ')}, got ${show(value)}`);
};

export const nullable = (check) => (value, at, problems) => {
  if (value !== null) check(value, at, problems);
};

export const sha256 = string(/^[0-9a-f]{64}$/, '64 lowercase hex characters');
export const commit = string(/^[0-9a-f]{40}$/, '40 lowercase hex characters');
export const mvid = nullable(string(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'a lowercase GUID with hyphens or null'));

export const timestamp = (value, at, problems) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
    problems.push(`${at}: must be an ISO 8601 time, got ${show(value)}`);
  }
};

export const absolutePath = (value, at, problems) => {
  if (typeof value !== 'string' || !path.posix.isAbsolute(value)) problems.push(`${at}: must be an absolute path, got ${show(value)}`);
};

export const relativePath = (value, at, problems) => {
  if (typeof value !== 'string' || value === '' || path.posix.isAbsolute(value) || value.includes('\\')
    || value.split('/').some((part) => part === '..' || part === '' || part === '.')) {
    problems.push(`${at}: must be a /-separated relative path inside its folder, got ${show(value)}`);
  }
};

export const array = (check, { min = 0, max = Infinity, unique = false } = {}) => (value, at, problems) => {
  if (!Array.isArray(value)) {
    problems.push(`${at}: must be an array, got ${show(value)}`);
    return;
  }
  if (value.length < min || value.length > max) {
    problems.push(`${at}: must hold ${max === Infinity ? `at least ${min}` : min === max ? `exactly ${min}` : `${min} to ${max}`} items, holds ${value.length}`);
  }
  const seen = new Set();
  value.forEach((item, i) => {
    check(item, `${at}[${i}]`, problems);
    if (!unique) return;
    const key = JSON.stringify(item);
    if (seen.has(key)) problems.push(`${at}[${i}]: repeats ${key}`);
    seen.add(key);
  });
};

export const map = (keyPattern, check, { what = null } = {}) => (value, at, problems) => {
  if (!isPlainObject(value)) {
    problems.push(`${at}: must be an object, got ${show(value)}`);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (keyPattern && !keyPattern.test(key)) {
      problems.push(`${at}: key ${JSON.stringify(key)} must be ${what ?? `a string matching ${keyPattern.source}`}`);
    }
    check(item, keyPath(at, key), problems);
  }
};

export const object = (fields, { open = false } = {}) => (value, at, problems) => {
  if (!isPlainObject(value)) {
    problems.push(`${at}: must be an object, got ${show(value)}`);
    return;
  }
  for (const [key, check] of Object.entries(fields)) {
    if (Object.hasOwn(value, key)) check(value[key], keyPath(at, key), problems);
    else if (!check.optional) problems.push(`${at}: missing "${key}"`);
  }
  if (open) return;
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) problems.push(`${at}: unknown key "${key}" (allowed: ${Object.keys(fields).join(', ')})`);
  }
};

export function jsonLines(text, at, eachLine) {
  const problems = [];
  if (typeof text !== 'string') return [`${at}: must be text, got ${show(text)}`];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  lines.forEach((line, i) => {
    const where = `${at} line ${i + 1}`;
    let value;
    try {
      value = JSON.parse(line);
    } catch (err) {
      problems.push(`${where}: not JSON: ${err.message}`);
      return;
    }
    eachLine(value, where, problems, i);
  });
  return problems;
}
