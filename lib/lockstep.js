import { LOCKSTEP_MAX_ADVANCE_FRAMES } from './unity-client.js';

export const LOCKSTEP_FPS = 30;
const ADVANCE_TARGET_MS = 400;
export const FIRST_ADVANCE_FRAMES = 4;

export const framesOf = (ms) => Math.round((ms * LOCKSTEP_FPS) / 1000);

export const lacksLockstep = (err) => /Unknown method: lockstep/.test(err.message);

export async function lockstep(client, action, params = {}, timeoutMs = null, options = {}) {
  const reply = await client.sendCommand('lockstep', { action, ...params }, timeoutMs, options);
  if (reply?.success !== true) throw new Error(`lockstep ${action} was refused: ${reply?.error ?? 'the mod answered no success'}`);
  return reply;
}

// The mod runs no other connection's command until an advance answers, the shutdown teardown's included
export function advancePace(now = Date.now) {
  let size = FIRST_ADVANCE_FRAMES;
  let started = 0;
  return {
    frames(left) {
      started = now();
      return Math.max(1, Math.min(left, size));
    },
    ran() {
      const took = now() - started;
      size = took > ADVANCE_TARGET_MS ? Math.max(1, Math.floor(size / 2)) : Math.min(LOCKSTEP_MAX_ADVANCE_FRAMES, size * 2);
    },
  };
}

export async function advanceFrames(client, frames, pace = advancePace()) {
  for (let left = frames; left > 0;) {
    const step = pace.frames(left);
    await lockstep(client, 'advance', { frames: step });
    pace.ran();
    left -= step;
  }
}
