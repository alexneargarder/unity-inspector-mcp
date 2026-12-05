import { compareClip } from './clip.js';
import { compareEvents } from './events.js';
import { compareFrames } from './frames.js';
import { compareResults } from './results.js';
import { compareStill } from './still.js';
import { cellValue, readTsv } from './tsv.js';

async function eventsOrigin(outputs, name) {
  if (!name.endsWith('-events')) return null;
  const frames = outputs.find((each) => each.name === `${name.slice(0, -'-events'.length)}-frames` && each.kind === 'frames');
  if (!frames) return null;
  const { header, rows } = await readTsv(frames.path);
  const column = header.indexOf('gameFrame');
  const value = column === -1 ? null : cellValue(rows[0]?.[column] ?? null);
  return typeof value === 'number' ? value : null;
}

export async function compareOutputs(a, b, { rows, stills, clips } = {}) {
  const items = [];
  const errors = [];
  const names = [...new Set([...a.outputs, ...b.outputs].map((each) => each.name))];
  for (const name of names) {
    const aOutput = a.outputs.find((each) => each.name === name);
    const bOutput = b.outputs.find((each) => each.name === name);
    if (!aOutput || !bOutput) {
      items.push({ kind: 'file', output: name, on: aOutput ? 'a' : 'b', verdict: 'incomparable' });
      continue;
    }
    try {
      switch (aOutput.kind) {
        case 'frames':
          items.push(await compareFrames(name, aOutput.path, bOutput.path, rows?.allowance ?? {}));
          break;
        case 'events':
          items.push(await compareEvents(name, aOutput.path, bOutput.path, {
            allowance: rows?.allowance ?? {},
            aOrigin: await eventsOrigin(a.outputs, name),
            bOrigin: await eventsOrigin(b.outputs, name),
          }));
          break;
        case 'still':
          items.push(await compareStill(name, aOutput.path, bOutput.path, stills ?? {}));
          break;
        case 'clip':
          items.push(await compareClip(name, aOutput.path, bOutput.path, clips ?? {}));
          break;
        case 'results':
          for (const side of [a, b]) {
            if (!side.values) throw new Error(side.valuesError ?? 'its values could not be read');
          }
          items.push(...compareResults(a.values, b.values));
          break;
        default:
          throw new Error(`output ${name} has an unknown kind ${JSON.stringify(aOutput.kind)}`);
      }
    } catch (err) {
      errors.push({ output: name, message: err.message });
    }
  }
  return { items, errors };
}
