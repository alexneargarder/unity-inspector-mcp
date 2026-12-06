import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const { classSource } = await import('../lib/script-include.js');

const tool = (name) => {
  const found = spawnSync('which', [name], { encoding: 'utf-8' });
  return found.status === 0 ? realpathSync(found.stdout.trim()) : null;
};

const cecil = (() => {
  const mono = tool('mono');
  if (!mono || !tool('mcs')) return null;
  const gac = join(dirname(dirname(mono)), 'lib', 'mono', 'gac', 'Mono.Cecil');
  if (!existsSync(gac)) return null;
  const versions = readdirSync(gac).filter((version) => /^0\.(1\d|9\.[6-9])/.test(version)).sort();
  return versions.length > 0 ? join(gac, versions[versions.length - 1], 'Mono.Cecil.dll') : null;
})();

const ENGINE = `namespace UnityEngine
{
    public static class Time
    {
        public static float time { get { return 1f; } }
        public static float realtimeSinceStartup { get { return 1f; } }
        public static float unscaledTime { get { return 1f; } }
        public static float unscaledDeltaTime { get { return 1f; } }
    }
    public class Object { }
    public class Component : Object { }
    public class AudioClip : Object { }
    public sealed class AudioSource : Component
    {
        public bool isPlaying { get { return false; } }
        public float time { get { return 0f; } set { } }
        public int timeSamples { get { return 0; } set { } }
        public AudioClip clip { get { return null; } set { } }
        public float pitch { get { return 1f; } set { } }
        public bool loop { get { return false; } set { } }
        public float volume { get { return 1f; } set { } }
        public void Play() { }
        public void Play(ulong delay) { }
        public void PlayDelayed(float delay) { }
        public void PlayScheduled(double time) { }
        public void PlayOneShot(AudioClip clip) { }
        public void PlayOneShot(AudioClip clip, float volumeScale) { }
        public void Stop() { }
        public void Pause() { }
        public void UnPause() { }
    }
}
`;

const LIBRARY = `public class Library { public bool Read(UnityEngine.AudioSource source) { return source.isPlaying; } }
`;

const FIXTURE = `using UnityEngine;
namespace Fixture
{
    public class Reader { public AudioSource source; public bool Ended() { return !source.isPlaying && Time.time > 0f; } }
    public class Changer
    {
        public Changer(AudioSource source) { source.Stop(); }
        public void Start(AudioSource source, AudioClip clip) { source.clip = clip; source.loop = false; source.Play(); }
    }
    public class Clocked { public float Update(AudioSource source) { return Time.time + source.time + Time.realtimeSinceStartup; } }
    public class Volume { public void Set(AudioSource source) { source.volume = 0.5f; source.pitch = source.pitch; } }
    public class Shots
    {
        public void Fire(AudioSource source, AudioClip clip)
        {
            source.PlayOneShot(clip, 0.5f); source.PlayOneShot(clip); source.PlayDelayed(0.1f); source.Play(5ul); source.PlayScheduled(1.0);
            source.Pause(); source.UnPause(); source.timeSamples = source.timeSamples; source.time = 1f; source.Stop();
        }
    }
    public class Generic<T> { public bool Read(AudioSource source) { return source.isPlaying; } }
    public class GenericMethod { public bool Read<T>(AudioSource source) { return source.isPlaying; } }
}
`;

const slice = (seed, from, to) => {
  const start = seed.indexOf(from);
  const end = seed.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `${from} … ${to}`);
  return seed.slice(start, end + to.length);
};

const seedBodyOf = (seed, signature) => seed.slice(seed.indexOf(signature), seed.indexOf('\n    }\n', seed.indexOf(signature)));

