import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';

import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { useStubLauncher } from './support/stub-launcher.js';

const { SERVER_CAPABILITIES, buildToolList, configureLaunchTiming, handleToolCall, launcherRootKnown, resetTargetResolution, resolvePollBudget, setServerPlatform } = await import('../index.js');
const { isGameRunning, resetInstanceModeProbe, setProcReader } = await import('../lib/game-process.js');
const { fakeProcReader } = await import('./support/fake-proc.js');
const { NODE_ONLY_TOOLS, validateTestScriptSteps } = await import('../lib/script-library.js');

const MAX_TOOL_CHARS = 1800;
const MAX_TOTAL_CHARS = 15500;

function textOf(response) {
  return response.content.map((c) => c.text).join('\n');
}

async function toolNamed(name) {
  const tools = await buildToolList();
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `no ${name} tool in the tool list`);
  return tool;
}

test('every tool has a name, description and input schema', async () => {
  const tools = await buildToolList();
  assert.ok(tools.length > 0);
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string', `unnamed tool: ${JSON.stringify(tool)}`);
    assert.ok(tool.name.length > 0);
    assert.equal(typeof tool.description, 'string', `${tool.name} has no description`);
    assert.ok(tool.description.length > 0, `${tool.name} has an empty description`);
    assert.equal(typeof tool.inputSchema, 'object', `${tool.name} has no inputSchema`);
    assert.equal(tool.inputSchema.type, 'object', `${tool.name} inputSchema is not an object schema`);
  }
});

test('execute_code advertises statements, return, and the 9s CPU-time stop', async () => {
  const { description } = await toolNamed('execute_code');
  assert.match(description, /statements/i);
  assert.match(description, /return expr;/);
  assert.match(description, /trailing expression/);
  assert.match(description, /Locals do not persist between calls/);
  assert.match(description, /past 9s of CPU time is stopped at its next loop or call/);
});

