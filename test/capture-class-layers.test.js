import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CLASS_LAYERS_DIR,
  DEFAULT_STATES_PATH,
  SCRIPT_PATH,
  STATES_COPY_NAME,
  UsageError,
  applyClassLayers,
  expectedSequence,
  loadClassLayers,
  probeCode,
  resolveOffsets,
  runCapture,
  validateStates,
} from '../lib/animation-capture.js';
import { UnityInspectorClient } from '../lib/unity-client.js';
import { startStubServer } from './support/stub-server.js';
import { captureGameHandler, probedPaths } from './support/capture-probe.js';

const CHAIN = ['Rambro', 'BroBase', 'TestVanDammeAnim'];

const entry = (name, extra = {}) => ({ name, setup: { health: 3 }, step: { values: [0] }, note: `${name} entry`, ...extra });

function writeNow(file, contents) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'capture-layers-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeLayers(dir, layers) {
  await fs.mkdir(dir, { recursive: true });
  for (const [file, states] of Object.entries(layers)) await fs.writeFile(path.join(dir, file), JSON.stringify({ states }));
}

async function sweep(t, { own = null, base = true, classLayers = {}, probe = { classes: CHAIN }, capture = { bro: { type: 'Rambro' }, errors: [], states: [] }, only = null }) {
  const dir = await tempDir(t);
  const classLayersDir = path.join(dir, 'classes');
  await writeLayers(classLayersDir, classLayers);
  const statesPaths = base ? [DEFAULT_STATES_PATH] : [];
  if (own) {
    await writeLayers(dir, { 'own.json': own });
    statesPaths.push(path.join(dir, 'own.json'));
  }
  const seen = [];
  const stub = await startStubServer(captureGameHandler({ probe, capture, writeFile: writeNow, seen }));
  const client = new UnityInspectorClient({ host: '127.0.0.1', port: stub.port });
  t.after(async () => { client.disconnect(); await stub.close(); });
  const out = path.join(dir, 'out');
  const options = { statesPaths, out, gameOut: out, timeoutMs: 5000, player: 0, only };
  const copied = async () => JSON.parse(await fs.readFile(path.join(out, STATES_COPY_NAME), 'utf-8'));
  return { run: () => runCapture(options, client, { pollMs: 5, classLayersDir }), seen, out, copied };
}

test('validateStates takes an offset naming row, col or both, a field or a Vector2Int part', () => {
  const offsets = [{ row: 'dancingFramesSheetPosition.y' }, { col: 'gunSpriteHangingFrame' }, { row: '_row', col: 'cell.x' }];
  for (const offset of offsets) {
    const { errors } = validateStates([entry('walk', { step: { values: [0, 1] }, expect: { row: 0, cols: [0, 1], offset } })]);
    assert.deepEqual(errors, [], JSON.stringify(offset));
  }
  const { errors } = validateStates([entry('held', { expectGun: { row: 1, col: 0, offset: { col: 'gunSpriteHangingFrame' } } })]);
  assert.deepEqual(errors, []);
});

test('validateStates refuses an offset that is not an object of row and col field paths', () => {
  const refused = [
    [null, /expect\.offset must be an object naming a row or col field path/],
    [['gunSpriteHangingFrame'], /expect\.offset must be an object/],
    ['gunSpriteHangingFrame', /expect\.offset must be an object/],
    [{}, /expect\.offset must name a row or col field path/],
    [{ col: 'gunSpriteHangingFrame', x: 'other' }, /expect\.offset takes only row and col, not x/],
    [{ col: 6 }, /expect\.offset col must be a field name, or a field name then \.x or \.y/],
    [{ row: 'cell.z' }, /row must be a field name/],
    [{ row: '1cell' }, /row must be a field name/],
    [{ col: 'a.b.c' }, /col must be a field name/],
    [{ row: 'cell.x', col: 'bad name' }, /expect\.offset col must be/],
  ];
  for (const [offset, message] of refused) {
    const { errors } = validateStates([entry('walk', { expect: { row: 0, col: 0, offset } })]);
    assert.equal(errors.length, 1, JSON.stringify(offset));
    assert.match(errors[0], message, JSON.stringify(offset));
    assert.match(errors[0], /^walk: /);
  }
  const gun = validateStates([entry('held', { expectGun: { row: 1, col: 0, offset: { col: '' } } })]);
  assert.match(gun.errors[0], /^held: expectGun\.offset col must be a field name/);
});