const harness = (seed) => `using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using UnityEngine;
public class Map {}
public class CodeInstruction { public System.Reflection.Emit.OpCode opcode; public object operand; }
public static class AccessTools
{
    public static MethodInfo Method(Type type, string name) { return type.GetMethod(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static); }
    public static MethodInfo PropertyGetter(Type type, string name) { return type.GetProperty(name).GetGetMethod(); }
}
public class LevelSeed
{
    private const string CallerIndexSlot = "slot";
    ${slice(seed, 'private const int SiteInts', ';')}
    ${slice(seed, 'private static readonly string[] HeldAudioCalls', '};')}
    ${slice(seed, 'private const int DrawsMask', 'private const int AudioMask = 8;')}
    ${slice(seed, 'private static readonly Dictionary<IntPtr, int> audioMasks', ';')}
    ${slice(seed, 'private static Dictionary<System.Reflection.MethodInfo, System.Reflection.MethodInfo> heldCalls', ';')}
    ${slice(seed, 'private static readonly List<string> audioProblems', ';')}
    ${slice(seed, 'private static readonly System.Reflection.MethodInfo[] RealGetters', '};')}
    ${slice(seed, 'private static readonly string[] HeldRealClocks', ';')}
    ${slice(seed, 'private static readonly System.Reflection.MethodInfo TimeGetter', ';')}
    private static readonly object[][] WalkVisitors = {
${slice(seed, '        new object[]\n        {\n            CallerIndexSlot,', '        },\n')}
    };
${slice(seed, '    private static string ParameterName(Mono.Cecil.TypeReference type)', '\n    }\n')}
${slice(seed, '    private static List<System.Reflection.MethodBase> HeldAudioSites(', '\n    }\n')}
${slice(seed, '    private static IEnumerable<CodeInstruction> ToHeld(', '\n    }\n')}
    private static float HeldPhaseTime() { return 0f; }
    private static float HeldRealtime() { return 0f; }
    private static float HeldUnscaledTime() { return 0f; }
    private static float HeldUnscaledDelta() { return 0f; }
    public static bool HeldIsPlaying(AudioSource source) { return false; }
    public static float HeldTime(AudioSource source) { return 0f; }
    public static int HeldTimeSamples(AudioSource source) { return 0; }
    public static void HeldPlay(AudioSource source) { }
    public static void HeldPlaySamples(AudioSource source, ulong delay) { }
    public static void HeldPlayDelayed(AudioSource source, float delay) { }
    public static void HeldPlayScheduled(AudioSource source, float time) { }
    public static void HeldPlayOneShot(AudioSource source, AudioClip clip) { }
    public static void HeldPlayOneShotScaled(AudioSource source, AudioClip clip, float volumeScale) { }
    public static void HeldStop(AudioSource source) { }
    public static void HeldPause(AudioSource source) { }
    public static void HeldUnPause(AudioSource source) { }
    public static void HeldSetClip(AudioSource source, AudioClip clip) { }
    public static void HeldSetTime(AudioSource source, float time) { }
    public static void HeldSetTimeSamples(AudioSource source, int samples) { }
    public static void HeldSetPitch(AudioSource source, float pitch) { }
    public static void HeldSetLoop(AudioSource source, bool loop) { }
    public static void Main(string[] files)
    {
        Module[] modules = files.Select(file => Assembly.LoadFrom(file).ManifestModule).ToArray();
        object[] visitor = WalkVisitors[0];
        object index = ((Func<Module[], string[], object, object>)visitor[2])(modules, files, null);
        Action<object, int, Mono.Cecil.MethodDefinition> visit = (Action<object, int, Mono.Cecil.MethodDefinition>)visitor[3];
        for (int i = 0; i < files.Length; i++)
        {
            foreach (Mono.Cecil.TypeDefinition type in Mono.Cecil.ModuleDefinition.ReadModule(files[i]).GetTypes())
            {
                foreach (Mono.Cecil.MethodDefinition method in type.Methods)
                {
                    if (method.HasBody) visit(index, i, method);
                }
            }
        }
        List<string> skipped = new List<string>();
        List<MethodBase> sites = HeldAudioSites((object[])index, skipped);
        foreach (string problem in audioProblems) Console.WriteLine("problem " + problem);
        foreach (string skip in skipped) Console.WriteLine("skipped " + skip);
        Module fixture = modules[modules.Length - 1];
        Dictionary<int, Mono.Cecil.MethodDefinition> bodies = Mono.Cecil.ModuleDefinition.ReadModule(files[files.Length - 1]).GetTypes().SelectMany(type => type.Methods)
            .ToDictionary(method => method.MetadataToken.ToInt32());
        foreach (MethodBase site in sites)
        {
            audioMasks[site.MethodHandle.Value] = AudioMask | (site.DeclaringType.Name == "Clocked" ? PhaseMask : 0);
            List<CodeInstruction> code = new List<CodeInstruction>();
            foreach (Mono.Cecil.Cil.Instruction instruction in bodies[site.MetadataToken].Body.Instructions)
            {
                Mono.Cecil.MethodReference called = instruction.Operand as Mono.Cecil.MethodReference;
                if (called == null) continue;
                code.Add(new CodeInstruction { opcode = instruction.OpCode.Code == Mono.Cecil.Cil.Code.Call ? System.Reflection.Emit.OpCodes.Call : System.Reflection.Emit.OpCodes.Callvirt,
                    operand = fixture.ResolveMethod(called.MetadataToken.ToInt32()) });
            }
            Console.WriteLine("site " + site.DeclaringType.Name + "." + site.Name + ": " + string.Join(", ", ToHeld(code, site).Select(instruction =>
            {
                MethodBase method = (MethodBase)instruction.operand;
                return instruction.opcode.Name + " " + method.DeclaringType.Name + "." + method.Name + "(" + string.Join(",", method.GetParameters().Select(p => p.ParameterType.Name).ToArray()) + ")";
            }).ToArray()));
        }
    }
}
`;

