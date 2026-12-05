import fs from 'fs/promises';
import path from 'path';

import { countedTry, outputName } from '../check/run-file.js';
import { takeValues } from './results.js';

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'));
  } catch (err) {
    throw new Error(`${file} could not be read: ${err.message}`);
  }
}

export function takeOutputs(play, tryDir) {
  return (play?.files ?? []).map((file) => ({ ...outputName(file), path: path.join(tryDir, file.path) }));
}

export async function takeData(takeDir) {
  const counted = await countedTry(takeDir);
  if (!counted) return null;
  const outputs = takeOutputs(counted.play, counted.dir);
  let values = null;
  let valuesError = null;
  try {
    values = takeValues(await readJson(path.join(counted.dir, 'results.json')), await readJson(path.join(takeDir, 'script.json')));
  } catch (err) {
    valuesError = err.message;
  }
  return { ...counted, outputs, values, ...(valuesError === null ? {} : { valuesError }) };
}