test('validateStates refuses an offset with no cell to add to: a col offset beside neither col nor cols, a row offset with no row', () => {
  const { errors } = validateStates([
    entry('no_columns', { expect: { sheet: 'main', row: 4, offset: { col: 'gunSpriteHangingFrame' } } }),
    entry('no_row', { expectGun: { sheet: 'gun', col: 0, offset: { row: 'dance.y' } } }),
    entry('neither', { expectGun: { sheet: 'gun', offset: { row: 'dance.y', col: 'dance.x' } } }),
    entry('held_row', { expect: { row: 0, col: 0, offset: { row: 'dance.y', col: 'dance.x' } } }),
    entry('walk_col', { step: { values: [0, 1] }, expect: { row: 0, cols: [0, 1], offset: { col: 'dance.x' } } }),
  ]);
  assert.deepEqual(errors, [
    'no_columns: expect.offset.col needs a col or cols in expect to add to',
    'no_row: expectGun.offset.row needs a row in expectGun to add to',
    'no_row: expectGun.row must be a number',
    'neither: expectGun.offset.col needs a col or cols in expectGun to add to',
    'neither: expectGun.offset.row needs a row in expectGun to add to',
  ]);
});

test('the bundled class layers validate, and a class layer folder holding anything but <ClassName>.json is refused', async (t) => {
  const bundled = await loadClassLayers(CLASS_LAYERS_DIR);
  for (const [className, states] of bundled) {
    assert.match(className, /^[A-Za-z_][A-Za-z0-9_]*$/);
    assert.ok(states.length > 0, `${className}.json holds no state`);
  }

  const dir = await tempDir(t);
  assert.deepEqual([...(await loadClassLayers(path.join(dir, 'missing')))], [], 'no folder is no class layers');

  await writeLayers(dir, { 'BroLee.json': [entry('idle')], 'Bro Lee.json': [entry('idle')] });
  await assert.rejects(loadClassLayers(dir), (err) => err instanceof UsageError
    && err.message.includes(path.join(dir, 'Bro Lee.json')) && /a class layer is named after a game class, then \.json/.test(err.message)
    && !err.message.includes(path.join(dir, 'BroLee.json')));

  await fs.rm(path.join(dir, 'Bro Lee.json'));
  await fs.writeFile(path.join(dir, 'README.md'), 'notes');
  await assert.rejects(loadClassLayers(dir), /README\.md: a class layer is named after a game class/);

  await fs.rm(path.join(dir, 'README.md'));
  await writeLayers(dir, { 'Rambro.json': [entry('idle', { expectGun: { row: 1, col: 0, offset: { col: 'x.w' } } })] });
  await assert.rejects(loadClassLayers(dir), /Rambro\.json is not a usable state list:\n {2}idle: expectGun\.offset col must be a field name/);
  await fs.rm(path.join(dir, 'Rambro.json'));
  assert.deepEqual([...(await loadClassLayers(dir)).keys()], ['BroLee']);
});

