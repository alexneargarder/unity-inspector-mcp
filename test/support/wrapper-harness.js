import { spawn, execSync } from 'child_process';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import { mkdtempSync, readFileSync, rmSync } from 'fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WRAPPER_PATH = path.join(__dirname, '..', '..', 'wrapper.js');

const wrapperSource = readFileSync(WRAPPER_PATH, 'utf8');
const wrapperConstant = (name) => Number(wrapperSource.match(new RegExp(`const ${name} = (\\d+);`))[1]);
export const CHILD_STOP_GRACE_MS = wrapperConstant('CHILD_STOP_GRACE_MS');
const START_TIMEOUT_MS = wrapperConstant('START_TIMEOUT_MS');

// The longest the wrapper's own budgets let a restart_server answer and a respawn take, for test timeouts
export const RESTART_CEILING_MS = 4 * CHILD_STOP_GRACE_MS + 2 * START_TIMEOUT_MS;
export const RESPAWN_CEILING_MS = 2 * CHILD_STOP_GRACE_MS + 2 * START_TIMEOUT_MS;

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

export function startWrapper(env = {}) {
  const logDir = mkdtempSync(path.join(os.tmpdir(), 'mcp-wrapper-test-'));
  const logFile = path.join(logDir, 'wrapper.log');
  // Where the server records the owner.pid it wrote, and the only place the wrapper looks for it
  const claimFile = path.join(logDir, 'wrapper.claim');

  const proc = spawn(process.execPath, [WRAPPER_PATH], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      UNITY_INSPECTOR_MCP_WRAPPER_LOG: logFile,
      UNITY_INSPECTOR_MCP_CLAIM_FILE: claimFile,
      ...env,
    },
  });

  let closed = false;
  proc.once('close', () => { closed = true; });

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
  proc.stderr.resume();

  const send = (msg) => proc.stdin.write(JSON.stringify(msg) + '\n');

  const readLog = () => {
    try {
      return readFileSync(logFile, 'utf8');
    } catch {
      return '';
    }
  };

  const reaperPid = () => {
    const match = readLog().match(/to reaper (\d+)/);
    return match ? Number(match[1]) : null;
  };

  const childPids = () =>
    execSync(`pgrep -P ${proc.pid} || true`).toString().trim().split('\n').filter(Boolean);

  return {
    proc,
    messages,
    send,
    readLog,
    childPids,
    async initialize(id = 0) {
      send({
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      });
      for (;;) {
        const reply = messages.find((m) => m.id === id);
        if (reply) {
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          return reply;
        }
        if (closed) return null;
        await sleep(25);
      }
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

export { alive };
