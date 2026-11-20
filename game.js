#!/usr/bin/env node
import { spawn } from 'child_process';
import { chmodSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseArgs } from 'util';

import { SESSION_ID_RE, serverStateDir } from './lib/instance.js';
import { isMainModule } from './lib/main-module.js';

const WRAPPER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wrapper.js');
const USAGE = [
  'Usage:',
  '  node game.js serve [--socket <path>] [--idle <minutes>]',
  '  node game.js call <id | --socket <path>> <tool> <json|@file|->',
  '  node game.js tools <id | --socket <path>> [name]',
  '  node game.js stop <id | --socket <path>>',
].join('\n');
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const DEFAULT_IDLE_MINUTES = 30;
const MAX_TIMER_MS = 2 ** 31 - 1;
const PROTOCOL_VERSION = '2025-06-18';
const START_TIMEOUT_MS = 60000;
const WRAPPER_END_WAIT_MS = millisecondsSetting('UNITY_INSPECTOR_MCP_WRAPPER_END_WAIT_MS', 15000);
const KILLED_WRAPPER_WAIT_MS = 3000;
const ID_FD = 3;
const STOP_METHOD = 'serve/stop';
const FORWARDED = new Set(['tools/call', 'tools/list']);

function millisecondsSetting(name, fallback) {
  const configured = String(process.env[name] ?? '').trim();
  const value = configured === '' ? NaN : Number(configured);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const log = (line) => {
  try { process.stderr.write(`${line}\n`); } catch {}
};

class UsageError extends Error {}

function readLines(stream, onLine) {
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

const send = (stream, message) => {
  if (stream.writable) stream.write(`${JSON.stringify(message)}\n`);
};

function gamesDir() {
  return path.join(serverStateDir(), 'games');
}

function socketForId(id) {
  const match = /^(?:.*-)?([0-9a-f]{8})$/.exec(id);
  if (!match || !SESSION_ID_RE.test(id)) {
    throw new UsageError(`${JSON.stringify(id)} is not a server's id: give the id its serve printed, or its last 8 hex digits`);
  }
  return path.join(gamesDir(), `${match[1]}.sock`);
}

function parse(argv, options) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true });
  } catch (err) {
    throw new UsageError(err.message);
  }
}

function targetSocket(argv, { min, max }) {
  const { values, positionals } = parse(argv, { socket: { type: 'string' } });
  let socket;
  let rest;
  if (values.socket !== undefined) {
    if (!values.socket) throw new UsageError('--socket must not be empty');
    socket = path.resolve(values.socket);
    rest = positionals;
  } else {
    if (positionals.length === 0) throw new UsageError('No server given: an id or --socket <path>');
    socket = socketForId(positionals[0]);
    rest = positionals.slice(1);
  }
  if (rest.length < min) throw new UsageError('Missing arguments');
  if (rest.length > max) throw new UsageError(`Unexpected argument ${rest[max]}`);
  return { socket, rest };
}

async function readArguments(spec) {
  let text;
  if (spec === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    text = Buffer.concat(chunks).toString('utf8');
  } else if (spec.startsWith('@')) {
    try {
      text = readFileSync(spec.slice(1), 'utf8');
    } catch (err) {
      throw new UsageError(`Cannot read the arguments file ${spec.slice(1)}: ${err.code ?? err.message}`);
    }
  } else {
    text = spec;
  }
  let args;
  try {
    args = JSON.parse(text);
  } catch (err) {
    throw new UsageError(`The arguments are not JSON: ${err.message}`);
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new UsageError('The arguments must be a JSON object');
  }
  return args;
}

