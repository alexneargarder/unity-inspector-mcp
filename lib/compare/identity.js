const REFERENCE = /^[A-Za-z_][A-Za-z0-9_`]*#(-?[0-9]+)$/;
const STRING_LITERAL = /"(?:[^"\\]|\\.)*"/g;

export function identityMap() {
  const ordinals = new Map();
  const ordinal = (id) => {
    const key = String(Number(id));
    if (!ordinals.has(key)) ordinals.set(key, ordinals.size + 1);
    return ordinals.get(key);
  };
  const value = (text) => {
    const found = typeof text === 'string' ? REFERENCE.exec(text) : null;
    if (!found) return text;
    return `${text.slice(0, text.lastIndexOf('#'))}#${ordinal(found[1])}`;
  };
  const id = (number) => `#${ordinal(number)}`;
  const cell = (text) => {
    if (text === null || text === undefined) return text;
    if (text[0] !== '[' && text[0] !== '{') return value(text);
    return text.replace(STRING_LITERAL, (literal) => {
      const inner = literal.slice(1, -1);
      return REFERENCE.test(inner) ? `"${value(inner)}"` : literal;
    });
  };
  return { value, id, cell };
}

export function identityTable({ header, rows }, skip = () => false) {
  const map = identityMap();
  return { header, rows: rows.map((row) => row.map((text, i) => (skip(header[i]) ? text : map.cell(text)))) };
}
