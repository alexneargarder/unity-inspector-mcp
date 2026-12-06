import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

process.env.CLAUDE_SESSION_ID = 'check-test-session';
const { checkCommand } = await import('../lib/check/command.js');

const PLAN = { sequence: [{ wait: 100 }] };

async function validate(t, steps) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'check-command-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.check.json');
  await fs.writeFile(file, JSON.stringify({
    check: 'recorded',
    description: 'a play with a record',
    plays: [{ id: 'p', steps }],
    compare: [{ play: 'p', pair: ['head', 'base'], expected: 'match' }],
  }));
  const out = path.join(dir, 'out');
  const written = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => {
    written.push(String(chunk));
    return true;
  };
  let code;
  try {
    code = await checkCommand([file, '--out', out]);
  } finally {
    process.stderr.write = write;
  }
  const lines = written.join('').split('\n').filter((line) => line !== '');
  return { code, lines: lines.map((line) => line.replace(`${file}: `, '')), out };
}

test('a record\'s invalid setting is refused for each side before any build or launch, and nothing is written to --out', async (t) => {
  const { code, lines, out } = await validate(t, [{ command: 'simulate_input', params: PLAN, record: { name: 'r', seconds: 0.5 } }]);
  assert.equal(code, 2);
  const message = '"record.seconds" must be a number of seconds from 1 to 30 that makes whole frames at 30 a second, got 0.5';
  assert.deepEqual(lines, [`play p on head: step 1: ${message}`, `play p on base: step 1: ${message}`]);
  await assert.rejects(fs.access(out), 'a run that reached the builds or the launches would have made the folder');
});

test('a record whose seconds is a saved value is checked for its other settings and not for the seconds', async (t) => {
  const { code, lines } = await validate(t, [
    { command: 'execute_code', params: { code: 'return 3;' }, save: 'len' },
    { command: 'simulate_input', params: PLAN, record: { name: 'r', seconds: '{{len}}', box: 0.5 } },
  ]);
  assert.equal(code, 2);
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /^play p on (head|base): step 2: "record\.box" must be a half-size from 1 to 256/);
});
