import { PROBE_MARK } from '../../lib/animation-capture.js';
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

export function probeResult(code, { classes = RAMBRO_CHAIN, fields = CLASS_DEFAULTS, error = null } = {}) {
  if (error) return JSON.stringify({ error });
  const answered = {};
  for (const entry of probedPaths(code)) {
    const known = fields[entry];
    if (known === undefined) answered[entry] = { problem: `has no field ${entry.split('.')[0]}` };
    else answered[entry] = typeof known === 'number' ? { value: known } : known;
  }
  return JSON.stringify({ classes, fields: answered });
}

export function answerProbe(request, socket, answer = {}) {
  if (!isProbe(request)) return false;
  reply(socket, request.id, { success: true, resultSet: true, result: probeResult(request.params.code, answer) });
  return true;
}

const LIVE_SLOT = {
  scene: 'Test Evan2', isInGame: true, levelFinished: false, pauseState: 'UnPaused', levelIndex: 0, timeScale: 1,
  players: [{ playerIndex: 0, broName: 'Rambo(Clone) [local]', className: 'Rambro', isAlive: true, state: 'alive', piloting: null }],
};

export function captureGameHandler({ probe = {}, capture, writeFile, seen = [] }) {
  return (request, socket) => {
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
