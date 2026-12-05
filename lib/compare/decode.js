import { spawn } from 'child_process';

import { ffmpegProgram } from '../clip-recording.js';

const STDERR_TAIL_CHARS = 2000;

async function* ffmpegFrames(file, outputArgs) {
  const { program, display } = ffmpegProgram();
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-map', '0:v:0', ...outputArgs, '-f', 'image2pipe', '-'];
  const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf-8');
  child.stderr.on('data', (text) => {
    stderr = (stderr + text).slice(-STDERR_TAIL_CHARS);
  });
  const closed = new Promise((resolve) => {
    let spawnError = null;
    child.on('error', (err) => {
      spawnError = err;
    });
    child.on('close', (code, signal) => resolve({ code, signal, error: spawnError }));
  });
  const failure = (what) => Object.assign(new Error(`decoding ${file} through ${display} failed: ${what}${stderr.trim() ? `: ${stderr.trim()}` : ''}`), { decodeFailure: true });
  let ended = false;
  try {
    const chunks = [];
    let queued = 0;
    const take = (count) => {
      const out = Buffer.allocUnsafe(count);
      for (let filled = 0; filled < count;) {
        const used = Math.min(chunks[0].length, count - filled);
        chunks[0].copy(out, filled, 0, used);
        filled += used;
        if (used === chunks[0].length) chunks.shift();
        else chunks[0] = chunks[0].subarray(used);
      }
      queued -= count;
      return out;
    };
    let header = null;
    try {
      for await (const chunk of child.stdout) {
        chunks.push(chunk);
        queued += chunk.length;
        for (;;) {
          if (header === null) {
            let head = '';
            for (const each of chunks) {
              if (head.length >= 256) break;
              head += each.toString('latin1', 0, Math.min(each.length, 256 - head.length));
            }
            const pam = head.startsWith('P7') ? head.indexOf('ENDHDR\n') : -1;
            const ppm = head.startsWith('P6') ? /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(head) : null;
            if (pam !== -1) {
              const fields = Object.fromEntries(head.slice(3, pam).split('\n').filter(Boolean).map((line) => line.split(/\s+/)));
              header = { size: pam + 7, width: Number(fields.WIDTH), height: Number(fields.HEIGHT), channels: Number(fields.DEPTH) };
            } else if (ppm) {
              header = { size: ppm[0].length, width: Number(ppm[1]), height: Number(ppm[2]), channels: 3 };
            } else if (head.length >= 256 || (head.length >= 2 && !head.startsWith('P7') && !head.startsWith('P6'))) {
              throw failure(`ffmpeg wrote a frame header that does not parse (${JSON.stringify(head.slice(0, 16))})`);
            } else {
              break;
            }
          }
          const bytes = header.width * header.height * header.channels;
          if (queued < header.size + bytes) break;
          take(header.size);
          yield { width: header.width, height: header.height, data: take(bytes) };
          header = null;
        }
      }
    } catch (err) {
      if (err.decodeFailure) throw err;
      const exit = await closed;
      ended = true;
      throw failure(exit.error ? exit.error.message : err.message);
    }
    const exit = await closed;
    ended = true;
    if (exit.error) throw failure(exit.error.message);
    if (exit.code !== 0) throw failure(exit.signal ? `ffmpeg ended on ${exit.signal}` : `ffmpeg exited ${exit.code}`);
    if (queued > 0) throw failure(`ffmpeg's output ends in ${queued} bytes that are not a whole frame`);
  } finally {
    if (!ended) {
      child.kill('SIGKILL');
      await closed;
    }
  }
}

export async function decodePng(file) {
  for await (const frame of ffmpegFrames(file, ['-frames:v', '1', '-c:v', 'pam', '-pix_fmt', 'rgba'])) return frame;
  throw new Error(`decoding ${file} through ${ffmpegProgram().display} failed: ffmpeg wrote no frame`);
}

export function clipFrames(file) {
  return ffmpegFrames(file, ['-fps_mode', 'passthrough', '-c:v', 'ppm', '-pix_fmt', 'rgb24']);
}