test('a class layer entry naming a state in neither shared list is refused at load, naming the file and the state', async (t) => {
  const dir = await tempDir(t);
  await writeLayers(dir, {
    'BroLee.json': [entry('idle'), entry('airdash_sid'), entry('dancing')],
    'Nebro.json': [entry('zipline_fireing')],
    'Rambro.json': [entry('running')],
  });
  await assert.rejects(loadClassLayers(dir), (err) => err instanceof UsageError
    && err.message.startsWith('A class layer names a state in neither base-states.json nor unplayed-states.json, so it could never apply:')
    && err.message.includes(`\n  ${path.join(dir, 'BroLee.json')}: "airdash_sid"\n  ${path.join(dir, 'Nebro.json')}: "zipline_fireing"`)
    && !err.message.includes('Rambro.json') && !/"idle"|"dancing"/.test(err.message));

  await fs.rm(path.join(dir, 'BroLee.json'));
  await fs.rm(path.join(dir, 'Nebro.json'));
  assert.deepEqual([...(await loadClassLayers(dir)).keys()], ['Rambro'], 'an unplayed-states.json name and a base name both load');
});

test('a sweep with a misspelled class layer state is refused before anything reaches the game', { timeout: 30000 }, async (t) => {
  const game = await sweep(t, { classLayers: { 'Rambro.json': [entry('idel')] } });
  await assert.rejects(game.run(), (err) => err instanceof UsageError && /could never apply:\n {2}.*Rambro\.json: "idel"$/.test(err.message));
  assert.deepEqual(game.seen, [], 'nothing was sent');
});

test('every bundled class layer entry pins a configuration field only beside a requires of the same value, and steps the gun past the RunGun threshold of every frame the firing states drive', async () => {
  const bundled = await loadClassLayers(CLASS_LAYERS_DIR);
  for (const [className, states] of bundled) {
    for (const state of states) {
      for (const [field, value] of Object.entries(state.setup ?? {})) {
        if (!/^can[A-Z]|^use[A-Z]\w*Frames$|^doRollOnLand$/.test(field)) continue;
        assert.deepEqual(state.requires?.[field], value, `${className}.${state.name}: pins ${field}, so it requires the bro's own ${field} to be ${value}`);
      }
      if (state.setup && 'bypassNewVoicesOnThisBro' in state.setup) {
        assert.deepEqual([state.name, state.setup.bypassNewVoicesOnThisBro], ['rolling', true], `${className}.${state.name}: only the roll's voice is bypassed`);
      }
      if (state.step?.before && 'gunCounter' in state.step.before) {
        assert.ok(state.step.before.gunCounter > 0.05, `${className}.${state.name}: one RunGun step, over BroveHeart's strict 0.05 threshold`);
      }
    }
  }
  assert.deepEqual([...bundled.get('BroCeasar').map((state) => state.name)].sort(),
    ['idle_ducking_firing', 'idle_firing', 'jumping_firing', 'rolling', 'running_firing', 'special_new', 'zipline_firing', 'zipline_hanging'],
    'a class with gun, roll and special corrections holds them all in its one file');
  assert.deepEqual(bundled.get('Xebro').map((state) => state.name), ['hanging_one_armed', 'hanging_firing', 'zipline_hanging', 'zipline_firing'],
    'Xebro keeps only the entries that move its columns');
});

test('class layers apply base-most first, replace only entries the shared lists gave, and never add a state', () => {
  const sharedIdle = entry('idle');
  const sharedRunning = entry('running');
  const sharedJump = entry('jumping');
  const ownRunning = entry('running', { note: 'the bro\'s own' });
  const states = [sharedIdle, ownRunning, sharedJump];
  const shared = new Set([sharedIdle, sharedRunning, sharedJump]);
  const layers = new Map([
    ['TestVanDammeAnim', [entry('idle', { note: 'TestVanDammeAnim idle' }), entry('running', { note: 'TestVanDammeAnim running' }), entry('jumping', { note: 'TestVanDammeAnim jumping' })]],
    ['BroBase', [entry('idle', { note: 'BroBase idle' })]],
    ['Rambro', [entry('not_listed')]],
    ['BroLee', [entry('jumping', { note: 'BroLee jumping' })]],
  ]);

  const { states: applied, applied: names } = applyClassLayers(states, shared, [...CHAIN].reverse(), layers);
  assert.deepEqual(applied.map((state) => state.note), ['BroBase idle', 'the bro\'s own', 'TestVanDammeAnim jumping'],
    'the derived class wins, the bro\'s own entry stays, and the list keeps its order');
  assert.deepEqual(names, [
    { class: 'TestVanDammeAnim', states: ['idle', 'jumping'] },
    { class: 'BroBase', states: ['idle'] },
    { class: 'Rambro', states: [] },
  ], 'only the swept bro\'s chain applies, and a layer naming no listed state replaces nothing');
  assert.deepEqual(states.map((state) => state.note), ['idle entry', 'the bro\'s own', 'jumping entry'], 'the merged list is left as it was');
});

