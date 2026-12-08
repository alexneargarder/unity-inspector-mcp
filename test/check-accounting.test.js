import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const { accountLaunch, loadKnownLines } = await import('../lib/check/accounting.js');
const { copyLaunchArchive } = await import('../lib/check/archive.js');

const PLAYER_LOG = '[Manager] Initialize.\n[BroMaker] [Error] the fixture failed\n';

async function archiveOf(t, { logs, files }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'check-accounting-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const archive = path.join(root, 'instance', 'launches', '1');
  await fs.mkdir(archive, { recursive: true });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(archive, name), text);
  await fs.writeFile(path.join(archive, 'ended'), `${JSON.stringify({ endedAt: '2026-12-05T23:27:40.000Z', how: 'stop', logs })}\n`);
  const results = path.join(root, 'results');
  return { instanceDir: path.join(root, 'instance'), seq: 1, destDir: path.join(results, 'launches', '1', 'logs'), resultsRoot: results, placed: false };
}

test("a launch's missing Log.txt is accounted missing", async (t) => {
  const given = await archiveOf(t, { logs: 'missing:umm', files: { 'Player.log': PLAYER_LOG, 'launch.log': '' } });
  const { logs } = await copyLaunchArchive(given);
  assert.equal(logs.umm, 'missing');
  assert.equal(logs.player.path, 'launches/1/logs/Player.log');
});

const STACK_LINE = {
  id: 'dirt-edge-index',
  source: 'Unity',
  severity: 'exception',
  match: '^IndexOutOfRangeException: Array index is out of range\\.$',
  stack: '^Block\\.AddBlockPiece < DirtBlock\\.ShowBrokenBackground < DirtBlock\\.FirstFrame$',
  why: 'The fixture line',
};

const thrown = (...frames) => ['IndexOutOfRangeException: Array index is out of range.', ...frames.map((frame) => `   at ${frame}`), ' ', '(Filename:  Line: -1)', ''].join('\n');
const GAME_FRAMES = [
  'BlockPiece Block.AddBlockPiece(BlockPiece[] prefabs, bool isBackgroundMesh, bool isCentreTile)',
  'void DirtBlock.ShowBrokenBackground(BlockBackgroundPrefabs prefabs, bool isBackground, bool isForeground, bool isEarth, bool isBrick)',
  'void DirtBlock.FirstFrame()',
];

async function knownLinesFile(t, lines) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'check-known-lines-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'known-lines.json');
  await fs.writeFile(file, JSON.stringify(lines));
  return file;
}

const verdicts = (accounting) => accounting.entries
  .filter((entry) => entry.text.startsWith('IndexOutOfRangeException'))
  .map(({ frame, count, known }) => ({ frame, count, known }));

test("a known line's stack matches an entry whose whole stack it names, and never an Issue", async (t) => {
  const { severity, ...anySeverity } = STACK_LINE;
  const knownLines = loadKnownLines([await knownLinesFile(t, [anySeverity])]);
  const accounting = accountLaunch({
    launch: 1, logs: {}, texts: { player: `${thrown(...GAME_FRAMES)}\n`, umm: null, output: null }, knownLines,
    issues: [{ severity: 'error', mod: 'Unity', bro: null, message: 'IndexOutOfRangeException: Array index is out of range.', count: 1 }],
  });
  assert.deepEqual(verdicts(accounting), [{ frame: 'Block.AddBlockPiece', count: 1, known: 'dirt-edge-index' }]);
  assert.equal(accounting.issues[0].known, null);
});

test("a mod frame anywhere in an entry's stack fails a known line's stack that its credited frame alone would pass", async (t) => {
  const knownLines = loadKnownLines([await knownLinesFile(t, [STACK_LINE])]);
  const player = [
    thrown(...GAME_FRAMES),
    thrown(GAME_FRAMES[0], 'void SomeMod.Patches.ShowBrokenBackground_Prefix(DirtBlock __instance)', ...GAME_FRAMES.slice(1)),
    thrown(...GAME_FRAMES, 'void SomeMod.Spawner.Place(Block block)'),
  ].join('\n');
  const accounting = accountLaunch({ launch: 1, logs: {}, texts: { player, umm: null, output: null }, knownLines });
  assert.deepEqual(verdicts(accounting), [
    { frame: 'Block.AddBlockPiece', count: 2, known: null },
    { frame: 'Block.AddBlockPiece', count: 1, known: 'dirt-edge-index' },
  ]);
});

test("a known line's stack that does not compile is refused", async (t) => {
  const file = await knownLinesFile(t, [{ ...STACK_LINE, stack: '^Block\\.AddBlockPiece < (' }]);
  assert.throws(() => loadKnownLines([file]), (err) => err.problems.some((problem) => /\$\[0\]\.stack: does not compile/.test(problem)));
});

