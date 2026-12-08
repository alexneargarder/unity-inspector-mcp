import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { INCLUDE_SOURCES, LEVEL_SEED_RESIDENT_SLOT, LEVEL_SEED_RESTORE_SLOT, LEVEL_SEED_UNHOOK_CODE, classSource, includeClasses } = await import('../lib/script-include.js');

const NAMES = ['PlainBackdrop', 'SceneCrop'];
const script = (tail) => `public class Host : MonoBehaviour\n{\n    private int field;\n${tail}}\n`;

test('includeClasses puts each named class in place of its include line and changes nothing else', () => {
  const backdrop = classSource('PlainBackdrop');
  const crop = classSource('SceneCrop');
  assert.equal(backdrop, `public class PlainBackdrop\n{\n${readFileSync(INCLUDE_SOURCES.PlainBackdrop, 'utf-8')}}\n`);

  const included = includeClasses(script('\n    // #include PlainBackdrop\n\t// #include SceneCrop \n'), NAMES);
  assert.equal(included, script(`\n${backdrop}\n${crop}\n`));
  assert.equal(includeClasses(script('    // #include SceneCrop\n    // #include PlainBackdrop\n'), NAMES), script(`${crop}\n${backdrop}\n`),
    'the lines may come in either order');
  assert.equal(includeClasses(script(''), []), script(''), 'a script with no includes is left alone');
});

