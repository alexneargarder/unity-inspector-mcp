import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { INCLUDE_SOURCES, classSource, includeClasses } = await import('../lib/script-include.js');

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