test("a known line's regular expressions name, as a group, the patterns any loaded known-lines file defines", async (t) => {
  const patterns = await knownLinesFile(t, { patterns: { dirt: 'DirtBlock\\.ShowBrokenBackground|DirtBlock\\.FirstFrame' }, lines: [] });
  const literal = { id: 'literal-use', match: '^\\(?&dirt\\)[(?&dirt)]$', why: 'The fixture line' };
  const lines = await knownLinesFile(t, [{ ...STACK_LINE, stack: '^Block\\.AddBlockPiece(?: < (?&dirt))+$' }, literal]);
  const knownLines = loadKnownLines([patterns, lines]);
  const player = [thrown(...GAME_FRAMES), thrown(...GAME_FRAMES, 'void SomeMod.Spawner.Place(Block block)')].join('\n');
  const accounting = accountLaunch({ launch: 1, logs: {}, texts: { player, umm: null, output: null }, knownLines });
  assert.deepEqual(verdicts(accounting), [
    { frame: 'Block.AddBlockPiece', count: 1, known: 'dirt-edge-index' },
    { frame: 'Block.AddBlockPiece', count: 1, known: null },
  ]);
  assert.equal(knownLines.find((line) => line.id === 'literal-use').regex.source, literal.match);
});

test('a known-lines pattern name no loaded file defines, two files define, or a pattern names is refused', async (t) => {
  const twice = { patterns: { 'dirt-frame': 'DirtBlock\\.FirstFrame' }, lines: [] };
  const files = [
    await knownLinesFile(t, twice),
    await knownLinesFile(t, { ...twice, patterns: { ...twice.patterns, nested: '(?&dirt-frame)' } }),
    await knownLinesFile(t, [{ ...STACK_LINE, stack: '^Block\\.AddBlockPiece < (?&no-such-frame)$' }]),
  ];
  assert.throws(() => loadKnownLines(files), (err) => {
    assert.deepEqual(err.problems, [
      `${files[1]}: pattern "dirt-frame" is also defined in ${files[0]}`,
      `${files[1]} $.patterns.nested: names (?&dirt-frame), but a pattern names no other pattern`,
      `${files[2]} $[0].stack: names (?&no-such-frame), a pattern no known-lines file defines`,
    ]);
    return true;
  });
});

const credits = (accounting) => accounting.entries.map(({ source, text, frame, known }) => ({ source, text, frame, known }));

test("a Unity exception whose unindented frames end in a blank line above its trailer keeps its frames and stack", async (t) => {
  const knownLines = loadKnownLines([await knownLinesFile(t, [{
    id: 'wave-puff',
    source: 'Unity',
    severity: 'exception',
    match: '^NullReferenceException: Object reference not set to an instance of an object$',
    stack: '^FlameWallExplosion\\.CreateFlashBangPoint < FlameWallExplosion\\.RunPoints < FlameWallExplosion\\.Update$',
    why: 'The fixture line',
  }])]);
  const player = [
    '[Unity Inspector Mod] [Script:wave-probe-check] throw 1 frame 2473 t 29.375: NullReference in FlameWallExplosion.CreateFlashBangPoint (int,int,int,int) <0x005fe>',
    'NullReferenceException: Object reference not set to an instance of an object',
    'at FlameWallExplosion.CreateFlashBangPoint (int,int,int,int) <0x005fe>',
    'at FlameWallExplosion.RunPoints () <0x005e8>',
    'at (wrapper dynamic-method) MonoMod.Utils.DynamicMethodDefinition.FlameWallExplosion.Update_Patch0 (FlameWallExplosion) <0x00106>',
    '',
    ' ',
    '(Filename:  Line: -1)',
    '',
    '',
  ].join('\n');
  const accounting = accountLaunch({ launch: 1, logs: {}, texts: { player, umm: null, output: null }, knownLines });
  assert.deepEqual(credits(accounting), [{
    source: 'Unity', text: 'NullReferenceException: Object reference not set to an instance of an object', frame: 'FlameWallExplosion.CreateFlashBangPoint', known: 'wave-puff',
  }]);
});

test("a mod's exception whose message ends in a blank line keeps the frames below it, in either log", async (t) => {
  const knownLines = loadKnownLines([await knownLinesFile(t, [])]);
  const message = "System.MethodAccessException: Method `BroMakerLib.Storages.BroMakerStorage:GetModByAssembly (System.Reflection.Assembly)' is inaccessible from method `Furibrosa.Furibrosa:RegisterNetworkPrefabs ()'";
  const player = [
    `[BroMakerLib][22:51:52] <color=red><b>[Exception]</b></color> <color=red>${message}`,
    '',
    '  at Furibrosa.Furibrosa.HarmonyPatches (HarmonyLib.Harmony harmony) [0x00000] in <filename unknown>:0 ',
    '  at BroMakerLib.BroMaker.ApplyBroPatches (HarmonyLib.Harmony harmony) [0x00000] in <filename unknown>:0 </color>',
    '[BroMakerLib][22:51:53] Finish Initialization',
    '',
  ].join('\n');
  const umm = [
    `[BroMakerLib][22:51:52] [Exception] ${message}`,
    '',
    '  at Furibrosa.Furibrosa.HarmonyPatches (HarmonyLib.Harmony harmony) [0x00000] in <filename unknown>:0 ',
    '  at BroMakerLib.BroMaker.ApplyBroPatches (HarmonyLib.Harmony harmony) [0x00000] in <filename unknown>:0 ',
    '[BroMakerLib][22:51:53] Finish Initialization',
    '',
  ].join('\n');
  for (const texts of [{ player, umm }, { player: null, umm }, { player, umm: null }]) {
    const accounting = accountLaunch({ launch: 1, logs: {}, texts: { ...texts, output: null }, knownLines });
    assert.deepEqual(credits(accounting), [{ source: 'BroMakerLib', text: message, frame: 'Furibrosa.Furibrosa.HarmonyPatches', known: null }], JSON.stringify(Object.keys(texts).filter((key) => texts[key])));
  }
});
