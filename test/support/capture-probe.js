import { DEFAULT_TIMEOUT_MS, PROBE_MARK, SPAWN_SEED_SCRIPT, claimLeaseMs, fetchLeaseMs } from '../../lib/animation-capture.js';
import { LEVEL_SEED_SLICE_CODE, LEVEL_SEED_UNHOOK_CODE } from '../../lib/script-include.js';
import { reply } from './stub-server.js';

export const CLASS_DEFAULTS = { gunSpriteHangingFrame: 6, 'dancingFramesSheetPosition.x': 15, 'dancingFramesSheetPosition.y': 14 };
export const RAMBRO_CHAIN = ['Rambro', 'BroBase', 'TestVanDammeAnim', 'NetworkedUnit', 'Unit', 'BroforceObject'];

export function isProbe(request) {
  return request.method === 'execute_code' && typeof request.params?.code === 'string' && request.params.code.startsWith(PROBE_MARK);
}

export function probedPaths(code) {
  const list = /string\[\] paths = new string\[\] \{ (.*) \};/.exec(code);
  return list && list[1].trim() !== '' ? JSON.parse(`[${list[1]}]`) : [];
}

export function probeResult(code, { classes = RAMBRO_CHAIN, fields = CLASS_DEFAULTS, variant = null, error = null } = {}) {
  if (error) return JSON.stringify({ error });
  const answered = {};
  for (const entry of probedPaths(code)) {
    const known = fields[entry];
    if (known === undefined) answered[entry] = { problem: `has no field ${entry.split('.')[0]}` };
    else answered[entry] = typeof known === 'number' ? { value: known } : known;
  }
  return JSON.stringify({ classes, ...(variant ? { variant: variant.index, variants: variant.count } : {}), fields: answered });
}

export function answerProbe(request, socket, answer = {}) {
  if (!isProbe(request)) return false;
  reply(socket, request.id, { success: true, resultSet: true, result: probeResult(request.params.code, answer) });
  return true;
}

// The spawn-seed script a sweep loads around its swap, answered apart so a stub's own script handler sees only the capture script
export function answerSpawnSeed(request, socket, seen = null) {
  const script = request.method === 'execute_script' || request.method === 'unload_script';
  if (!script || request.params?.name !== SPAWN_SEED_SCRIPT) return false;
  if (seen) seen.push(request);
  reply(socket, request.id, { success: true });
  return true;
}

export const isLevelSeed = (request) => request.method === 'execute_code' && /^LevelSeed\.Set\(\d+\);$/.test(request.params?.code ?? '');
export const isLevelSeedHold = (request) => request.method === 'execute_code' && /\nLevelSeed\.Hold\((true|false)\);$/.test(request.params?.code ?? '');
export const isLevelSeedSlice = (request) => request.method === 'execute_code' && request.params?.code === LEVEL_SEED_SLICE_CODE;
export const isLevelUnhook = (request) => request.method === 'execute_code' && request.params?.code === LEVEL_SEED_UNHOOK_CODE;
const INSTALLED = JSON.stringify({ done: true, stage: 'done', progress: 1 });

// A sweep's lockstep and level seeding, answered apart as the mod answers them, so a stub's own handler sees the rest
export function answerSweepHold(request, socket, seen = null) {
  if (request.method !== 'lockstep' && !isLevelSeed(request) && !isLevelSeedHold(request) && !isLevelSeedSlice(request) && !isLevelUnhook(request)) return false;
  if (seen) seen.push(request);
  if (request.method === 'lockstep') reply(socket, request.id, { success: true, frame: 1 });
  else if (isLevelSeedSlice(request)) reply(socket, request.id, { success: true, resultSet: true, result: INSTALLED });
  else reply(socket, request.id, { success: true, resultSet: true, result: isLevelSeed(request) ? 1 : null });
  return true;
}

export function sweepCeiling(options, sweeps = 1, { remote = false } = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const each = remote ? claimLeaseMs(options, {}) + timeoutMs + fetchLeaseMs() : claimLeaseMs(options) + timeoutMs;
  return sweeps * each;
}
