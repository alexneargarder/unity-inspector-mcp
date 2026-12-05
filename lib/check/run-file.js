import { existsSync, readdirSync } from 'fs';
import fs from 'fs/promises';
import path from 'path';

import { comparisonsByPlay } from '../compare/comparisons.js';
import { playSides } from './format/check-file.js';
import { OUTPUT_NAME, isPlainObject } from './format/shape.js';
import { validateRunFile } from './format/run-file.js';

const STILL_FILE = /-still([1-9]\d*)-(\d+)-(scene|backdrop)\.png$/;

export function outputName(entry) {
  const named = (name, kind) => {
    if (typeof name !== 'string' || !OUTPUT_NAME.test(name)) throw new Error(`The ${entry.kind} output ${entry.path} would be named ${JSON.stringify(name)}, which does not match ${OUTPUT_NAME.source}`);
    return { name, kind };
  };
  const record = typeof entry.record === 'string' ? entry.record : null;
  if (['clip', 'frames', 'events', 'still'].includes(entry.kind) && record === null) throw new Error(`The ${entry.kind} output ${entry.path} names no record`);
  switch (entry.kind) {
    case 'clip': return named(record, 'clip');
    case 'frames': return named(`${record}-frames`, 'frames');
    case 'events': return named(`${record}-events`, 'events');
    case 'still': {
      const [, still, offset, layer] = STILL_FILE.exec(entry.path) ?? [];
      if (!layer) throw new Error(`The still output ${entry.path} does not end in -still<M>-<i>-scene.png or -still<M>-<i>-backdrop.png`);
      return named(`${record}-s${still}-${offset}-${layer}`, 'still');
    }
    case 'screenshot': return named(path.posix.basename(entry.path).replace(/\.png$/, ''), 'still');
    case 'results': return named('results', 'results');
    default: throw new Error(`The output ${entry.path} has no output kind: ${JSON.stringify(entry.kind)}`);
  }
}

export function outputProblems(script) {
  const holders = new Map();
  const hold = (name, what) => holders.set(name, [...(holders.get(name) ?? []), what]);
  (Array.isArray(script?.steps) ? script.steps : []).forEach((step, i) => {
    if (!isPlainObject(step)) return;
    const record = step.record;
    if (isPlainObject(record)) {
      const name = record.name ?? `step${i + 1}`;
      if (record.video !== false) hold(name, `step ${i + 1}'s clip`);
      hold(`${name}-frames`, `step ${i + 1}'s rows`);
      if (record.events !== undefined) hold(`${name}-events`, `step ${i + 1}'s events`);
      (Array.isArray(record.stills) ? record.stills : []).forEach((still, s) => {
        const frames = Number.isInteger(still?.frames) && still.frames >= 1 ? still.frames : 1;
        for (let frame = 0; frame < frames; frame++) {
          for (const layer of ['scene', 'backdrop']) hold(`${name}-s${s + 1}-${frame}-${layer}`, `step ${i + 1}'s still ${s + 1}`);
        }
      });
    }
    if (step.image !== undefined) hold(isPlainObject(step.image) && step.image.name !== undefined ? step.image.name : `shot${i + 1}`, `step ${i + 1}'s image`);
  });
  hold('results', 'the results');
  const problems = [];
  for (const [name, list] of holders) {
    if (typeof name !== 'string' || !OUTPUT_NAME.test(name)) problems.push(`${list[0]} would be named ${JSON.stringify(name)}, which does not match ${OUTPUT_NAME.source}`);
    if (list.length > 1) problems.push(`${list.join(' and ')} would share the output name "${name}"`);
  }
  return problems;
}

export async function countedTry(takeDir) {
  const tries = (existsSync(takeDir) ? readdirSync(takeDir) : [])
    .map((name) => /^try([1-9]\d*)$/.exec(name)?.[1]).filter(Boolean).map(Number).sort((a, b) => a - b);
  let counted = null;
  for (const k of tries) {
    const dir = path.join(takeDir, `try${k}`);
    counted = { try: k, dir, play: JSON.parse(await fs.readFile(path.join(dir, 'play.json'), 'utf8')) };
    if (counted.play.complete === true) break;
  }
  return counted;
}

export async function writeRunFile({ out, runId, check, sides, labels, builds, endedAt }) {
  let role = typeof check.subject === 'string' ? check.subject : null;
  if (role === null) {
    const repoRoles = Object.entries(check.builds ?? {}).filter(([, entry]) => entry !== null && typeof entry === 'object' && 'repo' in entry).map(([each]) => each);
    if (repoRoles.length > 1) throw new Error(`Check ${check.check} has ${repoRoles.length} repo roles (${repoRoles.join(', ')}) and no "subject"`);
    role = repoRoles[0] ?? null;
  }
  if (role === null) return null;
  const checkDir = path.join(out, 'checks', check.check);

  const plays = {};
  let byPlay;
  for (const play of check.plays) {
    const playDir = path.join(checkDir, 'plays', play.id);
    const takes = {};
    for (const side of playSides(play, sides)) {
      const takeDir = path.join(playDir, side, 'take1');
      const take = await countedTry(takeDir);
      if (take === null) throw new Error(`The take ${takeDir} has no try`);
      const expected = take.play.expected.map(({ text, holds }) => ({ text, holds }));
      const tryDir = path.relative(checkDir, take.dir).split(path.sep).join('/');
      const outputs = {};
      for (const entry of take.play.files) {
        const { name, kind } = outputName(entry);
        if (Object.hasOwn(outputs, name)) throw new Error(`Two outputs of ${tryDir} are named "${name}": ${outputs[name].file} and ${tryDir}/${entry.path}`);
        outputs[name] = { kind, file: `${tryDir}/${entry.path}`, sha256: entry.sha256 };
      }
      let proven = false;
      const n = take.play.launch;
      if (Number.isSafeInteger(n) && n >= 1) {
        try {
          proven = JSON.parse(await fs.readFile(path.join(out, 'launches', String(n), 'launch.json'), 'utf8')).identity === 'ok';
        } catch {}
      }
      takes[side] = { complete: take.play.complete, expected, outputs, proven };
    }
    if (byPlay === undefined) {
      byPlay = null;
      let text = null;
      try {
        text = await fs.readFile(path.join(checkDir, 'compare.json'), 'utf-8');
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      if (text !== null) byPlay = await comparisonsByPlay(checkDir, JSON.parse(text).pairs);
    }
    const comparisons = byPlay?.[play.id];
    plays[play.id] = { setup: play.setup ?? [], takes, ...(comparisons === undefined ? {} : { comparisons }) };
  }

  const runBuilds = Object.fromEntries(sides.map((side) => {
    const entry = builds[side]?.[role];
    if (!entry || typeof entry.value !== 'string' || !('commit' in entry)) throw new Error(`Side ${side}'s builds.json holds no repo build of the subject role "${role}"`);
    return [side, {
      ref: path.isAbsolute(entry.value) ? entry.id : entry.value,
      commit: entry.commit,
      dirty: entry.dirty,
      overlay: entry.overlay,
      label: labels[side] ?? side,
    }];
  }));
  const runFile = { format: 1, id: runId, check: check.check, endedAt, builds: runBuilds, plays };
  const problems = validateRunFile(runFile);
  if (problems.length > 0) throw new Error(`The run file of check ${check.check} is malformed:\n${problems.map((problem) => `  ${problem}`).join('\n')}`);
  await fs.mkdir(checkDir, { recursive: true });
  await fs.writeFile(path.join(checkDir, 'run.json'), `${JSON.stringify(runFile, null, 2)}\n`);
}
