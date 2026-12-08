import { TEST_RESULTS_SCRATCH } from './support/session.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm, readFile, readdir, utimes } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

import { startStubServer, reply } from './support/stub-server.js';
import { fakeProcReader } from './support/fake-proc.js';
import { cancelAtEnd, until } from './support/until.js';

let answer = (request, socket) => reply(socket, request.id, { success: true });
const requests = [];
const stub = await startStubServer((request, socket) => {
  requests.push(request);
  if (request.method === 'execute_code' && request.params?.code === LEVEL_SEED_SLICE_CODE && !answer.ownsSlices) {
    reply(socket, request.id, { success: true, resultSet: true, result: JSON.stringify({ done: true, stage: 'done', progress: 1 }) });
    return;
  }
  answer(request, socket);
});

process.env.UNITY_INSPECTOR_PORT = String(stub.port);

const { SHUTDOWN_TEARDOWN_BUDGET_MS, handleToolCall, shutdownServer, targetLogPaths, unityClient } = await import('../index.js');
const { UnityInspectorClient } = await import('../lib/unity-client.js');
const {
  runTestScript, compactTestScriptReply, CSHARP_SCRIPTS_DIR, UMM_FLUSH_WAIT_MS, STEP_PREVIEW_MAX_CHARS, REPORT_FIELD_MAX_CHARS,
} = await import('../lib/script-library.js');
const { REPLY_MAX_CHARS, RESULTS_SESSION_IDLE_MS, TEST_RESULTS_KEEP, compactReply, replyText } = await import('../lib/reply-bound.js');
const { testResultsDir } = await import('../lib/session-stores.js');
const {
  LEVEL_SEED_RESIDENT_SLOT, LEVEL_SEED_SLICE_CODE, LEVEL_SEED_UNHOOK_CODE, OPAQUE_ORDER_LET_CODE, OPAQUE_ORDER_RESIDENT_SLOT, classSource, opaqueOrderHoldCode,
} = await import('../lib/script-include.js');
const HOLD_CODE = `${classSource('LevelSeed')}\nLevelSeed.Hold();`;

const { setProcReader } = await import('../lib/game-process.js');
const { sessionFolder } = await import('../lib/instance.js');

setProcReader(fakeProcReader({}));

const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port });
after(async () => {
  setProcReader(null);
  client.disconnect();
  await stub.close();
});

function fail(socket, id, error) {
  socket.write(JSON.stringify({ id, success: false, error }) + '\n');
}

function fakeClock() {
  const clock = { time: 1000, sleeps: [] };
  clock.now = () => clock.time;
  clock.sleep = async (ms) => {
    clock.sleeps.push(ms);
    clock.time += ms;
  };
  return clock;
}

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'run-test-script-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeScript(t, script) {
  const dir = await tempDir(t);
  const scriptPath = path.join(dir, 'script.json');
  await writeFile(scriptPath, JSON.stringify({ name: 'Run', ...script }), 'utf-8');
  return scriptPath;
}

function startRecording() {
  requests.length = 0;
}

const sent = (method) => requests.filter((r) => r.method === method);

test('a library script step sends the file\'s source, by bare name, .cs name and catalog display name', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'execute_script', params: { path: 'watch-field', args: { field: 'health' } } },
      { command: 'execute_script', params: { path: 'watch-field.cs', compileOnly: true } },
      { command: 'execute_script', params: { path: 'Watch Field' } },
      { command: 'execute_script', params: { path: path.join(CSHARP_SCRIPTS_DIR, 'watch-field.cs') } },
    ],
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.passed, true, JSON.stringify(run));

  const source = await readFile(path.join(CSHARP_SCRIPTS_DIR, 'watch-field.cs'), 'utf-8');
  const scripts = [...sent('execute_script'), ...sent('compile_script')];
  assert.equal(sent('compile_script').length, 1);
  assert.equal(scripts.length, 4);
  for (const request of scripts) {
    assert.equal(request.params.source, source);
    assert.equal(request.params.name, 'watch-field');
    assert.equal(request.params.path, undefined, 'the game is sent source, never a path');
  }
  assert.deepEqual(sent('execute_script')[0].params.args, { field: 'health' });
  assert.deepEqual(run.results[0].params, { path: 'watch-field', args: { field: 'health' } },
    'the record shows the step as written, not the whole source');
  assert.ok(!('compileOnly' in sent('compile_script')[0].params), 'the flag never reaches the mod');
});

test('an unload_script step takes path as the tool does: a library name, a .cs name, a catalog name, an absolute path or a loaded script\'s name', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const dir = await tempDir(t);
  const probe = path.join(dir, 'Probe.cs');
  await writeFile(probe, 'public static class Probe {}', 'utf-8');
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'unload_script', params: { path: 'watch-field' } },
      { command: 'unload_script', params: { path: 'watch-field.cs' } },
      { command: 'unload_script', params: { path: 'Watch Field' } },
      { command: 'unload_script', params: { path: probe } },
      { command: 'unload_script', params: { path: 'lifecycle-inline' } },
    ],
    cleanup: [{ command: 'unload_script', params: { path: path.join(CSHARP_SCRIPTS_DIR, 'watch-field.cs') } }],
  });

  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: scriptPath } } });
  const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
  assert.equal(payload.passed, true, JSON.stringify(payload));
  assert.deepEqual(sent('unload_script').map((r) => r.params), [
    { name: 'watch-field' }, { name: 'watch-field' }, { name: 'watch-field' }, { name: 'Probe' }, { name: 'lifecycle-inline' }, { name: 'watch-field' },
  ]);
});

test('an unload_script step naming name is refused, in steps and cleanup steps alike', async (t) => {
  for (const [script, words] of [
    [{ steps: [{ command: 'ping' }, { command: 'unload_script', params: { name: 'watch-field' } }] }, /step 2: unload_script has no argument "name"; its arguments are path/],
    [{ steps: [{ command: 'ping' }], cleanup: [{ command: 'unload_script', params: { name: 'watch-field' } }] }, /cleanup step 1: unload_script has no argument "name"; its arguments are path/],
  ]) {
    startRecording();
    const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: await writeScript(t, script) } } });
    const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
    assert.equal(payload.passed, false);
    assert.match(payload.error, words);
    assert.equal(requests.length, 0);
  }
});

test('a step reaches the mod the way the tool does, with the flag stripped and the record as written', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'swap_bro', params: { broName: 'Rambro', nextSpawn: true } },
      { command: 'swap_bro', params: { broName: 'Bronobi', ignoreUnlocks: true, nextSpawn: false } },
      { command: 'execute_script', params: { source: 'class X {}', name: 'inline', compileOnly: '{{check}}' } },
    ],
    args: { check: { default: true } },
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.passed, true, JSON.stringify(run));

  assert.deepEqual(sent('set_bro').map((r) => r.params), [{ broName: 'Rambro' }]);
  assert.deepEqual(sent('swap_bro').map((r) => r.params), [{ broName: 'Bronobi', ignoreUnlocks: true }]);
  assert.deepEqual(sent('compile_script').map((r) => r.params), [{ source: 'class X {}', name: 'inline' }]);
  assert.equal(sent('execute_script').length, 0);

  assert.deepEqual(run.results.map((r) => r.command), ['swap_bro', 'swap_bro', 'execute_script']);
  assert.deepEqual(run.results[0].params, { broName: 'Rambro', nextSpawn: true });
});

test('a refused step fails the script before any command is sent', async (t) => {
  for (const [step, words] of [
    [{ command: 'swap_bro', params: { broName: 'Rambro', nextSpawn: true, ignoreUnlocks: true } }, /nextSpawn cannot take ignoreUnlocks/],
    [{ command: 'execute_script', params: { path: 'watch-field', compileOnly: true, args: { a: 1 } } }, /compileOnly cannot take args/],
    [{ command: 'read_log', params: { onlyNew: true } }, /implemented by the MCP server/],
    [{ command: 'take_screenshot', params: { backdrop: true, highlight: '/Player' } }, /backdrop cannot take highlight/],
    [{ command: 'take_screenshot', params: { backdrop: 'pink' } }, /backdrop must be true, false or a color as #RRGGBB/],
  ]) {
    startRecording();
    const run = await runTestScript(await writeScript(t, { steps: [{ command: 'ping' }, step] }), client);
    assert.equal(run.passed, false, step.command);
    assert.match(run.error, words);
    assert.equal(requests.length, 0, `${step.command} let a command through`);
  }
});

test('an image step with no runnable ffmpeg is refused before any command is sent, as an encoder problem rather than an invalid script', async (t) => {
  const saved = process.env.UNITY_INSPECTOR_FFMPEG;
  t.after(() => {
    if (saved === undefined) delete process.env.UNITY_INSPECTOR_FFMPEG;
    else process.env.UNITY_INSPECTOR_FFMPEG = saved;
  });
  process.env.UNITY_INSPECTOR_FFMPEG = path.join(await tempDir(t), 'no-such-ffmpeg');
  startRecording();
  const run = await runTestScript(await writeScript(t, { steps: [{ command: 'take_screenshot', image: { crop: [0, 0, 8, 8] } }] }), client);
  assert.equal(run.refused, true);
  assert.match(run.error, /^Nothing was run, since the image cannot be cut: step 1: the configured ffmpeg, UNITY_INSPECTOR_FFMPEG \(.*no-such-ffmpeg\), is not runnable \(no such program\)/);
  assert.doesNotMatch(run.error, /game-side commands|Invalid script/);
  assert.equal(requests.length, 0);
});

test('a library script that does not exist fails the script before any command is sent', async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'ping' },
      { command: 'execute_script', params: { path: 'no-such-script' } },
    ],
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.passed, false);
  assert.match(run.error, /step 2: params\.path "no-such-script"/);
  assert.equal(requests.length, 0);
});

test('an include line in an execute_code or execute_script step\'s source is sent as the class it names, the record as written', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const declarations = 'public class Probe\n{\n    public static int Run() { return 1; }\n    // #include PlainBackdrop\n    // #include SceneCrop\n}\n';
  const script = 'public static class Inline\n{\n    public static void Main() { }\n    // #include LiveClaim\n}\n';
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'execute_code', params: { code: declarations } },
      { command: 'execute_code', params: { code: 'return Probe.Run();' } },
      { command: 'execute_script', params: { source: script, name: 'inline', compileOnly: true } },
    ],
    cleanup: [{ command: 'execute_script', params: { source: script, name: 'inline' } }],
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.passed, true, JSON.stringify(run));

  const head = 'public class Probe\n{\n    public static int Run() { return 1; }\n';
  const included = `public static class Inline\n{\n    public static void Main() { }\n${classSource('LiveClaim')}\n}\n`;
  assert.deepEqual(sent('execute_code').map((r) => r.params.code), [
    `${head}${classSource('PlainBackdrop')}\n${classSource('SceneCrop')}\n}\n`,
    'return Probe.Run();',
  ]);
  assert.deepEqual(sent('compile_script').map((r) => r.params), [{ source: included, name: 'inline' }]);
  assert.deepEqual(sent('execute_script').map((r) => r.params), [{ source: included, name: 'inline' }], 'a cleanup step is expanded too');
  assert.deepEqual(run.results[0].params, { code: declarations }, 'the record shows the step as written, not the classes');
  assert.deepEqual(run.cleanup[0].params, { source: script, name: 'inline' });
});

