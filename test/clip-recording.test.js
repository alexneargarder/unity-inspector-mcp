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
import { quickAdvances } from './support/advances.js';
import { cancelAtEnd, until } from './support/until.js';

const { handleToolCall, buildToolList, shutdownServer } = await import('../index.js');
const { runTestScript } = await import('../lib/script-library.js');
const {
  DONE_LAG_FRAMES, FFMPEG_ENV, MAX_RAW_BYTES, RECORDER_FILES, RECORDER_LEAD_FRAMES, RECORD_CLIP_DIR, RECORDER_PATH, clipTiming, encodeArgs, ffmpegProgram, planFrames, prepareClip, recordSettings, recorderSource, sidecarStats,
} = await import('../lib/clip-recording.js');
const { LEFTOVER_AGE_MS } = await import('../lib/animation-capture.js');
const { compareClip } = await import('../lib/compare/clip.js');
const { READER_TYPE } = await import('../lib/remote-files.js');
const { UnityInspectorClient, commandTimeout } = await import('../lib/unity-client.js');
const { setProcReader } = await import('../lib/game-process.js');
const { OPAQUE_ORDER_LET_CODE, opaqueOrderHoldCode } = await import('../lib/script-include.js');

const advances = (frames) => quickAdvances(frames).map((each) => `advance ${each}`);
const RECORD_ADVANCES = advances(30 + RECORDER_LEAD_FRAMES);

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
    echo " V....D libx264  libx264 H.264 / AVC"; echo " VF...D png  PNG (Portable Network Graphics) image"; exit 0 ;;
esac
for arg; do last="$arg"; done
if [ "$STUB_FFMPEG_MODE" = shape ]; then
  case " $* " in *" -filter_complex "*) printf 'partial' > "$last"; exec sleep 30 ;; esac
fi
if [ "$STUB_FFMPEG_MODE" = slow ]; then
  while [ "$(dd bs=524288 count=1 iflag=fullblock status=none | tee -a "${STUB_FFMPEG_INPUT}" | wc -c)" -gt 0 ]; do sleep 0.3; done
else
  cat > "${STUB_FFMPEG_INPUT}"
fi
printf 'partial' > "$last"
case "$STUB_FFMPEG_MODE" in
  fail) echo "the stub encoder failed" >&2; exit 1 ;;
  kill) kill -9 $$ ;;
  slow) for n in 1 2 3 4 5 6 7 8 9 10; do printf 'frame=%s\\n' "$n"; sleep 0.15; done ;;
  stall) printf 'frame=3\\n'; exec sleep 30 ;;
  steady) : > "${STUB_FFMPEG_INPUT}.read"; n=1; while [ $n -le 30 ]; do printf 'frame=%s\\n' "$n"; n=$((n + 1)); sleep 0.1; done ;;
