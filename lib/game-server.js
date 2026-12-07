import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

import { LAUNCHER_QUERY_TIMEOUT_MS, SERVER_STOP_GRACE_MS } from './instance.js';
import { UNCUT_REPLIES_ENV } from './reply-bound.js';

const WRAPPER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'wrapper.js');
const PROTOCOL_VERSION = '2025-06-18';
const START_TIMEOUT_MS = 60000;
const FIRST_STATE_TIMEOUT_MS = 3 * LAUNCHER_QUERY_TIMEOUT_MS + START_TIMEOUT_MS;
const KILLED_WRAPPER_WAIT_MS = 3000;
const ID_FD = 3;

const WRAPPER_END_WAIT_MS = 3 * SERVER_STOP_GRACE_MS + 5000;

export function readLines(stream, onLine) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (text) => {
    buffer += text;
    let at;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message === null || typeof message !== 'object' || Array.isArray(message)) continue;
      onLine(message);
    }
  });
}

export const send = (stream, message) => {
  if (stream.writable) stream.write(`${JSON.stringify(message)}\n`);
};

const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms).unref())]);

export async function startGameServer({ detached = false, uncutReplies = false } = {}) {
  const env = { ...process.env, UNITY_INSPECTOR_MCP_ID_FD: String(ID_FD) };
  if (uncutReplies) env[UNCUT_REPLIES_ENV] = '1';
  else delete env[UNCUT_REPLIES_ENV];
  const wrapper = spawn(process.execPath, [WRAPPER_PATH, '--own-instance'], {
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
    env,
    detached,
  });
  wrapper.stdin.on('error', () => {});
  const exited = new Promise((resolve) => wrapper.once('exit', (code, signal) => resolve({ code, signal, at: new Date() })));
  let spawnError = null;
  wrapper.once('error', (err) => { spawnError = err; });

  let idText = '';
  wrapper.stdio[ID_FD].setEncoding('utf8');
  wrapper.stdio[ID_FD].on('data', (text) => { idText += text; });
  const idHanded = new Promise((resolve) => wrapper.stdio[ID_FD].once('close', () => resolve(idText.trim() || null)));

  let nextId = 1;
  const waiting = new Map();
  readLines(wrapper.stdout, (message) => {
    if (message.id === undefined || message.id === null || message.method !== undefined) return;
    const answer = waiting.get(message.id);
    if (!answer) return;
    waiting.delete(message.id);
    answer(message);
  });
  exited.then(() => {
    for (const answer of waiting.values()) answer(null);
    waiting.clear();
  });

  const request = (method, params) => {
    const id = nextId++;
    const answered = new Promise((resolve) => waiting.set(id, resolve));
    send(wrapper.stdin, { jsonrpc: '2.0', id, method, params });
    return {
      id,
      answered,
      cancel(reason) {
        const answer = waiting.get(id);
        if (!answer) return;
        waiting.delete(id);
        send(wrapper.stdin, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } });
        answer(null);
      },
    };
  };
  const ended = exited.then((exit) => ({ exit }));

  const end = async () => {
    wrapper.stdin.end();
    const exit = await within(exited, WRAPPER_END_WAIT_MS);
    if (exit) return exit;
    wrapper.kill('SIGKILL');
    return within(exited, KILLED_WRAPPER_WAIT_MS);
  };
  const refuse = async (message) => {
    await end();
    return { error: message };
  };

  const id = await Promise.race([idHanded, ended.then(() => null)]);
  if (id === null) {
    const exit = await within(exited, WRAPPER_END_WAIT_MS);
    wrapper.kill('SIGKILL');
    const why = exit ? `: wrapper.js exited with ${exit.signal ?? `status ${exit.code}`}` : spawnError ? `: ${spawnError.message}` : '';
    return { error: `The server did not start${why}` };
  }

  const init = request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'game.js', version: '1.0.0' },
  });
  const initialized = await Promise.race([within(init.answered, START_TIMEOUT_MS), ended]);
  if (!initialized || initialized.exit || initialized.error) {
    return refuse(`The server did not answer initialize${initialized?.error ? `: ${initialized.error.message}` : initialized?.exit ? ': wrapper.js exited' : ` within ${START_TIMEOUT_MS / 1000}s`}`);
  }
  send(wrapper.stdin, { jsonrpc: '2.0', method: 'notifications/initialized' });

  const answered = await Promise.race([within(request('tools/call', { name: 'game_state', arguments: { detail: true } }).answered, FIRST_STATE_TIMEOUT_MS), ended]);
  if (answered?.exit) return refuse('The server ended before it answered game_state');
  let state = null;
  try {
    state = JSON.parse(answered?.result?.content?.[0]?.text ?? 'null');
  } catch {}

  return { server: { id, state, stage: state?.instance?.stage ?? null, request, exited, end } };
}
