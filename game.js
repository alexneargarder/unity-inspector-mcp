#!/usr/bin/env node
import { spawnSync } from 'child_process';
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { parseArgs } from 'util';

import { SESSION_ID_RE, ownInstanceSessionProblem, serverStateDir, useOwnTempDir } from './lib/instance.js';
import { CHECK_USAGE, checkCommand } from './lib/check/command.js';
import { copyServerCode } from './lib/check/code-copy.js';
import { tokenizeCommand } from './lib/command-line.js';
import { readLines, send, startGameServer } from './lib/game-server.js';
import { isMainModule } from './lib/main-module.js';
const USAGE = [
  'Usage:',
  '  node game.js serve [--socket <path>] [--idle <minutes>]',
  '  node game.js call <id | --socket <path>> <tool> <json|@file|->',
  '  node game.js tools <id | --socket <path>> [name]',
  '  node game.js stop <id | --socket <path>>',
  CHECK_USAGE,
  'serve and check need CLAUDE_SESSION_ID, or else CLAUDE_CODE_SESSION_ID, set to an id of 1 to 55 letters, digits, _ and -, which each server names its game instance after.',
].join('\n');
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const DEFAULT_IDLE_MINUTES = 30;
const PARENT_POLL_MS = 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const STOP_METHOD = 'serve/stop';
// The shortest length a supported Node's libuv cuts a longer path to (Node 18's does), so a longer path names another socket
const SOCKET_PATH_MAX = process.platform === 'darwin' ? 103 : 107;
const FORWARDED = new Set(['tools/call', 'tools/list']);

const log = (line) => {
  try { process.stderr.write(`${line}\n`); } catch {}
};

class UsageError extends Error {}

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

function checkedSocket(socket) {
  const bytes = Buffer.byteLength(socket);
  if (process.platform !== 'win32' && bytes > SOCKET_PATH_MAX) {
    throw new UsageError(`Socket path ${socket} is ${bytes} bytes, over the ${SOCKET_PATH_MAX}-byte socket path limit: use a shorter path, such as one under the system temp directory`);
  }
  return socket;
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
    socket = checkedSocket(path.resolve(values.socket));
    rest = positionals;
  } else {
    if (positionals.length === 0) throw new UsageError('No server given: an id or --socket <path>');
    socket = checkedSocket(socketForId(positionals[0]));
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
  if (values.socket === undefined) checkedSocket(socketForId('00000000'));
  const sessionProblem = ownInstanceSessionProblem();
  if (sessionProblem) throw new UsageError(sessionProblem);
  return { socket: values.socket === undefined ? null : checkedSocket(path.resolve(values.socket)), idleMs };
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

  const started = await startGameServer();
  if (started.error) {
    log(started.error);
    return EXIT_FAILED;
  }
  const { id, stage, request, exited: wrapperExit, end: endWrapper } = started.server;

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
    armIdle();
  };

  const forward = (client, message, onAnswer, { outlivesClient = false } = {}) => {
    const sent = request(message.method, message.params);
    inFlight.set(sent.id, { client, clientId: message.id, outlivesClient, sent });
    clearTimeout(idleTimer);
    sent.answered.then((answer) => {
      if (answer === null || !inFlight.has(sent.id)) return;
      settleCall(sent.id);
      onAnswer({ ...answer, id: message.id });
    });
    return sent.id;
  };

  const cancelUpstream = (upstreamId, reason) => {
    inFlight.get(upstreamId)?.sent.cancel(reason);
    settleCall(upstreamId);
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
      send(call.client, {
        jsonrpc: '2.0',
        id: call.clientId,
        error: { code: -32000, message: `The game.js server ended (${reason}) before this call was answered; the command may already have run in the game.` },
      });
    }
    await endWrapper();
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

const LAUNCHER_SETTINGS = ['BROFORCE_LAUNCH_CMD', 'BROFORCE_INSTANCE_CMD', 'BROFORCE_STOP_CMD'];
const OWN_WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wrapper.js');

const expandMcpValue = (value, env) =>
  value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (whole, name, fallback) =>
    typeof env[name] === 'string' ? env[name] : fallback ?? whole);

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function gitCheckout(dir) {
  const run = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const [top, common] = run.status === 0 ? run.stdout.split('\n') : [];
  if (!top || !common) return null;
  try {
    return { top: realpathSync(top), common: realpathSync(path.resolve(dir, common)) };
  } catch {
    return null;
  }
}

