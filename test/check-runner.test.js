import './support/session.js';
import { answerRunTestScript, answerStartState, answerTool, serverStarts, toolCalls } from './support/fake-game-server.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { until } from './support/until.js';

process.env.CLAUDE_SESSION_ID = 'check-test-session';
const { checkCommand } = await import('../lib/check/command.js');
const { REPLY_MAX_CHARS } = await import('../lib/reply-bound.js');
const { judgeIdentity } = await import('../lib/check/identity.js');

const playOf = (args) => /[/\\]plays[/\\]([^/\\]+)[/\\]/.exec(args.script)[1];
const passed = { success: true, passed: true, totalSteps: 1, successfulSteps: 1, results: [{ step: 1, command: 'ping', success: true, result: 5 }] };
const failedWith = (step) => ({ success: true, passed: false, totalSteps: 1, successfulSteps: 0, results: [{ step: 1, command: 'execute_code', success: false, ...step }] });
const REFUSAL = 'Nothing was run, since the clip cannot be recorded: a still is wider than the screen';

async function runChecks(t, checks, flags = []) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'check-runner-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = [];
  for (const check of checks) {
    files.push(path.join(dir, `${check.check}.check.json`));
    await fs.writeFile(files.at(-1), JSON.stringify(check));
  }
  const out = path.join(dir, 'out');
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    await checkCommand([...files, '--out', out, ...flags]);
  } finally {
    process.stderr.write = write;
  }
  const summary = JSON.parse(await fs.readFile(path.join(out, 'summary.json'), 'utf8'));
  const tried = (play, side) => toolCalls.filter((call) => call.name === 'run_test_script' && playOf(call.args) === play && call.args.script.includes(`${path.sep}${side}${path.sep}`)).length;
  return { summary, out, tried };
}

const runCheck = (t, plays, flags) => runChecks(t, [{ check: 'c', description: 'runner retries', plays }], flags);

const rows = (summary, play) => summary.plays.filter((row) => row.play === play).map(({ side, take, status, tries, reason }) => ({ side, take, status, tries, reason }));

test('a try the server refuses as unchanging is not tried again', async (t) => {
  answerRunTestScript(() => ({ error: REFUSAL, passed: false, refused: true }));
  const { summary, tried } = await runCheck(t, [{ id: 'p', steps: [{ command: 'ping' }] }], ['--tries', '3']);

  for (const side of ['head', 'base']) assert.equal(tried('p', side), 1, `${side} ran one try`);
  assert.deepEqual(rows(summary, 'p').map(({ tries, status }) => [tries, status]), [[1, 'incomplete'], [1, 'incomplete']]);
});

test('a try whose failed step did not compile is not tried again, the error in its error text or its compiler errors', async (t) => {
  answerRunTestScript((args) => (playOf(args) === 'text'
    ? failedWith({ error: 'Compilation failed:\n(1,9): error CS1525: Unexpected symbol `}\'' })
    : failedWith({ error: 'Compilation failed', result: { compilerErrors: ['(2,4): error CS0103: The name `x\' does not exist in the current context'] } })));
  const { tried } = await runCheck(t, [{ id: 'text', steps: [{ command: 'ping' }] }, { id: 'list', steps: [{ command: 'ping' }] }], ['--tries', '3']);

  for (const play of ['text', 'list']) {
    for (const side of ['head', 'base']) assert.equal(tried(play, side), 1, `${play} on ${side} ran one try`);
  }
});

test('once a take could not change, the play\'s later takes on that side are not run and its other plays are', async (t) => {
  answerRunTestScript((args) => (playOf(args) === 'p' ? { error: REFUSAL, passed: false, refused: true } : passed));
  const { summary, tried } = await runCheck(t, [{ id: 'p', steps: [{ command: 'ping' }], repeat: 2 }, { id: 'q', steps: [{ command: 'ping', save: 'x' }] }]);

  const reason = `take 1 was refused: ${REFUSAL}`;
  for (const side of ['head', 'base']) {
    assert.equal(tried('p', side), 1, `p on ${side} ran only its first take`);
    assert.deepEqual(rows(summary, 'p').filter((row) => row.side === side), [
      { side, take: 1, status: 'incomplete', tries: 1, reason: null },
      { side, take: 2, status: 'not run', tries: 0, reason },
      { side, take: 3, status: 'not run', tries: 0, reason },
    ]);
  }
  assert.deepEqual(rows(summary, 'q').map(({ status }) => status), ['complete', 'complete']);
});

