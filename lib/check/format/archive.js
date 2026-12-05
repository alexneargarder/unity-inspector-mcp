import { jsonLines, object, oneOf, text, timestamp, validate } from './shape.js';

export const RESIDUE_KINDS = ['instance-dir', 'stage', 'stage-copy', 'token-copy', 'endpoint', 'display', 'process'];
export const LOG_NAMES = ['player', 'umm', 'output'];

export const archiveLogFiles = ({ placed }) => ({ player: 'Player.log', umm: 'Log.txt', output: placed ? 'host-launch.log' : 'launch.log' });

const residueLine = object({ host: text, kind: oneOf(RESIDUE_KINDS), path: text }, { open: true });

export function endedLogs(logs) {
  if (logs === 'copied') return { missing: [], cut: [] };
  if (typeof logs !== 'string') return null;
  const read = { missing: null, cut: null };
  for (const part of logs.split(';')) {
    const match = /^(missing|cut):(.+)$/.exec(part);
    if (!match || read[match[1]] !== null) return null;
    const names = match[2].split(',');
    if (names.some((name) => !LOG_NAMES.includes(name)) || new Set(names).size !== names.length) return null;
    read[match[1]] = names;
  }
  return { missing: read.missing ?? [], cut: read.cut ?? [] };
}

const ended = object({
  endedAt: timestamp,
  how: oneOf(['stop', 'exit', 'oom', 'lost']),
  logs: (value, at, problems) => {
    if (endedLogs(value) === null) problems.push(`${at}: must be "copied" or missing:<names> and/or cut:<names> joined by ";", names from ${LOG_NAMES.join(', ')}, got ${JSON.stringify(value)}`);
  },
}, { open: true });

export const validateEnded = (value) => validate(ended, value);

export const validateResidue = (lines) => jsonLines(lines, 'residue', residueLine);
