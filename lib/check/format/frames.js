import { isPlainObject } from './shape.js';

export const FRAME_COLUMNS = ['frame', 'realMs', 'centerX', 'centerY', 'broX', 'broY', 'keys', 'flags', 'gameFrame'];
export const EVENT_COLUMNS = ['gameFrame', 'frame', 'method', 'when', 'args', 'values', 'caller'];
const DECLARED_NAME = /^[A-Za-z0-9_]{1,40}$/;
const METHOD = /^[^\s.<(),]+(\.[^\s.<(),]+)*\.[^\s.<(),]+$/;
const CALLER_FRAME = /^(?:[^\s:<>](?:[^:<>\t\r\n]*[^\s:<>])?:)?[^\s:<>]+\.[^\s:<>.]+$/;
const PARAMETERS = /^\((?:[A-Za-z_][\w.]*(?:`\d+)?(?:\[\])*&?(?:,[A-Za-z_][\w.]*(?:`\d+)?(?:\[\])*&?)*)?\)$/;
const NUMBER = /^-?\d+(\.\d+)?(E[+-]?\d+)?$/;
const MAX_CALLER_FRAMES = 8;
const ESCAPES = { t: '\t', n: '\n', r: '\r', '\\': '\\' };

export function isEventMethod(text) {
  if (typeof text !== 'string') return false;
  const open = text.indexOf('(');
  const head = open === -1 ? text : text.slice(0, open);
  let depth = 0;
  for (const c of head) {
    if (c === '[') depth += 1;
    else if (c === ']' && --depth < 0) return false;
    else if (c === ',' && depth === 0) return false;
  }
  return depth === 0 && METHOD.test(head.replace(/,/g, '.')) && !/[[\]]/.test(head.slice(head.lastIndexOf('.'))) && (open === -1 || PARAMETERS.test(text.slice(open)));
}

function rowsOf(text, at, problems) {
  if (typeof text !== 'string') {
    problems.push(`${at}: must be text`);
    return null;
  }
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) {
    problems.push(`${at}: has no header line`);
    return null;
  }
  const header = lines[0].split('\t');
  const rows = [];
  lines.slice(1).forEach((line, i) => {
    const cells = line.split('\t');
    if (cells.length !== header.length) problems.push(`${at} line ${i + 2}: has ${cells.length} cells, the header ${header.length}`);
    else rows.push({ cells: Object.fromEntries(header.map((name, c) => [name, cells[c]])), where: `${at} line ${i + 2}` });
  });
  return { header, rows };
}

function cellProblems(row, column, test, what, problems) {
  if (!test(row.cells[column])) problems.push(`${row.where}: ${column} must be ${what}, got ${JSON.stringify(row.cells[column])}`);
}

const wholeNumber = (cell) => /^-?\d+$/.test(cell);
const numberOrEmpty = (cell) => cell === '' || NUMBER.test(cell);
const json = (cell, accept) => {
  try {
    return accept(JSON.parse(cell.replace(/\\(.)/g, (whole, code) => ESCAPES[code] ?? whole)));
  } catch {
    return false;
  }
};

export function validateFramesTsv(text, { columns = null, at = 'frames.tsv' } = {}) {
  const problems = [];
  const read = rowsOf(text, at, problems);
  if (!read) return problems;
  const fixed = read.header.slice(0, FRAME_COLUMNS.length);
  if (fixed.join('\t') !== FRAME_COLUMNS.join('\t')) {
    problems.push(`${at} line 1: must open with ${FRAME_COLUMNS.join(', ')}, got ${fixed.join(', ')}`);
    return problems;
  }
  const declared = read.header.slice(FRAME_COLUMNS.length);
  const seen = new Set(FRAME_COLUMNS);
  for (const name of declared) {
    if (!DECLARED_NAME.test(name)) problems.push(`${at} line 1: declared column ${JSON.stringify(name)} must match ${DECLARED_NAME.source}`);
    if (seen.has(name)) problems.push(`${at} line 1: column ${JSON.stringify(name)} appears twice`);
    seen.add(name);
  }
  if (columns && declared.join('\t') !== columns.join('\t')) {
    problems.push(`${at} line 1: declared columns must be ${columns.join(', ') || 'none'} in that order, got ${declared.join(', ') || 'none'}`);
  }
  let last = -1;
  for (const row of read.rows) {
    cellProblems(row, 'frame', wholeNumber, 'a whole number', problems);
    cellProblems(row, 'gameFrame', wholeNumber, 'a whole number', problems);
    cellProblems(row, 'realMs', (cell) => NUMBER.test(cell), 'a number', problems);
    for (const column of ['centerX', 'centerY', 'broX', 'broY']) cellProblems(row, column, numberOrEmpty, 'a number or empty', problems);
    const frame = Number(row.cells.frame);
    if (wholeNumber(row.cells.frame) && frame <= last) problems.push(`${row.where}: frame ${frame} does not follow frame ${last}`);
    if (wholeNumber(row.cells.frame)) last = frame;
  }
  return problems;
}

export function validateEventsTsv(text, { at = 'events.tsv' } = {}) {
  const problems = [];
  const read = rowsOf(text, at, problems);
  if (!read) return problems;
  if (read.header.join('\t') !== EVENT_COLUMNS.join('\t')) {
    problems.push(`${at} line 1: must be ${EVENT_COLUMNS.join(', ')}, got ${read.header.join(', ')}`);
    return problems;
  }
  for (const row of read.rows) {
    cellProblems(row, 'gameFrame', wholeNumber, 'a whole number', problems);
    cellProblems(row, 'frame', wholeNumber, 'a whole number', problems);
    cellProblems(row, 'method', isEventMethod, 'Type.Method or Type.Method(P1,P2,...)', problems);
    cellProblems(row, 'when', (cell) => cell === 'before' || cell === 'after', 'before or after', problems);
    cellProblems(row, 'args', (cell) => json(cell, Array.isArray), 'a JSON array', problems);
    cellProblems(row, 'values', (cell) => cell === '' || json(cell, isPlainObject), 'empty or a JSON object', problems);
    cellProblems(row, 'caller', (cell) => cell === '' || (cell.split('<').length <= MAX_CALLER_FRAMES && cell.split('<').every((frame) => CALLER_FRAME.test(frame))),
      `empty or up to ${MAX_CALLER_FRAMES} Assembly:Namespace.Type.Method frames joined by <`, problems);
  }
  return problems;
}
