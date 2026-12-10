import { spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { createReadStream } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  CLAIM_SLACK_MS, LEFTOVER_REMOVALS_PER_RUN, claimSweep, gameWatch, joinGamePath, leaseCode, releaseClaim, remoteLeftovers,
} from './animation-capture.js';
import { DEFAULT_BACKDROP, backdropColor } from './backdrop.js';
import { spawnArgs } from './command-line.js';
import { runChild } from './game-process.js';
import { TRANSFER_MAX_BYTES, listRemoteDir, pullFiles, readSegments, readSentinel, removeRemoteDir } from './remote-files.js';
import { advancePace, lockstep } from './lockstep.js';
import { planBound } from './plan-runner.js';
import { includeClasses } from './script-include.js';
import { cropProblem, pngEncoderProblem, scaleProblem, shapePng } from './still-image.js';
import { declarationProblems, eventMethodProblems, namesProblems } from './steps/record-columns.js';
import { validateEventsTsv, validateFramesTsv } from './check/format/frames.js';
import { COMMAND_CANCELED, COMMAND_TIMEOUT, commandTimeout, withoutUnloadAdvice } from './unity-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const RECORDER_PATH = path.join(__dirname, 'clip-recorder.cs');
export const RECORDER_INCLUDES = ['PlainBackdrop', 'SceneCrop', 'OpaqueOrder', 'LiveClaim', 'LevelSeed', 'FreshPool', 'PhaseClock', 'TieBreak', 'PlanRunner', 'Conditions', 'EventHook', 'ReadPath', 'BroMakerIssues'];
export const RECORDER_CLASS = 'ClipRecorder';
export const RECORDER_SCRIPT_PREFIX = 'record-clip-';
const RECORDER_HASH_TOKEN = 'RECORDER_SOURCE_HASH';
export const RECORD_CLIP_DIR = 'record-clip';
export const CLIP_FPS = 30;
export const MAX_RAW_BYTES = 6 * 1024 * 1024 * 1024;
export const FFMPEG_ENV = 'UNITY_INSPECTOR_FFMPEG';
export const RECORDER_FILES = { frames: 'frames.rgb', sidecar: 'frames.tsv', done: 'done', error: 'error', unloaded: 'unloaded', events: 'events.tsv' };
export const RECORD_KEYS = ['seconds', 'box', 'offset', 'follow', 'screen', 'backdrop', 'video', 'stills', 'name', 'columns', 'events'];
const STILL_KEYS = ['at', 'frames', 'box', 'center', 'screen', 'crop', 'scale', 'edges'];
const MAX_COLUMNS = 64;
const MAX_EVENTS = 32;
const FIXED_COLUMNS = ['frame', 'realMs', 'centerX', 'centerY', 'broX', 'broY', 'keys', 'flags', 'gameFrame'];
const EVENT_KEYS = ['method', 'when', 'values', 'caller'];
const EDGE_NAMES = ['top', 'bottom', 'left', 'right'];
const RECORD_NAME = /^[a-z0-9-]{1,40}$/;
const SCREEN_SIZE_CODE = 'return UnityEngine.Screen.width + "x" + UnityEngine.Screen.height;';
export const INPUT_KEY_NAMES = ['up', 'down', 'left', 'right', 'fire', 'jump', 'special', 'highfive', 'gesture', 'sprint', 'start', 'cancel', 'escape'];
const DONE_MAX_BYTES = 1024 * 1024;
const FFMPEG_PROBE_MS = 15000;

export const RECORDER_LEAD_FRAMES = 1;
export const DONE_LAG_FRAMES = 30;

export const clipTiming = {
  livenessMs: 250,
  deadlineMsPerFrame: 500,
  deadlineSlackMs: 30000,
  silenceMs: 10000,
  fetchBaseMs: 60000,
  encodeStallMs: 60000,
  keepAliveMs: 20000,
};

function clipFiles(folder, stepNumber, name = null) {
  const stem = name ?? `step${stepNumber}`;
  return {
    stem,
    clip: path.join(folder, `${stem}.mp4`),
    sidecar: path.join(folder, `${stem}.frames.tsv`),
    still: (still, offset, kind) => path.join(folder, `${stem}-still${still}-${offset}-${kind}.png`),
  };
}

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const inRange = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

function parseBox(box, label, pending = () => false) {
  if (typeof box === 'string' && pending(box)) return { halves: null };
  const halves = typeof box === 'number' ? [box, box] : box;
  if (!(Array.isArray(halves) && halves.length === 2 && halves.every((half) => pending(half) || inRange(half, 1, 256)))) {
    return { problem: `${label} must be a half-size from 1 to 256 world units or [halfWidth, halfHeight] of two, got ${JSON.stringify(box)}` };
  }
  if (!halves.every((half) => pending(half) || Number.isInteger(2 * half))) {
    const size = halves.map((half) => (pending(half) ? '?' : 2 * half)).join('x');
    return { problem: `${label} must make a box a whole number of world units wide and high, got ${JSON.stringify(box)}, a box of ${size}` };
  }
  return { halves: pending(box) ? null : halves };
}

function stillShapeProblems(still, label, size) {
  if (!isPlainObject(still)) return [];
  const problems = [];
  if (still.crop !== undefined) problems.push(cropProblem(still.crop, size ? [size.width, size.height] : undefined));
  if (still.scale !== undefined) problems.push(scaleProblem(still.scale));
  if (still.edges !== undefined && still.edges !== 'backdrop') problems.push(`edges must be "backdrop", got ${JSON.stringify(still.edges)}`);
  return problems.filter(Boolean).map((problem) => `${label}'s ${problem}`);
}

const pairProblem = (pair, pending) => !((typeof pair === 'string' && pending(pair))
  || (Array.isArray(pair) && pair.length === 2 && pair.every((part) => pending(part) || Number.isInteger(part))));

const rawSize = ({ video, width, height, frames, stills }) => (video && width !== null ? width * height * 3 * frames : 0)
  + stills.reduce((total, still) => total + (still.width === null ? 0 : still.frames * still.width * still.height * 3 * 2), 0);

