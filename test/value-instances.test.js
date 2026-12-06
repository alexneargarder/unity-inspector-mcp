import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cecil } from './support/cecil.js';

const { classSource } = await import('../lib/script-include.js');

const FIXTURE = `namespace Fixture
{
    public struct Pair<T> { public T item; public T Get() { return item; } }
    public class Box<T> { public T value; public T Read() { return value; } }
    public class Duo<A, B> { public A first; public B second; public B Second() { return second; } }
    public class Holder<T>
    {
        public T held;
        public T Take<U>(U extra) { Pair<U> kept = new Pair<U>(); kept.item = extra; kept.Get(); return held; }
    }
    public class Outer { public class Inner<T> { public T value; public T Read() { return value; } } }
    public class User
    {
        public int Value() { Pair<int> pair = new Pair<int>(); return pair.Get(); }
        public int Method() { return new Holder<int>().Take<long>(1L); }
        public int Nested() { return new Box<Pair<int>>().Read().Get(); }
        public int Arrays() { return new Duo<int[], int>().Second() + new Duo<int[,], int>().Second(); }
        public string Reference() { return new Box<string>().Read(); }
        public int NestedType() { return new Outer.Inner<int>().Read(); }
    }
}
`;

const slice = (source, from, to, after = 0) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start > 0 && end > start, `${from} … ${to}`);
  return source.slice(start, end + after);
};

const harness = (seed) => `using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
public static class Harness
{
    private const string ValueInstancesSlot = "slot";
    private static readonly object[][] WalkVisitors = {
${slice(seed, '        new object[]\n        {\n            ValueInstancesSlot,', '        new object[]\n        {\n            StoredTimeSlot,')}
    };
${slice(seed, '    private static string TypeKey(Mono.Cecil.TypeReference type)', '    // Read from the files: GetMethodBody')}
    private static void Close(object[] found)
    {
${slice(seed, '                    if (found[3] == null)', 'found[3] = closed;\n                    }', 'found[3] = closed;\n                    }'.length)}
    }
    private static List<MethodBase> Copies(Dictionary<string, List<string[]>> instances, MethodBase caller)
    {
        List<MethodBase> copies = new List<MethodBase>();
        Type owner = caller.DeclaringType;
        List<string[]> names;
${slice(seed, '                            if (!caller.ContainsGenericParameters) copies.Add(caller);', '                            foreach (System.Reflection.MethodBase copy in copies)')}
        return copies;
    }
    public static void Main(string[] args)
    {
        Assembly fixture = Assembly.LoadFrom(args[0]);
        object[] visitor = WalkVisitors[0];
        object[] found = (object[])((Func<Module[], string[], object, object>)visitor[2])(new[] { fixture.ManifestModule }, new[] { args[0] }, null);
        Action<object, int, Mono.Cecil.MethodDefinition> visit = (Action<object, int, Mono.Cecil.MethodDefinition>)visitor[3];
        foreach (Mono.Cecil.TypeDefinition type in Mono.Cecil.ModuleDefinition.ReadModule(args[0]).GetTypes())
        {
            foreach (Mono.Cecil.MethodDefinition method in type.Methods) if (method.HasBody) visit(found, 0, method);
        }
        Close(found);
        foreach (KeyValuePair<string, List<string[]>> entry in (Dictionary<string, List<string[]>>)found[3])
        {
            foreach (string[] name in entry.Value)
            {
                Console.WriteLine("closed " + entry.Key + " => " + string.Join(" + ", name));
                foreach (string part in name)
                {
                    Type resolved = Resolve(part);
                    Console.WriteLine("resolve " + part + " => " + (resolved == null ? "null" : resolved.ToString()));
                }
            }
        }
        foreach (Type type in fixture.GetTypes())
        {
            foreach (MethodInfo method in type.GetMethods(BindingFlags.DeclaredOnly | BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public))
            {
                if (!method.ContainsGenericParameters) continue;
                foreach (MethodBase copy in Copies((Dictionary<string, List<string[]>>)found[3], method))
                {
                    Console.WriteLine("copy " + copy.DeclaringType + " " + copy + (copy.ContainsGenericParameters ? " open" : ""));
                }
            }
        }
    }
}
`;

const run = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'value-instances-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'fixture.cs'), FIXTURE);
  writeFileSync(join(dir, 'harness.cs'), harness(classSource('LevelSeed')));
  const exec = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf-8' });
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  exec('mcs', ['-target:library', '-nowarn:414,169,649', `-out:${join(dir, 'fixture.dll')}`, join(dir, 'fixture.cs')]);
  exec('mcs', ['-r:System.Core.dll', `-r:${cecil}`, `-out:${join(dir, 'harness.exe')}`, join(dir, 'harness.cs')]);
  return exec('mono', [join(dir, 'harness.exe'), join(dir, 'fixture.dll')]).trim().split('\n');
};

