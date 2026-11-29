import { LOCKSTEP_MAX_ADVANCE_FRAMES } from './unity-client.js';

export const LOCKSTEP_FPS = 30;

export const framesOf = (ms) => Math.round((ms * LOCKSTEP_FPS) / 1000);

export const lacksLockstep = (err) => /Unknown method: lockstep/.test(err.message);

export async function lockstep(client, action, params = {}, timeoutMs = null) {
  const reply = await client.sendCommand('lockstep', { action, ...params }, timeoutMs);
  if (reply?.success !== true) throw new Error(`lockstep ${action} was refused: ${reply?.error ?? 'the mod answered no success'}`);
  return reply;
}

export async function advanceFrames(client, frames) {
  for (let left = frames; left > 0; left -= LOCKSTEP_MAX_ADVANCE_FRAMES) {
    await lockstep(client, 'advance', { frames: Math.min(left, LOCKSTEP_MAX_ADVANCE_FRAMES) });
  }
}