function connectTo(socketPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

async function liveServerAt(socketPath) {
  try {
    (await connectTo(socketPath)).destroy();
    return true;
  } catch (err) {
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') return false;
    throw err;
  }
}

// The server cancels a call whose connection closes before its answer, so a signal closes it
function ask(socketPath, request) {
  return new Promise((resolve, reject) => {
    let socket = null;
    let settled = false;
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    const stopListening = () => { for (const signal of signals) process.off(signal, signaled); };
    const settle = (fn) => {
      if (settled) return;
      settled = true;
      stopListening();
      fn();
    };
    function signaled(signal) {
      settle(() => {
        socket?.destroy();
        resolve({ signal });
      });
    }
    for (const signal of signals) process.on(signal, signaled);

    connectTo(socketPath).then((connected) => {
      socket = connected;
      if (settled) {
        socket.destroy();
        return;
      }
      socket.on('error', () => {});
      readLines(socket, (message) => {
        if (message.id === request.id) settle(() => resolve({ response: message, socket }));
      });
      socket.on('close', () => settle(() => resolve({ response: null })));
      send(socket, request);
    }, (err) => settle(() => reject(err)));
  });
}

function unreachable(socketPath, err) {
  log(`No game.js server answers at ${socketPath}: ${err.code ?? err.message}`);
  return EXIT_USAGE;
}

function printResult(response) {
  if (response.error) {
    log(response.error.message ?? JSON.stringify(response.error));
    return EXIT_FAILED;
  }
  const [reply = '', ...notices] = (response.result?.content ?? []).filter((item) => item?.type === 'text').map((item) => item.text);
  process.stdout.write(`${reply}\n`);
  for (const notice of notices) log(notice);
  return response.result?.isError ? EXIT_FAILED : EXIT_OK;
}

async function callCommand(argv) {
  const { socket, rest } = targetSocket(argv, { min: 2, max: 2 });
  const [tool, spec] = rest;
  const args = await readArguments(spec);
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } };
  let answer;
  try {
    answer = await ask(socket, request);
  } catch (err) {
    return unreachable(socket, err);
  }
  if (answer.signal) {
    log(`Canceled: ${answer.signal} arrived before ${tool} was answered`);
    return EXIT_FAILED;
  }
  if (answer.response === null) {
    log(`The server at ${socket} closed the connection before answering ${tool}`);
    return EXIT_USAGE;
  }
  answer.socket.destroy();
  return printResult(answer.response);
}

async function toolsCommand(argv) {
  const { socket, rest } = targetSocket(argv, { min: 0, max: 1 });
  const [name] = rest;
  let answer;
  try {
    answer = await ask(socket, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  } catch (err) {
    return unreachable(socket, err);
  }
  if (answer.signal) return EXIT_FAILED;
  if (answer.response === null) {
    log(`The server at ${socket} closed the connection before listing its tools`);
    return EXIT_USAGE;
  }
  answer.socket.destroy();
  if (answer.response.error) return printResult(answer.response);
  const tools = answer.response.result?.tools ?? [];
  if (name === undefined) {
    process.stdout.write(tools.map((tool) => `${tool.name}: ${tool.description ?? ''}\n`).join(''));
    return EXIT_OK;
  }
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) {
    log(`This server has no tool ${JSON.stringify(name)}; its tools are ${tools.map((candidate) => candidate.name).join(', ')}`);
    return EXIT_FAILED;
  }
  process.stdout.write(`${JSON.stringify(tool, null, 2)}\n`);
  return EXIT_OK;
}

async function stopCommand(argv) {
  const { socket } = targetSocket(argv, { min: 0, max: 0 });
  let answer;
  try {
    answer = await ask(socket, { jsonrpc: '2.0', id: 1, method: STOP_METHOD });
  } catch (err) {
    return unreachable(socket, err);
  }
  if (answer.signal) return EXIT_FAILED;
  if (answer.response === null) {
    log(`The server at ${socket} closed the connection before answering the stop`);
    return EXIT_USAGE;
  }
  let code = printResult(answer.response);
  await new Promise((resolve) => {
    if (answer.socket.destroyed) resolve();
    else answer.socket.once('close', resolve);
  });
  const elsewhere = code === EXIT_FAILED ? targetNotOwnInstance(answer.response.result) : null;
  if (elsewhere !== null) {
    log(`The game.js server has ended${elsewhere === 'remote' ? ', leaving the remote game it pointed at running' : ''}. ` +
      'Its own instance, if it has one, is stopped and removed as the server ends.');
    if (elsewhere === 'remote') code = EXIT_OK;
  }
  return code;
}

function targetNotOwnInstance(result) {
  if (result?._meta?.instanceAbsent === true) return 'absent';
  try {
    if (JSON.parse(result?.content?.[0]?.text ?? 'null')?.target === 'remote') return 'remote';
  } catch {}
  return null;
}

function parseServe(argv) {
  const { values, positionals } = parse(argv, { socket: { type: 'string' }, idle: { type: 'string' } });
  if (positionals.length > 0) throw new UsageError(`Unexpected argument ${positionals[0]}`);
  if (values.socket === '') throw new UsageError('--socket must not be empty');
  let idleMs = DEFAULT_IDLE_MINUTES * 60000;
  if (values.idle !== undefined) {
    const minutes = Number(values.idle);
    idleMs = minutes * 60000;
    if (values.idle.trim() === '' || !Number.isFinite(minutes) || minutes <= 0 || idleMs > MAX_TIMER_MS) {
      throw new UsageError(`--idle takes a positive number of minutes up to ${Math.floor(MAX_TIMER_MS / 60000)}, got ${values.idle}`);
    }
  }
  return { socket: values.socket === undefined ? null : path.resolve(values.socket), idleMs };
}