const skip = cecil ? false : 'needs mono, mcs and Mono.Cecil';
let lines;
const output = (t) => (lines ??= run(t));

const cases = [
  ['a generic struct instantiated with a value type', [
    'closed Fixture.Pair`1, fixture => Fixture.Pair`1[[System.Int32, mscorlib]], fixture',
    'resolve Fixture.Pair`1[[System.Int32, mscorlib]], fixture => Fixture.Pair`1[System.Int32]',
    'copy Fixture.Pair`1[System.Int32] Int32 Get()',
  ]],
  ['a generic method on a generic type, instantiated with value types', [
    'closed Fixture.Holder`1, fixture::Take/1/1 => Fixture.Holder`1[[System.Int32, mscorlib]], fixture + System.Int64, mscorlib',
    'closed Fixture.Holder`1, fixture => Fixture.Holder`1[[System.Int32, mscorlib]], fixture',
    'resolve Fixture.Holder`1[[System.Int32, mscorlib]], fixture => Fixture.Holder`1[System.Int32]',
    'resolve System.Int64, mscorlib => System.Int64',
    'copy Fixture.Holder`1[System.Int32] Int32 Take[Int64](Int64)',
  ]],
  ['a generic struct the generic method instantiates with its own parameter, filled from the method\'s value-type instantiation', [
    'closed Fixture.Pair`1, fixture => Fixture.Pair`1[[System.Int64, mscorlib]], fixture',
    'resolve Fixture.Pair`1[[System.Int64, mscorlib]], fixture => Fixture.Pair`1[System.Int64]',
    'copy Fixture.Pair`1[System.Int64] Int64 Get()',
  ]],
  ['a generic type whose argument is itself a generic value-type instantiation', [
    'closed Fixture.Box`1, fixture => Fixture.Box`1[[Fixture.Pair`1[[System.Int32, mscorlib]], fixture]], fixture',
    'resolve Fixture.Box`1[[Fixture.Pair`1[[System.Int32, mscorlib]], fixture]], fixture => Fixture.Box`1[Fixture.Pair`1[System.Int32]]',
    'copy Fixture.Box`1[Fixture.Pair`1[System.Int32]] Fixture.Pair`1[System.Int32] Read()',
  ]],
  ['a rank 1 array type argument beside a value type', [
    'closed Fixture.Duo`2, fixture => Fixture.Duo`2[[System.Int32[], mscorlib],[System.Int32, mscorlib]], fixture',
    'resolve Fixture.Duo`2[[System.Int32[], mscorlib],[System.Int32, mscorlib]], fixture => Fixture.Duo`2[System.Int32[],System.Int32]',
    'copy Fixture.Duo`2[System.Int32[],System.Int32] Int32 Second()',
  ]],
  ['a rank 2 array type argument beside a value type', [
    'closed Fixture.Duo`2, fixture => Fixture.Duo`2[[System.Int32[,], mscorlib],[System.Int32, mscorlib]], fixture',
    'resolve Fixture.Duo`2[[System.Int32[,], mscorlib],[System.Int32, mscorlib]], fixture => Fixture.Duo`2[System.Int32[,],System.Int32]',
    'copy Fixture.Duo`2[System.Int32[,],System.Int32] Int32 Second()',
  ]],
  ['a generic type nested in another type, instantiated with a value type', [
    'closed Fixture.Outer+Inner`1, fixture => Fixture.Outer+Inner`1[[System.Int32, mscorlib]], fixture',
    'resolve Fixture.Outer+Inner`1[[System.Int32, mscorlib]], fixture => Fixture.Outer+Inner`1[System.Int32]',
    'copy Fixture.Outer+Inner`1[System.Int32] Int32 Read()',
  ]],
];

for (const [input, expected] of cases) {
  test(`the value-type closure names ${input}, Resolve turns each name back into its closed type, and the caller rebuild gets its closed method`, { skip }, (t) => {
    const found = output(t);
    for (const line of expected) assert.ok(found.includes(line), `${line}\n${found.join('\n')}`);
  });
}

test('the value-type closure leaves out a reference-type instantiation, and names nothing the other inputs do not', { skip }, (t) => {
  const found = output(t);
  assert.deepEqual(found.filter((line) => line.includes('System.String')), [], 'Box<string> shares reference-type code, so it has no copy to rebuild');
  assert.deepEqual([...new Set(found)].sort(), [...new Set(cases.flatMap(([, expected]) => expected))].sort());
  assert.ok(found.every((line) => !line.endsWith(' => null') && !line.endsWith(' open')), 'every name resolves and every copy is closed');
});
