import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PATH = path.join(REPO, 'index.js');
const { shutdownOnce } = await import('../index.js');
const posix = process.platform !== 'win32';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer(t) {
  const proc = spawn(process.execPath, [SERVER_PATH], { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  proc.stdout.resume();
  const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => { try { proc.kill('SIGKILL'); } catch {} });

  const deadline = Date.now() + 30000;
  while (!stderr.includes('running on stdio') && Date.now() < deadline) await sleep(25);
  assert.match(stderr, /running on stdio/, `the server never started: ${stderr}`);

  return { proc, exited, stderr: () => stderr };
}

const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => null)]);
const shutdownLines = (text) => text.split('\n').filter((line) => line.includes('Shutting down'));

test('the server shuts down when its stdin closes', { timeout: 20000, skip: !posix }, async (t) => {
  const server = await startServer(t);

  server.proc.stdin.end();
  const ended = await within(server.exited, 5000);

  assert.deepEqual(ended, { code: 0, signal: null }, `the server ended ${JSON.stringify(ended)}: ${server.stderr()}`);
  assert.deepEqual(shutdownLines(server.stderr()), ['Shutting down Unity Inspector MCP server (stdin end)...']);
});

test('a shutdown trigger that lands while a shutdown is in progress starts no second shutdown', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const exits = [];
  let exited;
  const firstExit = new Promise((resolve) => { exited = resolve; });
  const exit = (code) => {
    exits.push(code);
    exited();
  };

  shutdownOnce('stdin end', { exit });
  shutdownOnce('SIGTERM', { exit });
  assert.deepEqual(exits, [], 'the first shutdown had already exited when the second trigger landed');
  await firstExit;

  assert.deepEqual(exits, [0]);
  const lines = logged.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes('Shutting down'));
  assert.deepEqual(lines, ['Shutting down Unity Inspector MCP server (stdin end)...']);
});

test('the server shuts down on a hangup', { timeout: 20000, skip: !posix }, async (t) => {
  const server = await startServer(t);

  server.proc.kill('SIGHUP');
  const ended = await within(server.exited, 5000);

  assert.deepEqual(ended, { code: 0, signal: null });
  assert.deepEqual(shutdownLines(server.stderr()), ['Shutting down Unity Inspector MCP server (SIGHUP)...']);
});

test('a server whose stdout nobody reads any more shuts down instead of crashing', { timeout: 20000, skip: !posix }, async (t) => {
  const server = await startServer(t);

  server.proc.stdout.destroy();
  server.proc.stdin.write(JSON.stringify({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  }) + '\n');
  const ended = await within(server.exited, 5000);

  assert.deepEqual(ended, { code: 0, signal: null }, `the server ended ${JSON.stringify(ended)}: ${server.stderr()}`);
  assert.deepEqual(shutdownLines(server.stderr()), ['Shutting down Unity Inspector MCP server (stdout EPIPE)...']);
});

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 0,
  method: 'initialize',
  params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
}) + '\n';

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'server-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function spawnWithInitialize(t, args, cwd) {
  const proc = spawn(process.execPath, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { try { proc.kill('SIGKILL'); } catch {} });
  let stdout = '';
  let stderr = '';
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => { stdout += chunk; });
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  proc.stdin.on('error', () => {});
  const exited = new Promise((resolve) => proc.once('exit', (code, signal) => resolve({ code, signal })));
  proc.stdin.write(INITIALIZE);
  return { proc, exited, stdout: () => stdout, stderr: () => stderr };
}

async function initializeAnswer(run) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const line = run.stdout().split('\n').find((text) => text.includes('"id":0'));
    if (line) return JSON.parse(line);
    await sleep(25);
  }
  return null;
}

async function assertServes(run) {
  const answer = await initializeAnswer(run);
  assert.ok(answer, `no answer to initialize: ${run.stderr()}`);
  assert.equal(answer.result.serverInfo.name, 'unity-inspector-mcp');
  run.proc.stdin.end();
  assert.deepEqual(await within(run.exited, 5000), { code: 0, signal: null }, run.stderr());
}

test('node index, without its .js, run from the checkout starts the server', { timeout: 40000, skip: !posix }, async (t) => {
  await assertServes(spawnWithInitialize(t, ['index'], REPO));
});

test('node run on a symlink to index.js starts the server', { timeout: 40000, skip: !posix }, async (t) => {
  const link = path.join(tempDir(t), 'server.js');
  symlinkSync(SERVER_PATH, link);
  await assertServes(spawnWithInitialize(t, [link], os.tmpdir()));
});

test('a program that imports index.js starts no server', { timeout: 40000, skip: !posix }, async (t) => {
  const importer = path.join(tempDir(t), 'importer.mjs');
  writeFileSync(importer, `await import(${JSON.stringify(pathToFileURL(SERVER_PATH).href)});\n`);
  const run = spawnWithInitialize(t, [importer], REPO);
  const ended = await within(run.exited, 30000);

  assert.deepEqual(ended, { code: 0, signal: null }, run.stderr());
  assert.equal(run.stdout(), '');
  assert.doesNotMatch(run.stderr(), /running on stdio/);
});
