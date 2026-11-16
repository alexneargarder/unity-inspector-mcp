import { spawn, execSync } from 'child_process';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { mkdtempSync, readFileSync, rmSync } from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WRAPPER_PATH = path.join(__dirname, '..', '..', 'wrapper.js');
const STUB_CHILD_PATH = path.join(__dirname, 'stub-child.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== 'linux') return true;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch (err) {
    return err.code !== 'ENOENT';
  }
};

export function startWrapper(env = {}, { detached = false, script = WRAPPER_PATH, args = [], idPipe = false } = {}) {
  const logDir = mkdtempSync(path.join(os.tmpdir(), 'mcp-wrapper-test-'));
  const logFile = path.join(logDir, 'wrapper.log');
  // Where the server records the owner.pid it wrote, and the only place the wrapper looks for it
  const claimFile = path.join(logDir, 'wrapper.claim');

  const proc = spawn(process.execPath, [script, ...args], {
    stdio: idPipe ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
    detached,
    env: {
      ...process.env,
      UNITY_INSPECTOR_MCP_CHILD: STUB_CHILD_PATH,
      UNITY_INSPECTOR_MCP_WRAPPER_LOG: logFile,
      UNITY_INSPECTOR_MCP_CLAIM_FILE: claimFile,
      ...env,
    },
  });

  const messages = [];
  let buffer = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      messages.push(JSON.parse(line));
    }
  });
  let stderr = '';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  let idText = '';
  if (idPipe) {
    proc.stdio[3].setEncoding('utf8');
    proc.stdio[3].on('data', (chunk) => { idText += chunk; });
    proc.stdio[3].on('error', () => {});
  }

  const send = (msg) => proc.stdin.write(JSON.stringify(msg) + '\n');

  const waitFor = async (predicate, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = messages.find(predicate);
      if (hit) return hit;
      await sleep(25);
    }
    return null;
  };

  const readLog = () => {
    try {
      return readFileSync(logFile, 'utf8');
    } catch {
      return '';
    }
  };

  const waitForLog = async (pattern, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const match = readLog().match(pattern);
      if (match) return match;
      await sleep(25);
    }
    return null;
  };

  const reaperPid = () => {
    const match = readLog().match(/to reaper (\d+)/);
    return match ? Number(match[1]) : null;
  };

  const waitForReaper = async (timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const pid = reaperPid();
      if (pid !== null && !alive(pid)) return true;
      await sleep(25);
    }
    return false;
  };

  const childPids = () =>
    execSync(`pgrep -P ${proc.pid} || true`).toString().trim().split('\n').filter(Boolean);

  return {
    proc,
    messages,
    send,
    sleep,
    waitFor,
    waitForLog,
    readLog,
    reaperPid,
    waitForReaper,
    logFile,
    logDir,
    claimFile,
    stderr: () => stderr,
    idText: () => idText,
    childPids,
    async initialize(id = 0) {
      send({
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      });
      const reply = await waitFor((m) => m.id === id, 30000);
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return reply;
    },
    stop() {
      try { proc.kill('SIGKILL'); } catch {}
      const reaper = reaperPid();
      if (reaper !== null) {
        try { process.kill(reaper, 'SIGKILL'); } catch {}
      }
      try { rmSync(logDir, { recursive: true, force: true }); } catch {}
    },
  };
}

export async function claudeCodeClose(proc) {
  const pid = proc.pid;
  process.kill(pid, 'SIGINT');
  await sleep(100);
  if (!alive(pid)) return;
  process.kill(pid, 'SIGTERM');
  await sleep(400);
  if (!alive(pid)) return;
  process.kill(pid, 'SIGKILL');
}

export async function sdkClientClose(proc) {
  const exited = new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) resolve();
    else proc.once('exit', resolve);
  });
  const within = (ms) => Promise.race([exited.then(() => true), sleep(ms).then(() => false)]);

  proc.stdin.end();
  if (await within(2000)) return;
  proc.kill('SIGTERM');
  if (await within(2000)) return;
  proc.kill('SIGKILL');
}

export { alive };
