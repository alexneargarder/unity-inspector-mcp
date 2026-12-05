import { isPlainObject } from './check/format/shape.js';
import { eventMethodProblems, issuesRoots, readProblems, typedRoots } from './steps/record-columns.js';

const NAMED_CONDITIONS = ['ready', 'rest'];
const CONDITION_OPS = ['==', '!=', '<', '<=', '>', '>='];
const NUMBER_OPS = ['<', '<=', '>', '>='];
const LEAF_KEYS = ['of', 'path', 'op', 'value', 'pick'];
const EVENT_KEYS = ['event', 'on'];
const MEMBER_KEYS = ['of', 'path', 'pick'];
const SHAPES = `a name (${NAMED_CONDITIONS.join(', ')}), a leaf {${LEAF_KEYS.join(', ')}}, an event {${EVENT_KEYS.join(', ')}} or a list of names and leaves`;

const isEvent = (cond) => isPlainObject(cond) && Object.hasOwn(cond, 'event');

export const conditionIncludes = (cond) => (isEvent(cond)
  ? ['LevelSeed', 'ReadPath', 'BroMakerIssues', 'EventHook', 'Conditions']
  : ['ReadPath', 'BroMakerIssues', 'Conditions']);

function nameProblems(cond, where) {
  return NAMED_CONDITIONS.includes(cond) ? [] : [`${where} names no condition ${JSON.stringify(cond)} (the named conditions: ${NAMED_CONDITIONS.join(', ')})`];
}

function leafProblems(cond, where, pending) {
  const problems = Object.keys(cond).filter((key) => !LEAF_KEYS.includes(key))
    .map((key) => `${where}: unknown key "${key}" (allowed: ${LEAF_KEYS.join(', ')})`);
  problems.push(...readProblems(cond, { where, pending }));
  if (cond.pick === 'all') problems.push(`${where}'s "pick" must be first, since a condition reads one value, got "all"`);
  const { op, value } = cond;
  if (!pending(op) && !CONDITION_OPS.includes(op)) problems.push(`${where}'s "op" must be one of ${CONDITION_OPS.join(', ')}, got ${JSON.stringify(op)}`);
  if (isPlainObject(value)) {
    const right = `${where}'s "value"`;
    problems.push(...Object.keys(value).filter((key) => !MEMBER_KEYS.includes(key))
      .map((key) => `${right}: unknown key "${key}" (allowed: ${MEMBER_KEYS.join(', ')})`));
    problems.push(...readProblems(value, { where: right, pending }));
    if (value.pick === 'all') problems.push(`${right}'s "pick" must be first, since a condition reads one value, got "all"`);
    return problems;
  }
  if (pending(value)) return problems;
  if (!(value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))) {
    problems.push(`${where}'s "value" must be a number, string, boolean, null or a member {${MEMBER_KEYS.join(', ')}}, got ${JSON.stringify(value)}`);
  } else if (NUMBER_OPS.includes(op) && typeof value !== 'number') {
    problems.push(`${where}'s "op" ${op} compares numbers, so its "value" must be a number or a member, got ${JSON.stringify(value)}`);
  }
  return problems;
}

export function conditionProblems(cond, { where, pending = () => false }) {
  if (pending(cond)) return [];
  if (typeof cond === 'string') return nameProblems(cond, where);
  if (isEvent(cond)) {
    const problems = Object.keys(cond).filter((key) => !EVENT_KEYS.includes(key))
      .map((key) => `${where}: unknown key "${key}" (allowed: ${EVENT_KEYS.join(', ')})`);
    problems.push(...eventMethodProblems(cond.event, { where: `${where}'s "event"`, pending }));
    if (cond.on !== undefined && !pending(cond.on)) {
      if (typeof cond.on !== 'string') problems.push(`${where}'s "on" must be a root string, got ${JSON.stringify(cond.on)}`);
      else problems.push(...readProblems({ of: cond.on, path: '' }, { where, pending }).map((problem) => problem.replace(`${where}'s "of"`, `${where}'s "on"`)));
    }
    return problems;
  }
  if (isPlainObject(cond)) return leafProblems(cond, where, pending);
  if (!Array.isArray(cond) || cond.length === 0) return [`${where} must be ${SHAPES}, got ${JSON.stringify(cond)}`];
  return cond.flatMap((element, index) => {
    const at = `${where} element ${index + 1}`;
    if (pending(element)) return [];
    if (typeof element === 'string') return nameProblems(element, at);
    if (Array.isArray(element)) return [`${at} is a list, which a list cannot hold: list its names and leaves in the one list`];
    if (isEvent(element)) return [`${at} is an event condition, which a list cannot hold: wait on it alone`];
    if (isPlainObject(element)) return leafProblems(element, at, pending);
    return [`${at} must be a name (${NAMED_CONDITIONS.join(', ')}) or a leaf {${LEAF_KEYS.join(', ')}}, got ${JSON.stringify(element)}`];
  });
}

export function conditionResolves(cond, where, pending = () => false) {
  const elements = Array.isArray(cond) ? cond : [cond];
  const reads = elements.flatMap((element, index) => {
    if (isEvent(element)) return typeof element.on === 'string' ? [{ name: 'on', of: element.on, path: '' }] : [];
    if (!isPlainObject(element)) return [];
    const name = Array.isArray(cond) ? String(index + 1) : 'value';
    return [{ ...element, name }, ...(isPlainObject(element.value) ? [{ ...element.value, name: `${name}:right` }] : [])];
  });
  const events = elements.filter((element) => isEvent(element) && typeof element.event === 'string' && !pending(element.event))
    .map((element) => ({ where, method: element.event }));
  return {
    roots: typedRoots(reads, where, pending),
    issues: issuesRoots([...reads, ...elements.filter((element) => !isPlainObject(element) && !Array.isArray(element))], where, pending),
    events,
  };
}
