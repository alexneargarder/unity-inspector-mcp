import { spawn } from 'child_process';
import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  CLAIM_SLACK_MS, LEFTOVER_REMOVALS_PER_RUN, budgeted, claimSweep, gameWatch, joinGamePath, leaseCode, releaseClaim, remoteLeftovers,
} from './animation-capture.js';
import { backdropColor } from './backdrop.js';
import { runChild } from './game-process.js';
import { TRANSFER_MAX_BYTES, listRemoteDir, pullFiles, readSegments, readSentinel, removeRemoteDir } from './remote-files.js';
import { lockstep } from './lockstep.js';
import { includeClasses } from './script-include.js';
import { COMMAND_CANCELED, COMMAND_TIMEOUT, LOCKSTEP_MAX_ADVANCE_FRAMES, commandTimeout, withoutUnloadAdvice } from './unity-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const RECORDER_PATH = path.join(__dirname, 'clip-recorder.cs');
export const RECORDER_INCLUDES = ['PlainBackdrop', 'SceneCrop', 'LiveClaim', 'LevelSeed', 'FreshPool', 'PhaseClock', 'TieBreak'];
export const RECORDER_CLASS = 'ClipRecorder';
export const RECORDER_SCRIPT_PREFIX = 'record-clip-';
export const RECORD_CLIP_DIR = 'record-clip';
export const CLIP_FPS = 30;
export const MAX_RAW_BYTES = 256 * 1024 * 1024;
export const FFMPEG_ENV = 'UNITY_INSPECTOR_FFMPEG';
export const RECORDER_FILES = { frames: 'frames.rgb', sidecar: 'frames.tsv', done: 'done', error: 'error', unloaded: 'unloaded' };
export const SIDECAR_SUFFIX = '.frames.tsv';
export const RECORD_KEYS = ['seconds', 'box', 'offset', 'follow', 'backdrop'];
const DONE_MAX_BYTES = 1024 * 1024;
const FFMPEG_PROBE_MS = 15000;

export const RECORDER_LEAD_FRAMES = 1;
export const DONE_LAG_FRAMES = 30;

export const clipTiming = {
  livenessMs: 250,
  deadlineMsPerFrame: 500,
  deadlineSlackMs: 30000,
  fetchBaseMs: 60000,
  fetchMsPer4MiB: 1000,
  encodeBaseMs: 60000,
  encodeMsPerFrame: 200,
};

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const inRange = (value, low, high) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

export function recordSettings(record) {
  const problems = [];
  if (!isPlainObject(record)) return { problems: ['"record" must be an object'], settings: null };
  for (const key of Object.keys(record)) {
    if (!RECORD_KEYS.includes(key)) problems.push(`unknown "record" key "${key}" (allowed: ${RECORD_KEYS.join(', ')})`);
  }

  const { seconds } = record;
  if (!inRange(seconds, 1, 30) || Math.abs(seconds * CLIP_FPS - Math.round(seconds * CLIP_FPS)) > 1e-9) {
    problems.push(`"record.seconds" must be a number of seconds from 1 to 30 that makes whole frames at ${CLIP_FPS} a second, got ${JSON.stringify(seconds)}`);
  }

  let halves = [24, 24];
  if (record.box !== undefined) {
    const box = record.box;
    halves = typeof box === 'number' ? [box, box] : box;
    if (!(Array.isArray(halves) && halves.length === 2 && halves.every((half) => inRange(half, 1, 256)))) {
      problems.push(`"record.box" must be a half-size from 1 to 256 world units or [halfWidth, halfHeight] of two, got ${JSON.stringify(box)}`);
      halves = [24, 24];
    } else if (!halves.every((half) => Number.isInteger(2 * half))) {
      problems.push(`"record.box" must make a box a whole number of world units wide and high, got ${JSON.stringify(box)}, a box of ${2 * halves[0]}x${2 * halves[1]}`);
      halves = [24, 24];
    }
  }

  let offset = [0, 0];
  if (record.offset !== undefined) {
    if (Array.isArray(record.offset) && record.offset.length === 2 && record.offset.every((part) => Number.isInteger(part))) {
      offset = record.offset;
    } else {
      problems.push(`"record.offset" must be [x, y] in whole world units, got ${JSON.stringify(record.offset)}`);
    }
  }

  if (record.follow !== undefined && typeof record.follow !== 'boolean') problems.push(`"record.follow" must be a boolean, got ${JSON.stringify(record.follow)}`);

  let backdrop = null;
  try {
    backdrop = backdropColor(record.backdrop);
  } catch {
    problems.push(`"record.backdrop" must be true, false or a color as #RRGGBB, got ${JSON.stringify(record.backdrop)}`);
  }

  const frames = Math.round((inRange(seconds, 1, 30) ? seconds : 1) * CLIP_FPS);
  const width = 2 * halves[0];
  const height = 2 * halves[1];
  const rawBytes = width * height * 3 * frames;
  if (problems.length === 0 && rawBytes > MAX_RAW_BYTES) {
    problems.push(`"record" would capture ${rawBytes} bytes of raw frames (${frames} frames of ${width}x${height}), over the ${MAX_RAW_BYTES / 1024 / 1024} MiB cap: use a smaller box or fewer seconds`);
  }

  return {
    problems,
    settings: {
      seconds, frames, width, height, offset, follow: record.follow !== false, backdrop, scale: Math.max(width, height) <= 256 ? 8 : 4, rawBytes,
    },
  };
}

