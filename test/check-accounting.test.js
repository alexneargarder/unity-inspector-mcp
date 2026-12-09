import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const { accountLaunch } = await import('../lib/check/accounting.js');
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

const credits = (accounting) => accounting.entries.map(({ source, text, frame }) => ({ source, text, frame }));

test("a Unity exception whose unindented frames end in a blank line above its trailer keeps its frames", () => {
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
  const accounting = accountLaunch({ launch: 1, logs: {}, texts: { player, umm: null, output: null } });
  assert.deepEqual(credits(accounting), [{
    source: 'Unity', text: 'NullReferenceException: Object reference not set to an instance of an object', frame: 'FlameWallExplosion.CreateFlashBangPoint',
  }]);
});

test("a mod's exception whose message ends in a blank line keeps the frames below it, in either log", () => {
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
    const accounting = accountLaunch({ launch: 1, logs: {}, texts: { ...texts, output: null } });
    assert.deepEqual(credits(accounting), [{ source: 'BroMakerLib', text: message, frame: 'Furibrosa.Furibrosa.HarmonyPatches' }], JSON.stringify(Object.keys(texts).filter((key) => texts[key])));
  }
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
    const { entries } = accountLaunch({ launch: 1, logs: {}, texts: { player, umm: null, output: null } });
    assert.deepEqual(entries.map(({ source, frame }) => ({ source, frame })), [{ source: 'Unity', frame: 'Map.RemoveProjectile' }], player);
  }
});
