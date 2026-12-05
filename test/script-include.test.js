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
  const restore = seed.slice(seed.indexOf('private static void RestoreProgress()'), seed.indexOf('private static void StartLevelClock()'));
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
  const restore = seed.slice(seed.indexOf('private static void RestoreProgress()'), seed.indexOf('private static void StartLevelClock()'));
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
  assert.match(seed, /ResetSpawns\(seed, true\);\n\s*StartLevelClock\(\);/);
  assert.match(seed, /PatchSpawns\(hook, false, unrebuiltUnits\);\n\s*PinVariant\(hook, unrebuiltUnits\);/, 'the sweep keys its spawns by class alone');
  assert.match(seed, /typeof\(TestVanDammeAnim\)\.IsAssignableFrom\(type\)[\s\S]*new\[\] \{ "Awake", "Start" \}/);
  assert.match(seed, /PatchOnce\(hook, patched, added, method, seed, end, own\)/);
  assert.match(seed, /foreach \(Type\[\] overload in InstantiateOverloads\)\n\s*\{\n\s*PatchOnce\(hook, spawnTargets, added, AccessTools\.Method\(typeof\(UnityEngine\.Object\), "Instantiate", overload\), isolate, restore, null\);\n\s*\}\n\s*PatchOnce\(hook, spawnTargets, added, AccessTools\.Method\(typeof\(GameObject\), "AddComponent", new\[\] \{ typeof\(Type\) \}\), isolate, restore, null\);/);
  assert.doesNotMatch(seed, /"Instantiate", new\[\] \{ typeof\(T\)|MakeGenericMethod/, 'no closed generic Instantiate<T> is patched');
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