function rawProblem({ video, screen, width, height, frames, stills, rawBytes }) {
  if (rawBytes <= MAX_RAW_BYTES) return null;
  const count = (whole) => stills.filter((still) => still.screen === whole && still.width !== null).reduce((total, still) => total + still.frames, 0);
  const sized = stills.find((still) => still.screen && still.width !== null);
  const stillParts = [
    ...(count(false) > 0 ? [`${count(false)} still frames`] : []),
    ...(count(true) > 0 ? [`${count(true)} screen still frames of ${sized.width}x${sized.height}`] : []),
  ];
  const parts = [...(video && width !== null ? [`${frames} ${screen ? 'screen ' : ''}clip frames of ${width}x${height}`] : []), ...(stillParts.length > 0 ? [`${stillParts.join(' and ')}, each a scene and a backdrop PNG`] : [])];
  return `"record" would capture ${rawBytes} bytes of raw frames (${parts.join(' and ')}), over the ${MAX_RAW_BYTES / 1024 / 1024} MiB cap: use ${screen ? '' : 'a smaller box, '}fewer seconds or fewer still frames`;
}

export function recordSettings(record, { pending = () => false } = {}) {
  const problems = [];
  if (!isPlainObject(record)) {
    return { problems: [pending(record) ? `"record" cannot be a saved value as a whole, since its keys and name are checked before the run, got ${JSON.stringify(record)}` : '"record" must be an object'], settings: null };
  }
  const deferred = pending(record);
  const later = (...values) => values.some((value) => pending(value));
  for (const key of Object.keys(record)) {
    if (!RECORD_KEYS.includes(key)) problems.push(`unknown "record" key "${key}" (allowed: ${RECORD_KEYS.join(', ')})`);
  }

  const { seconds } = record;
  if (!later(seconds) && (!inRange(seconds, 1, 30) || Math.abs(seconds * CLIP_FPS - Math.round(seconds * CLIP_FPS)) > 1e-9)) {
    problems.push(`"record.seconds" must be a number of seconds from 1 to 30 that makes whole frames at ${CLIP_FPS} a second, got ${JSON.stringify(seconds)}`);
  }

  let halves = [24, 24];
  if (record.box !== undefined) {
    const read = parseBox(record.box, '"record.box"', pending);
    if (read.problem) problems.push(read.problem);
    else if (read.halves) halves = read.halves;
  }

  let offset = [0, 0];
  if (record.offset !== undefined) {
    if (pairProblem(record.offset, pending)) problems.push(`"record.offset" must be [x, y] in whole world units, got ${JSON.stringify(record.offset)}`);
    else if (!later(record.offset)) offset = record.offset;
  }

  if (later(record.name)) {
    problems.push(`"record.name" cannot hold a saved value, since a record's files are named before the run, got ${JSON.stringify(record.name)}`);
  } else if (record.name !== undefined && !(typeof record.name === 'string' && RECORD_NAME.test(record.name))) {
    problems.push(`"record.name" must be 1 to 40 lowercase letters, digits and -, got ${JSON.stringify(record.name)}`);
  }
  for (const key of ['follow', 'screen', 'video']) {
    if (record[key] !== undefined && !later(record[key]) && typeof record[key] !== 'boolean') problems.push(`"record.${key}" must be a boolean, got ${JSON.stringify(record[key])}`);
  }
  const video = record.video !== false;
  const screen = record.screen === true;
  for (const key of ['box', 'offset', 'follow']) {
    if (screen && record[key] !== undefined) problems.push(`"record.screen" records the whole screen, so the record takes no "${key}"`);
  }

  let backdrop = null;
  if (!later(record.backdrop)) {
    try {
      backdrop = backdropColor(record.backdrop);
    } catch {
      problems.push(`"record.backdrop" must be true, false or a color as #RRGGBB, got ${JSON.stringify(record.backdrop)}`);
    }
  }

  const frames = Math.round((inRange(seconds, 1, 30) ? seconds : 1) * CLIP_FPS);
  const stills = [];
  if (record.stills !== undefined && !(typeof record.stills === 'string' && pending(record.stills))) {
    if (!Array.isArray(record.stills)) {
      problems.push(`"record.stills" must be a list of {at, frames, box, center, screen}, got ${JSON.stringify(record.stills)}`);
    } else {
      record.stills.forEach((still, index) => {
        const label = `"record.stills" still ${index + 1}`;
        if (!isPlainObject(still)) {
          if (!pending(still)) problems.push(`${label} must be an object {at, frames, box, center, screen}, got ${JSON.stringify(still)}`);
          return;
        }
        for (const key of Object.keys(still)) {
          if (!STILL_KEYS.includes(key)) problems.push(`${label}: unknown key "${key}" (allowed: ${STILL_KEYS.join(', ')})`);
        }

        let count = 1;
        if (still.frames !== undefined && !later(still.frames, seconds)) {
          if (Number.isInteger(still.frames) && still.frames >= 1 && still.frames <= frames) count = still.frames;
          else problems.push(`${label}'s "frames" must be a whole number from 1 to the record's ${frames} frames, got ${JSON.stringify(still.frames)}`);
        }

        let at = null;
        let action = null;
        const actions = INPUT_KEY_NAMES.join(', ');
        if (!later(still.at)) {
          if (Number.isInteger(still.at) && still.at >= 0) {
            at = still.at;
            if (!later(still.frames, seconds) && at + count > frames) problems.push(`${label} at frame ${at} takes ${count} frame${count === 1 ? '' : 's'}, past the record's last frame, ${frames - 1}`);
          } else if (typeof still.at === 'string' && still.at.includes('/')) {
            problems.push(`${label}'s "at" names a binding press, ${JSON.stringify(still.at)}: a still starts from a press of one of the input driver's actions (${actions})`);
          } else if (typeof still.at === 'string' && INPUT_KEY_NAMES.includes(still.at.toLowerCase())) {
            action = still.at.toLowerCase();
          } else if (typeof still.at === 'string') {
            problems.push(`${label}'s "at" names no action of the input driver, ${JSON.stringify(still.at)}: use one of ${actions}`);
          } else {
            problems.push(`${label}'s "at" must be a recorded frame number from 0 or an action name, got ${JSON.stringify(still.at)}`);
          }
        }

        if (still.screen !== undefined && !later(still.screen) && typeof still.screen !== 'boolean') problems.push(`${label}'s "screen" must be a boolean, got ${JSON.stringify(still.screen)}`);
        const screen = still.screen === true;
        for (const key of ['box', 'center']) {
          if (screen && still[key] !== undefined) problems.push(`${label} is a screen still, which takes the whole screen, so it takes no "${key}"`);
        }

        if (record.screen === true && !screen && !later(still.screen) && (still.box === undefined || still.center === undefined)) {
          problems.push(`${label} is in a screen record, which has no clip box to default to, so it takes "screen": true or its own "box" and "center"`);
        }

        let own = halves;
        if (!screen && still.box !== undefined) {
          const read = parseBox(still.box, `${label}'s "box"`, pending);
          if (read.problem) problems.push(read.problem);
          else if (read.halves) own = read.halves;
        }

        let center = null;
        if (!screen && still.center !== undefined) {
          if (pairProblem(still.center, pending)) problems.push(`${label}'s "center" must be [x, y] in whole world units, got ${JSON.stringify(still.center)}`);
          else if (!later(still.center)) center = still.center;
        }

        const size = screen ? null : { width: 2 * own[0], height: 2 * own[1] };
        if (!deferred) problems.push(...stillShapeProblems(still, label, size));
        stills.push({ at, action, frames: count, screen, width: size?.width ?? null, height: size?.height ?? null, center });
      });
    }
  }

  const sized = screen && video;
  const width = sized ? null : 2 * halves[0];
  const height = sized ? null : 2 * halves[1];
  const settings = {
    seconds, frames, width, height, offset, follow: record.follow !== false, screen, backdrop, video, stills, scale: sized ? 2 : Math.max(width, height) <= 256 ? 8 : 4,
  };
  if (typeof record.name === 'string' && RECORD_NAME.test(record.name)) settings.name = record.name;
  settings.rawBytes = rawSize(settings);
  if (Object.hasOwn(record, 'columns') || Object.hasOwn(record, 'events')) {
    const held = (value) => typeof value === 'string' && pending(value);
    const { columns, events } = record;
    if (columns !== undefined && !held(columns)) {
      if (!Array.isArray(columns) || columns.length === 0) {
        problems.push(`"record.columns" must be a list of 1 to ${MAX_COLUMNS} declared reads, got ${JSON.stringify(columns)}`);
      } else if (columns.length > MAX_COLUMNS) {
        problems.push(`"record.columns" declares ${columns.length} columns, over the limit of ${MAX_COLUMNS}`);
      } else {
        problems.push(...columns.flatMap((decl, index) => declarationProblems(decl, { where: `"record.columns" column ${index + 1}`, pending: held })));
        problems.push(...namesProblems(columns, '"record.columns"', FIXED_COLUMNS, held));
      }
    }
    if (events !== undefined && !held(events)) {
      if (!Array.isArray(events) || events.length === 0) {
        problems.push(`"record.events" must be a list of 1 to ${MAX_EVENTS} methods, got ${JSON.stringify(events)}`);
      } else if (events.length > MAX_EVENTS) {
        problems.push(`"record.events" names ${events.length} methods, over the limit of ${MAX_EVENTS}`);
      } else {
        const seen = new Set();
        events.forEach((event, index) => {
          const where = `"record.events" event ${index + 1}`;
          const entry = typeof event === 'string' ? { method: event } : event;
          if (!isPlainObject(entry)) {
            if (!held(entry)) problems.push(`${where} must be a method string or {method, when, values, caller}, got ${JSON.stringify(event)}`);
            return;
          }
          for (const key of Object.keys(entry)) {
            if (!EVENT_KEYS.includes(key)) problems.push(`${where}: unknown key "${key}" (allowed: ${EVENT_KEYS.join(', ')})`);
          }
          problems.push(...eventMethodProblems(entry.method, { where: `${where}'s method`, pending: held }));
          if (entry.when !== undefined && !held(entry.when) && entry.when !== 'before' && entry.when !== 'after') {
            problems.push(`${where}'s "when" must be before or after, got ${JSON.stringify(entry.when)}`);
          }
          if (entry.caller !== undefined && !held(entry.caller) && typeof entry.caller !== 'boolean') problems.push(`${where}'s "caller" must be a boolean, got ${JSON.stringify(entry.caller)}`);
          if (entry.values !== undefined && !held(entry.values)) {
            if (!Array.isArray(entry.values)) problems.push(`${where}'s "values" must be a list of declared reads, got ${JSON.stringify(entry.values)}`);
            else {
              problems.push(...entry.values.flatMap((decl, at) => declarationProblems(decl, { where: `${where}'s value ${at + 1}`, inEvent: true, pending: held })));
              problems.push(...namesProblems(entry.values, `${where}'s "values"`, [], held));
            }
          }
          if (typeof entry.method === 'string' && !held(entry.method) && !held(entry.when)) {
            const key = `${entry.method}\n${entry.when ?? 'before'}`;
            if (seen.has(key)) problems.push(`${where} repeats ${entry.method} ${entry.when ?? 'before'} the call, which an earlier event already names`);
            seen.add(key);
          }
        });
      }
    }
  }
  if (!deferred && problems.length === 0) {
    const problem = rawProblem(settings);
    if (problem) problems.push(problem);
  }
  return { problems, settings };
}

