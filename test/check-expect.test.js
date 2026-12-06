import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { expectProblems, judgeExpect } = await import('../lib/compare/expect.js');

const scriptWith = (column) => ({
  steps: [{ command: 'simulate_input', params: {}, record: { name: 'run', seconds: 1, columns: [{ name: 'c', of: 'bro', path: 'x' }, column] } }],
});
const problemsFor = (item, scripts) => expectProblems([item], { at: 'play p expect', plays: [{ id: 'p' }], sides: ['head'], playId: 'p', scripts });
const emptyCellProblems = (item, scripts) => problemsFor(item, scripts).filter((problem) => /an empty rows cell reads null, never ""/.test(problem));

test('an expect item comparing "" to a rows cell is refused in value, in a value list, in a where and in a from anchor', () => {
  const scripts = { head: scriptWith({ name: 'd', of: 'bro', path: 'y' }) };
  const read = { on: '*', path: 'rows.run.c', agg: 'last', op: 'equals' };

  assert.equal(emptyCellProblems({ ...read, value: '' }, scripts).length, 1);
  assert.equal(emptyCellProblems({ ...read, op: 'notEquals', value: ['', 'x'] }, scripts).length, 1);
  assert.equal(emptyCellProblems({ on: '*', path: 'rows.run.c', agg: 'count', where: { cell: 'c', op: 'equals', value: '' }, op: '>', value: 0 }, scripts).length, 1);
  assert.equal(emptyCellProblems({ on: '*', path: 'rows.run.c', agg: 'count', where: [{ op: 'equals', value: 'x' }, { op: 'equals', value: '' }], op: '>', value: 0 }, scripts).length, 1);
  assert.equal(emptyCellProblems({ ...read, value: 1, from: { path: 'rows.run.c', op: 'equals', value: '' } }, scripts).length, 1);
  assert.deepEqual(emptyCellProblems({ ...read, value: 'x' }, scripts), [], 'a non-empty value is not refused');
  assert.deepEqual(emptyCellProblems({ on: '*', path: 'report.name', op: 'equals', value: '' }, scripts), [], 'a report value may be an empty string');
});

test('an expect item comparing "" to a pick: "all" column is allowed, in value, in a where and in a from anchor', () => {
  const scripts = { head: scriptWith({ name: 'all', of: 'find:Thing', path: 'name', pick: 'all' }) };
  const read = { on: '*', path: 'rows.run.all', agg: 'last', op: 'equals' };

  assert.deepEqual(problemsFor({ ...read, value: '' }, scripts), []);
  assert.deepEqual(problemsFor({ on: '*', path: 'rows.run.all', agg: 'count', where: { op: 'equals', value: '' }, op: '>', value: 0 }, scripts), []);
  assert.deepEqual(problemsFor({ on: '*', path: 'rows.run.c', agg: 'count', where: { cell: 'all', op: 'equals', value: '' }, op: '>', value: 0 }, scripts), [], 'a where reads the column its cell names');
  assert.deepEqual(problemsFor({ ...read, value: 1, from: { path: 'rows.run.all', op: 'equals', value: '' } }, scripts), []);
});

const savedTake = (value) => ({ script: { steps: [{ command: 'ping', save: 'x' }] }, results: { results: [{ success: true, result: value }] } });
const against = (play) => ({ on: 'head', path: 'saved.x', op: 'equals', to: { play, path: 'saved.x' } });

test('judgeExpect leaves an item reading a play the run left out unjudged, and judges one reading only kept plays', async () => {
  const leftOut = (play) => play === 'dropped';
  const items = [
    against('dropped'),
    { ...against('dropped'), text: 'named' },
    against('kept'),
    { on: 'head', path: 'saved.x', op: 'equals', value: 5 },
    { on: 'base', path: 'saved.x', op: 'equals', to: { play: 'dropped', path: 'saved.x' } },
  ];
  const judged = await judgeExpect(items, 'head', savedTake(5), () => savedTake(5), leftOut);

  assert.deepEqual(judged.map(({ holds }) => holds), [null, null, true, true], 'the item on another side is not judged here at all');
  assert.equal(judged[0].text, 'saved.x equals to dropped:saved.x');
  assert.equal(judged[1].text, 'named');
  assert.equal(judged[0].seen, null);
  assert.equal(judged[0].reason, 'play "dropped" was left out of the run by --only');
  assert.equal(judged[2].reason, undefined);
});

test('judgeExpect judges every item when nothing is left out', async () => {
  const judged = await judgeExpect([against('other')], 'head', savedTake(5), () => savedTake(6));
  assert.deepEqual(judged.map(({ holds, reason }) => [holds, reason]), [[false, undefined]]);
});
