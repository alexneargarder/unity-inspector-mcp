import fs from 'fs/promises';
import path from 'path';

import { playSides } from './check/format/check-file.js';
import { compareOutputs } from './compare/outputs.js';
import { takeData } from './compare/take.js';
import { pairVerdict } from './compare/verdict.js';

export async function compareCheck({ checkDir, runDir, check, sides }) {
  const plays = check.plays ?? [];
  const block = check.compare ?? [];
  const pairs = [];
  for (const play of plays) {
    const on = playSides(play, sides);
    if (!on.includes('base')) continue;
    for (const side of on.filter((each) => each !== 'base')) {
      const names = block.filter((entry) => Array.isArray(entry.pair) && entry.pair.includes(side) && entry.pair.includes('base'));
      const entry = names.find((each) => each.play === play.id) ?? names.find((each) => each.play === '*');
      pairs.push({
        a: { play: play.id, side, take: 1 },
        b: { play: play.id, side: 'base', take: 1 },
        expected: entry?.expected ?? 'either',
        allowances: { rows: entry?.rows, stills: entry?.stills, clips: entry?.clips },
        path: `compare/${play.id}/${side}~base.json`,
      });
    }
  }
  for (const entry of block.filter((each) => Array.isArray(each.plays))) {
    const [p, q] = entry.plays;
    pairs.push({
      a: { play: p, side: entry.on, take: 1 },
      b: { play: q, side: entry.on, take: 1 },
      expected: entry.expected ?? 'either',
      allowances: { rows: entry.rows, stills: entry.stills, clips: entry.clips },
      path: `compare/${p}~${q}/${entry.on}.json`,
    });
  }
  for (const play of plays) {
    for (const side of playSides(play, sides)) {
      for (let take = 2; take <= 1 + (play.repeat ?? 0); take++) {
        pairs.push({
          a: { play: play.id, side, take: 1 },
          b: { play: play.id, side, take },
          expected: 'match',
          allowances: {},
          path: `compare/${play.id}/${side}.take1~take${take}.json`,
        });
      }
    }
  }
  const hosts = new Map();
  const summary = [];
  for (const pair of pairs) {
    const takes = [];
    for (const ref of [pair.a, pair.b]) {
      takes.push(await takeData(path.join(checkDir, 'plays', ref.play, ref.side, `take${ref.take}`)));
    }
    if (takes.includes(null)) continue;
    const reasons = [];
    const refs = [];
    for (const [index, ref] of [pair.a, pair.b].entries()) {
      const take = takes[index];
      if (take.play.complete !== true) reasons.push(`take ${ref.take} of ${ref.play} on ${ref.side} is not complete`);
      const launch = take.play.launch ?? null;
      if (!hosts.has(launch)) {
        const file = `launches/${launch}/launch.json`;
        try {
          hosts.set(launch, { host: JSON.parse(await fs.readFile(path.join(runDir, file), 'utf-8')).host ?? null });
        } catch (err) {
          hosts.set(launch, { host: null, error: `${file} could not be read: ${err.message}` });
        }
      }
      const { host, error } = hosts.get(launch);
      if (error && !reasons.includes(error)) reasons.push(error);
      refs.push({ ...ref, try: take.try, launch, host });
    }
    const [a, b] = refs;
    if (!hosts.get(a.launch).error && !hosts.get(b.launch).error && a.host !== b.host) {
      reasons.push(`the takes ran on different hosts, ${a.host} and ${b.host}`);
    }
    const { items, errors } = await compareOutputs(takes[0], takes[1], pair.allowances);
    for (const error of errors) reasons.push(`output ${error.output} could not be compared: ${error.message}`);
    const reason = reasons.length > 0 ? reasons.join('; ') : null;
    const { verdict, ok } = pairVerdict(items, pair.expected, reason);
    const report = { compare: 1, check: check.check, a, b, expected: pair.expected, verdict, ok, reason, items };
    const file = path.join(checkDir, ...pair.path.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
    summary.push({ check: check.check, a, b, verdict, expected: pair.expected, ok, path: pair.path });
  }
  const unexpected = summary.filter((each) => !each.ok).length;
  const result = { pairs: summary, ok: unexpected === 0, unexpected };
  await fs.mkdir(checkDir, { recursive: true });
  await fs.writeFile(path.join(checkDir, 'compare.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