async function screenSize(prepared, client) {
  if (prepared.screen) return prepared.screen;
  let answer;
  try {
    answer = await client.sendCommand('execute_code', { code: SCREEN_SIZE_CODE });
  } catch (err) {
    throw new Error(`the game's screen size could not be read: ${err.message}`);
  }
  const read = answer?.success === true ? /^(\d+)x(\d+)$/.exec(String(answer.result)) : null;
  if (!read || Number(read[1]) < 1 || Number(read[2]) < 1) {
    throw new Error(`the game's screen size could not be read: ${answer?.success === true ? `it read ${JSON.stringify(answer.result)}` : answer?.error ?? 'execute_code failed'}`);
  }
  prepared.screen = { width: Number(read[1]), height: Number(read[2]) };
  return prepared.screen;
}

function sizeRecord(settings, record, size) {
  const problems = [];
  if (settings.screen && settings.video) {
    settings.width = size.width;
    settings.height = size.height;
  }
  settings.stills.forEach((still, still0) => {
    if (!still.screen) return;
    still.width = size.width;
    still.height = size.height;
    const given = record.stills[still0];
    problems.push(...stillShapeProblems(given, `"record.stills" still ${still0 + 1}`, size));
  });
  settings.rawBytes = rawSize(settings);
  const problem = rawProblem(settings);
  if (problem) problems.push(problem);
  return problems;
}

