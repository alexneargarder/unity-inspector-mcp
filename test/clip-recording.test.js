import './support/session.js';
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { fakeProcReader } from './support/fake-proc.js';
import { fakeRemoteFs, remoteFsHandler } from './support/remote-fs.js';
import { fakeSlot } from './support/claim-slot.js';
import { reply, startStubServer } from './support/stub-server.js';

const { handleToolCall, buildToolList } = await import('../index.js');
const { runTestScript, compactTestScriptReply, testResultsFile } = await import('../lib/script-library.js');
const {
  FFMPEG_ENV, MAX_RAW_BYTES, RECORDER_FILES, RECORD_CLIP_DIR, RECORDER_PATH, clipTiming, encodeArgs, ffmpegProgram, planFrames, prepareClip, recordSettings, recorderSource, sidecarStats,
} = await import('../lib/clip-recording.js');
const { LEFTOVER_AGE_MS } = await import('../lib/animation-capture.js');
const { UnityInspectorClient } = await import('../lib/unity-client.js');
const { setProcReader } = await import('../lib/game-process.js');

setProcReader(fakeProcReader({}));
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'clip-recording-test-'));
const savedTiming = { ...clipTiming };
const savedFfmpeg = process.env[FFMPEG_ENV];

after(async () => {
  setProcReader(null);
  Object.assign(clipTiming, savedTiming);
  if (savedFfmpeg === undefined) delete process.env[FFMPEG_ENV];
  else process.env[FFMPEG_ENV] = savedFfmpeg;
  delete process.env.STUB_FFMPEG_MODE;
  await fs.rm(scratch, { recursive: true, force: true });
});

const STUB_FFMPEG = path.join(scratch, 'stub-ffmpeg');
const STUB_FFMPEG_LOG = path.join(scratch, 'stub-ffmpeg.log');
const STUB_FFMPEG_INPUT = path.join(scratch, 'stub-ffmpeg-input');
await fs.writeFile(STUB_FFMPEG, `#!/bin/sh
printf '%s\\n' "$*" >> "${STUB_FFMPEG_LOG}"
case " $* " in
  *" -encoders "*)
    [ "$STUB_FFMPEG_MODE" = broken ] && exit 3
    [ "$STUB_FFMPEG_MODE" = nolibx264 ] && { echo " V....D libx265  libx265 H.265"; exit 0; }
    echo " V....D libx264  libx264 H.264 / AVC"; exit 0 ;;
esac
input=""
prev=""
for arg; do
  [ "$prev" = "-i" ] && input="$arg"
  prev="$arg"
  last="$arg"
done
cp "$input" "${STUB_FFMPEG_INPUT}"
printf 'partial' > "$last"
case "$STUB_FFMPEG_MODE" in
  fail) echo "the stub encoder failed" >&2; exit 1 ;;
  kill) kill -9 $$ ;;
esac
printf 'an mp4' > "$last"
`, { mode: 0o755 });

beforeEach(async () => {
  Object.assign(clipTiming, savedTiming, {
    nominalMsPerFrame: 1, pollMs: 10, livenessMs: 5, deadlineMsPerFrame: 0, deadlineSlackMs: 3000,
  });
  process.env[FFMPEG_ENV] = STUB_FFMPEG;
  delete process.env.STUB_FFMPEG_MODE;
  await fs.rm(STUB_FFMPEG_LOG, { force: true });
  await fs.rm(STUB_FFMPEG_INPUT, { force: true });
});

const exists = (file) => fs.access(file).then(() => true, () => false);