function socketAt(socketPath) {
  let stat;
  try {
    stat = lstatSync(socketPath, { bigint: true });
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (!stat.isSocket()) throw new Error(`${socketPath} exists and is not a socket`);
  return stat;
}

async function refuseLiveServer(socketPath, live) {
  if (await live(socketPath)) throw new Error(`A game.js server already listens on ${socketPath}`);
}

const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs;

export function socketOwner(socketPath, { live = liveServerAt } = {}) {
  let listening = false;
  return {
    async refuseTaken() {
      if (socketAt(socketPath) !== null) await refuseLiveServer(socketPath, live);
    },
    async claim() {
      for (;;) {
        const found = socketAt(socketPath);
        if (found === null) return;
        await refuseLiveServer(socketPath, live);
        // Another serve may have replaced the dead socket during the check, so only the file found dead goes
        const now = socketAt(socketPath);
        if (now === null) return;
        if (sameFile(found, now)) {
          unlinkSync(socketPath);
          return;
        }
      }
    },
    listen(server) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        const umask = process.umask(0o177);
        try {
          server.listen(socketPath, () => {
            server.off('error', reject);
            listening = true;
            resolve();
          });
        } finally {
          process.umask(umask);
        }
      });
    },
    release() {
      if (!listening) return;
      listening = false;
      try { unlinkSync(socketPath); } catch {}
    },
  };
}