test('--only leaves an expect item reading a play the run left out unjudged', async (t) => {
  answerRunTestScript(() => passed);
  const against = { on: '*', path: 'saved.x', op: 'equals', to: { play: 'q', path: 'saved.x' } };
  const { summary, out } = await runCheck(t, [
    { id: 'p', steps: [{ command: 'ping', save: 'x' }], expect: [against] },
    { id: 'q', steps: [{ command: 'ping', save: 'x' }] },
  ], ['--only', 'c/p']);

  for (const side of ['head', 'base']) {
    const play = JSON.parse(await fs.readFile(path.join(out, 'checks', 'c', 'plays', 'p', side, 'take1', 'try1', 'play.json'), 'utf8'));
    assert.deepEqual(play.expected, [{ text: 'saved.x equals to q:saved.x', holds: null, seen: null, reason: 'play "q" was left out of the run by --only' }]);
  }
  assert.deepEqual(summary.expected, { held: 0, failed: 0 });
});

test('a server whose first game_state finds its target pending on the launcher is asked again and plays once it names its instance', async (t) => {
  answerRunTestScript(() => passed);
  const reason = "the configured launcher did not answer `--help` (it did not finish within 60s), so whether it can run that instance is unknown";
  answerStartState(() => ({ success: false, message: 'This server has no target yet', instance: null, instanceReason: reason, instancePending: { retryInMs: 0 } }));
  answerTool('game_state', ({ dir }) => ({ instance: { root: dir } }));
  const { summary } = await runCheck(t, [{ id: 'p', steps: [{ command: 'ping' }] }]);

  assert.deepEqual(rows(summary, 'p').map(({ status }) => status), ['complete', 'complete']);
});

test("a failed identity check's note reads the whole log read from a server started with uncut replies, its oldest lines included", async (t) => {
  const loadError = '[FixtureMod] [Error] Failed to load assembly FixtureMod.dll';
  const content = [loadError, ...Array.from({ length: 400 }, (_, i) => `[FixtureMod] Loaded texture ${i} of the fixture's sprite sheets`)].join('\n');
  assert.ok(JSON.stringify({ success: true, content }).length > REPLY_MAX_CHARS, 'the log read passes the reply limit');

  answerRunTestScript(() => passed);
  const entry = { kind: 'Mods', name: 'Fixture Mod', source: 'stage', path: null, buildId: null, builtAt: null, masked: false, role: 'mod', record: null,
    dlls: [{ path: 'FixtureMod.dll', sha256: 'a'.repeat(64), mvid: '00000000-0000-0000-0000-000000000001' }] };
  answerTool('launch_game', ({ id, dir: instanceDir }) => {
    mkdirSync(path.join(instanceDir, 'launches', '1'), { recursive: true });
    writeFileSync(path.join(instanceDir, 'launches', '1', 'ended'), `${JSON.stringify({ endedAt: new Date().toISOString(), how: 'stop', logs: 'missing:player,umm,output' })}\n`);
    writeFileSync(path.join(instanceDir, 'composed'), `${JSON.stringify({ composed: 0, stage: null, buildSet: null, launch: 1 })}\n${JSON.stringify(entry)}\n`);
    return { success: true, instance: { seq: 1 }, runningInstances: [{ id, host: os.hostname() }] };
  });
  const loaded = { assemblies: [], modEntries: [{ folder: 'Fixture Mod', id: 'FixtureMod', path: 'Mods/Fixture Mod', assemblyName: 'FixtureMod.dll', enabled: true }] };
  answerTool('execute_code', ({ args }) => (args.code.includes('LoadedBuilds.Read()') ? { success: true, result: JSON.stringify(loaded) } : undefined));
  answerTool('read_log', () => ({ success: true, content }));
  const { out } = await runCheck(t, [{ id: 'p', steps: [{ command: 'ping' }] }]);

  assert.ok(serverStarts.length > 0 && serverStarts.every((options) => options.uncutReplies === true), JSON.stringify(serverStarts));

  const identity = JSON.parse(await fs.readFile(path.join(out, 'launches', '1', 'identity.json'), 'utf8'));
  assert.deepEqual(identity.mismatches.map(({ file, problem }) => ({ file, problem })), [
    { file: 'Mods/Fixture Mod/FixtureMod.dll', problem: `not loaded; Unity Mod Manager's log: ${loadError}` },
  ]);
});

