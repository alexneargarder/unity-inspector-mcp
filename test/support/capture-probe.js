import { PROBE_MARK, SPAWN_SEED_SCRIPT } from '../../lib/animation-capture.js';
import { LEVEL_SEED_UNHOOK_CODE } from '../../lib/script-include.js';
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

export const isLevelSeed = (request) => request.method === 'execute_code' && /\nLevelSeed\.Set\(\d+\);$/.test(request.params?.code ?? '');
export const isLevelUnhook = (request) => request.method === 'execute_code' && request.params?.code === LEVEL_SEED_UNHOOK_CODE;

// A sweep's lockstep and level seeding, answered apart as the mod answers them, so a stub's own handler sees the rest
export function answerSweepHold(request, socket, seen = null) {
  if (request.method !== 'lockstep' && !isLevelSeed(request) && !isLevelUnhook(request)) return false;
  if (seen) seen.push(request);
  if (request.method === 'lockstep') reply(socket, request.id, { success: true, frame: 1 });
  else reply(socket, request.id, { success: true, resultSet: true, result: isLevelSeed(request) ? 1 : null });
  return true;
}

const LIVE_SLOT = {
  scene: 'Test Evan2', isInGame: true, levelFinished: false, pauseState: 'UnPaused', levelIndex: 0, timeScale: 1,
  players: [{ playerIndex: 0, broName: 'Rambo(Clone) [local]', className: 'Rambro', isAlive: true, state: 'alive', piloting: null }],
};

export function captureGameHandler({ probe = {}, capture, writeFile, seen = [] }) {
  return (request, socket) => {
    if (answerSpawnSeed(request, socket) || answerSweepHold(request, socket)) return;
    seen.push(request);
    if (answerProbe(request, socket, probe)) return;
    if (request.method === 'execute_code') {
      reply(socket, request.id, { success: true, resultSet: true, result: null });
      return;
    }
    if (request.method === 'game_state') {
      reply(socket, request.id, LIVE_SLOT);
      return;
    }
    if (request.method === 'execute_script') {
      writeFile(`${request.params.args.outDir}/capture.json`, JSON.stringify(capture));
      writeFile(`${request.params.args.outDir}/done`, '');
    }
    reply(socket, request.id, { success: true });
  };
}