test('simulate_input advertises the sequence form and what the actions do', async () => {
  const tool = await toolNamed('simulate_input');

  const sequence = tool.inputSchema.properties.sequence;
  assert.equal(sequence?.type, 'array');
  assert.equal(sequence.items.type, 'object');
  assert.equal(sequence.items.properties.action.type, 'string');
  assert.equal(sequence.items.properties.duration.type, 'integer');
  assert.equal(sequence.items.properties.wait.type, 'integer');
  assert.equal(sequence.items.properties.binding.type, 'string');
  assert.equal(tool.inputSchema.properties.binding.type, 'string');
  assert.deepEqual(tool.inputSchema.required, [], 'the one-form rule is enforced by the handler, not the schema');

  assert.match(tool.description, /exactly one of/i);
  assert.match(tool.description, /'sequence'/);
  assert.match(tool.description, /'binding' \(a mod key binding, '<mod id>\/<binding name>'\)/);
  const { description: actions } = tool.inputSchema.properties.action;
  assert.match(actions, /highFive \(interact: high-fives, melees, flips the first switch within 16 units across and 24 up or down/);
  for (const exception of [/teleport door/, /live grenade within 20 units/, /citizen within 32 units/, /running special blocks it/]) {
    assert.match(actions, exception, 'a caller who reads only this needs to know what takes or blocks the press');
  }
  assert.match(tool.description, /Only 'player''s controller reads it/);
  assert.equal(tool.inputSchema.properties.count.type, 'integer');
  assert.equal(tool.inputSchema.properties.duration.type, 'integer');
});

test('simulate_input opens with what it does, and advertises tracks and whose input a pause takes', async () => {
  const tool = await toolNamed('simulate_input');

  assert.match(tool.description, /^Press or hold input: exactly one of 'action'/);
  assert.equal(tool.inputSchema.properties.tracks?.type, 'array');

  assert.match(tool.description, /'tracks' \(2-8 sequences run at once\)/);
  assert.match(tool.description, /A pause menu takes only its opener's input\./);
  assert.match(tool.inputSchema.properties.action.description, /start \(pause\), cancel \(a controller's back\) or escape \(the keyboard's Escape key\)/);
});

test('take_screenshot says only the newest 50 screenshots are kept', async () => {
  assert.match((await toolNamed('take_screenshot')).description, /keeping only the newest 50/);
});

test('query_gameobjects advertises base-type matching', async () => {
  const { description } = await toolNamed('query_gameobjects');
  assert.match(description, /componentType matches subclasses and interface implementers too/);
});

test('game_state says every level is one scene and which fields name the level', async () => {
  const { description } = await toolNamed('game_state');
  assert.match(description, /Every level is the same Unity scene: campaignName and levelIndex name the level/);
});

test('list_enemies says what detail adds, corpses included', async () => {
  const { description } = await toolNamed('list_enemies');
  assert.match(description, /detail adds RocketLib's unitType and category and the game's isMook/);
  assert.match(description, /corpses included/);
});

test('the state tools declare the arguments the mod reads as integers as integers', async () => {
  const integer = (tool, arg) => toolNamed(tool).then((t) => assert.equal(t.inputSchema.properties[arg]?.type, 'integer', `${tool}.${arg}`));
  await integer('set_player_health', 'health');
  await integer('set_player_health', 'playerNum');
  await integer('teleport_player', 'playerNum');
  await integer('go_to_level', 'campaignIndex');
  await integer('go_to_level', 'levelIndex');
  await integer('swap_bro', 'playerNum');
  await integer('list_bros', 'playerNum');
  const teleport = await toolNamed('teleport_player');
  assert.equal(teleport.inputSchema.properties.x.type, 'number', 'coordinates stay fractional');
});

test('the level tools say they reply once the level is in play', async () => {
  assert.match((await toolNamed('go_to_level')).description, /reply once it is in play or a cutscene holds it/);
  assert.match((await toolNamed('go_to_level')).inputSchema.properties.campaignIndex.description, /^0-25$/);
  assert.match((await toolNamed('restart_level')).description, /replies once it is in play again/);
  assert.match((await toolNamed('set_game_speed')).description, /scene load or cutscene resets it to 1/);
});

test('the player tools give the default player', async () => {
  for (const name of ['teleport_player', 'set_player_health', 'swap_bro', 'list_bros']) {
    assert.match((await toolNamed(name)).inputSchema.properties.playerNum.description, /\(default: 0\)/, name);
  }
});

test('go_to_level says a levelIndex past the campaign\'s end loads the Victory map', async () => {
  const { description } = await toolNamed('go_to_level');
  assert.match(description, /levelIndex past the campaign's end loads the Victory map/);
});

test('modify_component writes private and static members through dotted paths', async () => {
  const tool = await toolNamed('modify_component');
  const { description } = tool;
  assert.match(description, /private and static included/);
  assert.equal(tool.inputSchema.properties.properties.minProperties, 1, 'an empty properties object is rejected by the schema');
  assert.match(tool.inputSchema.properties.properties.description, /dotted paths into nested members/);
});

test('inspect_component takes a dotted memberPath', async () => {
  const tool = await toolNamed('inspect_component');
  assert.equal(tool.inputSchema.properties.memberPath?.type, 'string');
  assert.match(tool.inputSchema.properties.memberPath.description, /^Read only this member: a dotted path, numbers indexing lists/);
  assert.match(tool.inputSchema.properties.memberPath.description, /weapon\.damage/);
  assert.deepEqual(tool.inputSchema.required, ['componentType'], 'memberPath stays optional, and path gives way to instanceId');
  assert.equal(tool.inputSchema.properties.instanceId?.type, 'integer');
});

test('the bro tools advertise the Swap Bros Mod gate', async () => {
  for (const name of ['swap_bro', 'list_bros']) {
    const { description } = await toolNamed(name);
    assert.match(description, /Refused unless Swap Bros Mod is active/, name);
    assert.doesNotMatch(
      description,
      /falls back/i,
      'there is no fallback — the call is refused when Swap Bros Mod is not active',
    );
  }
});

test('take_screenshot advertises the highlight argument', async () => {
  const tool = await toolNamed('take_screenshot');
  const { highlight } = tool.inputSchema.properties;
  assert.deepEqual(highlight?.type, ['string', 'object'], 'highlight takes a path or a rectangle');
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.equal(highlight.properties[key]?.type, 'number', `highlight.${key}`);
  }
  assert.match(highlight.description, /world units/);
  assert.ok(!tool.inputSchema.required, 'highlight stays optional');
});

test('spawn_entity advertises the type names and the velocity arguments', async () => {
  const tool = await toolNamed('spawn_entity');
  assert.match(tool.inputSchema.properties.type.description, /RocketLib UnitType/);
  assert.match(tool.inputSchema.properties.type.description, /display name/i);
  assert.equal(tool.inputSchema.properties.xI?.type, 'number');
  assert.equal(tool.inputSchema.properties.yI?.type, 'number');
  assert.match(tool.inputSchema.properties.yI.description, /up positive/);
  assert.deepEqual(tool.inputSchema.required, ['type', 'x', 'y'], 'velocities stay optional');
});

test('spawn_entity says which names spawn what', async () => {
  const tool = await toolNamed('spawn_entity');
  assert.match(tool.description, /`Baneling` is the theme's mosquito and `Screecher` its baneling/);
  assert.match(tool.description, /bros come from swap_bro/);
});

test('spawn_entity takes an optional ignoreSuppression flag', async () => {
  const tool = await toolNamed('spawn_entity');
  const flag = tool.inputSchema.properties.ignoreSuppression;
  assert.equal(flag?.type, 'boolean');
  assert.match(flag.description, /disableEnemySpawn/);
  assert.ok(!tool.inputSchema.required.includes('ignoreSuppression'), 'the flag stays optional');
});

test('swap_bro takes an optional ignoreUnlocks flag', async () => {
  const tool = await toolNamed('swap_bro');
  const flag = tool.inputSchema.properties.ignoreUnlocks;
  assert.equal(flag?.type, 'boolean');
  assert.match(flag.description, /locked bros/);
  assert.match(flag.description, /every installed custom bro/);
  assert.deepEqual(tool.inputSchema.required, ['broName'], 'the flag stays optional');
});

test('swap_bro takes an optional nextSpawn flag that leaves the current bro', async () => {
  const tool = await toolNamed('swap_bro');
  const flag = tool.inputSchema.properties.nextSpawn;
  assert.equal(flag?.type, 'boolean');
  assert.match(flag.description, /spawns as next/);
  assert.match(flag.description, /leave the current one/);
  assert.match(flag.description, /not with ignoreUnlocks/);
  assert.match(tool.description, /costing no life/);
});

test('read_log advertises onlyNew, reset and what a baseline is', async () => {
  const tool = await toolNamed('read_log');
  const { onlyNew, reset } = tool.inputSchema.properties;
  assert.equal(onlyNew?.type, 'boolean');
  assert.match(onlyNew.description, /the last onlyNew call/);
  assert.match(onlyNew.description, /the file's last lines as a baseline/);
  assert.match(tool.inputSchema.properties.lines.description, /20 on a baseline/);
  assert.equal(reset?.type, 'boolean');
  assert.match(reset.description, /With onlyNew/);
  assert.equal(tool.inputSchema.required, undefined);
});

test('execute_script takes an optional compileOnly flag and points at list_scripts', async () => {
  const tool = await toolNamed('execute_script');
  const flag = tool.inputSchema.properties.compileOnly;
  assert.equal(flag?.type, 'boolean');
  assert.match(flag.description, /without running/);
  assert.deepEqual(tool.inputSchema.required, ['path']);
  assert.match(tool.description, /list_scripts/);
  assert.match(tool.description, /under execute_code's rules/, 'a script compiles under the rules execute_code lists');
});

test('execute_code names its imports and the compile rules a caller in another repo would trip on', async () => {
  const { description } = await toolNamed('execute_code');
  assert.match(description, /System, System\.\{Collections, Collections\.Generic, IO, Linq, Reflection, Text\}, UnityEngine, HarmonyLib, Unity_Inspector_Mod/);
  assert.match(description, /other namespaces need a using or full name/);
  assert.match(description, /Private and internal members and types are reachable/);
  assert.match(description, /Math is the game's class: use System\.Math or Mathf/);
  assert.match(description, /string\.Join takes a string\[\]: call \.ToArray\(\)/);
});

test('unload_script takes path, as execute_script does', async () => {
  const tool = await toolNamed('unload_script');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['path']);
  assert.deepEqual(tool.inputSchema.required, ['path']);
  assert.match(tool.inputSchema.properties.path.description, /execute_script's path, or a loaded script's name/);
});

test('the merged tools are gone from the list', async () => {
  const names = (await buildToolList()).map((tool) => tool.name);
  for (const name of ['set_bro', 'compile_script', 'watch_log']) {
    assert.ok(!names.includes(name), `${name} is still listed`);
  }
  const text = JSON.stringify(await buildToolList());
  assert.doesNotMatch(text, /set_bro|compile_script|watch_log/, 'nothing in the list names a removed tool');
});

test('trace_spawns advertises its actions, targets and the read cursor', async () => {
  const tool = await toolNamed('trace_spawns');
  const { action, targets, since } = tool.inputSchema.properties;

  assert.deepEqual(action?.enum, ['start', 'read', 'stop']);
  assert.deepEqual(tool.inputSchema.required, ['action'], 'targets and since stay optional');
  assert.equal(targets?.type, 'array');
  assert.deepEqual(targets.items.enum, [
    'MapController.SpawnMook_Networked',
    'MapController.SpawnMook_Local',
    'ProjectileController.SpawnProjectileOverNetwork',
    'Map.PlaceDoodad',
  ]);
  assert.match(targets.description, /all but Map\.PlaceDoodad/, 'PlaceDoodad is opt-in');
  assert.equal(since?.type, 'integer');

  for (const word of ['`start`', '`read`', '`stop`', '`seq`', '`since`', '512']) {
    assert.ok(tool.description.includes(word), `trace_spawns' description does not mention ${word}`);
  }
  assert.match(tool.description, /Any server reconnect, `restart_server`'s included, ends the trace/);
});

test('take_screenshot and capture_animations advertise backdrop as a boolean or a color', async () => {
  for (const name of ['take_screenshot', 'capture_animations']) {
    const { backdrop } = (await toolNamed(name)).inputSchema.properties;
    assert.deepEqual(backdrop?.type, ['boolean', 'string'], name);
  }
  const { backdrop } = (await toolNamed('take_screenshot')).inputSchema.properties;
  assert.match(backdrop.description, /#FF00FF/);
  assert.match(backdrop.description, /#RRGGBB/);
});

test('capture_animations is listed, and is server-side orchestration rather than a game command', async () => {
  const tool = await toolNamed('capture_animations');
  assert.deepEqual(tool.inputSchema.required, ['out']);
  assert.match(tool.description, /animation/i);
  assert.match(tool.description, /report\.md/);

  assert.ok(NODE_ONLY_TOOLS.has('capture_animations'));
  assert.deepEqual(
    validateTestScriptSteps([{ command: 'capture_animations', params: { out: '/tmp/x' } }]),
    ['step 1: "capture_animations" is implemented by the MCP server, not the game'],
    'a test script cannot dispatch it at the game',
  );
});

async function speaksOfNoInstance() {
  assert.doesNotMatch(JSON.stringify(await buildToolList()), /session/i);
  for (const name of ['launch_game', 'stop_game', 'game_state']) {
    assert.doesNotMatch(JSON.stringify(await toolNamed(name)), /instance/i, name);
  }
  const { launchArgs } = (await toolNamed('launch_game')).inputSchema.properties;
  assert.equal(launchArgs.description, 'Arguments appended to the launch, tokenized with shell-style quoting');
}

test('with no instance launcher, nothing in the list speaks of instances', async () => {
  await speaksOfNoInstance();
});

test('with an instance launcher still answering and no session id, nothing in the list speaks of instances', { skip: process.platform !== 'linux' }, async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'instances-')));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), 'launcher-bin-'));
  const saved = Object.fromEntries(['BROFORCE_INSTANCE_CMD', 'STUB_INSTANCES_ROOT', 'STUB_STAGE_ROOT'].map((key) => [key, process.env[key]]));
  const { argsHelpGraceMs } = configureLaunchTiming();
  t.after(async () => {
    await launcherRootKnown();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete process.env.CLAUDE_SESSION_ID;
    configureLaunchTiming({ argsHelpGraceMs });
    resetInstanceModeProbe();
    resetTargetResolution();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(binDir, { recursive: true, force: true });
  });
  await useStubLauncher({ session: 'tool-list-session-a41f', root, binDir });
  delete process.env.CLAUDE_SESSION_ID;
  configureLaunchTiming({ argsHelpGraceMs: 0 });
  resetInstanceModeProbe();
  resetTargetResolution();
  await speaksOfNoInstance();
});

test('wait_for_game reports which failure mode a timeout hit', { timeout: 30000 }, async (t) => {
  if (process.platform === 'linux') {
    setProcReader(fakeProcReader({}));
    t.after(() => setProcReader(null));
  }
  const running = await isGameRunning();
  const expected = { true: 'connection-refused', false: 'no-process', null: 'unknown' }[String(running)];

  const started = Date.now();
  const response = await handleToolCall({
    params: { name: 'wait_for_game', arguments: { timeout: 0.3, interval: 0.05 } },
  });
  const elapsed = Date.now() - started;

  const payload = JSON.parse(textOf(response));
  assert.equal(payload.success, false);
  assert.ok(payload.attempts >= 1, `expected at least one attempt, got ${payload.attempts}`);
  assert.equal(payload.state, expected, payload.message);

  const messageForState = {
    'no-process': /No Broforce process is running/,
    'connection-refused': /nothing accepted a connection/,
    'unknown': /process detection is unavailable/,
  };
  assert.match(payload.message, messageForState[expected]);
  // A host that black-holes the SYN burns the client's 5s connect timeout on the single attempt
  assert.ok(elapsed < 8000, `wait_for_game took ${elapsed}ms`);
});

test('wait_for_game still makes one attempt with a non-positive budget', { timeout: 30000 }, async (t) => {
  setProcReader(fakeProcReader({}));
  t.after(() => setProcReader(null));
  const response = await handleToolCall({
    params: { name: 'wait_for_game', arguments: { timeout: 0, interval: 0.05 } },
  });

  const payload = JSON.parse(textOf(response));
  assert.equal(payload.success, false);
  assert.equal(payload.attempts, 1);
  assert.ok(payload.lastError, 'a verdict with no attempt behind it has no lastError');
});

test('a non-numeric interval is refused rather than polled with', async () => {
  const response = await handleToolCall({
    params: { name: 'wait_for_game', arguments: { timeout: 0, interval: '3 seconds' } },
  });

  assert.equal(response.isError, true);
  assert.equal(textOf(response), 'Error: wait_for_game: interval must be a number, got "3 seconds"');
});

test('unusable poll budgets fall back instead of producing NaN deadlines', () => {
  const defaults = { budgetMs: 60000, intervalMs: 3000 };
  for (const bad of [NaN, undefined, null, '60s', {}, [], -1]) {
    assert.deepEqual(resolvePollBudget(bad, bad), defaults, `budget ${JSON.stringify(bad)} did not fall back`);
  }

  assert.deepEqual(resolvePollBudget(0, 10), { budgetMs: 0, intervalMs: 250 }, 'the interval has a floor');
  assert.deepEqual(resolvePollBudget(1500, 500), { budgetMs: 1500, intervalMs: 500 });
});

test('the server announces a tool list that changes', () => {
  assert.deepEqual(SERVER_CAPABILITIES.tools, { listChanged: true });
});

test('the script catalog stays out of the tool list, and list_scripts and the resource list every script', async () => {
  const { buildScriptCatalog, listCSharpScripts } = await import('../lib/script-library.js');
  const { scripts } = await listCSharpScripts();
  const list = JSON.stringify(await buildToolList());
  const catalog = await buildScriptCatalog();
  const listed = JSON.parse(textOf(await handleToolCall({ params: { name: 'list_scripts' } }))).scripts.map((s) => s.name);

  assert.ok(scripts.some((s) => /\bscenario\b/.test(s.tags)), 'the library ships scenario scripts');
  for (const script of scripts) {
    assert.ok(!list.includes(`- ${script.name}:`), `${script.name} is in the tool list`);
    assert.ok(catalog.includes(`- ${script.name}:`), `${script.name} is missing from the catalog resource`);
    assert.ok(listed.includes(script.name), `${script.name} is missing from list_scripts`);
  }
});

test('launch_game describes launchArgs tokenizing by the server platform', async (t) => {
  const launchArgsText = async () => (await toolNamed('launch_game')).inputSchema.properties.launchArgs.description;

  assert.match(await launchArgsText(), /shell-style quoting/);
  setServerPlatform('win32');
  t.after(() => setServerPlatform());
  const onWindows = await launchArgsText();
  assert.match(onWindows, /tokenized the Windows way/);
  assert.doesNotMatch(onWindows, /shell-style/);
});

test('the tool list stays within its size limits on Linux and Windows', async (t) => {
  t.after(() => setServerPlatform());
  for (const platform of ['linux', 'win32']) {
    setServerPlatform(platform);
    const tools = await buildToolList();
    const sizes = tools.map((tool) => ({ name: tool.name, size: JSON.stringify(tool).length }));

    for (const { name, size } of sizes) {
      assert.ok(size <= MAX_TOOL_CHARS, `${name} is ${size} chars on ${platform}, over the ${MAX_TOOL_CHARS}-char limit`);
    }

    const total = sizes.reduce((sum, { size }) => sum + size, 0);
    const largest = [...sizes]
      .sort((a, b) => b.size - a.size)
      .slice(0, 3)
      .map(({ name, size }) => `${name} (${size})`)
      .join(', ');
    assert.ok(
      total <= MAX_TOTAL_CHARS,
      `tool list is ${total} chars on ${platform}, over the ${MAX_TOTAL_CHARS}-char limit; largest tools: ${largest}`,
    );
  }
});

test('the argument check reads the same schemas the tool list carries', async () => {
  const { toolArguments } = await import('../index.js');
  const tools = await buildToolList();
  assert.deepEqual(
    [...toolArguments()].sort(),
    tools.map((tool) => [tool.name, tool.inputSchema.properties ?? {}]).sort(),
  );
});