test('a step source with no whole include line is sent unchanged', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const code = 'var crop = "// #include SceneCrop";\nreturn crop; // #include SceneCrop\n';
  const source = 'public static class Plain\n{\n    public static void Main() { }\n}\n';
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'execute_code', params: { code } },
      { command: 'execute_script', params: { source, name: 'plain' } },
    ],
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.deepEqual(sent('execute_code').map((r) => r.params), [{ code }]);
  assert.deepEqual(sent('execute_script').map((r) => r.params), [{ source, name: 'plain' }]);
});

test('a bad include line in a step source fails the script before any command is sent, in the include rule\'s words', async (t) => {
  const tail = (lines) => `public class Probe\n{\n    public static int Run() { return 1; }\n${lines}}\n`;
  for (const [script, words] of [
    [{ steps: [{ command: 'ping' }, { command: 'execute_code', params: { code: tail('    // #include Backdrop\n') } }] },
      'step 2: The script includes "Backdrop", which is not one of PlainBackdrop, SceneCrop, LiveClaim, LevelSeed'],
    [{ steps: [{ command: 'execute_script', params: { source: tail('    // #include LiveClaim\n    // #include LiveClaim\n'), name: 'probe' } }] },
      'step 1: The script has more than one "// #include LiveClaim" line'],
    [{ steps: [{ command: 'ping' }], cleanup: [{ command: 'execute_code', params: { code: `${tail('    // #include LiveClaim\n')}return Probe.Run();\n` } }] },
      'cleanup step 1: The script has code after its "// #include LiveClaim" line: the include lines must close its class'],
    [{ steps: [{ command: 'execute_code', params: { code: tail('    // #include SceneCrop\n    public static int Later;\n') } }] },
      'step 1: The script has code after its "// #include SceneCrop" line: the include lines must close its class'],
  ]) {
    startRecording();
    const run = await runTestScript(await writeScript(t, script), client);
    assert.equal(run.passed, false);
    assert.ok(run.error.includes(words), run.error);
    assert.equal(requests.length, 0);
  }
});

test('until re-sends the step every interval until its expect holds', async (t) => {
  startRecording();
  let polls = 0;
  answer = (request, socket) => {
    if (request.method !== 'execute_code') return reply(socket, request.id, { success: true });
    polls++;
    reply(socket, request.id, { success: true, resultSet: true, result: polls >= 4 ? 'done' : 'running' });
  };
  const scriptPath = await writeScript(t, {
    steps: [
      {
        command: 'execute_code',
        params: { code: 'return Phase;' },
        until: { timeout: 30, interval: 2 },
        expect: { contains: ['done'] },
      },
      { command: 'ping' },
    ],
  });

  const clock = fakeClock();
  const run = await runTestScript(scriptPath, client, { sleep: clock.sleep, now: clock.now });

  assert.equal(run.passed, true, JSON.stringify(run.results));
  assert.equal(sent('execute_code').length, 4);
  assert.deepEqual(clock.sleeps, [2000, 2000, 2000]);
  assert.equal(run.results[0].attempts, 4);
  assert.equal(run.results[0].duration, 6000, 'the record\'s duration covers every attempt');
  assert.equal(run.completedSteps, 2);
});

test('until gives up at its timeout, attempting once more at the deadline, and fails on the last attempt', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: 'running' });
  const scriptPath = await writeScript(t, {
    steps: [
      { command: 'execute_code', params: { code: 'return Phase;' }, until: { timeout: 5, interval: 2 }, expect: { contains: ['done'] } },
      { command: 'ping' },
    ],
  });

  const clock = fakeClock();
  const run = await runTestScript(scriptPath, client, { sleep: clock.sleep, now: clock.now });

  assert.equal(run.passed, false);
  assert.deepEqual(clock.sleeps, [2000, 2000, 1000]);
  assert.equal(run.results[0].attempts, 4);
  assert.equal(run.results[0].duration, 5000);
  assert.equal(run.results[0].success, false);
  assert.match(run.results[0].error, /expected result to contain "done"/);
  assert.equal(run.completedSteps, 1, 'a step that never met its expect stops the run');
  assert.equal(sent('ping').length, 0);
});

test('until defaults to a one-second interval', async (t) => {
  startRecording();
  let polls = 0;
  answer = (request, socket) => {
    polls++;
    reply(socket, request.id, { success: true, resultSet: true, result: polls >= 3 ? 'done' : 'running' });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' }, until: { timeout: 10 }, expect: { contains: ['done'] } }],
  });

  const clock = fakeClock();
  const run = await runTestScript(scriptPath, client, { sleep: clock.sleep, now: clock.now });
  assert.equal(run.passed, true);
  assert.deepEqual(clock.sleeps, [1000, 1000]);
});

test('until stops polling a game that went away', async (t) => {
  startRecording();
  answer = (request, socket) => socket.destroy();
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' }, until: { timeout: 60 }, expect: { contains: ['done'] } }],
  });

  const clock = fakeClock();
  const run = await runTestScript(scriptPath, client, { sleep: clock.sleep, now: clock.now, isRunning: async () => false });
  assert.equal(run.results[0].attempts, 1);
  assert.match(run.results[0].commandError, /game likely crashed/);
  assert.equal(run.passed, false);
});

test('cleanup runs after a failed step and every cleanup step runs even when one fails', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code') return reply(socket, request.id, { success: false, error: 'CS1002' });
    if (request.method === 'unload_script') return fail(socket, request.id, 'no such script');
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' } }, { command: 'ping' }],
    cleanup: [
      { command: 'unload_script', params: { path: 'a' } },
      { command: 'set_game_speed', params: { speed: 1 } },
    ],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => true });
  assert.equal(run.completedSteps, 1);
  assert.equal(sent('ping').length, 0);
  assert.equal(run.cleanup.length, 2, 'a failed cleanup step does not stop the rest');
  assert.equal(run.cleanup[0].success, false);
  assert.equal(run.cleanup[0].error, 'no such script');
  assert.equal(run.cleanup[1].success, true);
  assert.equal(sent('set_game_speed').length, 1);
  assert.equal(run.passed, false);
});

test('cleanup runs after a step whose command threw while the game is still up', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'go_to_level') return fail(socket, request.id, 'Main thread timeout');
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'go_to_level', params: { levelIndex: 0 } }],
    cleanup: [{ command: 'unload_script', params: { path: 'runner' } }],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => true });
  assert.equal(run.results[0].error, 'Main thread timeout');
  assert.equal(run.cleanup.length, 1);
  assert.equal(run.cleanup[0].success, true);
  assert.equal(run.cleanupSkipped, undefined);
  assert.equal(run.passed, false, 'a passing cleanup does not rescue a failed step');
});

test('cleanup is skipped when the game died under a step', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code') return socket.destroy();
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'crash()' } }, { command: 'ping' }],
    cleanup: [{ command: 'unload_script', params: { path: 'runner' } }],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => false });
  assert.match(run.results[0].error, /game likely crashed/);
  assert.deepEqual(run.cleanup, []);
  assert.match(run.cleanupSkipped, /The game is gone/);
  assert.equal(sent('unload_script').length, 0);
  assert.equal(run.passed, false);
});

test('a crash-like error with the game still running does not skip cleanup', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code') return socket.destroy();
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' } }],
    cleanup: [{ command: 'unload_script', params: { path: 'runner' } }],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => true });
  assert.equal(run.cleanup.length, 1);
  assert.equal(run.cleanup[0].success, true);
});

test('cleanup stops once the game dies under a cleanup step', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'unload_script') return socket.destroy();
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'ping' }],
    cleanup: [
      { command: 'unload_script', params: { path: 'a' } },
      { command: 'set_game_speed', params: { speed: 1 } },
    ],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => false });
  assert.equal(run.cleanup.length, 1);
  assert.match(run.cleanupSkipped, /1 cleanup step\(s\) did not run/);
  assert.equal(run.passed, false);
});

const SEED_STEPS = [
  { command: 'execute_code', params: { code: '// #include LevelSeed\n' } },
  { command: 'execute_code', params: { code: 'LevelSeed.Set(777);' } },
];
const unhooks = () => requests.filter((r) => r.method === 'execute_code' && r.params.code === LEVEL_SEED_UNHOOK_CODE);

test('a run naming LevelSeed turns its level seeding off after its cleanup, whether its steps passed or failed', async (t) => {
  assert.ok(LEVEL_SEED_UNHOOK_CODE.includes(`GetData("${LEVEL_SEED_RESIDENT_SLOT}") as object[]`) && LEVEL_SEED_UNHOOK_CODE.includes('.GetMethod("Deactivate").Invoke(null, null)'));
  assert.doesNotMatch(LEVEL_SEED_UNHOOK_CODE, /Unpatch/, 'the run\'s end turns the seeding off and leaves the patches in');
  for (const failing of [false, true]) {
    startRecording();
    answer = (request, socket) => {
      if (failing && request.method === 'go_to_level') return fail(socket, request.id, 'Main thread timeout');
      reply(socket, request.id, { success: true });
    };
    t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
    const scriptPath = await writeScript(t, {
      steps: [...SEED_STEPS, { command: 'go_to_level', params: { levelIndex: 0 } }, { command: 'ping' }],
      cleanup: [{ command: 'list_campaigns' }],
    });

    const run = await runTestScript(scriptPath, client, { isRunning: async () => true });
    assert.equal(run.passed, !failing, JSON.stringify(run));
    assert.equal(unhooks().length, 1);
    assert.deepEqual(requests.slice(-2).map((r) => r.method), ['list_campaigns', 'execute_code'], 'the hook goes after the cleanup');
    assert.equal(requests.at(-1).params.code, LEVEL_SEED_UNHOOK_CODE);
    assert.equal(run.levelSeedHook, undefined);
  }
});

const seedLine = (r) => (r.method !== 'execute_code' ? r.method
  : r.params.code === HOLD_CODE ? 'hold' : r.params.code === LEVEL_SEED_SLICE_CODE ? 'slice' : r.params.code === LEVEL_SEED_UNHOOK_CODE ? 'unhook' : 'execute_code');

