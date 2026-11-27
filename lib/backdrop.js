import { INCLUDE_SOURCES, classSource } from './script-include.js';

export const BACKDROP_CLASS = 'PlainBackdrop';
export const BACKDROP_SOURCE_PATH = INCLUDE_SOURCES[BACKDROP_CLASS];
export const DEFAULT_BACKDROP = '#FF00FF';
const COLOR = /^#[0-9A-Fa-f]{6}$/;

export function backdropColor(value) {
  if (value === undefined || value === null || value === false) return null;
  if (value === true) return DEFAULT_BACKDROP;
  if (typeof value === 'string' && COLOR.test(value)) return value;
  throw new Error(`backdrop must be true, false or a color as #RRGGBB, got ${JSON.stringify(value)}`);
}

export function backdropScreenshotCode(color) {
  return `${classSource(BACKDROP_CLASS)}return ${BACKDROP_CLASS}.Screenshot("${color}");\n`;
}

async function localShot(client, gamePath) {
  const local = await client.translateScreenshotPath(gamePath);
  return client.gameConfig?.remote || client.gameConfig?.placed?.host ? { path: local, gamePath } : { path: local };
}

export async function screenshotReply(command, reply, client) {
  if (!command.backdrop) {
    if (reply && reply.path) Object.assign(reply, await localShot(client, reply.path));
    return reply;
  }
  if (reply && reply.mainThreadAnswered === false) return reply;
  if (!reply || reply.success !== true || typeof reply.result !== 'string' || reply.result === '') {
    const cause = reply && reply.error ? reply.error : 'the render returned no path';
    throw new Error(`The backdrop render failed: ${cause}`);
  }
  return { success: true, ...(await localShot(client, reply.result)), backdrop: command.backdrop };
}
