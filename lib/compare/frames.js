import { identityTable } from './identity.js';
import { cellValue, readTsv } from './tsv.js';

export const LISTED_DIFFERENCES = 50;

export function columnUnion(aHeader, bHeader, allowance, skip = []) {
  return [...new Set([...aHeader, ...bHeader])].filter((column) => !skip.includes(column) && allowance[column] !== 'ignore');
}

export function tableReader({ header, rows }, origin) {
  const index = new Map(header.map((column, i) => [column, i]));
  const given = origin === undefined ? rows[0]?.[index.get('gameFrame')] ?? null : origin;
  const base = typeof given === 'number' ? given : cellValue(given);
  return (row, column) => {
    const cell = rows[row]?.[index.get(column)] ?? null;
    if (column !== 'gameFrame' || cell === null || typeof base !== 'number') return cell;
    const value = cellValue(cell);
    return typeof value === 'number' ? String(value - base) : cell;
  };
}

export function sideReader(table, columns, origin) {
  const skip = (column) => !columns.includes(column);
  return { rows: table.rows.length, cell: tableReader(table, origin), key: tableReader(identityTable(table, skip), origin) };
}

export function tableDifferences(a, b, columns, allowance, { place, oneSidedColumn }) {
  const beyond = [];
  const allowed = [];
  let beyondCount = 0;
  let allowedCount = 0;
  const note = (list, difference) => {
    if (list.length < LISTED_DIFFERENCES) list.push(difference);
  };
  for (let row = 0; row < Math.max(a.rows, b.rows); row++) {
    if (row >= a.rows || row >= b.rows) {
      beyondCount++;
      note(beyond, { ...place(row), column: null, a: a.cell(row, oneSidedColumn), b: b.cell(row, oneSidedColumn) });
      continue;
    }
    for (const column of columns) {
      const aKey = a.key(row, column);
      const bKey = b.key(row, column);
      if (aKey === bKey) continue;
      const aValue = cellValue(aKey);
      const bValue = cellValue(bKey);
      const numbers = typeof aValue === 'number' && typeof bValue === 'number';
      if (numbers && aValue === bValue) continue;
      const room = allowance[column];
      const within = numbers && typeof room === 'number' && room >= 0 && Math.abs(aValue - bValue) <= room;
      const difference = { ...place(row), column, a: a.cell(row, column), b: b.cell(row, column) };
      if (within) {
        allowedCount++;
        note(allowed, difference);
      } else {
        beyondCount++;
        note(beyond, difference);
      }
    }
  }
  if (beyondCount > 0) return { differing: beyondCount, differences: beyond, verdict: 'differs' };
  return { differing: allowedCount, differences: allowed, verdict: allowedCount > 0 ? 'differs-as-allowed' : 'match' };
}

export async function compareFrames(output, aFile, bFile, allowance = {}) {
  const aTable = await readTsv(aFile);
  const bTable = await readTsv(bFile);
  const columns = columnUnion(aTable.header, bTable.header, allowance, ['realMs']);
  const a = sideReader(aTable, columns);
  const b = sideReader(bTable, columns);
  const place = (row) => {
    const cell = a.cell(row, 'frame') ?? b.cell(row, 'frame');
    return { frame: cell === null ? null : Number(cell) };
  };
  const found = tableDifferences(a, b, columns, allowance, { place, oneSidedColumn: 'frame' });
  return { kind: 'frames', output, columns, allowance, rows: { a: a.rows, b: b.rows }, ...found };
}
