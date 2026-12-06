import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cecil } from './support/cecil.js';

const { classSource } = await import('../lib/script-include.js');

const FIXTURE = `using System;
using System.Collections.Generic;
using System.Reflection;
namespace UnityEngine
{
    public static class Time
    {
        public static float time { get { return 1f; } }
        public static float realtimeSinceStartup { get { return 1f; } }
    }
    public class Object
    {
        public static void DontDestroyOnLoad(Object target) { }
        public static Object Instantiate(Object original) { return original; }
    }
    public class Component : Object { public GameObject gameObject { get { return null; } } public Transform transform { get { return null; } } }
    public class Transform : Component { }
    public class MonoBehaviour : Component { }
    public class GameObject : Object
    {
        public GameObject(string name) { }
        public T AddComponent<T>() where T : Component { return default(T); }
        public Component AddComponent(Type type) { return null; }
    }
}
namespace Fixture
{
    using Time = UnityEngine.Time;
    public class Direct { float stamp; public void Write() { stamp = Time.time; } public bool Ready() { return Time.time - stamp > 0.4f; } }
    public class Offset { float next; float cooldown = 2f; public void Write() { next = Time.time + cooldown * 0.5f; } public bool Ready() { return Time.time > next; } }
    public class Local { float trail; public void Write() { float now = Time.time; trail = now; } public bool Old() { return Time.time - trail > 1f; } }
    public class Static { static float last; public void Write() { last = Time.time; } public bool Ready() { return Time.time - last > 1f; } }
    public class Initialized
    {
        static float ready = -1f; static double held = 2.5; static float computed = (float)Math.Sqrt(2.0);
        public void Write() { ready = Time.time; held = Time.realtimeSinceStartup; computed = Time.time; }
    }
    public class Setter { float backing; public float Stamp { get { return backing; } set { backing = value; } } public void Write() { Stamp = Time.time; } }
    public class SetterReader { public bool Ready(Setter setter) { return Time.time - setter.Stamp > 1f; } }
    public class Collection
    {
        Dictionary<object, float> seen = new Dictionary<object, float>();
        float[] marks = new float[2];
        List<float> list = new List<float>();
        public void Write(object key) { seen[key] = Time.time; marks[1] = Time.time; list.Add(Time.time); }
        public bool Ready(object key) { return Time.time - seen[key] > 1f; }
    }
    public class Reflected { public void Write(object target) { target.GetType().GetField("stamp", BindingFlags.NonPublic | BindingFlags.Instance).SetValue(target, Time.time); } }
    public class Alias
    {
        static readonly FieldInfo Next = typeof(Offset).GetField("next", BindingFlags.NonPublic | BindingFlags.Instance);
        public bool Ready(object target) { return Time.time > (float)Next.GetValue(target); }
    }
    public class Real { float pressed; public void Press() { pressed = Time.realtimeSinceStartup; } public bool Twice() { return Time.realtimeSinceStartup - pressed < 0.2f; } }
    public class SelfKeeper : UnityEngine.MonoBehaviour
    {
        float stamp; static float last;
        public void Awake() { UnityEngine.Object.DontDestroyOnLoad(gameObject); }
        public void Write() { stamp = Time.time; last = Time.time; }
        public bool Ready() { return Time.time - stamp > 1f; }
        public bool ReadyStatic() { return Time.time - last > 1f; }
    }
    public class TransformKeeper : UnityEngine.MonoBehaviour
    {
        float stamp;
        public void Awake() { UnityEngine.Object.DontDestroyOnLoad(transform.gameObject); }
        public void Write() { stamp = Time.time; }
    }
    public class Singleton : UnityEngine.MonoBehaviour
    {
        static Singleton instance; float stamp;
        public static void Create() { UnityEngine.GameObject host = new UnityEngine.GameObject("host"); UnityEngine.Object.DontDestroyOnLoad(host); instance = host.AddComponent<Singleton>(); }
        public void Write() { stamp = Time.time; }
    }
    public class TypedSingleton : UnityEngine.MonoBehaviour
    {
        static TypedSingleton instance; float stamp;
        public static void Create() { UnityEngine.GameObject host = new UnityEngine.GameObject("host"); UnityEngine.Object.DontDestroyOnLoad(host); instance = (TypedSingleton)host.AddComponent(typeof(TypedSingleton)); }
        public void Write() { stamp = Time.time; }
    }
    public class Dropped : UnityEngine.MonoBehaviour { float stamp; public void Write() { stamp = Time.time; } }
    public class DroppedByType : UnityEngine.MonoBehaviour { float stamp; public void Write() { stamp = Time.time; } }
    public class Starter
    {
        public void Start()
        {
            UnityEngine.GameObject host = new UnityEngine.GameObject("host");
            UnityEngine.Object.DontDestroyOnLoad(host);
            host.AddComponent<Dropped>();
            host.AddComponent(typeof(DroppedByType));
        }
    }
    public class Prefab : UnityEngine.MonoBehaviour { float stamp; public void Write() { stamp = Time.time; } public bool Ready() { return Time.time - stamp > 1f; } }
    public class Factory
    {
        Prefab template;
        public void Setup() { UnityEngine.GameObject host = new UnityEngine.GameObject("template"); UnityEngine.Object.DontDestroyOnLoad(host); template = host.AddComponent<Prefab>(); }
        public Prefab Clone() { return (Prefab)UnityEngine.Object.Instantiate(template); }
    }
    public class Back { float back; public void Write() { back = Time.time - 0.5f; } public bool Ready() { return Time.time > back; } }
    public class StaticCollection
    {
        static Dictionary<object, float> seen = new Dictionary<object, float>();
        static float[] marks = new float[2];
        public void Write(object key) { seen[key] = Time.time; marks[1] = Time.time; }
        public bool Ready(object key) { return Time.time - seen[key] > 1f; }
    }
    public class Phase
    {
        float wave; float left; float end = 5f;
        public void Update() { wave = (float)Math.Sin(Time.time * 3f); left = end - Time.time; }
        public float Read() { return wave + left + Time.time; }
    }
}
`;

