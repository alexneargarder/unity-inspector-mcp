import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { INCLUDE_SOURCES, LEVEL_SEED_HOOK_ID, classSource, includeClasses } = await import('../lib/script-include.js');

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
  assert.match(seed, /typeof\(Doodad\), "flipCount"[\s\S]*FlipCount\.SetValue\(null, 0\)/, 'a seeded load starts the doodad flip count from zero');
  assert.ok(seed.includes(`public const string HookId = "${LEVEL_SEED_HOOK_ID}";`), 'the server removes the hook under the id the class patches with');
});

test('LevelSeed seeds every declared Awake and Start of a unit, their own draws apart from what they call or create', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /hook\.UnpatchAll\(HookId\);\s+SeedSpawns\(hook, seed, true\);/, 'a level load keys each spawn by its position too');
  assert.match(seed, /public static void SeedSpawns\(Harmony hook, int salt, bool byPosition\)/, 'a sweep patches through its own script\'s Harmony');
  assert.match(seed, /typeof\(TestVanDammeAnim\)\.IsAssignableFrom\(type\)[\s\S]*new\[\] \{ "Awake", "Start" \}/);
  assert.match(seed, /prefix: seed, finalizer: end, transpiler: own/);
  assert.match(seed, /"Instantiate", overload\), prefix: isolate, finalizer: restore/);
  assert.match(seed, /typeof\(GameObject\), "AddComponent", new\[\] \{ typeof\(Type\) \}\), prefix: isolate, finalizer: restore/);
  assert.doesNotMatch(seed, /"Instantiate", new\[\] \{ typeof\(T\)|MakeGenericMethod/, 'no closed generic Instantiate<T> is patched');
});

test('LevelSeed seeds each spawn\'s flex power draw, BroMaker\'s found by name, keyed by method, player and count', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /hook\.Patch\(AccessTools\.Method\(typeof\(Player\), "InstantiateHero"\), prefix: flex, finalizer: endFlex, transpiler: own\);/);
  assert.match(seed, /LoadedType\("BroMakerLib\.Loaders\.LoadHero"\);\n\s*System\.Reflection\.MethodInfo assign = loadHero == null \? null : AccessTools\.Method\(loadHero, "AssignFlexPower"\);\n\s*if \(assign != null\) hook\.Patch\(assign, prefix: flex, finalizer: endFlex, transpiler: own\);/,
    'a game without BroMaker gets the game\'s own draw seeded alone');
  assert.match(seed, /string key = CountedKey\(__originalMethod\.Name \+ ":" \+ \(heroSpawn \?\? "P" \+ \(hero != null \? hero\.playerNum : \(int\)__args\[1\]\)\)\);\n\s*UnityEngine\.Random\.State outside = UnityEngine\.Random\.state;\n\s*UnityEngine\.Random\.InitState\(Hash\(key\)\);\n\s*ownStreams\.Add\(UnityEngine\.Random\.state\);\n\s*UnityEngine\.Random\.state = outside;/,
    'only the method\'s own draws take the seeded stream, and the game\'s state is left as it was');
  assert.match(seed, /private static void EndFlex\(bool __state\)\n\s*\{\n\s*if \(__state\) ownStreams\.RemoveAt\(ownStreams\.Count - 1\);/);
});

test('LevelSeed keys a level\'s bro spawns by player and that player\'s spawn count, never by class count', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /if \(byPosition\)\n\s*\{\n\s*hook\.Patch\(AccessTools\.Method\(typeof\(Player\), "SpawnHero"\), prefix: new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "EnterHeroSpawn"\)\),\n\s*finalizer: new HarmonyMethod\(AccessTools\.Method\(typeof\(LevelSeed\), "LeaveHeroSpawn"\)\)\);/,
    'only a level seed counts hero spawns; the sweep\'s hook keeps class-alone keys');
  assert.match(seed, /heroSpawns\.Clear\(\);\n\s*heroSpawn = null;/, 'the count starts again at every SeedSpawns');
  assert.match(seed, /__state = heroSpawn;\n\s*int earlier;\n\s*heroSpawns\.TryGetValue\(__instance\.playerNum, out earlier\);\n\s*heroSpawns\[__instance\.playerNum\] = earlier \+ 1;\n\s*heroSpawn = "P" \+ __instance\.playerNum \+ "\/" \+ earlier;/);
  assert.match(seed, /private static void LeaveHeroSpawn\(string __state\)\n\s*\{\n\s*heroSpawn = __state;/);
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
  assert.doesNotMatch(set, /PoolBank|lastReplayedLevelKey/, 'a Set whose load never lands changes nothing on the current level');
});

test('LevelSeed pins every BroMaker variant pick, found by name', () => {
  const seed = classSource('LevelSeed');
  assert.match(seed, /Type hero = LoadedType\("BroMakerLib\.CustomObjects\.Bros\.CustomHero"\);\n\s*if \(hero == null\) return;/,
    'a game without BroMaker gets the seeding alone');
  assert.match(seed, /!hero\.IsAssignableFrom\(type\)\) continue;\n\s*System\.Reflection\.MethodInfo method = type\.GetMethod\("GetVariant", Declared, null, Type\.EmptyTypes, null\);/,
    'every GetVariant declared on CustomHero or a subclass, so an override (Brostbuster\'s) is pinned too');
  assert.match(seed, /AccessTools\.Method\(typeof\(LevelSeed\), "PinnedVariant"\)\);[\s\S]*hook\.Patch\(method, prefix: pinned\);/);
  assert.match(seed, /private static bool PinnedVariant\(ref int __result\)\n\s*\{\n\s*__result = pinnedVariant;\n\s*return false;/, 'the pick never runs, so no live instance steers it');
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