export function ffmpegProgram(env = process.env) {
  const given = String(env[FFMPEG_ENV] ?? '').trim();
  return given ? { program: given, display: `${FFMPEG_ENV} (${given})` } : { program: 'ffmpeg', display: 'ffmpeg on PATH' };
}

export async function prepareClip({ clip, steps, cleanup, env = process.env, run = runChild }) {
  const problems = [];
  const carrying = [];
  steps.forEach((step, index) => {
    if (!isPlainObject(step) || step.record === undefined) return;
    carrying.push(index);
    const where = `step ${index + 1}`;
    if (step.command !== 'simulate_input') problems.push(`${where}: "record" goes on a simulate_input step, not ${JSON.stringify(step.command)}`);
    if (step.until !== undefined) problems.push(`${where}: "record" cannot go on a step with "until": the recorder starts its plan once`);
  });
  cleanup.forEach((step, index) => {
    if (isPlainObject(step) && step.record !== undefined) problems.push(`cleanup step ${index + 1}: "record" cannot go on a cleanup step`);
  });
  if (carrying.length === 0) problems.push('clip was given, but no step carries "record" to say which plan to record');
  if (carrying.length > 1) problems.push(`steps ${carrying.map((index) => index + 1).join(', ')} all carry "record", and a clip records one plan`);
  const index = carrying.length === 1 ? carrying[0] : null;

  let settings = null;
  if (index !== null) {
    const read = recordSettings(steps[index].record);
    problems.push(...read.problems.map((problem) => `step ${index + 1}: ${problem}`));
    settings = read.settings;
  }

  if (typeof clip !== 'string' || !path.isAbsolute(clip) || !clip.endsWith('.mp4')) {
    problems.push(`clip must be an absolute path ending .mp4, got ${JSON.stringify(clip)}`);
  } else {
    try {
      if (!(await fs.stat(path.dirname(clip))).isDirectory()) problems.push(`clip's folder ${path.dirname(clip)} is not a folder`);
    } catch {
      problems.push(`clip's folder ${path.dirname(clip)} does not exist`);
    }
  }

  const ffmpeg = ffmpegProgram(env);
  const probe = await run(ffmpeg.program, ['-hide_banner', '-encoders'], { timeoutMs: FFMPEG_PROBE_MS });
  if (probe.error || probe.code !== 0) {
    const why = probe.error ? (probe.error.code === 'ENOENT' ? 'no such program' : probe.error.message) : `exit code ${probe.code}`;
    problems.push(`the configured ffmpeg, ${ffmpeg.display}, is not runnable (${why}): install ffmpeg or point ${FFMPEG_ENV} at it`);
  } else if (!/\blibx264\b/.test(probe.stdout)) {
    problems.push(`the configured ffmpeg, ${ffmpeg.display}, lists no libx264 encoder in its -encoders: use a build with libx264`);
  }

  if (problems.length > 0) throw new Error(`Nothing was run, since the clip cannot be recorded: ${problems.join('; ')}`);
  return { clip, index, settings, ffmpeg: ffmpeg.program };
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
  return includeClasses(await fs.readFile(RECORDER_PATH, 'utf-8'), RECORDER_INCLUDES).replace(/\bClipRecorder\b/g, className);
}

const fetchBudgetMs = (rawBytes) => clipTiming.fetchBaseMs + Math.ceil(rawBytes / (4 * 1024 * 1024)) * clipTiming.fetchMsPer4MiB;