const harness = (visitor) => `using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
public class Map {}
public static class Harness
{
    private const string SourceHash = "test";
    private const string StoredTimeSlot = "slot";
    private static readonly object[][] WalkVisitors = {
${visitor}
    };
    public static void Main(string[] args)
    {
        Assembly fixture = Assembly.LoadFrom(args[0]);
        object[] visitor = WalkVisitors[0];
        Func<object, string, bool> needs = (Func<object, string, bool>)visitor[1];
        Console.WriteLine("needs fixture " + needs(null, args[0]));
        string managed = System.IO.Path.GetDirectoryName(typeof(Map).Assembly.Location);
        Console.WriteLine("needs game library " + needs(null, System.IO.Path.Combine(managed, "Engine.dll")));
        Console.WriteLine("needs game subfolder " + needs(null, System.IO.Path.Combine(System.IO.Path.Combine(managed, "Loader"), "Loader.dll")));
        Console.WriteLine("needs sibling folder " + needs(null, managed + "Mods" + System.IO.Path.DirectorySeparatorChar + "Mod.dll"));
        object results = ((Func<Module[], string[], object, object>)visitor[2])(new[] { fixture.ManifestModule }, new[] { args[0] }, null);
        Action<object, int, Mono.Cecil.MethodDefinition> visit = (Action<object, int, Mono.Cecil.MethodDefinition>)visitor[3];
        foreach (Mono.Cecil.TypeDefinition type in Mono.Cecil.ModuleDefinition.ReadModule(args[0]).GetTypes())
        {
            foreach (Mono.Cecil.MethodDefinition method in type.Methods)
            {
                if (!method.HasBody) continue;
                visit(results, 0, method);
                visit(results, 0, method);
            }
        }
        object[] settled = (object[])((object[])((Func<object, object>)visitor[4])(results))[8];
        foreach (KeyValuePair<string, object[]> field in (Dictionary<string, object[]>)settled[1]) Console.WriteLine("time " + field.Key + ((bool)field.Value[1] ? field.Value[3] == null ? " static" : " static launch " + field.Value[3] : ""));
        foreach (KeyValuePair<string, object[]> field in (Dictionary<string, object[]>)settled[2]) Console.WriteLine("real " + field.Key + ((bool)field.Value[1] ? field.Value[3] == null ? " static" : " static launch " + field.Value[3] : ""));
        foreach (object[] moved in ((Dictionary<string, object[]>)settled[0]).Values)
        {
            MethodBase method = fixture.ManifestModule.ResolveMethod((int)moved[1]);
            string clocks = ((int)moved[2] > 0 && ((string[])moved[3]).Length > 0 ? " level" : "") + ((int)moved[4] > 0 && ((string[])moved[5]).Length > 0 ? " real" : "");
            Console.WriteLine("moved " + method.DeclaringType.Name + "." + method.Name + clocks);
        }
    }
}
`;

