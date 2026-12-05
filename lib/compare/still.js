import { decodePng } from './decode.js';
import { diffPixels } from './pixels.js';

export async function compareStill(output, aFile, bFile, { pixels = 0, delta = 0 } = {}) {
  const a = await decodePng(aFile);
  const b = await decodePng(bFile);
  const size = { a: [a.width, a.height], b: [b.width, b.height] };
  if (a.width !== b.width || a.height !== b.height) return { kind: 'still', output, size, pixels: null, verdict: 'differs' };
  const diff = diffPixels(a.data, b.data, a.width, a.height, 4, delta);
  const verdict = diff.differing === 0 ? 'match' : diff.beyond <= pixels ? 'differs-as-allowed' : 'differs';
  return { kind: 'still', output, size, pixels: { differing: diff.differing, maxDelta: diff.maxDelta, bbox: diff.bbox }, verdict };
}