export function encodeArgs(prepared, framesPath, output) {
  const { width, height, frames, scale } = prepared.settings;
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(CLIP_FPS), '-i', framesPath,
    '-frames:v', String(frames),
    '-vf', `vflip,scale=${width * scale}:${height * scale}:flags=neighbor:out_color_matrix=bt601:out_range=tv,format=yuv420p`,
    '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-qp', '1',
    '-x264-params', 'colormatrix=smpte170m:colorprim=smpte170m:transfer=smpte170m',
    '-colorspace', 'smpte170m', '-color_primaries', 'smpte170m', '-color_trc', 'smpte170m', '-color_range', 'tv',
    '-an', '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

export function sidecarStats(text) {
  const times = text.split('\n').slice(1).filter((line) => line !== '').map((line) => Number(line.split('\t')[1]));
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

export async function recordClip(prepared, { client, step, sidecarPath, hold, signal = null, isRunning = null, now = Date.now }) {
  const params = step.sendParams ?? step.params ?? {};
  const { settings } = prepared;
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'record-clip-'));
  const framesPath = path.join(temp, RECORDER_FILES.frames);
  try {
    const token = randomBytes(8).toString('hex');
    const className = `${RECORDER_CLASS}_${token}`;
    const scriptName = `${RECORDER_SCRIPT_PREFIX}${process.pid}-${token}`;
    const source = await recorderSource(className);

    const cache = await listRemoteDir(client, RECORD_CLIP_DIR, { underCache: true });
    const runDir = joinGamePath(joinGamePath(cache.root, String(cache.pid)), token);
    const leftovers = remoteLeftovers(cache);
    const setupLeaseMs = commandTimeout('execute_code') * (leftovers.length + 1) + commandTimeout('list_active_scripts')
      + commandTimeout('unload_script') * LEFTOVER_REMOVALS_PER_RUN + commandTimeout('execute_script') + CLAIM_SLACK_MS;
    const holder = await claimSweep(client, { token, out: runDir, leaseMs: setupLeaseMs });
    if (holder !== null) {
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

      const holdMs = 2 * commandTimeout('execute_code') + fetchBudgetMs(settings.rawBytes) + CLAIM_SLACK_MS;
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
        claim: token,
        hold: String(holdMs / 1000),
        ...(settings.backdrop ? { backdrop: settings.backdrop } : {}),
      };
      started = true;
      const reply = await client.sendCommand('execute_script', { source, name: scriptName, args });
      if (reply?.success === false) throw new Error(`the recorder did not start: ${withoutUnloadAdvice(reply.error ?? 'execute_script refused it')}`);

      const nominalFrames = Math.max(settings.frames, planFrames(params));
      const waitStarted = now();
      const deadline = waitStarted + nominalFrames * clipTiming.deadlineMsPerFrame + clipTiming.deadlineSlackMs;
      const names = { done: RECORDER_FILES.done, error: RECORDER_FILES.error, progress: RECORDER_FILES.unloaded };
      const late = async (when) => {
        let progress;
        try {
          const answer = await client.sendCommand('execute_code', { code: `return ${className}.Progress();` });
          progress = answer?.success !== true || typeof answer.result !== 'string' ? { error: answer?.error ?? 'no result came back' } : JSON.parse(answer.result);
        } catch (err) {
          progress = { error: err.message };
        }
        const read = progress.error
          ? `its progress could not be read (${progress.error})`
          : `the recorder had written ${progress.frames ?? 0} of ${progress.of ?? '?'} frames at ${progress.realFps ?? 0} real frames a second`;
        return { status: 'timeout', message: `the recording had not finished ${when}${Math.round((now() - waitStarted) / 1000)}s after it started: ${read}` };
      };

      let left = nominalFrames + RECORDER_LEAD_FRAMES;
      let lag = 0;
      for (;;) {
        if (left <= 0 && lag >= DONE_LAG_FRAMES) {
          outcome = await late(`${DONE_LAG_FRAMES} frames past its length, `);
          break;
        }
        const frames = left > 0 ? Math.min(left, LOCKSTEP_MAX_ADVANCE_FRAMES) : 1;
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
          const advanced = lockstep(client, 'advance', { frames }, Math.max(1, deadline - now())).then(() => null, (err) => (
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
        const seen = await readSentinel(client, runDir, names).catch(() => null);
        if (seen?.error != null) {
          outcome = { status: 'error', message: seen.error.trim() || 'the recorder failed without saying why' };
          break;
        }
        if (seen?.done) {
          outcome = { status: 'done' };
          break;
        }
        if (seen && seen.progress !== null) {
          outcome = { status: 'error', message: 'the recorder was unloaded before it finished' };
          break;
        }
        if (now() >= deadline) {
          outcome = await late('');
          break;
        }
      }
      if (outcome.status === 'canceled') throw new Error('the run was canceled during the recording');
      if (outcome.status === 'gone') throw new Error('the game stopped during the recording');
      if (outcome.status !== 'done') throw new Error(outcome.message);

      const bounded = budgeted(client, fetchBudgetMs(settings.rawBytes), "the recording's files");
      const at = (name) => joinGamePath(runDir, name);
      const [doneBytes] = await readSegments(bounded, [{ path: at(RECORDER_FILES.done), offset: 0, length: DONE_MAX_BYTES }]);
      if (doneBytes === null) throw new Error(`${at(RECORDER_FILES.done)} did not arrive from the game`);
      try {
        done = JSON.parse(doneBytes.toString('utf-8'));
      } catch (err) {
        throw new Error(`${at(RECORDER_FILES.done)} is not JSON (${err.message})`);
      }
      if (done.frames !== settings.frames || done.width !== settings.width || done.height !== settings.height) {
        throw new Error(`the recorder wrote ${done.frames} frames of ${done.width}x${done.height}, not the ${settings.frames} of ${settings.width}x${settings.height} asked for`);
      }

      const total = settings.frames * settings.width * settings.height * 3;
      const handle = await fs.open(framesPath, 'w');
      try {
        for (let offset = 0; offset < total; offset += TRANSFER_MAX_BYTES) {
          const length = Math.min(TRANSFER_MAX_BYTES, total - offset);
          let chunk;
          try {
            [chunk] = await readSegments(bounded, [{ path: at(RECORDER_FILES.frames), offset, length }]);
          } catch (err) {
            throw new Error(`${at(RECORDER_FILES.frames)} did not arrive from the game: ${err.message}`);
          }
          if (chunk === null || chunk.length !== length) {
            throw new Error(`${at(RECORDER_FILES.frames)} did not arrive from the game: ${chunk === null ? 'it could not be read' : `it held ${offset + chunk.length} of ${total} bytes`}`);
          }
          await handle.write(chunk);
        }
      } finally {
        await handle.close();
      }

      let pulled;
      try {
        pulled = await pullFiles(bounded, [{ gamePath: at(RECORDER_FILES.sidecar), localPath: sidecarPath }]);
      } catch (err) {
        pulled = { failed: [{ gamePath: at(RECORDER_FILES.sidecar), reason: err.message }] };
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
          () => releaseClaim(client, token),
        ];
        for (const action of release) {
          try {
            await action();
          } catch {
            break;
          }
        }
      }
      if (hold.held) {
        hold.held = false;
        if (live) await lockstep(client, 'run').catch(() => {});
      }
    }

    const part = `${prepared.clip}.part`;
    const timeoutMs = clipTiming.encodeBaseMs + settings.frames * clipTiming.encodeMsPerFrame;
    try {
      const result = await new Promise((resolve) => {
        let child;
        try {
          child = spawn(prepared.ffmpeg, encodeArgs(prepared, framesPath, part), { stdio: ['ignore', 'ignore', 'pipe'] });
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
        const timer = setTimeout(() => stop(`it did not finish within ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
        const onAbort = () => stop('the run was canceled');
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        const finish = (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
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
      await fs.rename(part, prepared.clip);
    } finally {
      await fs.rm(part, { force: true });
    }

    const stats = sidecarStats(await fs.readFile(sidecarPath, 'utf-8'));
    return {
      plan: done.plan,
      clip: {
        path: prepared.clip,
        width: settings.width * settings.scale,
        height: settings.height * settings.scale,
        frames: done.frames,
        seconds: settings.seconds,
        realFps: stats.realFps,
        longestFrameMs: stats.longestFrameMs,
        sidecar: sidecarPath,
        noCharacterFrames: done.noCharacter,
        offscreenFrames: done.offscreen,
        levelSeed: done.levelSeed,
      },
    };
  } catch (err) {
    await fs.rm(sidecarPath, { force: true });
    return { failure: err.message, canceled: Boolean(signal?.aborted) };
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
