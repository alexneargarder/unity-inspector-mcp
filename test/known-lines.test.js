import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { accountLaunch, knownLinesFiles, loadKnownLines } = await import('../lib/check/accounting.js');
const { INCLUDE_SOURCES } = await import('../lib/script-include.js');

const repo = fileURLToPath(new URL('..', import.meta.url));
const knownLines = loadKnownLines(knownLinesFiles(repo));
const line = (id) => knownLines.find((known) => known.id === id);
const verdict = (message, lines) => {
  const player = [message, ...lines, ' ', '(Filename:  Line: -1)', ''].join('\n');
  return accountLaunch({ launch: 1, logs: {}, texts: { player: `${player}\n`, umm: null, output: null }, knownLines }).entries[0].known;
};
const at = (frame) => `   at ${frame}`;

const INDEX = 'IndexOutOfRangeException: Array index is out of range.';
const ADD = at('BlockPiece Block.AddBlockPiece(BlockPiece[] prefabs, bool isBackgroundMesh, bool isCentreTile)');
const BROKEN = at('void DirtBlock.ShowBrokenBackground(BlockBackgroundPrefabs prefabs, bool isBackground, bool isForeground, bool isEarth, bool isBrick)');
const FIRST = at('void DirtBlock.FirstFrame()');
const FOREGROUND = at('void DirtBlock.ShowForeground(bool isEarth, bool isBrick, bool onlyEdges)');
const COLLAPSE = [
  ADD, BROKEN, at('void DirtBlock.ShowBrokenBackground()'), at('void Block.SetCollapsedVisuals()'),
  at('void Block.ActuallyCollapse(float xI, float yI, bool collapseBlocksAround)'), at('void Block.Collapse(float xI, float yI, float chance)'),
  at('void Block.DamageInternal(int damage, float xI, float yI)'), at('void Block.Damage(DamageObject damgeObject)'),
  'UnityEngine.GameObject:SendMessage(String, Object, SendMessageOptions)', 'UnityEngine.GameObject:SendMessage(String, Object)',
  'MapController:Damage_Networked(MonoBehaviour, GameObject, Int32, DamageType, Single, Single, Single, Single)',
  'Projectile:ProjectileApplyDamageToBlock(GameObject, Int32, DamageType, Single, Single)', 'Projectile:Bounce(RaycastHit)',
  'Projectile:HitHorizontalWalls()', 'Projectile:HitWalls()', 'Projectile:RunProjectile(Single)', 'RocketBombardment:RunProjectile(Single)', 'RocketBombardment:Update()',
];

const ROUTED = [
  ADD, BROKEN, at('void DirtBlock.ShowBrokenBackground()'), at('void Block.SetCollapsedVisuals()'), at('void Block.DestroyBlockInternal(bool CollapseBlocksAround)'),
  'UnityEngine.Component:SendMessage(String, Object, SendMessageOptions)', 'UnityEngine.Component:SendMessage(String, SendMessageOptions)',
  'MapController:BurnGround_Local(Single, Single, Single, Int32)', 'System.Reflection.MonoMethod:InternalInvoke(Object, Object[], Exception&)',
  'System.Reflection.MonoMethod:Invoke(Object, BindingFlags, Binder, Object[], CultureInfo)',
  'System.MonoType:InvokeMember(String, BindingFlags, Binder, Object, Object[], ParameterModifier[], CultureInfo, String[])',
  'System.Type:InvokeMember(String, BindingFlags, Binder, Object, Object[])', 'MonoMod.Utils.DynamicMethodDefinition:StaticRPCObject.Execute_Patch0(StaticRPCObject)',
  'RPCController:RouteRPCObject(RPCObject, Boolean)', 'RPCController:SendRPC(PID, Object, MethodInfo, Boolean, Boolean, Boolean, Boolean, Boolean, Object[])',
  'Networking.Networking:RPC(PID, RpcSignature`4, Single, Single, Single, Int32, Boolean)', 'RocketBombardment:MakeEffects(Boolean, Single, Single, Boolean, Vector3, Vector3)',
  'Projectile:Bounce(RaycastHit)', 'RocketBombardment:Update()',
];