test('a run naming LevelSeed holds the run-start state before its first step; a run never naming it sends no hold', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const run = await runTestScript(await writeScript(t, {
    steps: [{ command: 'ping' }, ...SEED_STEPS, { command: 'go_to_level', params: { levelIndex: 0 } }],
    cleanup: [{ command: 'list_campaigns' }],
  }), client, { isRunning: async () => true });
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.deepEqual(requests.map(seedLine), ['hold', 'slice', 'ping', 'execute_code', 'execute_code', 'go_to_level', 'list_campaigns', 'unhook']);

  startRecording();
  const plain = await runTestScript(await writeScript(t, { steps: [{ command: 'ping' }], cleanup: [{ command: 'list_campaigns' }] }), client, { isRunning: async () => true });
  assert.equal(plain.passed, true);
  assert.deepEqual(requests.map(seedLine), ['ping', 'list_campaigns']);
});

test('a hold that fails runs no step, then runs the cleanup and removes the hook', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code' && request.params.code === HOLD_CODE) return reply(socket, request.id, { success: false, error: 'CS0117: no selGridInt' });
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  const run = await runTestScript(await writeScript(t, { steps: [{ command: 'ping' }, ...SEED_STEPS], cleanup: [{ command: 'list_campaigns' }] }), client, { isRunning: async () => true });
  assert.equal(run.passed, false);
  assert.equal(run.error, 'No step was run, since the level seed could not hold the game\'s state at the run\'s start: CS0117: no selGridInt');
  assert.equal(run.completedSteps, 0);
  assert.deepEqual(requests.map(seedLine), ['hold', 'list_campaigns', 'unhook']);
});

// The mod runs one command at a time on its main thread, whichever connection sent it; a closed connection's execute_code runs only with runToEnd
// Lockstep ends once its owner's connection closes, and a busy command holds the main thread for its ms
function modeledMod({ busy = () => 0 } = {}) {
  const mod = { scripts: new Set(), held: false, seeded: false, gate: false, owner: null, unloadedBy: [], ran: [] };
  let mainThread = Promise.resolve();
  const watched = new Set();
  const closed = new Set();
  const names = (code) => [...code.matchAll(/ScriptManager\.UnloadScript\(("(?:[^"\\]|\\.)*")\)/g)].map((match) => JSON.parse(match[1]));
  const run = (request, socket) => {
    const { method, params = {} } = request;
    mod.ran.push(request);
    if (method === 'execute_script') mod.scripts.add(params.name);
    if (method === 'unload_script') {
      if (!mod.scripts.delete(params.name)) return { success: false, error: `Script not found: ${params.name}` };
      mod.unloadedBy.push(`step ${params.name}`);
    }
    if (method === 'lockstep') {
      if (params.action === 'begin') mod.owner = socket;
      if (params.action === 'end' || params.action === 'run') mod.owner = null;
      return { success: true, frame: 1 };
    }
    if (method !== 'execute_code') return { success: true };
    const { code } = params;
    if (code === LEVEL_SEED_SLICE_CODE) return { success: true, resultSet: true, result: JSON.stringify({ done: true, stage: 'done', progress: 1 }) };
    if (code === HOLD_CODE) mod.held = true;
    if (code.includes('LevelSeed.Set(')) mod.seeded = true;
    if (code === opaqueOrderHoldCode()) mod.gate = true;
    for (const name of names(code)) {
      if (mod.scripts.delete(name)) mod.unloadedBy.push(`teardown ${name}`);
    }
    if (code.includes(OPAQUE_ORDER_LET_CODE)) mod.gate = false;
    if (code.includes(LEVEL_SEED_UNHOOK_CODE)) {
      mod.held = false;
      mod.seeded = false;
    }
    return { success: true, resultSet: true, result: names(code).length > 0 || code.includes('left.ToArray()') ? '' : null };
  };
  mod.answer = (request, socket) => {
    if (!watched.has(socket)) {
      watched.add(socket);
      socket.on('close', () => {
        closed.add(socket);
        mainThread = mainThread.then(() => { if (mod.owner === socket) mod.owner = null; });
      });
    }
    mainThread = mainThread.then(async () => {
      const ms = busy(request);
      if (ms > 0) await new Promise((resolve) => { setTimeout(resolve, ms); });
      if (request.method === 'execute_code' && closed.has(socket) && request.params?.runToEnd !== true) return;
      const result = run(request, socket);
      if (!socket.destroyed) reply(socket, request.id, result);
    });
  };
  mod.answer.ownsSlices = true;
  mod.state = () => ({ scripts: [...mod.scripts], held: mod.held, seeded: mod.seeded, gate: mod.gate });
  return mod;
}

const CLEAN = { scripts: [], held: false, seeded: false, gate: false };

async function stopMidRun(t, mod, script, { at, warns = false }) {
  startRecording();
  answer = mod.answer;
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  const scriptPath = await writeScript(t, script);
  const running = cancelAtEnd(t, (signal) => handleToolCall({ params: { name: 'run_test_script', arguments: { script: scriptPath } } }, { signal }));
  await until(() => requests.some(at), t, running);
  const logged = [];
  const quiet = t.mock.method(console, 'error', (...parts) => { logged.push(parts.join(' ')); });
  let atExit = null;
  await shutdownServer('SIGTERM', { exit: () => { atExit = { state: mod.state(), sent: requests.length }; } });
  quiet.mock.restore();
  const response = await running;
  assert.equal(requests.length, atExit.sent, 'the run sent nothing once the teardown began');
  assert.equal(logged.some((line) => /^The (capture teardown|teardown of test script)/.test(line)), warns, logged.join('\n'));
  return { atExit, response, scriptPath, logged };
}

const SCRIPT_A = { command: 'execute_script', params: { path: 'watch-field', args: { field: 'health' } } };

test('a server stopped during a step takes the run\'s loaded scripts and its level seeding out of the game, and the run stands down', { timeout: 20000 }, async (t) => {
  const mod = modeledMod({ busy: (request) => (request.method === 'game_state' ? 400 : 0) });
  const { atExit, response } = await stopMidRun(t, mod, {
    steps: [SCRIPT_A, ...SEED_STEPS, { command: 'game_state' }, { command: 'ping' }],
    cleanup: [{ command: 'unload_script', params: { path: 'watch-field' } }],
  }, { at: (request) => request.method === 'game_state' });
  assert.deepEqual(atExit.state, CLEAN, 'the script unloaded and the seeding out before the exit');
  assert.deepEqual(mod.unloadedBy, ['teardown watch-field']);
  assert.equal(mod.ran.filter((request) => request.method === 'ping').length, 0);
  assert.match(response.content.map((c) => c.text).join('\n'), /shut down mid-run/);
});

test('a server stopped during a held run\'s step lets the order gate go and unloads its scripts, and lockstep ends with its connection', { timeout: 20000 }, async (t) => {
  const mod = modeledMod({ busy: (request) => (request.method === 'game_state' ? 400 : 0) });
  const { atExit } = await stopMidRun(t, mod, {
    hold: true,
    steps: [SCRIPT_A, { command: 'take_screenshot' }, { command: 'game_state' }, { command: 'take_screenshot' }],
  }, { at: (request) => request.method === 'game_state' });
  assert.deepEqual(atExit.state, CLEAN);
  await until(() => mod.owner === null, t);
});

test('a server stopped during cleanup unloads what the cleanup had not', { timeout: 20000 }, async (t) => {
  const mod = modeledMod({ busy: (request) => (request.method === 'game_state' ? 400 : 0) });
  const { atExit } = await stopMidRun(t, mod, {
    steps: [SCRIPT_A, { command: 'execute_script', params: { path: 'watch-field.cs', args: { field: 'x' } } }, { command: 'execute_script', params: { name: 'second', source: 'public static class Second {}' } }],
    cleanup: [{ command: 'unload_script', params: { path: 'watch-field' } }, { command: 'game_state' }, { command: 'unload_script', params: { path: 'second' } }],
  }, { at: (request) => request.method === 'game_state' });
  assert.deepEqual(atExit.state, CLEAN);
  assert.deepEqual(mod.unloadedBy, ['step watch-field', 'teardown second']);
});

for (const [point, busyOn] of [['hold', (request) => request.params?.code === HOLD_CODE], ['install', (request) => request.params?.code === LEVEL_SEED_SLICE_CODE]]) {
  test(`a server stopped during the level seed's ${point} takes the seeding out after it, and the run sends nothing more`, { timeout: 20000 }, async (t) => {
    const mod = modeledMod({ busy: (request) => (busyOn(request) ? 1200 : 0) });
    const { atExit } = await stopMidRun(t, mod, { steps: [...SEED_STEPS, { command: 'ping' }] }, { at: busyOn });
    assert.deepEqual(atExit.state, CLEAN);
    assert.equal(mod.ran.filter((request) => request.method === 'ping').length, 0);
  });
}

test('a server stopped during a step when new connections get no hello still sends the teardown, over the connection the run greeted at its start', { timeout: 20000 }, async (t) => {
  unityClient.disconnect('the test counts every hello from here');
  let hellos = 0;
  stub.hello = () => (++hellos <= 2 ? 'accept' : 'silent');
  t.after(() => { stub.hello = 'accept'; });
  const mod = modeledMod({ busy: (request) => (request.method === 'game_state' ? 400 : 0) });
  const { atExit } = await stopMidRun(t, mod, {
    steps: [SCRIPT_A, ...SEED_STEPS, { command: 'game_state' }],
  }, { at: (request) => request.method === 'game_state' && hellos === 2 });
  assert.deepEqual(atExit.state, CLEAN, 'the teardown went out on the greeted connection and ran before the exit');
});

test('a run teardown the game has not answered within the budget says it was sent and how to undo it, and the game still runs it', { timeout: 20000 }, async (t) => {
  const busyMs = 16000;
  assert.ok(busyMs > SHUTDOWN_TEARDOWN_BUDGET_MS);
  const mod = modeledMod({ busy: (request) => (request.method === 'game_state' ? busyMs : 0) });
  const { scriptPath, logged } = await stopMidRun(t, mod, {
    hold: true,
    steps: [SCRIPT_A, ...SEED_STEPS, { command: 'take_screenshot' }, { command: 'game_state' }],
  }, { at: (request) => request.method === 'game_state', warns: true });
  assert.deepEqual(logged.filter((line) => /teardown of test script/.test(line)), [
    `The teardown of test script ${scriptPath} was sent but not answered in time. The game runs it once its main thread is free, unless the main thread stays stuck for 60s before then or the code runs past the CPU time the mod allows it; `
    + `then unload_script on a made-up name lists the scripts still loaded: unload any of watch-field; run execute_code with: ${LEVEL_SEED_UNHOOK_CODE}; `
    + `run execute_code with: ${OPAQUE_ORDER_LET_CODE}.`,
  ]);
  await until(() => JSON.stringify(mod.state()) === JSON.stringify(CLEAN), t);
});

test('a LevelSeed call alone, in a cleanup step or a path script, also removes the hook; a run never naming it sends nothing more', async (t) => {
  const dir = await tempDir(t);
  const seeder = path.join(dir, 'Seeder.cs');
  await writeFile(seeder, 'public static class Seeder\n{\n    public static void Main() { LevelSeed.Set(3); }\n}\n', 'utf-8');
  for (const [script, removes] of [
    [{ steps: [{ command: 'execute_code', params: { code: 'LevelSeed.Set(5); return 1;' } }] }, true],
    [{ steps: [{ command: 'ping' }], cleanup: [{ command: 'execute_code', params: { code: 'LevelSeed.Set(5);' } }] }, true],
    [{ steps: [{ command: 'execute_script', params: { path: seeder } }] }, true],
    [{ steps: [{ command: 'execute_code', params: { code: 'return "SeedLevel";' } }, { command: 'ping' }] }, false],
  ]) {
    startRecording();
    answer = (request, socket) => reply(socket, request.id, { success: true });
    const run = await runTestScript(await writeScript(t, script), client, { isRunning: async () => true });
    assert.equal(run.passed, true, JSON.stringify(run));
    assert.equal(unhooks().length, removes ? 1 : 0, JSON.stringify(script));
  }
});

test('a canceled run naming LevelSeed still removes the hook, after its cleanup', { timeout: 20000 }, async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, {
    steps: [...SEED_STEPS, { command: 'ping', wait: 60000 }, { command: 'game_state' }],
    cleanup: [{ command: 'list_campaigns' }],
  });

  const ended = new AbortController();
  const running = cancelAtEnd(t, (signal) => runTestScript(scriptPath, client, { isRunning: async () => true, signal: AbortSignal.any([signal, ended.signal]) }));
  await until(() => sent('ping').length > 0 && client.pending.size === 0, t, running);
  ended.abort();
  const run = await running;
  assert.match(run.canceled, /The run was canceled/);
  assert.equal(sent('game_state').length, 0);
  assert.deepEqual(requests.slice(-2).map((r) => r.method), ['list_campaigns', 'execute_code']);
  assert.equal(unhooks().length, 1);
});

