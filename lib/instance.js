import { lstatSync, mkdirSync, readdirSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';

import { tokenizeCommand } from './command-line.js';

// The launch contract's id pattern: the session UUID as Claude Code sets it
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const INSTANCE_ID_ENV = 'UNITY_INSPECTOR_INSTANCE_ID';

export const IGNORE_SIGNALS_FLAG = '--ignore-signals';

const SESSION_ID_ENVS = ['CLAUDE_SESSION_ID', 'CLAUDE_CODE_SESSION_ID'];

export function claudeSession(env = process.env) {
  const name = SESSION_ID_ENVS.find((key) => String(env[key] ?? '').trim()) ?? SESSION_ID_ENVS[0];
  return { name, raw: String(env[name] ?? '').trim() };
}

export function ownInstanceSessionProblem(env = process.env) {
  const { name, raw } = claudeSession(env);
  const rule = 'each game.js server names its game instance after the session id, which must be 1 to 55 letters, digits, _ and -';
  if (!raw) return `neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set: ${rule}`;
  if (!SESSION_ID_RE.test(`${raw}-00000000`)) return `${name} ${JSON.stringify(raw)} is unusable: ${rule}`;
  return null;
}

export function ownInstanceMode(env = process.env) {
  return env[INSTANCE_ID_ENV] !== undefined;
}

function sessionIdSetting(env) {
  return ownInstanceMode(env)
    ? { name: INSTANCE_ID_ENV, raw: String(env[INSTANCE_ID_ENV]).trim() }
    : claudeSession(env);
}

export function sessionFolder(env = process.env, parentPid = process.ppid) {
  const { raw } = sessionIdSetting(env);
  return SESSION_ID_RE.test(raw) ? raw : `pid-${parentPid}`;
}

// nix-shell deletes its temp dir, and with it os.tmpdir(), when the server it started exits
export function serverStateDir(env = process.env, home = os.homedir()) {
  const stateHome = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME)
    ? env.XDG_STATE_HOME
    : path.join(home, '.local', 'state');
  return path.join(stateHome, 'unity-inspector-mcp');
}

const OWN_TEMP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TEMP_SETTINGS = ['TMPDIR', 'TMP', 'TEMP', 'TEMPDIR'];
const USER_TEMP_ENV = 'UNITY_INSPECTOR_USER_TEMP';

