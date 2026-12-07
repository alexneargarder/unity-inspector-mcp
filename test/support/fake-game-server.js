import { randomBytes } from 'crypto';
import { appendFileSync, existsSync, writeFileSync } from 'fs';
import fs from 'fs/promises';
import { register } from 'node:module';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { STALE_CODE_NOTICE_START, changedSince, serverCodeFiles } from '../../lib/stale-code.js';
import { TEST_RESULTS_SCRATCH } from './session.js';

// Import this before anything that imports lib/game-server.js: the swap below reaches only later imports
const HOOK = `let swap;
export function initialize(data) { swap = data; }
export async function resolve(specifier, context, next) {
  const resolved = await next(specifier, context);
  if (!resolved.url.startsWith('file:') || !resolved.url.endsWith('/lib/game-server.js')) return resolved;
  return { ...resolved, url: swap.to + '?root=' + encodeURIComponent(new URL('..', resolved.url).href) };
}`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`, {
  data: { to: new URL('./fake-game-server-root.js', import.meta.url).href },
});

const ANSWERS = {
  launch_game: (id) => ({ success: true, runningInstances: [{ id, host: os.hostname() }] }),
  stop_game: () => ({ success: true, removed: true }),
  ping: () => ({ success: true, mainThreadAnswered: true }),
  execute_code: () => ({ success: false, error: 'no game answers this fake server' }),
};

let runScript = () => ({ success: false, error: 'no run_test_script answer was set' });
let startState = null;
const answers = new Map();
export const toolCalls = [];
export const serverStarts = [];

export function answerRunTestScript(answer) {
  runScript = answer;
  startState = null;
  answers.clear();
  toolCalls.length = 0;
  serverStarts.length = 0;
}

export function answerTool(name, answer) {
  answers.set(name, answer);
}

export function answerStartState(answer) {
  startState = answer;
}

const controlDir = () => process.env.FAKE_GAME_SERVER_DIR || null;
const record = (entry) => {
  if (controlDir()) appendFileSync(path.join(controlDir(), 'calls.jsonl'), `${JSON.stringify(entry)}\n`);
};
const holds = (point) => controlDir() !== null && existsSync(path.join(controlDir(), `hold-${point}`));
function held(point, canceled = null) {
  writeFileSync(path.join(controlDir(), `at-${point}`), '');
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!existsSync(path.join(controlDir(), `release-${point}`))) return;
      clearInterval(timer);
      resolve();
    }, 25);
    canceled?.then(() => {
      clearInterval(timer);
      resolve(null);
    });
  });
}

let starts = 0;

export async function startGameServer(options = {}, codeRoot) {
  const n = ++starts;
  serverStarts.push(options);
  if (holds(`start-${n}`)) await held(`start-${n}`);
  const startedAt = Date.now();
  const code = fileURLToPath(codeRoot);
  const id = randomBytes(16).toString('hex');
  const root = await fs.mkdtemp(path.join(controlDir() ?? TEST_RESULTS_SCRATCH, 'fake-instances-'));
  record({ start: id, code });
  let next = 1;
  const dir = path.join(root, id);
  const server = {
    id,
    state: startState?.({ id, dir }) ?? { instance: { root: dir } },
    request(method, { name, arguments: args }) {
      toolCalls.push({ id, name, args });
      record({ id, name, args });
      const given = answers.get(name)?.({ args, id, dir });
      const reply = name === 'run_test_script' ? runScript(args) : given ?? (ANSWERS[name] ?? (() => ({})))(id);
      const answer = Promise.resolve(reply).then((value) => {
        const changed = controlDir() === null || !existsSync(path.join(controlDir(), 'guard-code')) ? [] : changedSince(serverCodeFiles(code), startedAt, code);
        const notices = changed.length === 0 ? [] : [{ type: 'text', text: `${STALE_CODE_NOTICE_START} (${changed.join(', ')})` }];
        return { result: { content: [{ type: 'text', text: JSON.stringify(value) }, ...notices] } };
      });
      const point = name === 'run_test_script' ? 'take' : name === 'stop_game' && args?.remove === true ? 'remove' : null;
      if (point === null || !holds(point)) return { id: next++, answered: answer, cancel() {} };
      let cancel;
      const canceled = new Promise((resolve) => { cancel = () => resolve(null); });
      return { id: next++, answered: held(point, canceled).then((value) => (value === null ? null : answer)), cancel };
    },
    end: async () => {
      record({ end: id });
      return { at: new Date() };
    },
  };
  return { server };
}