test('held audio takes every walked method calling a playback member from the caller index, skips a generic one, and rewrites each call to its held member by the method\'s own mask', { skip: cecil ? false : 'needs mono, mcs and Mono.Cecil' }, (t) => {
  const seed = classSource('LevelSeed');
  const dir = mkdtempSync(join(tmpdir(), 'held-audio-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'mod'));
  mkdirSync(join(dir, 'game'));
  const files = { 'game/engine.cs': ENGINE, 'game/library.cs': LIBRARY, 'mod/fixture.cs': FIXTURE, 'game/harness.cs': harness(seed) };
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf-8' });
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  const engine = join(dir, 'game', 'UnityEngine.dll');
  run('mcs', ['-target:library', `-out:${engine}`, join(dir, 'game', 'engine.cs')]);
  run('mcs', ['-target:library', `-r:${engine}`, `-out:${join(dir, 'game', 'Library.dll')}`, join(dir, 'game', 'library.cs')]);
  run('mcs', ['-target:library', '-nowarn:649', `-r:${engine}`, `-out:${join(dir, 'mod', 'fixture.dll')}`, join(dir, 'mod', 'fixture.cs')]);
  run('mcs', ['-r:System.Core.dll', `-r:${cecil}`, `-r:${engine}`, `-out:${join(dir, 'game', 'harness.exe')}`, join(dir, 'game', 'harness.cs')]);
  const lines = run('mono', [join(dir, 'game', 'harness.exe'), engine, join(dir, 'game', 'Library.dll'), join(dir, 'mod', 'fixture.dll')]).trim().split('\n').sort();
  assert.deepEqual(lines, [
    'problem LevelSeed.HeldPlayScheduled does not take AudioSource.PlayScheduled(Double)\'s receiver and arguments and give its result',
    'site Changer..ctor: call Object..ctor(), call LevelSeed.HeldStop(AudioSource)',
    'site Changer.Start: call LevelSeed.HeldSetClip(AudioSource,AudioClip), call LevelSeed.HeldSetLoop(AudioSource,Boolean), call LevelSeed.HeldPlay(AudioSource)',
    'site Clocked.Update: call LevelSeed.HeldPhaseTime(), call LevelSeed.HeldTime(AudioSource), call Time.get_realtimeSinceStartup()',
    'site Reader.Ended: call LevelSeed.HeldIsPlaying(AudioSource), call Time.get_time()',
    'site Shots.Fire: call LevelSeed.HeldPlayOneShotScaled(AudioSource,AudioClip,Single), call LevelSeed.HeldPlayOneShot(AudioSource,AudioClip), '
      + 'call LevelSeed.HeldPlayDelayed(AudioSource,Single), call LevelSeed.HeldPlaySamples(AudioSource,UInt64), callvirt AudioSource.PlayScheduled(Double), '
      + 'call LevelSeed.HeldPause(AudioSource), call LevelSeed.HeldUnPause(AudioSource), call LevelSeed.HeldTimeSamples(AudioSource), '
      + 'call LevelSeed.HeldSetTimeSamples(AudioSource,Int32), call LevelSeed.HeldSetTime(AudioSource,Single), call LevelSeed.HeldStop(AudioSource)',
    'site Volume.Set: callvirt AudioSource.set_volume(Single), callvirt AudioSource.get_pitch(), call LevelSeed.HeldSetPitch(AudioSource,Single)',
    'skipped Fixture.GenericMethod.Read (generic)',
    'skipped Fixture.Generic`1.Read (generic)',
  ], 'only the walked mod, not the game\'s Managed folder, is searched; a call keeps its receiver-first stack shape as a static call; a member whose held twin takes another shape stays native; '
    + 'Time.time is rewritten only in a method its mask lists as a clock reader');
});

test('each held member takes its AudioSource member\'s receiver, arguments and result', () => {
  const seed = classSource('LevelSeed');
  const csharp = { Single: 'float', Double: 'double', Int32: 'int', UInt64: 'ulong', Boolean: 'bool', AudioClip: 'AudioClip' };
  const results = { get_isPlaying: 'bool', get_time: 'float', get_timeSamples: 'int' };
  const calls = slice(seed, 'private static readonly string[] HeldAudioCalls', '};').match(/"[^"]+"/g).map((entry) => entry.slice(1, -1));
  assert.equal(calls.length, 17);
  for (const call of calls) {
    const [, name, parameters, held] = call.match(/^(\w+)\(([\w,]*)\) (\w+)$/);
    const types = parameters ? parameters.split(',').map((type) => csharp[type]) : [];
    const declared = seed.match(new RegExp(`public static (\\w+) ${held}\\(AudioSource source((?:, \\w+ \\w+)*)\\)`));
    assert.ok(declared, `${held} is a public static member taking the source first`);
    assert.equal(declared[1], results[name] ?? 'void', `${held} gives ${name}'s result`);
    assert.deepEqual(declared[2].split(', ').slice(1).map((parameter) => parameter.split(' ')[0]), types, `${held} takes ${name}'s arguments`);
    assert.match(seedBodyOf(seed, `public static ${declared[1]} ${held}(`), new RegExp(`^[^]*?\\{\\n\\s*(if \\(source == null \\|\\| !AudioHeld\\(\\)\\) return source\\.|source\\.)`),
      `${held} calls the native member first, or alone while nothing is held, so a null source throws as natively`);
  }
});

test('a declared read of an AudioSource\'s isPlaying, time or timeSamples takes the reader the held-audio resident publishes, native without one', () => {
  const seed = classSource('LevelSeed');
  const read = classSource('ReadPath');
  assert.equal(read.match(/private const string HeldAudioSlot = "([^"]+)";/)[1], seed.match(/public const string AudioSlot = "([^"]+)";/)[1], 'one slot');
  assert.match(read, /private static readonly string\[\] HeldAudioReads = \{ "get_isPlaying", "get_time", "get_timeSamples" \};/);
  assert.match(seed, /audioState\[3\] = new Func<object, object>\[\] \{ source => HeldIsPlaying\(\(AudioSource\)source\), source => HeldTime\(\(AudioSource\)source\), source => HeldTimeSamples\(\(AudioSource\)source\) \};/,
    'the resident publishes its readers in HeldAudioReads\' order once its install is done');
  const compile = seedBodyOf(read, 'private static Func<object, object> Compile(');
  assert.match(compile, /int held = getter != null && getter\.DeclaringType == typeof\(AudioSource\) \? Array\.IndexOf\(HeldAudioReads, getter\.Name\) : -1;\n\s*if \(held < 0\) return native;/);
  assert.match(compile, /Func<object, object>\[\] readers = state != null && state\.Length > 3 \? state\[3\] as Func<object, object>\[\] : null;\n\s*return readers == null \? native\(o\) : readers\[held\]\(o\);/,
    'a slot of another shape, or none, reads natively');
});

const MODEL_ENGINE = `using System.Collections.Generic;
using System.Linq;
namespace UnityEngine
{
    public static class Time { public static int frameCount; public static int captureFramerate; }
    public static class AudioSettings { public static double dspTime; }
    public class Object { static int next; int id = ++next; public int GetInstanceID() { return id; } }
    public class GameObject : Object
    {
        public List<Component> components = new List<Component>();
        public T[] GetComponentsInChildren<T>(bool includeInactive) where T : Component { return components.OfType<T>().ToArray(); }
    }
    public class Component : Object { public GameObject gameObject; }
    public class AudioClip : Object { public int samples; public int frequency; public float length { get { return (float)samples / frequency; } } }
    public sealed class AudioSource : Component
    {
        public static List<string> calls = new List<string>();
        bool playing; float at; int atSamples; AudioClip played; float rate = 1f; bool loops;
        public bool playOnAwake;
        public bool isActiveAndEnabled = true;
        public bool isPlaying { get { return playing; } set { playing = value; } }
        public float time { get { return at; } set { calls.Add("set_time"); at = value; } }
        public int timeSamples { get { return atSamples; } set { calls.Add("set_timeSamples"); atSamples = value; } }
        public AudioClip clip { get { return played; } set { calls.Add("set_clip"); played = value; } }
        public float pitch { get { return rate; } set { calls.Add("set_pitch"); rate = value; } }
        public bool loop { get { return loops; } set { calls.Add("set_loop"); loops = value; } }
        public void Play() { calls.Add("Play"); playing = true; }
        public void Play(ulong delay) { calls.Add("Play(UInt64)"); playing = true; }
        public void PlayDelayed(float delay) { calls.Add("PlayDelayed"); playing = true; }
        public void PlayScheduled(double time) { calls.Add("PlayScheduled"); playing = true; }
        public void PlayOneShot(AudioClip clip) { calls.Add("PlayOneShot"); }
        public void PlayOneShot(AudioClip clip, float volumeScale) { calls.Add("PlayOneShot(scaled)"); }
        public void Stop() { calls.Add("Stop"); playing = false; }
        public void Pause() { calls.Add("Pause"); playing = false; }
        public void UnPause() { calls.Add("UnPause"); }
    }
}
`;

const SCENARIOS = `
    static int window;
    static AudioClip Clip(int samples) { return new AudioClip { samples = samples, frequency = 3000 }; }
    static AudioSource Source(AudioClip clip) { AudioSource source = new AudioSource(); source.clip = clip; return source; }
    static void At(int frame) { Time.frameCount = frame; }
    static void Show(string label, AudioSource source)
    {
        Console.WriteLine(label + ": " + HeldIsPlaying(source) + " " + HeldTime(source).ToString("0.####", System.Globalization.CultureInfo.InvariantCulture) + " " + HeldTimeSamples(source));
    }
    public static void Main()
    {
        audioState = new object[10];
        audioState[2] = new Dictionary<AudioSource, object[]>();
        audioState[5] = 0;
        audioState[7] = (Func<int>)(() => window);
        audioGates = new bool[2];
        Time.captureFramerate = 30;
        AudioSource s = Source(Clip(1050));
        At(10); HeldPlay(s); Show("end f10", s);
        At(20); Show("end f20", s);
        At(21); Show("end f21", s);
        At(22); Show("end f22", s);

        s = Source(Clip(1050)); s.loop = true;
        At(10); HeldPlay(s);
        At(21); Show("loop f21", s);
        HeldSetLoop(s, false);
        At(30); Show("unlooped f30", s);
        At(31); Show("unlooped f31", s);
        At(32); Show("unlooped f32", s);

        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(15); HeldSetPitch(s, 2f);
        At(17); Show("pitch f17", s);
        At(18); Show("pitch f18", s);
        At(19); Show("pitch f19", s);

        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(21); HeldSetTimeSamples(s, 200); Show("seek end f21", s);
        At(22); Show("seek end f22", s);
        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(21); HeldSetPitch(s, 2f); Show("pitch end f21", s);
        At(22); Show("pitch end f22", s);
        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(21); HeldSetLoop(s, true); Show("loop end f21", s);
        At(22); Show("loop end f22", s);
        s = Source(new AudioClip { samples = 441000, frequency = 44100 });
        At(10); HeldSetTime(s, 3.3333333f); Show("float seconds seek", s);

        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(13); HeldPause(s); Show("pause f13", s);
        At(20); Show("paused f20", s);
        HeldUnPause(s); Show("unpause f20", s);
        At(21); Show("unpaused f21", s);
        s = Source(Clip(1050));
        At(10); HeldPause(s); Show("pause unplayed", s);
        At(11); HeldUnPause(s); Show("unpause unplayed", s);

        s = Source(Clip(1050));
        At(10); HeldSetTimeSamples(s, 5000); Show("seek stopped past end", s);
        HeldPlay(s); Show("play from past end", s);
        HeldStop(s); Show("stop after play from past end", s);
        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(12); HeldSetTimeSamples(s, 700); Show("seek playing f12", s);
        At(13); Show("seek playing f13", s);
        HeldSetTimeSamples(s, 1050); Show("seek playing to end", s);
        HeldSetTime(s, 0.1f); Show("seek playing by time", s);
        HeldSetTime(s, 2f); Show("seek playing by time past end", s);
        HeldStop(s); Show("stop after refused seek", s);
        HeldPlay(s); Show("play after refused seek", s);

        s = Source(Clip(1050));
        At(10); HeldSetTimeSamples(s, 200); HeldPlay(s); Show("stored play f10", s);
        At(12); Show("stored play f12", s);
        HeldPlay(s); Show("stored restart f12", s);
        At(13); HeldStop(s); HeldPlay(s); Show("stored stop and play f13", s);

        s = Source(Clip(1050));
        At(10); HeldPlayDelayed(s, 0.5f); Show("delay f10", s);
        At(25); Show("delay f25", s);
        At(26); Show("delay f26", s);
        s = Source(Clip(1050));
        At(10); HeldPlayDelayed(s, 0.5f);
        At(12); HeldStop(s); Show("delay stopped f12", s);
        At(26); Show("delay stopped f26", s);
        s = Source(Clip(1050));
        At(10); HeldPlayDelayed(s, 0.5f);
        At(12); HeldPlay(s); Show("delay overridden f12", s);
        At(13); Show("delay overridden f13", s);

        AudioClip shot = Clip(1050);
        s = new AudioSource();
        At(10); HeldPlayOneShot(s, shot); Show("shot f10", s);
        At(20); Show("shot f20", s);
        At(21); Show("shot f21", s);
        s = Source(Clip(1050));
        At(10); HeldPlayOneShotScaled(s, shot, 0.5f);
        At(15); HeldStop(s); Show("shot stopped f15", s);
        s = new AudioSource();
        At(9); HeldSetPitch(s, 2f);
        At(10); HeldPlayOneShot(s, shot);
        At(15); Show("pitched shot f15", s);
        At(16); Show("pitched shot f16", s);

        s = Source(Clip(1050));
        At(9); HeldSetTimeSamples(s, 100);
        At(10); HeldPlay(s);
        At(12); HeldSetClip(s, s.clip); Show("same clip f12", s);
        HeldSetClip(s, Clip(1050)); Show("other clip f12", s);

        s = Source(Clip(1050));
        At(10); HeldPlay(s);
        At(12); s.isActiveAndEnabled = false; Show("disabled f12", s);
        s.isActiveAndEnabled = true;
        At(13); Show("enabled again f13", s);

        s = Source(Clip(1050)); s.loop = true; s.isPlaying = true;
        At(10); Show("unseen looping f10", s);
        At(12); Show("unseen looping f12", s);
        s = Source(Clip(1050)); s.isPlaying = true;
        At(10); Show("unseen one-shot clip f10", s);

        GameObject original = new GameObject(), clone = new GameObject();
        AudioSource awake = Source(Clip(1050)), noClip = Source(null), notOnAwake = Source(Clip(1050)), held = Source(Clip(1050)), disabled = Source(Clip(1050));
        awake.playOnAwake = noClip.playOnAwake = held.playOnAwake = disabled.playOnAwake = true;
        disabled.isActiveAndEnabled = false;
        clone.components.AddRange(new Component[] { awake, noClip, notOnAwake, held, disabled });
        At(10); HeldStop(held); HeldClone(original, clone);
        At(11);
        Show("clone awake", awake); Show("clone no clip", noClip); Show("clone not on awake", notOnAwake); Show("clone made an entry first", held);
        disabled.isActiveAndEnabled = true; Show("clone disabled", disabled);
        GameObject silent = new GameObject(), silentClone = new GameObject(), laterClone = new GameObject();
        silentClone.components.Add(Source(Clip(1050)));
        HeldClone(silent, silentClone);
        AudioSource later = Source(Clip(1050)); later.playOnAwake = true;
        laterClone.components.Add(later);
        HeldClone(silent, laterClone); Show("clone of a template cached silent", later);

        try { HeldIsPlaying(null); } catch (NullReferenceException) { Console.WriteLine("null source held: NullReferenceException"); }
        window = -1;
        try { HeldPlay(null); } catch (NullReferenceException) { Console.WriteLine("null source native: NullReferenceException"); }
        s = Source(Clip(1050));
        int entries = ((Dictionary<AudioSource, object[]>)audioState[2]).Count;
        AudioSource.calls.Clear();
        At(40); HeldPlay(s); HeldSetTimeSamples(s, 300); HeldSetPitch(s, 2f); HeldSetLoop(s, true); HeldPause(s); HeldUnPause(s); HeldPlayOneShot(s, shot); HeldSetClip(s, s.clip); HeldStop(s);
        bool playing = HeldIsPlaying(s);
        Console.WriteLine("inactive: " + string.Join(",", AudioSource.calls.ToArray()) + "; " + (((Dictionary<AudioSource, object[]>)audioState[2]).Count - entries) + " new entries; reads " + playing + " " + HeldTimeSamples(s));
    }
`;

const modelHarness = (seed) => `using System;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;
public class LevelSeed
{
    private const int RecorderAudio = 0;
    private static object[] audioState;
    private static bool[] audioGates;
    ${slice(seed, 'private static readonly Dictionary<int, bool> heldPrefabs', ';')}
${slice(seed, '    private static int HeldWindowFrame(object[] state)', '\n    }\n')}
${slice(seed, '    private static bool AudioHeld()', '\n    }\n')}
${slice(seed, '    // A held source\'s entry', '\n    }\n\n    private static bool SkipSave()').replace('\n\n    private static bool SkipSave()', '')}
${SCENARIOS}
}
`;

test('the held audio model plays, ends, loops, pauses, seeks, delays, holds one-shots and stamps clones on capture frames by the native rules, and calls only the native members while nothing is held', { skip: cecil ? false : 'needs mono, mcs and Mono.Cecil' }, (t) => {
  const seed = classSource('LevelSeed');
  const dir = mkdtempSync(join(tmpdir(), 'held-audio-model-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'engine.cs'), MODEL_ENGINE);
  writeFileSync(join(dir, 'harness.cs'), modelHarness(seed));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf-8' });
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  run('mcs', ['-target:library', '-r:System.Core.dll', `-out:${join(dir, 'UnityEngine.dll')}`, join(dir, 'engine.cs')]);
  run('mcs', ['-r:System.Core.dll', `-r:${join(dir, 'UnityEngine.dll')}`, `-out:${join(dir, 'harness.exe')}`, join(dir, 'harness.cs')]);
  const lines = run('mono', ['--optimize=-float32', join(dir, 'harness.exe')]).trim().split('\n');
  assert.deepEqual(lines, [
    'end f10: True 0 0',
    'end f20: True 0.3333 1000',
    'end f21: False 0.35 1050',
    'end f22: False 0 0',
    'loop f21: True 0.0167 50',
    'unlooped f30: True 0.3167 950',
    'unlooped f31: False 0.35 1050',
    'unlooped f32: False 0 0',
    'pitch f17: True 0.3 900',
    'pitch f18: False 0.35 1050',
    'pitch f19: False 0 0',
    'seek end f21: False 0 200',
    'seek end f22: False 0 200',
    'pitch end f21: False 0 0',
    'pitch end f22: False 0 0',
    'loop end f21: False 0 0',
    'loop end f22: False 0 0',
    'float seconds seek: False 0 147000',
    'pause f13: False 0.1 300',
    'paused f20: False 0.1 300',
    'unpause f20: True 0.1 300',
    'unpaused f21: True 0.1333 400',
    'pause unplayed: False 0 0',
    'unpause unplayed: False 0 0',
    'seek stopped past end: False 0 5000',
    'play from past end: True 0 0',
    'stop after play from past end: False 0 0',
    'seek playing f12: True 0.2333 700',
    'seek playing f13: True 0.2667 800',
    'seek playing to end: True 0.2667 800',
    'seek playing by time: True 0.1 300',
    'seek playing by time past end: True 0.1 300',
    'stop after refused seek: False 0 6000',
    'play after refused seek: True 0 0',
    'stored play f10: True 0.0667 200',
    'stored play f12: True 0.1333 400',
    'stored restart f12: True 0.0667 200',
    'stored stop and play f13: True 0.0667 200',
    'delay f10: True 0 0',
    'delay f25: True 0 0',
    'delay f26: True 0.0333 100',
    'delay stopped f12: False 0 0',
    'delay stopped f26: False 0 0',
    'delay overridden f12: True 0 0',
    'delay overridden f13: True 0.0333 100',
    'shot f10: True 0 0',
    'shot f20: True 0 0',
    'shot f21: False 0 0',
    'shot stopped f15: False 0 0',
    'pitched shot f15: True 0 0',
    'pitched shot f16: False 0 0',
    'same clip f12: True 0.1 300',
    'other clip f12: False 0 100',
    'disabled f12: False 0 0',
    'enabled again f13: False 0 0',
    'unseen looping f10: True 0 0',
    'unseen looping f12: True 0.0667 200',
    'unseen one-shot clip f10: False 0 0',
    'clone awake: True 0.0333 100',
    'clone no clip: False 0 0',
    'clone not on awake: False 0 0',
    'clone made an entry first: False 0 0',
    'clone disabled: False 0 0',
    'clone of a template cached silent: False 0 0',
    'null source held: NullReferenceException',
    'null source native: NullReferenceException',
    'inactive: Play,set_timeSamples,set_pitch,set_loop,Pause,UnPause,PlayOneShot,set_clip,Stop; 0 new entries; reads False 300',
  ], 'each line reads isPlaying, time and timeSamples; a 1050-sample clip at 3000 Hz plays 100 samples a 30 fps capture frame at pitch 1');
});