test('a run naming LevelSeed sends nothing to a game that died under it, and says when the removal failed', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'go_to_level') return socket.destroy();
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  let run = await runTestScript(await writeScript(t, {
    steps: [...SEED_STEPS, { command: 'go_to_level', params: { levelIndex: 0 } }],
  }), client, { isRunning: async () => false });
  assert.match(run.results[2].error, /game likely crashed/);
  assert.equal(unhooks().length, 0);
  assert.equal(run.levelSeedHook, undefined);

  for (const refuse of [
    (request, socket) => reply(socket, request.id, { success: false, error: 'CS0246: Harmony not found' }),
    (request, socket) => fail(socket, request.id, 'Main thread timeout'),
  ]) {
    startRecording();
    answer = (request, socket) => {
      if (request.method === 'execute_code' && request.params.code === LEVEL_SEED_UNHOOK_CODE) return refuse(request, socket);
      reply(socket, request.id, { success: true });
    };
    run = await runTestScript(await writeScript(t, { steps: SEED_STEPS }), client, { isRunning: async () => true });
    assert.equal(unhooks().length, 1);
    assert.match(run.levelSeedHook, /^not removed: (CS0246: Harmony not found|Main thread timeout)$/);
    assert.equal(run.passed, true, 'the steps\' verdict stands');
  }
});

const orderLine = (r) => (r.method === 'lockstep' ? r.params.action
  : r.method !== 'execute_code' ? r.method
    : r.params.code === opaqueOrderHoldCode() ? 'order on' : r.params.code === OPAQUE_ORDER_LET_CODE ? 'order off' : 'execute_code');

test('a held run that takes a screenshot ranks its frames from before its first step until just before lockstep ends, whether its steps passed or failed; an unheld run never does', async (t) => {
  assert.ok(opaqueOrderHoldCode().startsWith(classSource('OpaqueOrder')) && opaqueOrderHoldCode().endsWith('\nOpaqueOrder.Hold(true);'));
  assert.equal(OPAQUE_ORDER_LET_CODE, `var resident = System.AppDomain.CurrentDomain.GetData("${OPAQUE_ORDER_RESIDENT_SLOT}") as object[]; `
    + 'if (resident != null) ((System.Type)resident[1]).GetMethod("Hold").Invoke(null, new object[] { false });', 'the let installs nothing');
  for (const failing of [false, true]) {
    startRecording();
    const run = await runTestScript(await writeScript(t, {
      hold: true,
      steps: [{ command: 'ping', ...(failing ? { expect: { contains: ['never there'] } } : {}) }, { command: 'take_screenshot' }],
      cleanup: [{ command: 'list_campaigns' }],
    }), client, { isRunning: async () => true });
    assert.equal(run.passed, !failing, JSON.stringify(run));
    assert.deepEqual(requests.map(orderLine), ['begin', 'order on', 'ping', ...(failing ? [] : ['take_screenshot']), 'order off', 'end', 'list_campaigns']);
    assert.equal(run.heldOrder, undefined);
  }

  startRecording();
  const plain = await runTestScript(await writeScript(t, { steps: [{ command: 'ping' }] }), client, { isRunning: async () => true });
  assert.equal(plain.passed, true);
  assert.deepEqual(requests.map(orderLine), ['ping']);
});

test('a held until step keeps trying to its timeout\'s frames however long the game takes to advance them', async (t) => {
  const kept = answer;
  t.after(() => { answer = kept; });
  let states = 0;
  answer = (request, socket) => reply(socket, request.id, request.method === 'game_state' ? { attempt: ++states === 4 ? 'ready' : 'not yet' } : { success: true, frame: 1 });
  startRecording();
  let clock = 0;
  const run = await runTestScript(await writeScript(t, {
    hold: true,
    steps: [{ command: 'game_state', expect: { contains: ['"ready"'] }, until: { timeout: 2, interval: 0.5 } }],
  }), client, { isRunning: async () => true, now: () => (clock += 30000) });
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.equal(run.results[0].attempts, 4);
  const lines = requests.map(orderLine);
  assert.deepEqual(lines.filter((line, i) => line !== 'advance' || lines[i - 1] !== 'advance'), ['begin', 'game_state', 'advance', 'game_state', 'advance', 'game_state', 'advance', 'game_state', 'end']);
  assert.equal(requests.filter((r) => r.params?.action === 'advance').reduce((sum, r) => sum + r.params.frames, 0), 45, 'each interval advanced its 15 frames');
});

test('a held run whose steps take no image sends no order gate commands, a screenshot in its cleanup, which runs after the hold, included', async (t) => {
  startRecording();
  const plain = await runTestScript(await writeScript(t, { hold: true, steps: [{ command: 'ping' }, { command: 'game_state' }], cleanup: [{ command: 'list_campaigns' }] }), client, { isRunning: async () => true });
  assert.equal(plain.passed, true, JSON.stringify(plain));
  assert.deepEqual(requests.map(orderLine), ['begin', 'ping', 'game_state', 'end', 'list_campaigns']);

  startRecording();
  const cleaning = await runTestScript(await writeScript(t, { hold: true, steps: [{ command: 'ping' }], cleanup: [{ command: 'take_screenshot' }] }), client, { isRunning: async () => true });
  assert.equal(cleaning.passed, true, JSON.stringify(cleaning));
  assert.deepEqual(requests.map(orderLine), ['begin', 'ping', 'end', 'take_screenshot']);
});

test('a held run whose order gate does not open runs no step, then closes the gate and ends lockstep before its cleanup', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code' && request.params.code === opaqueOrderHoldCode()) return reply(socket, request.id, { success: false, error: 'CS0246: Camera not found' });
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  const run = await runTestScript(await writeScript(t, { hold: true, steps: [{ command: 'take_screenshot' }], cleanup: [{ command: 'list_campaigns' }] }), client, { isRunning: async () => true });
  assert.equal(run.passed, false);
  assert.equal(run.error, 'No step was run, since the held frames could not be given one draw order: CS0246: Camera not found');
  assert.deepEqual(requests.map(orderLine), ['begin', 'order on', 'order off', 'end', 'list_campaigns']);
});

test('a canceled held run closes the order gate before lockstep ends', { timeout: 20000 }, async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, { hold: true, steps: [{ command: 'ping' }, { command: 'take_screenshot' }], cleanup: [{ command: 'list_campaigns' }] });
  const ended = new AbortController();
  let release = null;
  answer = (request, socket) => {
    if (request.method === 'ping') {
      release = () => reply(socket, request.id, { success: true });
      ended.abort();
      return;
    }
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  const running = cancelAtEnd(t, (signal) => client.runCall(AbortSignal.any([signal, ended.signal]),
    () => runTestScript(scriptPath, client, { isRunning: async () => true, signal: AbortSignal.any([signal, ended.signal]) })));
  const run = await running;
  release?.();
  assert.match(run.canceled, /The run was canceled/);
  assert.deepEqual(requests.map(orderLine), ['begin', 'order on', 'ping', 'order off', 'end', 'list_campaigns']);
});

test('a held run sends nothing to a game that died under it, and says when the order gate did not close', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'go_to_level') return socket.destroy();
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  let run = await runTestScript(await writeScript(t, { hold: true, steps: [{ command: 'go_to_level', params: { levelIndex: 0 } }, { command: 'take_screenshot' }] }), client, { isRunning: async () => false });
  assert.match(run.results[0].error, /game likely crashed/);
  assert.deepEqual(requests.map(orderLine), ['begin', 'order on', 'go_to_level']);
  assert.equal(run.heldOrder, undefined);

  for (const refuse of [
    (request, socket) => reply(socket, request.id, { success: false, error: 'CS0103: resident not found' }),
    (request, socket) => fail(socket, request.id, 'Main thread timeout'),
  ]) {
    startRecording();
    answer = (request, socket) => {
      if (request.method === 'execute_code' && request.params.code === OPAQUE_ORDER_LET_CODE) return refuse(request, socket);
      reply(socket, request.id, { success: true });
    };
    run = await runTestScript(await writeScript(t, { hold: true, steps: [{ command: 'ping' }, { command: 'take_screenshot' }] }), client, { isRunning: async () => true });
    assert.deepEqual(requests.map(orderLine), ['begin', 'order on', 'ping', 'take_screenshot', 'order off', 'end'], 'lockstep still ends');
    assert.match(run.heldOrder, /^not let go: (CS0103: resident not found|Main thread timeout)$/);
    assert.equal(run.passed, true, 'the steps\' verdict stands');
  }
});

