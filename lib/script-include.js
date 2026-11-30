import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url));

export const INCLUDE_SOURCES = {
  PlainBackdrop: path.join(LIB_DIR, 'backdrop.cs'),
  SceneCrop: path.join(LIB_DIR, 'scene-crop.cs'),
  LiveClaim: path.join(LIB_DIR, 'live-claim.cs'),
  LevelSeed: path.join(LIB_DIR, 'level-seed.cs'),
  FreshPool: path.join(LIB_DIR, 'fresh-pool.cs'),
  PhaseClock: path.join(LIB_DIR, 'phase-clock.cs'),
  TieBreak: path.join(LIB_DIR, 'tie-break.cs'),
};

export const LEVEL_SEED_HOOK_ID = 'unity-inspector-mcp.level-seed';
export const LEVEL_SEED_RESTORE_SLOT = 'unity-inspector-mcp.level-seed.restore';
export const LEVEL_SEED_UNHOOK_CODE = `try { var restore = System.AppDomain.CurrentDomain.GetData("${LEVEL_SEED_RESTORE_SLOT}") as System.Action; `
  + `if (restore != null) restore(); System.AppDomain.CurrentDomain.SetData("${LEVEL_SEED_RESTORE_SLOT}", null); } `
  + `finally { new HarmonyLib.Harmony("${LEVEL_SEED_HOOK_ID}").UnpatchAll("${LEVEL_SEED_HOOK_ID}"); }`;

const INCLUDE_LINE = /^[ \t]*\/\/ #include (\S+)[ \t]*\r?$/;
const TAIL_LINE = /^[ \t]*\}?[ \t]*\r?$/;

export function classSource(name) {
  return `public class ${name}\n{\n${readFileSync(INCLUDE_SOURCES[name], 'utf-8')}}\n`;
}

export function includeClasses(scriptSource, names, required = names) {
  const lines = scriptSource.split('\n');
  const at = new Map();
  lines.forEach((line, index) => {
    const match = INCLUDE_LINE.exec(line);
    if (!match) return;
    const name = match[1];
    if (!names.includes(name)) throw new Error(`The script includes "${name}", which is not one of ${names.join(', ')}`);
    if (at.has(name)) throw new Error(`The script has more than one "// #include ${name}" line`);
    at.set(name, index);
  });
  for (const name of required) {
    if (!at.has(name)) throw new Error(`The script has no "// #include ${name}" line to take the ${name} class`);
  }

  const first = Math.min(...at.values());
  const included = new Map([...at].map(([name, index]) => [index, name]));
  for (let index = first; index < lines.length; index++) {
    if (!included.has(index) && !TAIL_LINE.test(lines[index])) {
      throw new Error(`The script has code after its "// #include ${included.get(first)}" line: the include lines must close its class`);
    }
  }
  return lines.map((line, index) => (included.has(index) ? `${classSource(included.get(index))}${line.endsWith('\r') ? '\r' : ''}` : line)).join('\n');
}
