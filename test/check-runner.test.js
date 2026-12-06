import './support/session.js';
import { answerRunTestScript, answerTool, serverStarts, toolCalls } from './support/fake-game-server.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

process.env.CLAUDE_SESSION_ID = 'check-test-session';
const { checkCommand } = await import('../lib/check/command.js');
const { REPLY_MAX_CHARS } = await import('../lib/reply-bound.js');

const playOf = (args) => /[/\\]plays[/\\]([^/\\]+)[/\\]/.exec(args.script)[1];
const passed = { success: true, passed: true, totalSteps: 1, successfulSteps: 1, results: [{ step: 1, command: 'ping', success: true, result: 5 }] };
const failedWith = (step) => ({ success: true, passed: false, totalSteps: 1, successfulSteps: 0, results: [{ step: 1, command: 'execute_code', success: false, ...step }] });
const REFUSAL = 'Nothing was run, since the clip cannot be recorded: a still is wider than the screen';

async function runCheck(t, plays, flags = []) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'check-runner-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'c.check.json');
  await fs.writeFile(file, JSON.stringify({ check: 'c', description: 'runner retries', plays }));
  const out = path.join(dir, 'out');
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    await checkCommand([file, '--out', out, ...flags]);
  } finally {
    process.stderr.write = write;
  }
  const summary = JSON.parse(await fs.readFile(path.join(out, 'summary.json'), 'utf8'));
  const tried = (play, side) => toolCalls.filter((call) => call.name === 'run_test_script' && playOf(call.args) === play && call.args.script.includes(`${path.sep}${side}${path.sep}`)).length;
  return { summary, out, tried };
}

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