test('placeholders are filled from args and declared defaults, nested params included, keeping types', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const scriptPath = await writeScript(t, {
    args: {
      campaign: { default: 1, description: 'campaign index' },
      level: { default: 0 },
      bro: { description: 'bro to swap to' },
    },
    steps: [
      { command: 'go_to_level', params: { campaignIndex: '{{campaign}}', levelIndex: '{{level}}' } },
      {
        command: 'execute_script',
        params: { path: 'watch-field', args: { label: 'level {{campaign}}-{{level}} as {{bro}}', nested: ['{{bro}}', { deep: '{{level}}' }] } },
      },
    ],
    cleanup: [{ command: 'swap_bro', params: { broName: '{{bro}}' } }],
  });

  const run = await runTestScript(scriptPath, client, { args: { level: 3, bro: 'Rambro' }, isRunning: async () => true });
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.deepEqual(sent('go_to_level')[0].params, { campaignIndex: 1, levelIndex: 3 });
  assert.deepEqual(sent('execute_script')[0].params.args, {
    label: 'level 1-3 as Rambro',
    nested: ['Rambro', { deep: 3 }],
  });
  assert.deepEqual(sent('swap_bro')[0].params, { broName: 'Rambro' });
  assert.deepEqual(run.args, { campaign: 1, level: 3, bro: 'Rambro' });
});

test('a placeholder with no value is a validation error naming it', async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, {
    args: { bro: { description: 'no default' } },
    steps: [{ command: 'swap_bro', params: { broName: '{{bro}}', extra: { deeper: 'x {{missing}}' } } }],
    cleanup: [{ command: 'ping', params: { tag: '{{other}}' } }],
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.passed, false);
  assert.match(run.error, /step 1: no value for \{\{bro\}\}/);
  assert.match(run.error, /step 1: no value for \{\{missing\}\}/);
  assert.match(run.error, /cleanup step 1: no value for \{\{other\}\}/);
  assert.equal(requests.length, 0);
});

test('a given arg neither declared nor named by a placeholder is refused before anything is sent', async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, {
    args: { bro: { default: 'Rambro' } },
    steps: [{ command: 'swap_bro', params: { broName: '{{bro}}', playerNum: '{{slot}}' } }],
    cleanup: [{ command: 'swap_bro', params: { broName: '{{after}}' } }],
  });

  const run = await runTestScript(scriptPath, client, { args: { customBor: 'Cobro', slot: 0, after: 'Rambro' } });
  assert.equal(run.passed, false);
  assert.match(run.error, /unknown arg "customBor" \(allowed: bro, slot, after\)/);
  assert.equal(requests.length, 0);

  const bare = await writeScript(t, { steps: [{ command: 'ping' }] });
  const refused = await runTestScript(bare, client, { args: { anything: 1 } });
  assert.match(refused.error, /unknown arg "anything" \(allowed: none\)/);
  assert.equal(requests.length, 0);
});

test('an undeclared placeholder can be filled from args, in a step and in a cleanup step', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'swap_bro', params: { broName: '{{bro}}' } }],
    cleanup: [{ command: 'swap_bro', params: { broName: '{{after}}', nextSpawn: true } }],
  });

  const run = await runTestScript(scriptPath, client, { args: { bro: 'Cobro', after: 'Rambro' } });
  assert.equal(run.passed, true, JSON.stringify(run));
  assert.equal(sent('swap_bro')[0].params.broName, 'Cobro');
  assert.equal(sent('set_bro')[0].params.broName, 'Rambro');
});

test('a report step lifts its JSON string into the reply, and its passed counts', async (t) => {
  startRecording();
  const report = { scenario: 'level-run', passed: false, checks: [{ name: 'reachedExit', passed: false }] };
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: JSON.stringify(report) });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'return Run.ReportJson;' }, report: true }],
  });

  const run = await runTestScript(scriptPath, client);
  assert.deepEqual(run.report, report);
  assert.equal(run.results[0].success, true);
  assert.equal(run.results[0].reportLifted, true);
  assert.equal(run.results[0].result, undefined, 'the report is not carried twice');
  assert.equal(run.passed, false, 'a report saying passed: false fails the run');
});

test('a report object is lifted as is, and a report without passed leaves the verdict to the steps', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: { joined: true } });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' }, report: true }],
  });

  const run = await runTestScript(scriptPath, client);
  assert.deepEqual(run.report, { joined: true });
  assert.equal(run.passed, true);
});

test('two report steps give an array of reports, each counting toward the verdict', async (t) => {
  startRecording();
  let n = 0;
  answer = (request, socket) => {
    n++;
    reply(socket, request.id, { success: true, resultSet: true, result: JSON.stringify({ n, passed: true }) });
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'a' }, report: true }],
    cleanup: [{ command: 'execute_code', params: { code: 'b' }, report: true }],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => true });
  assert.deepEqual(run.report, [{ n: 1, passed: true }, { n: 2, passed: true }]);
  assert.equal(run.passed, true);
});

test('a report that does not parse fails its step, saying so', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: '{not json' });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' }, report: true }, { command: 'ping' }],
  });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.results[0].success, false);
  assert.match(run.results[0].error, /report: the step's result is not JSON/);
  assert.equal(run.report, undefined);
  assert.equal(run.completedSteps, 1);
  assert.equal(run.passed, false);
});

test('a report that parses to something other than an object fails its step', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: '42' });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'x' }, report: true }],
  });

  const run = await runTestScript(scriptPath, client);
  assert.match(run.results[0].error, /not a JSON object/);
  assert.equal(run.passed, false);
});

test('passed needs every step and every cleanup step to pass', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'set_game_speed') return reply(socket, request.id, { success: false, error: 'bad speed' });
    reply(socket, request.id, { success: true });
  };

  const allGood = await writeScript(t, {
    steps: [{ command: 'ping' }, { command: 'ping' }],
    cleanup: [{ command: 'ping' }],
  });
  const good = await runTestScript(allGood, client, { isRunning: async () => true });
  assert.equal(good.passed, true);

  const badCleanup = await writeScript(t, {
    steps: [{ command: 'ping' }],
    cleanup: [{ command: 'set_game_speed', params: { speed: 0 } }],
  });
  const bad = await runTestScript(badCleanup, client, { isRunning: async () => true });
  assert.equal(bad.failedSteps, 0);
  assert.equal(bad.passed, false, 'a failed cleanup step fails the run');

  const expectedFailure = await writeScript(t, {
    steps: [{ command: 'set_game_speed', params: { speed: 0 }, expect: { success: false } }],
  });
  const expected = await runTestScript(expectedFailure, client);
  assert.equal(expected.passed, true, 'a step that fails as expected passes');
});

test('continueOnFailure runs past an unmet expectation and a thrown command, listing each failure', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code') return reply(socket, request.id, { success: true, resultSet: true, result: 'running' });
    if (request.method === 'go_to_level') return fail(socket, request.id, 'Main thread timeout\nat MainThreadDispatcher');
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    continueOnFailure: true,
    steps: [
      { command: 'execute_code', params: { code: 'x' }, expect: { contains: ['done', 'ready'] } },
      { command: 'go_to_level', params: { levelIndex: 0 } },
      { command: 'ping' },
    ],
    cleanup: [{ command: 'unload_script', params: { path: 'runner' } }],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => true });
  assert.equal(run.completedSteps, 3, 'results carry every step');
  assert.equal(run.results.length, 3);
  assert.equal(run.failedSteps, 2);
  assert.equal(sent('ping').length, 1);
  assert.equal(run.cleanup.length, 1);
  assert.equal(run.passed, false);
  assert.deepEqual(run.failures, [
    { step: 1, command: 'execute_code', error: 'expected result to contain "done"' },
    { step: 2, command: 'go_to_level', error: 'Main thread timeout' },
  ]);
});

test('continueOnFailure stops at a step the game died under, and cleanup is skipped', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'execute_code') return socket.destroy();
    reply(socket, request.id, { success: true });
  };
  const scriptPath = await writeScript(t, {
    continueOnFailure: true,
    steps: [{ command: 'execute_code', params: { code: 'crash()' } }, { command: 'ping' }],
    cleanup: [{ command: 'unload_script', params: { path: 'runner' } }],
  });

  const run = await runTestScript(scriptPath, client, { isRunning: async () => false });
  assert.equal(run.completedSteps, 1);
  assert.equal(sent('ping').length, 0);
  assert.match(run.cleanupSkipped, /The game is gone/);
  assert.equal(run.failures.length, 1);
  assert.match(run.failures[0].error, /game likely crashed/);
  assert.equal(run.passed, false);
});

test('continueOnFailure lists failed cleanup steps too, and is empty on a clean run', async (t) => {
  startRecording();
  answer = (request, socket) => {
    if (request.method === 'unload_script') return fail(socket, request.id, 'no such script');
    reply(socket, request.id, { success: true });
  };
  const failing = await writeScript(t, {
    continueOnFailure: true,
    steps: [{ command: 'ping' }],
    cleanup: [{ command: 'unload_script', params: { path: 'a' } }],
  });
  const run = await runTestScript(failing, client, { isRunning: async () => true });
  assert.deepEqual(run.failures, [{ step: 1, command: 'unload_script', error: 'no such script', cleanup: true }]);
  assert.equal(run.passed, false);

  const clean = await writeScript(t, { continueOnFailure: true, steps: [{ command: 'ping' }] });
  const ok = await runTestScript(clean, client);
  assert.deepEqual(ok.failures, []);
  assert.equal(ok.passed, true);

  const without = await writeScript(t, { steps: [{ command: 'unload_script', params: { path: 'a' } }, { command: 'ping' }] });
  const stopped = await runTestScript(without, client);
  assert.equal(stopped.completedSteps, 1, 'without the flag the run still stops at the first failure');
  assert.equal(stopped.failures, undefined);
});

test('continueOnFailure must be a boolean', async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, { continueOnFailure: 'yes', steps: [{ command: 'ping' }] });
  const run = await runTestScript(scriptPath, client);
  assert.match(run.error, /"continueOnFailure" must be a boolean/);
  assert.equal(requests.length, 0);
});

test('the run carries what the player log gained, also when a step failed', async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const umm = path.join(dir, 'Log.txt');
  const player = path.join(dir, 'Player.log');
  await writeFile(umm, '[Manager] Loading mods.\n');
  await writeFile(player, 'Initialize engine version\n');

  answer = (request, socket) => {
    appendFile(player, '[Swap Bros Mod] [Error] Swap failed\n')
      .then(() => appendFile(umm, '[Swap Bros Mod] [Error] Swap failed\n'))
      .then(() => appendFile(player, 'NullReferenceException: boom\n   at void LevelEventAction.Start()\n \n(Filename:  Line: -1)\n\n'))
      .then(() => fail(socket, request.id, 'step failed'));
  };
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });

  const clock = fakeClock();
  const run = await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm, player }),
    isRunning: async () => true,
    sleep: clock.sleep,
    now: clock.now,
  });
  assert.equal(run.passed, false);
  assert.equal(run.logs.umm, undefined, 'the UMM log is not read beside a readable player log');
  assert.equal(run.logs.player.fromByte, 'Initialize engine version\n'.length);
  assert.deepEqual(clock.sleeps, [], 'the player log needs no wait for UMM\'s buffer');
  assert.equal(run.logs.summary.errors, 2);
  const sources = run.logs.bySource.map((s) => s.source).sort();
  assert.deepEqual(sources, ['Swap Bros Mod', 'Unity']);
  const unity = run.logs.bySource.find((s) => s.source === 'Unity');
  assert.equal(unity.origin, 'Broforce');
  assert.equal(unity.groups[0].message, 'NullReferenceException: boom');
});