test('offsets add the bro\'s own field values to the written row and columns', () => {
  const states = [
    entry('dancing', { step: { values: [0, 1, 2] }, expect: { sheet: 'main', row: 0, cols: [0, 2], offset: { row: 'dance.y', col: 'dance.x' } } }),
    entry('firing', { step: { values: [4, 3, 2, 1] }, expect: { row: 4, col: 23 }, expectGun: { sheet: 'gun', row: 1, cols: [3, 0], offset: { col: 'gunSpriteHangingFrame' } } }),
    entry('plain', { expect: { row: 2, col: 5 } }),
  ];
  const fields = { 'dance.x': { value: 15 }, 'dance.y': { value: 14 }, gunSpriteHangingFrame: { value: 12 } };
  const { states: resolved, offsets } = resolveOffsets(states, fields, 'BroLee');

  assert.deepEqual(offsets, { 'dance.y': 14, 'dance.x': 15, gunSpriteHangingFrame: 12 });
  assert.deepEqual(resolved[0].expect, { sheet: 'main', row: 14, cols: [15, 17] }, 'the offset is spent on the cells');
  assert.deepEqual(expectedSequence(resolved[0]), [[14, 15], [14, 16], [14, 17]]);
  assert.deepEqual(expectedSequence(resolved[1], 'expectGun'), [[1, 15], [1, 14], [1, 13], [1, 12]]);
  assert.deepEqual(expectedSequence(resolved[1]), [[4, 23], [4, 23], [4, 23], [4, 23]]);
  assert.equal(resolved[2], states[2], 'a state with no offset is passed on as it is');
  assert.deepEqual(states[0].expect.offset, { row: 'dance.y', col: 'dance.x' }, 'the written list is left as it was');

  assert.throws(
    () => resolveOffsets(states, { 'dance.x': { value: 15 }, 'dance.y': { problem: 'holds dance as a Vector3, not a Vector2Int' } }, 'BroLee'),
    (err) => err.message.startsWith('The expectation offsets could not be read off BroLee, so nothing was swept:')
      && err.message.includes('dancing: expect.offset.row names dance.y, but BroLee holds dance as a Vector3, not a Vector2Int')
      && err.message.includes('firing: expectGun.offset.col names gunSpriteHangingFrame, but BroLee gave no value for it'),
  );
});

test('the class probe resolves the bro and its fields the way the capture script does', async () => {
  const code = probeCode({ player: 2, paths: ['gunSpriteHangingFrame', 'dancingFramesSheetPosition.x'] });
  assert.deepEqual(probedPaths(code), ['gunSpriteHangingFrame', 'dancingFramesSheetPosition.x']);
  assert.match(code, /HeroController\.players\.Length <= 2\)/);
  assert.match(code, /var slot = HeroController\.players\[2\];/);
  assert.match(code, /TestVanDammeAnim character = slot\.character;/);
  assert.match(code, /AccessTools\.Field\(type, name\);\n.*AccessTools\.Field\(type, "_" \+ name\);/);
  assert.match(code, /t != typeof\(UnityEngine\.MonoBehaviour\); t = t\.BaseType/);
  assert.doesNotMatch(code, /\benum\b|<[A-Z]\w*>/, 'no enum or generic declaration in execute_code');
  assert.match(code, /type\.GetProperty\("CurrentVariant"\);[\s\S]*type\.GetProperty\("Info"\);[\s\S]*GetField\("VariantCount"\);[\s\S]*\(int\)count\.GetValue\(info\) > 1\)/,
    'the variant is read only off a BroMaker bro with more than one');

  const script = await fs.readFile(SCRIPT_PATH, 'utf-8');
  assert.match(script, /Player slot = HeroController\.players\[player\];[\s\S]*?return slot\.character;/, 'the script still takes the slot\'s character');
  assert.match(script, /Type type = character\.GetType\(\);\n\s*FieldInfo field = AccessTools\.Field\(type, name\);\n\s*if \(field == null\) field = AccessTools\.Field\(type, "_" \+ name\);/,
    'the script still resolves a field on the character\'s chain, retried with a leading underscore');
});