test('the LevelSeed include expands to a class seeding both of the game\'s random sources', () => {
  const seed = classSource('LevelSeed');
  assert.equal(includeClasses('// #include LevelSeed\n', ['LevelSeed']), `${seed}\n`);
  assert.match(seed, /^public class LevelSeed\n\{\n/);
  assert.match(seed, /public static void Set\(int seed\)/);
  assert.match(seed, /global::Networking\.Networking\.SetSeed\(seed\)/);
  assert.match(seed, /typeof\(NonDeterministicRandom\), "random"/);
  assert.ok(seed.includes(`public const string ResidentSlot = "${LEVEL_SEED_RESIDENT_SLOT}";`), 'the server deactivates the resident the class names');
  assert.ok(seed.includes(`public const string RestoreSlot = "${LEVEL_SEED_RESTORE_SLOT}";`), 'the server restores what Set held from the slot the class fills');
});

test('LevelSeed puts the statics no level load resets back to their launch values at the seeded load, refusing in Set one that is gone', () => {
  const seed = classSource('LevelSeed');
  const set = seed.slice(seed.indexOf('public static void Set(int seed)'), seed.indexOf('public static void SeedSpawns('));
  const awake = seed.slice(seed.indexOf('private static void SeededLevelAwake()'), seed.indexOf('public static float LevelTime()'));
  for (const entry of ['Doodad:flipCount:0', 'PolymorphicAI:laughIndex:0', 'EffectsController:meleeStrikeYScale:1', 'Map:unitOffsetCount:0',
    'MapController:currentDeadMooksInScene:0', 'TriggerManager:destroyOffscreenPlayers:False', 'Rogueforce.ValueOrchestrator:currentBroDamageMultiplier:1',
    'Brostbuster.Slimer:overrideBloodColor:0', 'Swap_Bros_Mod.Main:cooldown:0']) {
    assert.ok(seed.includes(`"${entry}"`), entry);
  }
  assert.match(seed, /if \(type == null && mods\) continue;[\s\S]*if \(field == null \|\| !field\.IsStatic\) throw new Exception\("no static field "/, 'a mod that is absent is skipped, a member that is gone fails');
  const own = seed.slice(seed.indexOf('public static void Set(int seed)'), seed.indexOf('public static string InstallStep('));
  assert.ok(own.indexOf('RunInstall(-1)') > 0 && own.indexOf('RunInstall(-1)') < own.indexOf('SetSeed(seed)'), 'Set finishes the install, whose first stage checks every entry, before it changes anything');
  assert.match(seed, /InstallStages = \{ ResolveInstall, /);
  assert.match(seed, /private static bool ResolveInstall\(Func<bool> tick\)\n\s*\{\n\s*launchFields\.Clear\(\);[\s\S]*ResolveStatics\(LaunchStatics, false, launchFields, launchValues\);/);
  assert.doesNotMatch(set, /launchFields\[i\]\.SetValue/, 'nothing is reset while the level before the seeded load still runs');
  assert.ok(awake.indexOf('launchFields[i].SetValue(null, launchValues[i])') > awake.indexOf('replayPending = false;'));
  assert.match(awake, /if \(!World\.Generation\.MapGenV4\.ProcGenGameMode\.isEnabled \|\| GameState\.Instance\.loadMode != MapLoadMode\.Generated\)\n\s*\{\n\s*for \(int i = 0; i < rogueforceFields\.Count; i\+\+\)/,
    'a Rogueforce level keeps its mode and perks');
  assert.match(awake, /for \(int i = 1; i < HeroController\.PIDS\.Length; i\+\+\)\n\s*\{\n\s*if \(HeroController\.IsPlayerPlaying\(i\) != savedPlaying\[i\] \|\| HeroController\.playerControllerIDs\[i\] != savedControllers\[i\]\n\s*\|\| HeroController\.GetPlayerName\(i\) != savedNames\[i\] \|\| HeroController\.PIDS\[i\] != savedPids\[i\]\) continue;\n\s*clearedSlots\[i\] = true;\n\s*HeroController\.SetIsPlaying\(i, false\);/,
    'player 0 stays joined, and only a slot as it stood at the run\'s start is cleared');
  assert.match(awake, /shrapnel\.FrameCounter = int\.MinValue;\n\s*ShrapnelCounter\.SetValue\(shrapnel, int\.MinValue\);/);
  assert.match(awake, /progress\.freedBros = HeroUnlockController\.heroUnlockIntervals\.Keys\.Max\(\) \+ 1;/);
});

test('LevelSeed holds the run-start state once per run and pins the Swap Bros selection there unless told not to, and Set leaves the selection to the steps, with saves skipped', () => {
  const seed = classSource('LevelSeed');
  const set = seed.slice(seed.indexOf('public static void Set(int seed)'), seed.indexOf('public static void Hold(bool pin = true)'));
  const hold = seed.slice(seed.indexOf('public static void Hold(bool pin = true)'), seed.indexOf('public static void SeedSpawns('));
  const restore = seed.slice(seed.indexOf('private static void RestoreProgress()'), seed.indexOf('public class ClockTick : MonoBehaviour'));
  assert.match(hold, /^public static void Hold\(bool pin = true\)\n\s*\{\n\s*if \(AppDomain\.CurrentDomain\.GetData\(RestoreSlot\) is Action\) return;/, 'a filled slot is never overwritten');
  assert.match(hold, /int rambro = swap == null \|\| !pin \? 0 : [\s\S]*\.IndexOf\("Rambro"\);\n\s*if \(rambro < 0\)\n\s*\{\n\s*throw new Exception\("Swap Bros Mod's bro list holds no Rambro, whom a seeded run starts every player as\. Put Rambro back in Swap Bros Mod's bro list: /,
    'a pinning hold without Rambro is refused before anything changes, naming what to change; an unpinned one needs no Rambro');
  assert.match(hold, /savedSwapSelection = selection == null \? null : \(int\[\]\)selection\.Clone\(\);[\s\S]*SetData\(StartSlot, new object\[\] \{ savedPlaying, savedControllers, savedNames, savedPids, clearedSlots \}\);\n\s*AppDomain\.CurrentDomain\.SetData\(RestoreSlot, \(Action\)RestoreProgress\);\n\s*if \(pin && selection != null\)\n\s*\{\n\s*for \(int i = 0; i < selection\.Length; i\+\+\) selection\[i\] = rambro;/,
    'the selection is pinned at the run start, once it is held, only by a pinning hold');
  assert.match(set, /savedPlaying = \(bool\[\]\)start\[0\];[\s\S]*clearedSlots = \(bool\[\]\)start\[4\];/, 'Set reads the slot in the order the hold fills it');
  assert.match(set, /^public static void Set\(int seed\)[\s\S]*Hold\(\);/, 'Set holds and pins itself when no run start was held');
  assert.doesNotMatch(set, /selection\[i\] = rambro/, 'a selection the run\'s steps made stays');
  assert.match(restore, /if \(!clearedSlots\[i\] \|\| HeroController\.IsPlayerPlaying\(i\) \|\| HeroController\.players\[i\] != null\) continue;/, 'only a slot the seeded load cleared, while still empty, is put back');
  assert.equal(seed.match(/LoadedType\("Swap_Bros_Mod\.Main"\)/g).length, 1, 'a run walks the assemblies for Swap Bros Mod once');
  assert.match(hold, /Type swap = LoadedType\("Swap_Bros_Mod\.Main"\);[\s\S]*swapMain = swap;\n\s*int\[\] selection = SwapSelection\(swap\);/);
  assert.match(restore, /Array\.Copy\(savedSwapSelection, SwapSelection\(swapMain\), savedSwapSelection\.Length\);/, 'the restore reads the selection through the type its run\'s hold found');
  assert.match(set, /PatchOnce\(hook, spawnTargets, unrebuiltUnits, AccessTools\.Method\(typeof\(PlayerProgress\), "Save"\), new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "SkipSave"\)\), null, null\)/,
    'under the hook id');
  const esc = (text) => text.replace(/[.()[\]{}]/g, '\\$&');
  assert.match(LEVEL_SEED_UNHOOK_CODE, new RegExp(`^try \\{ var restore = System\\.AppDomain\\.CurrentDomain\\.GetData\\("${esc(LEVEL_SEED_RESTORE_SLOT)}"\\) as System\\.Action; if \\(restore != null\\) restore\\(\\); `
    + `System\\.AppDomain\\.CurrentDomain\\.SetData\\("${esc(LEVEL_SEED_RESTORE_SLOT)}", null\\); \\} finally \\{ var resident = System\\.AppDomain\\.CurrentDomain\\.GetData\\("${esc(LEVEL_SEED_RESIDENT_SLOT)}"\\) as object\\[\\]; `
    + `if \\(resident != null\\) \\(\\(System\\.Type\\)resident\\[1\\]\\)\\.GetMethod\\("Deactivate"\\)\\.Invoke\\(null, null\\); \\}$`),
    'the removal restores what was held, then deactivates the resident even when the restore throws');
  assert.doesNotMatch(LEVEL_SEED_UNHOOK_CODE, /Unpatch|Harmony/, 'the removal never unpatches');
});

test('LevelSeed seeds the particle systems a seeded level loads and makes, the recorder and the sweep those they make, and each release comes before its clock guard', () => {
  const seed = classSource('LevelSeed');
  const level = seed.slice(seed.indexOf('private static void SeedLevelParticles('), seed.indexOf('private static uint LevelParticleSeed('));
  assert.match(level, /if \(system\.gameObject\.scene == level && system\.useAutoRandomSeed\) Reseed\(system, LevelParticleSeed\("scene:" \+ ParticlePath\(system\.transform\)\)\);/,
    'only the level\'s own scene instances that draw their own seed');
  assert.match(seed, /private static void EndCreation\(object __state, UnityEngine\.Object __result\)\n\s*\{\n.*\n\s*if \(active && particlesKeyed\) SeedParticles\(__result, system => LevelParticleSeed\("made:" \+ system\.name\)\);/);

  const recorder = readFileSync(new URL('../lib/clip-recorder.cs', import.meta.url), 'utf-8');
  assert.match(recorder, /GameObject created = ObjectOf\(__result\);\n\s*if \(created == null\) return;\n\s*LevelSeed\.SeedParticles\(created, /, 'the recorder seeds what the plan creates');
  assert.match(recorder, /HarmonyMethod created = new HarmonyMethod\(AccessTools\.Method\(typeof\(ClipRecorder\), "Created"\)\);\n\s*foreach \(Type\[\] overload in LevelSeed\.InstantiateOverloads\)\n\s*\{\n\s*try\n\s*\{\n\s*harmony\.Patch\(AccessTools\.Method\(typeof\(UnityEngine\.Object\), "Instantiate", overload\), postfix: created\);/,
    'the recorder follows every Instantiate overload with Created');
  const restore = recorder.slice(recorder.indexOf('private void RestoreClockAndRandom()'));
  assert.ok(restore.indexOf('LevelSeed.ReleaseParticles();') > 0 && restore.indexOf('LevelSeed.ReleaseParticles();') < restore.indexOf('if (!clockHeld) return;'), 'released even when the clock was never held');

  const sweep = readFileSync(new URL('../lib/animation-capture/animation-capture.cs', import.meta.url), 'utf-8');
  assert.match(sweep, /foreach \(Type\[\] overload in LevelSeed\.InstantiateOverloads\)\n\s*\{\n\s*Patch\(AccessTools\.Method\(typeof\(UnityEngine\.Object\), "Instantiate", overload\), null, seedParticles, /);
  assert.match(sweep, /private static void SeedMadeParticles\(UnityEngine\.Object __result\)\n\s*\{\n\s*if \(SweepLive\(\)\) LevelSeed\.SeedParticles\(__result, /, 'the sweep seeds what a step creates');
  const release = sweep.slice(sweep.indexOf('private void ReleaseClock()'));
  assert.ok(release.indexOf('LevelSeed.ReleaseParticles();') > 0 && release.indexOf('LevelSeed.ReleaseParticles();') < release.indexOf('if (!timeScaleHeld) return;'), 'released even when the clock was never held');
});

test('LevelSeed gives every particle system it, the recorder or the sweep seeded its own seed setting back at each release and at the run\'s restore', () => {
  const seed = classSource('LevelSeed');
  const restore = seed.slice(seed.indexOf('private static void RestoreProgress()'), seed.indexOf('public class ClockTick : MonoBehaviour'));
  const release = seed.slice(seed.indexOf('public static void ReleaseParticles()'), seed.indexOf('public static void ReturnSeeds()'));
  assert.match(seed, /private static void Reseed\(ParticleSystem system, uint seed\)\n\s*\{\n\s*if \(system\.useAutoRandomSeed\)\n\s*\{\n\s*HashSet<ParticleSystem> seeded = AppDomain\.CurrentDomain\.GetData\(SeededSlot\) as HashSet<ParticleSystem>;\n\s*if \(seeded == null\) AppDomain\.CurrentDomain\.SetData\(SeededSlot, seeded = new HashSet<ParticleSystem>\(\)\);\n\s*seeded\.Add\(system\);\n\s*\}\n\s*Restart\(system, false, seed\);/,
    'every compile of the class records into the one AppDomain set');
  assert.equal(seed.match(/useAutoRandomSeed = /g).length, 2, 'only Restart and the held restore set a system\'s seed mode');
  assert.match(seed, /public static void ReturnSeeds\(\)\n\s*\{\n\s*HashSet<ParticleSystem> seeded = AppDomain\.CurrentDomain\.GetData\(SeededSlot\) as HashSet<ParticleSystem>;\n\s*if \(seeded == null\) return;\n\s*foreach \(ParticleSystem system in seeded\)\n\s*\{\n\s*if \(system != null && !system\.useAutoRandomSeed\) Restart\(system, true, 0u\);\n\s*\}\n\s*seeded\.Clear\(\);/);
  assert.match(release, /system\.randomSeed = heldSeeds\[i\];\n\s*if \(heldAuto\[i\]\) system\.useAutoRandomSeed = true;/, 'a held system gets its seed and its seed mode back');
  assert.match(release, /heldAuto\.Clear\(\);\n\s*ReturnSeeds\(\);\n\s*\}/, 'after the held seeds go back');
  assert.match(restore, /ReturnSeeds\(\);\n\s*\}\s*$/, 'the run\'s restore returns what the seeded level seeded');
});

test('LevelSeed seeds every declared Awake and Start of a unit, their own draws apart from what they call or create', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /private static bool InstallHooks\(Func<bool> tick\)\n\s*\{\n\s*Harmony hook = new Harmony\(HookId\);\n\s*int before = unrebuiltUnits\.Count;\n\s*PatchSpawns\(hook, true, unrebuiltUnits\);/, 'a level load keys each spawn by its position too');
  assert.match(seed, /ResetSpawns\(seed, true\);\n\s*switchOffPending = false;/);
  assert.match(seed, /PatchSpawns\(hook, false, unrebuiltUnits\);\n\s*PinVariant\(hook, unrebuiltUnits\);/, 'the sweep keys its spawns by class alone');
  assert.match(seed, /typeof\(TestVanDammeAnim\)\.IsAssignableFrom\(type\)[\s\S]*new\[\] \{ "Awake", "Start" \}/);
  assert.match(seed, /PatchOnce\(hook, patched, added, method, seed, end, own\)/);
  assert.match(seed, /foreach \(Type\[\] overload in InstantiateOverloads\)\n\s*\{\n\s*PatchOnce\(hook, spawnTargets, added, AccessTools\.Method\(typeof\(UnityEngine\.Object\), "Instantiate", overload\), isolate, restore, null\);\n\s*\}\n\s*PatchOnce\(hook, spawnTargets, added, AccessTools\.Method\(typeof\(GameObject\), "AddComponent", new\[\] \{ typeof\(Type\) \}\), isolate, restore, null\);/);
  assert.doesNotMatch(seed, /"Instantiate", new\[\] \{ typeof\(T\)|Instantiate[^\n]*MakeGenericMethod/, 'no closed generic Instantiate<T> is patched');
});

test('LevelSeed seeds each spawn\'s flex power draw, BroMaker\'s found by name, keyed by method, player and count', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /PatchOnce\(hook, spawnTargets, added, AccessTools\.Method\(typeof\(Player\), "InstantiateHero"\), flex, endFlex, own\);/);
  assert.match(seed, /LoadedType\("BroMakerLib\.Loaders\.LoadHero"\);\n\s*System\.Reflection\.MethodInfo assign = loadHero == null \? null : AccessTools\.Method\(loadHero, "AssignFlexPower"\);\n\s*if \(assign != null\) PatchOnce\(hook, spawnTargets, added, assign, flex, endFlex, own\);/,
    'a game without BroMaker gets the game\'s own draw seeded alone');
  assert.match(seed, /string key = CountedKey\(__originalMethod\.Name \+ ":" \+ \(heroSpawn \?\? "P" \+ \(hero != null \? hero\.playerNum : \(int\)__args\[1\]\)\)\);\n\s*UnityEngine\.Random\.State outside = UnityEngine\.Random\.state;\n\s*UnityEngine\.Random\.InitState\(Hash\(key\)\);\n\s*ownStreams\.Add\(UnityEngine\.Random\.state\);\n\s*UnityEngine\.Random\.state = outside;/,
    'only the method\'s own draws take the seeded stream, and the game\'s state is left as it was');
  assert.match(seed, /private static void EndFlex\(bool __state\)\n\s*\{\n\s*if \(__state\) ownStreams\.RemoveAt\(ownStreams\.Count - 1\);/);
});

test('LevelSeed keys a level\'s bro spawns by player and that player\'s spawn count, never by class count', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /if \(byPosition\)\n\s*\{\n\s*PatchOnce\(hook, spawnTargets, added, AccessTools\.Method\(typeof\(Player\), "SpawnHero"\), new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "EnterHeroSpawn"\)\),\n\s*new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "LeaveHeroSpawn"\)\), null\);/,
    'only a level seed counts hero spawns; the sweep\'s hook keeps class-alone keys');
  assert.match(seed, /heroSpawns\.Clear\(\);\n\s*heroSpawn = null;/, 'the count starts again at every SeedSpawns gate-on');
  assert.match(seed, /__state = heroSpawn;\n\s*if \(!active\) return;\n\s*int earlier;\n\s*heroSpawns\.TryGetValue\(__instance\.playerNum, out earlier\);\n\s*heroSpawns\[__instance\.playerNum\] = earlier \+ 1;\n\s*heroSpawn = "P" \+ __instance\.playerNum \+ "\/" \+ earlier;/);
  assert.match(seed, /private static void LeaveHeroSpawn\(string __state\)\n\s*\{\n\s*if \(active\) heroSpawn = __state;/);
  assert.match(seed, /GetType\(\)\.FullName\n\s*\+ \(heroSpawn != null \? ":" \+ heroSpawn : keyByPosition \? "@"/, 'a unit created inside SpawnHero takes the spawn\'s key in place of its position');
});

test('LevelSeed empties the effect pools\' banks at the seeded load only', () => {
  const seed = classSource('LevelSeed');
  const awake = seed.slice(seed.indexOf('private static void SeededLevelAwake()'), seed.indexOf('public static float LevelTime()'));
  const guard = awake.indexOf('replayPending = false;');
  assert.ok(guard > 0 && awake.indexOf('if (!replayPending) return;') < guard);
  assert.ok(awake.indexOf('UnityEngine.Object.Destroy(banked.gameObject);') > guard, 'after the first-load guard, in the Map.Awake prefix');
  assert.match(awake, /Pools\.GetValue\(owner\) as Dictionary<UnityEngine\.Object, Effects\.EffectPool>;[\s\S]*PoolBank\.GetValue\(pool\)[\s\S]*bank\.Clear\(\);/);
  assert.doesNotMatch(awake, /_alive|DestroyAll|ReturnAll/, 'live effects are left to their holders');
  const set = seed.slice(seed.indexOf('public static void Set(int seed)'), seed.indexOf('public static void SeedSpawns('));
  assert.doesNotMatch(set, /PoolBank|replayKey\.SetValue/, 'a Set whose load never lands changes nothing on the current level');
  assert.match(set, /Type replay = LoadedType\("Utility_Mod\.HarmonyPatches"\);\n\s*replayKey = replay == null \? null : AccessTools\.Field\(replay, "lastReplayedLevelKey"\);/, 'resolved in the install, once per resident');
  assert.match(awake, /if \(replayKey != null\) replayKey\.SetValue\(null, ""\);/);
  assert.doesNotMatch(awake, /TypeByName|LoadedType|AccessTools\.|GetAssemblies/, 'the prefix, which runs on every seeded run, looks nothing up');
});

test('LevelSeed pins every BroMaker variant pick, found by name', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /Type hero = LoadedType\("BroMakerLib\.CustomObjects\.Bros\.CustomHero"\);\n\s*if \(hero == null\) return;/,
    'a game without BroMaker gets the seeding alone');
  assert.match(seed, /!hero\.IsAssignableFrom\(type\)\) continue;\n\s*System\.Reflection\.MethodInfo method = type\.GetMethod\("GetVariant", Declared, null, Type\.EmptyTypes, null\);/,
    'every GetVariant declared on CustomHero or a subclass, so an override (Brostbuster\'s) is pinned too');
  assert.match(seed, /AccessTools\.Method\(typeof\(LevelSeed\), "PinnedVariant"\)\);[\s\S]*PatchOnce\(hook, spawnTargets, added, method, pinned, null, null\);/);
  assert.match(seed, /private static bool PinnedVariant\(ref int __result\)\n\s*\{\n\s*if \(!active\) return true;\n\s*__result = pinnedVariant;\n\s*return false;/, 'while the gate is on the pick never runs, so no live instance steers it');
});

test('includeClasses takes a CRLF script, keeping each replaced line\'s carriage return as a multiline replace does', () => {
  const crlf = script('\n    // #include PlainBackdrop\n    // #include SceneCrop\n').replace(/\n/g, '\r\n');
  const multiline = (source, name) => source.replace(new RegExp(`^[ \\t]*// #include ${name}[ \\t]*$`, 'm'), () => classSource(name));
  assert.equal(includeClasses(crlf, NAMES), multiline(multiline(crlf, 'PlainBackdrop'), 'SceneCrop'));
});

test('includeClasses refuses a missing, repeated or unasked include line', () => {
  assert.throws(() => includeClasses(script('    // #include PlainBackdrop\n'), NAMES),
    { message: 'The script has no "// #include SceneCrop" line to take the SceneCrop class' });
  assert.throws(() => includeClasses(script('    field = 1; // #include SceneCrop\n    // #include PlainBackdrop\n'), NAMES),
    { message: 'The script has no "// #include SceneCrop" line to take the SceneCrop class' }, 'only a whole line includes');
  assert.throws(() => includeClasses(script('    // #include PlainBackdrop\n    // #include SceneCrop\n    // #include SceneCrop\n'), NAMES),
    { message: 'The script has more than one "// #include SceneCrop" line' });
  assert.throws(() => includeClasses(script('    // #include PlainBackdrop\n    // #include SceneCrop\n    // #include Other\n'), NAMES),
    { message: 'The script includes "Other", which is not one of PlainBackdrop, SceneCrop' });
});

test('includeClasses refuses an include line with the script\'s own code after it', () => {
  assert.throws(() => includeClasses(script('    // #include PlainBackdrop\n    private int later;\n    // #include SceneCrop\n'), NAMES),
    { message: 'The script has code after its "// #include PlainBackdrop" line: the include lines must close its class' });
  assert.throws(() => includeClasses(script('    // #include PlainBackdrop\n    // #include SceneCrop\n') + 'public class After {}\n', NAMES),
    { message: 'The script has code after its "// #include PlainBackdrop" line: the include lines must close its class' });
});

test('the included sources declare no enum and no generic type', () => {
  for (const [name, file] of Object.entries(INCLUDE_SOURCES)) {
    const source = readFileSync(file, 'utf-8');
    assert.doesNotMatch(source, /\benum\b/, `${name} declares no enum`);
    assert.doesNotMatch(source, /\b(class|struct|interface|delegate)\b[^;{(\n]*</, `${name} declares no generic type`);
  }
});

const entries = (source, name) => {
  const at = source.indexOf(`string[] ${name} = {`);
  assert.ok(at >= 0, name);
  return [...source.slice(at, source.indexOf('};', at)).matchAll(/"([^"]+)"/g)].map((match) => match[1]);
};

test('no method the walk moves to the level clock is on ClockReaders, whose phase clock rewrites the same Time.time reads', () => {
  const seed = classSource('LevelSeed');
  for (const entry of entries(seed, 'IntervalReaders')) {
    assert.match(entry, /^[\w.+<>]+:[\w<>]+:\d+(\|\d+)*(:[^:]+)?$/, `${entry} is the game's Type:field:reads, each known build's reads joined by |, a static adding its launch value`);
  }
  assert.doesNotMatch(seed, /IntervalReflectors/, 'no mod method is listed by name');
  const clock = readFileSync(new URL('../lib/phase-clock.cs', import.meta.url), 'utf-8');
  assert.match(clock, /foreach \(string entry in LevelSeed\.ClockReaders\)/, 'the sweep\'s phase clock patches the one list the level seed checks against');
  assert.doesNotMatch(clock, /string\[\] ClockReaders/);
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /if \(level && phase\.TryGetValue\(name, out clock\)\)\n\s*\{\n\s*throw new Exception\(name \+ /, 'a method moved to the level clock and on ClockReaders fails the install, naming it and the list');
});

test('LevelSeed moves every method the walk finds touching a stored time onto the level clock or the held real clock as its own install stage', () => {
  const seed = classSource('LevelSeed');
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /foreach \(System\.Reflection\.MethodBase method in intervalMoves\.Concat\(realMoves\)\)\n\s*\{\n\s*if \(PatchOnce\(hook, spawnTargets, unrebuiltUnits, method, null, null, toStoredClocks\) && tick\(\)\) return false;/,
    'each move is one unit through PatchOnce, a method on both lists patched once, its target joining the caller rebuild');
  assert.match(move, /bool level = \(int\)method\[2\] > 0 && \(\(string\[\]\)method\[3\]\)\.Length > 0;\n\s*bool real = \(int\)method\[4\] > 0 && \(\(string\[\]\)method\[5\]\)\.Length > 0;/,
    'a method moves to a clock only when it reads that clock and touches a stored time of it');
  assert.match(move, /if \(real && heldByAudio\.Contains\(name\)\) real = false;/, 'a method on RealClockReaders keeps the held-audio resident\'s patch alone');
  assert.match(move, /if \(!part\[2\]\.Split\('\|'\)\.Contains\(count\.ToString\(\)\)\)\n\s*\{\n\s*throw new Exception\("the game's methods touching "/, 'a changed game method fails the install');
  assert.doesNotMatch(seed.slice(seed.indexOf('private static bool InstallHooks('), seed.indexOf('private static bool MoveIntervals(')), /ToStoredClocks/);
  const transpiler = seed.slice(seed.indexOf('private static IEnumerable<CodeInstruction> ToStoredClocks('), seed.indexOf('private static void SeedSpawn('));
  assert.match(transpiler, /IEnumerable<CodeInstruction> instructions, System\.Reflection\.MethodBase original\)/);
  assert.match(transpiler, /bool level = intervalMoves\.Contains\(original\);\n\s*bool real = realMoves\.Contains\(original\);/, 'each patched method takes only the clocks it was moved to');
  assert.match(transpiler, /if \(level && instruction\.operand as System\.Reflection\.MethodInfo == TimeGetter\) instruction\.operand = AccessTools\.Method\(typeof\(LevelSeed\), "LevelClockTime"\);\n\s*else if \(real && getter >= 0\) instruction\.operand = AccessTools\.Method\(typeof\(LevelSeed\), HeldRealClocks\[getter\]\);/);
  assert.match(move, /if \(realMoves\.Count > 0 && audioState == null\)\n\s*\{\n\s*audioState = \(object\[\]\)AppDomain\.CurrentDomain\.GetData\(AudioSlot\);\n\s*audioGates = \(bool\[\]\)audioState\[1\];/,
    'the held real clocks read the shared audio state even when another copy of the same hash installed the audio');
  const install = seed.slice(seed.indexOf('private static bool ResolveInstall('), seed.indexOf('private static bool InstallAudio('));
  assert.match(install, /if \(field == null\) throw new Exception\("IntervalReaders names "/, 'a listed field the game lacks fails the install');
  assert.match(install, /ResolveStatics\(statics\.ToArray\(\), false, stampFields, stampValues\);/, 'a static stored time resets through the launch statics\' resolver');
  assert.match(seed, /InstallStages = \{ ResolveInstall, WalkAssemblies, InstallAudio, InstallUnits, InstallHooks, MoveIntervals, InstallCallers \};/, 'the stored-time methods move after the audio install and before the callers are rebuilt');
  assert.doesNotMatch(move.slice(0, move.indexOf('\n    }\n')), /hook\.Patch\(|\.Patch\(/, 'MoveIntervals patches only through PatchOnce');
  const begin = seed.slice(seed.indexOf('private static void BeginInstall()'), seed.indexOf('private static bool RunInstall('));
  assert.match(begin, /intervalMoves\.Clear\(\);\n\s*realMoves\.Clear\(\);\n\s*intervalsResolved = false;\n\s*GameObject clock = GameObject\.Find\(ClockHostName\);\n\s*if \(clock != null\) UnityEngine\.Object\.DestroyImmediate\(clock\);\n/,
    'a new resident moves the methods again and drops a stale copy\'s clock host');
  assert.match(begin, /if \(clock != null\) UnityEngine\.Object\.DestroyImmediate\(clock\);\n\s*DropAlignment\(0\);\n\s*object\[\] audio = AppDomain\.CurrentDomain\.GetData\(AudioSlot\) as object\[\];\n\s*if \(audio != null && audio\.Length == AudioFields\) audio\[7\] = audio\[8\] = null;\n\s*installStage = 0;/,
    'a stale copy\'s window and alignment, which its dropped clock host would have ended, end with it');
});

test('IntervalReaders lists the stored times of every known build, a field one build lacks counting 0 reads there and leaving that build\'s census', () => {
  const seed = classSource('LevelSeed');
  assert.ok(entries(seed, 'IntervalReaders').includes('WorkshopCustomCampaignBrowser:lastListTime:0|3'), 'the Steam build\'s workshop list throttle, a field the GOG build lacks');
  const install = seed.slice(seed.indexOf('private static bool ResolveInstall('), seed.indexOf('private static bool InstallAudio('));
  assert.match(install, /System\.Reflection\.FieldInfo field = IntervalField\(part\);\n\s*if \(field == null && part\[2\]\.Split\('\|'\)\.Contains\("0"\)\) continue;\n\s*if \(field == null\) throw/,
    'a listed field the game lacks is skipped only when 0 is among its reads');
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /string\[\]\[\] known = IntervalReaders\.Select\(entry => entry\.Split\(':'\)\)\.Where\(part => IntervalField\(part\) != null\)\.ToArray\(\);\n\s*HashSet<string> listed = new HashSet<string>\(known\.Select\(/,
    'the census compared with the walk holds only the fields this build has');
  assert.match(move, /foreach \(string\[\] part in known\)/, 'only those fields\' reads are counted');
});

test('LevelSeed\'s level clock is the per-frame sum of deltaTime since the last seeded load, switched on there and off at the first load after the run, resetting the stored times that outlive a load', () => {
  const seed = classSource('LevelSeed');
  const body = (signature) => seed.slice(seed.indexOf(signature), seed.indexOf('\n    }\n', seed.indexOf(signature)));
  assert.match(body('private static double LevelSeconds()'), /if \(frame != levelClockFrame && !Time\.inFixedTimeStep\)\n\s*\{\n\s*levelClock \+= \(double\)Time\.deltaTime \* \(frame - levelClockFrame\);\n\s*levelClockFrame = frame;\n\s*levelClockMark = Time\.timeSinceLevelLoad;\n\s*\}\n\s*return levelClock;$/,
    'a read in a fixed step, where deltaTime is the fixed step, neither advances nor marks the frame');
  assert.match(seed, /public class ClockTick : MonoBehaviour\n\s*\{\n\s*private void LateUpdate\(\)\n\s*\{\n\s*LevelSeconds\(\);/, 'every frame adds its own deltaTime, whichever frames a moved method reads');
  assert.match(seed, /private const double LevelClockOrigin = 256\.0;/, 'a power of two above any gameplay cooldown, since a found field\'s thresholds cannot be listed');
  const stamps = body('private static void ResetStamps()');
  assert.match(stamps, /for \(int i = 0; i < stampFields\.Count; i\+\+\) stampFields\[i\]\.SetValue\(null, stampValues\[i\]\);/, 'the static stored times go back to their launch values');
  assert.match(stamps, /foreach \(System\.Reflection\.FieldInfo field in clearFields\)\n\s*\{\n\s*object held = field\.GetValue\(null\);\n\s*if \(held is Array\) Array\.Clear\(\(Array\)held, 0, \(\(Array\)held\)\.Length\);\n\s*else if \(held is System\.Collections\.IDictionary\) \(\(System\.Collections\.IDictionary\)held\)\.Clear\(\);\n\s*else if \(held is System\.Collections\.IList\) \(\(System\.Collections\.IList\)held\)\.Clear\(\);\n\s*\}/,
    'a static dictionary, list or array stored time is emptied with the launch statics, a null one left null');
  assert.match(stamps, /AppDomain\.CurrentDomain\.GetData\(SetAsideSlot\) as Dictionary<Effects\.EffectPool, List<Effects\.IPoolableEffect>>;\n\s*if \(setAside != null\) banks\.AddRange\(setAside\.Values\);/,
    'a recording\'s set-aside banks are emptied with the pools\' own, so its release puts back nothing stamped on the old clock');
  assert.match(stamps, /bank\.Clear\(\);/);
  const awake = body('private static void SeededLevelAwake()');
  assert.ok(awake.indexOf('ResetStamps();', awake.indexOf('switched = true;')) < awake.indexOf('if (!replayPending) return;'), 'every seeded load resets the stored times, not only the first after Set');
  const pool = readFileSync(new URL('../lib/fresh-pool.cs', import.meta.url), 'utf-8');
  assert.match(pool, /setAside = AppDomain\.CurrentDomain\.GetData\(LevelSeed\.SetAsideSlot\) as Dictionary<Effects\.EffectPool, List<Effects\.IPoolableEffect>>;\n\s*if \(setAside == null\) AppDomain\.CurrentDomain\.SetData\(LevelSeed\.SetAsideSlot, setAside = /,
    'every copy of FreshPool sets banks aside in the one slot the level seed empties');
  assert.match(awake, /\{\n\s*windowFrame = -1;\n\s*if \(!active\)\n\s*\{\n\s*if \(!switchOffPending\) return;\n\s*switchOffPending = false;\n\s*switched = false;\n\s*ResetStamps\(\);\n\s*return;\n\s*\}\n\s*levelClock = 0\.0;\n\s*levelClockFrame = Time\.frameCount;\n\s*levelClockMark = double\.NaN;\n\s*if \(clockHost == null\)\n\s*\{\n\s*clockHost = new GameObject\(ClockHostName\);\n\s*UnityEngine\.Object\.DontDestroyOnLoad\(clockHost\);\n\s*clockHost\.AddComponent<ClockTick>\(\);\n\s*\}\n\s*if \(Time\.captureFramerate > 0\)\n\s*\{[^}]*\}\n\s*switched = true;\n\s*ResetStamps\(\);\n/,
    'off the gate, only the first load after a run does anything: it puts the moved methods back on Time.time and resets the stored times they left');
  assert.match(body('private static float LevelClockTime()'), /\{\n\s*if \(!switched\) return Time\.time;\n\s*double seconds = LevelSeconds\(\);\n/,
    'the moved methods read Time.time until a seeded load switches them, and stay on the level clock until the load after the run');
  const deactivate = body('public static void Deactivate()');
  assert.match(seed, /private static IEnumerable<CodeInstruction> ToStoredClocks\([^]*?AccessTools\.Method\(typeof\(LevelSeed\), "LevelClockTime"\)/,
    'the moved methods call the resident\'s own clock, never the forwarding LevelTime');
  assert.doesNotMatch(deactivate, /levelClock|switched = /, 'the level clock runs on for the live level until the next load');
  assert.ok(deactivate.includes('switchOffPending = switched;'));
  assert.match(seed, /ResetSpawns\(seed, true\);\n\s*switchOffPending = false;\n\s*replayPending = true;\n\s*active = true;/, 'a Set inside a run\'s switched clock keeps it on');
});

test('LevelSeed finds the stored times in its own resumable visitor, keyed by its source hash, walking only the game and the mods and only files it has not seen', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /private const string StoredTimeSlot = "unity-inspector-mcp\.stored-times";/);
  const visitor = seed.slice(seed.indexOf('            StoredTimeSlot,'), seed.indexOf('(Action<object, int, Mono.Cecil.MethodDefinition>)', seed.indexOf('            StoredTimeSlot,')));
  assert.match(visitor, /return scan == null \|\| scan\.Length != 11 \|\| scan\[1\] as string != SourceHash \|\| !\(\(HashSet<string>\)scan\[2\]\)\.Contains\(file\);/,
    'a published scan is walked again only for a file it has not seen, and one of another shape or another copy\'s detector is walked anew');
  assert.match(visitor, /if \(earlier != null && \(earlier\.Length != 11 \|\| earlier\[1\] as string != SourceHash\)\) earlier = null;\n\s*HashSet<string> seen = earlier == null \? new HashSet<string>\(\) : new HashSet<string>\(\(HashSet<string>\)earlier\[2\]\);\n\s*seen\.UnionWith\(files\);/,
    'a new scan starts from a copy of the published one, so a stopped walk never changes what was published');
  assert.match(visitor, /return new object\[\] \{ modules, SourceHash, seen, copy\(3\), copy\(4\), copy\(5\), copy\(6\), copy\(7\), null, copy\(9\), copy\(10\) \};/, 'every collection the walk adds to is a copy');
  const visit = seed.slice(seed.indexOf('(Action<object, int, Mono.Cecil.MethodDefinition>)', seed.indexOf('            StoredTimeSlot,')), seed.indexOf('private static bool WalkAssemblies('));
  assert.match(visit, /string id = modules\[module\]\.FullyQualifiedName \+ "#" \+ method\.MetadataToken\.ToInt32\(\);/);
  assert.match(visit, /methods\[id\] = new object\[\]/, 'a method visited again replaces its entry, so a type a stopped walk visits twice counts once');
  assert.match(visit, /else methods\.Remove\(id\);/, 'and one a repeat visit finds nothing in leaves none');
  assert.match(visit, /\(\(Dictionary<string, object\[\]>\)scan\[4\]\)\[id\] = new object\[\]/);
  for (const code of ['Ldfld', 'Stfld', 'Ldsfld', 'Stsfld']) assert.ok(visit.includes(`Mono.Cecil.Cil.Code.${code}`), code);
  assert.match(seed, /private static readonly object\[\]\[\] WalkVisitors = \{\n\s*new object\[\]\n\s*\{\n\s*CallerIndexSlot,\n\s*\(Func<object, string, bool>\)\(\(published, file\) => published == null\),/,
    'the caller index is walked only while its slot is empty');
  assert.match(seed, /new object\[\]\n\s*\{\n\s*ValueInstancesSlot,\n\s*\/\/[^\n]*\n\s*\(Func<object, string, bool>\)\(\(published, file\) => published == null\),\n\s*\(Func<System\.Reflection\.Module\[\], string\[\], object, object>\)/,
    'the value-instances scan is walked only while its slot is empty');
  const walk = seed.slice(seed.indexOf('private static bool WalkAssemblies('), seed.indexOf('private static IEnumerable<CodeInstruction> Recompile('));
  assert.match(walk, /object published = AppDomain\.CurrentDomain\.GetData\(\(string\)visitor\[0\]\);\n\s*bool\[\] needs = files\.Select\(file => \(\(Func<object, string, bool>\)visitor\[1\]\)\(published, file\)\)\.ToArray\(\);\n\s*if \(!needs\.Any\(need => need\)\) continue;/,
    'a walk serves every visitor needing a file, and none once none does');
  assert.match(walk, /if \(!wants\.Any\(want => want\[at\[0\]\]\)\)\n\s*\{\n\s*at\[0\]\+\+;\n\s*\}/, 'a file no visitor needs is never read');
  assert.match(walk, /if \(wants\[i\]\[at\[0\]\]\) \(\(Action<object, int, Mono\.Cecil\.MethodDefinition>\)walked\[i\]\[3\]\)\(results\[i\], at\[0\], method\);/,
    'only a visitor needing the file reads its bodies');
  assert.equal(seed.match(/SetData\(StoredTimeSlot/g), null, 'only the walk fills the stored-time slot');
});

test('LevelSeed walks the stored times only in the install\'s sliced walk, an unsliced walk visiting every other visitor', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /InstallStages = \{ ResolveInstall, WalkAssemblies, /, 'the install drives the walk with its tick');
  assert.match(seed.slice(seed.indexOf('private static object[] CallerIndex()'), seed.indexOf('private static readonly object[][] WalkVisitors')), /WalkAssemblies\(null\);/, 'the caller index walks unsliced, for a caller outside the install');
  assert.match(seed.slice(seed.indexOf('public static List<string> PatchCallers('), seed.indexOf('public static void ForgetCallers(')), /if \(found == null\)\n\s*\{\n\s*WalkAssemblies\(null\);/,
    'the value instantiations walk unsliced, for a caller outside the install');
  assert.equal(seed.match(/WalkAssemblies\(/g).length, 3, 'only the install, the caller index and the value instantiations walk');
  const walk = seed.slice(seed.indexOf('private static bool WalkAssemblies('), seed.indexOf('private static IEnumerable<CodeInstruction> Recompile('));
  assert.match(walk, /foreach \(object\[\] visitor in WalkVisitors\)\n\s*\{\n\s*if \(tick == null && \(string\)visitor\[0\] == StoredTimeSlot\) continue;/,
    'a walk with no tick starts without the stored times');
  assert.match(walk, /if \(walk != null && tick == null && \(\(object\[\]\[\]\)walk\[3\]\)\.Any\(visitor => \(string\)visitor\[0\] == StoredTimeSlot\)\)\n\s*\{\n\s*object\[\] sliced = walk;\n\s*int\[\] kept = Enumerable\.Range\(0, \(\(object\[\]\[\]\)sliced\[3\]\)\.Length\)\.Where\(i => \(string\)\(\(object\[\]\[\]\)sliced\[3\]\)\[i\]\[0\] != StoredTimeSlot\)\.ToArray\(\);\n\s*walk = kept\.Length == 0 \? null : new object\[\] \{ sliced\[0\], sliced\[1\], sliced\[2\], kept\.Select\(i => \(\(object\[\]\[\]\)sliced\[3\]\)\[i\]\)\.ToArray\(\),\n\s*kept\.Select\(i => \(\(object\[\]\)sliced\[4\]\)\[i\]\)\.ToArray\(\), kept\.Select\(i => \(\(bool\[\]\[\]\)sliced\[5\]\)\[i\]\)\.ToArray\(\) \};\n\s*AppDomain\.CurrentDomain\.SetData\(WalkSlot, walk\);/,
    'a walk with no tick resuming the install\'s drops only the stored times, their unpublished results left for the install to walk again');
  assert.ok(walk.indexOf('if (walk != null && tick == null') < walk.indexOf('if (walk == null)'), 'the install\'s visitors are dropped before a walk with no tick reads a file');
});

test('LevelSeed counts a call to a getter or setter touching a stored time as touching it: as called, as an interface\'s explicit or implicit implementation, a virtual override or through another accessor', () => {
  const seed = classSource('LevelSeed');
  const visit = seed.slice(seed.indexOf('(Action<object, int, Mono.Cecil.MethodDefinition>)', seed.indexOf('            StoredTimeSlot,')), seed.indexOf('// A setter call, a ldstr naming a stored time'));
  assert.match(visit, /if \(called != null && \(code == Mono\.Cecil\.Cil\.Code\.Call \|\| code == Mono\.Cecil\.Cil\.Code\.Callvirt\)\)/, 'an interface or virtual accessor is called through callvirt');
  assert.match(visit, /else if \(called\.Name\.StartsWith\("get_", StringComparison\.Ordinal\) \|\| called\.Name\.StartsWith\("set_", StringComparison\.Ordinal\)\)/, 'a getter and a setter call both count');
  assert.match(visit, /if \(scope == "mscorlib" \|\| scope\.StartsWith\("System", StringComparison\.Ordinal\) \|\| scope\.StartsWith\("UnityEngine", StringComparison\.Ordinal\)\)/,
    'a framework property, which cannot touch a game or mod field, is never kept');
  assert.match(visit, /string key = called\.DeclaringType\.GetElementType\(\)\.FullName \+ "::" \+ called\.Name;/);
  assert.match(visit, /if \(!accessor \|\| !touches\) return;/, 'an accessor is kept when it touches a field, a name or a static, or calls another accessor');
  assert.match(visit, /method\.Overrides\.Select\(face => face\.DeclaringType\.GetElementType\(\)\.FullName \+ "::" \+ face\.Name\)/, 'an explicit implementation answers for the interface accessor it overrides');
  assert.match(visit, /method\.IsVirtual && !method\.IsNewSlot/, 'only an override answers for its base types\' accessor');
  const settle = seed.slice(seed.indexOf('// A setter call, a ldstr naming a stored time'), seed.indexOf('private static bool WalkAssemblies('));
  assert.match(settle, /List<string> keys = new List<string> \{ info\[0\] \+ "::" \+ info\[1\] \};\n\s*keys\.AddRange\(\(string\[\]\)info\[4\]\);/, 'an accessor answers for itself and what it explicitly implements');
  assert.match(settle, /for \(string up = baseOf\(\(string\)info\[0\]\); up != null; up = baseOf\(up\)\) keys\.Add\(up \+ "::" \+ info\[1\]\);/);
  assert.match(settle, /for \(string at = type; at != null && types\.ContainsKey\(at\); at = baseOf\(at\)\)\n\s*\{\n\s*faces\.AddRange\(\(string\[\]\)types\[at\]\[1\]\);/,
    'a public accessor implements the interfaces of its type and every type deriving from it, across assemblies');
  assert.match(settle, /foreach \(string accessor in inherited\) keysOf\[accessor\]\.Add\(face \+ "::" \+ accessors\[accessor\]\[1\]\);/);
  assert.match(settle, /foreach \(string setter in \(string\[\]\)entry\[10 \+ kind\]\)\n\s*\{\n\s*List<string> ids;\n\s*if \(!byKey\.TryGetValue\(setter, out ids\)\) continue;\n\s*foreach \(string at in ids\) found\.AddRange\(\(string\[\]\)accessors\[at\]\[5\]\);/,
    'a time passed to a setter, under any key it answers for, stores into the fields the setter stores');
  assert.match(settle, /for \(bool grew = true; grew;\)/, 'an accessor wrapping another accessor touches what that one touches');
  assert.match(settle, /if \(reads > 0 && time\.Length > 0 \|\| realReads > 0 && realTime\.Length > 0\) moved\[entry\.Key\] = /, 'a method moves with every field it reaches');
  assert.match(settle, /scan\[8\] = new object\[\] \{ moved, described\(0\), described\(1\) \};/);
  const walk = seed.slice(seed.indexOf('private static bool WalkAssemblies('), seed.indexOf('private static IEnumerable<CodeInstruction> Recompile('));
  assert.match(walk, /SetData\(\(string\)walked\[i\]\[0\], walked\[i\]\.Length > 4 \? \(\(Func<object, object>\)walked\[i\]\[4\]\)\(results\[i\]\) : results\[i\]\);/,
    'the stored times settle only once every file is walked, and only what settled is published');
});

test('the install fails on any difference between IntervalReaders and the game\'s stored times the walk finds, naming each field', () => {
  const seed = classSource('LevelSeed');
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /string\[\] unlisted = times\.Where\(time => \(bool\)time\.Value\[2\] && \(string\)time\.Value\[0\] == game && !listed\.Contains\(time\.Key\)\)\.Select\(time => named\(time\.Key\)\)\.ToArray\(\);/,
    'a field the game stores a time in that the list lacks, one a mod alone stores in counting for neither side');
  assert.match(move, /string\[\] lost = listed\.Where\(key => !times\.ContainsKey\(key\) \|\| !\(bool\)times\[key\]\[2\]\)\.Select\(named\)\.ToArray\(\);/, 'and a listed field the game no longer stores a time in');
  assert.match(move, /if \(unlisted\.Length > 0 \|\| lost\.Length > 0\)\n\s*\{\n\s*throw new Exception\("IntervalReaders differs from the game's stored times: "/);
  assert.match(move, /if \(real && inGame && !heldByAudio\.Contains\(name\) && !unheld\.Contains\(name\)\) unheld\.Add\(name\);/, 'a game method the walk moves to real time must be on RealClockReaders');
  assert.match(move, /if \(unheld\.Count > 0\) throw new Exception\("RealClockReaders lacks the game's "/);
  assert.ok(move.indexOf('throw new Exception("IntervalReaders differs') < move.indexOf('intervalMoves.Add(resolved)'), 'the census fails before anything moves');
});

test('the install puts every static stored time the game does not list back to its launch value at each gated level load, failing on one it cannot find', () => {
  const seed = classSource('LevelSeed');
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /foreach \(KeyValuePair<string, object\[\]> time in times\.Concat\(\(Dictionary<string, object\[\]>\)settled\[2\]\)\)\n\s*\{\n\s*if \(!\(bool\)time\.Value\[1\]\) continue;/,
    'a static stored on either clock, by the game or a mod');
  assert.match(move, /Type type = owner == null \? null : owner\.Assembly\.GetType\(time\.Key\.Substring\(0, split\)\.Replace\('\/', '\+'\)\);/, 'found in the assembly the walk named, a nested type by its runtime name');
  assert.match(move, /if \(field == null \|\| !field\.IsStatic\) throw new Exception\("no static field "/);
  assert.match(move, /if \(stampFields\.Any\(reset => reset\.DeclaringType == field\.DeclaringType && reset\.Name == field\.Name\)\) continue;/, 'a listed game static keeps its listed launch value');
  assert.match(move, /if \(type\.ContainsGenericParameters\)\n\s*\{\n\s*if \(!unreset\.Contains\(named\(time\.Key\)\)\) unreset\.Add\(named\(time\.Key\)\);\n\s*continue;/, 'an open generic type\'s static cannot be set');
  assert.match(move, /stampFields\.Add\(field\);\n\s*stampValues\.Add\(Convert\.ChangeType\(time\.Value\[3\], field\.FieldType, System\.Globalization\.CultureInfo\.InvariantCulture\)\);/,
    'the walk\'s launch value, in the field\'s own type, joins the statics ResetStamps puts back');
  const settle = seed.slice(seed.indexOf('// A setter call, a ldstr naming a stored time'), seed.indexOf('private static bool WalkAssemblies('));
  assert.match(settle, /return new object\[\] \{ info\[0\], info\[1\], gameStored\.Contains\(kind \+ key\), !\(bool\)info\[2\] \? null : launches\.TryGetValue\(key, out launch\) \? launch\[0\] : 0\.0 \};/, 'a static that is no float has no launch value');
  assert.match(move, /if \(time\.Value\[3\] == null\)\n\s*\{\n\s*if \(!clearFields\.Contains\(field\)\) clearFields\.Add\(field\);\n\s*continue;\n\s*\}\n\s*stampFields\.Add\(field\);/,
    'a static with no launch value, a collection, is emptied at each seeded load, an instance one left as it is');
  assert.match(seed, /clearFields\.Clear\(\);\n\s*List<string> statics/, 'the install starts its list of emptied statics afresh');
  assert.ok(move.indexOf('stampFields.Add(field);') < move.indexOf('intervalsResolved = true;'), 'resolved once per install, before the clock moves');
});

test('the install logs each mod method it moves once, as info, whatever rule moved it', () => {
  const seed = classSource('LevelSeed');
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /if \(!inGame && level && !leveled\.Contains\(name\)\) leveled\.Add\(name\);\n\s*if \(!inGame && real && !held\.Contains\(name\)\) held\.Add\(name\);/,
    'a method the scan finds through several fields or rules is named once');
  assert.equal((move.match(/leveled\.Add\(/g) || []).length, 1, 'only one place names a method moved to the level clock');
  const lines = move.match(/Console\.WriteLine\([^;]*\);/g);
  assert.equal(lines.length, 4, 'both moved sets, the skipped methods and the statics left unreset');
  assert.doesNotMatch(lines.join('\n'), /\b(error|failed|warn\w*|\w+Exception)\b/i, 'every line it logs reads as info');
});

test('LevelSeed\'s level clock answers a fixed-step read with the fixed clock\'s place on it, offset from the last marked frame at the level\'s magnitude', () => {
  const seed = classSource('LevelSeed');
  const body = (signature) => seed.slice(seed.indexOf(signature), seed.indexOf('\n    }\n', seed.indexOf(signature)));
  assert.match(body('private static float LevelClockTime()'),
    /double seconds = LevelSeconds\(\);\n\s*if \(Time\.inFixedTimeStep && !double\.IsNaN\(levelClockMark\)\) seconds \+= Time\.timeSinceLevelLoad - levelClockMark;\n\s*return \(float\)\(LevelClockOrigin \+ seconds\);$/,
    'summed in double from two level-magnitude reads and rounded once, so no uptime enters it; before a frame is marked after Map.Awake it answers the frame\'s clock');
  assert.doesNotMatch(body('private static double LevelSeconds()'), /fixedDeltaTime|fixedTime/);
});

test('LevelSeed.LevelTime answers from the resident\'s clock whichever copy calls it, forwarding as Set does', () => {
  const seed = classSource('LevelSeed');
  const time = seed.slice(seed.indexOf('public static float LevelTime()'), seed.indexOf('private static float LevelClockTime()'));
  assert.match(time, /object\[\] resident = AppDomain\.CurrentDomain\.GetData\(ResidentSlot\) as object\[\];\n\s*Type residentType = resident == null \? null : \(Type\)resident\[1\];\n\s*if \(residentType != null && residentType != typeof\(LevelSeed\) && \(string\)resident\[0\] == SourceHash\)\n\s*\{\n\s*try \{ return \(float\)residentType\.GetMethod\("LevelTime"\)\.Invoke\(null, null\); \}\n\s*catch \(System\.Reflection\.TargetInvocationException ex\) \{ throw ex\.InnerException; \}\n\s*\}\n\s*return LevelClockTime\(\);/);
});

const seedBody = (seed, signature) => seed.slice(seed.indexOf(signature), seed.indexOf('\n    }\n', seed.indexOf(signature)));

test('LevelSeed\'s held audio keeps one frame-anchored state per source in the shared slot, which a hold start empties', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /GateAudio\(SeededAudio, true\);/, 'Set hands the audio state no clock: the model counts frames');
  assert.match(seedBody(seed, 'public static void GateAudio('), /if \(state == null \|\| state\.Length != AudioFields\) return;\n\s*bool\[\] gates = \(bool\[\]\)state\[1\];\n\s*if \(by == SeededAudio\)\n\s*\{\n[^]*\n\s*else if \(now != null\)\n\s*\{\n\s*state\[4\] = now;\n\s*state\[5\] = from;\n[^]*\(\(Dictionary<AudioSource, object\[\]>\)state\[2\]\)\.Clear\(\);/,
    'the recorder gate going on is a hold start');
  assert.match(seedBody(seed, 'private static void SeededLevelAwake()'), /windowFrame = Time\.frameCount;\n\s*object\[\] audio = AppDomain\.CurrentDomain\.GetData\(AudioSlot\) as object\[\];\n\s*if \(audio != null && audio\.Length == AudioFields\) \(\(Dictionary<AudioSource, object\[\]>\)audio\[2\]\)\.Clear\(\);/,
    'a window opening is a hold start');
  assert.match(seed, /installed\.Length == AudioFields \? installed\n\s*: new object\[\] \{ null, new bool\[2\], new Dictionary<AudioSource, object\[\]>\(\), null, null, 0, new double\[2\], null, null, new\[\] \{ double\.NaN, double\.NaN \} \};/);
  assert.match(seed, /private const int AudioFields = 10;/, 'a state of another shape, an older copy\'s, is never read');
  assert.doesNotMatch(seed, /AudioTimeReaders|SourceTime|SourcePlayed|ToSourceClock|PlaySoundEffectAt", /, 'the walk finds every reader, and the play sites stamp the sources');
});

test('the held-audio resident patches the phase and real-time readers, the recorder none of its own, and the sweep\'s phase clock keeps winning', () => {
  const seed = classSource('LevelSeed');
  const recorder = readFileSync(new URL('../lib/clip-recorder.cs', import.meta.url), 'utf-8');
  const real = entries(seed, 'RealClockReaders');
  for (const entry of ['TestVanDammeAnim:Land:1', 'TestVanDammeAnim:Jump:1', 'Broden:CheckInput:2', 'PathfindingController:FindPath:2', 'Player:Update:1', 'WeepingController:Update:1',
    'Rogueforce.PerkSystem.Perks.ReviveWhenNotShooting:HasFired:1', 'Rogueforce.PerkSystem.Perks.ReviveWhenNotShooting:CanRevive:1']) {
    assert.ok(real.includes(entry), entry);
  }
  assert.doesNotMatch(recorder, /RealClockReaders|RealGetters|Recording(Realtime|UnscaledTime|UnscaledDelta)|ReadsRealTime|RealClockTranspiler|PhaseClock\.Patch|PatchReaders/,
    'the recorder installs no reader patch of its own');
  assert.match(recorder, /LevelSeed\.PatchAudio\(problem => Log\(/, 'a recorder with no held run before it installs the readers');
  const audio = seed.slice(seed.indexOf('public static bool PatchAudio('), seed.indexOf('public static void GateAudio('));
  assert.match(audio, /counted\(ClockReaders, calls\(method => method == TimeGetter\), "Time\.time", PhaseMask\);\n\s*counted\(RealClockReaders, calls\(method => Array\.IndexOf\(RealGetters, method\) >= 0\), "real time", RealMask\);/);
  assert.match(audio, /foreach \(System\.Reflection\.MethodBase site in HeldAudioSites\(CallerIndex\(\), skipped\)\) mark\(site, AudioMask\);/, 'every method calling a playback member joins the one target list');
  assert.match(audio, /HarmonyMethod held = new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "ToHeld"\), Priority\.Last\);\n\s*foreach \(System\.Reflection\.MethodBase method in audioTargets\)\n\s*\{\n\s*int mask = audioMasks\[method\.MethodHandle\.Value\];\n\s*bool draws = \(mask & DrawsMask\) != 0;\n\s*bool done = true;\n\s*try \{ done = PatchOnce\(audio, audioPatched, added, method, draws \? save : null, draws \? restore : null, mask != DrawsMask \? held : null\); \}/,
    'each method is one install-once unit carrying its draw handlers and one masked transpiler, behind every other copy\'s transpiler');
  assert.match(audio, /if \(mask != AudioMask \|\| method\.Module\.Assembly == typeof\(Map\)\.Assembly \|\| Aborting\(ex\)\) throw;/, 'only a mod method held for its playback calls alone is left out when it cannot be patched');
  assert.match(audio, /List<System\.Reflection\.MethodBase> targets = new List<System\.Reflection\.MethodBase>\(audioTargets\);/, 'every target\'s inlined callers are rebuilt');
  const transpiler = seedBody(seed, 'private static IEnumerable<CodeInstruction> ToHeld(');
  assert.match(transpiler, /audioMasks\.TryGetValue\(original\.MethodHandle\.Value, out mask\);/, 'a method takes only the rewrites its lists give it');
  assert.match(transpiler, /instruction\.opcode = System\.Reflection\.Emit\.OpCodes\.Call;\n\s*instruction\.operand = held;/);
  assert.match(seed, /private static bool InstallAudio\(Func<bool> tick\)\n\s*\{\n\s*return PatchAudio\(problem => \{ throw new Exception\(problem\); \}, tick\);/, 'a held take installs them in the sliced install');
  const clock = readFileSync(new URL('../lib/phase-clock.cs', import.meta.url), 'utf-8');
  assert.match(clock, /HarmonyMethod transpiler = new HarmonyMethod\(AccessTools\.Method\(typeof\(PhaseClock\), "ToPhaseClock"\)\);/, 'the sweep\'s transpiler keeps the default priority, running before the resident\'s');
  assert.match(clock, /if \(type == null && part\[0\]\.IndexOf\('\.'\) >= 0\) continue;/, 'the sweep looks no mod type up');
  const sweep = readFileSync(new URL('../lib/animation-capture/animation-capture.cs', import.meta.url), 'utf-8');
  assert.match(sweep, /PhaseClock\.Patch\(ScriptContext\.Harmony, Log\);/);
});

test('a reader list\'s mod entry resolves across the loaded assemblies, is skipped with one info line when its build lacks it and fails the install on an unlisted count', () => {
  const seed = classSource('LevelSeed');
  for (const [list, entry] of [['ClockReaders', 'LevelOverScreen:Update:1'], ['ClockReaders', 'BroMakerLib.Vanilla.Specials.BoondockBroSpecial:HandleUpdate:1']]) {
    assert.ok(entries(seed, list).includes(entry), `${list} holds ${entry}`);
  }
  assert.deepEqual(entries(seed, 'RealClockReaders').filter((entry) => /^(BroMakerLib|Furibrosa)\./.test(entry)), [], 'the walk moves a mod\'s real-time readers, so none is listed');
  for (const list of ['ClockReaders', 'RealClockReaders', 'AudioDraws']) {
    for (const entry of entries(seed, list)) {
      assert.match(entry, /^[\w.+<>]+:\w+(\([\w,[\]]*\))?:\d+(\|\d+)*$/, `${entry} is Type:Method:reads, a mod's with one count per known build`);
      if (!/^(BroMakerLib|Furibrosa)\./.test(entry)) assert.doesNotMatch(entry, /\|/, `${entry} is the game's, with one count`);
    }
  }
  const resolve = seed.slice(seed.indexOf('public static bool PatchAudio('), seed.indexOf('foreach (string problem in audioProblems) refuse(problem);'));
  assert.match(resolve, /Type type = typeof\(Map\)\.Assembly\.GetType\(part\[0\]\) \?\? LoadedType\(part\[0\]\);\n\s*bool game = type == null \? part\[0\]\.IndexOf\('\.'\) < 0 : type\.Assembly == typeof\(Map\)\.Assembly;/,
    'a game type is found in the game, a mod\'s in any loaded assembly');
  assert.match(resolve, /if \(method == null && !game\)\n\s*\{\n\s*absent\.Add\(part\[0\] \+ "\." \+ part\[1\]\);\n\s*continue;\n\s*\}/, 'a mod, type or method the build lacks is skipped');
  assert.match(resolve, /if \(!part\[2\]\.Split\('\|'\)\.Contains\(count\.ToString\(\)\)\)\n\s*\{\n\s*audioProblems\.Add\(/, 'any count no listed build has is a problem, a game method that is gone included');
  const line = resolve.match(/if \(absent\.Count > 0\) Console\.WriteLine\(([^;]*)\);/);
  assert.ok(line, 'the skipped entries share one line');
  assert.doesNotMatch(line[1], /\b(error|failed|warn\w*|\w+Exception)\b/i, 'as info');
  assert.match(seed, /if \(takeOver \|\| audioTargets == null\)\n\s*\{\n\s*audioProblems\.Clear\(\);/, 'each install resolves the lists once, not every slice');
  const order = seed.slice(seed.indexOf('foreach (string problem in audioProblems) refuse(problem);'), seed.indexOf('public static void GateAudio('));
  assert.ok(order.indexOf('refuse(problem)') < order.indexOf('if (takeOver)'), 'a refused count fails Set\'s install before it unpatches another copy');
});

test('the held window opens at a gated Map.Awake under a capture rate, closes at a frame with none or the next Map.Awake, and Set publishes its reads', () => {
  const seed = classSource('LevelSeed');
  const awake = seedBody(seed, 'private static void SeededLevelAwake()');
  assert.ok(awake.indexOf('windowFrame = -1;') < awake.indexOf('if (!active)'), 'every Map.Awake closes the window');
  assert.match(awake, /clockHost\.AddComponent<ClockTick>\(\);\n\s*\}\n\s*if \(Time\.captureFramerate > 0\)\n\s*\{\n\s*windowFrame = Time\.frameCount;/, 'only a gated load under a capture rate opens it, with the level clock');
  const window = seedBody(seed, 'private static int HeldWindow()');
  assert.match(window, /if \(windowFrame < 0 \|\| Time\.captureFramerate > 0\) return windowFrame;/);
  assert.match(window, /double held = LevelClockOrigin \+ \(Time\.frameCount - windowFrame\) \* RealStep;\n\s*if \(state != null && state\.Length == AudioFields\) CarryRealClock\(state, held, held\);\n\s*windowFrame = -1;/,
    'the first frame with no capture rate closes it, carrying its real clock on');
  assert.match(seed, /private void LateUpdate\(\)\n\s*\{\n\s*LevelSeconds\(\);\n\s*HeldWindow\(\);/, 'the clock host checks it every frame, read or not');
  assert.match(seedBody(seed, 'public static void GateAudio('), /if \(by == SeededAudio\)\n\s*\{\n\s*if \(on\)\n\s*\{\n\s*state\[7\] = \(Func<int>\)HeldWindow;\n\s*state\[8\] = \(Func<float>\)LevelClockTime;/,
    'Set publishes the resident\'s window, which every copy\'s readers ask, and Deactivate leaves it');
  assert.match(seed, /GateAudio\(SeededAudio, true\);/);
});

test('each held read takes its clock by kind: the recorder, then the window, then Time.time for a phase; the window, then the recorder, then carried real time for a real read', () => {
  const seed = classSource('LevelSeed');
  assert.match(seedBody(seed, 'private static float HeldPhaseTime()'),
    /if \(audioGates\[RecorderAudio\] && Time\.frameCount >= \(int\)audioState\[5\]\) return \(float\)\(\(Func<double>\)audioState\[4\]\)\(\);\n\s*return HeldWindowFrame\(audioState\) >= 0 \? \(\(Func<float>\)audioState\[8\]\)\(\) : Time\.time;$/);
  assert.match(seedBody(seed, 'private static float HeldReal('),
    /if \(window >= 0\) return \(float\)\(LevelClockOrigin \+ \(frame - window\) \* RealStep\);\n\s*if \(audioGates\[RecorderAudio\] && frame >= \(int\)audioState\[5\]\) return \(float\)\(\(\(double\[\]\)audioState\[6\]\)\[kind\] \+ \(frame - \(int\)audioState\[5\]\) \* RealStep\);\n\s*double carried = \(\(double\[\]\)audioState\[9\]\)\[kind\];\n\s*return double\.IsNaN\(carried\) \? raw : \(float\)\(raw \+ carried\);$/);
  assert.match(seedBody(seed, 'private static float HeldRealtime()'), /return HeldReal\(0, Time\.realtimeSinceStartup\);$/);
  assert.match(seedBody(seed, 'private static float HeldUnscaledTime()'), /return HeldReal\(1, Time\.unscaledTime\);$/);
  assert.match(seedBody(seed, 'private static float HeldUnscaledDelta()'),
    /return AudioHeld\(\) \? \(float\)RealStep : Time\.unscaledDeltaTime;$/);
  assert.match(seedBody(seed, 'private static bool AudioHeld()'), /return HeldWindowFrame\(audioState\) >= 0 \|\| audioGates\[RecorderAudio\] && Time\.frameCount >= \(int\)audioState\[5\];$/);
  assert.match(seed, /private static readonly string\[\] HeldRealClocks = \{ "HeldRealtime", "HeldUnscaledTime", "HeldUnscaledDelta" \};/);
  assert.match(seed, /AccessTools\.PropertyGetter\(typeof\(Time\), "realtimeSinceStartup"\), AccessTools\.PropertyGetter\(typeof\(Time\), "unscaledTime"\), AccessTools\.PropertyGetter\(typeof\(Time\), "unscaledDeltaTime"\),/,
    'each getter maps to the held clock of the same index');
  assert.match(seed, /private const double RealStep = 17\.0 \/ 512;/);
  assert.match(seedBody(seed, 'public static void GateAudio('), /state\[6\] = new\[\] \{ System\.Math\.Ceiling\(Time\.realtimeSinceStartup \* 512\.0\) \/ 512\.0, System\.Math\.Ceiling\(Time\.unscaledTime \* 512\.0\) \/ 512\.0 \};/,
    'a record\'s real clocks start on a 1/512 s step when its gate goes on');
});

test('a real clock that ends carries real time on from its last value until the next Map.Awake', () => {
  const seed = classSource('LevelSeed');
  assert.match(seedBody(seed, 'private static void CarryRealClock('), /carried\[0\] = real - Time\.realtimeSinceStartup;\n\s*carried\[1\] = unscaled - Time\.unscaledTime;$/);
  assert.match(seedBody(seed, 'public static void GateAudio('),
    /else if \(!on && gates\[RecorderAudio\] && Time\.frameCount >= \(int\)state\[5\] && HeldWindowFrame\(state\) < 0\)\n\s*\{\n\s*double\[\] bases = \(double\[\]\)state\[6\];\n\s*double held = \(Time\.frameCount - \(int\)state\[5\]\) \* RealStep;\n\s*CarryRealClock\(state, bases\[0\] \+ held, bases\[1\] \+ held\);/,
    'a record\'s gate going off carries its clock only when it was the one in force');
  assert.match(seedBody(seed, 'private static void HeldLevelAwake()'), /carried\[0\] = carried\[1\] = double\.NaN;$/);
  const audio = seed.slice(seed.indexOf('public static bool PatchAudio('), seed.indexOf('public static void GateAudio('));
  assert.match(audio, /System\.Reflection\.MethodInfo awake = AccessTools\.Method\(typeof\(Map\), "Awake"\);\n\s*if \(PatchOnce\(audio, audioPatched, added, awake, new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "HeldLevelAwake"\)\), null, null\)/,
    'the carry ends at a load whether or not a level seed is installed');
});

test('one aligner moves the fixed step at a time: the window arms it, the clock host resizes it a frame later, a frame with no capture rate drops it, and a recorder takes over its step', () => {
  const seed = classSource('LevelSeed');
  const awake = seedBody(seed, 'private static void SeededLevelAwake()');
  assert.match(awake, /double\[\] cell = AlignCell\(\);\n\s*if \(cell\[0\] == 0\) cell\[3\] = Time\.fixedDeltaTime;\n\s*cell\[0\] = -1;\n\s*cell\[1\] = windowFrame;\n\s*cell\[5\] = WindowAlign;/,
    'an arm over one in flight keeps the game\'s own step');
  assert.match(seed, /if \(cell\[0\] == 0\) return;\n\s*if \(Time\.captureFramerate <= 0\) DropAlignment\(0\);\n\s*else if \(cell\[0\] < 0 && Time\.frameCount > cell\[1\] && Time\.timeScale > 0f\) AlignFixedStep\(Time\.timeScale \/ Time\.captureFramerate, WindowAlign\);/);
  assert.match(seed, /private void FixedUpdate\(\)\n\s*\{\n\s*FixedAlignStep\(\);/);
  const align = seedBody(seed, 'public static float AlignFixedStep(');
  assert.match(align, /float step = cell\[0\] != 0 \? \(float\)cell\[3\] : Time\.fixedDeltaTime;/, 'one starting during another takes the game\'s step from the cell');
  assert.match(align, /Time\.fixedDeltaTime = \(Time\.time - Time\.fixedTime \+ frame - step \* FixedLag\) \/ 2f;\n\s*return step;$/);
  const fixed = seedBody(seed, 'public static void FixedAlignStep()');
  assert.match(fixed, /if \(cell\[0\] <= 0 \|\| cell\[4\] == Time\.fixedTime\) return;\n\s*cell\[4\] = Time\.fixedTime;/, 'two hosts in one fixed step move it once');
  assert.match(fixed, /float rest = \(float\)cell\[2\] - Time\.timeSinceLevelLoad;\n\s*if \(rest > 1e-4f\) Time\.fixedDeltaTime = rest;/);
  assert.match(seedBody(seed, 'public static void DropAlignment('), /if \(cell\[0\] == 0 \|\| by != 0 && cell\[5\] != by\) return;\n\s*if \(cell\[0\] > 0\) Time\.fixedDeltaTime = \(float\)cell\[3\];\n\s*cell\[0\] = 0;$/,
    'a drop restores the step only once resized, and a recorder drops only its own');
  assert.match(seed, /AppDomain\.CurrentDomain\.SetData\(AlignSlot, alignCell = new double\[6\]\);/, 'every copy shares one cell');
  const recorder = readFileSync(new URL('../lib/clip-recorder.cs', import.meta.url), 'utf-8');
  assert.doesNotMatch(recorder, /alignStage|alignTo|FixedLag = /, 'the recorder keeps no aligner of its own');
  assert.match(recorder, /else savedFixedDeltaTime = LevelSeed\.AlignFixedStep\(Time\.timeScale \/ Rate, LevelSeed\.RecorderAlign\);/, 'a record still aligns at its frame 0');
  assert.match(recorder, /private void FixedUpdate\(\)\n\s*\{\n\s*LevelSeed\.FixedAlignStep\(\);\n\s*fixedLevelTime = Time\.timeSinceLevelLoad;/);
  assert.match(recorder, /double\[\] align = AppDomain\.CurrentDomain\.GetData\(LevelSeed\.AlignSlot\) as double\[\];\n\s*if \(!\(\(align == null \|\| align\[0\] == 0\) && fixedFrame == Time\.frameCount && Mathf\.Abs\(lag - savedFixedDeltaTime \* LevelSeed\.FixedLag\) < 1e-4f\)\)\n\s*\{\n\s*LevelSeed\.DropAlignment\(LevelSeed\.RecorderAlign\);/);
  const restore = recorder.slice(recorder.indexOf('private void RestoreClockAndRandom()'));
  assert.ok(restore.indexOf('LevelSeed.DropAlignment(LevelSeed.RecorderAlign);') < restore.indexOf('if (!clockHeld) return;'));
});

test('a mod entry on ClockReaders falls under the moved list\'s overlap rule like a game entry', () => {
  const seed = classSource('LevelSeed');
  const move = seed.slice(seed.indexOf('private static bool MoveIntervals('), seed.indexOf('private static bool InstallCallers('));
  assert.match(move, /foreach \(string entry in ClockReaders\)\n\s*\{\n\s*string\[\] part = entry\.Split\(':'\);\n\s*phase\[part\[0\] \+ "\." \+ part\[1\]\] = entry;\n\s*\}/, 'every entry, a mod\'s included, keys the check');
  assert.match(move, /string name = resolved\.DeclaringType\.FullName \+ "\." \+ resolved\.Name;/, 'a scanned mod method keys by its full type name, as a mod entry names it');
});