test("a mod exception's unindented detail and inner-exception lines in the player log stay with its frames", async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const player = path.join(dir, 'Player.log');
  await writeFile(player, '');
  answer = (request, socket) => {
    appendFile(player, [
      '[BroMakerLib][01:29:06] <color=red><b>[Exception]</b></color> <color=red>System.ArgumentNullException: Argument cannot be null.',
      'Parameter name: cutscene',
      '  at BroMakerLib.Cutscenes.CustomCutsceneController.LoadHeroCutscene (BroMakerLib.Cutscenes.CustomIntroCutscene cutscene, Single delay, Boolean setFinishCampaignAfterCutscene) [0x00000] in <filename unknown>:0 ',
      '  at BroMakerLib.Player_SpawnHero_Patch.Postfix (.Player __instance) [0x00000] in <filename unknown>:0 </color>',
      "[Unity Inspector Mod] Script compiler failure in 'shapes-cause':",
      "Cause: Mono.CSharp.InternalErrorException: `System.Collections.Generic.Dictionary<TKey,TValue>' must be type definition or nested non-inflated type to MakeGenericType",
      '   at InflatedTypeSpec Mono.CSharp.TypeSpec.MakeGenericType(IModuleContext context, TypeSpec[] targs)',
      "Wrapped by: Mono.CSharp.InternalErrorException: Unexpected error when loading type `System.Collections.Generic.Dictionary<TKey,TValue>.KeyCollection.Enumerator'",
      '   at void Mono.CSharp.TypeSpec.InitializeMemberCache(bool onlyTypes)',
      'Wrapped by: Mono.CSharp.InternalErrorException: (3,23): ShapesCauseKeys.Sum()',
      '   at void Mono.CSharp.AssemblyDefinition.Emit()',
      '   at CompileResult Unity_Inspector_Mod.ScriptCompiler.Compile(string name, string source)',
      '',
    ].join('\n')).then(() => reply(socket, request.id, { success: true }));
  };
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });
  const run = await runTestScript(scriptPath, client, { logPaths: async () => ({ umm: null, player }), isRunning: async () => true });
  const frames = run.logs.bySource.flatMap((s) => s.groups.map((g) => [s.source, g.frame ?? null])).sort();
  assert.deepEqual(frames, [
    ['BroMakerLib', 'BroMakerLib.Cutscenes.CustomCutsceneController.LoadHeroCutscene'],
    ['Unity Inspector Mod', 'Unity_Inspector_Mod.ScriptCompiler.Compile'],
  ], JSON.stringify(run.logs));
  assert.equal(run.logs.summary.errors, 2);
});

test('the run carries the log delta after the game died, and when the baseline could not be taken', async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const player = path.join(dir, 'Player.log');
  await writeFile(player, '');
  answer = (request, socket) => {
    appendFile(player, 'Crash!!!\n').then(() => socket.destroy());
  };
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'ping' }],
    cleanup: [{ command: 'ping' }],
  });

  const clock = fakeClock();
  const crashCalls = [];
  const run = await runTestScript(scriptPath, client, {
    isRunning: async () => false,
    logPaths: async () => ({ umm: path.join(dir, 'absent.txt'), player }),
    crashLog: async (since) => { crashCalls.push(since); return { path: 'launch.log', lines: ['Caught fatal signal - signo:11'] }; },
    sleep: clock.sleep,
    now: clock.now,
  });
  assert.match(run.cleanupSkipped, /The game is gone/);
  assert.deepEqual(clock.sleeps, [], 'a game that is gone has no UMM buffer left to flush');
  assert.equal(run.logs.umm, undefined);
  assert.equal(run.logs.summary.lines, 1);
  assert.equal(run.logs.summary.errors, 1, 'the crash line is an error');
  assert.equal(run.logs.bySource[0].source, 'Unity (engine)');
  assert.deepEqual(run.logs.crashLog, { path: 'launch.log', lines: ['Caught fatal signal - signo:11'] });
  assert.equal(crashCalls.length, 1);
  assert.ok(Math.abs(crashCalls[0] - Date.now()) < 60000, 'the crash log is read from the run\'s start');

  const broken = await runTestScript(scriptPath, client, {
    isRunning: async () => true,
    logPaths: async () => { throw new Error('no target'); },
  });
  assert.match(broken.logs.error, /Log baseline failed: no target/);
});

test('the final log read waits out UMM\'s write buffer while the game runs', async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const umm = path.join(dir, 'Log.txt');
  await writeFile(umm, '');
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'ping' }],
    cleanup: [{ command: 'unload_script', params: { path: 'runner' } }],
  });

  const clock = fakeClock();
  const sleep = async (ms) => {
    await clock.sleep(ms);
    if (ms === UMM_FLUSH_WAIT_MS) await appendFile(umm, '[Runner] [Error] Unload failed\n');
  };
  const run = await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm, player: null }),
    isRunning: async () => true,
    sleep,
    now: clock.now,
  });

  assert.equal(UMM_FLUSH_WAIT_MS, 600);
  assert.deepEqual(clock.sleeps, [UMM_FLUSH_WAIT_MS]);
  assert.equal(run.logs.summary.errors, 1, JSON.stringify(run.logs));
  assert.equal(run.logs.bySource[0].source, 'Runner');
});

test('the final log read does not wait for a game that is gone, or with no UMM log to read', async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const umm = path.join(dir, 'Log.txt');
  const player = path.join(dir, 'Player.log');
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });

  const stopped = fakeClock();
  await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm, player }),
    isRunning: async () => false,
    sleep: stopped.sleep,
    now: stopped.now,
  });
  assert.deepEqual(stopped.sleeps, []);

  const playerOnly = fakeClock();
  await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm: null, player }),
    isRunning: async () => true,
    sleep: playerOnly.sleep,
    now: playerOnly.now,
  });
  assert.deepEqual(playerOnly.sleeps, []);

  const unknown = fakeClock();
  await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm, player }),
    isRunning: async () => null,
    sleep: unknown.sleep,
    now: unknown.now,
  });
  assert.deepEqual(unknown.sleeps, [UMM_FLUSH_WAIT_MS], 'a game whose state is unknown may still be writing');

  await writeFile(player, '');
  answer = (request, socket) => appendFile(player, 'a line\n').then(() => reply(socket, request.id, { success: true }));
  const readablePlayer = fakeClock();
  await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm, player }),
    isRunning: async () => true,
    sleep: readablePlayer.sleep,
    now: readablePlayer.now,
  });
  assert.deepEqual(readablePlayer.sleeps, [], 'the UMM log is not read beside a player log the run wrote');
});

test('a player log the run never wrote gives way to the UMM log the game is writing', async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const umm = path.join(dir, 'Log.txt');
  const player = path.join(dir, 'Player.log');
  await writeFile(umm, '');
  await writeFile(player, 'an earlier run of another install\n');
  answer = (request, socket) => appendFile(umm, '[Swap Bros Mod] [Error] Swap failed\n').then(() => reply(socket, request.id, { success: true }));
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });

  const clock = fakeClock();
  const run = await runTestScript(scriptPath, client, {
    logPaths: async () => ({ umm, player }),
    isRunning: async () => true,
    sleep: clock.sleep,
    now: clock.now,
  });
  assert.equal(run.logs.umm.path, umm);
  assert.equal(run.logs.summary.errors, 1, JSON.stringify(run.logs));
  assert.equal(run.logs.bySource[0].source, 'Swap Bros Mod');
  assert.deepEqual(clock.sleeps, [UMM_FLUSH_WAIT_MS], 'the UMM log read waits out its write buffer');
});

test('two runs on one server overlapping each say their logs may hold the other\'s lines', async (t) => {
  startRecording();
  const dir = await tempDir(t);
  const player = path.join(dir, 'Player.log');
  await writeFile(player, '');
  answer = (request, socket) => setTimeout(() => reply(socket, request.id, { success: true }), 50);
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });
  const options = { logPaths: async () => ({ umm: null, player }), isRunning: async () => true };

  const [first, second] = await Promise.all([runTestScript(scriptPath, client, options), runTestScript(scriptPath, client, options)]);
  assert.equal(first.logs.overlappingRun, true);
  assert.equal(second.logs.overlappingRun, true);
  const alone = await runTestScript(scriptPath, client, options);
  assert.equal(alone.logs.overlappingRun, undefined);
});

test('UNITY_INSPECTOR_LOG is read as the player log or the UMM log by its file name', async (t) => {
  const dir = await tempDir(t);
  t.after(() => { delete process.env.UNITY_INSPECTOR_LOG; });

  for (const name of ['Player.log', 'Player-prev.log', 'output_log.txt']) {
    process.env.UNITY_INSPECTOR_LOG = path.join(dir, name);
    assert.deepEqual(await targetLogPaths(), { umm: null, player: path.join(dir, name) }, name);
  }
  process.env.UNITY_INSPECTOR_LOG = path.join(dir, 'Log.txt');
  const ummOverride = await targetLogPaths();
  assert.equal(ummOverride.umm, path.join(dir, 'Log.txt'));
  assert.notEqual(ummOverride.player, path.join(dir, 'Log.txt'), 'a UMM override still leaves the player log searched for');

  const player = path.join(dir, 'Player.log');
  await writeFile(player, '');
  process.env.UNITY_INSPECTOR_LOG = player;
  startRecording();
  answer = (request, socket) => {
    appendFile(player, '[Unity] <color=red>NullReferenceException: boom</color>\nNullReferenceException: boom\n   at void LevelEventAction.Start()\n \n(Filename:  Line: -1)\n\n')
      .then(() => reply(socket, request.id, { success: true }));
  };
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });
  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: scriptPath } } });
  const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
  assert.equal(payload.logs.player.path, player);
  assert.equal(payload.logs.umm, undefined);
  const unity = payload.logs.bySource.find((s) => s.source === 'Unity');
  assert.equal(unity?.errors, 1, JSON.stringify(payload.logs));
  assert.equal(payload.logs.summary.errors, 1, 'the [Unity] mirror is not counted beside the call');
  assert.equal(unity.origin, 'Broforce');
});

test('run_test_script takes args and answers with passed and logs', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, echoed: request.params });
  const scriptPath = await writeScript(t, {
    args: { level: { default: 0 } },
    steps: [{ command: 'go_to_level', params: { campaignIndex: 0, levelIndex: '{{level}}' } }],
  });

  const response = await handleToolCall({
    params: { name: 'run_test_script', arguments: { script: scriptPath, args: { level: 4 } } },
  });
  const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
  assert.equal(payload.passed, true, JSON.stringify(payload));
  assert.deepEqual(sent('go_to_level')[0].params, { campaignIndex: 0, levelIndex: 4 });
  assert.ok(payload.logs && 'player' in payload.logs, JSON.stringify(payload.logs));
});