test('a sweep applies its class layers to the shared list, keeps the bro\'s own entries, and filters with only afterwards', { timeout: 30000 }, async (t) => {
  const game = await sweep(t, {
    own: [entry('running', { note: 'the bro\'s own running' })],
    classLayers: {
      'TestVanDammeAnim.json': [entry('idle', { note: 'TestVanDammeAnim idle' }), entry('running', { note: 'TestVanDammeAnim running' }), entry('pushing', { note: 'TestVanDammeAnim pushing' })],
      'BroBase.json': [entry('idle', { note: 'BroBase idle' })],
      'BroLee.json': [entry('idle', { note: 'BroLee idle' })],
    },
    only: ['running', 'idle'],
  });
  const result = await game.run();

  assert.deepEqual(result.states.map((state) => [state.name, state.note]), [['idle', 'BroBase idle'], ['running', 'the bro\'s own running']],
    'merged-list order, the most derived layer, the bro\'s own layer, and only the states named');
  const copied = await game.copied();
  assert.deepEqual(copied.states.map((state) => state.note), ['BroBase idle', 'the bro\'s own running'], 'the script sweeps the corrected list');
  assert.deepEqual(copied.params.classLayers, result.classLayers);
  assert.equal(copied.params.class, 'Rambro');
  assert.deepEqual(result.classLayers, [{ class: 'TestVanDammeAnim', states: ['idle', 'pushing'] }, { class: 'BroBase', states: ['idle'] }]);
  assert.equal(result.broClass, 'Rambro');
  assert.match(result.report, /^- Class layers applied: TestVanDammeAnim \(idle, pushing\); BroBase \(idle\)$/m);
  assert.match(result.report, /^- Offsets: none$/m);

  const methods = game.seen.map((request) => request.method);
  const probe = methods.lastIndexOf('execute_code');
  assert.ok(probe > methods.indexOf('game_state') && probe < methods.indexOf('execute_script'), 'the probe runs at readiness, before the script');
});

test('only naming a state the merged list lacks is refused before the game, even when a class layer has it', { timeout: 30000 }, async (t) => {
  const game = await sweep(t, { base: false, own: [entry('own_only')], classLayers: { 'Rambro.json': [entry('idle')] }, only: ['idle'] });
  await assert.rejects(game.run(), (err) => err instanceof UsageError && /only names "idle", not in the merged state list/.test(err.message));
  assert.deepEqual(game.seen, [], 'nothing was sent');
});