const needsScreen = (settings) => (settings.screen && settings.video) || settings.stills.some((still) => still.screen);

export async function sizeScreens(prepared, client) {
  const screened = [...prepared.records].filter(([index, settings]) => !prepared.deferred.has(index) && needsScreen(settings));
  if (screened.length === 0) return [];
  const size = await screenSize(prepared, client);
  return screened.flatMap(([index, settings]) => sizeRecord(settings, prepared.sources.get(index), size).map((problem) => `step ${index + 1}: ${problem}`));
}

async function stillPrepareProblems(record, { env, run }) {
  const problems = [];
  const { stills } = record ?? {};
  for (const [i, still] of (Array.isArray(stills) ? stills : []).entries()) {
    if (!isPlainObject(still) || (still.crop === undefined && !((still.scale ?? 1) > 1) && still.edges === undefined)) continue;
    const problem = await pngEncoderProblem(run, env);
    if (problem) problems.push(`"record.stills" still ${i + 1}: ${problem}`);
  }
  return problems;
}

export async function settleRecord(prepared, index, record, { client }) {
  const read = recordSettings(record);
  const problems = [...read.problems];
  if (read.settings) problems.push(...(await stillPrepareProblems(record, prepared)));
  if (problems.length === 0 && needsScreen(read.settings)) {
    try {
      problems.push(...sizeRecord(read.settings, record, await screenSize(prepared, client)));
    } catch (err) {
      problems.push(err.message);
    }
  }
  if (problems.length === 0) {
    prepared.records.set(index, read.settings);
    prepared.sources.set(index, record);
    prepared.deferred.delete(index);
  }
  return problems.map((problem) => `step ${index + 1}: ${problem}`);
}

export function ffmpegProgram(env = process.env) {
  const given = String(env[FFMPEG_ENV] ?? '').trim();
  return given ? { program: given, display: `${FFMPEG_ENV} (${given})` } : { program: 'ffmpeg', display: 'ffmpeg on PATH' };
}

export function recordProblems({ steps, cleanup, pending = () => false }) {
  const problems = [];
  const carrying = [];
  steps.forEach((step, index) => {
    if (!isPlainObject(step) || step.record === undefined) return;
    carrying.push(index);
    const where = `step ${index + 1}`;
    if (step.command !== 'simulate_input') {
      const found = step.command === undefined ? `a ${['read', 'waitFor'].find((key) => Object.hasOwn(step, key)) ?? 'commandless'} step` : JSON.stringify(step.command);
      problems.push(`${where}: "record" goes on a simulate_input step, not ${found}`);
    }
    if (step.until !== undefined) problems.push(`${where}: "record" cannot go on a step with "until": the recorder starts its plan once`);
  });
  cleanup.forEach((step, index) => {
    if (isPlainObject(step) && step.record !== undefined) problems.push(`cleanup step ${index + 1}: "record" cannot go on a cleanup step`);
  });
  if (carrying.length === 0) problems.push('clip was given, but no step carries "record" to say which plan to record');

  const records = new Map();
  const stems = new Map();
  for (const index of carrying) {
    const read = recordSettings(steps[index].record, { pending });
    problems.push(...read.problems.map((problem) => `step ${index + 1}: ${problem}`));
    records.set(index, read.settings);
    const stem = clipFiles('', index + 1, read.settings?.name).stem;
    if (stems.has(stem)) problems.push(`step ${index + 1}: "record.name" "${stem}" names step ${stems.get(stem) + 1}'s record's files too: give each record its own name`);
    else stems.set(stem, index);
  }
  return { problems, carrying, records, deferred: new Set(carrying.filter((index) => pending(steps[index].record))) };
}

export async function prepareClip({ clip, steps, cleanup, env = process.env, run = runChild, pending = () => false }) {
  const { problems, carrying, records, deferred } = recordProblems({ steps, cleanup, pending });

  if (typeof clip !== 'string' || !path.isAbsolute(clip)) {
    problems.push(`clip must be the absolute path of a folder for the run's clips, got ${JSON.stringify(clip)}`);
  } else {
    try {
      if (!(await fs.stat(clip)).isDirectory()) problems.push(`clip ${clip} is a file, not a folder`);
      else if ((await fs.readdir(clip)).length > 0) problems.push(`clip's folder ${clip} already holds files: name a new or empty folder`);
    } catch (err) {
      if (err.code !== 'ENOENT') problems.push(`clip's folder ${clip} could not be read: ${err.message}`);
      else {
        try {
          if (!(await fs.stat(path.dirname(clip))).isDirectory()) problems.push(`clip's parent ${path.dirname(clip)} is not a folder`);
        } catch {
          problems.push(`clip's parent folder ${path.dirname(clip)} does not exist`);
        }
      }
    }
  }

  const ffmpeg = ffmpegProgram(env);
  const encodes = [...records.values()].some((settings) => settings?.video);
  if (encodes) {
    const probe = await run(ffmpeg.program, ['-hide_banner', '-encoders'], { timeoutMs: FFMPEG_PROBE_MS });
    if (probe.error || probe.code !== 0) {
      const why = probe.error ? (probe.error.code === 'ENOENT' ? 'no such program' : probe.error.message) : `exit code ${probe.code}`;
      problems.push(`the configured ffmpeg, ${ffmpeg.display}, is not runnable (${why}): install ffmpeg or point ${FFMPEG_ENV} at it`);
    } else if (!/\blibx264\b/.test(probe.stdout)) {
      problems.push(`the configured ffmpeg, ${ffmpeg.display}, lists no libx264 encoder in its -encoders: use a build with libx264`);
    }
  }

  for (const index of carrying) {
    if (deferred.has(index)) continue;
    for (const problem of await stillPrepareProblems(steps[index].record, { env, run })) problems.push(`step ${index + 1}: ${problem}`);
  }

  if (problems.length > 0) throw new Error(`Nothing was run, since the clip cannot be recorded: ${problems.join('; ')}`);
  try {
    await fs.mkdir(clip, { recursive: true });
  } catch (err) {
    throw new Error(`Nothing was run, since the clip folder ${clip} could not be made: ${err.message}`);
  }
  return {
    clip, records, sources: new Map(carrying.map((index) => [index, steps[index].record])), last: Math.max(...carrying), ffmpeg: encodes ? ffmpeg.program : null, deferred, env, run,
  };
}

