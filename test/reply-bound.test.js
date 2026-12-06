import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const { REPLY_MAX_CHARS, RESULTS_FILE_PATTERN, compactReply, replyText, writeReplyFile } = await import('../lib/reply-bound.js');

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reply-bound-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function bounded(t, tool, value, options = {}) {
  const dir = options.dir ?? await tempDir(t);
  const text = await replyText(tool, value, { files: { dir }, ...options });
  assert.ok(text.length <= (options.maxChars ?? REPLY_MAX_CHARS), `${tool}'s reply is ${text.length} characters`);
  return { text, dir };
}

test('a reply within the bound goes out as compact JSON, writing no file', async (t) => {
  const dir = await tempDir(t);
  const value = { success: true, nested: { list: [1, 2, 3] }, text: 'x'.repeat(19000) };
  assert.equal(await replyText('execute_code', value, { files: { dir } }), JSON.stringify(value));
  assert.equal(await replyText('ping', 'Error: short'), 'Error: short');
  assert.deepEqual(await fs.readdir(dir), []);
});

test('an oversized array keeps its longest prefix that fits, the whole value pretty-printed in the file', async (t) => {
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: i, name: `Object${i}` }));
  const { text } = await bounded(t, 'query_gameobjects', { success: true, items });
  const reply = JSON.parse(text);
  assert.ok(reply.items.length > 0 && reply.items.length < 1000);
  assert.deepEqual(reply.items, items.slice(0, reply.items.length));
  assert.ok(text.length > REPLY_MAX_CHARS - 200, 'the prefix is the longest that fits');
  assert.deepEqual(reply.cut.fields, [{ at: '$.items', kept: reply.items.length, of: 1000 }]);
  assert.equal(reply.cut.chars, JSON.stringify({ success: true, items }).length);
  const file = await fs.readFile(reply.cut.file, 'utf8');
  assert.equal(file, JSON.stringify({ success: true, items }, null, 2));
  assert.match(path.basename(reply.cut.file), /\.json$/);
});

test('an oversized string keeps its head, the whole string alone in a .txt file', async (t) => {
  const result = `${'é"'.repeat(20000)}tail`;
  const { text } = await bounded(t, 'execute_code', { success: true, result });
  const reply = JSON.parse(text);
  assert.ok(result.startsWith(reply.result) && reply.result.length > 5000);
  assert.deepEqual(reply.cut.fields, [{ at: '$.result', keptChars: reply.result.length, of: result.length }]);
  assert.match(path.basename(reply.cut.file), /^execute_code-\d+-[\dT-]+Z\.txt$/);
  assert.equal(await fs.readFile(reply.cut.file, 'utf8'), result);
});

test('a nested value is cut inside its largest member, leaving its siblings whole', async (t) => {
  const members = Array.from({ length: 800 }, (_, i) => ({ name: `field${i}`, type: 'Single', value: i }));
  const value = { components: [{ type: 'Transform', members: [] }, { type: 'Mook', members }, { type: 'SpriteSM', members: [] }], children: ['a', 'b'] };
  const { text } = await bounded(t, 'inspect_gameobject', value);
  const reply = JSON.parse(text);
  assert.deepEqual(reply.components.map((component) => component.type), ['Transform', 'Mook', 'SpriteSM']);
  assert.deepEqual(reply.children, ['a', 'b']);
  assert.deepEqual(reply.cut.fields, [{ at: '$.components[1].members', kept: reply.components[1].members.length, of: 800 }]);
  assert.equal(reply.cut.narrow, 'read one component with inspect_component');
  assert.deepEqual(JSON.parse(await fs.readFile(reply.cut.file, 'utf8')), value);
});

test('inspect_gameobject\'s hint offers detailed: false only to a call that passed detailed: true', async (t) => {
  const value = { components: [{ type: 'Mook', members: Array.from({ length: 800 }, (_, i) => ({ name: `field${i}`, value: i })) }] };
  for (const [args, hint] of [
    [{ detailed: true }, 'read one component with inspect_component, or pass detailed: false'],
    [{ detailed: false }, 'read one component with inspect_component'],
  ]) {
    const { text } = await bounded(t, 'inspect_gameobject', value, { args });
    assert.equal(JSON.parse(text).cut.narrow, hint, JSON.stringify(args));
  }
});

test('list_test_scripts\' hint is offered only to a call that passed detail: true', async (t) => {
  const scripts = Array.from({ length: 40 }, (_, i) => ({ name: `script${i}`, title: 'x'.repeat(1000) }));
  for (const [args, hint] of [
    [{ detail: true }, "omit detail to list every script; the file holds each one's detail"],
    [{}, undefined],
  ]) {
    const { text } = await bounded(t, 'list_test_scripts', { count: 40, scripts }, { args });
    assert.equal(JSON.parse(text).cut.narrow, hint, JSON.stringify(args));
  }
});

test('an object of many small members is cut to its first members', async (t) => {
  const value = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`key${i}`, i]));
  const { text } = await bounded(t, 'execute_code', value);
  const reply = JSON.parse(text);
  const kept = Object.keys(reply).filter((key) => key !== 'cut');
  assert.deepEqual(kept, Object.keys(value).slice(0, kept.length));
  assert.deepEqual(reply.cut.fields, [{ at: '$', kept: kept.length, of: 3000 }]);
});

