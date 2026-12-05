import { readTsv } from './tsv.js';
import { columnUnion, sideReader, tableDifferences } from './frames.js';

export async function compareEvents(output, aFile, bFile, { allowance = {}, aOrigin = null, bOrigin = null } = {}) {
  const aTable = await readTsv(aFile);
  const bTable = await readTsv(bFile);
  const columns = columnUnion(aTable.header, bTable.header, allowance);
  const a = sideReader(aTable, columns, aOrigin ?? undefined);
  const b = sideReader(bTable, columns, bOrigin ?? undefined);
  const found = tableDifferences(a, b, columns, allowance, { place: (row) => ({ row }), oneSidedColumn: 'method' });
  return { kind: 'events', output, rows: { a: a.rows, b: b.rows }, ...found };
}