test('run_test_script checks each step\'s params against its tool\'s schema before it sends anything', async (t) => {
  startRecording();
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'ping' }, { command: 'query_gameobjects', params: { name: 'Mook' } }],
  });

  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: scriptPath } } });
  const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
  assert.equal(payload.passed, false);
  assert.match(payload.error, /step 2: query_gameobjects has no argument "name"; its arguments are namePattern/);
  assert.equal(requests.length, 0);
});

test('run_test_script refuses args that are not an object', async (t) => {
  const scriptPath = await writeScript(t, { steps: [{ command: 'ping' }] });
  const response = await handleToolCall({
    params: { name: 'run_test_script', arguments: { script: scriptPath, args: 'level=4' } },
  });
  assert.equal(response.isError, true);
  assert.equal(response.content[0].text, 'Error: run_test_script: args must be an object, got "level=4"');
});

const printed = (reply) => JSON.stringify(reply).length;

test('the reply lists only the failed steps, each previewed in 300 characters, a cut one flagged', async (t) => {
  startRecording();
  const long = 'x'.repeat(2000);
  answer = (request, socket) => (request.method === 'ping'
    ? reply(socket, request.id, { success: true, pong: true })
    : fail(socket, request.id, long));
  const scriptPath = await writeScript(t, {
    continueOnFailure: true,
    steps: [{ command: 'ping' }, { command: 'execute_code', params: { code: 'x' } }],
  });
  const full = await runTestScript(scriptPath, client);
  const dir = await tempDir(t);

  const compact = await compactTestScriptReply(full, { script: scriptPath, dir });
  assert.equal(STEP_PREVIEW_MAX_CHARS, 300);
  assert.equal(compact.results.length, 1, 'the passing step is counted, not listed');
  assert.deepEqual([compact.totalSteps, compact.successfulSteps, compact.failedSteps], [2, 1, 1]);
  const cut = compact.results[0];
  assert.deepEqual([cut.step, cut.command, cut.passed, cut.truncated], [2, 'execute_code', false, true]);
  assert.equal(cut.preview.length, STEP_PREVIEW_MAX_CHARS);
  assert.ok(full.results[1].error.startsWith(cut.preview));
  assert.equal(compact.omitted, undefined);
  assert.equal(compact.description, undefined);
  assert.equal(compact.failures, undefined, 'the failed steps replace the failures list');
  assert.equal(full.failures.length, 1, 'resultsFile keeps the failures');
});

test('resultsFile holds the whole run, every step\'s full result included', async (t) => {
  startRecording();
  const long = 'y'.repeat(5000);
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: long });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'execute_code', params: { code: 'a' } }],
    cleanup: [{ command: 'execute_code', params: { code: 'b' } }],
  });
  const full = await runTestScript(scriptPath, client, { isRunning: async () => true });
  const dir = await tempDir(t);

  const compact = await compactTestScriptReply(full, { script: scriptPath, dir, now: () => Date.UTC(2026, 10, 2, 9, 30, 15, 123) });
  assert.equal(compact.resultsFile, path.join(dir, 'script-2026-11-02T09-30-15-123Z.json'));
  assert.deepEqual(JSON.parse(await readFile(compact.resultsFile, 'utf-8')), JSON.parse(JSON.stringify(full)));
  assert.deepEqual(compact.cleanup, [], 'a passing cleanup step is not listed');
});

test('a run that could not write its results file says why and still answers', async (t) => {
  const dir = await tempDir(t);
  const blocker = path.join(dir, 'not-a-dir');
  await writeFile(blocker, '');
  const full = { passed: true, results: [{ step: 1, command: 'ping', success: true, result: { success: true } }] };

  const compact = await compactTestScriptReply(full, { script: 'x', dir: blocker });
  assert.equal(compact.resultsFile, undefined);
  assert.match(compact.resultsFileError, /the full results could not be written/);
  assert.deepEqual(compact.results, []);
});

test('a failing step\'s preview opens with the unmet expectation or the error\'s first lines', async (t) => {
  startRecording();
  const trace = `Main thread timeout\nat MainThreadDispatcher\n${'  at Frame()\n'.repeat(100)}`;
  answer = (request, socket) => {
    if (request.method === 'execute_code') return reply(socket, request.id, { success: true, resultSet: true, result: 'z'.repeat(3000) });
    fail(socket, request.id, trace);
  };
  const scriptPath = await writeScript(t, {
    continueOnFailure: true,
    steps: [
      { command: 'execute_code', params: { code: 'x' }, expect: { contains: ['done'] } },
      { command: 'go_to_level', params: { levelIndex: 0 } },
    ],
  });
  const full = await runTestScript(scriptPath, client, { isRunning: async () => true });
  const compact = await compactTestScriptReply(full, { script: scriptPath, dir: await tempDir(t) });

  assert.equal(compact.results[0].passed, false);
  assert.equal(compact.results[0].preview, 'Unmet expectations: expected result to contain "done"');
  assert.equal(compact.results[1].passed, false);
  assert.ok(compact.results[1].preview.startsWith('Main thread timeout\nat MainThreadDispatcher\n'));
  assert.equal(compact.results[1].truncated, true);
  assert.equal(compact.failures, undefined);
});

test('a run with no failures stays small however large its results', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: 'r'.repeat(5000) });
  const scriptPath = await writeScript(t, {
    steps: Array.from({ length: 30 }, () => ({ command: 'execute_code', params: { code: 'x' } })),
  });
  const full = await runTestScript(scriptPath, client);
  const compact = await compactTestScriptReply(full, { script: scriptPath, dir: await tempDir(t) });

  assert.equal(compact.passed, true);
  assert.ok(printed(full) > 150000, `the full run is ${printed(full)} characters`);
  assert.ok(printed(compact) < 15000, `the reply is ${printed(compact)} characters`);
  assert.equal(compact.omitted, undefined);
});

function syntheticRun({ steps = 20, failed = 1, eventChars = 0, checksChars = 0, logChars = 0 } = {}) {
  const results = Array.from({ length: steps }, (_, i) => (i < failed
    ? { step: i + 1, command: 'execute_code', success: false, error: 'boom '.repeat(100) }
    : { step: i + 1, command: 'ping', success: true, result: { text: 'p'.repeat(1000) } }));
  const report = {
    scenario: 'level-run',
    passed: false,
    outcome: 'stuck',
    checks: [{ name: 'reachedExit', passed: false, detail: 'c'.repeat(checksChars) }],
    events: Array.from({ length: 200 }, (_, i) => ({ t: i, what: 'e'.repeat(eventChars / 200) })),
    stuck: Array.from({ length: 200 }, (_, i) => ({ t: i, x: 1, y: 2 })),
    grid: { cells: 'g'.repeat(REPORT_FIELD_MAX_CHARS) },
    note: 'small object stays',
    longText: 't'.repeat(REPORT_FIELD_MAX_CHARS),
  };
  return {
    scriptName: 'Synthetic',
    passed: false,
    results,
    ...(eventChars || checksChars ? { report } : {}),
    ...(logChars ? { logs: { summary: { errors: 1 }, blob: 'L'.repeat(logChars) } } : {}),
  };
}