test("the game's own block-piece index error is known on every game chain it takes", () => {
  for (const lines of [
    [ADD, BROKEN, FIRST],
    COLLAPSE,
    ROUTED,
    [ADD, FOREGROUND, FIRST, at('void Map.Start()')],
    [ADD, FOREGROUND, FIRST, at('void BrickBlock.FirstFrame()'), at('void Map.Start()')],
  ]) assert.equal(verdict(INDEX, lines), 'block-piece-prefab-index', lines.join(' | '));
});

test('a mod or inspector frame anywhere in the block-piece chain, or no sender below a SendMessage, leaves the error new', () => {
  for (const [index, frame] of [
    [1, at('BlockPiece SomeMod.Blocks.CustomBlock.AddPieces()')],
    [3, at('bool Utility_Mod.HarmonyPatches+DirtBlock_ShowBrokenBackground_Patch.Prefix(DirtBlock __instance)')],
    [5, at('void TestVanDammeAnimExtensions.Explode(TestVanDammeAnim bro)')],
    [7, at('void LevelSeed.SeedLevelParticles()')],
    [10, 'SomeMod.Explosions:Blast(Vector3)'],
    [COLLAPSE.length, 'BroMakerLib.CustomObjects.Bros.CustomHero:Update()'],
  ]) {
    const lines = [...COLLAPSE.slice(0, index), frame, ...COLLAPSE.slice(index)];
    assert.equal(verdict(INDEX, lines), null, lines.join(' | '));
  }
  assert.equal(verdict(INDEX, COLLAPSE.slice(0, 10)), null);
  assert.equal(verdict(INDEX, [...ROUTED.slice(0, 12), 'SomeMod.Net:CallGame(Object)', ...ROUTED.slice(12)]), null);
});

const ATTACH = 'MissingMethodException: The best match for method AttachMe has some invalid parameter.';
const SEND = [
  at('object MonoType.InvokeMember(string name, BindingFlags invokeAttr, Binder binder, object target, object[] args, ParameterModifier[] modifiers, CultureInfo culture, string[] namedParameters)'),
  at('object UnityEngine.SetupCoroutine.InvokeMember(object behaviour, string name, object variable)'),
  'UnityEngine.GameObject:SendMessage(String, Object, SendMessageOptions)', 'UnityEngine.GameObject:SendMessage(String, Object)',
];

test("a doodad's AttachMe sent to a ground object that is not a Block is known from a game sender, and new from a mod's", () => {
  assert.equal(verdict(ATTACH, [...SEND, 'Doodad:AttachUpwards()', 'Doodad:AttachDoodadToGround()', 'Doodad:SetupFirstFrame()', 'Doodad:Update()']), 'doodad-attach-me-non-block');
  assert.equal(verdict(ATTACH, [...SEND, 'Drunken_Broster.MeleeItems.ShootableCircularDoodad:Attach()', 'Doodad:Update()']), null);
});

test("the exit-time projectile null reference is credited to the patched Map.RemoveProjectile it reached, in either trace form", () => {
  const NULL_REF = 'NullReferenceException: Object reference not set to an instance of an object';
  const unindented = [
    '[Manager] Destroying when exit.',
    `[Unity] <color=red>${NULL_REF}</color>`,
    '[Unity] <color=red>Stack trace:',
    '(wrapper dynamic-method) MonoMod.Utils.DynamicMethodDefinition.Map.RemoveProjectile_Patch1 (Projectile) <0x0003d>',
    'Projectile.DeregisterProjectile () <0x00014>',
    'Projectile.OnDestroy () <0x00016>',
    '</color>',
    NULL_REF,
    'at (wrapper dynamic-method) MonoMod.Utils.DynamicMethodDefinition.Map.RemoveProjectile_Patch1 (Projectile) <0x0003d>',
    'at Projectile.DeregisterProjectile () <0x00014>',
    'at Projectile.OnDestroy () <0x00016>',
    '',
    ' ',
    '(Filename:  Line: -1)',
    '',
    '',
  ].join('\n');
  const indented = [
    NULL_REF,
    '  at MonoMod.Utils.DynamicMethodDefinition.Map.RemoveProjectile_Patch1 (.Projectile projectile) [0x00000] in <filename unknown>:0 ',
    '  at Projectile.DeregisterProjectile () [0x00000] in <filename unknown>:0 ',
    '  at Projectile.OnDestroy () [0x00000] in <filename unknown>:0 ',
    ' ',
    '(Filename:  Line: -1)',
    '',
    '',
  ].join('\n');
  for (const player of [unindented, indented]) {
    const { entries } = accountLaunch({ launch: 1, logs: {}, texts: { player, umm: null, output: null }, knownLines });
    assert.deepEqual(entries.map(({ source, frame, known }) => ({ source, frame, known })), [{ source: 'Unity', frame: 'Map.RemoveProjectile', known: 'map-ondestroy-nulls-lists' }], player);
  }
});