async function tempDir(t, prefix = 'case-') {
  const dir = await fs.mkdtemp(path.join(scratch, prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeScript(dir, script) {
  const file = path.join(dir, 'clip-script.json');
  await fs.writeFile(file, JSON.stringify({ name: 'Clip', ...script }));
  return file;
}

const PLAN = { sequence: [{ action: 'right', duration: 100 }, { wait: 100 }, { action: 'jump', duration: 50 }] };
const markedStep = (record = { seconds: 1, box: 2 }, extra = {}) => ({ command: 'simulate_input', params: PLAN, record, ...extra });
const PLAN_RESULT = { success: true, form: 'sequence', steps: 3, framesRead: [3, null, 2] };

const recordTemps = async () => (await fs.readdir(os.tmpdir())).filter((name) => name.startsWith('record-clip-'));

// What the recorder leaves on a finished run: the frames, the sidecar, the done sentinel and its hold on the slot
function finishRecording(game, args, { plan = PLAN_RESULT, frames = Number(args.frames), short = 0, sidecar = true, done = {} } = {}) {
  const { remote, slot } = game;
  const at = (name) => path.posix.join(args.outDir, name);
  const size = Number(args.width) * Number(args.height) * 3 * frames;
  const bytes = Buffer.alloc(size - short);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 251;
  remote.write(at(RECORDER_FILES.frames), bytes);
  if (sidecar) {
    const lines = ['frame\trealMs\tcenterX\tcenterY\tbroX\tbroY\tkeys\tflags'];
    for (let i = 0; i < frames; i++) lines.push(`${i}\t${(i + 1) * 40 + (i === 5 ? 60 : 0)}\t10\t20\t10\t12\t${i < 3 ? 'right' : ''}\t`);
    remote.write(at(RECORDER_FILES.sidecar), `${lines.join('\n')}\n`);
  }
  remote.write(at(RECORDER_FILES.done), JSON.stringify({
    plan, frames, width: Number(args.width), height: Number(args.height), noCharacter: 2, offscreen: 3, ...done,
  }));
  slot.entry = { kind: 'claim', token: args.claim, out: args.outDir, leaseEnd: slot.now + Number(args.hold) };
  slot.history.push({ why: 'finish', entry: slot.entry });
}

async function clipGame(t, { onRecorder = finishRecording, scriptReply = null, progress = { frames: 7, of: 30, realFps: 4.5 }, loaded = [] } = {}) {
  const remote = fakeRemoteFs({ temporaryCachePath: path.join(scratch, 'game-cache') });
  const slot = fakeSlot();
  const game = { remote, slot, seen: [], times: [], recorder: null, scripts: new Set(loaded), unloads: [] };
  const handler = remoteFsHandler(remote, {
    execute_code: (request, socket) => {
      if (/^return ClipRecorder_[0-9a-f]+\.Progress\(\);$/.test(request.params.code)) {
        return reply(socket, request.id, { success: true, resultSet: true, result: JSON.stringify(progress) });
      }
      return reply(socket, request.id, { success: true, resultSet: true, result: slot.answer(request.params.code) });
    },
    execute_script: async (request, socket) => {
      const { name, args } = request.params;
      game.recorder = request.params;
      game.scripts.add(name);
      if (scriptReply) return reply(socket, request.id, scriptReply);
      slot.entry = { kind: 'sweep', out: args.outDir };
      slot.history.push({ why: 'script', entry: slot.entry });
      await onRecorder?.(game, args);
      return reply(socket, request.id, { success: true });
    },
    unload_script: (request, socket) => {
      game.scripts.delete(request.params.name);
      game.unloads.push(request.params.name);
      if (slot.entry?.kind === 'sweep') slot.entry = null;
      slot.history.push({ why: 'unload', entry: slot.entry });
      return reply(socket, request.id, { success: true });
    },
    list_active_scripts: (request, socket) => reply(socket, request.id, { count: game.scripts.size, scripts: [...game.scripts].map((name) => ({ name })) }),
  });
  const stub = await startStubServer((request, socket) => {
    game.seen.push(request);
    game.times.push(Date.now());
    return handler(request, socket);
  });
  const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port, connectTimeoutMs: 2000 });
  t.after(async () => {
    client.disconnect();
    await stub.close();
  });
  game.client = client;
  game.methods = () => game.seen.map((request) => request.method);
  game.root = path.posix.join(path.join(scratch, 'game-cache'), RECORD_CLIP_DIR);
  game.filesUnder = (folder) => [...remote.files.keys()].filter((file) => file.startsWith(`${folder}/`));
  return game;
}

async function recordRun(t, game, { steps = [markedStep()], cleanup, clipName = 'take-after.mp4', options = {} } = {}) {
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps, ...(cleanup ? { cleanup } : {}) });
  const clip = path.join(dir, clipName);
  const resultsFile = path.join(dir, 'results', 'clip-script-2026-11-26T10-00-00-000Z.json');
  const run = await runTestScript(script, game.client, { clip, resultsFile, isRunning: async () => null, ...options });
  return { run, clip, dir, resultsFile, sidecar: resultsFile.replace(/\.json$/, '.frames.tsv') };
}

async function assertLeftNothing(game, { clip, sidecar }) {
  const runDir = game.recorder?.args?.outDir;
  if (runDir) {
    assert.ok(game.unloads.includes(game.recorder.name), 'the recorder was unloaded');
    assert.deepEqual(game.filesUnder(runDir), [], 'the run folder was removed');
    assert.equal(game.slot.entry, null, 'the claim was released');
  }
  assert.deepEqual(await recordTemps(), [], 'the temporary frames folder was removed');
  assert.equal(await exists(`${clip}.part`), false, 'no .part file is left');
  assert.equal(await exists(clip), false, 'no clip was written');
  assert.equal(await exists(sidecar), false, 'no sidecar is left');
}

