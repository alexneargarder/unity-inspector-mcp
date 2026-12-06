import path from 'path';
import { cellValue, readTsv } from './tsv.js';
import { CLIP_FPS } from '../clip-recording.js';
import { identityTable } from './identity.js';
import { identityValues, takeValues } from './results.js';
import { substitute } from '../script-library.js';
import { FRAME_COLUMNS } from '../check/format/frames.js';
import { playSides } from '../check/format/check-file.js';
import { isPlainObject } from '../check/format/shape.js';

const EXPECT_OPS = ['equals', 'notEquals', 'contains', 'notContains', '<', '<=', '>', '>=', 'approx', 'exists', 'absent'];
const CONDITION_OPS = EXPECT_OPS.filter((op) => op !== 'approx');
const ROW_AGGS = ['first', 'last', 'min', 'max', 'mean', 'span', 'count', 'firstFrame', 'lastFrame', 'values', 'distinct', 'list'];
const EVENT_AGGS = ['count', 'first', 'last', 'values', 'distinct', 'list'];
const VALUE_AGGS = ['count', 'values', 'distinct', 'list'];
const EVENT_CELL_AGGS = ['first', 'last', 'values', 'distinct', 'list'];
const LIST_AGGS = ['values', 'distinct', 'list'];
const FRAME_VALUE_AGGS = ['first', 'last', 'min', 'max', 'mean', 'values', 'list'];
const FRAME_UNITS = { frame: 'a record-relative frame', gameFrame: 'an absolute game frame' };
const FRAME_FIX = 'compare with rows.<record>.frame; under "from", read the other side as a frame position with the same "from": firstFrame or lastFrame with a "where", or an event\'s first or last';
const WHERE_FIX = 'compare the cell with a literal value';
const EMPTY_CELL = 'an empty rows cell reads null, never "", so compare with null';

const ITEM_KEYS = ['on', 'path', 'at', 'agg', 'frames', 'when', 'caller', 'from', 'where', 'cell', 'op', 'value', 'to', 'times', 'plus', 'tolerance', 'text'];
const TO_KEYS = ['play', 'path', 'at', 'agg', 'frames', 'when', 'caller', 'from', 'where', 'cell'];
const FROM_KEYS = ['path', 'op', 'value', 'when', 'caller'];
const WHENS = ['before', 'after'];
const WHERE_KEYS = ['cell', 'op', 'value', 'to'];
const UNARY_OPS = ['exists', 'absent'];
export const CALLER_RE = /^(?:[^\s:<>](?:[^:<>\t\r\n]*[^\s:<>])?:)?[\p{L}_][\p{L}\p{N}_]*(?:`\d+)?(?:[.+][\p{L}_][\p{L}\p{N}_]*(?:`\d+)?)*\.[\p{L}_][\p{L}\p{N}_]*$/u;
export const CALLER_FORM = 'one frame as the recorder writes it, Assembly:Namespace.Type.Method: the assembly\'s name, then the type\'s full name, an enclosing type joined by + and a generic one as Name`N, or the full name alone for a type a script compiled; a constructor as Type.ctor, a static one as Type.cctor, a coroutine or lambda as the method it comes from, an explicit interface implementation by its method\'s own name';
const COLUMN_RE = /^[A-Za-z0-9_]{1,40}$/;
const EVENT_CELL_RE = /^(?:args\.(\d+)|values\.([A-Za-z0-9_]{1,40}))((?:\.[A-Za-z0-9_]+)*)$/;

const isNumber = (value) => typeof value === 'number' && !Number.isNaN(value);
const namedFrames = (spec) => [spec.at, ...(Array.isArray(spec.frames) ? spec.frames : [])].filter(Number.isInteger);

const given = (object, key) => Object.hasOwn(object, key);
const orNull = (value) => (value === undefined ? null : value);
const memberKeys = (text) => (typeof text === 'string' ? text.split('.') : []);

function parsePath(text) {
  if (typeof text !== 'string') return null;
  let match = /^(report|saved)\.(.+)$/.exec(text);
  if (match) {
    const keys = match[2].split('.');
    if (keys.some((key) => key === '')) return null;
    return match[1] === 'report' ? { kind: 'report', keys } : { kind: 'saved', name: keys[0], keys: keys.slice(1) };
  }
  match = /^rows\.([a-z0-9-]{1,40})\.([A-Za-z0-9_]{1,40})$/.exec(text);
  if (match) return { kind: 'rows', record: match[1], column: match[2] };
  match = /^events\.([a-z0-9-]{1,40})\.(.+)$/.exec(text);
  if (match) return { kind: 'events', record: match[1], method: match[2] };
  return null;
}

function dig(value, keys) {
  let at = value;
  for (const key of keys) {
    if (Array.isArray(at)) {
      if (!/^\d+$/.test(key) || Number(key) >= at.length) return undefined;
      at = at[Number(key)];
    } else if (isPlainObject(at) && given(at, key)) {
      at = at[key];
    } else {
      return undefined;
    }
  }
  return at;
}

function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((each, i) => same(each, b[i]));
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => given(b, key) && same(a[key], b[key]));
}