test('a sweep checks each frame against the cells its offsets resolve to, and names the values in the reply and report', { timeout: 30000 }, async (t) => {
  const held = entry('held_gun', {
    step: { values: [0, 1] },
    expect: { sheet: 'main', row: 0, cols: [0, 1], offset: { row: 'dance.y', col: 'dance.x' } },
    expectGun: { sheet: 'gun', row: 1, col: 0, offset: { col: 'gunSpriteHangingFrame' } },
  });
  const frames = [
    { step: 0, body: { row: 14, col: 15 }, gun: { row: 1, col: 12 } },
    { step: 1, body: { row: 14, col: 16 }, gun: { row: 1, col: 12 } },
  ];
  const game = await sweep(t, {
    base: false,
    own: [held],
    probe: { classes: ['BroLee', 'BroBase', 'TestVanDammeAnim'], fields: { 'dance.x': 15, 'dance.y': 14, gunSpriteHangingFrame: 12 } },
    capture: { bro: { type: 'BroLee' }, errors: [], states: [{ name: 'held_gun', skipped: null, frames }] },
  });
  const result = await game.run();

  assert.equal(result.outcome.status, 'done');
  assert.equal(result.summary.mismatches, 0, result.report);
  assert.deepEqual(result.offsets, { 'dance.y': 14, 'dance.x': 15, gunSpriteHangingFrame: 12 });
  assert.match(result.report, /^- Offsets: dance\.y = 14, dance\.x = 15, gunSpriteHangingFrame = 12$/m);
  assert.match(result.report, /\| held_gun \| 2 \| main row 14 cols 15-16 \| gun row 1 cols 12 \| main row 14 cols 15-16; gun row 1 col 12 held ✓ \|/);
  const copied = await game.copied();
  assert.deepEqual(copied.states[0].expectGun, { sheet: 'gun', row: 1, col: 12 });
  assert.deepEqual(copied.params.offsets, result.offsets);
  const probe = game.seen.find((request) => request.method === 'execute_code' && probedPaths(request.params.code).length > 0);
  assert.deepEqual(probedPaths(probe.params.code), ['dance.y', 'dance.x', 'gunSpriteHangingFrame'], 'the probe reads each path once');
});

test('a probe that cannot read the bro fails the run before any state, giving the game back', { timeout: 30000 }, async (t) => {
  const game = await sweep(t, { probe: { error: 'player 0 has no character' } });
  await assert.rejects(game.run(), /^Error: The class probe could not read player 0's bro \(player 0 has no character\), so nothing was swept$/);
  const methods = game.seen.map((request) => request.method);
  assert.ok(!methods.includes('execute_script'), 'no script was started');
  assert.match(game.seen[game.seen.length - 1].params.code, /SetData\("UnityInspector\.AnimationCapture\.Live", null\)/, 'the claim was released last');
  await assert.rejects(fs.access(path.join(game.out, STATES_COPY_NAME)), 'no state list was written for the script');
});

test('an offset field the bro lacks, or holds as another type, fails the run before any state, naming the state and path', { timeout: 30000 }, async (t) => {
  const own = [
    entry('held_gun', { expectGun: { row: 1, col: 0, offset: { col: 'noSuchField' } } }),
    entry('dancing', { expect: { row: 0, col: 0, offset: { row: 'gunSpriteHangingFrame' } } }),
  ];
  const game = await sweep(t, { base: false, own, probe: { classes: CHAIN, fields: { gunSpriteHangingFrame: { problem: 'holds gunSpriteHangingFrame as a Single, not an int' } } } });
  await assert.rejects(game.run(), (err) => err.message.startsWith('The expectation offsets could not be read off Rambro, so nothing was swept:')
    && err.message.includes('held_gun: expectGun.offset.col names noSuchField, but Rambro has no field noSuchField')
    && err.message.includes('dancing: expect.offset.row names gunSpriteHangingFrame, but Rambro holds gunSpriteHangingFrame as a Single, not an int'));
  assert.ok(!game.seen.some((request) => request.method === 'execute_script'), 'no script was started');
});

test('a sweep whose script swept another class than the probe read fails, and the report says so', { timeout: 30000 }, async (t) => {
  const game = await sweep(t, { base: false, own: [entry('idle')], capture: { bro: { type: 'BroLee' }, errors: [], states: [] } });
  const result = await game.run();
  assert.equal(result.outcome.status, 'error');
  assert.match(result.outcome.message, /^the sweep ran on a BroLee, but the class probe read a Rambro/);
  assert.match(result.report, /^- Class mismatch: the sweep ran on a BroLee, but the class probe read a Rambro/m);
});