test('clip refuses a script whose record steps are misplaced, before any command is sent', async (t) => {
  const game = await clipGame(t);
  const cases = [
    [[{ command: 'ping' }], /no step carries "record"/],
    [[markedStep(), markedStep()], /steps 1, 2 all carry "record", and a clip records one plan/],
    [[markedStep(undefined, { until: { timeout: 1 }, expect: { success: true } })], /step 1: "record" cannot go on a step with "until"/],
    [[{ command: 'execute_code', params: { code: 'return 1;' }, record: { seconds: 1 } }], /step 1: "record" goes on a simulate_input step, not "execute_code"/],
  ];
  for (const [steps, expected] of cases) {
    const { run } = await recordRun(t, game, { steps });
    assert.equal(run.passed, false);
    assert.match(run.error, expected);
    assert.match(run.error, /^Nothing was run, since the clip cannot be recorded/);
  }
  const { run } = await recordRun(t, game, { steps: [markedStep()], cleanup: [markedStep()] });
  assert.match(run.error, /cleanup step 1: "record" cannot go on a cleanup step/);
  assert.deepEqual(game.seen, [], 'nothing reached the game');
});

test('clip refuses record values out of range and raw frames over the cap', async (t) => {
  const game = await clipGame(t);
  const cases = [
    [{ seconds: 0 }, /"record\.seconds" must be a number of seconds from 1 to 30/],
    [{ seconds: 31 }, /"record\.seconds"/],
    [{ seconds: 1.01 }, /whole frames at 30 a second/],
    [{ seconds: '{{s}}' }, /"record\.seconds"/],
    [{ seconds: 1, box: 0.5 }, /"record\.box" must be a half-size from 1 to 256/],
    [{ seconds: 1, box: [1, 257] }, /"record\.box"/],
    [{ seconds: 1, box: [4, 4, 4] }, /"record\.box"/],
    [{ seconds: 1, offset: [1] }, /"record\.offset" must be \[x, y\]/],
    [{ seconds: 1, follow: 'no' }, /"record\.follow" must be a boolean/],
    [{ seconds: 1, backdrop: 'pink' }, /"record\.backdrop" must be true, false or a color as #RRGGBB/],
    [{ seconds: 1, scale: 0 }, /"record\.scale" must be a whole number from 1 to 8/],
    [{ seconds: 1, scale: 9 }, /"record\.scale"/],
    [{ seconds: 1, scale: 1.5 }, /"record\.scale"/],
    [{ seconds: 1, frames: 3 }, /unknown "record" key "frames"/],
    [{ seconds: 30, box: 256 }, new RegExp(`over the ${MAX_RAW_BYTES / 1024 / 1024} MiB cap`)],
  ];
  for (const [record, expected] of cases) {
    const { run } = await recordRun(t, game, { steps: [markedStep(record)] });
    assert.match(run.error ?? '', expected, JSON.stringify(record));
  }
  assert.deepEqual(game.seen, [], 'nothing reached the game');
});

test('record settings take their boundaries and defaults, the pixel size rounded up to even', () => {
  const defaults = recordSettings({ seconds: 1 });
  assert.deepEqual(defaults.problems, []);
  assert.deepEqual(defaults.settings, {
    seconds: 1, frames: 30, halfWidth: 24, halfHeight: 24, width: 48, height: 48, offset: [0, 0], follow: true, backdrop: null, scale: 2, rawBytes: 48 * 48 * 3 * 30,
  });
  const edges = recordSettings({ seconds: 30, box: [1, 256], offset: [-3, 4.5], follow: false, backdrop: true, scale: 8 });
  assert.deepEqual(edges.problems, []);
  assert.equal(edges.settings.frames, 900);
  assert.equal(edges.settings.width, 2);
  assert.equal(edges.settings.height, 512);
  assert.equal(edges.settings.backdrop, '#FF00FF');
  assert.equal(edges.settings.follow, false);
  const fractional = recordSettings({ seconds: 1.5, box: 24.25, backdrop: '#404040', scale: 1 });
  assert.deepEqual(fractional.problems, []);
  assert.equal(fractional.settings.frames, 45);
  assert.equal(fractional.settings.width, 50);
  assert.equal(fractional.settings.backdrop, '#404040');
  assert.deepEqual(recordSettings({ seconds: 30, box: [256, 97] }).problems, [], 'just under the cap');
  assert.match(recordSettings({ seconds: 30, box: [256, 98] }).problems.join(), /over the 256 MiB cap/);
});

test('clip refuses a clip path that is not an absolute .mp4 in a folder that exists, and an ffmpeg without libx264', async (t) => {
  const game = await clipGame(t);
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps: [markedStep()] });
  const refused = async (clip) => (await runTestScript(script, game.client, { clip })).error;
  assert.match(await refused('take.mp4'), /clip must be an absolute path ending \.mp4, got "take\.mp4"/);
  assert.match(await refused(path.join(dir, 'take.mkv')), /clip must be an absolute path ending \.mp4/);
  assert.match(await refused(path.join(dir, 'missing', 'take.mp4')), /clip's folder .*missing does not exist/);

  process.env[FFMPEG_ENV] = path.join(scratch, 'no-such-ffmpeg');
  assert.match(await refused(path.join(dir, 'take.mp4')), /the configured ffmpeg, UNITY_INSPECTOR_FFMPEG \(.*no-such-ffmpeg\), is not runnable \(no such program\)/);
  process.env[FFMPEG_ENV] = STUB_FFMPEG;
  process.env.STUB_FFMPEG_MODE = 'broken';
  assert.match(await refused(path.join(dir, 'take.mp4')), /is not runnable \(exit code 3\)/);
  process.env.STUB_FFMPEG_MODE = 'nolibx264';
  assert.match(await refused(path.join(dir, 'take.mp4')), /lists no libx264 encoder/);
  assert.deepEqual(game.seen, []);
});