function holds(op, left, right, tolerance) {
  if (op === 'exists') return left !== undefined;
  if (op === 'absent') return left === undefined;
  if (left === undefined || right === undefined) return false;
  const bothNumbers = isNumber(left) && isNumber(right);
  switch (op) {
    case 'equals': return same(left, right);
    case 'notEquals': return !same(left, right);
    case 'contains':
    case 'notContains': {
      let found;
      if (typeof left === 'string' && typeof right === 'string') found = left.includes(right);
      else if (Array.isArray(left)) found = left.some((each) => same(each, right));
      else return false;
      return op === 'contains' ? found : !found;
    }
    case '<': return bothNumbers && left < right;
    case '<=': return bothNumbers && left <= right;
    case '>': return bothNumbers && left > right;
    case '>=': return bothNumbers && left >= right;
    case 'approx': return bothNumbers && isNumber(tolerance) && Math.abs(left - right) <= tolerance;
    default: return false;
  }
}

const meets = (condition, read) => holds(condition.op, read(condition.cell), isPlainObject(condition.to) ? read(condition.to.cell) : condition.value);
const conditionsOf = (where) => [where].flat().filter(isPlainObject);

function readCell(text, pickAll) {
  if (text === '!absent') return undefined;
  if (!pickAll || text === null) return cellValue(text);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const inWindow = (frames, frame) => !Array.isArray(frames)
  || (isNumber(frame) && frame >= frames[0] && (frames[1] === null || frame <= frames[1]));
const callerHas = (chain, caller) => caller === undefined || (chain ?? '').split('<').includes(caller);
const whenHas = (cell, when) => when === undefined || cell === when;

function aggregate(agg, kept, { value, frame }, noun) {
  if (agg === 'count') return { value: kept.length };
  if (agg === 'list') return { value: kept.map(value).filter((each) => each !== undefined) };
  if (agg === 'values' || agg === 'distinct') {
    const distinct = [];
    for (const each of kept.map(value)) if (each !== undefined && !distinct.some((seen) => same(seen, each))) distinct.push(each);
    return { value: agg === 'values' ? distinct : distinct.length };
  }
  if (kept.length === 0) return { value: undefined, note: `no ${noun} was kept` };
  if (agg === 'firstFrame') return { value: frame(kept[0]) };
  if (agg === 'lastFrame') return { value: frame(kept[kept.length - 1]) };
  if (agg === 'first') return { value: value(kept[0]) };
  if (agg === 'last') return { value: value(kept[kept.length - 1]) };
  const numbers = kept.map(value).filter(isNumber);
  if (numbers.length === 0 || !['min', 'max', 'mean', 'span'].includes(agg)) return { value: undefined };
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  if (agg === 'min') return { value: min };
  if (agg === 'max') return { value: max };
  if (agg === 'span') return { value: max - min };
  return { value: numbers.reduce((sum, each) => sum + each, 0) / numbers.length };
}

function tableIndex(table) {
  return new Map(table.header.map((name, i) => [name, i]));
}

function frameReader(table, index, anchor) {
  return (i) => {
    const frame = cellValue(table.rows[i][index.get(anchor === null ? 'frame' : 'gameFrame')] ?? null);
    if (anchor === null) return frame;
    return isNumber(frame) ? frame - anchor : undefined;
  };
}

function rowsReading({ raw, shown }, spec, column, pickAll, anchor) {
  const index = tableIndex(raw);
  const conditions = conditionsOf(spec.where);
  const cells = conditions.flatMap((condition) => [condition.cell ?? column, ...(isPlainObject(condition.to) ? [condition.to.cell ?? column] : [])]);
  const needed = [column, 'frame', ...(anchor === null ? [] : ['gameFrame']), ...cells];
  if (!needed.every((name) => index.has(name))) return { value: undefined };
  const cell = (table, i, name) => readCell(table.rows[i][index.get(name)] ?? null, pickAll(name));
  const value = (i) => cell(shown, i, column);
  const frame = frameReader(raw, index, anchor);
  const rows = raw.rows.map((_, i) => i);
  if (spec.at !== undefined) {
    const row = rows.find((i) => frame(i) === spec.at);
    return { value: row === undefined ? undefined : value(row) };
  }
  const kept = rows.filter((i) => inWindow(spec.frames, frame(i)) && conditions.every((condition) => meets(condition, (name) => cell(raw, i, name ?? column))));
  return aggregate(spec.agg, kept, { value, frame }, 'row');
}

function eventsReading({ raw, shown }, spec, method, anchor) {
  const index = tableIndex(raw);
  if (!['method', 'frame', 'gameFrame'].every((column) => index.has(column))) return { value: undefined };
  const text = (table, i, column) => table.rows[i][index.get(column)] ?? null;
  const cell = (table, i, name) => {
    const match = EVENT_CELL_RE.exec(name);
    const json = match === null ? null : text(table, i, match[1] !== undefined ? 'args' : 'values');
    if (json === null) return undefined;
    let parsed;
    try {
      parsed = JSON.parse(json);
    } catch {
      return undefined;
    }
    const members = match[3] === '' ? [] : match[3].slice(1).split('.');
    const read = dig(parsed, [match[1] ?? match[2], ...members]);
    return read === '!absent' ? undefined : read;
  };
  const conditions = conditionsOf(spec.where);
  const frame = frameReader(raw, index, anchor);
  const kept = raw.rows.map((_, i) => i).filter((i) => {
    if (text(raw, i, 'method') !== method || !whenHas(text(raw, i, 'when'), spec.when) || !callerHas(text(raw, i, 'caller'), spec.caller) || !inWindow(spec.frames, frame(i))) return false;
    const read = (name) => (typeof name === 'string' ? cell(raw, i, name) : undefined);
    return conditions.every((condition) => meets(condition, read));
  });
  const value = (i) => (typeof spec.cell === 'string' ? cell(shown, i, spec.cell) : undefined);
  const agg = typeof spec.cell === 'string' ? spec.agg : { first: 'firstFrame', last: 'lastFrame' }[spec.agg] ?? spec.agg;
  return aggregate(agg, kept, { value, frame }, 'call');
}

function recordOf(name, script) {
  let record;
  for (const step of [...(script.steps ?? []), ...(script.cleanup ?? [])]) {
    if (isPlainObject(step) && isPlainObject(step.record) && step.record.name === name) record = step.record;
  }
  return record;
}

const declaredColumn = (record, name) => (Array.isArray(record?.columns) ? record.columns : []).find((each) => each?.name === name);

function anchorText(from) {
  if (parsePath(from.path)?.kind === 'events') return `${from.path}${from.when !== undefined ? ` (${from.when})` : ''}${from.caller !== undefined ? ` from ${from.caller}` : ''}`;
  return `${from.path} ${conditionText(from)}`;
}

function takeReader(take, readTable) {
  let values;
  let identities;
  let script;
  const valuesOf = () => (values ??= takeValues(take.results, take.script));
  const scriptOf = () => {
    if (script !== undefined) return script;
    script = take.script;
    if (!isPlainObject(script)) return script;
    const args = {};
    for (const [name, declared] of Object.entries(isPlainObject(script.args) ? script.args : {})) {
      if (isPlainObject(declared) && declared.default !== undefined) args[name] = declared.default;
    }
    for (const [name, value] of Object.entries(isPlainObject(take.args) ? take.args : {})) if (value !== undefined) args[name] = value;
    const { saved } = valuesOf();
    const fill = (steps) => (Array.isArray(steps)
      ? steps.map((step) => (isPlainObject(step) && step.record !== undefined ? { ...step, record: substitute(substitute(step.record, args, new Set()), saved, new Set()) } : step))
      : steps);
    script = { ...script, steps: fill(script.steps), cleanup: fill(script.cleanup) };
    return script;
  };
  const recordFile = (record, kind) => path.join(take.tryDir, 'records', `${record}.${kind === 'rows' ? 'frames' : 'events'}.tsv`);
  const pickOf = (record) => (name) => declaredColumn(scriptOf() ? recordOf(record, scriptOf()) : undefined, name)?.pick === 'all';

  return async (spec, identity = false) => {
    const parsed = parsePath(spec.path);
    if (take === null || take === undefined || parsed === null) return { value: undefined };
    if (parsed.kind === 'report' || parsed.kind === 'saved') {
      const pick = ({ report, saved }) => (parsed.kind === 'report' ? dig(report, parsed.keys) : given(saved, parsed.name) ? dig(saved[parsed.name], parsed.keys) : undefined);
      const reads = [];
      let readSaved = false;
      for (const [steps, records] of [[take.script?.steps, take.results?.results], [take.script?.cleanup, take.results?.cleanup]]) {
        (Array.isArray(steps) ? steps : []).forEach((step, i) => {
          const record = records?.[i];
          if (!isPlainObject(record) || !isPlainObject(step)) return;
          if (record.reportLifted) reads.push(step.read !== undefined);
          if (parsed.kind === 'saved' && step.save === parsed.name && record.success) readSaved = step.read !== undefined;
        });
      }
      const fromRead = parsed.kind === 'saved' ? readSaved : reads[Array.isArray(take.results?.report) ? Number(parsed.keys[0]) : 0] === true;
      const declared = (value) => (fromRead && value === '!absent' ? undefined : value);
      const raw = declared(pick(valuesOf()));
      const shown = declared(pick(identity ? (identities ??= identityValues(valuesOf())) : valuesOf()));
      if (spec.agg === undefined) return { value: shown };
      if (!Array.isArray(raw) || !Array.isArray(shown)) return { value: undefined };
      const kept = raw.map((_, i) => i).filter((i) => conditionsOf(spec.where).every((condition) => meets(condition, (name) => dig(raw[i], memberKeys(name)))));
      return aggregate(spec.agg, kept, { value: (i) => dig(shown[i], memberKeys(spec.cell)) }, 'element');
    }
    if (typeof take.tryDir !== 'string') return { value: undefined };
    if (scriptOf() && declaration(parsed, spec, scriptOf()).problem) return { value: undefined };
    if (!isPlainObject(spec.from) && namedFrames(spec).length > 0) {
      const frames = await readTable(recordFile(parsed.record, 'rows'), false);
      const past = frames === null ? undefined : namedFrames(spec).find((frame) => frame < 0 || frame >= frames.rows.length);
      if (past !== undefined) return { value: undefined, note: `record "${parsed.record}" has ${frames.rows.length} rows and the item names frame ${past}`, fails: true };
    }
    let anchor = null;
    if (isPlainObject(spec.from)) {
      const { from } = spec;
      const fromParsed = parsePath(from.path);
      const readable = (fromParsed?.kind === 'rows' || fromParsed?.kind === 'events') && !(scriptOf() && declaration(fromParsed, from, scriptOf()).problem);
      const fromTable = readable ? await readTable(recordFile(fromParsed.record, fromParsed.kind), false) : null;
      if (fromTable !== null) {
        const index = tableIndex(fromTable);
        const text = (row, column) => row[index.get(column)] ?? null;
        let row;
        if (fromParsed.kind === 'rows') {
          if (index.has(fromParsed.column)) {
            const pickAll = pickOf(fromParsed.record)(fromParsed.column);
            row = fromTable.rows.find((each) => meets(from, () => readCell(text(each, fromParsed.column), pickAll)));
          }
        } else if (index.has('method')) {
          row = fromTable.rows.find((each) => text(each, 'method') === fromParsed.method && whenHas(text(each, 'when'), from.when) && callerHas(text(each, 'caller'), from.caller));
        }
        const frame = row === undefined || !index.has('gameFrame') ? undefined : cellValue(text(row, 'gameFrame'));
        if (isNumber(frame)) anchor = frame;
      }
      if (anchor === null) return { value: undefined, note: `the anchor never held: ${anchorText(spec.from)}`, fails: true };
    }
    const file = recordFile(parsed.record, parsed.kind);
    const raw = await readTable(file, false);
    if (raw === null) return { value: undefined };
    const tables = { raw, shown: identity ? await readTable(file, true) : raw };
    return parsed.kind === 'rows' ? rowsReading(tables, spec, parsed.column, pickOf(parsed.record), anchor) : eventsReading(tables, spec, parsed.method, anchor);
  };
}

function conditionText(condition) {
  if (UNARY_OPS.includes(condition.op)) return String(condition.op);
  return `${condition.op} ${isPlainObject(condition.to) ? condition.to.cell : JSON.stringify(condition.value)}`;
}

function describe(spec) {
  let text = String(spec.path);
  if (spec.when !== undefined) text += ` (${spec.when})`;
  if (spec.at !== undefined) text += ` at ${spec.at}`;
  else if (spec.agg !== undefined) text += ` ${spec.agg}`;
  if (spec.cell !== undefined) text += ` of ${spec.cell}`;
  if (Array.isArray(spec.frames)) text += ` over ${spec.frames[0]}..${spec.frames[1] ?? 'end'}`;
  if (spec.caller !== undefined) text += ` from ${spec.caller}`;
  const conditions = conditionsOf(spec.where);
  if (conditions.length > 0) text += ` where ${conditions.map((condition) => `${condition.cell !== undefined ? `${condition.cell} ` : ''}${conditionText(condition)}`).join(' and ')}`;
  if (isPlainObject(spec.from)) text += ` since ${anchorText(spec.from)}`;
  return text;
}

export async function judgeExpect(items, side, take, otherTake, leftOut = () => false) {
  if (!Array.isArray(items)) return [];
  const tables = new Map();
  const identityTables = new Map();
  const readTable = (file, identity) => {
    if (!tables.has(file)) {
      tables.set(file, readTsv(file).catch((err) => {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
        throw err;
      }));
    }
    if (!identity) return tables.get(file);
    if (!identityTables.has(file)) identityTables.set(file, tables.get(file).then((table) => (table === null ? null : identityTable(table))));
    return identityTables.get(file);
  };
  const own = takeReader(take, readTable);
  const others = new Map();
  const readerFor = (play) => {
    if (play === undefined) return own;
    if (!others.has(play)) others.set(play, takeReader(otherTake?.(play) ?? null, readTable));
    return others.get(play);
  };
  const judged = [];
  for (const item of items) {
    if (!isPlainObject(item) || (item.on !== side && item.on !== '*')) continue;
    const unary = UNARY_OPS.includes(item.op);
    const relative = !unary && isPlainObject(item.to);
    let text = item.text;
    if (typeof text !== 'string') {
      text = `${describe(item)} ${item.op}`;
      if (!unary) {
        text += relative ? ` to ${item.to.play !== undefined ? `${item.to.play}:` : ''}${describe(item.to)}` : ` ${JSON.stringify(item.value)}`;
        if (item.times !== undefined) text += ` × ${item.times}`;
        if (item.plus !== undefined) text += ` + ${item.plus}`;
        if (item.op === 'approx' && item.tolerance !== undefined) text += ` ± ${item.tolerance}`;
      }
    }
    if (relative && item.to.play !== undefined && leftOut(item.to.play)) {
      judged.push({ text, holds: null, seen: null, reason: `play "${item.to.play}" was left out of the run by --only` });
      continue;
    }
    const left = await own(item);
    const scaled = (value) => {
      if (isNumber(value)) return value * (item.times ?? 1) + (item.plus ?? 0);
      return item.times !== undefined || item.plus !== undefined ? undefined : value;
    };
    let right = { value: unary ? undefined : item.value };
    let across = false;
    if (relative) {
      const read = await readerFor(item.to.play)(item.to);
      right = { ...read, value: scaled(read.value) };
      const other = item.to.play === undefined ? take : otherTake?.(item.to.play) ?? null;
      across = other !== null && other.tryDir !== take?.tryDir;
    }
    const shown = (reading) => reading.note ?? orNull(reading.value);
    const seen = relative ? { left: shown(left), right: shown(right) } : shown(left);
    let held = false;
    if (!left.fails && !right.fails) {
      held = across
        ? holds(item.op, (await own(item, true)).value, scaled((await readerFor(item.to.play)(item.to, true)).value), item.tolerance)
        : holds(item.op, left.value, right.value, item.tolerance);
    }
    judged.push({ text, holds: held, seen });
  }
  return judged;
}

function unknownKeys(spec, keys, where) {
  return Object.keys(spec).filter((key) => !keys.includes(key)).map((key) => `${where}unknown key "${key}" (allowed: ${keys.join(', ')})`);
}

function conditionProblems(condition, where, compared = ['value']) {
  const problems = [];
  const count = compared.filter((key) => given(condition, key)).length;
  const named = compared.map((key) => `"${key}"`);
  if (condition.op === 'approx') problems.push(`${where}"approx" cannot be a condition's op`);
  else if (!CONDITION_OPS.includes(condition.op)) problems.push(`${where}"op" must be one of ${CONDITION_OPS.join(', ')}, got ${JSON.stringify(condition.op)}`);
  else if (UNARY_OPS.includes(condition.op) && count > 0) problems.push(`${where}"${condition.op}" takes no ${named.join(' or ')}`);
  else if (!UNARY_OPS.includes(condition.op) && count !== 1) problems.push(`${where}"${condition.op}" takes ${named.length > 1 ? `exactly one of ${named.join(' and ')}` : `a ${named[0]}`}`);
  return problems;
}

function cellFormProblem(cell, kind, where, defaulted) {
  if (cell === undefined && (defaulted || kind === undefined)) return null;
  if (kind === 'rows' && (typeof cell !== 'string' || !COLUMN_RE.test(cell))) return `${where}"cell" on a rows path must be a column of the record, got ${JSON.stringify(cell)}`;
  if (kind === 'events' && (typeof cell !== 'string' || !EVENT_CELL_RE.test(cell))) {
    return `${where}"cell" on an events path must be args.<i> or values.<name>, either followed by .<member> or .<index> steps, got ${JSON.stringify(cell)}`;
  }
  if ((kind === 'report' || kind === 'saved') && (typeof cell !== 'string' || cell.split('.').some((key) => key === ''))) return `${where}"cell" on a report or saved path must be a member path into each element, got ${JSON.stringify(cell)}`;
  return null;
}

function frameUnit(spec) {
  const parsed = parsePath(spec.path);
  if (parsed?.kind === 'events') return (spec.agg === 'first' || spec.agg === 'last') && typeof spec.cell !== 'string' ? 'frame' : null;
  if (parsed?.kind !== 'rows') return null;
  if (spec.agg === 'firstFrame' || spec.agg === 'lastFrame') return 'frame';
  if (!Object.hasOwn(FRAME_UNITS, parsed.column)) return null;
  return given(spec, 'at') || FRAME_VALUE_AGGS.includes(spec.agg) ? parsed.column : null;
}

const picksAll = (scripts) => (path, cell) => {
  const parsed = parsePath(path);
  return parsed?.kind === 'rows' && Object.values(scripts ?? {}).some((script) => script && declaredColumn(recordOf(parsed.record, script), cell ?? parsed.column)?.pick === 'all');
};

function specProblems(spec, keys, base, pickAll = () => false) {
  const where = `${base}: `;
  const problems = unknownKeys(spec, keys, where);
  const parsed = parsePath(spec.path);
  if (parsed === null) {
    problems.push(`${where}"path" must be report.<path>, report.<i>.<path>, saved.<name>[.<path>], rows.<record>.<column> or events.<record>.<method>, got ${JSON.stringify(spec.path)}`);
  }
  const kind = parsed?.kind;
  const values = kind === 'report' || kind === 'saved';
  const hasAt = given(spec, 'at');
  const hasAgg = given(spec, 'agg');
  const hasFrom = given(spec, 'from');
  if (hasAt && !Number.isInteger(spec.at)) problems.push(`${where}"at" must be an integer frame, got ${JSON.stringify(spec.at)}`);
  if (kind === 'rows') {
    if (hasAt === hasAgg) problems.push(`${where}a rows path takes exactly one of "at" and "agg"`);
    if (hasAgg && !ROW_AGGS.includes(spec.agg)) problems.push(`${where}"agg" on a rows path must be one of ${ROW_AGGS.join(', ')}, got ${JSON.stringify(spec.agg)}`);
  } else if (kind === 'events') {
    if (hasAt) problems.push(`${where}an events path takes no "at"`);
    if (!hasAgg) problems.push(`${where}an events path takes "agg" (${EVENT_AGGS.join(', ')})`);
    else if (!EVENT_AGGS.includes(spec.agg)) problems.push(`${where}"agg" on an events path must be one of ${EVENT_AGGS.join(', ')}, got ${JSON.stringify(spec.agg)}`);
    else if (LIST_AGGS.includes(spec.agg) && !given(spec, 'cell')) problems.push(`${where}"${spec.agg}" on an events path takes "cell": args.<i> or values.<name>`);
  } else if (values) {
    if (hasAt) problems.push(`${where}"at" goes only on a rows path`);
    if (hasAgg && !VALUE_AGGS.includes(spec.agg)) problems.push(`${where}"agg" on a report or saved path must be one of ${VALUE_AGGS.join(', ')}, got ${JSON.stringify(spec.agg)}`);
  }
  if (given(spec, 'frames')) {
    const { frames } = spec;
    if (!Array.isArray(frames) || frames.length !== 2 || !Number.isInteger(frames[0]) || !(frames[1] === null || Number.isInteger(frames[1])) || frames[0] > (frames[1] ?? Infinity)) {
      problems.push(`${where}"frames" must be two integers [from, to] with from <= to, to null for the record's end, got ${JSON.stringify(frames)}`);
    } else if (frames[0] < 0 && !hasFrom) {
      problems.push(`${where}"frames" starts at ${frames[0]}, before the record's first frame, which only an item with "from" may do`);
    }
    if (!hasAgg) problems.push(`${where}"frames" goes only with "agg"`);
    else if (values) problems.push(`${where}"frames" goes only on a rows or events path`);
  }
  if (given(spec, 'caller')) {
    if (typeof spec.caller !== 'string' || !CALLER_RE.test(spec.caller)) {
      problems.push(`${where}"caller" must be ${CALLER_FORM}, got ${JSON.stringify(spec.caller)}`);
    }
    if (kind !== undefined && kind !== 'events') problems.push(`${where}"caller" goes only on an events path`);
  }
  if (given(spec, 'when')) {
    if (!WHENS.includes(spec.when)) problems.push(`${where}"when" must be before or after, got ${JSON.stringify(spec.when)}`);
    if (kind !== undefined && kind !== 'events') problems.push(`${where}"when" goes only on an events path`);
  }
  const { from, where: condition } = spec;
  const fromAt = `${base}.from: `;
  if (hasFrom && !isPlainObject(from)) problems.push(`${fromAt}must be an object`);
  else if (hasFrom) {
    problems.push(...unknownKeys(from, FROM_KEYS, fromAt));
    const anchor = parsePath(from.path)?.kind;
    if (anchor !== 'rows' && anchor !== 'events') {
      problems.push(`${fromAt}"path" must be rows.<record>.<column> or events.<record>.<method>, got ${JSON.stringify(from.path)}`);
    } else if (anchor === 'rows') {
      if (!given(from, 'op')) problems.push(`${fromAt}a rows anchor takes a condition: "op", and "value" unless the op is exists or absent`);
      else problems.push(...conditionProblems(from, fromAt));
      if (from.value === '' && !pickAll(from.path)) problems.push(`${fromAt}${EMPTY_CELL}`);
      if (given(from, 'caller')) problems.push(`${fromAt}"caller" goes only on an events anchor`);
      if (given(from, 'when')) problems.push(`${fromAt}"when" goes only on an events anchor`);
    } else if (given(from, 'op') || given(from, 'value')) {
      problems.push(`${fromAt}an events anchor is the event's first call and takes no "op" or "value"`);
    }
    if (given(from, 'when') && !WHENS.includes(from.when)) problems.push(`${fromAt}"when" must be before or after, got ${JSON.stringify(from.when)}`);
    if (given(from, 'caller') && (typeof from.caller !== 'string' || !CALLER_RE.test(from.caller))) {
      problems.push(`${fromAt}"caller" must be ${CALLER_FORM}, got ${JSON.stringify(from.caller)}`);
    }
  }
  if (hasFrom && values) problems.push(`${where}"from" goes only on a rows or events path`);
  if (given(spec, 'where') && !hasAgg) problems.push(`${where}"where" goes only with "agg"`);
  if (Array.isArray(condition) && condition.length === 0) problems.push(`${base}.where: must hold at least one condition`);
  const conditions = !given(spec, 'where') ? [] : Array.isArray(condition) ? condition.map((each, i) => [each, `${base}.where[${i}]: `]) : [[condition, `${base}.where: `]];
  for (const [each, at] of conditions) {
    if (!isPlainObject(each)) {
      problems.push(`${at}must be an object`);
      continue;
    }
    problems.push(...unknownKeys(each, WHERE_KEYS, at), ...conditionProblems(each, at, ['value', 'to']));
    if (kind === 'rows' && each.value === '' && !pickAll(spec.path, each.cell)) problems.push(`${at}${EMPTY_CELL}`);
    if (kind === 'events' && !given(each, 'cell')) problems.push(`${at}an events path's "where" takes "cell": args.<i> or values.<name>`);
    else {
      const problem = cellFormProblem(each.cell, kind, at, true);
      if (problem) problems.push(problem);
    }
    if (given(each, 'to') && !isPlainObject(each.to)) problems.push(`${at}"to" must be {cell}, got ${JSON.stringify(each.to)}`);
    else if (given(each, 'to')) {
      problems.push(...unknownKeys(each.to, ['cell'], `${at.slice(0, -2)}.to: `));
      const problem = cellFormProblem(each.to.cell, kind, `${at.slice(0, -2)}.to: `, false);
      if (problem) problems.push(problem);
      const [left, right] = [each.cell ?? parsed?.column, each.to.cell];
      if (kind === 'rows' && left !== right && Object.hasOwn(FRAME_UNITS, left) && Object.hasOwn(FRAME_UNITS, right)) {
        problems.push(`${at}compares ${left} (${FRAME_UNITS[left]}) with ${right} (${FRAME_UNITS[right]}): ${WHERE_FIX}`);
      }
    }
  }
  if (given(spec, 'cell')) {
    if (kind === 'rows') problems.push(`${where}"cell" goes only on an events, report or saved path: a rows path reads its own column`);
    else if (kind === 'events' && !EVENT_CELL_AGGS.includes(spec.agg)) problems.push(`${where}"cell" on an events path goes only with agg ${EVENT_CELL_AGGS.join(', ')}`);
    else if (values && !LIST_AGGS.includes(spec.agg)) problems.push(`${where}"cell" on a report or saved path goes only with agg ${LIST_AGGS.join(', ')}`);
    const problem = kind === 'rows' ? null : cellFormProblem(spec.cell, kind, where, false);
    if (problem) problems.push(problem);
  }
  return problems;
}

function declaration(parsed, spec, script) {
  const record = recordOf(parsed.record, script);
  if (record === undefined) return { problem: `the script has no record "${parsed.record}"` };
  if (parsed.kind === 'rows') {
    if (FRAME_COLUMNS.includes(parsed.column)) return { record };
    const column = declaredColumn(record, parsed.column);
    return column ? { record, column } : { problem: `record "${parsed.record}" has no column "${parsed.column}"` };
  }
  const named = (Array.isArray(record.events) ? record.events : [])
    .filter((entry) => (typeof entry === 'string' ? entry : entry?.method) === parsed.method);
  if (named.length === 0) return { problem: `record "${parsed.record}" declares no event "${parsed.method}"` };
  const whenOf = (entry) => (isPlainObject(entry) && entry.when !== undefined ? entry.when : 'before');
  if (spec.when === undefined && WHENS.every((when) => named.some((entry) => whenOf(entry) === when))) {
    return { problem: `record "${parsed.record}" declares event "${parsed.method}" both before and after the call, so a read of it takes "when": "before" or "when": "after"` };
  }
  const declarations = spec.when === undefined ? named : named.filter((entry) => whenOf(entry) === spec.when);
  if (declarations.length === 0) return { problem: `record "${parsed.record}" declares event "${parsed.method}" only ${whenOf(named[0])} the call, not ${spec.when} it` };
  if (spec.caller !== undefined && !declarations.some((entry) => isPlainObject(entry) && entry.caller === true)) {
    return { problem: `"caller" needs event "${parsed.method}" of record "${parsed.record}" declared with caller: true` };
  }
  return { record, declarations };
}

function cellProblem(parsed, cell, found) {
  if (parsed.kind === 'rows') {
    return typeof cell !== 'string' || FRAME_COLUMNS.includes(cell) || declaredColumn(found.record, cell) ? null : `record "${parsed.record}" has no column "${cell}"`;
  }
  const name = typeof cell === 'string' ? EVENT_CELL_RE.exec(cell)?.[2] : undefined;
  if (name === undefined) return null;
  const declared = found.declarations.some((entry) => isPlainObject(entry) && Array.isArray(entry.values) && entry.values.some((value) => value?.name === name));
  return declared ? null : `event "${parsed.method}" of record "${parsed.record}" declares no value "${name}"`;
}

function scriptProblems(spec, script, base, place) {
  const problems = [];
  const parsed = parsePath(spec.path);
  const steps = [...(script.steps ?? []), ...(script.cleanup ?? [])].filter(isPlainObject);
  if (parsed?.kind === 'saved' && !steps.some((step) => step.save === parsed.name)) problems.push(`${base}: ${place}no step saves a value "${parsed.name}"`);
  if (parsed?.kind === 'report' && !steps.some((step) => step.report === true)) problems.push(`${base}: ${place}no step lifts a report (report: true)`);
  if (parsed?.kind === 'rows' || parsed?.kind === 'events') {
    const found = declaration(parsed, spec, script);
    if (found.problem) problems.push(`${base}: ${place}${found.problem}`);
    else {
      const { seconds } = found.record;
      const count = typeof seconds === 'number' ? Math.round(seconds * CLIP_FPS) : Infinity;
      const past = given(spec, 'from') ? undefined : namedFrames(spec).find((frame) => frame >= count || (frame < 0 && frame === spec.at));
      if (past !== undefined) problems.push(`${base}: ${place}record "${parsed.record}" records ${count === Infinity ? 'frames from 0' : `frames 0 to ${count - 1}`}, so frame ${past} is none of them`);
      const listed = Array.isArray(spec.where);
      [spec.where].flat().forEach((condition, i) => {
        if (!isPlainObject(condition)) return;
        const at = `${base}.where${listed ? `[${i}]` : ''}`;
        const cellAt = cellProblem(parsed, condition.cell, found);
        if (cellAt) problems.push(`${at}: ${place}${cellAt}`);
        const toAt = isPlainObject(condition.to) ? cellProblem(parsed, condition.to.cell, found) : null;
        if (toAt) problems.push(`${at}.to: ${place}${toAt}`);
      });
      const valueProblem = parsed.kind === 'events' && given(spec, 'cell') ? cellProblem(parsed, spec.cell, found) : null;
      if (valueProblem) problems.push(`${base}: ${place}${valueProblem}`);
    }
  }
  const anchor = isPlainObject(spec.from) ? parsePath(spec.from.path) : null;
  if (anchor?.kind === 'rows' || anchor?.kind === 'events') {
    const { problem } = declaration(anchor, spec.from, script);
    if (problem) problems.push(`${base}.from: ${place}${problem}`);
  }
  return problems;
}

export function expectProblems(items, { at, plays, sides, playId, scripts, playScripts }) {
  if (!Array.isArray(items)) return [`${at}: must be an array, got ${JSON.stringify(items)}`];
  const ownSides = playSides((plays ?? []).find((play) => play?.id === playId) ?? {}, sides);
  const problems = [];
  items.forEach((item, index) => {
    const base = `${at}[${index}]`;
    const where = `${base}: `;
    if (!isPlainObject(item)) {
      problems.push(`${where}must be an object`);
      return;
    }
    problems.push(...specProblems(item, ITEM_KEYS, base, picksAll(scripts)));
    let applies = [];
    if (item.on === '*') applies = ownSides;
    else if (typeof item.on === 'string' && sides.includes(item.on)) {
      if (ownSides.includes(item.on)) applies = [item.on];
      else problems.push(`${where}"on" names side "${item.on}", which the play does not run on`);
    } else problems.push(`${where}"on" must be a side of the run (${sides.join(', ')}) or "*", got ${JSON.stringify(item.on)}`);
    const unary = UNARY_OPS.includes(item.op);
    if (!EXPECT_OPS.includes(item.op)) problems.push(`${where}"op" must be one of ${EXPECT_OPS.join(', ')}, got ${JSON.stringify(item.op)}`);
    const hasValue = given(item, 'value');
    const hasTo = given(item, 'to');
    if (unary && (hasValue || hasTo)) problems.push(`${where}"${item.op}" takes neither "value" nor "to"`);
    if (!unary && EXPECT_OPS.includes(item.op) && hasValue === hasTo) problems.push(`${where}"${item.op}" takes exactly one of "value" and "to"`);
    if ([item.value].flat().includes('') && parsePath(item.path)?.kind === 'rows' && !picksAll(scripts)(item.path)) problems.push(`${where}${EMPTY_CELL}`);
    if (item.op === 'approx' && !given(item, 'tolerance')) problems.push(`${where}"approx" needs "tolerance"`);
    if (given(item, 'tolerance')) {
      if (!isNumber(item.tolerance) || item.tolerance < 0) problems.push(`${where}"tolerance" must be a number >= 0, got ${JSON.stringify(item.tolerance)}`);
      if (item.op !== 'approx') problems.push(`${where}"tolerance" goes only with "approx"`);
    }
    for (const key of ['times', 'plus']) {
      if (!given(item, key)) continue;
      if (!isNumber(item[key])) problems.push(`${where}"${key}" must be a number, got ${JSON.stringify(item[key])}`);
      if (!hasTo) problems.push(`${where}"${key}" goes only with "to"`);
    }
    if (given(item, 'text') && typeof item.text !== 'string') problems.push(`${where}"text" must be a string`);
    const toBase = `${base}.to`;
    let toScripts = null;
    let toPlace = '';
    if (hasTo) {
      if (!isPlainObject(item.to)) problems.push(`${toBase}: must be an object`);
      else {
        problems.push(...specProblems(item.to, TO_KEYS, toBase, picksAll(given(item.to, 'play') && item.to.play !== playId ? playScripts?.(item.to.play) : scripts)));
        const [mine, theirs] = [frameUnit(item), frameUnit(item.to)];
        if (mine !== null && theirs !== null && mine !== theirs) {
          problems.push(`${where}compares ${FRAME_UNITS[mine]} (${describe(item)}) with ${FRAME_UNITS[theirs]} (${describe(item.to)}): ${FRAME_FIX}`);
        }
        if (given(item.to, 'play')) {
          const target = (plays ?? []).find((play) => play?.id === item.to.play);
          if (target === undefined) problems.push(`${toBase}: "play" must name a play of the check, got ${JSON.stringify(item.to.play)}`);
          else {
            const missing = applies.filter((side) => !playSides(target, sides).includes(side));
            if (missing.length > 0) problems.push(`${toBase}: play "${item.to.play}" does not run on side ${missing.join(', ')}`);
          }
        }
        const toPlay = given(item.to, 'play') ? item.to.play : playId;
        toScripts = toPlay === playId ? scripts : playScripts?.(toPlay) ?? null;
        if (toPlay !== playId) toPlace = `play "${toPlay}" `;
      }
    }
    for (const side of applies) {
      if (scripts?.[side]) problems.push(...scriptProblems(item, scripts[side], base, `on side ${side}: `));
      if (toScripts?.[side]) problems.push(...scriptProblems(item.to, toScripts[side], toBase, `${toPlace}on side ${side}: `));
    }
  });
  return problems;
}

export function expectedCallers(plays, playId, side) {
  const callers = [];
  const take = (spec) => {
    const parsed = parsePath(spec.path);
    if (parsed?.kind !== 'events' || typeof spec.caller !== 'string' || !CALLER_RE.test(spec.caller)) return;
    if (!callers.some((each) => each.record === parsed.record && each.caller === spec.caller)) callers.push({ record: parsed.record, caller: spec.caller });
  };
  for (const play of Array.isArray(plays) ? plays : []) {
    for (const item of Array.isArray(play?.expect) ? play.expect : []) {
      if (!isPlainObject(item) || (item.on !== side && item.on !== '*')) continue;
      const named = [];
      if (play.id === playId) named.push(item);
      if (isPlainObject(item.to) && (item.to.play ?? play.id) === playId) named.push(item.to);
      for (const spec of named) {
        take(spec);
        if (isPlainObject(spec.from)) take(spec.from);
      }
    }
  }
  return callers;
}

export function reportProblems(play, scripts, sides, at) {
  const problems = [];
  const items = Array.isArray(play?.expect) ? play.expect : [];
  for (const side of playSides(play ?? {}, sides)) {
    const script = scripts?.[side];
    if (!script) continue;
    const lifts = [...(script.steps ?? []), ...(script.cleanup ?? [])].some((step) => isPlainObject(step) && step.report === true);
    if (!lifts) continue;
    const named = items.some((item) => isPlainObject(item) && (item.on === side || item.on === '*')
      && typeof item.path === 'string' && item.path.startsWith('report.'));
    if (!named) problems.push(`${at}: on side ${side}: a step lifts a report (report: true), so "expect" must name a report.<path> for this side`);
  }
  return problems;
}
