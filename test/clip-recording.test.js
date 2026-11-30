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
  DONE_LAG_FRAMES, FFMPEG_ENV, MAX_RAW_BYTES, RECORDER_FILES, RECORDER_LEAD_FRAMES, RECORD_CLIP_DIR, RECORDER_PATH, clipTiming, encodeArgs, ffmpegProgram, planFrames, prepareClip, recordSettings, recorderSource, sidecarStats,
} = await import('../lib/clip-recording.js');
const { LEFTOVER_AGE_MS } = await import('../lib/animation-capture.js');
const { UnityInspectorClient, commandTimeout } = await import('../lib/unity-client.js');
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
    livenessMs: 5, deadlineMsPerFrame: 0, deadlineSlackMs: 3000,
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
    plan, frames, width: Number(args.width), height: Number(args.height), noCharacter: 2, offscreen: 3, levelSeed: 4242, ...done,
  }));
  slot.entry = { kind: 'claim', token: args.claim, out: args.outDir, leaseEnd: slot.now + Number(args.hold) };
  slot.history.push({ why: 'finish', entry: slot.entry });
}

async function clipGame(t, { onRecorder = finishRecording, scriptReply = null, progress = { frames: 7, of: 30, realFps: 4.5 }, loaded = [], lockstep = null, others = {} } = {}) {
  const remote = fakeRemoteFs({ temporaryCachePath: path.join(scratch, 'game-cache') });
  const slot = fakeSlot();
  const game = { remote, slot, seen: [], times: [], recorder: null, scripts: new Set(loaded), unloads: [], frame: 100, held: false, replied: [] };
  const handler = remoteFsHandler(remote, {
    lockstep: (request, socket) => {
      const { action, frames } = request.params;
      if (lockstep) return lockstep(request, socket, game);
      if (action === 'begin') game.held = true;
      if (action === 'advance') game.frame += frames;
      if (action === 'run' || action === 'end') game.held = false;
      return reply(socket, request.id, { success: true, frame: game.frame, ...(action === 'advance' ? { frames } : {}) });
    },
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
    ...others,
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
  game.steps = () => game.seen.map((request) => (request.method !== 'lockstep' ? request.method
    : request.params.action === 'advance' ? `advance ${request.params.frames}` : request.params.action));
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
    [{ seconds: 1, box: 24.25 }, /"record\.box" must make a box a whole number of world units wide and high, got 24\.25, a box of 48\.5x48\.5/],
    [{ seconds: 1, box: [93, 52.3] }, /"record\.box" must make a box a whole number of world units/],
    [{ seconds: 1, offset: [1] }, /"record\.offset" must be \[x, y\] in whole world units/],
    [{ seconds: 1, offset: [0, 4.5] }, /"record\.offset" must be \[x, y\] in whole world units, got \[0,4\.5\]/],
    [{ seconds: 1, follow: 'no' }, /"record\.follow" must be a boolean/],
    [{ seconds: 1, backdrop: 'pink' }, /"record\.backdrop" must be true, false or a color as #RRGGBB/],
    [{ seconds: 1, scale: 2 }, /unknown "record" key "scale" \(allowed: seconds, box, offset, follow, backdrop\)/],
    [{ seconds: 1, frames: 3 }, /unknown "record" key "frames"/],
    [{ seconds: 30, box: 256 }, new RegExp(`over the ${MAX_RAW_BYTES / 1024 / 1024} MiB cap`)],
  ];
  for (const [record, expected] of cases) {
    const { run } = await recordRun(t, game, { steps: [markedStep(record)] });
    assert.match(run.error ?? '', expected, JSON.stringify(record));
  }
  assert.deepEqual(game.seen, [], 'nothing reached the game');
});

test('record settings take their boundaries and defaults, the frame the box\'s full size in world units', () => {
  const defaults = recordSettings({ seconds: 1 });
  assert.deepEqual(defaults.problems, []);
  assert.deepEqual(defaults.settings, {
    seconds: 1, frames: 30, width: 48, height: 48, offset: [0, 0], follow: true, backdrop: null, scale: 8, rawBytes: 48 * 48 * 3 * 30,
  });
  const edges = recordSettings({ seconds: 30, box: [1, 256], offset: [-3, 4], follow: false, backdrop: true });
  assert.deepEqual(edges.problems, []);
  assert.equal(edges.settings.frames, 900);
  assert.equal(edges.settings.width, 2);
  assert.equal(edges.settings.height, 512);
  assert.equal(edges.settings.scale, 4, 'past 256 units on the longer side, 4x');
  assert.equal(recordSettings({ seconds: 1, box: [128, 1] }).settings.scale, 8, 'up to 256 units on the longer side, 8x');
  assert.equal(edges.settings.backdrop, '#FF00FF');
  assert.equal(edges.settings.follow, false);
  const half = recordSettings({ seconds: 1.5, box: [93, 52.5], backdrop: '#404040' });
  assert.deepEqual(half.problems, []);
  assert.equal(half.settings.frames, 45);
  assert.equal(half.settings.width, 186);
  assert.equal(half.settings.height, 105, 'a half-unit half makes a box of whole units');
  assert.equal(half.settings.backdrop, '#404040');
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
  const game = await clipGame(t, { loaded: ['record-clip-999-deadbeef'] });
  const { remote } = game;
  const pidDir = path.posix.join(game.root, String(remote.processId));
  remote.write(path.posix.join(pidDir, 'dead-run/frames.rgb'), 'left by a server that died');
  const now = remote.now();
  remote.write(path.posix.join(game.root, '4100/fresh-run/frames.rgb'), 'another game\'s live run', now);
  remote.write(path.posix.join(game.root, '4200/idle-run/frames.rgb'), 'another game\'s old run', now - LEFTOVER_AGE_MS - 1000);
  const before = await recordTemps();

  const record = { seconds: 1, box: [3, 2], offset: [1, -2], follow: false, backdrop: '#404040' };
  const steps = [{ command: 'ping' }, markedStep(record, { expect: { success: true, contains: ['"framesRead"'] } }), { command: 'game_state' }];
  const { run, clip, sidecar } = await recordRun(t, game, { steps });
  assert.equal(run.passed, true, JSON.stringify(run, null, 2));
  assert.deepEqual(before, []);

  const methods = game.methods();
  assert.ok(!methods.includes('simulate_input') && !methods.includes('input_plan'), 'the server neither sends the marked step nor polls its plan');
  const sent = game.steps();
  assert.deepEqual(sent.slice(0, 3), ['begin', 'list_active_scripts', 'ping'], 'lockstep holds the game, then the run lists the loaded scripts before the first step');
  const script = sent.indexOf('execute_script');
  assert.equal(sent[script + 1], `advance ${30 + RECORDER_LEAD_FRAMES}`, 'the recorder\'s frames are advanced once it is loaded');
  assert.equal(sent[script + 2], 'execute_code', 'the sentinel is read once they have run');
  assert.equal(sent[sent.lastIndexOf('unload_script') + 3], 'run', 'frames run freely once the recorder is unloaded, its folder removed and its claim released');
  assert.deepEqual(sent.slice(-3), ['run', 'game_state', 'end'], 'the next step runs after the recording, then lockstep ends');
  assert.equal(sent.filter((method) => ['begin', 'run', 'end'].includes(method)).length, 3);

  const { name, args, source } = game.recorder;
  assert.match(name, /^record-clip-\d+-[0-9a-f]{16}$/);
  const className = /public class (ClipRecorder_[0-9a-f]{16}) : MonoBehaviour/.exec(source)[1];
  assert.ok(name.endsWith(className.slice('ClipRecorder_'.length)), 'the script name and its type share the run token');
  assert.doesNotMatch(source, /\bClipRecorder\b/);
  assert.doesNotMatch(source, /\/\/ #include/);
  assert.match(source, /public class PlainBackdrop/);
  assert.match(source, /public class SceneCrop/);
  assert.match(source, /public class LiveClaim/);
  assert.match(source, /public class LevelSeed/);
  assert.match(source, /public class FreshPool/);
  assert.match(source, /public class TieBreak/);
  assert.equal(args.outDir, path.posix.join(pidDir, args.claim));
  assert.deepEqual(JSON.parse(args.plan), PLAN);
  assert.deepEqual({ ...args, plan: undefined, outDir: undefined, claim: undefined, hold: undefined }, {
    plan: undefined, outDir: undefined, claim: undefined, hold: undefined,
    player: '0', frames: '30', width: '6', height: '4', offsetX: '1', offsetY: '-2', follow: 'false', backdrop: '#404040',
  });
  assert.ok(Number(args.hold) > 60, 'the finished recorder holds the game past the fetch budget');

  assert.deepEqual(game.unloads, ['record-clip-999-deadbeef', name], 'the dead server\'s recorder, then this run\'s');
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
    path: clip, width: 48, height: 32, frames: 30, seconds: 1, realFps: 25, longestFrameMs: 100, sidecar, noCharacterFrames: 2, offscreenFrames: 3, levelSeed: 4242,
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

// 45 frames: longer than the 30 recorded, so the plan's length sets the advance
const LONG_PLAN = { sequence: [{ action: 'right', duration: 1500 }] };
const sinceScript = (game, test) => {
  const start = game.seen.findIndex((request) => request.method === 'execute_script');
  const after = game.seen.findIndex((request, index) => index > start && test(request));
  return { start, after, ms: game.times[after] - game.times[start] };
};
const isSentinelRead = (request) => request.method === 'execute_code' && /remote-files sentinel/.test(request.params.code);

// A lockstep whose advances take msPerFrame a frame, or never answer with hang; the recorder finishes once doneAt frames have run since it loaded
function frameGame({ msPerFrame = 0, doneAt = null, hang = false } = {}) {
  return {
    onRecorder: (game, args) => {
      game.recorderArgs = args;
      game.recorderFrame = game.frame;
    },
    lockstep: async (request, socket, game) => {
      const { action, frames } = request.params;
      if (action === 'advance') {
        if (hang) return;
        await new Promise((resolve) => { setTimeout(resolve, frames * msPerFrame); });
        game.frame += frames;
        game.replied.push(Date.now());
        if (doneAt !== null && game.recorderArgs && !game.finished && game.frame - game.recorderFrame >= doneAt) {
          game.finished = true;
          finishRecording(game, game.recorderArgs);
        }
      }
      return reply(socket, request.id, { success: true, frame: game.frame, ...(action === 'advance' ? { frames } : {}) });
    },
  };
}

test('the recording\'s frames go in one advance, the longer of its frames and the plan\'s plus the lead, and the sentinel is read the moment it answers', async (t) => {
  const game = await clipGame(t, frameGame({ msPerFrame: 4, doneAt: 45 + RECORDER_LEAD_FRAMES }));
  const { run } = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  assert.equal(planFrames(LONG_PLAN), 45);
  const { start, after } = sinceScript(game, (request) => request.method !== 'execute_script');
  assert.deepEqual(game.seen[after].params, { action: 'advance', frames: 45 + RECORDER_LEAD_FRAMES });
  assert.ok(isSentinelRead(game.seen[after + 1]), 'the sentinel read follows the advance');
  const waited = game.times[after + 1] - game.replied[0];
  assert.ok(waited < 150, `the sentinel was read ${waited}ms after the advance answered`);
  assert.equal(game.seen.filter(isSentinelRead).length, 1, 'one read finds done');
  assert.ok(game.times[after] - game.times[start] < 150, 'the advance goes out as soon as the recorder is loaded');
});

test('a done that lags the advance is read again after each extra frame, up to the lag bound', async (t) => {
  const lagging = await clipGame(t, frameGame({ doneAt: 30 + RECORDER_LEAD_FRAMES + 3 }));
  const { run } = await recordRun(t, lagging);
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const sent = lagging.steps();
  const from = sent.indexOf('execute_script') + 1;
  assert.deepEqual(sent.slice(from, from + 8), [`advance ${30 + RECORDER_LEAD_FRAMES}`, 'execute_code', 'advance 1', 'execute_code', 'advance 1', 'execute_code', 'advance 1', 'execute_code']);
  assert.equal(lagging.seen.filter(isSentinelRead).length, 4);

  const never = await clipGame(t, frameGame());
  const { run: stuck } = await recordRun(t, never);
  assert.match(stuck.results[0].error, new RegExp(`the recording had not finished ${DONE_LAG_FRAMES} frames past its length, \\d+s after it started: the recorder had written 7 of 30 frames at 4\\.5 real frames a second`));
  assert.equal(never.steps().filter((step) => step === 'advance 1').length, DONE_LAG_FRAMES);
  assert.equal(never.seen.filter(isSentinelRead).length, DONE_LAG_FRAMES + 1);
});

test('an advance still running at the deadline, the nominal length\'s frames times the per-frame allowance plus the slack, ends the wait naming the recorder\'s progress', async (t) => {
  Object.assign(clipTiming, { deadlineMsPerFrame: 20, deadlineSlackMs: 200 });
  const game = await clipGame(t, frameGame({ hang: true }));
  const outcome = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.match(outcome.run.results[0].error, /the recording had not finished 1s after it started: the recorder had written 7 of 30 frames at 4\.5 real frames a second/);
  const { ms } = sinceScript(game, (request) => /Progress\(\);$/.test(request.params?.code ?? ''));
  assert.ok(ms >= 45 * 20 + 200, `the deadline read came ${ms}ms after the recorder's start, before ${45 * 20 + 200}ms`);
  assert.ok(ms < 45 * 20 + 200 + 1000, `the deadline read came ${ms}ms after the recorder's start`);
  assert.equal(game.seen.filter(isSentinelRead).length, 0, 'nothing polled the sentinel while the frames ran');
  await assertLeftNothing(game, outcome);
});

test('a frames file over one transfer comes in segments, appended to disk', async (t) => {
  const game = await clipGame(t);
  const { run } = await recordRun(t, game, { steps: [markedStep({ seconds: 1, box: [256, 64] })] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const reads = game.remote.callsOf('read').filter((call) => call.params.segments[0].path.endsWith('frames.rgb'));
  assert.equal(reads.length, Math.ceil((512 * 128 * 3 * 30) / (2 * 1024 * 1024)));
  assert.ok(reads.every((call) => call.params.segments.length === 1));
  assert.equal((await fs.readFile(STUB_FFMPEG_INPUT)).length, 512 * 128 * 3 * 30);
});

const failures = [
  ['an error sentinel', { onRecorder: (game, args) => game.remote.write(path.posix.join(args.outDir, 'error'), 'the plan was refused: Unknown input action: rihgt') }, /the clip was not recorded: the plan was refused: Unknown input action: rihgt/],
  ['an unloaded recorder', { onRecorder: (game, args) => game.remote.write(path.posix.join(args.outDir, 'unloaded'), 'the recorder was unloaded after 3 of 30 frames') }, /the recorder was unloaded before it finished/],
  ['a recorder that never finishes', { onRecorder: null }, /the recording had not finished 30 frames past its length, \d+s after it started: the recorder had written 7 of 30 frames at 4\.5 real frames a second/],
  ['a missing sidecar', { onRecorder: (game, args) => finishRecording(game, args, { sidecar: false }) }, /frames\.tsv did not arrive from the game: missing on the game's machine/],
  ['a short frames file', { onRecorder: (game, args) => finishRecording(game, args, { short: 5 }) }, /frames\.rgb did not arrive from the game: it held 1435 of 1440 bytes/],
  ['a done of other dimensions', { onRecorder: (game, args) => finishRecording(game, args, { done: { width: 8 } }) }, /the recorder wrote 30 frames of 8x4, not the 30 of 4x4 asked for/],
  ['a refused recorder', { scriptReply: { success: false, error: 'Main() threw an exception: clip recorder startup failed: player 0 has no character. The script stays loaded with whatever Main() did before that, its patches and objects included; unload_script tears it down.', loaded: true } }, /the recorder did not start: Main\(\) threw an exception: clip recorder startup failed: player 0 has no character\.$/],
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
    const sent = game.steps();
    assert.deepEqual(sent.slice(-2), ['end', 'ping'], 'lockstep ends before the cleanup steps');
    if (game.recorder) assert.ok(sent.lastIndexOf('unload_script') < sent.indexOf('end'), 'the recorder is unloaded before lockstep ends');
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
  assert.deepEqual(game.steps().filter((method) => method !== 'execute_code'), ['begin', 'list_active_scripts', 'end'], 'no script was run or unloaded');
  assert.deepEqual(game.slot.entry, { kind: 'sweep', out: '/game/cache/capture-animations/7310/other' }, 'the other run keeps the game');
  assert.deepEqual(await recordTemps(), []);
});

test('a game that goes during the recording\'s advance fails the step saying so and sends it nothing more', async (t) => {
  let alive = true;
  const game = await clipGame(t, { ...frameGame({ hang: true }), onRecorder: () => { setTimeout(() => { alive = false; }, 50); } });
  const outcome = await recordRun(t, game, { options: { isRunning: async () => alive } });
  assert.match(outcome.run.results[0].error, /the game stopped during the recording/);
  assert.ok(game.steps().includes(`advance ${30 + RECORDER_LEAD_FRAMES}`));
  assert.ok(!game.methods().includes('unload_script'), 'nothing is sent to a game that is gone');
  assert.ok(!game.steps().includes('run') && !game.steps().includes('end'), 'lockstep is neither run nor ended in a game that is gone');
  assert.ok(outcome.run.results[0].duration < 1500, 'the wait woke on the game\'s end, not the advance\'s timeout');
});

test('a clip run holds the game before its first step and ends lockstep before cleanup, on success and on a failed step', async (t) => {
  const passing = await clipGame(t);
  const ok = await recordRun(t, passing, { steps: [{ command: 'ping' }, markedStep()], cleanup: [{ command: 'game_state' }] });
  assert.equal(ok.run.passed, true, JSON.stringify(ok.run));
  const sent = passing.steps();
  assert.deepEqual(sent.slice(0, 3), ['begin', 'list_active_scripts', 'ping']);
  assert.deepEqual(sent.slice(-2), ['end', 'game_state'], 'lockstep ends before the cleanup steps');
  assert.equal(ok.run.lockstep, undefined);

  const failing = await clipGame(t);
  const failed = await recordRun(t, failing, { steps: [{ command: 'ping', expect: { contains: ['never there'] } }, markedStep()], cleanup: [{ command: 'game_state' }] });
  assert.equal(failed.run.passed, false);
  assert.deepEqual(failing.steps(), ['begin', 'list_active_scripts', 'ping', 'end', 'game_state']);
});

test('a clip run canceled while lockstep holds the game ends lockstep before its cleanup', async (t) => {
  const controller = new AbortController();
  const game = await clipGame(t, {
    lockstep: (request, socket) => {
      if (request.params.action === 'advance') controller.abort();
      return reply(socket, request.id, { success: true, frame: 1 });
    },
  });
  const { run } = await game.client.runCall(controller.signal, () => recordRun(t, game, {
    steps: [{ command: 'ping', wait: 1000 }, markedStep()], cleanup: [{ command: 'game_state' }], options: { signal: controller.signal },
  }));
  assert.match(run.canceled, /after 1 of 2 steps/);
  assert.deepEqual(game.steps(), ['begin', 'list_active_scripts', 'ping', 'advance 30', 'end', 'game_state']);
});

test('a clip run against a mod without lockstep fails before any step, saying the mod lacks it', async (t) => {
  const game = await clipGame(t, {
    lockstep: (request, socket) => socket.write(JSON.stringify({ id: request.id, success: false, error: 'Unknown method: lockstep' }) + '\n'),
  });
  const { run } = await recordRun(t, game, { steps: [{ command: 'ping' }, markedStep()], cleanup: [{ command: 'game_state' }] });
  assert.equal(run.passed, false);
  assert.match(run.error, /^Nothing was run: the Unity Inspector Mod in this game lacks lockstep/);
  assert.deepEqual(game.steps(), ['begin'], 'no step, cleanup step or recorder reached the game');

  const owned = await clipGame(t, {
    lockstep: (request, socket) => reply(socket, request.id, { success: false, error: 'lockstep is already begun by another connection (127.0.0.1:5000)' }),
  });
  const refused = await recordRun(t, owned, { steps: [{ command: 'ping' }, markedStep()] });
  assert.match(refused.run.error, /^Nothing was run, since lockstep could not hold the game: lockstep begin was refused: lockstep is already begun by another connection/);
  assert.deepEqual(owned.steps(), ['begin'], 'a game another connection holds is not listed, so no other session\'s script is named');
});

test('a clip run refuses a loaded script it does not load, once lockstep holds the game, and ends lockstep, but not a leftover recorder or a script its own steps load', async (t) => {
  const dir = await tempDir(t);
  const helper = path.join(dir, 'helper-script.cs');
  await fs.writeFile(helper, 'public static class HelperScript { public static void Main() { } }\n');
  const steps = [
    { command: 'ping', expect: { contains: ['never there'] } },
    { command: 'execute_script', params: { path: helper } },
    { command: 'execute_script', params: { source: 'public static class InlineHelper { }', name: 'inline-helper' } },
    { command: 'execute_script', params: { source: 'public static class Compiled { }', name: 'compiled-only', compileOnly: true } },
    markedStep(),
  ];
  const own = await clipGame(t, { loaded: ['record-clip-999-deadbeef', 'helper-script', 'inline-helper'] });
  const ran = await recordRun(t, own, { steps });
  assert.equal(ran.run.error, undefined, JSON.stringify(ran.run));
  assert.deepEqual(own.steps(), ['begin', 'list_active_scripts', 'ping', 'end'], 'scripts its own steps load and a dead server\'s recorder pass');

  const other = await clipGame(t, { loaded: ['record-clip-999-deadbeef', 'helper-script', 'watch-field', 'compiled-only'] });
  const refused = await recordRun(t, other, { steps });
  assert.equal(refused.run.passed, false);
  assert.equal(refused.run.error, 'Nothing was run: the scripts "watch-field", "compiled-only" are loaded and this run does not load them, '
    + 'and a loaded script\'s patches and objects can change what the clip records. Unload each with unload_script, then run again.');
  assert.deepEqual(other.steps(), ['begin', 'list_active_scripts', 'end'], 'nothing else reached the game');
  assert.equal(refused.run.lockstep, undefined);

  const one = await clipGame(t, { loaded: ['watch-field'] });
  assert.match((await recordRun(t, one)).run.error, /^Nothing was run: the script "watch-field" is loaded and this run does not load it, .* Unload it with unload_script/);

  const unlisted = await clipGame(t, {
    others: { list_active_scripts: (request, socket) => socket.write(JSON.stringify({ id: request.id, success: false, error: 'the listing broke' }) + '\n') },
  });
  const blind = await recordRun(t, unlisted);
  assert.match(blind.run.error, /^Nothing was run, since the loaded scripts could not be listed: .*the listing broke/);
  assert.deepEqual(unlisted.steps(), ['begin', 'list_active_scripts', 'end']);

  const stuck = await clipGame(t, {
    loaded: ['watch-field'],
    lockstep: (request, socket) => reply(socket, request.id, request.params.action === 'end' ? { success: false, error: 'the end broke' } : { success: true, frame: 1 }),
  });
  const kept = await recordRun(t, stuck);
  assert.match(kept.run.error, /^Nothing was run: the script "watch-field" is loaded/);
  assert.match(kept.run.lockstep, /^not ended: .*the end broke/, 'a refusal whose end fails says lockstep is left');
});

test('under lockstep a wait advances its frames, split at the mod\'s cap, and a wait after the recording sleeps', async (t) => {
  const game = await clipGame(t);
  const steps = [
    { command: 'ping', wait: 1000 },
    { command: 'ping', wait: 10 },
    { command: 'ping', wait: 200000 },
    { command: 'ping', wait: 20 },
    markedStep(undefined, { wait: 20 }),
    { command: 'ping', wait: 20 },
  ];
  const { run } = await recordRun(t, game, { steps });
  assert.equal(run.passed, true, JSON.stringify(run));
  const sent = game.steps().filter((method) => !['execute_code', 'list_active_scripts', 'execute_script', 'unload_script'].includes(method));
  assert.deepEqual(sent, ['begin', 'ping', 'advance 30', 'ping', 'ping', 'advance 3600', 'advance 2400', 'ping', 'advance 1', `advance ${30 + RECORDER_LEAD_FRAMES}`, 'run', 'ping', 'end'],
    'a wait under half a frame sends nothing, a half-frame wait rounds up to one frame, and none after the recording advances');
});

test('under lockstep an until step advances its interval\'s frames between attempts, stops at its timeout\'s frames, and a plan waits out the mod', async (t) => {
  let states = 0;
  const game = await clipGame(t, {
    others: { game_state: (request, socket) => reply(socket, request.id, { attempt: ++states === 3 ? 'third' : 'not yet' }) },
  });
  const calls = [];
  const dir = await tempDir(t);
  const script = await writeScript(dir, {
    steps: [
      { command: 'ping', expect: { contains: ['never there'] }, until: { timeout: 2, interval: 0.5 } },
      { command: 'game_state', expect: { contains: ['"third"'] }, until: { timeout: 5 } },
      { command: 'simulate_input', params: { action: 'jump' } },
      markedStep(),
    ],
    continueOnFailure: true,
  });
  const spying = new Proxy(game.client, {
    get(target, prop) {
      if (prop === 'sendCommand') {
        return (method, params, timeoutMs) => {
          calls.push({ method, params, timeoutMs });
          return target.sendCommand(method, params, timeoutMs);
        };
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const run = await runTestScript(script, spying, {
    clip: path.join(dir, 'u.mp4'), resultsFile: path.join(dir, 'r.json'), isRunning: async () => null,
  });
  const [never, third] = run.results;
  assert.equal(never.success, false);
  assert.equal(never.attempts, 5, 'one attempt, then one after each of four 15-frame advances');
  assert.equal(never.frames, 60);
  assert.equal(third.success, true);
  assert.equal(third.attempts, 3);
  assert.equal(third.frames, 60);
  assert.deepEqual(game.steps().slice(0, 17), [
    'begin', 'list_active_scripts', 'ping', 'advance 15', 'ping', 'advance 15', 'ping', 'advance 15', 'ping', 'advance 15', 'ping',
    'game_state', 'advance 30', 'game_state', 'advance 30', 'game_state', 'simulate_input',
  ]);
  const input = calls.find((call) => call.method === 'simulate_input');
  assert.equal(input.timeoutMs, commandTimeout('simulate_input', input.params, { lockstep: true }), 'a plan under lockstep waits out the mod\'s frame-counted run');
  assert.ok(input.timeoutMs > commandTimeout('simulate_input', input.params));
});

test('an until step whose advance is refused fails naming it', async (t) => {
  const game = await clipGame(t, {
    lockstep: (request, socket) => reply(socket, request.id, request.params.action === 'advance'
      ? { success: false, error: 'lockstep is not begun: send begin first' } : { success: true, frame: 1 }),
  });
  const { run } = await recordRun(t, game, { steps: [{ command: 'ping', expect: { contains: ['never there'] }, until: { timeout: 2 } }, markedStep()] });
  assert.equal(run.passed, false);
  assert.match(run.results[0].error, /^the game was not advanced 30 frames to the next attempt: lockstep advance was refused: lockstep is not begun/);
  assert.equal(run.results[0].attempts, 1);
});

test('a run canceled during the recording\'s advance stops waiting at once, unloads the recorder and removes its folder', async (t) => {
  const controller = new AbortController();
  const game = await clipGame(t, { ...frameGame({ hang: true }), onRecorder: () => { setTimeout(() => controller.abort(), 50); } });
  const outcome = await game.client.runCall(controller.signal, () => recordRun(t, game, { options: { signal: controller.signal } }));
  assert.equal(outcome.run.results[0].canceled, true);
  assert.match(outcome.run.results[0].error, /the run was canceled during the recording/);
  assert.ok(outcome.run.results[0].duration < 1500, 'the wait woke on the cancel, not the advance\'s timeout');
  assert.ok(game.steps().includes(`advance ${30 + RECORDER_LEAD_FRAMES}`));
  assert.equal(game.seen.filter(isSentinelRead).length, 0, 'no sentinel is read after the cancel');
  await assertLeftNothing(game, outcome);
  const sent = game.steps();
  assert.equal(sent.at(-1), 'end');
  assert.ok(sent.lastIndexOf('unload_script') < sent.indexOf('end'), 'the recorder is unloaded before lockstep ends');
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

test('the encode flips the raw frames, enlarges them nearest-neighbor and writes H.264 High yuv420p at qp 1, tagged BT.601, with no audio and moov first', () => {
  const prepared = { clip: '/clips/a.mp4', ffmpeg: 'ffmpeg', settings: { width: 7, height: 5, frames: 30, scale: 4 } };
  const args = encodeArgs(prepared, '/tmp/frames.rgb', '/clips/a.mp4.part');
  const text = args.join(' ');
  assert.match(text, /-f rawvideo -pix_fmt rgb24 -s 7x5 -r 30 -i \/tmp\/frames\.rgb -frames:v 30 /);
  assert.match(text, / -vf vflip,scale=28:20:flags=neighbor:out_color_matrix=bt601:out_range=tv,format=yuv420p /);
  assert.match(text, / -c:v libx264 -profile:v high -pix_fmt yuv420p -qp 1 /);
  assert.match(text, / -x264-params colormatrix=smpte170m:colorprim=smpte170m:transfer=smpte170m /);
  assert.match(text, / -colorspace smpte170m -color_primaries smpte170m -color_trc smpte170m -color_range tv /);
  assert.match(text, / -an -movflags \+faststart -f mp4 \/clips\/a\.mp4\.part$/);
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
  const { run, clip } = await recordRun(t, game, { steps: [markedStep({ seconds: 1, box: [3, 2.5] })] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const bytes = await fs.readFile(clip);
  assert.equal(bytes.subarray(4, 8).toString('latin1'), 'ftyp');
  assert.ok(bytes.indexOf('moov') !== -1 && bytes.indexOf('moov') < bytes.indexOf('mdat'), 'moov comes before mdat');
  if (!ffprobe) return;
  const entries = 'stream=codec_type,codec_name,profile,pix_fmt,width,height,color_range,color_space,color_transfer,color_primaries,nb_read_frames';
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', entries, '-of', 'json', clip], { encoding: 'utf-8' });
  const streams = JSON.parse(probe.stdout).streams;
  assert.deepEqual(streams, [{
    codec_name: 'h264', profile: 'High', codec_type: 'video', width: 48, height: 40, pix_fmt: 'yuv420p',
    color_range: 'tv', color_space: 'smpte170m', color_transfer: 'smpte170m', color_primaries: 'smpte170m', nb_read_frames: '30',
  }]);
});

test('run_test_script\'s clip property fits in 50 characters', async () => {
  const tool = (await buildToolList()).find((entry) => entry.name === 'run_test_script');
  assert.equal(tool.inputSchema.properties.clip.type, 'string');
  assert.ok(tool.inputSchema.properties.clip.description.length <= 50);
  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: 'no-such-script', clip: 7 } } });
  assert.match(response.content[0].text, /clip must be a string, got 7/);
});