test('read_log keeps the newest whole lines of its content', async (t) => {
  const content = Array.from({ length: 2000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
  const { text } = await bounded(t, 'read_log', { path: '/log', returnedLines: 2000, content });
  const reply = JSON.parse(text);
  assert.ok(content.endsWith(`\n${reply.content}`), 'the kept content starts at a line start');
  assert.match(reply.content, /^line \d+ x+\n/);
  assert.ok(reply.content.endsWith('line 1999 xxxxxxxxxxxxxxxxxxxx'));
  assert.deepEqual(reply.cut.fields, [{ at: '$.content', keptChars: reply.content.length, of: content.length }]);
  assert.equal(reply.cut.narrow, 'pass lines or filter');
  assert.equal(await fs.readFile(reply.cut.file, 'utf8'), content, 'the lines cut from the reply are in the file');
});

test('trace_spawns keeps its oldest records and names the seq to read on from', async (t) => {
  const records = Array.from({ length: 600 }, (_, i) => ({ seq: i + 101, target: 'MapController.SpawnMook_Networked', frame: i }));
  const { text } = await bounded(t, 'trace_spawns', { success: true, tracing: true, seq: 700, records, dropped: {} });
  const reply = JSON.parse(text);
  assert.deepEqual(reply.records, records.slice(0, reply.records.length));
  assert.deepEqual(reply.cut.next, { since: reply.records.at(-1).seq });
  assert.equal(reply.cut.narrow, undefined);
});

test('an error text over the bound keeps its head, the note after it', async (t) => {
  const error = `Error: ${'boom '.repeat(10000)}`;
  const { text } = await bounded(t, 'execute_code', error);
  const [head, note] = text.split('\n\ncut: ');
  assert.ok(error.startsWith(head) && head.startsWith('Error: boom'));
  const cut = JSON.parse(note);
  assert.deepEqual(cut.fields, [{ at: '$', keptChars: head.length, of: error.length }]);
  assert.equal(await fs.readFile(cut.file, 'utf8'), error);
});

test('each tool\'s cut carries its narrowing hint', async (t) => {
  const items = Array.from({ length: 2000 }, (_, i) => ({ id: i }));
  const hints = {
    list_gameobjects: 'pass a smaller maxResults',
    query_gameobjects: 'pass namePattern, componentType or a smaller maxResults',
    inspect_component: 'pass memberPath to read one member',
    inspect_gameobject: 'read one component with inspect_component',
    execute_code: undefined,
  };
  for (const [tool, hint] of Object.entries(hints)) {
    const { text } = await bounded(t, tool, { items });
    assert.equal(JSON.parse(text).cut.narrow, hint, tool);
  }
});

test('the cut files are named by tool and counter, and pruned to the newest', async (t) => {
  const dir = await tempDir(t);
  const value = { items: Array.from({ length: 6000 }, (_, i) => i) };
  let clock = Date.UTC(2026, 0, 1);
  const names = [];
  for (let i = 0; i < 4; i++) {
    clock += 1000;
    const reply = JSON.parse(await replyText('list_gameobjects', value, { files: { dir, keep: 2, now: () => clock } }));
    names.push(path.basename(reply.cut.file));
    const when = new Date(clock);
    await fs.utimes(reply.cut.file, when, when);
  }
  for (const name of names) assert.match(name, /^list_gameobjects-\d+-2026-01-01T00-00-0\d-000Z\.json$/);
  assert.equal(new Set(names.map((name) => name.split('-')[1])).size, 4, 'each cut has its own number');
  assert.deepEqual((await fs.readdir(dir)).sort(), names.slice(2).sort());
  assert.ok(RESULTS_FILE_PATTERN.test('execute_code-3-2026-01-01T00-00-00-000Z.txt'));
  assert.equal(RESULTS_FILE_PATTERN.test('notes.txt'), false);
});

test('a cut whose file cannot be written says why and still fits', async (t) => {
  const dir = await tempDir(t);
  const blocker = path.join(dir, 'not-a-dir');
  await fs.writeFile(blocker, '');
  const { text } = await bounded(t, 'execute_code', { result: 'y'.repeat(50000) }, { dir: blocker });
  const reply = JSON.parse(text);
  assert.equal(reply.cut.file, undefined);
  assert.match(reply.cut.fileError, /^the uncut reply could not be written: /);
});

test('writeReplyFile writes a string as text and anything else pretty-printed', async (t) => {
  const dir = await tempDir(t);
  const now = () => Date.UTC(2026, 10, 2, 9, 30, 15, 123);
  const text = await writeReplyFile('a b', 'plain', { dir, now });
  assert.equal(path.basename(text), 'a-b-2026-11-02T09-30-15-123Z.txt');
  assert.equal(await fs.readFile(text, 'utf8'), 'plain');
  const json = await writeReplyFile('run', { a: 1 }, { dir, now });
  assert.equal(await fs.readFile(json, 'utf8'), '{\n  "a": 1\n}');
});

test('compactReply leaves a non-object reply and an unlisted tool as they are', () => {
  assert.equal(compactReply('list_enemies', null), null);
  const reply = { success: true, allNormal: ['Rambro'] };
  assert.equal(compactReply('swap_bro', reply), reply);
  assert.equal(compactReply('list_bros', reply, true), reply);
});