test('the walk finds a float field stored from Time.time or real time plus or minus other values, directly, through a local, a setter or a collection, and moves each method touching one, by access, accessor, name or alias', { skip: cecil ? false : 'needs mono, mcs and Mono.Cecil' }, (t) => {
  const seed = classSource('LevelSeed');
  const start = seed.indexOf('        new object[]\n        {\n            StoredTimeSlot,');
  const end = seed.indexOf('\n    };\n', start);
  assert.ok(start > 0 && end > start, 'the stored-time visitor is the last walk visitor');
  const dir = mkdtempSync(join(tmpdir(), 'stored-times-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'mod'));
  mkdirSync(join(dir, 'game'));
  writeFileSync(join(dir, 'mod', 'fixture.cs'), FIXTURE);
  writeFileSync(join(dir, 'game', 'harness.cs'), harness(seed.slice(start, end)));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf-8' });
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  run('mcs', ['-target:library', '-nowarn:414,169', `-out:${join(dir, 'mod', 'fixture.dll')}`, join(dir, 'mod', 'fixture.cs')]);
  run('mcs', ['-r:System.Core.dll', `-r:${cecil}`, `-out:${join(dir, 'game', 'harness.exe')}`, join(dir, 'game', 'harness.cs')]);
  const lines = run('mono', [join(dir, 'game', 'harness.exe'), join(dir, 'mod', 'fixture.dll')]).trim().split('\n').sort();
  assert.deepEqual(lines, [
    'moved Alias.Ready level',
    'moved Back.Ready level',
    'moved Back.Write level',
    'moved Collection.Ready level',
    'moved Collection.Write level',
    'moved Direct.Ready level',
    'moved Direct.Write level',
    'moved Initialized.Write level real',
    'moved Local.Old level',
    'moved Local.Write level',
    'moved Offset.Ready level',
    'moved Offset.Write level',
    'moved Prefab.Ready level',
    'moved Prefab.Write level',
    'moved Real.Press real',
    'moved Real.Twice real',
    'moved Reflected.Write level',
    'moved SelfKeeper.ReadyStatic level',
    'moved SelfKeeper.Write level',
    'moved Setter.Write level',
    'moved SetterReader.Ready level',
    'moved Static.Ready level',
    'moved Static.Write level',
    'moved StaticCollection.Ready level',
    'moved StaticCollection.Write level',
    'needs fixture True',
    'needs game library False',
    'needs game subfolder False',
    'needs sibling folder True',
    'real Fixture.Initialized::held static launch 2.5',
    'real Fixture.Real::pressed',
    'time Fixture.Back::back',
    'time Fixture.Collection::list',
    'time Fixture.Collection::marks',
    'time Fixture.Collection::seen',
    'time Fixture.Direct::stamp',
    'time Fixture.Initialized::computed static launch 0',
    'time Fixture.Initialized::ready static launch -1',
    'time Fixture.Local::trail',
    'time Fixture.Offset::next',
    'time Fixture.Prefab::stamp',
    'time Fixture.SelfKeeper::last static launch 0',
    'time Fixture.Setter::backing',
    'time Fixture.Static::last static launch 0',
    'time Fixture.StaticCollection::marks static',
    'time Fixture.StaticCollection::seen static',
  ], 'only the game and the mods are scanned; a phase or a time left until a stored end is no stored time, a time minus a value is one, a static collection has no launch value, an accessor reading no clock moves nothing, '
    + 'a static\'s launch value is the constant its static constructor stores, else 0, and a type keeping itself, or added as a component its adder drops or stores in its own static, '
    + 'has no instance stored time, where a kept prefab held in an instance field and cloned keeps its own');
});