esac
printf 'an mp4' > "$last"
`, { mode: 0o755 });

beforeEach(async () => {
  Object.assign(clipTiming, savedTiming, {
    livenessMs: 5,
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
    const lines = ['frame\trealMs\tcenterX\tcenterY\tbroX\tbroY\tkeys\tflags\tgameFrame'];
    for (let i = 0; i < frames; i++) lines.push(`${i}\t${(i + 1) * 40 + (i === 5 ? 60 : 0)}\t10\t20\t10\t12\t${i < 3 ? 'right' : ''}\t\t${500 + i}`);
    remote.write(at(RECORDER_FILES.sidecar), `${lines.join('\n')}\n`);
  }
  remote.write(at(RECORDER_FILES.done), JSON.stringify({
    plan, frames, width: Number(args.width), height: Number(args.height), noCharacter: 2, offscreen: 3, levelSeed: 4242, stills: [], ...done,
  }));
  slot.entry = { kind: 'claim', token: args.claim, out: args.outDir, leaseEnd: slot.now + Number(args.hold) };
  slot.history.push({ why: 'finish', entry: slot.entry });
}

const RECORDER_OBJECT_ID = -4242;

async function clipGame(t, { onRecorder = finishRecording, scriptReply = null, progress = { frames: 7, of: 30, realFps: 4.5 }, located = { instanceId: RECORDER_OBJECT_ID, type: 'ClipRecorder_0123456789abcdef' }, loaded = [], lockstep = null, others = {}, serial = false, delay = null } = {}) {
  const remote = fakeRemoteFs({ temporaryCachePath: path.join(scratch, 'game-cache') });
  const slot = fakeSlot();
  remote.onLease = (lease) => slot.lease(lease);
  const game = { remote, slot, seen: [], times: [], recorder: null, scripts: new Set(loaded), unloads: [], frame: 100, held: false, replied: [], statusReads: [] };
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
      const { code } = request.params;
      if (code === opaqueOrderHoldCode()) game.gate = true;
      if (code.includes(OPAQUE_ORDER_LET_CODE)) game.gate = false;
      if (code.includes('ScriptManager.UnloadScript(')) {
        for (const [, name] of code.matchAll(/ScriptManager\.UnloadScript\(("(?:[^"\\]|\\.)*")\)/g)) {
          if (!game.scripts.delete(JSON.parse(name))) continue;
          game.unloads.push(JSON.parse(name));
          game.finished = true;
          if (slot.entry?.kind === 'sweep') slot.entry = null;
        }
        for (const [, token] of code.matchAll(/\(live\[0\] as string\) == ("(?:[^"\\]|\\.)*")/g)) {
          if (slot.entry?.kind === 'claim' && slot.entry.token === JSON.parse(token)) slot.entry = null;
        }
        return reply(socket, request.id, { success: true, resultSet: true, result: '' });
      }
      if (/^return ClipRecorder_[0-9a-f]+\.Progress\(\);$/.test(request.params.code)) {
        return reply(socket, request.id, { success: true, resultSet: true, result: JSON.stringify({ ...progress, ...located }) });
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
    inspect_component: (request, socket) => {
      game.statusReads.push(game.frame);
      const { instanceId, componentType, memberPath } = request.params;
      const outDir = game.recorder?.args?.outDir;
      const has = (name) => game.remote.files.has(path.posix.join(outDir, name));
      // An unloaded recorder's GameObject is gone
      const status = !outDir || instanceId !== RECORDER_OBJECT_ID || !/^ClipRecorder_[0-9a-f]+$/.test(componentType) || memberPath !== 'Status' || has(RECORDER_FILES.unloaded)
        ? null
        : has(RECORDER_FILES.error) ? 'failed' : has(RECORDER_FILES.done) ? 'done' : 'recording';
      return reply(socket, request.id, status === null
        ? { success: false, error: `No GameObject or component has instanceId ${request.params.instanceId}` }
        : { success: true, type: request.params.componentType, memberPath: 'Status', value: status });
    },
    ...others,
  });
  // Serial, the game runs one command at a time on its main thread, whichever connection sent it
  let mainThread = Promise.resolve();
  const stub = await startStubServer(async (request, socket) => {
    game.seen.push(request);
    game.times.push(Date.now());
    if (delay) await delay(request);
    if (!serial) return handler(request, socket);
    mainThread = mainThread.then(() => handler(request, socket)).catch(() => {});
  });
  game.port = stub.port;
  const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port });
  t.after(async () => {
    client.disconnect();
    await stub.close();
  });
  game.client = client;
  game.methods = () => game.seen.map((request) => request.method);
  game.steps = () => game.seen.map((request) => {
    if (request.method === 'execute_code' && request.params.code === opaqueOrderHoldCode()) return 'order on';
    if (request.method === 'execute_code' && request.params.code === OPAQUE_ORDER_LET_CODE) return 'order off';
    if (request.method !== 'lockstep') return request.method;
    return request.params.action === 'advance' ? `advance ${request.params.frames}` : request.params.action;
  });
  game.root = path.posix.join(path.join(scratch, 'game-cache'), RECORD_CLIP_DIR);
  game.filesUnder = (folder) => [...remote.files.keys()].filter((file) => file.startsWith(`${folder}/`));
  return game;
}

async function recordRun(t, game, { steps = [markedStep()], cleanup, options = {} } = {}) {
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps, ...(cleanup ? { cleanup } : {}) });
  const folder = path.join(dir, 'clips');
  const run = await runTestScript(script, game.client, { clip: folder, isRunning: async () => null, ...options });
  const stem = `step${steps.findIndex((step) => step.record !== undefined) + 1}`;
  return { run, folder, dir, clip: path.join(folder, `${stem}.mp4`), sidecar: path.join(folder, `${stem}.frames.tsv`) };
}

const folderHolds = async (folder) => (await fs.readdir(folder)).sort();

async function assertLeftNothing(game, { folder }) {
  const runDir = game.recorder?.args?.outDir;
  if (runDir) {
    assert.ok(game.unloads.includes(game.recorder.name), 'the recorder was unloaded');
    assert.deepEqual(game.filesUnder(runDir), [], 'the run folder was removed');
    assert.equal(game.slot.entry, null, 'the claim was released');
  }
  assert.deepEqual(await recordTemps(), [], 'the temporary frames folder was removed');
  assert.deepEqual(await folderHolds(folder), [], 'no clip, .part file or sidecar is left in the clip folder');
}

test('clip refuses a script whose record steps are misplaced, before any command is sent', async (t) => {
  const game = await clipGame(t);
  const cases = [
    [[{ command: 'ping' }], /no step carries "record"/],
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
    [{ seconds: '1' }, /"record\.seconds"/],
    [{ seconds: 1, box: 0.5 }, /"record\.box" must be a half-size from 1 to 256/],
    [{ seconds: 1, box: [1, 257] }, /"record\.box"/],
    [{ seconds: 1, box: [4, 4, 4] }, /"record\.box"/],
    [{ seconds: 1, box: 24.25 }, /"record\.box" must make a box a whole number of world units wide and high, got 24\.25, a box of 48\.5x48\.5/],
    [{ seconds: 1, box: [93, 52.3] }, /"record\.box" must make a box a whole number of world units/],
    [{ seconds: 1, offset: [1] }, /"record\.offset" must be \[x, y\] in whole world units/],
    [{ seconds: 1, offset: [0, 4.5] }, /"record\.offset" must be \[x, y\] in whole world units, got \[0,4\.5\]/],
    [{ seconds: 1, follow: 'no' }, /"record\.follow" must be a boolean/],
    [{ seconds: 1, backdrop: 'pink' }, /"record\.backdrop" must be true, false or a color as #RRGGBB/],
    [{ seconds: 1, scale: 2 }, /unknown "record" key "scale" \(allowed: seconds, box, offset, follow, screen, backdrop, video, stills, name, columns, events\)/],
    [{ seconds: 1, frames: 3 }, /unknown "record" key "frames"/],
    [{ seconds: 30, box: 256, stills: Array.from({ length: 5 }, () => ({ at: 0, frames: 900 })) }, new RegExp(`over the ${MAX_RAW_BYTES / 1024 / 1024} MiB cap`)],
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
    seconds: 1, frames: 30, width: 48, height: 48, offset: [0, 0], follow: true, screen: false, backdrop: null, video: true, stills: [], scale: 8, rawBytes: 48 * 48 * 3 * 30,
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
  const stills = (last) => [...Array.from({ length: 4 }, () => ({ at: 0, frames: 900, box: 256 })), { at: 0, frames: last, box: 256 }];
  assert.deepEqual(recordSettings({ seconds: 30, box: 256, stills: stills(46) }).problems, [], 'at the cap');
  assert.match(recordSettings({ seconds: 30, box: 256, stills: stills(47) }).problems.join(), /over the 6144 MiB cap/);
});

test('clip refuses a folder that is not absolute, whose parent is missing, that is a file or holds anything, and an ffmpeg without libx264', async (t) => {
  const game = await clipGame(t);
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps: [markedStep()] });
  const refused = async (clip) => (await runTestScript(script, game.client, { clip })).error;
  assert.match(await refused('clips'), /clip must be the absolute path of a folder for the run's clips, got "clips"/);
  assert.match(await refused(path.join(dir, 'missing', 'clips')), /clip's parent folder .*missing does not exist/);
  await fs.writeFile(path.join(dir, 'a-file'), 'x');
  assert.match(await refused(path.join(dir, 'a-file')), /clip .*a-file is a file, not a folder/);
  await fs.mkdir(path.join(dir, 'used'));
  await fs.writeFile(path.join(dir, 'used', 'step1.mp4'), 'an earlier take');
  assert.match(await refused(path.join(dir, 'used')), /clip's folder .*used already holds files: name a new or empty folder/);

  process.env[FFMPEG_ENV] = path.join(scratch, 'no-such-ffmpeg');
  assert.match(await refused(path.join(dir, 'new')), /the configured ffmpeg, UNITY_INSPECTOR_FFMPEG \(.*no-such-ffmpeg\), is not runnable \(no such program\)/);
  process.env[FFMPEG_ENV] = STUB_FFMPEG;
  process.env.STUB_FFMPEG_MODE = 'broken';
  assert.match(await refused(path.join(dir, 'new')), /is not runnable \(exit code 3\)/);
  process.env.STUB_FFMPEG_MODE = 'nolibx264';
  assert.match(await refused(path.join(dir, 'new')), /lists no libx264 encoder/);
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
  const prepared = await prepareClip({ clip: path.join(dir, 'a'), steps: [markedStep()], cleanup: [], env: { [FFMPEG_ENV]: windows }, run });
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
  assert.equal(run.clips, undefined);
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
  const { run, clip, sidecar, folder } = await recordRun(t, game, { steps });
  assert.equal(run.passed, true, JSON.stringify(run, null, 2));
  assert.equal(clip, path.join(folder, 'step2.mp4'));
  assert.equal(sidecar, path.join(folder, 'step2.frames.tsv'));
  assert.deepEqual(before, []);

  const methods = game.methods();
  assert.ok(!methods.includes('simulate_input') && !methods.includes('input_plan'), 'the server neither sends the marked step nor polls its plan');
  const sent = game.steps();
  assert.deepEqual(sent.slice(0, 4), ['begin', 'list_active_scripts', 'order on', 'ping'], 'lockstep holds the game, then the run lists the loaded scripts and ranks held frames before the first step');
  const script = sent.indexOf('execute_script');
  assert.equal(sent[script + 1], 'execute_code', 'the recorder is found once it is loaded');
  assert.ok(/^return ClipRecorder_[0-9a-f]{16}\.Progress\(\);$/.test(game.seen.filter((request) => request.method === 'execute_code').find((request) => /Progress/.test(request.params.code)).params.code));
  assert.deepEqual(sent.slice(script + 2, script + 2 + RECORD_ADVANCES.length), RECORD_ADVANCES, 'the recorder\'s frames are advanced once it is found, a few at first and twice as many each time an advance answers fast');
  assert.equal(sent[script + 2 + RECORD_ADVANCES.length], 'inspect_component', 'its status is read once they have run');
  assert.deepEqual(game.seen.find((request) => request.method === 'inspect_component').params,
    { instanceId: RECORDER_OBJECT_ID, componentType: 'ClipRecorder_0123456789abcdef', memberPath: 'Status' }, 'by the instance id and type its Progress() gave');
  assert.equal(sent[sent.lastIndexOf('unload_script') + 3], 'run', 'frames run freely once the recorder is unloaded, its folder removed and its claim released');
  assert.deepEqual(sent.slice(-4), ['run', 'game_state', 'order off', 'end'], 'the next step runs after the recording, then held frames stop being ranked and lockstep ends');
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
    player: '0', frames: '30', width: '6', height: '4', offsetX: '1', offsetY: '-2', follow: 'false', video: 'true', backdrop: '#404040',
  });
  assert.ok(Number(args.hold) > 60, 'the finished recorder holds the game past the fetch lease');

  assert.deepEqual(game.unloads, ['record-clip-999-deadbeef', name], 'the dead server\'s recorder, then this run\'s');
  assert.deepEqual(game.slot.history.map((step) => step.why), ['claim', 'unload', 'script', 'finish', 'lease', 'lease', 'lease', 'lease', 'lease', 'unload', 'release'],
    'the fetch\'s reads and their registering compiles renew the lease, then the teardown holds it');
  assert.deepEqual(game.filesUnder(pidDir), [], 'the dead run\'s folder and this run\'s are removed');
  assert.ok(remote.files.has(path.posix.join(game.root, '4100/fresh-run/frames.rgb')), 'another game\'s recent run is kept');
  assert.deepEqual(game.filesUnder(path.posix.join(game.root, '4200')), [], 'another game\'s idle run is removed');

  const frames = remote.callsOf('read').filter((call) => call.params.segments[0].path.endsWith('frames.rgb'));
  assert.equal(frames.length, 1);
  const input = await fs.readFile(STUB_FFMPEG_INPUT);
  assert.equal(input.length, 6 * 4 * 3 * 30);
  assert.equal(input[100], (100 * 7) % 251, 'the encoder read the game\'s frames');
  assert.equal(await fs.readFile(clip, 'utf-8'), 'an mp4');
  assert.deepEqual(await folderHolds(folder), ['step2.frames.tsv', 'step2.mp4'], 'the clip and its sidecar, no .part file');
  assert.deepEqual(await recordTemps(), [], 'the temporary frames folder is removed');

  assert.equal(run.results[1].success, true);
  assert.deepEqual(run.results[1].result, PLAN_RESULT, 'the step\'s result is the plan\'s');
  assert.deepEqual(run.clips, [{
    step: 2, path: clip, width: 48, height: 32, frames: 30, seconds: 1, realFps: 25, longestFrameMs: 100, sidecar, noCharacterFrames: 2, offscreenFrames: 3, levelSeed: 4242, stills: [],
  }]);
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
function frameGame({ msPerFrame = 0, doneAt = null, hang = false, clock = null } = {}) {
  return {
    onRecorder: (game, args) => {
      game.recorderArgs = args;
      game.recorderFrame = game.frame;
    },
    lockstep: async (request, socket, game) => {
      const { action, frames } = request.params;
      if (action === 'advance') {
        if (hang) return;
        if (clock) clock.ms += frames * msPerFrame;
        else await new Promise((resolve) => { setTimeout(resolve, frames * msPerFrame); });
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

const isStatusRead = (request) => request.method === 'inspect_component' && request.params.memberPath === 'Status';
const isProgressRead = (request) => request.method === 'execute_code' && /^return ClipRecorder_[0-9a-f]+\.Progress\(\);$/.test(request.params.code);
// The plan's first tick is the recorder's first frame end, one after it loads: a plain plan's bound is its frames, its last key-up and its drain frame
const LONG_BOUND = 45 + 2;
const oneFramePhase = (game) => {
  const first = game.steps().indexOf('advance 1');
  const last = game.seen.findLastIndex(isStatusRead);
  return first < 0 ? [] : game.seen.slice(first, last + 1);
};

test('the record\'s frames plus the lead go in growing advances, then a longer plan a frame at a time, its status read after each, stopping on the frame done reads true', async (t) => {
  clipTiming.livenessMs = 10000;
  const game = await clipGame(t, frameGame({ msPerFrame: 4, doneAt: 1 + LONG_BOUND }));
  const fired = [];
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => realSetTimeout(() => {
    fired.push({ ms, seen: game.seen.length, replied: game.replied.length });
    fn(...rest);
  }, ms));
  const { run } = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  assert.equal(planFrames(LONG_PLAN), 45);
  const { start, after } = sinceScript(game, (request) => request.method !== 'execute_script');
  assert.ok(isProgressRead(game.seen[after]), 'one Progress() read finds the recorder once it is loaded');
  const statusAt = after + 1 + RECORD_ADVANCES.length;
  assert.deepEqual(game.seen.slice(after + 1, statusAt).map((request) => request.params), quickAdvances(30 + RECORDER_LEAD_FRAMES).map((frames) => ({ action: 'advance', frames })));
  assert.ok(isStatusRead(game.seen[statusAt]), 'the status read follows the advances');
  assert.deepEqual(fired.filter((timer) => timer.seen === statusAt && timer.replied === RECORD_ADVANCES.length), [], 'the status read waited on no timer after the last advance answered');
  const ones = game.steps().filter((step) => step === 'advance 1').length;
  assert.equal(ones, 1 + LONG_BOUND - (30 + RECORDER_LEAD_FRAMES), 'one frame at a time up to the frame the plan ends');
  assert.equal(game.frame - game.recorderFrame, 1 + LONG_BOUND, 'the game stands on the frame done read true');
  assert.equal(game.seen.filter(isStatusRead).length, ones + 1, 'one status read after each advance, none after done');
  assert.deepEqual(oneFramePhase(game).map((request) => request.method).filter((method) => method !== 'lockstep' && method !== 'inspect_component'), [], 'nothing is compiled in the one-frame phase');
  assert.equal(new Set(game.statusReads).size, game.statusReads.length, 'each held frame is read once');
  assert.equal(game.seen.filter(isSentinelRead).length, 0, 'no sentinel is read on the way to done');
  assert.deepEqual(fired.filter((timer) => timer.seen > start && timer.seen <= after + 1), [], 'the advance waited on a timer after the recorder loaded');
});

test('a record\'s advance that answers past the target halves the next one, and one that answers within it doubles the next', { timeout: 30000 }, async (t) => {
  const clock = { ms: 0 };
  const game = await clipGame(t, frameGame({ msPerFrame: 133, doneAt: 1 + 30 + RECORDER_LEAD_FRAMES, clock }));
  const { run } = await recordRun(t, game, { options: { now: () => clock.ms } });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const sent = game.steps();
  const from = sent.indexOf('execute_script');
  const sizes = sent.slice(from, sent.indexOf('inspect_component', from)).filter((step) => step.startsWith('advance ')).map((step) => Number(step.split(' ')[1]));
  assert.deepEqual(sizes.slice(0, 4), [4, 2, 4, 2], 'four frames take 532ms and two take 266ms');
});

test('a done that lags the record is read after each extra frame, up to the bound less the record\'s frames plus the lag', async (t) => {
  const lagging = await clipGame(t, frameGame({ doneAt: 30 + RECORDER_LEAD_FRAMES + 3 }));
  const { run } = await recordRun(t, lagging);
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const sent = lagging.steps();
  const from = sent.indexOf('execute_script') + 1;
  const lagged = ['execute_code', ...RECORD_ADVANCES, 'inspect_component', 'advance 1', 'inspect_component', 'advance 1', 'inspect_component', 'advance 1', 'inspect_component'];
  assert.deepEqual(sent.slice(from, from + lagged.length), lagged);
  assert.equal(sent.slice(from + lagged.length).filter((step) => step.startsWith('advance')).length, 0, 'no frame runs past done');

  const never = await clipGame(t, frameGame());
  const { run: stuck } = await recordRun(t, never);
  assert.match(stuck.results[0].error, new RegExp(`the recording had not finished ${DONE_LAG_FRAMES} frames past its length, \\d+s after it started: the recorder had written 7 of 30 frames at 4\\.5 real frames a second`));
  assert.equal(never.steps().filter((step) => step === 'advance 1').length, DONE_LAG_FRAMES, 'a plan shorter than the record waits the lag alone');
  assert.equal(never.seen.filter(isStatusRead).length, DONE_LAG_FRAMES + 1);

  const long = await clipGame(t, frameGame());
  const { run: unfinished } = await recordRun(t, long, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.match(unfinished.results[0].error, new RegExp(`had not finished ${DONE_LAG_FRAMES} frames past its length`));
  const ones = long.steps().filter((step) => step === 'advance 1').length;
  assert.equal(ones, LONG_BOUND - 30 + DONE_LAG_FRAMES, 'a longer plan waits its bound less the record\'s frames, plus the lag, and no further');
  assert.equal(long.seen.filter(isStatusRead).length, ones + 1);
  assert.deepEqual(oneFramePhase(long).filter((request) => request.method === 'execute_code'), [], 'no execute_code in the one-frame phase');
  assert.equal(long.seen.filter(isProgressRead).length, 2, 'Progress() is read to find the recorder and once more for the message');
});

test('an advance silent past the silence window ends the wait naming the recorder\'s progress', async (t) => {
  const game = await clipGame(t, frameGame({ hang: true }));
  game.client.silenceWindowMs = 300;
  const outcome = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  const late = outcome.run.results[0].error.match(/the recording had not finished (\d+)s after it started: the recorder had written 7 of 30 frames at 4\.5 real frames a second/);
  assert.ok(late, outcome.run.results[0].error);
  const start = game.seen.findIndex((request) => request.method === 'execute_script');
  const read = game.seen.findLastIndex(isProgressRead);
  const ms = game.times[read] - game.times[start];
  assert.ok(ms >= 300, `the progress read came ${ms}ms after the recorder's start, inside the 300ms silence window`);
  const advanceMs = commandTimeout('lockstep', { action: 'advance', frames: 30 + RECORDER_LEAD_FRAMES });
  assert.ok((Number(late[1]) + 0.5) * 1000 < advanceMs, `the wait ended ${late[1]}s after the recorder's start, at the advance's own ${advanceMs}ms timeout`);
  assert.equal(game.seen.filter(isStatusRead).length, 0, 'nothing read the status while the frames ran');
  await assertLeftNothing(game, outcome);
});