export function useOwnTempDir(env = process.env) {
  const dir = path.join(serverStateDir(env), 'tmp');
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return;
  }
  try {
    const cutoff = Date.now() - OWN_TEMP_MAX_AGE_MS;
    for (const name of readdirSync(dir)) {
      const entry = path.join(dir, name);
      try {
        if (lstatSync(entry).mtimeMs < cutoff) rmSync(entry, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
  env[USER_TEMP_ENV] ??= JSON.stringify(Object.fromEntries(TEMP_SETTINGS.filter((name) => env[name] !== undefined).map((name) => [name, env[name]])));
  env.TMPDIR = dir;
  for (const name of ['TMP', 'TEMP', 'TEMPDIR']) if (env[name] !== undefined) env[name] = dir;
}

export function withUserTempDirs(env = process.env) {
  let saved;
  try {
    saved = JSON.parse(env[USER_TEMP_ENV]);
  } catch {
    return env;
  }
  const restored = { ...env };
  delete restored[USER_TEMP_ENV];
  for (const name of TEMP_SETTINGS) {
    if (typeof saved?.[name] === 'string') restored[name] = saved[name];
    else delete restored[name];
  }
  return restored;
}

export const INSTANCE_STOP_TIMEOUT_MS = 120000;
export const LAUNCHER_QUERY_TIMEOUT_MS = 60000;
export const SERVER_STOP_GRACE_MS = 20000;
// --help is the only question safe to put to a launcher that may not have an instance mode: one
// without it takes any other first word for a profile name and launches the user's game
export const INSTANCE_HELP_RE = /\binstance <id>/;

const UMM_LOG_IN_INSTANCE = ['profile', 'UMM', 'Core', 'Log.txt'];
const UNITY_DATA_IN_INSTANCE = ['home', 'unity3d', 'Free Lives', 'Broforce'];

export const NO_INSTANCE_REASONS = {
  notLinux: 'agent instances are a Linux arrangement, and this server is not on Linux',
  noSessionId: 'neither CLAUDE_SESSION_ID nor CLAUDE_CODE_SESSION_ID is set, so this server has no session of its own to give an instance to',
  malformedInstanceId: `${INSTANCE_ID_ENV} is not a usable instance id`,
  noLauncher: 'BROFORCE_INSTANCE_CMD is not set, so this server has no launcher to create an instance with',
  unusableLauncher: 'BROFORCE_INSTANCE_CMD could not be read as a command',
};

// The command that creates, launches, stops and lists instances: a program plus any leading
// arguments of its own, in the shell-style form BROFORCE_LAUNCH_CMD takes
export function instanceLauncher(env = process.env) {
  const raw = String(env.BROFORCE_INSTANCE_CMD ?? '').trim();
  if (!raw) return { tokens: null, reason: NO_INSTANCE_REASONS.noLauncher };
  let tokens;
  try {
    tokens = tokenizeCommand(raw);
  } catch (error) {
    return { tokens: null, reason: `${NO_INSTANCE_REASONS.unusableLauncher} (${error.message})` };
  }
  return tokens.length > 0
    ? { tokens, reason: null }
    : { tokens: null, reason: NO_INSTANCE_REASONS.unusableLauncher };
}


let warnedAboutId = null;

// A malformed session id is reported once and then treated as absent: it is never a reason to fail
export function sessionInstanceId(env = process.env, {
  platform = process.platform,
  warn = (message) => console.error(message),
} = {}) {
  if (platform !== 'linux') return { id: null, reason: NO_INSTANCE_REASONS.notLinux };

  const { name, raw } = sessionIdSetting(env);
  if (name === INSTANCE_ID_ENV) {
    return SESSION_ID_RE.test(raw)
      ? { id: raw, reason: null }
      : { id: null, reason: `${NO_INSTANCE_REASONS.malformedInstanceId} (${JSON.stringify(raw)} does not match ${SESSION_ID_RE})` };
  }
  if (!raw) return { id: null, reason: NO_INSTANCE_REASONS.noSessionId };

  if (!SESSION_ID_RE.test(raw)) {
    if (warnedAboutId !== raw) {
      warnedAboutId = raw;
      warn(
        `${name}="${raw}" does not match ${SESSION_ID_RE}, so this server has no agent instance ` +
        `and serves the user's game instead.`
      );
    }
    return { id: null, reason: `${name} is not a usable instance id ("${raw}" does not match ${SESSION_ID_RE})` };
  }

  return { id: raw, reason: null };
}

// The launcher and the commands that name no instance — `--help` and the list. A session with no
// instance of its own still asks both: the instances root is what tells the user's game from
// another session's, and only the launcher knows it
export function launcherConfig(env = process.env) {
  const launcher = instanceLauncher(env);
  if (launcher.tokens === null) {
    return { launchCommand: null, leadingArgs: [], listArgs: [], reason: launcher.reason };
  }
  const [command, ...leading] = launcher.tokens;
  return {
    launchCommand: command,
    // The setting's own leading arguments go to --help as they do to every other verb
    leadingArgs: leading,
    listArgs: [...leading, 'instance', 'list', '--json'],
    reason: null,
  };
}

// The instances root is the launcher's to report, never this server's to assume: `withRoot()` is
// what turns the derivation below into paths, once `instance list --json` has named the root
export function withRoot(config, instancesRoot, { stageRoot = null } = {}) {
  if (typeof instancesRoot !== 'string' || instancesRoot === '') {
    throw new Error('The instances root must be the path the launcher reported');
  }
  const stage = stageRoot || null;
  const based = { ...config, instancesRoot, stageRoot: stage };
  if (!config.isAgentInstance) return based;

  const instanceRoot = path.join(instancesRoot, config.id);
  const unityDataDir = path.join(instanceRoot, ...UNITY_DATA_IN_INSTANCE);
  return {
    ...based,
    root: instanceRoot,
    workDir: path.join(instanceRoot, 'work'),
    pidfile: path.join(instanceRoot, 'game.pid'),
    portFile: path.join(instanceRoot, 'port'),
    launchLog: path.join(instanceRoot, 'launch.log'),
    endpointFile: path.join(instanceRoot, 'endpoint'),
    // The wrapper that owns this instance id, written by the server and read by the wrapper
    ownerFile: path.join(instanceRoot, 'owner.pid'),
    // The session's own staged build
    stagePath: stage === null ? null : path.join(stage, config.id, 'UMM'),
    ummLog: path.join(instanceRoot, ...UMM_LOG_IN_INSTANCE),
    unityDataDir,
    playerLog: path.join(unityDataDir, 'Player.log'),
  };
}

// The user's game: every Broforce process that is not running inside an instance
export function steamConfig() {
  return { id: null, isAgentInstance: false, instancesRoot: null, stageRoot: null, root: null, reason: null };
}

// The session's own instance: its id and the commands that manage it. The paths come later, from
// the root the launcher reports, so nothing here needs to know where instances live
export function instanceConfig(env = process.env, options = {}) {
  const { id, reason } = sessionInstanceId(env, options);
  const noInstance = { ...steamConfig(), reason };
  if (id === null) return noInstance;

  const launcher = launcherConfig(env);
  if (launcher.launchCommand === null) return { ...noInstance, reason: launcher.reason };
  const leading = launcher.leadingArgs;

  return {
    ...launcher,
    id,
    isAgentInstance: true,
    reason: null,
    instancesRoot: null,
    stageRoot: null,
    root: null,
    stagePath: null,
    // The launcher allocates the port and writes it to portFile; the server never asks for one
    launchArgs: [...leading, 'instance', id, 'launch'],
    stopArgs: [...leading, 'instance', id, 'stop'],
    removeArgs: [...leading, 'instance', id, 'remove'],
  };
}