test('an over-long reply sheds the failed steps\' previews, then logs, then the report\'s bulky fields, the report and the failed steps', async (t) => {
  const dir = await tempDir(t);
  assert.equal(REPLY_MAX_CHARS, 20000);

  const fits = await compactTestScriptReply(syntheticRun(), { dir });
  assert.equal(fits.omitted, undefined);
  assert.equal(fits.results.length, 1);
  assert.ok(fits.results[0].preview.startsWith('boom'), 'the failing step keeps its preview');

  const previewsCut = await compactTestScriptReply(syntheticRun(), { dir, maxChars: 400 });
  assert.deepEqual(previewsCut.results, [{ step: 1, command: 'execute_code', passed: false }]);
  assert.match(previewsCut.omitted, /^Left out to fit 400 characters: the failed steps' previews; resultsFile has them$/);

  const bigLogs = await compactTestScriptReply(syntheticRun({ eventChars: 2000, logChars: 30000 }), { dir });
  assert.equal(bigLogs.logs, undefined);
  assert.equal(bigLogs.report.events.length, 200, 'the report stays whole while dropping the logs is enough');
  assert.match(bigLogs.omitted, /: the failed steps' previews, logs;/);

  const bigReport = await compactTestScriptReply(syntheticRun({ eventChars: 40000, logChars: 3000 }), { dir });
  assert.equal(bigReport.logs, undefined);
  assert.deepEqual(Object.keys(bigReport.report), ['scenario', 'passed', 'outcome', 'checks', 'note']);
  assert.equal(bigReport.report.checks[0].name, 'reachedExit');
  assert.match(bigReport.omitted, /: the failed steps' previews, logs, report\.events, report\.stuck, report\.grid, report\.longText;/);
  assert.ok(printed(bigReport) <= REPLY_MAX_CHARS);

  const hugeChecks = await compactTestScriptReply(syntheticRun({ eventChars: 2000, checksChars: 50000 }), { dir });
  assert.equal(hugeChecks.report, undefined);
  assert.match(hugeChecks.omitted, /: the failed steps' previews, report;/);
  assert.equal(hugeChecks.results.length, 1);

  const manySteps = await compactTestScriptReply(syntheticRun({ steps: 1000, failed: 1000 }), { dir });
  assert.equal(manySteps.results, undefined);
  assert.match(manySteps.omitted, /the failed steps; resultsFile has them$/);
  assert.equal(manySteps.passed, false);
  assert.ok(printed(manySteps) <= REPLY_MAX_CHARS);
  assert.equal(JSON.parse(await readFile(manySteps.resultsFile, 'utf-8')).results.length, 1000);
});

test('a run still over the bound once every step is shed keeps resultsFile through the reply cut', async (t) => {
  const dir = await tempDir(t);
  const run = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`extra${i}`, 'x'.repeat(1000)]));
  Object.assign(run, syntheticRun({ steps: 1000, failed: 1000 }));
  const compact = await compactTestScriptReply(run, { dir });
  assert.ok(printed(compact) > REPLY_MAX_CHARS);
  const reply = JSON.parse(await replyText('run_test_script', compactReply('run_test_script', compact), { files: { dir } }));
  assert.ok(reply.cut);
  assert.equal(reply.resultsFile, compact.resultsFile);
});

test('an array of reports is trimmed report by report', async (t) => {
  const run = syntheticRun({ eventChars: 40000 });
  run.report = [run.report, { scenario: 'other', passed: true, events: ['x'] }];
  const compact = await compactTestScriptReply(run, { dir: await tempDir(t) });
  assert.deepEqual(compact.report[1], { scenario: 'other', passed: true });
  assert.equal(compact.report[0].outcome, 'stuck');
});

test('the results directory keeps only the newest files', async (t) => {
  const dir = await tempDir(t);
  const full = { passed: true, results: [] };
  let clock = Date.UTC(2026, 0, 1);
  for (let i = 0; i < 5; i++) {
    clock += 1000;
    const { resultsFile } = await compactTestScriptReply(full, { script: `run${i}`, dir, keep: 3, now: () => clock });
    const when = new Date(clock);
    await utimes(resultsFile, when, when);
  }
  assert.equal(TEST_RESULTS_KEEP, 100);
  assert.deepEqual((await readdir(dir)).map((name) => name.split('-')[0]).sort(), ['run2', 'run3', 'run4']);
});

test('pruning leaves alone every file and directory it did not write', async (t) => {
  const dir = await tempDir(t);
  const old = new Date(Date.UTC(2020, 0, 1));
  const foreign = ['package.json', 'settings.json', 'run-2020-01-01T00-00-00-000Z.json.bak'];
  for (const name of foreign) {
    await writeFile(path.join(dir, name), '{}');
    await utimes(path.join(dir, name), old, old);
  }
  await mkdir(path.join(dir, 'sub-2020-01-01T00-00-00-000Z.json'));
  await mkdir(path.join(dir, 'sub.json'));

  const full = { passed: true, results: [] };
  for (let i = 0; i < 3; i++) await compactTestScriptReply(full, { script: `run${i}`, dir, keep: 1, now: () => Date.UTC(2026, 0, 1, 0, 0, i) });

  const left = (await readdir(dir)).sort();
  for (const name of [...foreign, 'sub-2020-01-01T00-00-00-000Z.json', 'sub.json']) assert.ok(left.includes(name), `${name} was removed`);
  assert.deepEqual(left.filter((name) => name.startsWith('run') && name.endsWith('.json')).length, 1);
});

test('the results directory is the session\'s own, in the user\'s state directory, never the temp directory', () => {
  const id = { CLAUDE_SESSION_ID: 'abc-123' };
  assert.equal(testResultsDir(id, '/home/u'), '/home/u/.local/state/unity-inspector-mcp/test-results/abc-123');
  assert.equal(testResultsDir({ ...id, XDG_STATE_HOME: '/state' }, '/home/u'), '/state/unity-inspector-mcp/test-results/abc-123');
  assert.equal(testResultsDir({ ...id, XDG_STATE_HOME: 'relative' }, '/home/u'), '/home/u/.local/state/unity-inspector-mcp/test-results/abc-123');
  assert.equal(testResultsDir({ ...id, UNITY_INSPECTOR_TEST_RESULTS_DIR: '/x', XDG_STATE_HOME: '/state' }, '/home/u'), '/x/abc-123');
  assert.equal(testResultsDir({ ...id, TMPDIR: '/tmp/nix-shell-1' }, '/home/u'), '/home/u/.local/state/unity-inspector-mcp/test-results/abc-123');
  assert.equal(sessionFolder({ CLAUDE_SESSION_ID: 'not a valid id' }, 4242), 'pid-4242');
  assert.equal(sessionFolder({}, 4242), 'pid-4242');
});

test('one session\'s pruning never touches another\'s results, and a session idle for a week is cleared', async (t) => {
  const root = await tempDir(t);
  const full = { passed: true, results: [] };
  const clock = Date.UTC(2026, 0, 10);
  const other = await compactTestScriptReply(full, { script: 'theirs', root, session: 'other', now: () => clock });
  const idle = await compactTestScriptReply(full, { script: 'old', root, session: 'idle', now: () => clock });
  const legacy = path.join(root, 'flat-2025-01-01T00-00-00-000Z.json');
  await writeFile(legacy, '{}');
  const weekAgo = new Date(clock - RESULTS_SESSION_IDLE_MS - 1000);
  await utimes(path.join(root, 'idle'), weekAgo, weekAgo);
  await utimes(legacy, weekAgo, weekAgo);

  for (let i = 0; i < 3; i++) {
    await compactTestScriptReply(full, { script: `mine${i}`, root, session: 'mine', keep: 1, now: () => clock + i });
  }
  assert.equal((await readdir(path.join(root, 'mine'))).length, 1);
  assert.deepEqual(await readdir(path.dirname(other.resultsFile)), [path.basename(other.resultsFile)]);
  assert.deepEqual((await readdir(root)).sort(), ['mine', 'other'], `idle results ${idle.resultsFile} and the old flat file are gone`);
});

test('a script refused before it ran answers as it was, with no results file', async (t) => {
  const refused = { error: 'Script must have a "steps" array', scriptPath: 'x', passed: false };
  assert.equal(await compactTestScriptReply(refused, { dir: await tempDir(t) }), refused);
});

test('run_test_script answers in compact JSON with the failed steps and a results file in the results directory', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true, resultSet: true, result: 'q'.repeat(1000) });
  const scriptPath = await writeScript(t, { steps: [{ command: 'execute_code', params: { code: 'x' } }] });

  const response = await handleToolCall({ params: { name: 'run_test_script', arguments: { script: scriptPath } } });
  const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
  t.after(() => rm(payload.resultsFile, { force: true }));

  assert.equal(path.dirname(testResultsDir()), TEST_RESULTS_SCRATCH);
  assert.equal(path.dirname(payload.resultsFile), testResultsDir());
  assert.match(path.basename(payload.resultsFile), /^script-\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/);
  assert.deepEqual(payload.results, [], 'a passing step is counted, not listed');
  assert.equal(payload.successfulSteps, payload.totalSteps);
  assert.equal(response.content[0].text, JSON.stringify(payload));
  const saved = JSON.parse(await readFile(payload.resultsFile, 'utf-8'));
  assert.equal(saved.results[0].result.result, 'q'.repeat(1000));
  assert.ok(saved.logs, 'the file carries the logs too');
});

test('a take_screenshot step through the real client reports the path this machine reads', async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { path: 'C:/users/steamuser/shot.png' });
  client.platform = 'linux';
  client.protonPrefix = '/pfx';
  t.after(() => client.resetDetection());
  const scriptPath = await writeScript(t, { steps: [{ command: 'take_screenshot' }] });

  const run = await runTestScript(scriptPath, client);
  assert.equal(run.results[0].result.path, '/pfx/dosdevices/c:/users/steamuser/shot.png');
});

test('a run_test_script canceled during a step\'s wait sends no later step, runs its cleanup and returns at once', { timeout: 90000 }, async (t) => {
  startRecording();
  answer = (request, socket) => reply(socket, request.id, { success: true });
  const controller = new AbortController();
  const waitMs = 60000;
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'ping', wait: waitMs }, { command: 'game_state' }],
    cleanup: [{ command: 'list_campaigns' }],
  });

  const running = handleToolCall(
    { params: { name: 'run_test_script', arguments: { script: scriptPath } } },
    { signal: controller.signal },
  );
  t.after(() => {
    controller.abort();
    return running;
  });
  // The client clears the ping from pending as it answers it, and the run reaches the wait before this loop looks again
  await until(() => sent('ping').length > 0 && unityClient.pending.size === 0, t, running);
  controller.abort();
  const payload = JSON.parse((await running).content.map((c) => c.text).join('\n'));

  assert.ok(payload.totalDuration < waitMs, `the run waited out the step's ${waitMs}ms wait, ending after ${payload.totalDuration}ms`);
  assert.equal(sent('game_state').length, 0, 'a step after the cancel reached the game');
  assert.equal(sent('list_campaigns').length, 1, 'the cleanup did not run');
  assert.equal(payload.passed, false);
  assert.match(payload.canceled, /The run was canceled/);
});

test('a run canceled inside a simulate_input step cancels the plan in the game, and its cleanup still runs', { timeout: 20000 }, async (t) => {
  startRecording();
  setProcReader(fakeProcReader({ 900: { comm: 'Broforce.x86_64', cwd: '/game', startTicks: 100 } }));
  t.after(() => setProcReader(fakeProcReader({})));
  const controller = new AbortController();
  let accepted = false;
  answer = (request, socket) => {
    if (request.method === 'simulate_input') {
      reply(socket, request.id, { pending: true, started: true, planId: 21, remainingMs: 5000 });
      accepted = true;
      return;
    }
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'simulate_input', params: { action: 'right', duration: 30000 } }, { command: 'game_state' }],
    cleanup: [{ command: 'list_campaigns' }],
  });

  const running = handleToolCall(
    { params: { name: 'run_test_script', arguments: { script: scriptPath } } },
    { signal: controller.signal },
  );
  t.after(() => {
    controller.abort();
    return running;
  });
  // The client sets its first poll's timer after this loop's, so the cancel lands between the plan's acceptance and that poll
  await until(() => accepted && unityClient.pending.size === 0, t, running);
  controller.abort();
  const payload = JSON.parse((await running).content.map((c) => c.text).join('\n'));

  assert.deepEqual(sent('cancel_input_plan').map((r) => r.params), [{ planId: 21 }]);
  assert.equal(sent('input_plan').length, 0);
  assert.equal(sent('game_state').length, 0, 'a step after the cancel reached the game');
  assert.equal(sent('list_campaigns').length, 1, 'the cleanup did not run');
  assert.equal(payload.passed, false);
  assert.match(payload.canceled, /The run was canceled/);
});

test('a canceled run\'s cleanup input is polled to its end, not recorded as canceled', { timeout: 20000 }, async (t) => {
  startRecording();
  const controller = new AbortController();
  answer = (request, socket) => {
    if (request.method === 'simulate_input') return reply(socket, request.id, { pending: true, started: true, planId: 'p1', remainingMs: 50 });
    if (request.method === 'input_plan') return reply(socket, request.id, { success: true, framesRead: 3 });
    reply(socket, request.id, { success: true });
  };
  t.after(() => { answer = (request, socket) => reply(socket, request.id, { success: true }); });
  const scriptPath = await writeScript(t, {
    steps: [{ command: 'ping', wait: 60000 }],
    cleanup: [{ command: 'simulate_input', params: { action: 'fire' } }],
  });

  const running = handleToolCall(
    { params: { name: 'run_test_script', arguments: { script: scriptPath } } },
    { signal: controller.signal },
  );
  t.after(() => {
    controller.abort();
    return running;
  });
  await until(() => sent('ping').length > 0 && unityClient.pending.size === 0, t, running);
  controller.abort();
  const response = await running;
  const payload = JSON.parse(response.content.map((c) => c.text).join('\n'));
  t.after(() => rm(payload.resultsFile, { force: true }));
  const saved = JSON.parse(await readFile(payload.resultsFile, 'utf-8'));

  assert.match(payload.canceled, /The run was canceled/);
  assert.equal(sent('input_plan').length, 1, 'the cleanup plan was polled to its end');
  assert.equal(saved.cleanup[0].success, true, saved.cleanup[0].error);
  assert.equal(saved.cleanup[0].canceled, undefined);
  assert.equal(saved.cleanup[0].result.framesRead, 3);
});