const frameCount = (ms) => Math.floor((Math.max(0, Number(ms) || 0) * CLIP_FPS + 500) / 1000);

export function planFrames(params) {
  const given = params ?? {};
  const held = (duration) => (Number(duration) > 0 ? Number(duration) : 50);
  const sequence = (entries) => entries.map((entry) => ({
    key: entry?.action ? `action ${String(entry.action).toLowerCase()}` : entry?.binding ? `binding ${entry.binding}` : null,
    holdMs: entry?.action || entry?.binding ? held(entry.duration) : 0,
    gapMs: Number(entry?.wait) || 0,
  }));
  let plans;
  if (Array.isArray(given.tracks) && given.tracks.length > 0) {
    plans = given.tracks.map((track) => sequence(Array.isArray(track) ? track : []));
  } else if (Array.isArray(given.sequence) && given.sequence.length > 0) {
    plans = [sequence(given.sequence)];
  } else {
    const presses = Math.max(1, Math.floor(Number(given.count) || 1));
    const key = given.action ? `action ${given.action}` : `binding ${given.binding}`;
    plans = [Array.from({ length: presses }, (_, i) => ({ key, holdMs: held(given.duration), gapMs: i < presses - 1 ? (given.interval ?? 200) : 0 }))];
  }
  return Math.max(0, ...plans.map((steps) => steps.reduce((total, step, index) => {
    let span = 0;
    if (step.key !== null) {
      let wait = frameCount(step.gapMs);
      let next = index + 1;
      while (next < steps.length && steps[next].key === null) wait += frameCount(steps[next++].gapMs);
      const hold = Math.max(1, frameCount(step.holdMs));
      const busy = next < steps.length && steps[next].key === step.key ? hold + 1 : hold;
      span = Math.max(hold, busy - wait);
    }
    return total + span + frameCount(step.gapMs);
  }, 0)));
}

export async function recorderSource(className) {
  const assembled = includeClasses(await fs.readFile(RECORDER_PATH, 'utf-8'), RECORDER_INCLUDES);
  const hash = createHash('sha256').update(assembled).digest('hex').slice(0, 16);
  return assembled.replace(`"${RECORDER_HASH_TOKEN}"`, `"${hash}"`).replace(/\bClipRecorder\b/g, className);
}

