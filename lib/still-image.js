import { spawn } from 'child_process';
import { closeSync, openSync, readSync } from 'fs';
import fs from 'fs/promises';

import { spawnArgs } from './command-line.js';
import { FFMPEG_ENV, ffmpegProgram } from './clip-recording.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})$/;
const FFMPEG_PROBE_MS = 15000;
const MAX_STILL_SCALE = 8;

export function cropProblem(crop, size) {
  if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isInteger)) {
    return `crop must be [x, y, w, h] in whole pixels, got ${JSON.stringify(crop)}`;
  }
  const [x, y, w, h] = crop;
  const shown = `[${crop.join(', ')}]`;
  if (x < 0 || y < 0) return `crop ${shown} starts left of or above the still: x and y must be 0 or more`;
  if (w < 1 || h < 1) return `crop ${shown} is empty: w and h must be at least 1`;
  if (size && (x + w > size[0] || y + h > size[1])) return `crop ${shown} runs outside the ${size[0]}x${size[1]} still`;
  return null;
}

export function scaleProblem(scale) {
  if (Number.isInteger(scale) && scale >= 1 && scale <= MAX_STILL_SCALE) return null;
  return `scale must be a whole number from 1 to ${MAX_STILL_SCALE}, got ${JSON.stringify(scale)}`;
}

export async function pngEncoderProblem(run, env = process.env) {
  const ffmpeg = ffmpegProgram(env);
  const probe = await run(ffmpeg.program, ['-hide_banner', '-encoders'], { timeoutMs: FFMPEG_PROBE_MS });
  if (probe.error || probe.code !== 0) {
    const why = probe.error ? (probe.error.code === 'ENOENT' ? 'no such program' : probe.error.message) : `exit code ${probe.code}`;
    return `the configured ffmpeg, ${ffmpeg.display}, is not runnable (${why}): install ffmpeg or point ${FFMPEG_ENV} at it`;
  }
  if (!/\bpng\b/.test(probe.stdout)) return `the configured ffmpeg, ${ffmpeg.display}, lists no png encoder in its -encoders: use a build with one`;
  return null;
}

export function pngSize(file) {
  const head = Buffer.alloc(24);
  const fd = openSync(file, 'r');
  let read;
  try {
    read = readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  if (read < head.length || !head.subarray(0, 8).equals(PNG_SIGNATURE) || head.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error(`${file} is not a PNG`);
  }
  return [head.readUInt32BE(16), head.readUInt32BE(20)];
}

export async function shapePng({ ffmpeg, input, output = input, crop, scale = 1, backdrop, signal, timeoutMs = 30000 }) {
  const problem = scaleProblem(scale);
  if (problem) throw new Error(problem);
  const color = backdrop === undefined ? null : COLOR.exec(backdrop)?.slice(1).map((hex) => parseInt(hex, 16));
  if (color === undefined) throw new Error(`backdrop must be a color as #RRGGBB, got ${JSON.stringify(backdrop)}`);
  const size = pngSize(input);
  if (crop !== undefined) {
    const bounds = cropProblem(crop, size);
    if (bounds) throw new Error(bounds);
  }
  const [x, y, w, h] = crop ?? [0, 0, size[0], size[1]];
  const writes = crop !== undefined || scale > 1;
  const reply = { width: w * scale, height: h * scale, edges: null };
  if (!writes && !color) return reply;

  const cut = crop !== undefined ? `crop=${w}:${h}:${x}:${y}:exact=1` : 'null';
  // swscale's packed RGBA scale shifts some alpha values by one; through planar formats it is exact
  const shape = scale > 1 ? `format=gbrp|gbrap,scale=iw*${scale}:ih*${scale}:flags=neighbor` : null;
  let graph;
  let pngLabel = '[png]';
  if (writes && color) {
    graph = `[0:v]${cut},split=2[edges][still]` + (shape ? `;[still]${shape}[png]` : '');
    if (!shape) pngLabel = '[still]';
  } else if (writes) {
    graph = `[0:v]${crop !== undefined && shape ? `${cut},${shape}` : shape ?? cut}[png]`;
  } else {
    graph = `[0:v]${cut}[edges]`;
  }
  const part = `${output}.part`;
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input, '-filter_complex', graph];
  if (writes) args.push('-map', pngLabel, '-f', 'image2', '-update', '1', '-frames:v', '1', '-c:v', 'png', part);
  if (color) args.push('-map', '[edges]', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-frames:v', '1', 'pipe:1');
  const rawBytes = w * h * 3;

  try {
    const result = await new Promise((resolve) => {
      let child;
      try {
        child = spawn(...spawnArgs(ffmpeg, args, { stdio: ['ignore', color ? 'pipe' : 'ignore', 'pipe'] }));
      } catch (error) {
        resolve({ code: null, signal: null, stderr: '', raw: [], rawLength: 0, error });
        return;
      }
      let stderr = '';
      const raw = [];
      let rawLength = 0;
      let settled = false;
      let stopped = null;
      const stop = (why) => {
        stopped ??= why;
        try { child.kill('SIGKILL'); } catch {}
      };
      const timer = setTimeout(() => stop(`it did not finish within ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
      const onAbort = () => stop('the call was canceled');
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ ...value, stderr, stopped, raw, rawLength });
      };
      child.stdout?.on('data', (data) => {
        rawLength += data.length;
        if (rawLength <= rawBytes) raw.push(data);
      });
      child.stderr.on('data', (data) => {
        if (stderr.length < 65536) stderr += data.toString();
      });
      child.on('error', (error) => finish({ code: null, signal: null, error }));
      child.on('close', (code, killed) => finish({ code, signal: killed, error: null }));
    });
    if (result.error || result.code !== 0 || result.stopped) {
      const how = result.error ? result.error.message
        : result.stopped ? `it was killed: ${result.stopped}`
          : result.signal ? `it was killed by ${result.signal}` : `exit code ${result.code}`;
      const stderr = result.stderr.trim();
      throw new Error(`ffmpeg failed on ${input} (${how})${stderr ? `:\n${stderr.split('\n').slice(-10).join('\n')}` : ''}`);
    }
    if (color) {
      if (result.rawLength !== rawBytes) {
        throw new Error(`ffmpeg wrote ${result.rawLength} bytes of rgb24 for ${input}'s ${w}x${h} edge check, expected ${rawBytes}`);
      }
      const raw = Buffer.concat(result.raw);
      const differs = (col, row) => {
        const at = (row * w + col) * 3;
        return raw[at] !== color[0] || raw[at + 1] !== color[1] || raw[at + 2] !== color[2];
      };
      reply.edges = { top: 0, bottom: 0, left: 0, right: 0 };
      for (let col = 0; col < w; col++) {
        if (differs(col, 0)) reply.edges.top++;
        if (differs(col, h - 1)) reply.edges.bottom++;
      }
      for (let row = 0; row < h; row++) {
        if (differs(0, row)) reply.edges.left++;
        if (differs(w - 1, row)) reply.edges.right++;
      }
    }
    if (writes) await fs.rename(part, output);
  } finally {
    if (writes) await fs.rm(part, { force: true });
  }
  return reply;
}