async function serveCommand(argv) {
  const options = parseServe(argv);
  if (options.socket !== null) {
    try {
      await socketOwner(options.socket).refuseTaken();
    } catch (err) {
      log(err.message);
      return EXIT_FAILED;
    }
  }

  const wrapper = spawn(process.execPath, [WRAPPER_PATH, '--own-instance'], {
    stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
    env: { ...process.env, UNITY_INSPECTOR_MCP_ID_FD: String(ID_FD) },
  });
  wrapper.stdin.on('error', () => {});
  const wrapperExit = new Promise((resolve) => wrapper.once('exit', (code, signal) => resolve({ code, signal })));
  wrapper.once('error', (err) => log(`Could not start wrapper.js: ${err.message}`));

  let idText = '';
  wrapper.stdio[ID_FD].setEncoding('utf8');
  wrapper.stdio[ID_FD].on('data', (text) => { idText += text; });
  const idHanded = new Promise((resolve) => wrapper.stdio[ID_FD].once('close', () => resolve(idText.trim() || null)));

  let nextUpstreamId = 1;
  const upstream = new Map();
  readLines(wrapper.stdout, (message) => {
    if (message.id === undefined || message.id === null || message.method !== undefined) return;
    const waiting = upstream.get(message.id);
    if (!waiting) return;
    upstream.delete(message.id);
    waiting(message);
  });
  const request = (method, params) => {
    const id = nextUpstreamId++;
    const answered = new Promise((resolve) => upstream.set(id, resolve));
    send(wrapper.stdin, { jsonrpc: '2.0', id, method, params });
    return { id, answered };
  };
  const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(null), ms).unref())]);
  const ended = wrapperExit.then((exit) => ({ exit }));

  const id = await Promise.race([idHanded, ended.then(() => null)]);
  if (id === null) {
    const exit = await within(wrapperExit, WRAPPER_END_WAIT_MS);
    wrapper.kill('SIGKILL');
    log(`The server did not start${exit ? `: wrapper.js exited with ${exit.signal ?? `status ${exit.code}`}` : ''}`);
    return EXIT_FAILED;
  }

  const abandon = async (why) => {
    log(why);
    wrapper.stdin.end();
    if (!(await within(wrapperExit, WRAPPER_END_WAIT_MS))) wrapper.kill('SIGKILL');
    return EXIT_FAILED;
  };

  const init = request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'game.js', version: '1.0.0' },
  });
  const initialized = await Promise.race([within(init.answered, START_TIMEOUT_MS), ended]);
  if (!initialized || initialized.exit || initialized.error) {
    return abandon(`The server did not answer initialize${initialized?.error ? `: ${initialized.error.message}` : initialized?.exit ? ': wrapper.js exited' : ` within ${START_TIMEOUT_MS / 1000}s`}`);
  }
  send(wrapper.stdin, { jsonrpc: '2.0', method: 'notifications/initialized' });

  const state = await Promise.race([within(request('tools/call', { name: 'game_state', arguments: {} }).answered, START_TIMEOUT_MS), ended]);
  if (state?.exit) return abandon('The server ended before it answered game_state');
  let stage = null;
  try {
    stage = JSON.parse(state?.result?.content?.[0]?.text ?? 'null')?.instance?.stage ?? null;
  } catch {}

  const socketPath = options.socket ?? socketForId(id);
  const owner = socketOwner(socketPath);
  const clients = new Set();
  const inFlight = new Map();
  let ending = null;
  let idleTimer = null;

  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (ending || inFlight.size > 0) return;
    idleTimer = setTimeout(() => finish(`no call for ${options.idleMs / 60000} minutes`, EXIT_OK), options.idleMs);
  };

  const settleCall = (upstreamId) => {
    inFlight.delete(upstreamId);
    upstream.delete(upstreamId);
    armIdle();
  };

  const forward = (client, message, onAnswer, { outlivesClient = false } = {}) => {
    const sent = request(message.method, message.params);
    inFlight.set(sent.id, { client, clientId: message.id, outlivesClient });
    clearTimeout(idleTimer);
    sent.answered.then((answer) => {
      if (!inFlight.has(sent.id)) return;
      settleCall(sent.id);
      onAnswer({ ...answer, id: message.id });
    });
    return sent.id;
  };

  const cancelUpstream = (upstreamId, reason) => {
    settleCall(upstreamId);
    send(wrapper.stdin, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: upstreamId, reason } });
  };

  const server = net.createServer((client) => {
    if (ending) {
      client.destroy();
      return;
    }
    clients.add(client);
    client.on('error', () => {});
    client.on('close', () => {
      clients.delete(client);
      for (const [upstreamId, call] of [...inFlight]) {
        if (call.client === client && !call.outlivesClient) cancelUpstream(upstreamId, 'the game.js client went away');
      }
    });
    readLines(client, (message) => {
      if (message.id === undefined || message.id === null) return;
      const refuse = (text) => send(client, { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: text } });
      if (ending) return refuse(`This server is ending (${ending}); the call was not sent`);
      if (message.method === STOP_METHOD) {
        forward(client, { id: message.id, method: 'tools/call', params: { name: 'stop_game', arguments: { remove: true } } }, (answer) => {
          send(client, answer);
          finish('stop', EXIT_OK);
        }, { outlivesClient: true });
        return;
      }
      if (!FORWARDED.has(message.method)) return refuse(`game.js serve does not forward ${message.method}`);
      forward(client, message, (answer) => send(client, answer));
    });
  });

  const finish = async (reason, code) => {
    if (ending) return;
    ending = reason;
    clearTimeout(idleTimer);
    server.close();
    owner.release();
    for (const [upstreamId, call] of [...inFlight]) {
      inFlight.delete(upstreamId);
      upstream.delete(upstreamId);
      send(call.client, {
        jsonrpc: '2.0',
        id: call.clientId,
        error: { code: -32000, message: `The game.js server ended (${reason}) before this call was answered; the command may already have run in the game.` },
      });
    }
    wrapper.stdin.end();
    if (!(await within(wrapperExit, WRAPPER_END_WAIT_MS))) {
      wrapper.kill('SIGKILL');
      await within(wrapperExit, KILLED_WRAPPER_WAIT_MS);
    }
    for (const client of clients) client.end();
    process.exitCode = code;
    setTimeout(() => process.exit(code), 1000).unref();
  };

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => finish(signal, EXIT_OK));
  wrapperExit.then((exit) => {
    if (!ending) {
      log(`wrapper.js exited with ${exit.signal ?? `status ${exit.code}`}; ending the game.js server`);
      finish('the server process exited', EXIT_FAILED);
    }
  });

  try {
    if (options.socket === null) {
      mkdirSync(gamesDir(), { recursive: true, mode: 0o700 });
      chmodSync(gamesDir(), 0o700);
    }
    await owner.claim();
    if (ending) return null;
    await owner.listen(server);
    if (ending) {
      server.close();
      owner.release();
      return null;
    }
    chmodSync(socketPath, 0o600);
  } catch (err) {
    log(`Cannot listen on ${socketPath}: ${err.message}`);
    finish('it could not listen', EXIT_FAILED);
    return null;
  }

  process.stdout.write(`${JSON.stringify({ id, stage, socket: socketPath })}\n`);
  armIdle();
  return null;
}

const COMMANDS = { serve: serveCommand, call: callCommand, tools: toolsCommand, stop: stopCommand };

async function main([command, ...argv]) {
  const run = COMMANDS[command];
  try {
    if (!run) throw new UsageError(command === undefined ? 'No command given' : `Unknown command ${command}`);
    return await run(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    log(err.message);
    log(USAGE);
    return EXIT_USAGE;
  }
}

if (isMainModule(import.meta.url)) {
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== null) process.exitCode = code;
    },
    (err) => {
      log(`game.js failed: ${err.stack ?? err.message}`);
      process.exitCode = EXIT_FAILED;
    },
  );
}
