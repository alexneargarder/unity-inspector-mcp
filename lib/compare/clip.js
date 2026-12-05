import { clipFrames } from './decode.js';
import { LISTED_DIFFERENCES } from './frames.js';
import { diffPixels } from './pixels.js';

export async function compareClip(output, aFile, bFile, { pixels = 0, delta = 0 } = {}) {
  const aFrames = clipFrames(aFile);
  const bFrames = clipFrames(bFile);
  try {
    const counts = { a: 0, b: 0 };
    const size = { a: null, b: null };
    const lists = { beyond: [], allowed: [] };
    const found = { beyond: 0, allowed: 0 };
    let aNext = aFrames.next();
    let bNext = bFrames.next();
    for (;;) {
      const [aStep, bStep] = await Promise.all([aNext, bNext]);
      if (!aStep.done) {
        counts.a++;
        size.a ??= [aStep.value.width, aStep.value.height];
      }
      if (!bStep.done) {
        counts.b++;
        size.b ??= [bStep.value.width, bStep.value.height];
      }
      if (aStep.done && bStep.done) break;
      aNext = aStep.done ? aStep : aFrames.next();
      bNext = bStep.done ? bStep : bFrames.next();
      if (aStep.done || bStep.done) continue;
      const { width, height, data } = aStep.value;
      if (width !== bStep.value.width || height !== bStep.value.height) continue;
      const diff = diffPixels(data, bStep.value.data, width, height, 3, delta);
      if (diff.differing === 0) continue;
      const which = diff.beyond > pixels ? 'beyond' : 'allowed';
      found[which]++;
      if (lists[which].length < LISTED_DIFFERENCES) {
        lists[which].push({ frame: counts.a - 1, pixels: diff.differing, maxDelta: diff.maxDelta, bbox: diff.bbox });
      }
    }
    const base = { kind: 'clip', output, size, frames: counts };
    if (size.a?.[0] !== size.b?.[0] || size.a?.[1] !== size.b?.[1]) return { ...base, differing: 0, differingFrames: [], verdict: 'differs' };
    const which = found.beyond > 0 ? 'beyond' : 'allowed';
    const verdict = counts.a !== counts.b || found.beyond > 0 ? 'differs' : found.allowed > 0 ? 'differs-as-allowed' : 'match';
    return { ...base, differing: found[which], differingFrames: lists[which], verdict };
  } finally {
    await Promise.all([aFrames.return(), bFrames.return()]);
  }
}
