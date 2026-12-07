import { FIRST_ADVANCE_FRAMES } from '../../lib/lockstep.js';
import { LOCKSTEP_MAX_ADVANCE_FRAMES } from '../../lib/unity-client.js';

export function quickAdvances(frames) {
  const sizes = [];
  for (let left = frames, size = FIRST_ADVANCE_FRAMES; left > 0; size = Math.min(LOCKSTEP_MAX_ADVANCE_FRAMES, size * 2)) {
    sizes.push(Math.min(left, size));
    left -= sizes.at(-1);
  }
  return sizes;
}