const checkOf = (args) => /[/\\]checks[/\\]([^/\\]+)[/\\]/.exec(args.script)[1];
const ping = [{ command: 'ping' }];

test('a Windows-build launch accounts its player log and game output as absent, a Linux launch lacking them as missing', async (t) => {
  for (const platform of ['WindowsPlayer', 'LinuxPlayer']) {
    answerRunTestScript(() => passed);
    answerTool('launch_game', ({ id, dir: instanceDir }) => {
      const archive = path.join(instanceDir, 'launches', '1');
      mkdirSync(archive, { recursive: true });
      writeFileSync(path.join(archive, 'Log.txt'), '[Fixture] Loaded\n');
      writeFileSync(path.join(archive, 'launch.log'), '[2026-01-01 00:00:00] launch: requested\n');
      writeFileSync(path.join(archive, 'ended'), `${JSON.stringify({ endedAt: new Date().toISOString(), how: 'stop', logs: 'missing:player,output' })}\n`);
      return { success: true, instance: { seq: 1 }, runningInstances: [{ id, host: os.hostname() }] };
    });
    answerTool('execute_code', ({ args }) => {
      if (args.code.includes('LoadedBuilds.Read()')) return { success: true, result: JSON.stringify({ platform, assemblies: [], modEntries: [] }) };
      if (args.code.endsWith('return BroMakerIssues.Frame();')) return { success: true, result: 1 };
      if (args.code.includes('BroMakerIssues.Read(')) return { success: true, result: JSON.stringify({ issues: [] }) };
      return undefined;
    });
    const { out } = await runChecks(t, [{ check: 'c', sides: ['head'], plays: [{ id: 'p', steps: ping }] }]);

    const launch = JSON.parse(await fs.readFile(path.join(out, 'launches', '1', 'accounting.json'), 'utf8'));
    const unwritten = platform === 'WindowsPlayer' ? 'absent' : 'missing';
    assert.deepEqual({ player: launch.logs.player, umm: typeof launch.logs.umm, output: launch.logs.output }, { player: unwritten, umm: 'object', output: unwritten }, platform);
    const run = JSON.parse(await fs.readFile(path.join(out, 'accounting.json'), 'utf8'));
    assert.equal(run.ok, platform === 'WindowsPlayer', platform);
  }
});

function placeOnHosts() {
  const hosts = new Map();
  answerTool('launch_game', ({ id }) => {
    if (!hosts.has(id)) hosts.set(id, `h${hosts.size + 1}`);
    return { success: true, runningInstances: [{ id, host: hosts.get(id) }] };
  });
}

const idleStopped = (check) => {
  const idle = toolCalls.find((call) => call.name === 'run_test_script' && checkOf(call.args) === check)?.id;
  return toolCalls.some((call) => call.id === idle && call.name === 'stop_game' && call.args.remove !== true);
};
const callsOf = (instance) => toolCalls.filter((call) => call.id === instance && ['launch_game', 'stop_game', 'run_test_script'].includes(call.name))
  .map((call) => (call.name === 'run_test_script' ? `${checkOf(call.args)}/${playOf(call.args)}` : `${call.name} ${JSON.stringify(call.args)}`));
const launchesOf = async (out) => Promise.all((await fs.readdir(path.join(out, 'launches'))).map(async (n) => JSON.parse(await fs.readFile(path.join(out, 'launches', n, 'launch.json'), 'utf8'))));