export function encodeArgs(settings, output) {
  const { width, height, frames, scale } = settings;
  return [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-nostdin', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(CLIP_FPS), '-i', 'pipe:0',
    '-frames:v', String(frames),
    '-vf', `vflip,scale=${width * scale}:${height * scale}:flags=neighbor:out_color_matrix=bt601:out_range=tv,format=yuv420p`,
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-qp', '1', '-bf', '0',
    '-x264-params', 'colormatrix=smpte170m:colorprim=smpte170m:transfer=smpte170m',
    '-colorspace', 'smpte170m', '-color_primaries', 'smpte170m', '-color_trc', 'smpte170m', '-color_range', 'tv',
    '-an', '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

export function sidecarStats(text) {
  const [header = '', ...rows] = text.split('\n');
  const column = header.split('\t').indexOf('realMs');
  if (column < 0) return { realFps: null, longestFrameMs: null };
  const times = rows.filter((line) => line !== '').map((line) => Number(line.split('\t')[column]));
  let longest = 0;
  let previous = 0;
  for (const time of times) {
    if (Number.isFinite(time)) {
      longest = Math.max(longest, time - previous);
      previous = time;
    }
  }
  const lastMs = times.length > 0 ? times[times.length - 1] : 0;
  return {
    realFps: lastMs > 0 ? Math.round((times.length / (lastMs / 1000)) * 100) / 100 : null,
    longestFrameMs: Math.round(longest * 10) / 10,
  };
}

export async function recordClip(prepared, { client, step, index, hold, signal = null, isRunning = null, now = Date.now, claims = null }) {
  const params = step.sendParams ?? step.params ?? {};
  const settings = prepared.records.get(index);
  const record = prepared.sources.get(index);
  const releases = hold.release === index;
  const files = clipFiles(prepared.clip, index + 1, settings.name);
  const fetched = [];
  const written = [];
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'record-clip-'));
  const framesPath = path.join(temp, RECORDER_FILES.frames);
  try {
    const token = randomBytes(8).toString('hex');
    const className = `${RECORDER_CLASS}_${token}`;
    const scriptName = `${RECORDER_SCRIPT_PREFIX}${process.pid}-${token}`;

    const cache = await listRemoteDir(client, RECORD_CLIP_DIR, { underCache: true });
    const runDir = joinGamePath(joinGamePath(cache.root, String(cache.pid)), token);
    const leftovers = remoteLeftovers(cache);
    const setupLeaseMs = commandTimeout('execute_code') * (leftovers.length + 1) + commandTimeout('list_active_scripts')
      + commandTimeout('unload_script') * LEFTOVER_REMOVALS_PER_RUN + commandTimeout('execute_script') + CLAIM_SLACK_MS;
    claims?.add(token);
    const holder = await claimSweep(client, { token, out: runDir, leaseMs: setupLeaseMs });
    if (holder !== null) {
      claims?.delete(token);
      throw new Error(`another animation-capture sweep or clip recording, into ${holder}, holds this game: wait for it to finish. Nothing was recorded.`);
    }

    const gone = gameWatch(isRunning);
    let started = false;
    let outcome = null;
    let done;
    try {
      let listed = null;
      try {
        listed = await client.sendCommand('list_active_scripts', {});
      } catch {}
      const stale = (Array.isArray(listed?.scripts) ? listed.scripts : [])
        .map((script) => script?.name)
        .filter((name) => typeof name === 'string' && name.startsWith(RECORDER_SCRIPT_PREFIX) && name !== scriptName)
        .slice(0, LEFTOVER_REMOVALS_PER_RUN);
      for (const name of stale) await client.sendCommand('unload_script', { name }).catch(() => {});
      for (const folder of leftovers) await removeRemoteDir(client, folder, { pruneParent: true }).catch(() => {});

      const holdMs = 2 * commandTimeout('execute_code') + clipTiming.fetchBaseMs + CLAIM_SLACK_MS;
      const args = {
        outDir: runDir,
        plan: JSON.stringify(params),
        player: String(params.player ?? 0),
        frames: String(settings.frames),
        width: String(settings.width),
        height: String(settings.height),
        offsetX: String(settings.offset[0]),
        offsetY: String(settings.offset[1]),
        follow: String(settings.follow),
        video: String(settings.video),
        ...(settings.screen ? { screen: 'true' } : {}),
        claim: token,
        hold: String(holdMs / 1000),
        ...(settings.backdrop ? { backdrop: settings.backdrop } : {}),
        ...(settings.stills.length > 0
          ? {
              stills: JSON.stringify(settings.stills.map((still) => ({
                at: still.action ?? still.at, frames: still.frames, width: still.width, height: still.height,
                ...(still.screen ? { screen: true } : {}),
                ...(still.center ? { centerX: still.center[0], centerY: still.center[1] } : {}),
              }))),
              stillBackdrop: settings.backdrop ?? DEFAULT_BACKDROP,
            }
          : {}),
      };
      if (record.columns !== undefined) args.columns = JSON.stringify(record.columns);
      if (record.events !== undefined) {
        args.events = JSON.stringify(record.events.map((event) => {
          const entry = typeof event === 'string' ? { method: event } : event;
          return { method: entry.method, when: entry.when ?? 'before', values: entry.values ?? [], caller: entry.caller ?? false };
        }));
        fetched.push({ file: RECORDER_FILES.events, to: path.join(prepared.clip, `${files.stem}.events.tsv`) });
      }
      const source = await recorderSource(className);
      started = true;
      const reply = await client.sendCommand('execute_script', { source, name: scriptName, args });
      if (reply?.success === false) throw new Error(`the recorder did not start: ${withoutUnloadAdvice(reply.error ?? 'execute_script refused it')}`);
      // The watch reads a game gone only once it has seen it running
      await gone();

      const length = Math.max(settings.frames, planBound(params));
      const waitStarted = now();
      const deadline = waitStarted + length * clipTiming.deadlineMsPerFrame + clipTiming.deadlineSlackMs;
      const readProgress = async () => {
        try {
          const answer = await client.sendCommand('execute_code', { code: `return ${className}.Progress();` });
          return answer?.success !== true || typeof answer.result !== 'string' ? { error: answer?.error ?? 'no result came back' } : JSON.parse(answer.result);
        } catch (err) {
          return { error: err.message };
        }
      };
      const late = async (when) => {
        const progress = await readProgress();
        const read = progress.error
          ? `its progress could not be read (${progress.error})`
          : `the recorder had written ${progress.frames ?? 0} of ${progress.of ?? '?'} frames at ${progress.realFps ?? 0} real frames a second`;
        return { status: 'timeout', message: `the recording had not finished ${when}${Math.round((now() - waitStarted) / 1000)}s after it started: ${read}` };
      };
      const failed = async (why, { orDone = false } = {}) => {
        const seen = await readSentinel(client, runDir, { done: RECORDER_FILES.done, error: RECORDER_FILES.error, progress: RECORDER_FILES.unloaded }).catch(() => null);
        if (orDone && seen?.done === true) return { status: 'done' };
        if (seen?.error != null) return { status: 'error', message: seen.error.trim() || 'the recorder failed without saying why' };
        if (seen && seen.progress !== null) return { status: 'error', message: 'the recorder was unloaded before it finished' };
        return { status: 'error', message: `the recorder's state could not be read: ${why}` };
      };

      const located = await readProgress();
      const target = Number.isInteger(located.instanceId) && typeof located.type === 'string'
        ? { instanceId: located.instanceId, componentType: located.type, memberPath: 'Status' } : null;
      if (target === null) {
        if (signal?.aborted) outcome = { status: 'canceled' };
        else if (await gone()) outcome = { status: 'gone' };
        else outcome = await failed(located.error ?? `the recorder answered ${JSON.stringify(located)}`);
      }
      let left = settings.frames + RECORDER_LEAD_FRAMES;
      const pace = advancePace(now);
      let lag = 0;
      const lagLimit = length - settings.frames + DONE_LAG_FRAMES;
      while (outcome === null) {
        if (left <= 0 && lag >= lagLimit) {
          outcome = await late(`${DONE_LAG_FRAMES} frames past its length, `);
          break;
        }
        const frames = left > 0 ? pace.frames(left) : 1;
        if (left > 0) left -= frames;
        else lag++;
        let ran;
        if (signal?.aborted) ran = { status: 'canceled' };
        else {
          let stopped = false;
          let timer = null;
          let onAbort = null;
          const watch = new Promise((resolve) => {
            onAbort = () => resolve({ status: 'canceled' });
            signal?.addEventListener('abort', onAbort, { once: true });
            const look = async () => {
              if (await gone()) return resolve({ status: 'gone' });
              if (!stopped) timer = setTimeout(look, clipTiming.livenessMs);
            };
            timer = setTimeout(look, clipTiming.livenessMs);
          });
          const advanced = lockstep(client, 'advance', { frames }, null, { silenceMs: Math.max(deadline - now(), clipTiming.silenceMs) }).then(() => null, (err) => (
            err.code === COMMAND_TIMEOUT ? { status: 'late' }
              : err.code === COMMAND_CANCELED ? { status: 'canceled' } : { status: 'error', message: err.message }));
          try {
            ran = await Promise.race([advanced, watch]);
          } finally {
            stopped = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
          }
        }
        if (ran?.status === 'error' && await gone()) ran.status = 'gone';
        if (ran?.status === 'late') {
          outcome = await late('');
          break;
        }
        if (ran?.status === 'error') {
          outcome = { status: 'error', message: `the game did not run the recording's frames: ${ran.message}` };
          break;
        }
        if (ran) {
          outcome = ran;
          break;
        }
        pace.ran();
        if (left > 0) continue;
        let status;
        try {
          const reply = await client.sendCommand('inspect_component', target);
          status = reply?.success === false ? { why: reply.error ?? 'no error given' } : { value: reply?.value };
        } catch (err) {
          status = { why: err.message, canceled: err.code === COMMAND_CANCELED };
        }
        if (status.canceled || (status.why !== undefined && await gone())) {
          outcome = { status: status.canceled ? 'canceled' : 'gone' };
          break;
        }
        if (status.value === 'done') {
          outcome = { status: 'done' };
          break;
        }
        if (status.value !== 'recording') {
          outcome = await failed(status.why ?? `its status read ${JSON.stringify(status.value)}`, { orDone: true });
          break;
        }
      }
      if (outcome.status === 'canceled') throw new Error('the run was canceled during the recording');
      if (outcome.status === 'gone') throw new Error('the game stopped during the recording');
      if (outcome.status !== 'done') throw new Error(outcome.message);

      const lease = { token, out: runDir, leaseMs: clipTiming.fetchBaseMs + CLAIM_SLACK_MS };
      const at = (name) => joinGamePath(runDir, name);
      const total = settings.frames * settings.width * settings.height * 3;
      const { chunks: [doneBytes], reads: [framesRead = null] } = await readSegments(client, [{ path: at(RECORDER_FILES.done), offset: 0, length: DONE_MAX_BYTES }], {
        registrations: settings.video ? [{ path: at(RECORDER_FILES.frames), start: 0, end: total, lease }] : [],
      });
      try {
        if (doneBytes === null) throw new Error(`${at(RECORDER_FILES.done)} did not arrive from the game`);
        try {
          done = JSON.parse(doneBytes.toString('utf-8'));
        } catch (err) {
          throw new Error(`${at(RECORDER_FILES.done)} is not JSON (${err.message})`);
        }
        if (done.frames !== settings.frames || done.width !== settings.width || done.height !== settings.height) {
          throw new Error(`the recorder wrote ${done.frames} frames of ${done.width}x${done.height}, not the ${settings.frames} of ${settings.width}x${settings.height} asked for`);
        }

        if (framesRead) {
          const handle = await fs.open(framesPath, 'w');
          try {
            for (let offset = 0, index = 0; offset < total; offset += TRANSFER_MAX_BYTES, index++) {
              if (signal?.aborted) throw new Error('the run was canceled during the fetch');
              const length = Math.min(TRANSFER_MAX_BYTES, total - offset);
              let got;
              try {
                got = await framesRead.chunk(index, offset + length >= total);
              } catch (err) {
                throw new Error(`${at(RECORDER_FILES.frames)} did not arrive from the game: ${err.message}`);
              }
              if (got.problem !== undefined || got.data.length !== length) {
                throw new Error(`${at(RECORDER_FILES.frames)} did not arrive from the game: ${got.problem ?? `it held ${offset + got.data.length} of ${total} bytes`}`);
              }
              await handle.write(got.data);
            }
          } finally {
            await handle.close();
          }
        }
      } catch (err) {
        await framesRead?.drop();
        throw err;
      }

      const pulls = [{ gamePath: at(RECORDER_FILES.sidecar), localPath: files.sidecar }, ...fetched.map((file) => ({ gamePath: at(file.file), localPath: file.to }))];
      settings.stills.forEach((still, still0) => {
        const count = Number(done.stills?.[still0]?.frames) || 0;
        for (let offset = 0; offset < Math.min(count, still.frames); offset++) {
          for (const kind of ['scene', 'backdrop']) pulls.push({ gamePath: at(`still${still0 + 1}-${offset}-${kind}.png`), localPath: files.still(still0 + 1, offset, kind) });
        }
      });
      written.push(...pulls.map((pull) => pull.localPath));
      let pulled;
      try {
        pulled = await pullFiles(client, pulls, { lease });
      } catch (err) {
        pulled = { failed: [{ gamePath: pulls[0].gamePath, reason: err.message }] };
      }
      if (pulled.failed.length > 0) throw new Error(`${pulled.failed[0].gamePath} did not arrive from the game: ${pulled.failed[0].reason}`);
    } finally {
      const live = outcome?.status !== 'gone' && !(await gone());
      if (live) {
        const teardownLeaseMs = commandTimeout('unload_script') + 2 * commandTimeout('execute_code') + CLAIM_SLACK_MS;
        const release = [
          () => client.sendCommand('execute_code', { code: leaseCode({ token, out: runDir, leaseMs: teardownLeaseMs }) }),
          ...(started ? [() => client.sendCommand('unload_script', { name: scriptName })] : []),
          () => removeRemoteDir(client, runDir, { pruneParent: true }),
          async () => {
            await releaseClaim(client, token);
            claims?.delete(token);
          },
        ];
        for (const action of release) {
          try {
            await action();
          } catch {
            break;
          }
        }
      }
      if (hold.held && releases) {
        hold.held = false;
        if (live) await lockstep(client, 'run').catch(() => {});
      }
    }

    if (settings.video) {
      written.push(files.clip);
      const part = `${files.clip}.part`;
      try {
        const result = await new Promise((resolve) => {
          let child;
          try {
            child = spawn(...spawnArgs(prepared.ffmpeg, encodeArgs(settings, part), { stdio: ['pipe', 'pipe', 'pipe'] }));
          } catch (error) {
            resolve({ code: null, signal: null, stderr: '', error });
            return;
          }
          let stderr = '';
          let settled = false;
          let stopped = null;
          const stop = (why) => {
            stopped ??= why;
            try { child.kill('SIGKILL'); } catch {}
          };
          let encoded = 0;
          let advancedAt = Date.now();
          const timer = setInterval(() => {
            if (Date.now() - advancedAt >= clipTiming.encodeStallMs) {
              stop(`it took in no frame data and encoded no frame for ${Math.round(clipTiming.encodeStallMs / 1000)}s, at frame ${encoded} of ${settings.frames}`);
            }
          }, Math.min(1000, clipTiming.encodeStallMs / 4));
          // x264 holds back its first output frames for dozens of input frames, so the input it takes in counts as progress too
          const input = createReadStream(framesPath);
          input.on('data', () => { advancedAt = Date.now(); });
          input.on('error', (err) => stop(`the raw frames could not be read: ${err.message}`));
          child.stdin.on('error', () => {});
          input.pipe(child.stdin);
          let progress = '';
          child.stdout.on('data', (data) => {
            const lines = (progress + data.toString()).split('\n');
            progress = lines.pop();
            for (const line of lines) {
              const frame = /^frame=(\d+)$/.exec(line.trim());
              if (frame && Number(frame[1]) > encoded) {
                encoded = Number(frame[1]);
                advancedAt = Date.now();
              }
            }
          });
          const onAbort = () => stop('the run was canceled');
          signal?.addEventListener('abort', onAbort, { once: true });
          if (signal?.aborted) onAbort();
          const finish = (value) => {
            if (settled) return;
            settled = true;
            clearInterval(timer);
            input.destroy();
            signal?.removeEventListener('abort', onAbort);
            resolve({ ...value, stderr, stopped });
          };
          child.stderr.on('data', (data) => {
            if (stderr.length < 65536) stderr += data.toString();
          });
          child.on('error', (error) => finish({ code: null, signal: null, error }));
          child.on('close', (code, killed) => finish({ code, signal: killed, error: null }));
        });
        if (result.error || result.code !== 0) {
          const how = result.error ? result.error.message
            : result.stopped ? `it was killed: ${result.stopped}`
              : result.signal ? `it was killed by ${result.signal}` : `exit code ${result.code}`;
          const stderr = result.stderr.trim();
          throw new Error(`ffmpeg did not encode the clip (${how})${stderr ? `:\n${stderr.split('\n').slice(-10).join('\n')}` : ''}`);
        }
        await fs.rename(part, files.clip);
      } finally {
        await fs.rm(part, { force: true });
      }
    }

    const sidecar = await fs.readFile(files.sidecar, 'utf-8');
    const stats = sidecarStats(sidecar);
    const stills = settings.stills.map((still, still0) => {
      const got = done.stills?.[still0] ?? {};
      return {
        first: Number.isInteger(got.first) && got.first >= 0 ? got.first : null,
        frames: Math.min(Number(got.frames) || 0, still.frames),
        ...(still.screen ? { screen: true, width: still.width, height: still.height } : { offscreenFrames: Number(got.offscreen) || 0 }),
      };
    });
    const missed = settings.stills.flatMap((still, index) => {
      const got = stills[index];
      if (got.frames >= still.frames) return [];
      const number = index + 1;
      const what = `still ${number} wrote ${got.frames} of its ${still.frames} frame${still.frames === 1 ? '' : 's'}`;
      if (got.first === null) return [`${what}: no press of "${still.action}" went down during the recording`];
      const last = got.frames - 1;
      const kept = got.frames === 1 ? path.basename(files.still(number, 0, '{scene,backdrop}'))
        : path.basename(files.still(number, `{0..${last}}`, '{scene,backdrop}'));
      return [`${what}: it started on frame ${got.first} and the recording ended at frame ${settings.frames - 1}; kept ${kept}`];
    });
    const clip = {
      step: index + 1,
      ...(settings.name ? { name: settings.name } : {}),
      ...(settings.video ? { path: files.clip, width: settings.width * settings.scale, height: settings.height * settings.scale } : {}),
      frames: done.frames,
      seconds: settings.seconds,
      realFps: stats.realFps,
      longestFrameMs: stats.longestFrameMs,
      sidecar: files.sidecar,
      noCharacterFrames: done.noCharacter,
      ...(settings.video ? { offscreenFrames: done.offscreen } : {}),
      levelSeed: done.levelSeed,
      stills,
    };
    const findings = [];
    const declared = Array.isArray(record.columns) ? record.columns.map((column) => column.name) : [];
    const broken = validateFramesTsv(sidecar, { columns: declared, at: path.basename(files.sidecar) });
    if (broken.length > 0) findings.push(`the sidecar breaks its format: ${broken.slice(0, 3).join('; ')}${broken.length > 3 ? `; and ${broken.length - 3} more` : ''}`);
    for (const [still0, given] of (record.stills ?? []).entries()) {
      const frames = Array.from({ length: stills[still0].frames }, (_, offset) => ({
        scene: files.still(still0 + 1, offset, 'scene'), backdrop: files.still(still0 + 1, offset, 'backdrop'),
      }));
      if (frames.length === 0 || !isPlainObject(given)) continue;
      const { crop } = given;
      const scale = given.scale ?? 1;
      const color = given.edges !== undefined ? settings.backdrop ?? DEFAULT_BACKDROP : undefined;
      const shapes = crop !== undefined || scale > 1;
      const entry = stills[still0];
      const dirty = [];
      let failed = null;
      if (shapes || color) {
        const ffmpeg = ffmpegProgram();
        for (const [offset, frame] of frames.entries()) {
          const frameName = `recorded frame ${entry.first + offset} (file ${offset})`;
          try {
            if (shapes) await shapePng({ ffmpeg: ffmpeg.program, input: frame.scene, crop, scale, signal });
            const { edges } = await shapePng({ ffmpeg: ffmpeg.program, input: frame.backdrop, crop, scale, backdrop: color, signal });
            const counts = EDGE_NAMES.filter((edge) => edges?.[edge] > 0).map((edge) => `${edge} ${edges[edge]} px`);
            if (counts.length > 0) dirty.push(`${frameName} ${counts.join(', ')}`);
          } catch (err) {
            if (signal?.aborted) throw err;
            failed = `${frameName} could not be cut: ${err.message}`;
            break;
          }
        }
      }
      if (failed) {
        findings.push(`still ${still0 + 1}: ${failed}`);
        continue;
      }
      if (crop !== undefined || given.scale !== undefined) {
        Object.assign(entry, {
          ...(crop !== undefined ? { crop } : {}),
          ...(given.scale !== undefined ? { scale } : {}),
          width: (crop?.[2] ?? settings.stills[still0].width) * scale,
          height: (crop?.[3] ?? settings.stills[still0].height) * scale,
        });
      }
      if (dirty.length > 0) findings.push(`still ${still0 + 1}: its backdrop's edges are not all ${color}: ${dirty.join('; ')}`);
    }
    if (Object.hasOwn(record, 'columns') || Object.hasOwn(record, 'events')) {
      clip.threw = done.threw ?? 0;
      if (record.events !== undefined) {
        const file = path.join(prepared.clip, `${files.stem}.events.tsv`);
        const problems = validateEventsTsv(await fs.readFile(file, 'utf-8'), { at: path.basename(file) });
        if (problems.length > 0) findings.push(`the events file breaks its format: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? `; and ${problems.length - 3} more` : ''}`);
      }
    }
    return {
      plan: done.plan,
      stillsMissed: missed.length > 0 ? missed.join('; ') : null,
      findings: findings.length > 0 ? findings.join('; ') : null,
      clip,
    };
  } catch (err) {
    await Promise.all(written.map((file) => fs.rm(file, { force: true })));
    if (hold.held && releases) {
      hold.held = false;
      await lockstep(client, 'run').catch(() => {});
    }
    return { failure: err.message, canceled: Boolean(signal?.aborted) };
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
