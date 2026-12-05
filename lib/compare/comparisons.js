import fs from 'fs/promises';
import path from 'path';

import { LISTED_DIFFERENCES } from './frames.js';
import { takeOutputs } from './take.js';
import { worst } from './verdict.js';

const RESULT_VALUE_CHARS = 200;

const box = (bbox) => `[${bbox.join(', ')}]`;
const extent = (size) => (size ? `${size[0]}x${size[1]}` : 'none');

export async function comparisonsByPlay(checkDir, comparePairs) {
  const byPlay = {};
  for (const pair of comparePairs) {
    const report = JSON.parse(await fs.readFile(path.join(checkDir, ...pair.path.split('/')), 'utf-8'));
    const { a, b } = pair;
    const vary = a.play !== b.play;
    const repeat = !vary && a.side === b.side;
    const label = vary ? { a: a.play, b: b.play } : repeat ? { a: `take${a.take}`, b: `take${b.take}` } : { a: a.side, b: b.side };
    const names = [];
    for (const ref of [a, b]) {
      const tryDir = path.join(checkDir, 'plays', ref.play, ref.side, `take${ref.take}`, `try${ref.try}`);
      const play = JSON.parse(await fs.readFile(path.join(tryDir, 'play.json'), 'utf-8'));
      for (const output of takeOutputs(play, tryDir)) if (!names.includes(output.name)) names.push(output.name);
    }
    const entries = (byPlay[a.play] ??= []);
    for (const output of names) {
      const items = report.items.filter((item) => item.output === output);
      const lines = items.filter((item) => item.verdict !== 'match').flatMap((item) => {
        const sizeLine = () => `size ${label.a} ${extent(item.size.a)}, ${label.b} ${extent(item.size.b)}`;
        switch (item.kind) {
          case 'frames':
            return item.differences.map((d) => (d.column === null
              ? `frame ${d.frame}: only in ${d.a !== null ? label.a : label.b}`
              : `frame ${d.frame} ${d.column}: ${label.a} ${d.a}, ${label.b} ${d.b}`));
          case 'events':
            return item.differences.map((d) => (d.column === null
              ? `event ${d.row} (${d.a ?? d.b}): only in ${d.a !== null ? label.a : label.b}`
              : `event ${d.row} ${d.column}: ${label.a} ${d.a}, ${label.b} ${d.b}`));
          case 'still':
            return item.pixels === null ? [sizeLine()]
              : [`${item.pixels.differing} pixels differ, max delta ${item.pixels.maxDelta}, in ${box(item.pixels.bbox)}`];
          case 'clip': {
            const lines = [];
            if (item.frames.a !== item.frames.b) lines.push(`frames ${label.a} ${item.frames.a}, ${label.b} ${item.frames.b}`);
            if (extent(item.size.a) !== extent(item.size.b)) lines.push(sizeLine());
            return lines.concat(item.differingFrames.map((f) => `frame ${f.frame}: ${f.pixels} pixels differ, max delta ${f.maxDelta}, in ${box(f.bbox)}`));
          }
          case 'result': {
            const json = (value) => JSON.stringify(value ?? null).slice(0, RESULT_VALUE_CHARS);
            return [`${item.path}: ${label.a} ${json(item.a)}, ${label.b} ${json(item.b)}`];
          }
          case 'file':
            return [`only in ${label[item.on]}`];
          default:
            return [];
        }
      });
      const verdict = report.reason !== null ? 'incomparable' : worst(items.map((item) => item.verdict));
      if (report.reason !== null) lines.unshift(report.reason);
      entries.push({
        output,
        roles: [a.side, b.side],
        same: verdict === 'match' || verdict === 'differs-as-allowed',
        differences: lines.slice(0, LISTED_DIFFERENCES),
        verdict,
        report: pair.path,
        ...(repeat ? { repeat: b.take } : {}),
        ...(vary ? { with: b.play } : {}),
      });
    }
  }
  return byPlay;
}