test('UNITY_INSPECTOR_FFMPEG is the program\'s path as given, a Windows path with spaces and backslashes included', async (t) => {
  const windows = 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe';
  assert.deepEqual(ffmpegProgram({ [FFMPEG_ENV]: `  ${windows} ` }), { program: windows, display: `${FFMPEG_ENV} (${windows})` });
  assert.deepEqual(ffmpegProgram({}), { program: 'ffmpeg', display: 'ffmpeg on PATH' });
  assert.deepEqual(ffmpegProgram({ [FFMPEG_ENV]: '  ' }).program, 'ffmpeg');

  const runs = [];
  const run = async (program, args) => {
    runs.push({ program, args });
    return { code: 0, stdout: ' V....D libx264  libx264 H.264', stderr: '', error: null };
  };
  const dir = await tempDir(t);
  const prepared = await prepareClip({ clip: path.join(dir, 'a.mp4'), steps: [markedStep()], cleanup: [], env: { [FFMPEG_ENV]: windows }, run });
  assert.deepEqual(runs, [{ program: windows, args: ['-hide_banner', '-encoders'] }], 'the probe runs the path whole, with no arguments of its own');
  assert.equal(prepared.ffmpeg, windows);

  const spaced = path.join(dir, 'my tools', 'ff mpeg');
  await fs.mkdir(path.dirname(spaced));
  await fs.copyFile(STUB_FFMPEG, spaced);
  await fs.chmod(spaced, 0o755);
  process.env[FFMPEG_ENV] = spaced;
  const game = await clipGame(t);
  const { run: recorded, clip } = await recordRun(t, game);
  assert.equal(recorded.passed, true, JSON.stringify(recorded.results));
  assert.equal(await fs.readFile(clip, 'utf-8'), 'an mp4', 'a path with a space runs as one program');
});

test('without clip, record is ignored and the step runs as a plain simulate_input', async (t) => {
  const game = await clipGame(t);
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps: [markedStep({ seconds: 99 })] });
  const run = await runTestScript(script, game.client, { isRunning: async () => null });
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.deepEqual(game.methods(), ['simulate_input']);
  assert.equal(run.clip, undefined);
});