test('a waiting instance stops its game while the only pending queue of its launch words is bound to the other host', { timeout: 60000 }, async (t) => {
  answerRunTestScript((args) => {
    if (checkOf(args) !== 'bound') return passed;
    return until(() => idleStopped('quick'), t, null, 'the idle instance stopping its game').then(() => passed);
  });
  placeOnHosts();
  const { summary, out } = await runChecks(t, [
    { check: 'bound', plays: [{ id: 'p', steps: ping }, { id: 'q', steps: ping }] },
    { check: 'quick', sides: ['head'], plays: [{ id: 'p', steps: ping }] },
  ], ['--instances', '2']);

  assert.ok(summary.plays.every((row) => row.status === 'complete'), JSON.stringify(summary.plays));
  const launches = await launchesOf(out);
  const idle = launches.find((launch) => launch.composition === 'quick/head').instance.id;
  const busy = launches.find((launch) => launch.composition === 'bound/head').instance.id;
  assert.deepEqual(launches.map((launch) => `${launch.composition} ${launch.reason}`).sort(), ['bound/head first', 'quick/head first']);
  assert.deepEqual(callsOf(idle), ['launch_game {"launchArgs":""}', 'quick/p', 'stop_game {}', 'stop_game {"remove":true}']);
  assert.deepEqual(callsOf(busy), ['launch_game {"launchArgs":""}', 'bound/p', 'bound/q', 'bound/p', 'bound/q', 'stop_game {}', 'stop_game {"remove":true}']);
});

test('an instance that stopped its game for a queue bound to another host launches again for it once that host has no instance left to take it', { timeout: 60000 }, async (t) => {
  answerRunTestScript((args) => {
    const play = playOf(args);
    if (checkOf(args) !== 'a') return passed;
    if (play === 'other') return failedWith({ error: 'the step failed' });
    if (play !== 'twice') return passed;
    return until(() => idleStopped('b'), t, null, 'the idle instance stopping its game')
      .then(() => ({ ...passed, cleanup: [{ step: 1, command: 'ping', success: false, error: 'the cleanup failed' }] }));
  });
  placeOnHosts();
  answerTool('ping', () => ({ success: true, mainThreadAnswered: false }));
  const { summary, out } = await runChecks(t, [
    { check: 'a', sides: ['head'], launch: { args: '--seed w' }, plays: [{ id: 'twice', steps: ping }, { id: 'other', steps: ping }, { id: 'third', steps: ping }] },
    { check: 'b', sides: ['head'], launch: { args: '--seed w' }, plays: [{ id: 'p', steps: ping }] },
  ], ['--instances', '2']);

  assert.deepEqual(summary.plays.map((row) => [row.check, row.play, row.status]), [['a', 'twice', 'complete'], ['a', 'other', 'incomplete'], ['a', 'third', 'complete'], ['b', 'p', 'complete']]);
  const launches = await launchesOf(out);
  assert.deepEqual(launches.map((launch) => `${launch.composition} ${launch.reason}`).sort(), ['a/head first', 'a/head first', 'a/head recover', 'b/head first']);
  const idle = launches.find((launch) => launch.composition === 'b/head').instance.id;
  const launch = '{"launchArgs":"--seed w"}';
  assert.deepEqual(callsOf(idle), [`launch_game ${launch}`, 'b/p', 'stop_game {}', `launch_game ${launch}`, 'a/third', 'stop_game {}', 'stop_game {"remove":true}']);
});

test('a failed launch is recorded on the machine the launcher lists its instance on whatever its state, else on the machine of the launch before it', { timeout: 60000 }, async (t) => {
  answerRunTestScript(() => passed);
  let launches = 0;
  answerTool('launch_game', () => {
    launches++;
    return { success: false, message: 'the launch failed' };
  });
  answerTool('game_state', () => (launches === 2 ? { success: true, instance: { host: 'elsewhere' } } : { success: true }));
  const { out } = await runChecks(t, [
    { check: 'c', plays: [{ id: 'p', steps: ping }] },
    { check: 'd', sides: ['head'], plays: [{ id: 'p', steps: ping }] },
  ]);

  const recorded = (await launchesOf(out)).sort((a, b) => a.launch - b.launch).map((launch) => `${launch.composition} ${launch.host}`);
  assert.deepEqual(recorded, [`c/head ${os.hostname()}`, 'c/base elsewhere', 'd/head elsewhere']);
});

