import { createHash } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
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
  ...Object.fromEntries(readdirSync(path.join(LIB_DIR, 'includes')).map((file) => /^([A-Za-z_][A-Za-z0-9_]*)\.cs$/.exec(file)).filter(Boolean)
    .sort((a, b) => a[1].localeCompare(b[1])).map(([file, name]) => [name, path.join(LIB_DIR, 'includes', file)])),
};

export const LEVEL_SEED_RESTORE_SLOT = 'unity-inspector-mcp.level-seed.restore';
export const LEVEL_SEED_RESIDENT_SLOT = 'UnityInspector.LevelSeed.Resident';
export const LEVEL_SEED_UNHOOK_CODE = `try { var restore = System.AppDomain.CurrentDomain.GetData("${LEVEL_SEED_RESTORE_SLOT}") as System.Action; `
  + `if (restore != null) restore(); System.AppDomain.CurrentDomain.SetData("${LEVEL_SEED_RESTORE_SLOT}", null); } `
  + `finally { var resident = System.AppDomain.CurrentDomain.GetData("${LEVEL_SEED_RESIDENT_SLOT}") as object[]; `
  + `if (resident != null) ((System.Type)resident[1]).GetMethod("Deactivate").Invoke(null, null); }`;
export const OPAQUE_ORDER_RESIDENT_SLOT = 'UnityInspector.OpaqueOrder.Resident';
export const OPAQUE_ORDER_LET_CODE = `var resident = System.AppDomain.CurrentDomain.GetData("${OPAQUE_ORDER_RESIDENT_SLOT}") as object[]; `
  + `if (resident != null) ((System.Type)resident[1]).GetMethod("Hold").Invoke(null, new object[] { false });`;
const SOURCE_HASH_TOKEN = '@source-hash@';
const LEVEL_SEED_SLICE_MS = 3000;
export const opaqueOrderHoldCode = () => `${classSource('OpaqueOrder')}\nOpaqueOrder.Hold(true);`;
export const LEVEL_SEED_SLICE_CODE = `return LevelSeed.InstallStep(${LEVEL_SEED_SLICE_MS});`;
const LEVEL_SEED_STALLS = 3;

export async function installLevelSeed(client, { signal = null, afterSlice = null } = {}) {
  let progress = null;
  let stage = null;
  let last = null;
  let stalls = 0;
  while (!signal?.aborted) {
    const reply = await client.sendCommand('execute_code', { code: LEVEL_SEED_SLICE_CODE });
    if (afterSlice) await afterSlice();
    let moved = false;
    if (reply?.success === false) {
      if (reply.stopped !== true && reply.mainThreadAnswered !== false) throw new Error(String(reply.error ?? 'the install failed'));
      last = String(reply.error ?? JSON.stringify(reply));
    } else {
      const step = JSON.parse(reply?.result);
      if (step.done) return;
      moved = progress === null || step.progress > progress;
      ({ progress, stage } = step);
      last = reply.result;
    }
    stalls = moved ? 0 : stalls + 1;
    if (stalls >= LEVEL_SEED_STALLS) {
      throw new Error(`the install moved no further in ${LEVEL_SEED_STALLS} slices in a row, ${stage ? `at its ${stage} stage` : 'with no slice answering'}; the last slice answered: ${last}`);
    }
  }
}

const INCLUDE_LINE = /^[ \t]*\/\/ #include (\S+)[ \t]*\r?$/;
const TAIL_LINE = /^[ \t]*\}?[ \t]*\r?$/;

export function classSource(name) {
  const source = readFileSync(INCLUDE_SOURCES[name], 'utf-8');
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
  return `public class ${name}\n{\n${source.replaceAll(SOURCE_HASH_TOKEN, hash)}}\n`;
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
