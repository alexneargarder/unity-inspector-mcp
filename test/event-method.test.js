import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { classSource } = await import('../lib/script-include.js');
const { eventMethodProblems } = await import('../lib/steps/record-columns.js');
const { validateEventsTsv } = await import('../lib/check/format/frames.js');

const FIXTURE = `namespace Fixture
{
    public struct Num { }
    public class Ref { }
    public class Base { public void Tick() { } }
    public class Derived : Base { }
    public class Open<T> { public void Run() { } }
    public class OpenChild<T> : Open<T> { }
    public class OpenOverBase<T> : Base { }
    public class Generic { public void Pick<T>() { } }
    public class Shared<T> { public void Run() { } public static void Make() { } }
    public class Pair<A, B> { public void Run() { } }
    public class SharedChild : Shared<SharedChild> { }
    public class ValueChild : Shared<Num> { }
}
`;

const member = (source, signature) => {
  const at = source.indexOf(signature);
  assert.ok(at >= 0, signature);
  const start = source.lastIndexOf('\n', at) + 1;
  const end = source.indexOf('\n    }\n', start);
  return source.slice(start, end + '\n    }\n'.length);
};

const line = (source, text) => {
  const at = source.indexOf(text);
  assert.ok(at >= 0, text);
  return source.slice(source.lastIndexOf('\n', at) + 1, source.indexOf(';\n', at) + 2);
};

const harness = (source) => `using System;
using System.Collections.Generic;
using System.Linq;
public static class ReadPath
{
${member(source, 'public sealed class ReadPathException')}
${line(source, 'private const System.Reflection.BindingFlags MemberFlags')}
${line(source, 'private static readonly Dictionary<string, List<Type>> typesByName')}
${line(source, 'private static readonly HashSet<System.Reflection.Assembly> indexed')}
${['public static System.Reflection.MethodBase ResolveMethod(', 'public static Type EventType(', 'public static Type EventFilter(', 'private static string GenericName(',
  'private static Type FindType(', 'private static List<Type> ScriptTypes(', 'private static List<Type> TypesNamed(', 'private static IEnumerable<Type> TypesOf(',
  'private static string[] Closest(', 'private static int Distance(', 'private static string Signature(', 'private static string Keyword('].map((signature) => member(source, signature)).join('')}
    public static void Main(string[] args)
    {
        System.Reflection.Assembly.LoadFrom(args[0]);
        foreach (string text in args.Skip(1))
        {
            try
            {
                System.Reflection.MethodBase method = ResolveMethod(text);
                Type filter = EventFilter(method, EventType(text, method));
                Console.WriteLine("accept " + text + " => " + method.DeclaringType + "." + method.Name + " filter " + (filter == null ? "none" : filter.FullName));
            }
            catch (ReadPathException ex)
            {
                Console.WriteLine("refuse " + text + ": " + ex.Message);
            }
        }
    }
}
`;

const RULE = '; an event records a method of a non-generic type, or of a closed generic type with a value-type argument, named on that type or on a type deriving from it';
const OPEN = 'whose code is compiled per instantiation of type parameters the name leaves open, so no patch sees the named form alone';
const SHARED = 'whose code is compiled once for every instantiation of Fixture.Shared`1 with reference-type arguments, so no patch sees the named form alone';