export function launcherSettingsFromMcpConfig({ env = process.env, cwd = process.cwd(), wrapper = OWN_WRAPPER } = {}) {
  const missing = LAUNCHER_SETTINGS.filter((key) => !String(env[key] ?? '').trim());
  if (missing.length === 0) return {};
  let ownWrapper;
  let here;
  try {
    ownWrapper = realpathSync(wrapper);
    here = realpathSync(cwd);
  } catch {
    return {};
  }
  const ownCommon = gitCheckout(path.dirname(ownWrapper))?.common ?? null;
  const home = env.HOME || os.homedir();
  const claudeJson = readJson(path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json'));
  const checkout = gitCheckout(here);
  const root = checkout === null ? here : path.basename(checkout.common) === '.git' ? path.dirname(checkout.common) : checkout.top;
  const projectKey = process.platform === 'win32' ? root.replaceAll('\\', '/') : root;
  const projectFiles = [];
  for (let dir = here; dir !== path.parse(dir).root; dir = path.dirname(dir)) projectFiles.push(readJson(path.join(dir, '.mcp.json')));
  const effective = new Map();
  for (const config of [Object.hasOwn(claudeJson?.projects ?? {}, projectKey) ? claudeJson.projects[projectKey] : null, ...projectFiles, claudeJson]) {
    const servers = config?.mcpServers;
    if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) continue;
    for (const [name, server] of Object.entries(servers)) if (!effective.has(name)) effective.set(name, server);
  }
  for (const server of effective.values()) {
    if (server === null || typeof server !== 'object' || typeof server.command !== 'string') continue;
    const tokens = [server.command, ...(Array.isArray(server.args) ? server.args : [])]
      .filter((word) => typeof word === 'string')
      .map((word) => expandMcpValue(word, env))
      .flatMap((word) => {
        try {
          return [word, ...tokenizeCommand(word)];
        } catch {
          return [word];
        }
      });
    const runsOwnWrapper = tokens.some((token) => {
      if (path.basename(token) !== 'wrapper.js') return false;
      let file;
      try {
        file = realpathSync(path.resolve(here, token.startsWith('~/') ? path.join(home, token.slice(2)) : token));
      } catch {
        return false;
      }
      return file === ownWrapper || (ownCommon !== null && gitCheckout(path.dirname(file))?.common === ownCommon);
    });
    if (!runsOwnWrapper) continue;
    const values = server.env !== null && typeof server.env === 'object' ? server.env : {};
    return Object.fromEntries(missing.filter((key) => typeof values[key] === 'string').map((key) => [key, expandMcpValue(values[key], env)]));
  }
  return {};
}

async function checkFromCopy(argv) {
  if (ownInstanceSessionProblem()) return checkCommand(argv);
  let copy;
  try {
    copy = await copyServerCode();
  } catch (err) {
    log(`The server's code could not be copied for the run: ${err.message}`);
    return EXIT_FAILED;
  }
  const { checkCommand: run } = await import(pathToFileURL(path.join(copy.root, 'lib', 'check', 'command.js')).href);
  return run(argv, { server: copy.server });
}

const COMMANDS = { serve: serveCommand, call: callCommand, tools: toolsCommand, stop: stopCommand, check: checkFromCopy };

async function main([command, ...argv]) {
  const run = COMMANDS[command];
  try {
    if (!run) throw new UsageError(command === undefined ? 'No command given' : `Unknown command ${command}`);
    if (run === serveCommand || run === checkFromCopy) {
      useOwnTempDir();
      Object.assign(process.env, launcherSettingsFromMcpConfig());
      const parent = process.ppid;
      let group = null;
      if (process.platform !== 'win32' && parent > 1) {
        try {
          const stat = readFileSync('/proc/self/stat', 'utf8');
          group = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]);
        } catch {
          group = Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).stdout?.trim());
        }
      }
      // A signal sent to the shell that started this process alone, nix-shell's included, never reaches it
      if (Number.isInteger(group) && group !== process.pid) {
        const watch = setInterval(() => {
          if (process.ppid === parent) return;
          clearInterval(watch);
          log(`The process that started game.js (${parent}) is gone: ending as on SIGHUP`);
          process.kill(process.pid, 'SIGHUP');
        }, PARENT_POLL_MS);
        watch.unref();
      }
    }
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