test('a held recording whose frames run past the silence window finishes while its advances keep answering', async (t) => {
  const game = await clipGame(t, frameGame({ msPerFrame: 10, doneAt: 1 + LONG_BOUND + 20 }));
  game.client.silenceWindowMs = 300;
  const { run } = await recordRun(t, game, { steps: [{ command: 'simulate_input', params: LONG_PLAN, record: { seconds: 1, box: 2 } }] });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const start = game.times[game.seen.findIndex((request) => request.method === 'execute_script')];
  assert.ok(game.replied.at(-1) - start > 300, `the last advance answered ${game.replied.at(-1) - start}ms after the recorder's start, inside the 300ms silence window`);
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

test('a fetch that outlasts its claim\'s lease while every read answers renews the lease, and the clip arrives whole', async (t) => {
  clipTiming.fetchBaseMs = 200;
  const fetching = (request) => (request.method === 'execute_code' && /^\/\/ remote-files (read|stat) /.test(request.params.code))
    || (request.method === 'inspect_component' && request.params.memberPath.startsWith('Chunk.'));
  let skew = 0;
  const now = () => Date.now() + skew;
  const game = await clipGame(t, {
    delay: async (request) => {
      if (fetching(request)) {
        skew += 9000;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const { slot, remote, recorder } = game;
      slot.now = skew / 1000;
      if (slot.entry?.kind === 'claim' && slot.entry.leaseEnd <= slot.now && recorder) {
        for (const file of game.filesUnder(recorder.args.outDir)) remote.files.delete(file);
      }
    },
  });
  const { run, sidecar } = await recordRun(t, game, { steps: [markedStep({ seconds: 2, box: [256, 64] })], options: { now } });
  assert.equal(run.passed, true, JSON.stringify(run.results));
  const reads = game.seen.filter(fetching).length;
  assert.ok(reads * 9 > Number(game.recorder.args.hold), 'the fetch ran the game\'s clock past the recorder\'s hold');
  assert.ok(game.slot.history.filter((entry) => entry.why === 'lease').length >= 2, 'the lease was renewed as the reads answered');
  const leaseCompiles = game.seen.filter((request) => request.method === 'execute_code' && request.params.code.includes('bool mine = held == null')
    && !request.params.code.startsWith('// remote-files'));
  assert.equal(leaseCompiles.length, 1, 'only the teardown holds the lease with a compile of its own');
  assert.equal((await fs.readFile(STUB_FFMPEG_INPUT)).length, 512 * 128 * 3 * 60);
  assert.ok((await fs.readFile(sidecar, 'utf-8')).startsWith('frame\trealMs'));
});

const failures = [
  ['an error sentinel', { onRecorder: (game, args) => game.remote.write(path.posix.join(args.outDir, 'error'), 'the plan was refused: Unknown input action: rihgt') }, /The clip was not recorded: the plan was refused: Unknown input action: rihgt/],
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
    assert.deepEqual(outcome.run.clips, []);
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

test('an encode is stopped only once it stops taking in frames and encoding them', async (t) => {
  clipTiming.encodeStallMs = 2000;
  process.env.STUB_FFMPEG_MODE = 'slow';
  const slow = await recordRun(t, await clipGame(t), { steps: [markedStep({ seconds: 1, box: [256, 64] })] });
  assert.equal(slow.run.passed, true, `an encode that takes in frames before it writes any runs past the stall interval: ${JSON.stringify(slow.run.results)}`);
  assert.equal((await fs.readFile(STUB_FFMPEG_INPUT)).length, 512 * 128 * 3 * 30);
  clipTiming.encodeStallMs = 1000;
  process.env.STUB_FFMPEG_MODE = 'stall';
  const game = await clipGame(t);
  const stalled = await recordRun(t, game);
  assert.match(stalled.run.results[0].error, /ffmpeg did not encode the clip \(it was killed: it took in no frame data and encoded no frame for 1s, at frame 3 of 30\)/);
  await assertLeftNothing(game, stalled);
});

test('an encode whose progress is waiting in its pipe through a stall of the server\'s own event loop runs on', async (t) => {
  clipTiming.encodeStallMs = 1000;
  process.env.STUB_FFMPEG_MODE = 'steady';
  const read = `${STUB_FFMPEG_INPUT}.read`;
  await fs.rm(read, { force: true });
  t.after(() => fs.rm(read, { force: true }));
  const running = recordRun(t, await clipGame(t));
  await until(() => exists(read), t, running, 'the encoder takes in every frame');
  const stalledUntil = Date.now() + 1500;
  while (Date.now() < stalledUntil);
  const { run } = await running;
  assert.equal(run.passed, true, JSON.stringify(run.results));
});

test('a run canceled while a still is being shaped ends as canceled at once and leaves nothing behind', { timeout: 20000 }, async (t) => {
  process.env.STUB_FFMPEG_MODE = 'shape';
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
  png.write('IHDR', 12, 'latin1');
  png.writeUInt32BE(64, 16);
  png.writeUInt32BE(32, 20);
  const game = await clipGame(t, { onRecorder: (g, args) => {
    for (const kind of ['scene', 'backdrop']) g.remote.write(path.posix.join(args.outDir, `still1-0-${kind}.png`), png);
    finishRecording(g, args, { done: { stills: [{ frames: 1, first: 0 }] } });
  } });
  const controller = new AbortController();
  const running = game.client.runCall(controller.signal, () => recordRun(t, game, {
    steps: [markedStep({ seconds: 1, box: 2, stills: [{ at: 0, frames: 1, crop: [0, 0, 2, 2] }] })],
    options: { signal: controller.signal },
  }));
  await until(async () => (await fs.readFile(STUB_FFMPEG_LOG, 'utf-8').catch(() => '')).includes('-filter_complex'), 10000, running);
  const canceledAt = Date.now();
  controller.abort();
  const outcome = await running;
  assert.ok(Date.now() - canceledAt < 5000, 'the run ended on the cancel, not when ffmpeg did');
  assert.equal(outcome.run.results[0].canceled, true);
  assert.match(outcome.run.results[0].error, /it was killed: the call was canceled/);
  await assertLeftNothing(game, outcome);
});

test('a recording refused by another run\'s claim starts nothing and releases nothing', async (t) => {
  const game = await clipGame(t);
  game.slot.entry = { kind: 'sweep', out: '/game/cache/capture-animations/7310/other' };
  const outcome = await recordRun(t, game);
  assert.match(outcome.run.results[0].error, /another animation-capture sweep or clip recording, into \/game\/cache\/capture-animations\/7310\/other, holds this game/);
  assert.deepEqual(game.steps().filter((method) => method !== 'execute_code'), ['begin', 'list_active_scripts', 'order on', 'run', 'order off', 'end'], 'no script was run or unloaded');
  assert.deepEqual(game.slot.entry, { kind: 'sweep', out: '/game/cache/capture-animations/7310/other' }, 'the other run keeps the game');
  assert.deepEqual(await recordTemps(), []);
});

test('a game that goes during the recording\'s advance fails the step saying so and sends it nothing more', async (t) => {
  clipTiming.livenessMs = 1000;
  const game = await clipGame(t, frameGame({ hang: true }));
  let looksDuringAdvance = 0;
  // The watch declares a game gone only after it saw it alive, so the game goes on its second look once the advance is out
  const isRunning = async () => !game.steps().includes(RECORD_ADVANCES[0]) || looksDuringAdvance++ === 0;
  const outcome = await recordRun(t, game, { options: { isRunning } });
  assert.ok(outcome.run.results[0].duration < game.client.silenceWindowMs, 'the wait woke on the game\'s end, not the advance\'s timeout');
  assert.match(outcome.run.results[0].error, /the game stopped during the recording/);
  assert.ok(game.steps().includes(RECORD_ADVANCES[0]));
  assert.ok(!game.methods().includes('unload_script'), 'nothing is sent to a game that is gone');
  assert.ok(!game.steps().includes('run') && !game.steps().includes('end'), 'lockstep is neither run nor ended in a game that is gone');
});

test('a clip run holds the game before its first step and ends lockstep before cleanup, on success and on a failed step', async (t) => {
  const passing = await clipGame(t);
  const ok = await recordRun(t, passing, { steps: [{ command: 'ping' }, markedStep()], cleanup: [{ command: 'game_state' }] });
  assert.equal(ok.run.passed, true, JSON.stringify(ok.run));
  const sent = passing.steps();
  assert.deepEqual(sent.slice(0, 4), ['begin', 'list_active_scripts', 'order on', 'ping']);
  assert.deepEqual(sent.slice(-3), ['order off', 'end', 'game_state'], 'held frames stop being ranked, then lockstep ends, before the cleanup steps');
  assert.equal(ok.run.lockstep, undefined);

  const failing = await clipGame(t);
  const failed = await recordRun(t, failing, { steps: [{ command: 'ping', expect: { contains: ['never there'] } }, markedStep()], cleanup: [{ command: 'game_state' }] });
  assert.equal(failed.run.passed, false);
  assert.deepEqual(failing.steps(), ['begin', 'list_active_scripts', 'order on', 'ping', 'order off', 'end', 'game_state']);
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
  assert.deepEqual(game.steps(), ['begin', 'list_active_scripts', 'order on', 'ping', advances(30)[0], 'order off', 'end', 'game_state']);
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
  assert.deepEqual(own.steps(), ['begin', 'list_active_scripts', 'order on', 'ping', 'order off', 'end'], 'scripts its own steps load and a dead server\'s recorder pass');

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

test('under lockstep a wait advances its frames in growing advances up to the mod\'s cap, and a wait after the recording sleeps', async (t) => {
  const game = await clipGame(t);
  const steps = [
    { command: 'ping', wait: 1000 },
    { command: 'ping', wait: 10 },
    { command: 'ping', wait: 300000 },
    { command: 'ping', wait: 20 },
    markedStep(undefined, { wait: 20 }),
    { command: 'ping', wait: 20 },
  ];
  const { run } = await recordRun(t, game, { steps, options: { now: () => 0 } });
  assert.equal(run.passed, true, JSON.stringify(run));
  const sent = game.steps().filter((method) => !['execute_code', 'list_active_scripts', 'execute_script', 'unload_script', 'inspect_component'].includes(method));
  assert.ok(advances(9000).includes('advance 3600'));
  assert.deepEqual(sent, ['begin', 'order on', 'ping', ...advances(30), 'ping', 'ping', ...advances(9000), 'ping', 'advance 1', ...RECORD_ADVANCES, 'run', 'ping', 'order off', 'end'],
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
  const run = await runTestScript(script, spying, { clip: path.join(dir, 'u'), isRunning: async () => null });
  const [never, third] = run.results;
  assert.equal(never.success, false);
  assert.equal(never.attempts, 5, 'one attempt, then one after each of four 15-frame waits');
  assert.equal(never.frames, 60);
  assert.equal(third.success, true);
  assert.equal(third.attempts, 3);
  assert.equal(third.frames, 60);
  const until = [
    'begin', 'list_active_scripts', 'order on', 'ping', ...advances(15), 'ping', ...advances(15), 'ping', ...advances(15), 'ping', ...advances(15), 'ping',
    'game_state', ...advances(30), 'game_state', ...advances(30), 'game_state', 'simulate_input',
  ];
  assert.deepEqual(game.steps().slice(0, until.length), until);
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
  assert.match(run.results[0].error, /^The game was not advanced 30 frames to the next attempt: lockstep advance was refused: lockstep is not begun/);
  assert.equal(run.results[0].attempts, 1);
});

test('a run canceled during the recording\'s advance stops waiting at once, unloads the recorder and removes its folder', async (t) => {
  const controller = new AbortController();
  const hung = frameGame({ hang: true });
  const game = await clipGame(t, { ...hung, lockstep: (request, socket, g) => {
    if (request.params.action === 'advance') controller.abort();
    return hung.lockstep(request, socket, g);
  } });
  const outcome = await game.client.runCall(controller.signal, () => recordRun(t, game, { options: { signal: controller.signal } }));
  assert.equal(outcome.run.results[0].canceled, true);
  assert.ok(outcome.run.results[0].duration < game.client.silenceWindowMs, 'the wait woke on the cancel, not the advance\'s timeout');
  assert.match(outcome.run.results[0].error, /the run was canceled during the recording/);
  assert.ok(game.steps().includes(RECORD_ADVANCES[0]));
  assert.equal(game.seen.filter(isSentinelRead).length, 0, 'no sentinel is read after the cancel');
  await assertLeftNothing(game, outcome);
  const sent = game.steps();
  assert.equal(sent.at(-1), 'end');
  assert.ok(sent.lastIndexOf('unload_script') < sent.indexOf('end'), 'the recorder is unloaded before lockstep ends');
});

test('a server stopped mid-record unloads the recorder, frees its claim and lets the order gate go before it exits, and a clip run right after records', { timeout: 30000 }, async (t) => {
  const slow = frameGame({ msPerFrame: 100, doneAt: 1 + 30 + RECORDER_LEAD_FRAMES });
  const game = await clipGame(t, {
    ...slow,
    onRecorder: (g, args) => {
      g.finished = false;
      slow.onRecorder(g, args);
    },
    serial: true,
  });
  const port = process.env.UNITY_INSPECTOR_PORT;
  process.env.UNITY_INSPECTOR_PORT = String(game.port);
  t.after(() => { process.env.UNITY_INSPECTOR_PORT = port; });
  const dir = await tempDir(t);
  const script = await writeScript(dir, { steps: [markedStep()] });
  const running = cancelAtEnd(t, (signal) => handleToolCall({ params: { name: 'run_test_script', arguments: { script, clip: path.join(dir, 'clips') } } }, { signal }));
  await until(() => game.steps().includes(RECORD_ADVANCES[0]), t, running);

  const logged = [];
  const quiet = t.mock.method(console, 'error', (...parts) => { logged.push(parts.join(' ')); });
  let atExit = null;
  await shutdownServer('SIGTERM', { exit: () => { atExit = { scripts: [...game.scripts], claim: game.slot.entry, gate: game.gate, sent: game.seen.length }; } });
  quiet.mock.restore();
  const response = await running;
  assert.deepEqual(atExit, { scripts: [], claim: null, gate: false, sent: atExit.sent }, 'the recorder unloaded, the claim free and the gate let go before the exit');
  assert.ok(!logged.some((line) => /^The (capture teardown|teardown of test script)/.test(line)), logged.join('\n'));
  assert.equal(game.seen.length, atExit.sent, 'the run sent nothing once the teardown began');
  assert.match(response.content.map((c) => c.text).join('\n'), /shut down mid-run/);

  const { run } = await recordRun(t, game);
  assert.equal(run.passed, true, JSON.stringify(run));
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

test('the encode flips the raw frames, enlarges them nearest-neighbor and writes H.264 High yuv420p at qp 1 with no B-frames, tagged BT.601, with no audio and moov first', () => {
  const args = encodeArgs({ width: 7, height: 5, frames: 30, scale: 4 }, '/clips/a.mp4.part');
  const text = args.join(' ');
  assert.match(text, /-f rawvideo -pix_fmt rgb24 -s 7x5 -r 30 -i pipe:0 -frames:v 30 /);
  assert.match(text, / -vf vflip,scale=28:20:flags=neighbor:out_color_matrix=bt601:out_range=tv,format=yuv420p /);
  assert.match(text, / -c:v libx264 -profile:v high -pix_fmt yuv420p -qp 1 -bf 0 /);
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

test('a clip comparison names the first frame whose source differs, since no frame is predicted from a later one', { skip: ffmpegWithX264 ? false : 'no ffmpeg with libx264 on PATH' }, async (t) => {
  delete process.env[FFMPEG_ENV];
  const dir = await tempDir(t);
  const [width, height, frames, same] = [48, 40, 30, 14];
  const sequence = (changed) => {
    let state = 7;
    return Buffer.concat(Array.from({ length: frames }, (_, frame) => {
      const raw = Buffer.alloc(width * height * 3);
      for (let i = 0; i < raw.length; i++) {
        state = (state * 1103515245 + 12345) & 0x7fffffff;
        raw[i] = (i * 7 + frame * 13 + (state % 40)) & 255;
      }
      if (changed && frame >= same) for (let i = 0; i < 300; i++) raw[i] = (raw[i] + 90) & 255;
      return raw;
    }));
  };
  const encode = (changed, file) => {
    const encoded = spawnSync('ffmpeg', encodeArgs({ width, height, frames, scale: 2 }, file), { input: sequence(changed) });
    assert.equal(encoded.status, 0, String(encoded.stderr));
  };
  encode(false, path.join(dir, 'a.mp4'));
  encode(true, path.join(dir, 'b.mp4'));
  const comparison = await compareClip('clip', path.join(dir, 'a.mp4'), path.join(dir, 'b.mp4'));
  assert.equal(comparison.verdict, 'differs');
  assert.equal(comparison.differingFrames[0].frame, same);
});

test('run_test_script\'s clip property fits in 50 characters', async () => {
  const tool = (await buildToolList()).find((entry) => entry.name === 'run_test_script');
  assert.equal(tool.inputSchema.properties.clip.type, 'string');
  assert.ok(tool.inputSchema.properties.clip.description.length <= 50);
  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: 'no-such-script', clip: 7 } } });
  assert.match(response.content[0].text, /clip must be a string, got 7/);
});

async function runScript(t, game, script, { clip = null } = {}) {
  const dir = await tempDir(t);
  return runTestScript(await writeScript(dir, script), game.client, { isRunning: async () => null, ...(clip === null ? {} : { clip: path.join(dir, 'clips') }) });
}

test('a run whose script cannot be loaded answers refused', async (t) => {
  const game = await clipGame(t);
  const run = await runTestScript(path.join(scratch, 'no-such-script.json'), game.client, { isRunning: async () => null });
  assert.equal(run.passed, false);
  assert.equal(run.refused, true);
  assert.deepEqual(game.seen, []);
});

test('a run whose clip cannot be prepared answers refused', async (t) => {
  const game = await clipGame(t);
  const run = await runScript(t, game, { steps: [{ command: 'ping' }] }, { clip: true });
  assert.match(run.error, /^Nothing was run, since the clip cannot be recorded: clip was given, but no step carries "record"/);
  assert.equal(run.refused, true);
  assert.deepEqual(game.seen, []);
});

test('a run with a recorded conditioned plan and no clip answers refused', async (t) => {
  const game = await clipGame(t);
  const plan = { sequence: [{ cond: ['ready'], action: 'jump', duration: 200 }] };
  const run = await runScript(t, game, { steps: [{ command: 'simulate_input', params: plan, record: { seconds: 1, box: 2 } }] });
  assert.match(run.error, /^Nothing was run: step 1: a "simulate_input" plan with "cond" or "until" and a "record" runs only in the recorder, so it needs "clip"/);
  assert.equal(run.refused, true);
  assert.deepEqual(game.seen, []);
});

test('a run whose declared reads cannot resolve in the game answers refused', async (t) => {
  const game = await clipGame(t, {
    others: { execute_code: (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: JSON.stringify(['no type NoSuchType']) }) },
  });
  const run = await runScript(t, game, { steps: [{ read: [{ name: 'x', of: 'type:NoSuchType', path: 'Field' }] }] });
  assert.match(run.error, /^Nothing was run, since a step's declared reads cannot resolve: step 1: no type NoSuchType/);
  assert.equal(run.refused, true);
});

test('a clip run whose screen still cannot be sized to the game\'s screen answers refused', async (t) => {
  const game = await clipGame(t, {
    others: { execute_code: (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: '1920x1080' }) },
  });
  const record = { seconds: 30, box: 2, stills: [{ at: 0, frames: 900, screen: true }] };
  const refused = await recordRun(t, game, { steps: [markedStep(record)] });
  assert.match(refused.run.error, /^Nothing was run, since the clip cannot be recorded: step 1: "record" would capture \d+ bytes of raw frames .*screen still frames of 1920x1080/);
  assert.equal(refused.run.refused, true);
  assert.deepEqual(game.steps().filter((method) => method !== 'execute_code'), ['begin', 'list_active_scripts', 'end']);
});

test('a clip run refused for a loaded foreign script or an unreadable screen size carries no refused', async (t) => {
  const foreign = await clipGame(t, { loaded: ['watch-field'] });
  const loaded = await recordRun(t, foreign);
  assert.match(loaded.run.error, /^Nothing was run: the script "watch-field" is loaded/);
  assert.equal(loaded.run.passed, false);
  assert.equal(Object.hasOwn(loaded.run, 'refused'), false);

  const blind = await clipGame(t, {
    others: { execute_code: (request, socket) => reply(socket, request.id, { success: false, error: 'no screen' }) },
  });
  const unread = await recordRun(t, blind, { steps: [markedStep({ seconds: 1, box: 2, stills: [{ at: 0, screen: true }] })] });
  assert.match(unread.run.error, /^Nothing was run, since the game's screen size could not be read: .*no screen/);
  assert.equal(unread.run.passed, false);
  assert.equal(Object.hasOwn(unread.run, 'refused'), false);
});