const STACK_LINES = ['block-piece-prefab-index', 'doodad-attach-me-non-block'];
const stackOf = (name) => ({
  'block-piece-prefab-index': `Block.AddBlockPiece < DirtBlock.FirstFrame < ${name}.Run < Map.Start`,
  'doodad-attach-me-non-block': `MonoType.InvokeMember < UnityEngine.SetupCoroutine.InvokeMember < UnityEngine.GameObject:SendMessage < ${name}:Run < Doodad:Update`,
});

const files = (dir, ext) => readdirSync(path.join(repo, dir), { withFileTypes: true, recursive: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(ext)).map((entry) => path.join(entry.parentPath, entry.name));

test("every global type this repo's C# declares is refused by the game-frame stacks", () => {
  const included = new Set(Object.values(INCLUDE_SOURCES));
  const names = new Set(Object.keys(INCLUDE_SOURCES));
  for (const file of [...files('lib', '.cs'), ...files('scripts/csharp', '.cs')].filter((file) => !included.has(file))) {
    const source = readFileSync(file, 'utf-8');
    if (/^namespace\s/m.test(source)) continue;
    for (const [, name] of source.matchAll(/^(?:(?:public|internal|static|sealed|abstract|partial)\s+)*(?:class|struct|enum|interface)\s+([A-Za-z_]\w*)/gm)) names.add(name);
  }
  for (const file of files('lib', '.js')) {
    for (const [, prefix] of readFileSync(file, 'utf-8').matchAll(/(?:class|struct)\s+([A-Za-z_]\w*)\$\{/g)) names.add(`${prefix}a1b2c3`);
  }
  assert.ok(names.has('LevelSeed') && names.has('ClipRecorder') && names.has('WatchField'), [...names].join(', '));
  for (const id of STACK_LINES) {
    assert.ok(line(id).stackRegex.test(stackOf('Doodad')[id]), `${id} refuses a game frame`);
    for (const name of names) assert.equal(line(id).stackRegex.test(stackOf(name)[id]), false, `${id} takes ${name}`);
  }
  const doodad = line('doodad-attach-me-non-block').stackRegex;
  const repeated = (name) => `${stackOf('Doodad')['doodad-attach-me-non-block']} < ${name}:Run`;
  assert.ok(doodad.test(repeated('Doodad')), 'doodad-attach-me-non-block refuses a game frame after Doodad:Update');
  for (const name of names) assert.equal(doodad.test(repeated(name)), false, `doodad-attach-me-non-block takes ${name} after Doodad:Update`);
});

test('the game-frame stacks name the one game-frame pattern at each place they take a game frame, and no known-lines file copies it', () => {
  const file = path.join(repo, 'scripts', 'checks', 'known-lines.json');
  const gameFrame = JSON.parse(readFileSync(file, 'utf-8')).patterns['game-frame'];
  assert.deepEqual(STACK_LINES.map((id) => line(id).stack.split('(?: < (?&game-frame))').length - 1), [1, 2]);
  for (const known of files('scripts/checks', '.json')) {
    const text = readFileSync(known, 'utf-8');
    assert.equal(text.split(JSON.stringify(gameFrame).slice(1, -1)).length - 1, known === file ? 1 : 0, known);
  }
});