test('a recording claims the game, clears what earlier runs left, runs the recorder, fetches its files and encodes the clip', async (t) => {
  const game = await clipGame(t, { loaded: ['record-clip-999-deadbeef', 'some-other-script'] });
  const { remote } = game;
  const pidDir = path.posix.join(game.root, String(remote.processId));
  remote.write(path.posix.join(pidDir, 'dead-run/frames.rgb'), 'left by a server that died');
  const now = remote.now();
  remote.write(path.posix.join(game.root, '4100/fresh-run/frames.rgb'), 'another game\'s live run', now);
  remote.write(path.posix.join(game.root, '4200/idle-run/frames.rgb'), 'another game\'s old run', now - LEFTOVER_AGE_MS - 1000);
  const before = await recordTemps();

  const record = { seconds: 1, box: [3, 2], offset: [1, -2], follow: false, backdrop: '#404040', scale: 3 };
  const steps = [{ command: 'ping' }, markedStep(record, { expect: { success: true, contains: ['"framesRead"'] } }), { command: 'game_state' }];
  const { run, clip, sidecar } = await recordRun(t, game, { steps });
  assert.equal(run.passed, true, JSON.stringify(run, null, 2));
  assert.deepEqual(before, []);

  const methods = game.methods();
  assert.ok(!methods.includes('simulate_input') && !methods.includes('input_plan'), 'the server neither sends the marked step nor polls its plan');
  assert.equal(methods[0], 'ping');
  assert.equal(methods.at(-1), 'game_state', 'the next step runs after the recording');

  const { name, args, source } = game.recorder;
  assert.match(name, /^record-clip-\d+-[0-9a-f]{16}$/);
  const className = /public class (ClipRecorder_[0-9a-f]{16}) : MonoBehaviour/.exec(source)[1];
  assert.ok(name.endsWith(className.slice('ClipRecorder_'.length)), 'the script name and its type share the run token');
  assert.doesNotMatch(source, /\bClipRecorder\b/);
  assert.doesNotMatch(source, /\/\/ #include/);
  assert.match(source, /public class PlainBackdrop/);
  assert.match(source, /public class SceneCrop/);
  assert.match(source, /public class LiveClaim/);
  assert.equal(args.outDir, path.posix.join(pidDir, args.claim));
  assert.deepEqual(JSON.parse(args.plan), PLAN);
  assert.deepEqual({ ...args, plan: undefined, outDir: undefined, claim: undefined, hold: undefined }, {
    plan: undefined, outDir: undefined, claim: undefined, hold: undefined,
    player: '0', frames: '30', halfWidth: '3', halfHeight: '2', width: '6', height: '4', offsetX: '1', offsetY: '-2', follow: 'false', backdrop: '#404040',
  });
  assert.ok(Number(args.hold) > 60, 'the finished recorder holds the game past the fetch budget');

  assert.deepEqual(game.unloads, ['record-clip-999-deadbeef', name], 'the dead server\'s recorder, then this run\'s');
  assert.ok(game.scripts.has('some-other-script'), 'other scripts are left loaded');
  assert.deepEqual(game.slot.history.map((step) => step.why), ['claim', 'unload', 'script', 'finish', 'lease', 'unload', 'release']);
  assert.deepEqual(game.filesUnder(pidDir), [], 'the dead run\'s folder and this run\'s are removed');
  assert.ok(remote.files.has(path.posix.join(game.root, '4100/fresh-run/frames.rgb')), 'another game\'s recent run is kept');
  assert.deepEqual(game.filesUnder(path.posix.join(game.root, '4200')), [], 'another game\'s idle run is removed');

  const frames = remote.callsOf('read').filter((call) => call.params.segments[0].path.endsWith('frames.rgb'));
  assert.equal(frames.length, 1);
  const input = await fs.readFile(STUB_FFMPEG_INPUT);
  assert.equal(input.length, 6 * 4 * 3 * 30);
  assert.equal(input[100], (100 * 7) % 251, 'the encoder read the game\'s frames');
  assert.equal(await fs.readFile(clip, 'utf-8'), 'an mp4');
  assert.equal(await exists(`${clip}.part`), false);
  assert.deepEqual(await recordTemps(), [], 'the temporary frames folder is removed');

  assert.equal(run.results[1].success, true);
  assert.deepEqual(run.results[1].result, PLAN_RESULT, 'the step\'s result is the plan\'s');
  assert.deepEqual(run.clip, {
    path: clip, width: 18, height: 12, frames: 30, seconds: 1, realFps: 25, longestFrameMs: 100, sidecar, noCharacterFrames: 2, offscreenFrames: 3,
  });
  assert.match(await fs.readFile(sidecar, 'utf-8'), /^frame\trealMs\tcenterX/);
});

test('the marked step\'s expect applies to the plan\'s result, and a failed plan still writes its clip', async (t) => {
  const failed = { success: false, error: 'Stopped at step 2 of 3: scene Test Evan2 loaded', framesRead: [3, null, 0] };
  const game = await clipGame(t, { onRecorder: (g, args) => finishRecording(g, args, { plan: failed }) });
  const { run, clip } = await recordRun(t, game, { steps: [markedStep()] });
  assert.equal(run.passed, false);
  assert.equal(run.results[0].error, failed.error);
  assert.equal(await exists(clip), true, 'the recorder keeps recording to its frame count');

  const expected = await clipGame(t, { onRecorder: (g, args) => finishRecording(g, args, { plan: failed }) });
  const second = await recordRun(t, expected, { steps: [markedStep(undefined, { expect: { success: false, contains: ['scene Test Evan2 loaded'] } })] });
  assert.equal(second.run.passed, true, JSON.stringify(second.run.results));
});

// 45 frames: longer than the 30 recorded, so the plan's length sets the wait
const LONG_PLAN = { sequence: [{ action: 'right', duration: 1500 }] };
const sinceScript = (game, test) => {
  const start = game.seen.findIndex((request) => request.method === 'execute_script');
  const after = game.seen.findIndex((request, index) => index > start && test(request));
  return { start, after, ms: game.times[after] - game.times[start] };
};

test('nothing reaches the game during the recording\'s nominal length, the longer of its frames and the plan\'s', async (t) => {
  clipTiming.nominalMsPerFrame = 10;
  const game = await clipGame(t);
  const { run } = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  assert.equal(planFrames(LONG_PLAN), 45);
  const { after, ms } = sinceScript(game, () => true);
  assert.equal(game.seen[after].method, 'execute_code', 'the first command after the start is the sentinel poll');
  assert.ok(ms >= 45 * 10, `the first poll came ${ms}ms after the recorder's start, inside the ${45 * 10}ms nominal length`);
});

test('the deadline comes the nominal length\'s frames times the per-frame allowance, plus the slack, after the recorder\'s start', async (t) => {
  Object.assign(clipTiming, { nominalMsPerFrame: 1, deadlineMsPerFrame: 20, deadlineSlackMs: 200 });
  const game = await clipGame(t, { onRecorder: null });
  const { run } = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.match(run.results[0].error, /the recording had not finished/);
  const { ms } = sinceScript(game, (request) => /Progress\(\);$/.test(request.params?.code ?? ''));
  assert.ok(ms >= 45 * 20 + 200, `the deadline read came ${ms}ms after the recorder's start, before ${45 * 20 + 200}ms`);
  assert.ok(ms < 45 * 20 + 200 + 2000, `the deadline read came ${ms}ms after the recorder's start`);
  assert.ok(game.seen.filter((request) => request.method === 'execute_code' && /remote-files sentinel/.test(request.params.code)).length > 1, 'it polled until then');
});

test('a frames file over one transfer comes in segments, appended to disk', async (t) => {
  const game = await clipGame(t);
  const { run } = await recordRun(t, game, { steps: [markedStep({ seconds: 1, box: [256, 64], scale: 1 })] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const reads = game.remote.callsOf('read').filter((call) => call.params.segments[0].path.endsWith('frames.rgb'));
  assert.equal(reads.length, Math.ceil((512 * 128 * 3 * 30) / (2 * 1024 * 1024)));
  assert.ok(reads.every((call) => call.params.segments.length === 1));
  assert.equal((await fs.readFile(STUB_FFMPEG_INPUT)).length, 512 * 128 * 3 * 30);
});

const failures = [
  ['an error sentinel', { onRecorder: (game, args) => game.remote.write(path.posix.join(args.outDir, 'error'), 'the plan was refused: Unknown input action: rihgt') }, /the clip was not recorded: the plan was refused: Unknown input action: rihgt/],
  ['an unloaded recorder', { onRecorder: (game, args) => game.remote.write(path.posix.join(args.outDir, 'unloaded'), 'the recorder was unloaded after 3 of 30 frames') }, /the recorder was unloaded before it finished/],
  ['a recorder that never finishes', { onRecorder: null }, /the recording had not finished \d+s after it started: the recorder had written 7 of 30 frames at 4\.5 real frames a second/],
  ['a missing sidecar', { onRecorder: (game, args) => finishRecording(game, args, { sidecar: false }) }, /frames\.tsv did not arrive from the game: missing on the game's machine/],
  ['a short frames file', { onRecorder: (game, args) => finishRecording(game, args, { short: 5 }) }, /frames\.rgb did not arrive from the game: it held 1435 of 1440 bytes/],
  ['a done of other dimensions', { onRecorder: (game, args) => finishRecording(game, args, { done: { width: 8 } }) }, /the recorder wrote 30 frames of 8x4, not the 30 of 4x4 asked for/],
  ['a refused recorder', { scriptReply: { success: false, error: 'clip recorder startup failed: player 0 has no character', loaded: true } }, /the recorder did not start: clip recorder startup failed: player 0 has no character/],
];

for (const [what, setup, expected] of failures) {
  test(`${what} fails the marked step, and the recorder, its run folder, its claim and every local file are cleared`, async (t) => {
    const game = await clipGame(t, setup);
    const outcome = await recordRun(t, game, { steps: [markedStep()], cleanup: [{ command: 'ping' }] });
    assert.equal(outcome.run.passed, false);
    assert.match(outcome.run.results[0].error, expected);
    assert.equal(outcome.run.clip, undefined);
    assert.equal(outcome.run.cleanup[0].success, true, 'cleanup runs after a failed recording');
    await assertLeftNothing(game, outcome);
  });
}

for (const mode of ['fail', 'kill']) {
  test(`an encode that ${mode === 'fail' ? 'fails' : 'is killed'} leaves no .part file, no clip and no sidecar`, async (t) => {
    process.env.STUB_FFMPEG_MODE = mode;
    const game = await clipGame(t);
    const outcome = await recordRun(t, game);
    assert.equal(outcome.run.passed, false);
    assert.match(outcome.run.results[0].error, mode === 'fail'
      ? /ffmpeg did not encode the clip \(exit code 1\):\nthe stub encoder failed/
      : /ffmpeg did not encode the clip \(it was killed by SIGKILL\)/);
    await assertLeftNothing(game, outcome);
  });
}

test('a recording refused by another run\'s claim starts nothing and releases nothing', async (t) => {
  const game = await clipGame(t);
  game.slot.entry = { kind: 'sweep', out: '/game/cache/capture-animations/7310/other' };
  const outcome = await recordRun(t, game);
  assert.match(outcome.run.results[0].error, /another animation-capture sweep or clip recording, into \/game\/cache\/capture-animations\/7310\/other, holds this game/);
  assert.deepEqual(game.methods().filter((method) => method !== 'execute_code'), [], 'no script was run or unloaded');
  assert.deepEqual(game.slot.entry, { kind: 'sweep', out: '/game/cache/capture-animations/7310/other' }, 'the other run keeps the game');
  assert.deepEqual(await recordTemps(), []);
});

test('a game that goes during the recording fails the step saying so and sends it nothing more', async (t) => {
  let alive = true;
  const game = await clipGame(t, { onRecorder: () => { setTimeout(() => { alive = false; }, 50); } });
  clipTiming.nominalMsPerFrame = 1000;
  const outcome = await recordRun(t, game, { options: { isRunning: async () => alive } });
  assert.match(outcome.run.results[0].error, /the game stopped during the recording/);
  assert.ok(!game.methods().includes('unload_script'), 'nothing is sent to a game that is gone');
  assert.ok(outcome.run.results[0].duration < 5000, 'the wait woke on the game\'s end');
});

test('a run canceled during the recording stops waiting at once, unloads the recorder and removes its folder', async (t) => {
  const controller = new AbortController();
  const game = await clipGame(t, { onRecorder: () => { setTimeout(() => controller.abort(), 50); } });
  clipTiming.nominalMsPerFrame = 1000;
  const outcome = await recordRun(t, game, { options: { signal: controller.signal } });
  assert.equal(outcome.run.results[0].canceled, true);
  assert.match(outcome.run.results[0].error, /the run was canceled during the recording/);
  assert.ok(outcome.run.results[0].duration < 5000);
  await assertLeftNothing(game, outcome);
});

test('the sidecar sits beside the results file under its name, and a failed results write removes it', async (t) => {
  const game = await clipGame(t);
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps: [markedStep()] });
  const resultsFile = testResultsFile(script, { dir: path.join(dir, 'store'), now: () => Date.UTC(2026, 10, 26, 10, 0, 0, 5) });
  assert.equal(path.basename(resultsFile), 'clip-script-2026-11-26T10-00-00-005Z.json');
  const full = await runTestScript(script, game.client, { clip: path.join(dir, 'a.mp4'), resultsFile, isRunning: async () => null });
  assert.equal(full.clip.sidecar, path.join(dir, 'store', 'clip-script-2026-11-26T10-00-00-005Z.frames.tsv'));
  const compact = await compactTestScriptReply(full, { script, resultsFile });
  assert.equal(compact.resultsFile, resultsFile);
  assert.equal(compact.clip.sidecar, full.clip.sidecar);
  assert.equal(JSON.parse(await fs.readFile(resultsFile, 'utf-8')).clip.sidecar, full.clip.sidecar);

  const game2 = await clipGame(t);
  const blocked = path.join(dir, 'blocked.json');
  const second = await runTestScript(script, game2.client, { clip: path.join(dir, 'b.mp4'), resultsFile: blocked, isRunning: async () => null });
  const sidecar = second.clip.sidecar;
  assert.equal(await exists(sidecar), true);
  await fs.mkdir(blocked);
  const failed = await compactTestScriptReply(second, { script, resultsFile: blocked });
  assert.match(failed.resultsFileError, /could not be written/);
  assert.equal(await exists(sidecar), false, 'the sidecar goes with the failed results write');
  assert.equal(failed.clip.sidecar, undefined);
  assert.equal(failed.clip.path, path.join(dir, 'b.mp4'));
});

test('the results store\'s pruning takes a sidecar with its results file, and an idle session\'s sidecars with it', async (t) => {
  const root = await tempDir(t);
  const dir = path.join(root, 'mine');
  const full = { passed: true, results: [] };
  let clock = Date.UTC(2026, 0, 1);
  const written = [];
  for (let i = 0; i < 3; i++) {
    clock += 1000;
    const resultsFile = testResultsFile(`run${i}`, { dir, now: () => clock });
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(resultsFile.replace(/\.json$/, '.frames.tsv'), 'frame\n');
    const { resultsFile: file } = await compactTestScriptReply(full, { script: `run${i}`, resultsFile, root, session: 'mine', keep: 2 });
    const when = new Date(clock);
    await fs.utimes(file, when, when);
    written.push(path.basename(file));
  }
  const left = (await fs.readdir(dir)).sort();
  assert.deepEqual(left.filter((name) => name.startsWith('run0')), [], 'the pruned results file\'s sidecar went with it');
  assert.equal(left.filter((name) => name.endsWith('.frames.tsv')).length, 2);

  const idle = path.join(root, 'idle');
  await fs.mkdir(idle);
  await fs.writeFile(path.join(idle, 'old-2025-01-01T00-00-00-000Z.json'), '{}');
  await fs.writeFile(path.join(idle, 'old-2025-01-01T00-00-00-000Z.frames.tsv'), 'frame\n');
  await fs.writeFile(path.join(idle, 'orphan-2025-01-01T00-00-00-000Z.frames.tsv'), 'frame\n');
  const weekAgo = new Date(clock - 8 * 24 * 60 * 60 * 1000);
  await fs.utimes(idle, weekAgo, weekAgo);
  await compactTestScriptReply(full, { script: 'later', root, session: 'mine', now: () => clock });
  assert.equal(await exists(idle), false, 'the idle session folder, sidecars and all, is removed');
});

test('the plan\'s length in frames follows the mod\'s estimate under a held capture rate', () => {
  assert.equal(planFrames(PLAN), 3 + 3 + 2);
  assert.equal(planFrames({ action: 'fire', duration: 100 }), 3);
  assert.equal(planFrames({ action: 'fire' }), 2);
  assert.equal(planFrames({ action: 'fire', duration: 10 }), 1, 'a press is at least one frame');
  assert.equal(planFrames({ action: 'fire', count: 3, duration: 100, interval: 100 }), 3 * 3 + 2 * 3);
  assert.equal(planFrames({ sequence: [{ action: 'jump', duration: 100 }, { action: 'jump', duration: 100 }] }), 4 + 3, 'a re-pressed key takes a release frame');
  assert.equal(planFrames({ sequence: [{ wait: 1000 }] }), 30);
  assert.equal(planFrames({ tracks: [[{ action: 'right', duration: 600 }], [{ wait: 200 }, { action: 'fire', duration: 100 }]] }), 18);
});

test('the encode flips the raw frames, enlarges them nearest-neighbor and writes H.264 High yuv420p with no audio and moov first', () => {
  const prepared = { clip: '/clips/a.mp4', ffmpeg: 'ffmpeg', settings: { width: 6, height: 4, frames: 30, scale: 3 } };
  const args = encodeArgs(prepared, '/tmp/frames.rgb', '/clips/a.mp4.part');
  const text = args.join(' ');
  assert.match(text, /-f rawvideo -pix_fmt rgb24 -s 6x4 -r 30 -i \/tmp\/frames\.rgb -frames:v 30 -vf vflip,scale=18:12:flags=neighbor/);
  assert.match(text, /-c:v libx264 -profile:v high -pix_fmt yuv420p -an -movflags \+faststart -f mp4 \/clips\/a\.mp4\.part$/);
});

test('the sidecar\'s real times give the real frame rate and the longest frame', () => {
  const text = 'frame\trealMs\n0\t30\n1\t70\n2\t100\n';
  assert.deepEqual(sidecarStats(text), { realFps: 30, longestFrameMs: 40 });
});

test('the recorder is sent with a type and GameObject of its own name, every include filled', async () => {
  const source = await recorderSource('ClipRecorder_abc123');
  const raw = await fs.readFile(RECORDER_PATH, 'utf-8');
  assert.match(raw, /^public class ClipRecorder : MonoBehaviour$/m);
  assert.match(source, /^public class ClipRecorder_abc123 : MonoBehaviour$/m);
  assert.match(source, /new GameObject\("ClipRecorder_abc123"\)/);
  assert.doesNotMatch(source, /\/\/ #include/);
  assert.match(raw, /LiveClaim\.Holder\(claim\)/, 'the recorder reads the claim through the shared rule');
});

const ffmpegWithX264 = (() => {
  const probe = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf-8' });
  return probe.status === 0 && /\blibx264\b/.test(probe.stdout);
})();
const ffprobe = spawnSync('ffprobe', ['-version'], { encoding: 'utf-8' }).status === 0;

test('a real encode writes an mp4 the review pages take', { skip: ffmpegWithX264 ? false : 'no ffmpeg with libx264 on PATH' }, async (t) => {
  delete process.env[FFMPEG_ENV];
  const game = await clipGame(t);
  const { run, clip } = await recordRun(t, game, { steps: [markedStep({ seconds: 1, box: [3, 2], scale: 2 })] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const bytes = await fs.readFile(clip);
  assert.equal(bytes.subarray(4, 8).toString('latin1'), 'ftyp');
  assert.ok(bytes.indexOf('moov') !== -1 && bytes.indexOf('moov') < bytes.indexOf('mdat'), 'moov comes before mdat');
  if (!ffprobe) return;
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,codec_name,profile,pix_fmt,width,height,nb_read_frames', '-of', 'json', clip], { encoding: 'utf-8' });
  const streams = JSON.parse(probe.stdout).streams;
  assert.deepEqual(streams, [{ codec_name: 'h264', profile: 'High', codec_type: 'video', width: 12, height: 8, pix_fmt: 'yuv420p', nb_read_frames: '30' }]);
});

test('run_test_script\'s clip property fits in 50 characters', async () => {
  const tool = (await buildToolList()).find((entry) => entry.name === 'run_test_script');
  assert.equal(tool.inputSchema.properties.clip.type, 'string');
  assert.ok(tool.inputSchema.properties.clip.description.length <= 50);
  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: 'no-such-script', clip: 7 } } });
  assert.match(response.content[0].text, /clip must be a string, got 7/);
});
