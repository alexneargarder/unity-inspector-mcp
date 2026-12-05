import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import { pngSize } from '../still-image.js';

const STILL_FILE = /^([a-z0-9-]{1,40}|step\d+)-still(\d+)-(\d+)-(?:scene|backdrop)\.png$/;

export const sha256File = async (file) => createHash('sha256').update(await fs.readFile(file)).digest('hex');

export async function tryOutputs({ tryDir, full, steps }) {
  const sizeOf = (file) => {
    try {
      const [width, height] = pngSize(file);
      return { width, height };
    } catch (err) {
      if (err.code) throw err;
      return { width: null, height: null };
    }
  };
  const files = [];
  const problems = [];
  const copy = async (from, name) => {
    await fs.mkdir(path.join(tryDir, 'screenshots'), { recursive: true });
    const to = path.join(tryDir, 'screenshots', name);
    try {
      await fs.copyFile(from, to);
      return to;
    } catch (err) {
      problems.push(`${from} was not copied: ${err.code ?? err.message}`);
      return null;
    }
  };

  for (const key of ['results', 'cleanup']) {
    for (const step of Array.isArray(full[key]) ? full[key] : []) {
      if (step?.command !== 'take_screenshot') continue;
      if (typeof step.result?.path === 'string') await copy(step.result.path, path.basename(step.result.path));
      const image = step.result?.image;
      if (key !== 'results' || typeof image?.path !== 'string') continue;
      const name = steps[step.step - 1]?.image?.name ?? `shot${step.step}`;
      const copied = await copy(image.path, `${name}.png`);
      if (copied) files.push({ path: `screenshots/${name}.png`, kind: 'screenshot', ...sizeOf(copied), sha256: await sha256File(copied) });
    }
  }

  const clips = Array.isArray(full.clips) ? full.clips : [];
  const records = clips.map((clip) => ({
    name: clip.name ?? `step${clip.step}`,
    realFps: typeof clip.realFps === 'number' ? clip.realFps : null,
    longestFrameMs: typeof clip.longestFrameMs === 'number' ? clip.longestFrameMs : 0,
  }));
  const recordsDir = path.join(tryDir, 'records');
  let names = [];
  try {
    names = (await fs.readdir(recordsDir)).sort();
  } catch {}
  for (const name of names) {
    const file = path.join(recordsDir, name);
    const clip = clips.find((entry) => `${entry.name ?? `step${entry.step}`}.mp4` === name);
    const record = records.find((entry) => name === `${entry.name}.mp4` || name === `${entry.name}.frames.tsv` || name === `${entry.name}.events.tsv`);
    const still = STILL_FILE.exec(name);
    let entry = null;
    if (clip) entry = { kind: 'clip', record: record.name, width: clip.width ?? null, height: clip.height ?? null };
    else if (record) entry = { kind: name.endsWith('.frames.tsv') ? 'frames' : 'events', record: record.name };
    else if (still) entry = { kind: 'still', record: still[1], still: Number(still[2]), frame: Number(still[3]), ...sizeOf(file) };
    if (entry) files.push({ path: `records/${name}`, ...entry, sha256: await sha256File(file) });
  }

  const results = path.join(tryDir, 'results.json');
  files.push({ path: 'results.json', kind: 'results', sha256: await sha256File(results) });
  return { files, records, problems };
}