const resolved = (() => {
  let found = null;
  return (t) => {
    if (found) return found;
    const dir = mkdtempSync(join(tmpdir(), 'event-method-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'fixture.cs'), FIXTURE);
    writeFileSync(join(dir, 'harness.cs'), harness(classSource('ReadPath')));
    const run = (command, args) => {
      const result = spawnSync(command, args, { cwd: dir, encoding: 'utf-8' });
      assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
      return result.stdout;
    };
    run('mcs', ['-target:library', `-out:${join(dir, 'fixture.dll')}`, join(dir, 'fixture.cs')]);
    run('mcs', ['-r:System.Core.dll', `-out:${join(dir, 'harness.exe')}`, join(dir, 'harness.cs')]);
    found = run('mono', [join(dir, 'harness.exe'), join(dir, 'fixture.dll'),
      'Fixture.Open`1.Run', 'Fixture.OpenChild`1.Run', 'Fixture.OpenOverBase`1.Tick', 'Fixture.Generic.Pick',
      'Fixture.Shared`1[Fixture.Ref].Make', 'Fixture.Shared`1[Fixture.Ref].Run', 'Fixture.SharedChild.Run', 'Fixture.Pair`2[Fixture.Ref,Fixture.Ref].Run',
      'Fixture.Shared`1[Fixture.Num].Run', 'Fixture.Shared`1[Fixture.Num].Make', 'Fixture.ValueChild.Run', 'Fixture.Pair`2[Fixture.Num,Fixture.Ref].Run',
      'Fixture.Base.Tick', 'Fixture.Derived.Tick']).trim().split('\n');
    return found;
  };
})();

const skip = ['mono', 'mcs'].every((tool) => spawnSync('which', [tool]).status === 0) ? false : 'needs mono and mcs';

test('an event method on an open generic type, an open base or a generic method is refused with the one rule', { skip }, (t) => {
  const lines = resolved(t);
  for (const [text, method] of [['Fixture.Open`1.Run', 'Fixture.Open`1[T].Run'], ['Fixture.OpenChild`1.Run', 'Fixture.Open`1[T].Run'],
    ['Fixture.Generic.Pick', 'Fixture.Generic.Pick']]) {
    assert.ok(lines.includes(`refuse ${text}: Event method "${text}" is ${method}, ${OPEN}${RULE}`), `${text}\n${lines.join('\n')}`);
  }
  assert.ok(lines.includes(`refuse Fixture.OpenOverBase\`1.Tick: Event method "Fixture.OpenOverBase\`1.Tick" is Fixture.Base.Tick, named on Fixture.OpenOverBase\`1 with its type parameters left open, which no instance is${RULE}`),
    lines.join('\n'));
});

test('an event method whose code every reference-type instantiation shares is refused with the one rule, static or instance, named on the instantiation or a type deriving from it', { skip }, (t) => {
  const lines = resolved(t);
  for (const [text, method] of [['Fixture.Shared`1[Fixture.Ref].Make', 'Fixture.Shared`1[Fixture.Ref].Make'], ['Fixture.Shared`1[Fixture.Ref].Run', 'Fixture.Shared`1[Fixture.Ref].Run'],
    ['Fixture.SharedChild.Run', 'Fixture.Shared`1[Fixture.SharedChild].Run']]) {
    assert.ok(lines.includes(`refuse ${text}: Event method "${text}" is ${method}, ${SHARED}${RULE}`), `${text}\n${lines.join('\n')}`);
  }
  assert.ok(lines.includes('refuse Fixture.Pair`2[Fixture.Ref,Fixture.Ref].Run: Event method "Fixture.Pair`2[Fixture.Ref,Fixture.Ref].Run" is Fixture.Pair`2[Fixture.Ref,Fixture.Ref].Run, '
    + `whose code is compiled once for every instantiation of Fixture.Pair\`2 with reference-type arguments, so no patch sees the named form alone${RULE}`), lines.join('\n'));
});

test('an event method compiled for one instantiation is accepted, filtered only when named on a type deriving from its declaring type', { skip }, (t) => {
  const accepted = resolved(t).filter((each) => each.startsWith('accept '));
  assert.deepEqual(accepted, [
    'accept Fixture.Shared`1[Fixture.Num].Run => Fixture.Shared`1[Fixture.Num].Run filter none',
    'accept Fixture.Shared`1[Fixture.Num].Make => Fixture.Shared`1[Fixture.Num].Make filter none',
    'accept Fixture.ValueChild.Run => Fixture.Shared`1[Fixture.Num].Run filter Fixture.ValueChild',
    'accept Fixture.Pair`2[Fixture.Num,Fixture.Ref].Run => Fixture.Pair`2[Fixture.Num,Fixture.Ref].Run filter none',
    'accept Fixture.Base.Tick => Fixture.Base.Tick filter none',
    'accept Fixture.Derived.Tick => Fixture.Base.Tick filter Fixture.Derived',
  ]);
});

test('an event method string takes a closed generic type with several type arguments, and commas only inside its brackets', () => {
  const where = 'events entry 1\'s method';
  for (const method of ['Foo`2[A,B].Run', 'NS.Foo`2[System.Int32,System.String].Run(int,bool)', 'Foo`1[Bar`2[A,B]].Run', 'Foo`1[Bar].Run']) {
    assert.deepEqual(eventMethodProblems(method, { where }), [], method);
    assert.deepEqual(validateEventsTsv(`gameFrame\tframe\tmethod\twhen\targs\tvalues\tcaller\n1\t0\t${method}\tbefore\t[]\t\t\n`), [], method);
  }
  for (const method of ['Foo,Bar.Run', 'Foo`2[A,B.Run', 'Foo`2]A,B[.Run', 'Foo.Run,Stop', 'Foo`2[A,B]']) {
    assert.deepEqual(eventMethodProblems(method, { where }), [`${where} must be "Type.Method" or "Type.Method(P1,P2,...)", got ${JSON.stringify(method)}`], method);
  }
});