const answerLaunch = ({ success = true, output = '' } = {}) => answerTool('launch_game', ({ id, dir }) => {
  const archive = path.join(dir, 'launches', '1');
  mkdirSync(archive, { recursive: true });
  writeFileSync(path.join(archive, 'Player.log'), '[Fixture] Loaded\n');
  writeFileSync(path.join(archive, 'Log.txt'), '[Fixture] Loaded\n');
  writeFileSync(path.join(archive, 'launch.log'), `[2026-01-01 00:00:00] launch: requested\n${output}`);
  writeFileSync(path.join(archive, 'ended'), `${JSON.stringify({ endedAt: new Date().toISOString(), how: 'stop', logs: 'copied' })}\n`);
  return { success, ...(success ? {} : { message: 'the launch failed' }), instance: { seq: 1 }, runningInstances: [{ id, host: os.hostname() }] };
});

const answerIssues = (read) => answerTool('execute_code', ({ args }) => {
  if (args.code.endsWith('return BroMakerIssues.Frame();')) return { success: true, result: 1 };
  if (args.code.includes('BroMakerIssues.Read(')) return { success: true, result: JSON.stringify(read(args.code)) };
  return undefined;
});
const NO_ISSUES = { frame: 2, issues: [], note: null };

test('a launch whose game output logs an entry fails its accounting', async (t) => {
  answerRunTestScript(() => passed);
  const text = 'Failed to hook dlsym, ignoring it. Error: no such function: dlsym';
  answerLaunch({ output: `${text}\n` });
  answerIssues(() => NO_ISSUES);
  const { summary, out } = await runChecks(t, [{ check: 'c', sides: ['head'], plays: [{ id: 'p', steps: ping }] }]);

  const run = JSON.parse(await fs.readFile(path.join(out, 'accounting.json'), 'utf8'));
  assert.deepEqual({ ok: run.ok, entryTotal: run.entryTotal }, { ok: false, entryTotal: 1 });
  const launch = JSON.parse(await fs.readFile(path.join(out, 'launches', '1', 'accounting.json'), 'utf8'));
  assert.deepEqual(launch.entries, [{ source: 'output', severity: 'error', text, count: 1, frame: null }]);
  assert.equal(launch.entryCount, 1);
  assert.deepEqual(summary.accounting, { ok: false, entryTotal: 1 });
  assert.equal(summary.status, 'failed');
});

test('a launch whose Issues read did not complete fails its accounting: the game gone before the read, no read made, or a stalled frame', { timeout: 60000 }, async (t) => {
  const cases = [
    ['gone', /^the game was gone before the Issues read$/, () => {
      answerRunTestScript(() => ({ success: false, error: 'Game process died' }));
      answerLaunch();
      answerIssues(() => NO_ISSUES);
    }],
    ['unread', /^no Issues read was made before this launch ended$/, () => {
      answerRunTestScript(() => passed);
      answerLaunch({ success: false });
    }],
    ['stalled', /^the game's frame did not advance after the frame read/, () => {
      answerRunTestScript(() => passed);
      answerLaunch();
      answerIssues((code) => (code.endsWith('BroMakerIssues.Read(1);') ? { pending: true, frame: 1 } : { ...NO_ISSUES, frame: 1 }));
    }],
  ];
  for (const [name, note, arrange] of cases) {
    arrange();
    const { out } = await runChecks(t, [{ check: 'c', sides: ['head'], plays: [{ id: 'p', steps: ping }] }]);

    const launch = JSON.parse(await fs.readFile(path.join(out, 'launches', '1', 'accounting.json'), 'utf8'));
    assert.match(String(launch.issuesNote), note, name);
    const run = JSON.parse(await fs.readFile(path.join(out, 'accounting.json'), 'utf8'));
    assert.equal(run.ok, false, name);
  }
});

test('a DLL in a Config build entry\'s folder raises no identity problem against the receipt\'s empty view of it', () => {
  const receipt = { entries: [{ kind: 'Config', name: 'MyMod', source: 'build-set', role: 'pin', record: null, masked: false, dlls: [] }] };
  const composition = [{ role: 'pin', into: 'Config/MyMod', folder: '/abs/pin', record: null }];
  const folderHashes = { '/abs/pin': { 'fixture.dll': 'a'.repeat(64) } };
  const { mismatches } = judgeIdentity({ launch: 1, receipt, composition, folderHashes });
  assert.deepEqual(mismatches, []);
});
