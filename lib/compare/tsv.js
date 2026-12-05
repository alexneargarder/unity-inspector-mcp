import fs from 'fs/promises';

const ESCAPES = { t: '\t', n: '\n', r: '\r', '\\': '\\' };

export async function readTsv(file) {
  const lines = (await fs.readFile(file, 'utf-8')).split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return { header: [], rows: [] };
  const [first, ...rest] = lines.map((line) => line.split('\t').map((text) => (text === '' ? null : text.replace(/\\(.)/g, (whole, code) => ESCAPES[code] ?? whole))));
  return { header: first, rows: rest };
}

export function cellValue(text) {
  if (text === null || text === undefined) return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text.trim() !== '') {
    const number = Number(text);
    if (Number.isFinite(number)) return number;
  }
  return text;
}
