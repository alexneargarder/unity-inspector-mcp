#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { AsyncLocalStorage } from 'async_hooks';
import { randomBytes } from 'crypto';
import os from 'os';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

import { COMMAND_CANCELED, COMMAND_TIMEOUT, HANDSHAKE_TIMEOUT, UNITY_PRODUCT_DIR, UnityInspectorClient, canceledError, capitalized, defaultPort, digestToken, isHandshakeRefusal, placedConnectionHold, placedTokenSearch, readTokenFile, remoteTokenSearch, simulateInputProblem, TOKEN_FILE_ENV, tokenSearchIn, toolCommand, unityDataDirs } from './lib/unity-client.js';
import { captureCommandHelp, configuredGameHost, defaultProcReader, isLoopbackHost, parseStatStartTicks, remoteEndpoint, activeUmmLog, composeExtraLaunchArgs, forgetCommandHelp, gameBuild, gameDataLocations, setUnplaceableInstancesCheck, gameStartTime, instanceModeChecked, instanceProbeFailure, invalidateGameProcessScan, isGameRunning, isWsl, killGame, listInstances, ownedGameProcesses, parseRemoteAddress, probeInstanceMode, processIdentityLive, readEndpointRecord, readValidatedPidfile, removeInstance, resolveLaunchCommand, runCommandCapture, spawnDetached, userGameOutOfReach } from './lib/game-process.js';
import { IGNORE_SIGNALS_FLAG, INSTANCE_ID_ENV, NO_INSTANCE_REASONS, instanceConfig, launcherConfig, ownInstanceMode, steamConfig, withRoot, withUserTempDirs } from './lib/instance.js';
import { LAUNCH_REFUSED, PROFILE_ENV, preflightSteamLaunch, prepareSteamLaunch, r2modmanProfileRoots, withdrawWrapperArgs } from './lib/steam-launch.js';
import { tokenizeCommand } from './lib/command-line.js';
import { backdropColor, screenshotReply } from './lib/backdrop.js';
import { CAPTURE_FILE, CAPTURE_STATES_DIR, DEFAULT_SETTLE_MS, DEFAULT_STATES_PATH, DEFAULT_SWAP_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, REPORT_FILE, STATES_COPY_NAME, claimLeaseMs, fetchLeaseMs, formatLogTail, isAbsoluteGamePath, outDirProblem, parseLevel, releaseStatements, runCapture } from './lib/animation-capture.js';
import {
  argumentTypeProblems,
  buildScriptCatalog,
  compactTestScriptReply,
  listCSharpScripts,
  listTestScripts,
  readScriptSource,
  loadedScriptName,
  runTestScript,
  unknownArgumentsProblem,
  withoutNullArguments,
} from './lib/script-library.js';
import { START_TIME_TOLERANCE_MS, fileIdOf, isPlayerLogName, linesBackward, markLogEnd, markedStart, readGuard, sameLogRun, sameRun } from './lib/log-delta.js';
import { STALE_CODE_NOTICE_START, changedSince, serverCodeFiles } from './lib/stale-code.js';
import { checkedLogMirrorPaths, csString, logMirrorPaths, mirroredGame, removeLogMirror, withLogMirrors } from './lib/remote-files.js';
import { forgetLaunchRecords, lastLaunch, launchRecordsWritten, recordLaunch } from './lib/launch-record.js';
import { adoptionMarker, goneInstanceMarker, launchOutputFile } from './lib/session-stores.js';
import { isMainModule } from './lib/main-module.js';
import { UNCUT_REPLIES_ENV, compactReply, replyText } from './lib/reply-bound.js';
import { LEVEL_SEED_UNHOOK_CODE, OPAQUE_ORDER_LET_CODE } from './lib/script-include.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const NEW_LINES_MAX_BYTES = 64 * 1024;
const READ_LOG_MAX_BYTES = 64 * 1024;
const LAUNCH_LOG_TAIL_LINES = 20;
const LAUNCH_STDERR_LIMIT_BYTES = 4096;
const LAUNCH_OUTPUT_LIMIT_BYTES = 1024 * 1024;
const LAUNCH_OUTPUT_POLL_MS = 25;
export const LAUNCH_OUTPUT_MARK = 'unity-inspector-mcp: the launch command exited ';
const LAUNCH_SEQ_TOKEN = /(?<!\S)launch=(\d+)(?!\S)/g;
const LAUNCH_LOG_TAIL_BYTES = 64 * 1024;
// The launcher prefixes its own lines with a timestamp; the game's stdout lands in the same file
const LAUNCH_LOG_LINE_RE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /;
// The launcher waits on the pid, the window, the audio sink and then the port before it gives up
const INSTANCE_LAUNCH_POLL_TIMEOUT_MS = 180000;
// A vanilla launch has nothing to poll, so the launch command's own exit is the only verdict
const VANILLA_EXIT_WAIT_MS = 45000;

// The launcher refuses at its instance cap with this exit status and nothing else
const INSTANCE_CAP_EXIT = 75;
const PORT_FILE_POLL_MS = 250;
// How often a first launch looks for the directory the launcher is creating, to claim the id in it
const OWNER_CLAIM_POLL_MS = 100;
// A launcher that could not answer once is asked again rather than written off for the process's
// life: until it answers, the user's game cannot be told from another session's instance
const LAUNCHER_RETRY_MS = 15000;

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function throwIfCanceled(signal, what) {
  if (signal?.aborted) throw canceledError(what);
}

async function within(promise, ms, signal = null, fallback = undefined) {
  let expire;
  const expired = new Promise((resolve) => { expire = () => resolve(fallback); });
  const timer = setTimeout(expire, ms);
  // A listener added to a signal already aborted never fires
  if (signal?.aborted) expire();
  signal?.addEventListener('abort', expire, { once: true });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', expire);
  }
}

const pause = (ms, signal = null) => within(new Promise(() => {}), ms, signal);

// Neither carries a path until the launcher has reported the root every instance path hangs off
let instanceMemo = null;
let userGameMemo = null;
let launcherMemo = null;

export function sessionInstance() {
  return (instanceMemo ??= instanceConfig());
}

// The configured launcher on its own: a session with no instance still asks it where instances live
export function sessionLauncher() {
  return (launcherMemo ??= launcherConfig());
}

let serverPlatform = process.platform;

export function setServerPlatform(platform = process.platform) {
  serverPlatform = platform;
}

// Instances are a Linux arrangement, and off Linux the launcher is asked nothing at all
function launcherIsUsable() {
  return serverPlatform === 'linux' && sessionLauncher().launchCommand !== null;
}

function refuseUserGameUnderWsl(action) {
  if (!isWsl()) return;
  throw new Error(
    `${action} cannot reach the user's game from WSL: the game runs on Windows, where this server can ` +
    `neither see nor signal its process. Start or stop it on Windows; the server connects to it as it is.`
  );
}

export function userGame() {
  return (userGameMemo ??= withHostSetting(steamConfig()));
}

function withHostSetting(config) {
  const host = configuredGameHost();
  if (host === null || isLoopbackHost(host) || isWsl()) return config;
  return { ...config, remote: { host, port: null, tokenFile: null, fromEnv: true } };
}

// One explicit target, resolved once and changed only by launch_game
let currentTarget = null;
let targetPending = null;
let targetAbsent = false;
let targetGeneration = 0;
let declaredRemote = null;

export function activeTarget() {
  return (currentTarget ??= sessionInstance().isAgentInstance || ownInstanceMode() ? 'instance' : 'steam');
}

function configOf(target) {
  if (target === 'instance') return sessionInstance();
  return target === 'remote' ? declaredRemote : userGame();
}

export function activeConfig() {
  return configOf(activeTarget());
}

export function targetDescription(target = activeTarget()) {
  if (target === 'remote') return `the remote game at ${remoteEndpoint(declaredRemote.remote)}`;
  return target === 'instance' ? `the game of instance ${sessionInstance().id}` : "the user's game";
}

function reportedTarget() {
  return targetPending === null ? activeTarget() : null;
}

function pendingRefusal(reason = targetPending, absent = targetAbsent) {
  if (absent) {
    return asSentence(
      `This server serves only its own game instance, which ${INSTANCE_ID_ENV} names, and has none: ${reason}. ` +
      `Nothing was sent to any game`
    );
  }
  return asSentence(
    `This server has no target yet: this session has instance ${sessionInstance().id} of its own, and ` +
    `${reason}. Nothing was sent to any game; the launcher is asked again ` +
    `${LAUNCHER_RETRY_MS / 1000}s after its last failure`
  );
}

async function ownInstanceAbsence(launcher) {
  const pending = await targetPendingReason(launcher);
  if (pending !== null) return { reason: pending, absent: false };
  return { reason: (await instanceField(launcher)).instanceReason ?? 'it has no instance', absent: true };
}

const boundCalls = [];

function refuseWhileBound(nextTarget, next = targetDescription(nextTarget)) {
  if (boundCalls.length === 0) return;
  throw new Error(
    `Cannot switch to ${next} while ${boundCalls.join(', ')} ` +
    `${boundCalls.length === 1 ? 'is' : 'are'} still running on ${reportedTarget() === null ? 'no target' : targetDescription()}: ` +
    `its remaining commands would reach the other game. Wait for ${boundCalls.length === 1 ? 'it' : 'them'} to finish and try again.`
  );
}

let instanceOpTail = Promise.resolve();
// This server's own instance launches, each keyed to the order its call started in, which a stop_game of the
// instance started after that call ends while the launch has not yet passed its wait on the launch command
const instanceLaunchStops = new Map();
let lastInstanceStopOrder = 0;
let callsStarted = 0;
let runningInstanceLaunches = 0;

function instanceLaunchStopper(order) {
  const stopper = new AbortController();
  instanceLaunchStops.set(stopper, order);
  if (lastInstanceStopOrder > order) stopper.abort();
  return stopper;
}

function stopInstanceLaunches(order) {
  lastInstanceStopOrder = Math.max(lastInstanceStopOrder, order);
  for (const [stopper, launchOrder] of instanceLaunchStops) {
    if (launchOrder < order) stopper.abort();
  }
}

function acquireInstanceOp() {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const prior = instanceOpTail;
  instanceOpTail = prior.then(() => held);
  let released = false;
  return prior.then(() => () => {
    if (released) return;
    released = true;
    release();
  });
}

const vanillaGames = new Map();
const targetOf = (config) => (config.isAgentInstance ? 'instance' : config.declared ? 'remote' : 'steam');
const vanillaRecord = (placed) => Boolean(placed) && !placed.problem && !placed.host;
let placedVanillaLaunch = null;

async function launchedWithoutMods(config) {
  if (config.remote) return false;
  const placed = await readEndpointRecord(config);
  if (placed) {
    if (!vanillaRecord(placed)) return false;
    placedVanillaLaunch = await lastLaunch('instance');
    return (await isGameRunning(config)) === true;
  }
  const target = targetOf(config);
  const record = vanillaGames.get(target);
  if (!record) return false;
  if ((await isGameRunning(config)) === false) {
    vanillaGames.delete(target);
    return false;
  }
  if (record.startMs !== null) {
    const started = await gameStartTime(config);
    if (started !== null && Math.abs(started - record.startMs) > 1000) {
      vanillaGames.delete(target);
      return false;
    }
  }
  return true;
}

function relaunchAdvice(last, { call = false, steamLead = false } = {}) {
  const fields = [...(call && steamLead ? ['steam: true'] : []), 'restart: true'];
  let flagInArgs = false;
  if (last?.launchArgs != null) {
    fields.push(`launchArgs: ${JSON.stringify(last.launchArgs)}`);
    try {
      flagInArgs = composeExtraLaunchArgs({ launchArgs: last.launchArgs }).vanilla;
    } catch {}
  }
  if (last?.vanilla) fields.push('vanilla: false');
  return (call ? `launch_game { ${fields.join(', ')} }` : fields.join(', ')) +
    (flagInArgs ? ' (with --vanilla taken out of launchArgs)' : '');
}

function vanillaMessage(config) {
  const game = vanillaRecord(config.placed) ? { launch: placedVanillaLaunch } : vanillaGames.get(targetOf(config));
  const relaunch = relaunchAdvice(game?.launch ?? null, { call: true, steamLead: game?.steamLead });
  return `${capitalized(targetDescription(targetOf(config)))} was launched without mods (vanilla), so no ` +
    `inspector runs in it. Relaunch it with ${relaunch} to drive it.` +
    (config.placed && config.placed.state !== 'up' ? ` ${capitalized(placedConnectionHold(config))}.` : '');
}

const launchTiming = {
  probeRetryMs: LAUNCHER_RETRY_MS,
  rootRetryMs: LAUNCHER_RETRY_MS,
  vanillaExitWaitMs: VANILLA_EXIT_WAIT_MS,
  launchPollMs: 60000,
  settleWaitMs: 60000,
  launchCommandMs: 600000,
  startConfirmMs: 15000,
  startStableMs: 2000,
  startPollMs: 500,
  steamStartMs: 120000,
  // Wine's shutdown gives system processes 2s, then closes within 4s of that stage's start, and Valve's Wine starts that stage at once
  wineserverExitMs: 10000,
  wineserverPollMs: 250,
  capPollMs: 5000,
  capWaitMs: 120000,
  portWaitMs: 60000,
  portReservationMs: 180000,
  instanceBudgetMs: INSTANCE_LAUNCH_POLL_TIMEOUT_MS,
  argsHelpGraceMs: 1500,
  launchOutputMs: 2000,
};

export function configureLaunchTiming(overrides = {}) {
  Object.assign(launchTiming, overrides);
  return { ...launchTiming };
}

const UMM_LOG_IN_PROFILE = 'UMM/Core/Log.txt';
// Broforce_beta_Data is the Windows build's, which Windows and Proton run
const GAME_DATA_FOLDERS = ['Broforce_Data', 'Broforce_beta_Data'];
// UMM writes its log beside its own assembly
const DIRECT_INSTALL_LOGS = GAME_DATA_FOLDERS.map(folder => `${folder}/Managed/UnityModManager/Log.txt`);
// Unity only settled on Player.log in 2018.3, so a 2017.4 game may write output_log.txt; the Windows build run natively writes neither
const WINDOWS_PLAYER_LOGS = ['Player.log', 'output_log.txt'];
const STALE_TOLERANCE_MS = START_TIME_TOLERANCE_MS;
const SAME_RUN_WINDOW_MS = 60000;
const ONLY_NEW_BASELINE_LINES = 20;

async function detectLogPlatform() {
  try {
    await unityClient.detectPlatform();
  } catch (err) {
    console.error(`Game path detection failed while looking for the log: ${err.message}`);
  }
}

async function playerLogPaths(gameData = null) {
  await detectLogPlatform();
  const home = os.homedir();
  const { linux, windows } = await unityDataDirs({
    home,
    protonPrefix: unityClient.protonPrefix,
    gameData: gameData ?? (await gameDataLocations(activeConfig())),
    wsl: unityClient.platform === 'wsl',
  });
  const paths = linux.map(base => path.join(base, 'Player.log'));
  for (const base of windows) {
    for (const name of WINDOWS_PLAYER_LOGS) paths.push(path.join(base, name));
  }

  paths.push(path.join(home, 'Library/Logs/Unity/Player.log'));
  paths.push(path.join(home, 'Library/Logs', UNITY_PRODUCT_DIR, 'Player.log'));

  if (unityClient.gamePath) {
    for (const folder of GAME_DATA_FOLDERS) paths.push(path.join(unityClient.gamePath, folder, 'output_log.txt'));
  }

  return [...new Set(paths)];
}

// UNITY_INSPECTOR_LOG names a log for the user's game; an instance has its own two paths
function logOverride() {
  const config = activeConfig();
  if (config.isAgentInstance || config.declared) return '';
  return (process.env.UNITY_INSPECTOR_LOG || '').trim();
}

let instanceMirror = null;
const heldMirrors = new Map();

function dropMirror(endpoint) {
  if (endpoint !== instanceMirror && !heldMirrors.has(endpoint)) removeLogMirror(endpoint).catch(() => {});
}

function mirroredEndpoint(config = activeConfig()) {
  if (config.placed?.host) {
    const endpoint = remoteEndpoint({ host: config.placed.host, port: config.placed.port });
    const earlier = instanceMirror;
    instanceMirror = endpoint;
    if (earlier !== null && earlier !== endpoint) dropMirror(earlier);
    return endpoint;
  }
  if (!config.remote || logOverride()) return null;
  return remoteEndpoint({ host: config.remote.host, port: config.declared ? config.remote.port : defaultPort() });
}

function mirrorGame(config = activeConfig()) {
  const endpoint = mirroredEndpoint(config);
  return endpoint ? mirroredGame(endpoint) : null;
}

async function unsyncedMirrorPaths(config) {
  const { token } = await readTokenFile(targetTokenSearch(config)(null));
  const endpoint = mirroredEndpoint(config);
  return endpoint ? checkedLogMirrorPaths(endpoint, digestToken(token)) : { umm: config.ummLog, player: config.playerLog };
}

async function instanceLogPaths(config) {
  return config.placed?.host ? unsyncedMirrorPaths(config) : { umm: config.ummLog, player: config.playerLog };
}

function placedLogsRefusal(config) {
  const why = config.placed.problem
    ? `, and its endpoint record at ${config.placed.file} cannot be used (${config.placed.problem}), so its logs cannot be read there. ` +
      `The logs its game wrote arrive here within about a minute after it ends, at ${config.playerLog} and ${config.ummLog}`
    : ' without mods, so no inspector there can send its logs. Its player log, when its game writes one, arrives here within ' +
      `about a minute after it ends, at ${config.playerLog}`;
  return new Error(`${capitalized(targetDescription())} runs on another machine${why}.`);
}

async function withHeldMirror(use) {
  const endpoint = mirroredEndpoint();
  if (endpoint === null || !activeConfig().placed) return use(endpoint);
  heldMirrors.set(endpoint, (heldMirrors.get(endpoint) ?? 0) + 1);
  try {
    return await use(endpoint);
  } finally {
    const left = heldMirrors.get(endpoint) - 1;
    if (left > 0) heldMirrors.set(endpoint, left);
    else {
      heldMirrors.delete(endpoint);
      dropMirror(endpoint);
    }
  }
}

function withRemoteLogs(read) {
  const config = activeConfig();
  if (config.placed && !config.placed.host) throw placedLogsRefusal(config);
  const endpoint = mirroredEndpoint();
  if (!endpoint) return read();
  return withLogMirrors(unityClient, endpoint, () => {
    // The sync's connect reread the endpoint record, which the launcher may have moved
    const moved = mirroredEndpoint();
    return moved === endpoint || moved === null ? read() : withLogMirrors(unityClient, moved, () => read());
  });
}

async function ummLogSearch(endpoint = null) {
  const override = logOverride();
  if (override) return { paths: [override], ummPaths: [], playerPaths: [], displays: [override], override: true };

  const config = activeConfig();
  if (config.isAgentInstance && !config.placed?.host) {
    const paths = [config.playerLog, config.ummLog];
    return { paths, ummPaths: [config.ummLog], playerPaths: [config.playerLog], displays: [...paths], override: false };
  }
  if (config.remote || config.placed?.host) {
    const { player, umm } = logMirrorPaths(endpoint ?? mirroredEndpoint(config));
    return { paths: [player, umm], ummPaths: [umm], playerPaths: [player], displays: [player, umm], override: false };
  }

  const gameData = await gameDataLocations(config);
  const ummPaths = [...gameData.ummLogs];
  const displays = [...gameData.ummLogs];

  const namedProfile = (process.env[PROFILE_ENV] || '').trim();
  if (path.isAbsolute(namedProfile)) {
    const candidate = path.join(namedProfile, UMM_LOG_IN_PROFILE);
    ummPaths.push(candidate);
    displays.push(candidate);
  }

  for (const root of r2modmanProfileRoots()) {
    let profiles = [];
    try {
      profiles = (await fs.readdir(root, { withFileTypes: true }))
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name);
    } catch {
      displays.push(path.join(root, '*', UMM_LOG_IN_PROFILE));
      continue;
    }

    if (profiles.length === 0) {
      displays.push(path.join(root, '*', UMM_LOG_IN_PROFILE));
      continue;
    }
    for (const profile of profiles) {
      const candidate = path.join(root, profile, UMM_LOG_IN_PROFILE);
      ummPaths.push(candidate);
      displays.push(candidate);
    }
  }

  await detectLogPlatform();
  if (unityClient.gamePath) {
    for (const relative of DIRECT_INSTALL_LOGS) {
      const candidate = path.join(unityClient.gamePath, relative);
      ummPaths.push(candidate);
      displays.push(candidate);
    }
  }

  const playerPaths = await playerLogPaths(gameData);
  displays.push(...playerPaths);

  return {
    paths: [...new Set([...playerPaths, ...ummPaths])],
    ummPaths: [...new Set(ummPaths)],
    playerPaths,
    displays: [...new Set(displays)],
    override: false,
  };
}

const newLinesStates = new Map();
let newLinesQueue = Promise.resolve();

function serializeNewLines(read) {
  const run = newLinesQueue.then(read, read);
  newLinesQueue = run.catch(() => {});
  return run;
}

async function statLogFile(candidate) {
  try {
    const stat = await fs.stat(candidate);
    return stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

async function newestExisting(candidates, minMtimeMs = null) {
  let best = null;
  for (const candidate of candidates) {
    const stat = await statLogFile(candidate);
    if (!stat) continue;
    if (minMtimeMs !== null && stat.mtimeMs < minMtimeMs) continue;
    if (!best || stat.mtimeMs > best.mtimeMs) best = { path: candidate, mtimeMs: stat.mtimeMs };
  }
  return best;
}

async function preferredLog(playerPaths, ummPaths, liveSince) {
  const player = await newestExisting(playerPaths, liveSince);
  const umm = await newestExisting(ummPaths, liveSince);
  if (!player || !umm) return player ?? umm;
  // Player.log gets every UMM line the moment it is logged, and Unity's own output besides
  return liveSince === null && umm.mtimeMs - player.mtimeMs > SAME_RUN_WINDOW_MS ? umm : player;
}

async function stuckLog(stickTo, paths, started, liveSince) {
  if (!stickTo?.path || !paths.includes(stickTo.path) || !sameRun(stickTo.started, started)) return null;
  const stat = await statLogFile(stickTo.path);
  if (!stat || (liveSince !== null && stat.mtimeMs < liveSince)) return null;
  return { path: stickTo.path, mtimeMs: stat.mtimeMs };
}

async function selectLogs(detectUmmLog, startTime, stickTo, endpoint = null) {
  const config = activeConfig();
  const search = await ummLogSearch(endpoint);

  const started = await startTime(config);
  const liveSince = Number.isFinite(started) ? started - STALE_TOLERANCE_MS : null;

  if (search.override) {
    return { config, search, started, liveSince, chosen: await newestExisting(search.paths), ummPaths: [] };
  }

  let ummPaths = search.ummPaths;
  if (!config.isAgentInstance && !config.remote) {
    const active = await detectUmmLog(config).catch(() => null);
    if (active) ummPaths = [active];
  }

  const chosen = (stickTo?.game === mirrorGame(config) ? await stuckLog(stickTo, search.paths, started, liveSince) : null)
    ?? (await preferredLog(search.playerPaths, ummPaths, liveSince))
    ?? (await newestExisting(search.paths));
  return { config, search, started, liveSince, chosen, ummPaths };
}

export async function resolveLogFile(detectUmmLog = activeUmmLog, startTime = gameStartTime, { stickTo = null, endpoint = null } = {}) {
  const { config, search, started, liveSince, chosen } = await selectLogs(detectUmmLog, startTime, stickTo, endpoint);
  if (!chosen) return null;

  const modifiedAt = new Date(chosen.mtimeMs).toISOString();
  if (liveSince !== null && chosen.mtimeMs < liveSince) {
    return {
      ...chosen,
      modifiedAt,
      started,
      stale: true,
      warning:
        `${chosen.path} was last written ${modifiedAt}, before the running game started ` +
        `(${new Date(started).toISOString()}) — the running game is not writing to it. ` +
        (config.isAgentInstance
          ? `Neither of instance ${config.id}'s logs has been written since it started, so its game ` +
            `has logged nothing since.`
          : search.override
            ? `UNITY_INSPECTOR_LOG selected this file; unset it to search for the live log, ` +
              `or repoint it at the log the game is writing.`
            : `No player log this server searches has been written since then either; set ` +
              `UNITY_INSPECTOR_LOG if the live log is somewhere else.`),
    };
  }

  return { ...chosen, modifiedAt, started, stale: false };
}

function tailReply(resolved, kept, available, readerCut) {
  const newest = newestLinesWithin(kept, READ_LOG_MAX_BYTES, available);
  if (readerCut && newest.returned > 0) newest.cut = true;
  return {
    ...logFileInfo(resolved),
    returnedLines: newest.returned,
    content: newest.content,
    ...(newest.dropped > 0 || newest.cut
      ? {
          truncated: true,
          droppedLines: newest.dropped,
          message: readLogTruncation(newest),
        }
      : {}),
  };
}

const lineFilter = (filter) => {
  if (!filter) return () => true;
  const wanted = filter.toLowerCase();
  return (line) => line.toLowerCase().includes(wanted);
};

async function readLogTail(resolved, { count, filter }) {
  if (filter) {
    const matches = lineFilter(filter);
    const kept = [];
    let matchBytes = 0;
    let total = 0;
    const handle = await fs.open(resolved.path, 'r');
    try {
      for await (const line of handle.readLines({ crlfDelay: Infinity })) {
        if (!matches(line)) continue;
        total++;
        kept.push(line);
        matchBytes += Buffer.byteLength(line) + 1;
        while (kept.length > count || (kept.length > 1 && matchBytes - Buffer.byteLength(kept[0]) - 1 >= READ_LOG_MAX_BYTES)) {
          matchBytes -= Buffer.byteLength(kept.shift()) + 1;
        }
      }
    } finally {
      await handle.close();
    }
    return tailReply(resolved, kept, Math.min(total, count), false);
  }

  const newestFirst = [];
  let keptBytes = 0;
  let full = false;
  let available = 0;
  for await (const line of linesBackward(resolved.path, { maxLineBytes: READ_LOG_MAX_BYTES })) {
    available++;
    const cost = Buffer.byteLength(line.text) + (newestFirst.length > 0 ? 1 : 0);
    if (!full && (newestFirst.length === 0 || keptBytes + cost <= READ_LOG_MAX_BYTES)) {
      newestFirst.push(line);
      keptBytes += cost;
    } else {
      full = true;
    }
    if (available >= count) break;
  }
  return tailReply(resolved, newestFirst.reverse().map(line => line.text), available, newestFirst.at(-1)?.cut === true);
}

async function readRange(filePath, from, to) {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(Math.max(0, to - from));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, from);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const splitLogLines = (buffer) => buffer.toString('utf-8').replace(/\r?\n$/, '').split(/\r?\n/);

function newLinesKey(config = activeConfig()) {
  return config.declared ? `remote ${remoteEndpoint(config.remote)}` : targetOf(config);
}

async function rememberNewLines(key, resolved, stat, offset, game) {
  newLinesStates.set(key, {
    path: resolved.path,
    fileId: fileIdOf(stat),
    offset,
    guard: await readGuard(resolved.path, offset),
    started: resolved.started ?? null,
    game,
  });
}

async function readNewLogLines(key, resolved, { reset, count, filter }) {
  const newLinesState = newLinesStates.get(key);
  const game = mirrorGame();
  const logPath = resolved.path;
  const stat = await fs.stat(logPath);
  const fileSize = stat.size;

  if (reset) {
    await rememberNewLines(key, resolved, stat, fileSize, game);
    return {
      ...logFileInfo(resolved),
      isBaseline: true,
      message: "Position reset to the end of the log",
      fileSize,
    };
  }

  const continuing = newLinesState?.path === logPath && newLinesState.game === game
    && (await sameLogRun(logPath, newLinesState, stat, resolved.started ?? null));

  if (!continuing) {
    const from = Math.max(0, fileSize - NEW_LINES_MAX_BYTES);
    const window = await readRange(logPath, from, fileSize);
    let start = 0;
    if (from > 0) {
      const newline = window.indexOf(0x0a);
      start = newline === -1 ? window.length : newline + 1;
    }
    const end = Math.max(start, window.lastIndexOf(0x0a) + 1);
    const lines = end > start
      ? splitLogLines(window.subarray(start, end)).filter(lineFilter(filter)).slice(-(count ?? ONLY_NEW_BASELINE_LINES))
      : [];
    await rememberNewLines(key, resolved, stat, from + end, game);
    return {
      ...logFileInfo(resolved),
      isBaseline: true,
      newLines: lines.length,
      content: lines.join('\n'),
    };
  }

  let readFrom = newLinesState.offset;
  let skippedBytes = 0;
  if (fileSize - readFrom > NEW_LINES_MAX_BYTES) {
    skippedBytes = fileSize - readFrom - NEW_LINES_MAX_BYTES;
    readFrom = fileSize - NEW_LINES_MAX_BYTES;
  }
  let chunk = await readRange(logPath, readFrom, fileSize);
  let chunkStart = readFrom;
  if (skippedBytes > 0) {
    const newline = chunk.indexOf(0x0a);
    if (newline !== -1) {
      skippedBytes += newline + 1;
      chunk = chunk.subarray(newline + 1);
      chunkStart += newline + 1;
    }
  }

  const lastNewline = chunk.lastIndexOf(0x0a);
  const complete = lastNewline === -1 && chunk.length < NEW_LINES_MAX_BYTES ? Buffer.alloc(0) : chunk.subarray(0, lastNewline === -1 ? chunk.length : lastNewline + 1);
  if (complete.length === 0) {
    return {
      ...logFileInfo(resolved),
      isBaseline: false,
      newLines: 0,
      content: "",
      message: "No new log entries",
    };
  }
  await rememberNewLines(key, resolved, stat, chunkStart + complete.length, game);

  let lines = splitLogLines(complete).filter(lineFilter(filter));
  const droppedLines = count != null && lines.length > count ? lines.length - count : 0;
  if (droppedLines > 0) lines = lines.slice(-count);
  const cuts = [];
  if (skippedBytes > 0) cuts.push(`skipped ${skippedBytes} earlier bytes, reading the last ${NEW_LINES_MAX_BYTES}`);
  if (droppedLines > 0) cuts.push(`dropped ${droppedLines} earlier line${droppedLines === 1 ? '' : 's'} past lines: ${count}`);
  return {
    ...logFileInfo(resolved),
    isBaseline: false,
    newLines: lines.filter((line) => line.length > 0).length,
    content: lines.join('\n').trimEnd(),
    ...(lines.length === 0 && filter ? { message: "No new log entries match the filter" } : {}),
    ...(cuts.length > 0
      ? {
          truncated: true,
          ...(skippedBytes > 0 ? { skippedBytes } : {}),
          ...(droppedLines > 0 ? { droppedLines } : {}),
          message: `Output truncated: ${cuts.join(', and ')}. Use read_log without onlyNew, with a filter, to reach the earlier lines.`,
        }
      : {}),
  };
}

async function withResolvedLog(use, options = {}) {
  let resolved = await resolveLogFile(activeUmmLog, gameStartTime, options);
  if (!resolved) throw await logNotFoundError();

  try {
    return await use(resolved);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    resolved = await resolveLogFile(activeUmmLog, gameStartTime, options);
    if (!resolved) throw await logNotFoundError();
    return await use(resolved);
  }
}

export function logFileInfo(resolved) {
  return {
    path: resolved.path,
    modifiedAt: resolved.modifiedAt,
    ...(resolved.stale ? { stale: true, warning: resolved.warning } : {}),
  };
}

export async function targetLogPaths({ detectUmmLog = activeUmmLog, startTime = gameStartTime } = {}) {
  const config = activeConfig();
  if (config.isAgentInstance) return instanceLogPaths(config);
  if (config.remote && !logOverride()) return unsyncedMirrorPaths(config);

  let selection;
  try {
    selection = await selectLogs(detectUmmLog, startTime, null);
  } catch {
    return { umm: null, player: null };
  }
  const { search, ummPaths, liveSince, chosen } = selection;
  const newestPlayer = async (paths) => (await newestExisting(paths, liveSince))?.path ?? null;

  const override = logOverride();
  if (override) {
    if (isPlayerLogName(override)) return { umm: null, player: override };
    return { umm: override, player: await newestPlayer(await playerLogPaths()) };
  }

  const pick = async (paths) => (chosen && paths.includes(chosen.path) ? chosen : null)
    ?? (liveSince !== null ? await newestExisting(paths, liveSince) : null)
    ?? (await newestExisting(paths));
  return {
    umm: (await pick(ummPaths))?.path ?? null,
    player: await newestPlayer(search.playerPaths),
  };
}

export async function findLogPath(detectUmmLog = activeUmmLog, startTime = gameStartTime) {
  const resolved = await resolveLogFile(detectUmmLog, startTime);
  return resolved ? resolved.path : null;
}

async function logNotFoundError() {
  const config = activeConfig();
  const { displays, override } = await ummLogSearch();

  if (config.isAgentInstance && !config.placed?.host) {
    return new Error(
      `No log file for instance ${config.id} yet. These two are the only ones this server reads ` +
      `for it:\n  ${displays.join('\n  ')}\n` +
      `Each appears only once the instance's game writes it, Unity Mod Manager's log only in a game with mods; ` +
      `for a game on another machine those its game wrote arrive within about a minute after it ends.`
    );
  }
  if (override) {
    return new Error(`Log file not found: UNITY_INSPECTOR_LOG points at ${displays[0]}, which does not exist.`);
  }
  if (config.remote || config.placed?.host) {
    return new Error(
      `${capitalized(targetDescription())} has no log yet: neither its Unity player log (Player.log or ` +
      `output_log.txt) nor Unity Mod Manager's log exists on its machine.`
    );
  }
  return new Error(
    `Log file not found. Looked in:\n  ${displays.join('\n  ')}\n` +
    `Set UNITY_INSPECTOR_LOG to the log path if it lives elsewhere.`
  );
}

export const unityClient = new UnityInspectorClient();
// Greeted while a run or sweep holds the game: a stop's teardown that needed a new connection could wait on its hello past the kill
const standbyClient = new UnityInspectorClient();
let shutdownBegun = false;

function holdStandby() {
  standbyClient.pointAt({ port: unityClient.port, gameConfig: unityClient.gameConfig, noPortMessage: unityClient.noPortMessage, tokenSearch: unityClient.tokenSearch });
  standbyClient.connect().catch(() => {});
}

function dropStandby() {
  if (activeTestScripts.size === 0 && activeSweep === null && !shutdownBegun) standbyClient.disconnect('No run or sweep holds the game any more');
}

// Nothing user-facing ever prints a null port
export function noPortMessage(config = activeConfig()) {
  if (config.placed ? vanillaRecord(config.placed) : vanillaGames.has(targetOf(config))) return vanillaMessage(config);
  if (config.placed) return `Instance ${config.id} has no address to connect to: ${placedConnectionHold(config)}.`;
  return config.isAgentInstance
    ? `No inspector port is known for instance ${config.id} yet — the launcher has written neither a port file ` +
      `nor an endpoint record for it, or no game of this instance is running. Use launch_game to start it.`
    : 'No inspector port is known for the user\'s game.';
}

export async function readPortFileText(config = sessionInstance()) {
  try {
    return await fs.readFile(config.portFile, 'utf8');
  } catch {
    return null;
  }
}

export async function readInstancePort(config = sessionInstance()) {
  if (!config.isAgentInstance) return null;
  const raw = await readPortFileText(config);
  if (raw === null) return null;
  const port = Number(String(raw).trim());
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

async function fileMtimeMs(file) {
  try {
    const stat = await fs.stat(file);
    return stat.isFile() ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

// The launcher writes the port before the pidfile, so it lands shortly after the launch command
// exits. A file older than the spawn is an earlier run's allocation: the port in it may since have
// gone to another instance, and adopting it would hand this session a stranger's game
async function waitForLaunchEndpoint(config, { waitMs = launchTiming.portWaitMs, notBeforeMs = null } = {}) {
  const deadline = Date.now() + waitMs;
  const thisLaunch = (writtenAt) => writtenAt !== null && (notBeforeMs === null || writtenAt >= notBeforeMs);
  for (;;) {
    if (thisLaunch(await fileMtimeMs(config.endpointFile))) {
      invalidateGameProcessScan();
      const placed = await readEndpointRecord(config);
      if (placed) return { placed };
    }
    if (thisLaunch(await fileMtimeMs(config.portFile))) {
      const port = await readInstancePort(config);
      if (port !== null) return { port };
    }
    if (Date.now() >= deadline) return null;
    await delay(PORT_FILE_POLL_MS);
  }
}

// A port file outlives the game that recorded it, and the launcher hands the number to whichever
// instance asks next, so the recorded port is only ours while a game of ours is running
export async function instanceOwnsGame(config) {
  if (await readEndpointRecord(config)) return true;
  try {
    if ((await ownedGameProcesses(config)).length > 0) return true;
  } catch {}
  // Asking who owns the instance never prunes: this runs on every poll attempt, and the launcher's
  // pidfile is written before the game it names has chdir'd into the instance's work directory
  return (await readValidatedPidfile(config)) !== null;
}

// The port the server would talk to right now: the user's game is always on its own, and an
// instance's is its recorded one for as long as a game of ours is running there
export async function targetPort(config = activeConfig()) {
  if (config.declared) return config.remote.port;
  if (!config.isAgentInstance) return defaultPort();
  const placed = await readEndpointRecord(config);
  if (placed) return placed.port ?? null;
  const recorded = await readInstancePort(config);
  return recorded !== null && (await instanceOwnsGame(config)) ? recorded : null;
}

function targetTokenSearch(config) {
  if (config.remote?.fromEnv) return () => remoteTokenSearch(String(process.env[TOKEN_FILE_ENV] ?? '').trim() || null);
  if (config.remote) return () => remoteTokenSearch(config.remote.tokenFile);
  if (!config.isAgentInstance) return null;
  const local = (port) => tokenSearchIn(config.unityDataDir ? [config.unityDataDir] : [], port);
  return config.placed?.tokenFile ? (port) => (config.placed ? placedTokenSearch(config) : local(port)) : local;
}

function pointClient(port, config) {
  unityClient.pointAt({
    port,
    gameConfig: config,
    noPortMessage: () => noPortMessage(config),
    tokenSearch: targetTokenSearch(config),
  });
}

export async function pointClientAtTarget() {
  const config = activeConfig();
  let port = await targetPort(config);
  if (await launchedWithoutMods(config)) port = null;
  if (config.isAgentInstance && config.ownerFile && (startupClaimPending || (await instanceOwnsGame(config)))) {
    await claimInstance(config);
  }
  pointClient(port, config);
  return port;
}

const ARGS_HELP_FLAG = '--args-help';
const ARGS_HELP_MAX_BYTES = 1024;
const ARGS_HELP_HEADER = /^\[[^\]]+\]$/;
const ARGS_HELP_LABELS = { '[instance launch]': 'instance', '[plain launch]': 'plain' };

function cutToBytes(text, max) {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= max) return text;
  // Back off to the start of the character the cut fell inside
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

function argsHelpBlock(text) {
  const truncated = Buffer.byteLength(text) > ARGS_HELP_MAX_BYTES;
  return { text: truncated ? cutToBytes(text, ARGS_HELP_MAX_BYTES) : text, truncated };
}

function parseArgsHelp(text) {
  const sections = {};
  let label = 'unlabeled';
  let labeled = false;
  let held = [];
  const close = () => {
    const body = held.join('\n').trim();
    if (label !== null && body !== '' && sections[label] === undefined) sections[label] = argsHelpBlock(body);
    held = [];
  };
  for (const raw of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (ARGS_HELP_HEADER.test(line)) {
      if (labeled) close();
      else held = [];
      labeled = true;
      label = ARGS_HELP_LABELS[line] ?? null;
      continue;
    }
    if (label !== null) held.push(raw);
  }
  close();
  return sections;
}

export function launchCommandTokens(env = process.env) {
  const custom = (env.BROFORCE_LAUNCH_CMD || '').trim();
  if (!custom) return null;
  try {
    const tokens = tokenizeCommand(custom);
    return tokens.length > 0 ? tokens : null;
  } catch {
    return null;
  }
}

const UNSETTLED = Symbol('still being asked');

const argsHelpCaptures = new Map();
const argsHelpRetries = new Map();
// A launch script that ignores its arguments starts the game on every ask
const ARGS_HELP_MAX_ASKS = 4;
const NOT_ASKED = { background: true, settled: false, value: UNSETTLED, promise: null };

let renderedListing = null;
let announcedListing = null;
let launcherReadiness = { settled: false, value: UNSETTLED, promise: null };
let tailFollowUp = null;

function argsHelpRecord(tokens, { startRetry = true } = {}) {
  if (tokens === null || tokens.length === 0) return null;
  const key = JSON.stringify(tokens);
  const running = argsHelpCaptures.get(key);
  if (running !== undefined) return running;
  const retry = argsHelpRetries.get(key);
  if (retry && (!startRetry || Date.now() - retry.at < launchTiming.probeRetryMs)) return NOT_ASKED;

  const command = tokens.join(' ');
  const noHelp = { command, sections: {}, unknown: false };
  const emptyHelpIsFinal = !(launcherIsUsable() && key === JSON.stringify(instanceLauncherTokens()));
  const record = { background: retry !== undefined, settled: false, value: UNSETTLED, promise: null };
  record.promise = (async () => {
    const help = await captureCommandHelp(tokens[0], tokens.slice(1));
    if (help.error !== null || help.code !== 0) return { ...noHelp, unknown: true };
    if (help.text === '') return emptyHelpIsFinal ? noHelp : { ...noHelp, unknown: true };
    if (!help.text.includes(ARGS_HELP_FLAG)) return noHelp;

    const printed = await runCommandCapture(tokens[0], [...tokens.slice(1), ARGS_HELP_FLAG]);
    if (printed.error !== null || printed.code !== 0 || printed.text === '') return { ...noHelp, unknown: true };

    return { command, sections: parseArgsHelp(printed.text), unknown: false };
  })().catch(() => noHelp).then((capture) => {
    record.settled = true;
    record.value = capture;
    if (capture.unknown) {
      forgetCommandHelp(tokens[0], tokens.slice(1));
      const asks = (retry?.asks ?? 0) + 1;
      if (asks >= ARGS_HELP_MAX_ASKS) {
        argsHelpRetries.delete(key);
        record.value = noHelp;
        return noHelp;
      }
      if (argsHelpCaptures.get(key) === record) argsHelpCaptures.delete(key);
      argsHelpRetries.set(key, { asks, at: Date.now() });
    }
    return capture;
  });
  argsHelpCaptures.set(key, record);
  return record;
}

function instanceLauncherTokens() {
  const { launchCommand, leadingArgs } = sessionLauncher();
  return launchCommand === null ? null : [launchCommand, ...leadingArgs];
}

export function startLaunchHelpCapture() {
  return argsHelpRecord(launchCommandTokens())?.promise ?? null;
}

export async function startInstanceHelpCapture() {
  if (!launcherIsUsable()) return null;
  if (!(await instanceTargetReady())) return null;
  return argsHelpRecord(instanceLauncherTokens())?.promise ?? null;
}

function readinessRecord({ refresh }) {
  const readiness = launcherReadiness;
  if (readiness.promise === null && readiness.value !== true && (refresh || readiness.value === UNSETTLED)) {
    readiness.promise = instanceTargetReady().then((ready) => ready, () => false).then((ready) => {
      readiness.settled = true;
      readiness.value = ready;
      readiness.promise = null;
      return ready;
    });
  }
  return readiness;
}

async function settleWithin(record, deadline) {
  const left = deadline - Date.now();
  if (left > 0) await Promise.race([record.promise, delay(left)]);
  return record.value;
}

async function captureWithin(record, deadline) {
  if (record === null) return null;
  if (record.value !== UNSETTLED) return record.value;
  if (record.background || record.promise === null) return UNSETTLED;
  return settleWithin(record, deadline);
}

function argsHelpQuote(block) {
  return "\n```\n" + block.text +
    (block.truncated ? `\n[cut off at ${ARGS_HELP_MAX_BYTES} bytes]` : '') +
    "\n```";
}

function steamArgumentHelp(withSteamFlag) {
  const lead = withSteamFlag ? 'With steam: true, ' : '';
  return serverPlatform === 'darwin'
    ? `\n\n${lead}launchArgs are not accepted: the Steam protocol launch takes none.`
    : `\n\n${lead}launchArgs reach the game through Steam, except on the steam:// fallback used when no Steam executable is found.`;
}

function renderArgumentHelp(instance, launch) {
  const known = (capture) => capture !== null && capture !== UNSETTLED && !capture.unknown;
  const blockFor = (capture, launchLabel) => capture.sections[launchLabel] ?? capture.sections.unlabeled ?? null;
  const labeled = (capture) => capture.sections.instance !== undefined || capture.sections.plain !== undefined;
  const helpFor = (capture, launchLabel, lead) => {
    const block = known(capture) ? blockFor(capture, launchLabel) : null;
    return block === null ? '' : `\n\n${lead}` + argsHelpQuote(block);
  };

  if (instance === null) {
    return launch === null ? steamArgumentHelp(false) : helpFor(launch, 'plain', "The launch command's arguments:");
  }
  if (known(instance) && instance === launch && !labeled(instance)) {
    return helpFor(instance, 'plain', "The launcher's arguments:");
  }
  const forInstance = helpFor(instance, 'instance', "The instance launch's arguments:");
  return forInstance + (launch === null
    ? steamArgumentHelp(true)
    : helpFor(launch, 'plain', "With steam: true, the launch command's arguments:"));
}

const LAUNCHER_STILL_ANSWERING =
  "\n\nArgument help follows once the configured launcher answers.";

async function composeTail({ deadline, refresh, startRetry }) {
  const pending = [];
  const readiness = readinessRecord({ refresh });
  const ready = readiness.value === UNSETTLED && readiness.promise !== null
    ? await settleWithin(readiness, deadline)
    : readiness.value;
  if (readiness.promise !== null) pending.push(readiness.promise);
  if (ready === UNSETTLED) return { tail: LAUNCHER_STILL_ANSWERING, instances: launcherIsUsable() && sessionInstance().isAgentInstance, pending };

  const instances = ready === true && launcherIsUsable();
  const instanceRecord = instances ? argsHelpRecord(instanceLauncherTokens(), { startRetry }) : null;
  const launchRecord = argsHelpRecord(launchCommandTokens(), { startRetry });
  const instance = await captureWithin(instanceRecord, deadline);
  const launch = await captureWithin(launchRecord, deadline);
  for (const record of [instanceRecord, launchRecord]) {
    if (record !== null && record.value === UNSETTLED && record.promise !== null) pending.push(record.promise);
  }
  return { tail: renderArgumentHelp(instance, launch), instances, pending };
}

const listingKey = ({ tail, instances }) => `${instances}\n${tail}`;

function announceListing(key) {
  if (renderedListing === null || key === renderedListing || key === announcedListing) return;
  announcedListing = key;
  try {
    Promise.resolve(server.sendToolListChanged()).catch(() => {});
  } catch {}
}

function scheduleTailFollowUp(pending) {
  if (pending.length === 0 || tailFollowUp !== null) return;
  tailFollowUp = Promise.allSettled(pending).then(async () => {
    tailFollowUp = null;
    const composed = await composeTail({ deadline: Date.now(), refresh: false, startRetry: false });
    if (composed.pending.length === 0) announceListing(listingKey(composed));
    else scheduleTailFollowUp(composed.pending);
  }).catch(() => { tailFollowUp = null; });
}

export async function launchArgumentHelp() {
  const firstListing = renderedListing === null;
  const composed = await composeTail({
    deadline: Date.now() + (firstListing ? launchTiming.argsHelpGraceMs : 0),
    refresh: true,
    startRetry: true,
  });
  renderedListing = listingKey(composed);
  scheduleTailFollowUp(composed.pending);
  return { tail: composed.tail, instances: composed.instances };
}

// The launcher is asked once, at startup, and an answer settles what this server serves
let instanceProbe = null;
let probeFailure = null;

export function startInstanceProbe() {
  if (!launcherIsUsable()) return null;

  // A `--help` that could not answer leaves no verdict behind, and is asked again after the
  // cooldown; one that answered and named no instance mode is settled for this process
  if (instanceProbe === null && probeFailure !== null) {
    if (Date.now() - probeFailure.at < launchTiming.probeRetryMs) return Promise.resolve(false);
    probeFailure = null;
  }

  const unanswered = () => {
    if (instanceModeChecked() === null) {
      probeFailure = { at: Date.now() };
      instanceProbe = null;
    }
  };
  instanceProbe ??= probeInstanceMode(sessionLauncher()).then(
    (verdict) => { unanswered(); return verdict; },
    () => { unanswered(); return false; },
  );
  return instanceProbe;
}

export async function instanceModeAvailable() {
  const probe = startInstanceProbe();
  return probe === null ? false : await probe;
}

// Where instances live is the launcher's business: its `instance list --json` header reports
// instancesRoot, and every instance path — and the rule that tells the user's game from another
// session's — is derived from it. Asked once per process, and never before the probe has said this
// launcher has an instance mode at all
let rootDiscovery = null;
// A failure is remembered only for the cooldown: a launcher that could not answer at startup is
// asked again, since until it does the user's game cannot be told from another session's instance
let rootDiscoveryFailure = null;

export async function discoverInstancesRoot() {
  const launcher = sessionLauncher();
  if (!launcherIsUsable()) {
    return {
      instancesRoot: null,
      stageRoot: null,
      reason: serverPlatform === 'linux' ? launcher.reason : NO_INSTANCE_REASONS.notLinux,
    };
  }

  if (rootDiscovery === null && rootDiscoveryFailure !== null) {
    if (Date.now() - rootDiscoveryFailure.at < launchTiming.rootRetryMs) return rootDiscoveryFailure.result;
    rootDiscoveryFailure = null;
  }

  rootDiscovery ??= (async () => {
    const listing = `\`${[launcher.launchCommand, ...launcher.listArgs].join(' ')}\``;
    const summary = await listInstances(launcher).catch(() => null);

    let reason = null;
    if (summary === null) {
      reason = `the configured launcher's ${listing} could not be read, so where it keeps its instances is unknown`;
    } else if (summary.instancesRoot === null || !path.isAbsolute(summary.instancesRoot)) {
      reason = `the configured launcher's ${listing} header reports no absolute instancesRoot, so where it keeps its instances is unknown`;
    }

    if (reason !== null) {
      console.error(sessionInstance().isAgentInstance || ownInstanceMode()
        ? `No target for this session's instance yet: ${reason}. It is asked again ${launchTiming.rootRetryMs / 1000}s later.`
        : `The launcher's instances cannot be placed: ${reason}. Serving the user's game, which is not stopped by signal until they can.`);
      const result = { instancesRoot: null, stageRoot: null, reason };
      // Asked again after the cooldown, so a launcher that recovers is not written off for good
      rootDiscoveryFailure = { result, at: Date.now() };
      rootDiscovery = null;
      return result;
    }

    // A stage root that is not an absolute path is no place to hang a stage off, so the session
    // has none at all rather than one resolved against whatever this process's cwd happens to be
    const stageRoot = typeof summary.stageRoot === 'string' && path.isAbsolute(summary.stageRoot)
      ? await canonicalPath(summary.stageRoot)
      : null;
    const instancesRoot = await canonicalPath(summary.instancesRoot);
    const applied = { stageRoot };
    // Assigned into the memos rather than replacing them: a config handed out before the root was
    // known — the client's `gameConfig`, a caller's local — is the same object and gains it too
    Object.assign(sessionInstance(), withRoot(sessionInstance(), instancesRoot, applied));
    // The user's game is every Broforce process outside the instances root, so it takes the same
    // answer even when this session has no instance of its own
    Object.assign(userGame(), withRoot(userGame(), instancesRoot, applied));
    return { instancesRoot, stageRoot, reason: null };
  })();
  return rootDiscovery;
}

async function canonicalPath(target) {
  const rest = [];
  for (let existing = target; ;) {
    try {
      // /proc/<pid>/cwd always reads the resolved path, so a root reported through a symlink would own nothing
      return path.join(await fs.realpath(existing), ...rest);
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return target;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

// One read of the probe and the root: a retry landing between two reads in one call would change its decision halfway
async function readLauncher() {
  if (!launcherIsUsable()) return { usable: false, mode: false, verdict: instanceModeChecked(), failure: null, instancesRoot: null, reason: null };
  const mode = await instanceModeAvailable();
  const read = { usable: true, mode, verdict: instanceModeChecked(), failure: instanceProbeFailure(), instancesRoot: null, reason: null };
  if (!mode) return read;
  const { instancesRoot, reason } = await discoverInstancesRoot();
  return { ...read, instancesRoot, reason };
}

// Asked whenever a launcher is configured, whatever this session's own id says
export async function launcherRootKnown(launcher = null) {
  launcher ??= await readLauncher();
  return launcher.usable && launcher.mode && launcher.instancesRoot !== null;
}

function unansweredHelp(how) {
  return `the configured launcher did not answer \`--help\`${how ? ` (${how})` : ''}`;
}

// With no snapshot, asking drives the probe's and the discovery's retries
export async function unplaceableInstancesReason(target = activeTarget(), launcher = null) {
  if (target === 'instance' || !launcherIsUsable()) return null;

  launcher ??= await readLauncher();
  if (!launcher.mode) {
    // Only a clean answer lifts this: a launcher that says it has no instance mode runs none, while
    // one that could not answer has said nothing about the instances it may be running
    if (launcher.verdict === false) return null;
    return `${unansweredHelp(launcher.failure)}, so whether it runs instances of its own — ` +
      `and where — is unknown (it is asked again ${LAUNCHER_RETRY_MS / 1000}s later)`;
  }

  return launcher.instancesRoot === null ? `the instances root is unknown (${launcher.reason})` : null;
}

setUnplaceableInstancesCheck(() => unplaceableInstancesReason('steam'));

export async function steamKillRefusal(launcher = null) {
  const why = await unplaceableInstancesReason(activeTarget(), launcher);
  return why === null
    ? null
    : `${why}, so another session's instance game cannot be told from the user's and stopping by ` +
      `process would risk taking it down instead`;
}

// An instance target needs all three: an id of this session's own, a launcher with the mode, and
// the root it keeps its instances under
export async function instanceTargetReady(launcher = null) {
  const known = await launcherRootKnown(launcher);
  return known && sessionInstance().isAgentInstance;
}

async function targetPendingReason(launcher) {
  if (!launcherIsUsable() || !sessionInstance().isAgentInstance) return null;
  if (!launcher.mode) {
    return launcher.verdict === false ? null : `${unansweredHelp(launcher.failure)}, so whether it can run that instance is unknown`;
  }
  return launcher.instancesRoot === null ? launcher.reason : null;
}

let targetResolution = null;

export function resetTargetResolution() {
  targetResolution = null;
  instanceProbe = null;
  probeFailure = null;
  rootDiscovery = null;
  rootDiscoveryFailure = null;
  instanceMemo = null;
  userGameMemo = null;
  launcherMemo = null;
  currentTarget = null;
  targetPending = null;
  targetAbsent = false;
  declaredRemote = null;
  targetGeneration++;
  startupClaimPending = false;
  boundCalls.length = 0;
  vanillaGames.clear();
  placedVanillaLaunch = null;
  forgetLaunchRecords();
  launcherReadiness = { settled: false, value: UNSETTLED, promise: null };
}

export async function resolveTarget() {
  targetResolution ??= (async () => {
    const generation = targetGeneration;
    const launcher = await readLauncher();
    const ready = await instanceTargetReady(launcher);
    const { reason: pending, absent } = ready ? { reason: null, absent: false }
      : ownInstanceMode() ? await ownInstanceAbsence(launcher)
      : { reason: await targetPendingReason(launcher), absent: false };
    if (generation !== targetGeneration) return reportedTarget();
    if (pending !== null) {
      targetPending = pending;
      targetAbsent = absent;
      targetResolution = null;
      return null;
    }
    targetPending = null;
    targetAbsent = false;
    currentTarget = ready ? 'instance' : 'steam';
    if (ready) {
      const config = sessionInstance();
      if ((await claimInstance(config)) === null && !(await instanceDirExists(config))) startupClaimPending = true;
    }
    await pointClientAtTarget();
    return currentTarget;
  })();
  return targetResolution;
}

// A server that outlives its wrapper is reparented, and process.ppid read after that names init or a subreaper
const WRAPPER_PID = process.ppid;
let wrapperIdentity = null;

// The wrapper this server runs under, as owner.pid records it: its pid and field 22 of
// /proc/<pid>/stat, so a recycled pid is not mistaken for the wrapper that claimed the instance
export async function ownerIdentity() {
  if (wrapperIdentity !== null) return wrapperIdentity;
  try {
    const stat = await fs.readFile(`/proc/${WRAPPER_PID}/stat`, 'utf8');
    // comm is parenthesized and may hold spaces, so the fields after it are what gets counted
    const afterComm = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const startTime = afterComm[19];
    if (!/^\d+$/.test(String(startTime))) return null;
    if (process.ppid !== WRAPPER_PID) return null;
    wrapperIdentity = `${WRAPPER_PID} ${startTime}`;
    return wrapperIdentity;
  } catch {
    return null;
  }
}

// Written before the launch command runs and on adopting a running instance: it records only that
// this wrapper owns the id, never that a launch succeeded, so a launch that dies still leaves it owned.
// The claim never creates the directory: the launcher creates a missing instance on its first launch,
// and a directory holding nothing but owner.pid reads to it as an instance that already exists
export async function writeOwnerFile(config = sessionInstance()) {
  if (!config.isAgentInstance || !config.ownerFile) return null;
  if (process.ppid !== WRAPPER_PID && !shutdownClaimGrace) return null;
  if (!(await instanceDirExists(config))) return null;
  const line = await ownerIdentity();
  if (line === null) return null;
  try {
    await writeFileAtomic(config.ownerFile, `${line}\n`);
  } catch {
    return null;
  }
  startupClaimPending = false;
  await recordOwnerClaim(config.ownerFile);
  return line;
}

let startupClaimPending = false;
let shutdownClaimGrace = false;

async function writeFileAtomic(file, text, options = {}) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temp, text, options);
    await fs.rename(temp, file);
  } catch (err) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw err;
  }
}

async function claimMayBeReplaced(current, ours) {
  const recorded = /^(\d+) (\d+)$/.exec(current);
  if (!recorded) return true;
  let liveStart = null;
  try {
    liveStart = parseStatStartTicks(await fs.readFile(`/proc/${recorded[1]}/stat`, 'utf8'));
  } catch {}
  if (liveStart === null || String(liveStart) !== recorded[2]) return true;
  return Number(recorded[2]) < Number(ours.split(' ')[1]);
}

export async function claimInstance(config = sessionInstance()) {
  if (!config.isAgentInstance || !config.ownerFile) return null;
  const line = await ownerIdentity();
  if (line === null) return null;
  let current = null;
  try {
    current = (await fs.readFile(config.ownerFile, 'utf8')).trim();
  } catch {}
  if (current === line) {
    startupClaimPending = false;
    return line;
  }
  if (current !== null && !(await claimMayBeReplaced(current, line))) return null;
  return writeOwnerFile(config);
}

// The wrapper hardcodes no instances root and never asks the launcher for one, so the server tells
// it where it wrote owner.pid: one line, the absolute path, in the file the wrapper named
function claimFile() {
  return (process.env.UNITY_INSPECTOR_MCP_CLAIM_FILE || '').trim();
}

async function recordOwnerClaim(ownerFile) {
  const file = claimFile();
  if (!file) return;
  try {
    await writeFileAtomic(file, `${ownerFile}\n`, { mode: 0o600 });
  } catch (err) {
    console.error(`Could not record the instance claim in ${file}: ${err.message}`);
  }
}

export async function instanceDirExists(config = sessionInstance()) {
  try {
    return (await fs.stat(config.root)).isDirectory();
  } catch {
    return false;
  }
}

let creationWatch = null;

export async function claimInstanceWhenCreated(config, launchEnded) {
  if (!config.isAgentInstance) return null;
  creationWatch = config;
  try {
    return await watchForCreation(config, launchEnded);
  } finally {
    if (creationWatch === config) creationWatch = null;
  }
}

async function watchForCreation(config, launchEnded) {
  let running = true;
  const ended = Promise.resolve(launchEnded).then(() => { running = false; }, () => { running = false; });
  for (;;) {
    if (await instanceDirExists(config)) return await claimInstance(config);
    if (!running) return null;
    let timer;
    await Promise.race([
      new Promise(resolve => { timer = setTimeout(resolve, OWNER_CLAIM_POLL_MS); }),
      ended,
    ]);
    clearTimeout(timer);
  }
}

export async function removeOwnerFile(config = sessionInstance()) {
  if (!config.isAgentInstance || !config.ownerFile) return false;
  try {
    await fs.rm(config.ownerFile, { force: true });
  } catch {
    return false;
  }
  const file = claimFile();
  if (file) {
    try {
      await fs.rm(file, { force: true });
    } catch {}
  }
  return true;
}

// A server started while its own instance is already running serves it rather than waiting to be told,
// and claims the id as it does, so the wrapper it belongs to is the one that stops the game
export async function adoptRunningInstance() {
  if (!sessionInstance().isAgentInstance) return null;
  return await pointClientAtTarget();
}

export async function setTarget(next) {
  if (!['instance', 'steam', 'remote'].includes(next) || (next === 'remote' && declaredRemote === null)) {
    throw new Error(`Unknown target: ${next}`);
  }
  const changed = targetPending !== null || next !== activeTarget();
  currentTarget = next;
  targetPending = null;
  targetAbsent = false;
  targetGeneration++;
  // An explicit target is the resolution: the startup probe must not put the old one back
  targetResolution = Promise.resolve(next);
  if (changed) unityClient.disconnect('The server switched to another game before this command was answered');
  return { changed, port: await pointClientAtTarget() };
}

function snapshotTarget() {
  return { currentTarget, targetPending, targetAbsent, targetResolution };
}

async function restoreTarget(snapshot) {
  if (snapshot.currentTarget === currentTarget && snapshot.targetPending === targetPending) return;
  currentTarget = snapshot.currentTarget;
  targetPending = snapshot.targetPending;
  targetAbsent = snapshot.targetAbsent;
  targetResolution = snapshot.targetResolution;
  targetGeneration++;
  unityClient.disconnect();
  if (targetPending === null && currentTarget !== null) await pointClientAtTarget();
}

async function instanceListReport(launcher = null) {
  if (!(await launcherRootKnown(launcher))) return null;
  return listInstances(sessionLauncher());
}

export async function instanceField(launcher) {
  const config = sessionInstance();
  if (!config.isAgentInstance) {
    return { instance: null, instanceReason: config.reason };
  }
  if (serverPlatform !== 'linux') {
    return { instance: null, instanceReason: NO_INSTANCE_REASONS.notLinux };
  }
  if (launcher.verdict === false) {
    return { instance: null, instanceReason: 'the configured launcher offers no instance mode' };
  }
  if (launcher.verdict === null) {
    return {
      instance: null,
      instanceReason:
        `${unansweredHelp(launcher.failure)}, so whether it has an instance mode is ` +
        `unknown (it is asked again ${LAUNCHER_RETRY_MS / 1000}s later)`,
    };
  }
  // The probe has passed, so the root has been asked for: without it there are no paths to report
  if (launcher.instancesRoot === null) {
    return { instance: null, instanceReason: launcher.reason };
  }
  return {
    instance: {
      id: config.id,
      port: await targetPort(config),
      root: config.root,
      // Where this session stages its own build; null from a launcher whose list header reports
      // no stage root
      stage: config.stagePath,
    },
  };
}

function placedRemoteField(config) {
  const placed = config?.placed;
  return placed?.host ? { remote: { host: placed.host, port: placed.port, tokenFile: placed.tokenFile } } : {};
}

function remoteField(config) {
  if (config.declared) return { ...config.remote };
  return { host: config.remote.host, port: defaultPort(), tokenFile: String(process.env[TOKEN_FILE_ENV] ?? '').trim() || null };
}

// Every reply that can arrive without a game behind it still says what this server is pointed at
export async function serverStateFields({ withInstanceList = false } = {}) {
  const launcher = await readLauncher();
  const pending = targetPending !== null;
  const config = pending ? null : activeConfig();
  const port = pending ? null : await targetPort(config);
  const fields = {
    target: reportedTarget(),
    ...(config?.remote ? { remote: remoteField(config) } : placedRemoteField(config)),
    port,
    ...(await instanceField(launcher)),
    logs: pending ? { umm: null, player: null } : await targetLogPaths(),
  };
  if (withInstanceList) {
    const list = await instanceListReport(launcher);
    if (list) fields.runningInstances = list.running;
    const host = fields.instance ? list?.hosts.get(fields.instance.id) : undefined;
    if (host !== undefined) fields.instance.host = host;
  }
  return fields;
}

const GAME_VERSION_QUERY = 'return VersionNumber.version + " " + VersionNumber.versionDateString;';
const GAME_VERSION_BUDGET_MS = 15000;
const gameVersions = new WeakMap();

function runningGameVersion() {
  const socket = unityClient.socket;
  if (!socket || !unityClient.isConnected()) return Promise.resolve(null);
  if (!gameVersions.has(socket)) {
    gameVersions.set(socket, unityClient.sendCommand('execute_code', { code: GAME_VERSION_QUERY }, null, { budgetMs: GAME_VERSION_BUDGET_MS })
      .then((reply) => {
        if (reply?.success === false) {
          gameVersions.delete(socket);
          return null;
        }
        const text = typeof reply?.result === 'string' ? reply.result.trim() : '';
        const match = /^(\d+)(?:\s+(.+))?$/.exec(text);
        return match ? { version: Number(match[1]), buildDate: match[2] ?? null } : null;
      }, () => {
        gameVersions.delete(socket);
        return null;
      }));
  }
  return gameVersions.get(socket);
}

async function targetBuild({ answered }) {
  const disk = await gameBuild(activeConfig()).catch(() => null);
  const version = answered ? await runningGameVersion() : null;
  if (disk === null && version === null) return null;
  return {
    store: disk?.store ?? null,
    storeBuild: disk?.storeBuild ?? null,
    gameDir: disk?.gameDir ?? null,
    version: version?.version ?? null,
    buildDate: version?.buildDate ?? null,
  };
}

export const SERVER_CAPABILITIES = {
  tools: { listChanged: true },
  resources: {},
};

const server = new Server(
  {
    name: "unity-inspector-mcp",
    version: "1.0.0",
  },
  { capabilities: SERVER_CAPABILITIES }
);

// Define available tools
export async function buildToolList() {
  const { tail, instances } = await launchArgumentHelp();
  return toolDefinitions({ launchHelp: tail, instances });
}

let toolArgumentsMemo = null;

export function toolArguments() {
  toolArgumentsMemo ??= new Map(
    toolDefinitions().map((tool) => [tool.name, tool.inputSchema.properties ?? {}])
  );
  return toolArgumentsMemo;
}

function toolDefinitions({ launchHelp = "", instances = false } = {}) {
  const playerNum = { type: "integer", description: "Player 0-3 (default: 0), or -1 for every active player" };
  const slot = { type: "integer", description: "Player 0-3 (default: 0)" };
  return [
      {
        name: "ping",
        description: "Check that the game answers; mainThreadAnswered false means its main thread is hung or busy.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "list_gameobjects",
        description: "List the root GameObjects of the loaded scenes, DontDestroyOnLoad included.",
        inputSchema: {
          type: "object",
          properties: {
            includeInactive: { type: "boolean", default: true },
            maxResults: { type: "integer", default: 25 },
          },
        },
      },
      {
        name: "inspect_gameobject",
        description: "Inspect a GameObject by path or instanceId: its components and children; 'detailed' adds each component's members.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string", description: "e.g. '/Player'" },
            instanceId: { type: "integer" },
            detailed: { type: "boolean", default: false },
          },
        },
      },
      {
        name: "inspect_component",
        description: "Read a component's fields, properties and methods, on a GameObject by path or instanceId.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string", description: "GameObject path" },
            instanceId: { type: "integer" },
            componentType: { type: "string" },
            memberPath: {
              type: "string",
              description: "Read only this member: a dotted path, numbers indexing lists, e.g. 'weapon.damage'",
            },
          },
          required: ["componentType"],
        },
      },
      {
        name: "query_gameobjects",
        description: "Search scene GameObjects by name pattern, component type, or both; componentType matches subclasses and interface implementers too.",
        inputSchema: {
          type: "object",
          properties: {
            namePattern: { type: "string", description: "* or ? glob, else substring" },
            componentType: { type: "string" },
            includeInactive: { type: "boolean", default: true },
            maxResults: { type: "integer", default: 100 },
          },
        },
      },
      {
        name: "inspect_player",
        description: "Read each player slot's bro, position and state.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "list_enemies",
        description: "List the loaded level's enemies, vehicles, boss pieces and corpses included: name, type, x, y and health each, 0 or less for a corpse; detail adds RocketLib's unitType and category and the game's isMook.",
        inputSchema: {
          type: "object",
          properties: {
            detail: { type: "boolean" },
          },
        },
      },
      {
        name: "take_screenshot",
        description: "Screenshot the game and return its path, keeping only the newest 50.",
        inputSchema: {
          type: "object",
          properties: {
            highlight: {
              type: ["string", "object"],
              properties: {
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" },
              },
              description: "Outline in this shot: a GameObject path, {instanceId}, or a rectangle in world units, x/y its bottom-left corner",
            },
            backdrop: {
              type: ["boolean", "string"],
              description: "Only characters, guns and effects, on a flat color: true (#FF00FF) or #RRGGBB",
            },
          },
        },
      },
      {
        name: "execute_code",
        description: "Run C# in the game: statements, and 'return expr;' or a trailing expression for the result. Locals do not persist between calls; use static members for that. Code running past 9s of CPU time is stopped at its next loop or call. Imports System, System.{Collections, Collections.Generic, IO, Linq, Reflection, Text}, UnityEngine, HarmonyLib, Unity_Inspector_Mod; other namespaces need a using or full name. Private and internal members and types are reachable. Math is the game's class: use System.Math or Mathf. string.Join takes a string[]: call .ToArray().",
        inputSchema: {
          type: "object",
          properties: {
            code: { type: "string" },
          },
          required: ["code"],
        },
      },
      {
        name: "modify_component",
        description: "Write a component's fields and properties, private and static included, on a GameObject by path or instanceId. 'success' is true when any member was written; read 'errors' for the rest.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string", description: "GameObject path" },
            instanceId: { type: "integer" },
            component: { type: "string", description: "Component type" },
            properties: {
              type: "object",
              minProperties: 1,
              description: "Values by member; keys may be dotted paths into nested members, e.g. 'gun.damage'",
            },
          },
          required: ["component", "properties"],
        },
      },
      {
        name: "teleport_player",
        description: "Move a player's bro to x, y in world units, zeroing its velocity.",
        inputSchema: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            z: { type: "number", description: "Ignored" },
            playerNum,
          },
          required: ["x", "y"],
        },
      },
      {
        name: "set_player_health",
        description: "Set a player's health; 0 or less kills the bro.",
        inputSchema: {
          type: "object",
          properties: {
            health: { type: "integer" },
            playerNum,
          },
          required: ["health"],
        },
      },
      {
        name: "spawn_entity",
        description: "Spawn a unit at a world position in the loaded level. `Baneling` is the theme's mosquito and `Screecher` its baneling; bros come from swap_bro.",
        inputSchema: {
          type: "object",
          properties: {
            type: {
              type: "string",
              description: "A RocketLib UnitType by enum or display name, or a villager or animal prefab name, ignoring case, spaces and punctuation; `Citizen` is the citizen a high-five needs",
            },
            x: { type: "number" },
            y: { type: "number" },
            xI: { type: "number", default: 0, description: "Initial x velocity" },
            yI: { type: "number", default: 0, description: "Initial y velocity, up positive" },
            ignoreSuppression: {
              type: "boolean",
              description: "Lift Utility Mod's disableEnemySpawn for this spawn",
            },
          },
          required: ["type", "x", "y"],
        },
      },
      {
        name: "trace_spawns",
        description: "Record the game's spawn calls: `start` traces `targets`, `read` returns records with `seq` above `since`, oldest first, `stop` ends the trace and clears them. Keeps 512 records per target. Any server reconnect, `restart_server`'s included, ends the trace.",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["start", "read", "stop"] },
            targets: {
              type: "array",
              items: {
                type: "string",
                enum: [
                  "MapController.SpawnMook_Networked",
                  "MapController.SpawnMook_Local",
                  "ProjectileController.SpawnProjectileOverNetwork",
                  "Map.PlaceDoodad",
                ],
              },
              description: "Default: all but Map.PlaceDoodad",
            },
            since: { type: "integer" },
          },
          required: ["action"],
        },
      },
      {
        name: "set_game_speed",
        description: "Set the game's time scale; a scene load or cutscene resets it to 1.",
        inputSchema: {
          type: "object",
          properties: {
            speed: { type: "number", description: "1 is normal" },
          },
          required: ["speed"],
        },
      },
      {
        name: "list_campaigns",
        description: "List the campaigns with their indices.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "go_to_level",
        description: "Load a campaign level and reply once it is in play or a cutscene holds it. A levelIndex past the campaign's end loads the Victory map.",
        inputSchema: {
          type: "object",
          properties: {
            campaignIndex: { type: "integer", description: "0-25" },
            levelIndex: { type: "integer", description: "0-based" },
          },
          required: ["campaignIndex", "levelIndex"],
        },
      },
      {
        name: "swap_bro",
        description: "Swap a player's bro for another at the same position, costing no life. Refused unless Swap Bros Mod is active.",
        inputSchema: {
          type: "object",
          properties: {
            broName: { type: "string", description: "As list_bros names it" },
            playerNum: slot,
            ignoreUnlocks: {
              type: "boolean",
              description: "Allow locked bros for this swap, including every installed custom bro, locked or disabled",
            },
            nextSpawn: {
              type: "boolean",
              description: "Set the bro the player spawns as next (on death, respawn or the next level) and leave the current one; not with ignoreUnlocks",
            },
          },
          required: ["broName"],
        },
      },
      {
        name: "list_bros",
        description: "List the bros swap_bro can use and each player's current bro; detail adds the full vanilla, Expendabros and unfinished rosters. Refused unless Swap Bros Mod is active.",
        inputSchema: {
          type: "object",
          properties: {
            playerNum: slot,
            detail: { type: "boolean" },
          },
        },
      },
      {
        name: "restart_level",
        description: "Restart the current level, clearing checkpoints and trigger state; replies once it is in play again or a cutscene holds it.",
        inputSchema: {
          type: "object",
          properties: {},
        },
      },
      {
        name: "simulate_input",
        description: "Press or hold input: exactly one of 'action', 'binding' (a mod key binding, '<mod id>/<binding name>'), 'sequence' (steps) or 'tracks' (2-8 sequences run at once). Only 'player''s controller reads it. Replies when the plan ends. A pause menu takes only its opener's input.",
        inputSchema: {
          type: "object",
          properties: {
            action: {
              type: "string",
              description: "up, down, left, right, fire, jump, special, highFive (interact: high-fives, melees, flips the first switch within 16 units across and 24 up or down; a teleport door in range, a live grenade within 20 units or a citizen within 32 units takes it first, and a held grenade or mook or a running special blocks it), gesture, sprint, start (pause), cancel (a controller's back) or escape (the keyboard's Escape key)",
            },
            binding: { type: "string" },
            sequence: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  action: { type: "string", description: "Omit for a pure pause" },
                  binding: { type: "string" },
                  duration: { type: "integer", description: "Ms held (default: 50)" },
                  wait: { type: "integer", description: "Ms paused after" },
                },
              },
            },
            tracks: { type: "array" },
            duration: { type: "integer", description: "Ms held per press (default: 50)" },
            count: { type: "integer" },
            interval: { type: "integer", description: "Ms between presses (default: 200)" },
            player: { type: "integer" },
          },
          required: [],
        },
      },
      {
        name: "list_test_scripts",
        description: "List the test scripts run_test_script runs by name, with each one's title, step count and arg names; detail adds descriptions, arg defaults and paths.",
        inputSchema: {
          type: "object",
          properties: {
            detail: { type: "boolean" },
          },
        },
      },
      {
        name: "wait_for_game",
        description: "Wait until the game answers and no scene load, the game's own startup loads included, is under way.",
        inputSchema: {
          type: "object",
          properties: {
            timeout: { type: "number", description: "Seconds (default: 60)" },
            interval: { type: "number", description: "Seconds between attempts (default: 3)" },
          },
        },
      },
      {
        name: "game_state",
        description: "Read the loaded level, game mode, players and the game this server is pointed at. Every level is the same Unity scene: campaignName and levelIndex name the level. detail adds " +
          (instances ? "the instance's folders, the log paths and the running instances." : "the log paths."),
        inputSchema: {
          type: "object",
          properties: {
            detail: { type: "boolean" },
          },
        },
      },
      {
        name: "read_log",
        description: "Read the game's log: Unity's player log, which carries the mod lines, else Unity Mod Manager's log.",
        inputSchema: {
          type: "object",
          properties: {
            lines: { type: "integer", minimum: 1, description: "Newest lines returned (default: 50; with onlyNew, all new ones, 20 on a baseline)" },
            filter: { type: "string", description: "Only lines containing this string, case-insensitive" },
            onlyNew: {
              type: "boolean",
              description: "Only the lines since the last onlyNew call; the first call, and one after the file changed, returns the file's last lines as a baseline",
            },
            reset: { type: "boolean", description: "With onlyNew: move the position to the end of the log" },
          },
        },
      },
      {
        name: "run_test_script",
        description: "Run a JSON test script of game tool calls. The reply lists each failed step with a short preview; resultsFile holds every step's full result.",
        inputSchema: {
          type: "object",
          properties: {
            script: { type: "string", description: "A list_test_scripts name or an absolute path" },
            args: { type: "object", description: "Values for the script's {{name}} placeholders" },
            clip: { type: "string", description: "Absolute folder for the record steps' files" },
          },
          required: ["script"],
        },
      },
      {
        name: "execute_script",
        description: "Compile and run a C# script file under execute_code's rules; list_scripts lists the library. Full classes, MonoBehaviours and Harmony patches work. An optional Main() runs it and Unload() cleans up. ScriptContext gives Harmony instances and logging.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string", description: "Library script name or absolute path to a .cs file" },
            args: { type: "object", description: "Passed to the script via ScriptContext.Args" },
            compileOnly: { type: "boolean", description: "Compile without running" },
          },
          required: ["path"],
        },
      },
      {
        name: "list_scripts",
        description: "List the C# script library execute_script runs by name, with each script's arg names; detail adds descriptions, tags, arg text and paths.",
        inputSchema: {
          type: "object",
          properties: {
            detail: { type: "boolean" },
          },
        },
      },
      {
        name: "unload_script",
        description: "Unload a loaded C# script: runs its Unload() and removes its Harmony patches and tracked GameObjects.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string", description: "As execute_script's path, or a loaded script's name" },
          },
          required: ["path"],
        },
      },
      {
        name: "capture_animations",
        description:
          "Sweep a bro's animation states with the game clock stopped, writing one PNG strip per state, " +
          "`capture.json` and `report.md` (each frame's sheet cell against the state list) into `out`; replies with a summary and the report's path.",
        inputSchema: {
          type: "object",
          properties: {
            out: { type: "string", description: "Absolute output directory" },
            gameOut: { type: "string", description: "out as the game's filesystem sees it, where that differs (Proton, WSL)" },
            bro: { type: "string", description: "Bro to swap to first, as list_bros names it" },
            level: { type: "string", description: "Level to load first, CAMPAIGN:LEVEL (e.g. 1:0)" },
            states: {
              type: ["array", "string"],
              items: { type: "string" },
              description: "State lists layered in order, later entries winning: the server's list names or absolute paths (default: base-states.json)",
            },
            settle: { type: "number", minimum: 0, description: "Seconds after the level's player spawns, at least 0.5 (default: 3)" },
            swapTimeout: { type: "number", minimum: 1, description: "Seconds for the swap (default: 15)" },
            timeout: { type: "number", minimum: 1, description: "Seconds per wait, and per state swept (default: 60)" },
            player: { type: "integer", minimum: 0, maximum: 3 },
            box: { type: "number", minimum: 1, maximum: 256, description: "Crop-box half-size in world units; cells are 2*box px (default: 24)" },
            includeLethal: { type: "boolean", description: "Also sweep states that pin the bro dead" },
            allowSideEffects: { type: "boolean", description: "Let animations fire real specials/attacks" },
            only: { type: "array", items: { type: "string" }, description: "Only these states, in list order" },
            backdrop: { type: ["boolean", "string"], description: "As take_screenshot's backdrop" },
          },
          required: ["out"],
        },
      },
      {
        name: "launch_game",
        description: "Launch Broforce, wait for it to answer with its startup scene loads done, and point this server at it" +
          (instances
            ? ": by default this session's own game instance (own profile, saves and port), with steam: true the user's game."
            : ".") +
          " A running game is pointed at, not relaunched, unless restart: true." + launchHelp,
        inputSchema: {
          type: "object",
          properties: {
            steam: { type: "boolean" },
            vanilla: {
              type: "boolean",
              description: "Launch without mods; the call returns once the game has started",
            },
            restart: { type: "boolean" },
            launchArgs: {
              type: "string",
              description: `Arguments appended to the launch, tokenized ${serverPlatform === 'win32' ? 'the Windows way' : 'with shell-style quoting'}` +
                (instances ? ": the instance launch by default, the user's game's with steam: true" : ""),
            },
            remote: {
              type: "object",
              properties: { host: { type: "string" }, port: { type: "integer" }, tokenFile: { type: "string" } },
              description: "Point at a game on another machine, launching nothing; tokenFile is a local copy of its token",
            },
          },
        },
      },
      {
        name: "stop_game",
        description: "Stop the game this server is pointed at, and nothing else.",
        inputSchema: {
          type: "object",
          properties: {
            remove: instances
              ? { type: "boolean", description: "After stopping, delete this session's instance, its saves included, so the next launch starts it fresh" }
              : { type: "boolean" },
          },
        },
      },
  ];
}

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await buildToolList() }));

const POLL_DEFAULT_TIMEOUT_MS = 60000;
const POLL_DEFAULT_INTERVAL_MS = 3000;
const POLL_MIN_INTERVAL_MS = 250;
const POLL_PING_TIMEOUT_MS = 6000;
const POLL_PING_FLOOR_MS = 2000;
// The game's own startup scenes (Startup, the intros, a mod's go-to-level load through LoadingScreen) each load the next, destroying every object not marked DontDestroyOnLoad
const SCENE_LOAD_PENDING_CODE = `var scene = UnityEngine.SceneManagement.SceneManager.GetActiveScene().name;
if (global::Utility.SceneLoader.IsSceneLoading) return "a scene load is under way (scene " + scene + ")";
switch (scene) { case "Startup": case "Intro": case "24BitIntro": case "LoadingScreen": return "the game is still on its " + scene + " scene"; }
return null;`;
// The mod writes a new token each time its server starts, so a token's digest names one run of that server
const settledGames = new Set();
const SETTLE_FREE_TOOLS = new Set(['ping', 'game_state', 'read_log', 'wait_for_game', 'launch_game']);
const settleGates = new AsyncLocalStorage();
unityClient.beforeSend = () => {
  const gate = settleGates.getStore();
  if (!gate || gate.done) return null;
  gate.done = true;
  return (async () => {
    try {
      await unityClient.connect();
    } catch {
      return;
    }
    if (unityClient.tokenDigest === null || settledGames.has(unityClient.tokenDigest)) return;
    const started = Date.now();
    const unsettled = (pending) => new Error(`The game's scene loads had not settled after ${((Date.now() - started) / 1000).toFixed(1)}s, so nothing was sent: ${pending}`);
    let pending = null;
    for (;;) {
      const left = launchTiming.settleWaitMs - (Date.now() - started);
      if (pending !== null && left < POLL_MIN_INTERVAL_MS) throw unsettled(pending);
      try {
        const read = await unityClient.sendCommand("execute_code", { code: SCENE_LOAD_PENDING_CODE }, POLL_PING_TIMEOUT_MS, { budgetMs: left });
        pending = read?.success === false ? String(read.error ?? "the read of the game's scene loads failed")
          : typeof read?.result === "string" ? read.result : null;
      } catch (err) {
        throwIfCanceled(gate.signal, "The wait for the game's scene loads");
        if (err.code !== COMMAND_TIMEOUT) return;
        pending = err.message;
      }
      const game = unityClient.tokenDigest;
      if (game === null) return;
      if (pending === null || settledGames.has(game)) {
        settledGames.add(game);
        return;
      }
      console.error(`Waiting for the game's scene loads: ${pending}`);
      const waited = Date.now() - started;
      if (waited >= launchTiming.settleWaitMs) throw unsettled(pending);
      await pause(Math.min(POLL_MIN_INTERVAL_MS, launchTiming.settleWaitMs - waited), gate.signal);
      throwIfCanceled(gate.signal, "The wait for the game's scene loads");
    }
  })().then(() => {
    if (gate.name !== 'capture_animations') refuseDuringSweep(gate.name, gate.args);
  });
};

function pollBudgetMs(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// A NaN budget makes every deadline comparison false and the poll run forever
export function resolvePollBudget(timeoutMs, intervalMs) {
  return {
    budgetMs: pollBudgetMs(timeoutMs, POLL_DEFAULT_TIMEOUT_MS),
    intervalMs: Math.max(POLL_MIN_INTERVAL_MS, pollBudgetMs(intervalMs, POLL_DEFAULT_INTERVAL_MS)),
  };
}

// Refuses a launch that would leave two games on one instance; the launcher makes the same check.
// A listener on the instance's port is nobody's business here: the launcher reallocates a port
// whose listener is not this instance's own game.
export async function instanceLaunchRefusal(config = activeConfig(), { reader, fileSystem } = {}) {
  if (await readEndpointRecord(config)) return null;
  const pid = await readValidatedPidfile(config, { reader, fileSystem, prune: true });
  if (pid === null) return null;
  const relaunch = relaunchAdvice(await lastLaunch(targetOf(config)));
  return `Instance ${config.id} has a game running (pid ${pid}) that is not answering the inspector. ` +
    `Its mod may have failed to load. Use ${relaunch} to stop and relaunch it.`;
}

// The launch command runs to completion and only its exit status carries a refusal the poll cannot see
export function launcherExitWatcher(child) {
  const watcher = { reason: null, exited: null, gameSeen: false };
  let onFailure;
  // A clean exit leaves this pending on purpose: resolving it would make the poll race itself
  watcher.failure = new Promise((resolve) => { onFailure = resolve; });
  watcher.exit = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      if (signal) watcher.reason = `was killed by ${signal}`;
      else if (code !== 0) watcher.reason = `exited with status ${code}`;
      watcher.exited = { code, signal };
      watcher.exitedAt = Date.now();
      if (watcher.reason) onFailure();
      resolve({ code, signal });
    });
  });
  return watcher;
}

// spawn() only reports an unrunnable command after the fact, which for a restart is too late
export async function commandIsRunnable(command, platform = process.platform) {
  // Windows has no execute bit and resolves through PATHEXT, so the pre-flight would only guess
  if (platform === 'win32') {
    if (!path.win32.isAbsolute(command)) return true;
    return fs.stat(command).then((stat) => stat.isFile(), () => false);
  }

  const looksLikePath = command.includes('/') || command.includes(path.sep) || command.startsWith('.');
  const candidates = looksLikePath
    ? [path.resolve(command)]
    : (process.env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, command));

  for (const candidate of candidates) {
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isFile()) continue;
      await fs.access(candidate, fs.constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

async function fileSize(file) {
  return fs.stat(file).then((stat) => stat.size, () => null);
}

function partialMarkerLength(bytes, marker) {
  for (let length = Math.min(bytes.length, marker.length - 1); length > 0; length--) {
    if (bytes.subarray(bytes.length - length).equals(marker.subarray(0, length))) return length;
  }
  return 0;
}

async function scanForMarker(file, marker, from) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, from - (marker.length - 1));
    const buffer = Buffer.alloc(Math.max(0, size - start));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const read = buffer.subarray(0, bytesRead);
    const at = read.indexOf(marker);
    return { at: at === -1 ? -1 : start + at, size: start + bytesRead, partial: partialMarkerLength(read, marker) };
  } catch {
    return { at: -1, size: from, partial: 0 };
  } finally {
    await handle?.close();
  }
}

async function outputBeforeMarker(file, marker, drainEnded, deadline, signal) {
  let scanned = 0;
  let ended = false;
  for (;;) {
    const { at, size, partial } = await scanForMarker(file, marker, scanned);
    if (at !== -1) return { end: at, cut: false };
    scanned = size;
    if (ended || signal?.aborted || size >= LAUNCH_OUTPUT_LIMIT_BYTES || Date.now() >= deadline) {
      return { end: size - partial, cut: size >= LAUNCH_OUTPUT_LIMIT_BYTES };
    }
    ended = await within(drainEnded, Math.max(0, Math.min(LAUNCH_OUTPUT_POLL_MS, deadline - Date.now())), signal, false);
  }
}

async function retryMark(handOff, marker, drainEnded, deadline, signal) {
  for (;;) {
    const ended = await within(drainEnded, Math.max(0, Math.min(LAUNCH_OUTPUT_POLL_MS, deadline - Date.now())), signal, false);
    if (ended || signal?.aborted || Date.now() >= deadline || handOff.mark(marker)) break;
  }
  handOff.close();
}

export function collectLaunchOutput(child, file, signal = null) {
  const handOff = child.stderrHandOff;
  if (!handOff) return null;
  const { drain } = handOff;
  const drainEnded = drain.exitCode !== null || drain.signalCode !== null
    ? Promise.resolve(true)
    : new Promise((resolve) => drain.once('exit', () => resolve(true)));
  let open = true;
  const close = () => {
    open = false;
    signal?.removeEventListener('abort', close);
    handOff.close();
  };
  if (signal?.aborted) close();
  else signal?.addEventListener('abort', close, { once: true });
  const box = { file, atExit: null };
  child.once('exit', () => {
    if (!open) return;
    open = false;
    signal?.removeEventListener('abort', close);
    const marker = Buffer.from(`\n${LAUNCH_OUTPUT_MARK}${randomBytes(16).toString('hex')}\n`);
    const deadline = Date.now() + launchTiming.launchOutputMs;
    if (!handOff.mark(marker)) retryMark(handOff, marker, drainEnded, deadline, signal);
    box.atExit = outputBeforeMarker(file, marker, drainEnded, deadline, signal);
  });
  return box;
}

async function launchOutputText({ file, atExit }) {
  let end, cut;
  if (atExit) ({ end, cut } = await atExit);
  else {
    end = (await fileSize(file)) ?? 0;
    cut = end >= LAUNCH_OUTPUT_LIMIT_BYTES;
  }
  if (end === 0) return null;
  const start = Math.max(0, end - LAUNCH_STDERR_LIMIT_BYTES);
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const buffer = Buffer.alloc(end - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return { text: start === 0 ? text : text.slice(text.indexOf('\n') + 1), cut };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

export function stderrTail(text) {
  const lines = String(text ?? '').split('\n').map(line => line.trimEnd()).filter(Boolean);
  return lines.length > 0 ? lines.slice(-LAUNCH_LOG_TAIL_LINES).join('\n') : null;
}

async function launchOutputQuote(config, stderr) {
  const output = stderr?.file ? await launchOutputText(stderr) : null;
  const lines = stderrTail(config.isAgentInstance ? output?.text.replace(LAUNCH_SEQ_TOKEN, '') : output?.text);
  if (!lines) return '';
  const kept = output.cut ? ` (only its first ${LAUNCH_OUTPUT_LIMIT_BYTES / (1024 * 1024)} MiB was kept)` : '';
  return `\n\nLast lines of the ${config.isAgentInstance ? "launcher's output" : "launch command's error output"}${kept}:\n${lines}`;
}

// The launch log first, since it is the launcher's own account. It has to be this launch's: a log
// left by an earlier run explains nothing about this one
export async function launchFailureTail(config, stderr, logMark = null) {
  const log = await launchLogTail(config, logMark);
  return (log ? `\n\nLast lines of ${config.launchLog}:\n${log}` : '') + (await launchOutputQuote(config, stderr));
}

export async function readFileTail(file, maxBytes, from = 0) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(from, size - maxBytes);
    const buffer = Buffer.alloc(Math.max(0, size - start));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return start === from ? text : text.slice(text.indexOf('\n') + 1);
  } finally {
    await handle.close();
  }
}

// An early refusal leaves earlier launches' lines in launch.log, so only what follows the spawn's mark is this launch's
export async function launchLogTail(config = activeConfig(), logMark = null) {
  if (!config.isAgentInstance) return null;
  const from = logMark ? await markedStart(logMark) : 0;
  if (from === null) return null;
  let text;
  try {
    text = await readFileTail(config.launchLog, LAUNCH_LOG_TAIL_BYTES, from);
  } catch {
    return null;
  }
  const lines = text.split('\n').filter(line => LAUNCH_LOG_LINE_RE.test(line)).slice(-LAUNCH_LOG_TAIL_LINES);
  return lines.length > 0 ? lines.join('\n') : null;
}

export async function gameStdoutTail(config, sinceMs) {
  if (!config.isAgentInstance) return null;
  const writtenAt = await fileMtimeMs(config.launchLog);
  if (writtenAt === null || writtenAt < sinceMs) return null;
  const lines = [];
  let scanned = 0;
  for await (const line of linesBackward(config.launchLog, { maxLineBytes: 1000 })) {
    if (line.text.trim() && !LAUNCH_LOG_LINE_RE.test(line.text)) lines.unshift(line.text);
    if (lines.length >= LAUNCH_LOG_TAIL_LINES || ++scanned >= 2000) break;
  }
  return lines.length > 0 ? { path: config.launchLog, lines } : null;
}

let resolveLaunch = resolveLaunchCommand;

export function setLaunchResolver(resolver = resolveLaunchCommand) {
  resolveLaunch = resolver;
}

export function vanillaTookEffect(launch) {
  return launch?.vanilla === true;
}

function carriedByLaunch(launch, requested, launchArgs) {
  const ignored = new Set(launch.ignoredArgs ?? []);
  const argsTookEffect = requested.extraArgs.some((arg) => !ignored.has(arg));
  return { launchArgs: argsTookEffect ? launchArgs : null, vanilla: vanillaTookEffect(launch) };
}

async function repeatRefusal(target, args, requested) {
  const last = await lastLaunch(target);
  if (last === null) return null;
  const dropsArgs = args.launchArgs === undefined && last.launchArgs !== null;
  const dropsVanilla = args.vanilla === undefined && !requested.vanilla && last.vanilla;
  if (!dropsArgs && !dropsVanilla) return null;
  const carried = [
    ...(last.launchArgs !== null ? [`launchArgs: ${JSON.stringify(last.launchArgs)}`] : []),
    ...(last.vanilla ? ['vanilla: true'] : []),
  ];
  const missing = [...(dropsArgs ? ['launchArgs'] : []), ...(dropsVanilla ? ['vanilla'] : [])];
  const without = [...(dropsArgs ? ['launchArgs: ""'] : []), ...(dropsVanilla ? ['vanilla: false'] : [])];
  return `Nothing was launched or stopped: this session's last launch of ${targetDescription(target)} carried ` +
    `${carried.join(' and ')}, and this call gives no ${missing.join(' or ')}. Pass ${carried.join(', ')} to launch ` +
    `it the same way, or ${without.join(' and ')} to launch ${dropsVanilla ? (dropsArgs ? 'with neither' : 'with mods') : 'without them'}.`;
}

// The launch command's own exit is the instance's verdict: the port it allocated is only readable
// once it has finished, and its exit 75 is the cap refusal
async function waitForLauncherExit(watcher, deadline, signal = null) {
  const exited = await within(watcher.exit, Math.max(0, deadline - Date.now()), signal, null);
  throwIfCanceled(signal, 'launch_game');
  return exited;
}

export async function pollUntilResponsive(timeoutMs, intervalMs, watcher = null, { launchedPort = null, launchedPortUntil = Infinity, signal = null, pendingLaunch = null, settled = false } = {}) {
  const { budgetMs: budget, intervalMs: interval } = resolvePollBudget(timeoutMs, intervalMs);

  const startTime = Date.now();
  const plainDeadline = startTime + budget;
  let deadline = plainDeadline;
  const ceiling = pendingLaunch ? startTime + Math.max(budget, pendingLaunch.ceilingMs) : plainDeadline;
  let pending = false;
  let toldPending = false;
  const secondsSoFar = () => Number(((Date.now() - startTime) / 1000).toFixed(1));

  let attempts = 0;
  let lastError = null;
  let lastStage = null;
  let lastTimedOut = false;
  let lastPort = null;
  let answeredAfterFailure = false;

  for (;;) {
    throwIfCanceled(signal, 'The wait for the game');
    attempts++;
    try {
      // The instance's port is re-resolved every attempt: a game that comes up mid-wait is what
      // makes its recorded port ours, and one attempt's answer does not settle the next
      lastPort = await pointClientAtTarget();
      if (lastPort === null && launchedPort !== null && Date.now() < launchedPortUntil) {
        pointClient(launchedPort, activeConfig());
        lastPort = launchedPort;
      }
      if (lastPort === null) {
        lastStage = "port";
        throw new Error(noPortMessage(activeConfig()));
      }
      lastStage = "connect";
      await unityClient.connect();
      lastStage = "ping";
      const attemptEnd = Math.max(deadline, Date.now() + POLL_PING_FLOOR_MS);
      const pong = await unityClient.sendCommand("ping", {}, POLL_PING_TIMEOUT_MS, { budgetMs: attemptEnd - Date.now() });
      if (pong?.mainThreadAnswered === false) {
        lastStage = "main-thread";
        throw new Error("The game's main thread did not answer the ping's round trip");
      }
      if (watcher?.reason) {
        answeredAfterFailure = true;
        break;
      }
      if (settled) {
        lastStage = "settle";
        const left = attemptEnd - Date.now();
        if (left <= 0) throw new Error("the wait ran out before the game's scene loads could be read");
        const read = await unityClient.sendCommand("execute_code", { code: SCENE_LOAD_PENDING_CODE }, POLL_PING_TIMEOUT_MS, { budgetMs: left });
        if (read?.success === false) throw new Error(String(read.error ?? "the read of the game's scene loads failed"));
        if (typeof read?.result === "string") throw new Error(read.result);
        if (unityClient.tokenDigest !== null) settledGames.add(unityClient.tokenDigest);
      }
      const elapsed = secondsSoFar();
      return {
        success: true,
        state: "ready",
        message: `Game is ready (${attempts} attempts, ${elapsed}s)`,
        lastError: null,
        attempts,
        elapsed,
      };
    } catch (err) {
      throwIfCanceled(signal, 'The wait for the game');
      lastError = err.message;
      console.error(`Attempt ${attempts}: ${err.message}`);
      if (isHandshakeRefusal(err) && err.refusal === 'token' && activeConfig().placed?.host) {
        lastStage = "token";
      } else if (isHandshakeRefusal(err)) {
        const elapsed = secondsSoFar();
        return { success: false, state: "handshake-refused", message: err.message, lastError, attempts, elapsed };
      } else if (err.stage === "handshake") {
        lastStage = "handshake";
        lastTimedOut = err.code === HANDSHAKE_TIMEOUT;
      } else if (lastStage === "ping") {
        lastTimedOut = err.code === COMMAND_TIMEOUT;
      }
    }

    if (watcher?.reason) break;

    if (pendingLaunch) {
      pending = await pendingLaunch.isPending();
      if (pending) deadline = Math.max(deadline, Math.min(Date.now() + budget, ceiling));
      if (pending && !toldPending && Date.now() >= plainDeadline) {
        toldPending = true;
        console.error(`The launch command is still running with no game yet after ${secondsSoFar()}s; ` +
          `waiting for it up to ${(ceiling - startTime) / 1000}s from the start of the wait`);
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await within(watcher?.failure ?? new Promise(() => {}), Math.min(lastStage === "settle" ? POLL_MIN_INTERVAL_MS : interval, remaining), signal);
    throwIfCanceled(signal, 'The wait for the game');
    if (watcher?.reason) break;
    if (Date.now() >= deadline && !(pending && Date.now() < ceiling)) break;
  }

  if (watcher?.reason) {
    const elapsed = secondsSoFar();
    return {
      success: false,
      state: "launcher-failed",
      message: `The launcher ${watcher.reason} after ${elapsed}s (${attempts} attempts)` +
        (answeredAfterFailure ? `, though port ${lastPort} answered` : ' without leaving a game that answers'),
      lastError,
      attempts,
      elapsed,
      answeredPort: answeredAfterFailure ? lastPort : null,
    };
  }

  const running = await isGameRunning(activeConfig());
  const elapsed = secondsSoFar();
  const tail = `after ${elapsed}s (${attempts} attempts)`;
  const answeredStage = lastStage === "ping" || lastStage === "handshake";
  const unanswered = lastStage === "handshake" ? "the connection handshake" : "ping";
  const portLabel = lastPort === null ? 'the inspector port' : `port ${lastPort}`;
  const PortLabel = portLabel.charAt(0).toUpperCase() + portLabel.slice(1);
  let state;
  let message;

  if (lastStage === "port") {
    return {
      success: false,
      state: "no-port",
      message: `${noPortMessage(activeConfig())} (${attempts} attempts, ${elapsed}s)`,
      lastError,
      attempts,
      elapsed,
    };
  }

  if (lastStage === "token") {
    return {
      success: false,
      state: "handshake-refused",
      message: `${asSentence(lastError)} The token was still refused ${tail}.`,
      lastError,
      attempts,
      elapsed,
    };
  }

  if (lastStage === "settle") {
    return {
      success: false,
      state: "unsettled",
      message: `The game answers, but its scene loads had not settled ${tail}: ${lastError}`,
      lastError,
      attempts,
      elapsed,
    };
  }

  if (lastStage === "main-thread") {
    return {
      success: false,
      state: "main-thread-hung",
      message: `${PortLabel} answers, but the game's main thread is not running frames ${tail} — a script or the ` +
        `game itself is stuck, or the game is still starting: ${lastError}`,
      lastError,
      attempts,
      elapsed,
    };
  }

  if (answeredStage && lastTimedOut) {
    state = "connected-unresponsive";
    message = `${PortLabel} accepts connections but ${unanswered} got no reply ${tail} — the mod may be starting or the main thread stalled`;
    if (running === false) {
      message += ` (no Broforce process is detected, so whatever holds that port may not be the game)`;
    }
  } else if (running === false) {
    state = "no-process";
    message = answeredStage
      ? `The connection dropped and no Broforce process is running ${tail} — the game likely died: ${lastError}`
      : `No Broforce process is running ${tail} — use launch_game to start it`;
  } else if (answeredStage) {
    state = "connection-dropped";
    message = `${PortLabel} accepted a connection that was then closed ${tail}: ${lastError}`;
  } else if (placedConnectionHold(activeConfig())) {
    state = running === true ? "connection-refused" : "unknown";
    message = `Could not connect to ${portLabel} ${tail}: ${placedConnectionHold(activeConfig())}.`;
  } else if (running === null && activeConfig().remote) {
    state = "unknown";
    message = `Could not reach ${targetDescription()} ${tail}: ${lastError}`;
  } else if (running === null) {
    state = "unknown";
    message = `Could not connect to ${portLabel} ${tail}, and process detection is unavailable, so it is unknown whether the game is running.` +
      unityClient.reachHint();
  } else {
    state = "connection-refused";
    message = `The game process is running but nothing accepted a connection on ${portLabel} ${tail} — the mod's TCP server may be stopped or on another port`;
  }

  return { success: false, state, message, lastError, attempts, elapsed };
}

// Handle tool calls
const TARGET_FREE_TOOLS = new Set(['list_scripts', 'list_test_scripts']);

const asSentence = (text) => (/[.!?]$/.test(String(text).trim()) ? String(text).trim() : `${String(text).trim()}.`);

// A capture sweep holds the game for its whole length, the sentinel wait included, during which
// nothing is on the socket at all. The record is what makes it visible: it is set before the sweep
// starts and cleared in a finally, so a sweep that throws releases it on the way out.
let activeSweep = null;
const activeTestScripts = new Set();
let launchesRunning = 0;

const SWEEP_SAFE_TOOLS = new Set([
  'stop_game', 'ping', 'game_state', 'read_log', 'list_scripts', 'list_test_scripts', 'list_campaigns',
  'list_gameobjects', 'inspect_gameobject', 'inspect_component', 'query_gameobjects', 'inspect_player',
  'list_enemies', 'list_bros',
]);

function sweepRefusal(action) {
  const left = Math.max(0, Math.round((activeSweep.deadline - Date.now()) / 1000));
  return new Error(
    `Cannot ${action} while a capture_animations sweep into ${activeSweep.out} is running on the ` +
    `${activeTarget()} target — it holds the game clock at zero and the bro pinned, and anything that changes ` +
    `the game would land in its strips (about ${left}s of its budget left, more while it makes progress). ` +
    `Wait for it to finish${activeConfig().remote ? '' : ', or use stop_game to end it early'}.`
  );
}

function refuseDuringSweep(name, args) {
  if (!activeSweep || SWEEP_SAFE_TOOLS.has(name)) return;
  if (name === 'take_screenshot' && (args.highlight === undefined || args.highlight === null)) return;
  throw sweepRefusal(name === 'capture_animations' ? 'start an animation capture sweep' : `run ${name}`);
}

// Dropping the socket under a command in flight would answer it from whatever answers next
function refuseWhileInFlight(action) {
  if (activeSweep) throw sweepRefusal(action);

  const inFlight = unityClient.inFlightCommands();
  if (inFlight.length === 0) return;
  throw new Error(
    `Cannot ${action} while ${inFlight.join(', ')} is still in flight on the ${activeTarget()} target — ` +
    `it may disconnect the client. Wait for it to finish and try again.`
  );
}

async function confirmGameStarted(config, { budgetMs = launchTiming.startConfirmMs, watcher = null, signal = null } = {}) {
  const deadline = Date.now() + budgetMs;
  let upSince = null;
  let answered = false;
  for (;;) {
    if (watcher?.reason) return 'failed';
    invalidateGameProcessScan();
    const running = await isGameRunning(config);
    if (running === true) {
      answered = true;
      upSince ??= Date.now();
      if (Date.now() - upSince >= launchTiming.startStableMs) return 'running';
    } else if (running === false) {
      answered = true;
      upSince = null;
    }
    if (Date.now() >= deadline) return upSince !== null ? 'running' : answered ? 'gone' : 'unknown';
    await pause(Math.min(launchTiming.startPollMs, Math.max(0, deadline - Date.now())), signal);
    throwIfCanceled(signal, 'launch_game');
  }
}

const REMOTE_KEYS = ['host', 'port', 'tokenFile'];

function parseRemote(args) {
  const remote = args.remote;
  const refuse = (why) => new Error(`launch_game's remote ${why}. Nothing was changed.`);
  if (typeof remote !== 'object' || remote === null || Array.isArray(remote)) throw refuse('must be an object');
  const stray = Object.keys(remote).filter((key) => !REMOTE_KEYS.includes(key));
  if (stray.length > 0) {
    throw refuse(`has no key${stray.length > 1 ? 's' : ''} ${stray.map((key) => `"${key}"`).join(', ')}; it takes host, port and tokenFile`);
  }
  const missing = REMOTE_KEYS.filter((key) => remote[key] === undefined || remote[key] === null);
  if (missing.length > 0) throw refuse(`needs ${missing.join(', ')}`);

  const { address, problem } = parseRemoteAddress(remote);
  if (problem) throw refuse(problem);

  const flags = ['steam', 'vanilla', 'restart'].filter((flag) => args[flag] === true);
  if (String(args.launchArgs ?? '').trim()) flags.push('launchArgs');
  if (flags.length > 0) {
    throw new Error(
      `launch_game's remote launches nothing, so it takes no ${flags.join(', ')}: this server starts and stops ` +
      `nothing on the remote game's machine. Nothing was changed.`
    );
  }
  return address;
}

async function pingRemote(signal) {
  const poll = await pollUntilResponsive(0, POLL_DEFAULT_INTERVAL_MS, null, { signal });
  const where = targetDescription();
  return poll.success
    ? { success: true, state: poll.state, message: `This server now points at ${where}, which answered. Nothing was launched.` }
    : {
        success: false,
        state: poll.state,
        message: `This server now points at ${where}, which did not answer, and nothing was launched: ${poll.message}`,
        lastError: poll.lastError,
      };
}

async function declareRemote(args, signal) {
  const remote = parseRemote(args);
  await resolveTarget();
  refuseWhileInFlight('launch');
  refuseWhileBound('remote', `the remote game at ${remoteEndpoint(remote)}`);
  const previousTarget = reportedTarget();
  boundCalls.push('launch_game');
  try {
    declaredRemote = {
      id: null, isAgentInstance: false, instancesRoot: null, stageRoot: null, root: null, reason: null,
      declared: true, remote,
    };
    unityClient.disconnect('launch_game declared a remote game before this command was answered');
    await setTarget('remote');
    const note = await switchedAwayNote(previousTarget, 'remote');
    return {
      ...(await pingRemote(signal)),
      target: reportedTarget(),
      remote: { ...remote },
      ...(note ? { targetNote: note } : {}),
    };
  } finally {
    boundCalls.splice(boundCalls.indexOf('launch_game'), 1);
  }
}

async function switchedAwayNote(previousTarget, nextTarget) {
  if (previousTarget === null || nextTarget === previousTarget) return null;
  if (previousTarget === 'remote') {
    return `${capitalized(targetDescription('remote'))} was left as it was: switching targets touches nothing on its machine.`;
  }
  if ((await isGameRunning(configOf(previousTarget))) !== true) return null;
  return `${capitalized(targetDescription(previousTarget))} is still running — switching targets left it alone. ` +
    `Switch back and use stop_game to stop it.`;
}

async function launchGame(args, signal, order) {
  if (args.steam && ownInstanceMode()) {
    throw new Error(
      `launch_game's steam: true is refused: this server serves only its own game instance, which ${INSTANCE_ID_ENV} ` +
      `names, never the user's game. Nothing was launched or changed.`
    );
  }
  if (args.remote !== undefined) return declareRemote(args, signal);
  // The probe and the root settle what this session has before the target moves anywhere
  await resolveTarget();
  const launcher = await readLauncher();
  const hasInstance = await instanceTargetReady(launcher);
  if (!hasInstance && ownInstanceMode()) {
    const { reason, absent } = await ownInstanceAbsence(launcher);
    throw new Error(`Nothing was launched. ${pendingRefusal(reason, absent)}`);
  }
  if (!hasInstance && !args.steam) {
    const pending = await targetPendingReason(launcher);
    if (pending !== null) throw new Error(`Nothing was launched. ${pendingRefusal(pending, false)}`);
  }
  const nextTarget = args.steam || !hasInstance ? 'steam' : 'instance';
  if (nextTarget !== 'instance') return launchResolved({ args, signal, launcher, hasInstance, nextTarget, stopper: null });
  const stopper = instanceLaunchStopper(order);
  try {
    return await launchResolved({ args, signal, launcher, hasInstance, nextTarget, stopper });
  } finally {
    instanceLaunchStops.delete(stopper);
  }
}

async function launchResolved({ args, signal, launcher, hasInstance, nextTarget, stopper }) {
  const previousTarget = reportedTarget();
  const config = nextTarget === 'instance' ? sessionInstance() : userGame();
  // A launch that meant to start this session's instance and could not has to say why, in the
  // same words game_state gives for it
  const instanceReason = !args.steam && !hasInstance ? (await instanceField(launcher)).instanceReason : null;
  if (nextTarget === 'steam') refuseUserGameUnderWsl('launch_game');

  refuseWhileInFlight('launch');
  if (nextTarget !== previousTarget) refuseWhileBound(nextTarget);

  let switchNote = null;
  const withTargetNotes = (payload) => ({
    ...payload,
    ...(reportedTarget() === 'instance' ? placedRemoteField(sessionInstance()) : {}),
    target: reportedTarget(),
    ...(switchNote ? { targetNote: switchNote } : {}),
    ...(instanceReason ? { instanceReason } : {}),
  });

  if (config.remote) {
    const flags = ['vanilla', 'restart'].filter((flag) => args[flag] === true);
    if (String(args.launchArgs ?? '').trim()) flags.push('launchArgs');
    if (flags.length > 0) {
      throw new Error(
        `launch_game takes no ${flags.join(', ')} here: ${userGameOutOfReach(config)}, so this server starts and ` +
        `stops nothing there. Call launch_game without ${flags.length > 1 ? 'them' : 'it'} to point at it.`
      );
    }
    switchNote = await switchedAwayNote(previousTarget, nextTarget);
    refuseWhileInFlight('launch');
    if (nextTarget !== reportedTarget()) refuseWhileBound(nextTarget);
    boundCalls.push('launch_game');
    try {
      await setTarget(nextTarget);
      return withTargetNotes(await pingRemote(signal));
    } finally {
      boundCalls.splice(boundCalls.indexOf('launch_game'), 1);
    }
  }

  // The user's game is every Broforce process this server cannot place in an instance, so with
  // the launcher's instances unaccounted for it cannot say whether that game is running at
  // all — a stranger's would read as the user's, broken
  const unplaceable = await unplaceableInstancesReason(nextTarget, launcher);
  if (unplaceable !== null) {
    return withTargetNotes({
      success: false,
      state: "root-unknown",
      message: asSentence(
        `Nothing was launched: ${unplaceable}, so this server cannot tell whether ` +
        `${targetDescription(nextTarget)} is running`
      ),
    });
  }

  let requested;
  try {
    requested = composeExtraLaunchArgs(args);
  } catch (err) {
    throw new Error(`Invalid launchArgs: ${err.message}`);
  }

  // Resolving first, so a restart that cannot relaunch has not already stopped the game
  let launch;
  try {
    launch = await resolveLaunch(requested, process.env, process.platform, config);
  } catch (err) {
    if (err.code === LAUNCH_REFUSED) throw err;
    throw new Error(
      `${asSentence(err.message)} BROFORCE_LAUNCH_CMD should hold the command that starts Broforce on this machine.`
    );
  }
  const vanilla = vanillaTookEffect(launch);

  if (args.restart && !(await commandIsRunnable(launch.command))) {
    throw new Error(
      `Cannot run \`${launch.command}\`, so nothing was stopped: ` +
      `point ${config.isAgentInstance ? 'the configured launcher' : 'BROFORCE_LAUNCH_CMD'} at an executable ` +
      `that launches ${targetDescription(nextTarget)}.`
    );
  }

  switchNote = await switchedAwayNote(previousTarget, nextTarget);

  refuseWhileInFlight('launch');
  if (nextTarget !== reportedTarget()) refuseWhileBound(nextTarget);
  const beforeSwitch = snapshotTarget();
  boundCalls.push('launch_game');
  let release = () => {};
  const releaseInstance = () => {
    if (stopper) instanceLaunchStops.delete(stopper);
    release();
  };
  try {
    await setTarget(nextTarget);
    if (config.isAgentInstance) release = await acquireInstanceOp();
    return await launchOnTarget({ args, signal, launcher, config, nextTarget, hasInstance, launch, requested, vanilla, withTargetNotes, beforeSwitch, releaseInstance, stopped: stopper?.signal ?? null });
  } finally {
    await withdrawWrapperArgs(launch.prepare);
    releaseInstance();
    await launchRecordsWritten();
    boundCalls.splice(boundCalls.indexOf('launch_game'), 1);
  }
}

async function withdrawnArgsNote(launch) {
  if (!(await withdrawWrapperArgs(launch.prepare))) return '';
  return ` Steam had not handed the game the ${launch.vanilla ? 'vanilla' : 'modded'} launch arguments, so they were ` +
    `withdrawn from ${launch.prepare.wrapperArgs.file} and a game Steam is still starting comes up without them. Launch again.`;
}

function likelyCauses(launch, state) {
  const { missingGame, confirmation, launchOptions } = launch.startCauses ?? {};
  const named = (state === 'no-process' ? [missingGame, confirmation, launchOptions] : state === 'connection-refused' ? [launchOptions] : []).filter(Boolean);
  return named.length > 0 ? ` Likely causes: ${named.join('; ')}.` : '';
}

function launchEndedByStop({ config, launch, withTargetNotes, note = null, spawnedFirst = null, capRefusals = null }) {
  const waited = spawnedFirst === null ? null : ((Date.now() - spawnedFirst) / 1000).toFixed(1);
  const refused = capRefusals === 1 ? 'its one launch' : `each of its ${capRefusals} launches`;
  return withTargetNotes({
    success: false,
    launchCommand: launch.display,
    state: "stopped",
    message: spawnedFirst === null
      ? `A stop_game of instance ${config.id} arrived before \`${launch.display}\` was run, so nothing was launched.`
      : capRefusals !== null
        ? `A stop_game of instance ${config.id} ended this launch's wait between relaunches of \`${launch.display}\` at the ` +
          `configured launcher's instance cap after ${waited}s, the launcher having refused ${refused}. No launch command ` +
          `was left running.`
        : `A stop_game of instance ${config.id} ended this launch's wait for \`${launch.display}\` after ${waited}s. ` +
          `The launch command was left running, for the configured launcher's stop, which runs next, to end.`,
    ...(note ? { note } : {}),
  });
}

async function launchOnTarget({ args, signal, launcher, config, nextTarget, hasInstance, launch, requested, vanilla, withTargetNotes: targetNotes, beforeSwitch, releaseInstance, stopped }) {
  let launcherStderr = null;
  let spawned = 0;
  const withTargetNotes = async (payload) => {
    if (config.isAgentInstance && spawned > 0) {
      const output = launcherStderr?.atExit ? await launchOutputText(launcherStderr) : null;
      const seq = Number([...(output?.text ?? '').matchAll(LAUNCH_SEQ_TOKEN)].at(-1)?.[1]);
      payload = { ...payload, instance: { id: config.id, ...payload.instance, seq: Number.isSafeInteger(seq) ? seq : null } };
    }
    return targetNotes(payload);
  };
  if (stopped?.aborted) {
    throwIfCanceled(signal, 'launch_game');
    return launchEndedByStop({ config, launch, withTargetNotes });
  }
  // On an instance the cwd rule decides whether a game of ours is running: a ping answered by
  // somebody else's game on a port we no longer own must never refuse this launch
  const ownsGame = config.isAgentInstance ? (await isGameRunning(config)) === true : true;
  const withoutMods = await launchedWithoutMods(config);

  let gameRunning = false;
  let refusal = null;
  if (ownsGame && !withoutMods) {
    try {
      await unityClient.sendCommand("ping", {});
      gameRunning = true;
    } catch (err) {
      gameRunning = isHandshakeRefusal(err);
      if (gameRunning) refusal = err.message;
    }
  }

  if (gameRunning && !args.restart) {
    if (config.isAgentInstance) await claimInstance(config);
    return withTargetNotes({
      success: refusal === null,
      alreadyRunning: true,
      ...(refusal === null
        ? { message: `${capitalized(targetDescription(nextTarget))} is already running. Use ${relaunchAdvice(await lastLaunch(nextTarget))} to stop and relaunch.` }
        : {
            state: "handshake-refused",
            message: `${capitalized(targetDescription(nextTarget))} is already running, but its inspector refused this server's connection: ${refusal}`,
          }),
      // The game this launch would have started is the one already running, so it names it
      // exactly as a launch of its own would
      ...(config.isAgentInstance
        ? {
            instance: { id: config.id, port: unityClient.port },
            logs: await instanceLogPaths(config),
          }
        : {}),
    });
  }

  if (withoutMods && !args.restart) {
    if (config.isAgentInstance) await claimInstance(config);
    return withTargetNotes({ success: false, alreadyRunning: true, vanilla: true, message: vanillaMessage(config) });
  }

  if (!gameRunning && !args.restart && config.isAgentInstance) {
    const refusal = await instanceLaunchRefusal(config);
    if (refusal) return withTargetNotes({ success: false, alreadyRunning: true, message: refusal });
  }

  if (!gameRunning && !args.restart && (await isGameRunning(config)) === true) {
    const relaunch = relaunchAdvice(await lastLaunch(nextTarget));
    return withTargetNotes({
      success: false,
      alreadyRunning: true,
      message: config.placed
        ? `${capitalized(targetDescription(nextTarget))} is running on another machine, but its Unity Inspector Mod ` +
          `did not answer: ${placedConnectionHold(config)}. Use ${relaunch} to stop and relaunch.`
        : "A Broforce process is running but the Unity Inspector Mod is not responding on TCP. " +
          `The mod may have failed to load. Use ${relaunch} to stop and relaunch.`,
    });
  }

  if (!gameRunning && !config.isAgentInstance && (await isGameRunning(config)) === null) {
    return withTargetNotes({
      success: false,
      state: "unknown",
      message:
        `Nothing was launched or stopped: ${userGameOutOfReach(config) ?? 'process detection is unavailable here'}, so whether ` +
        `${targetDescription(nextTarget)} is running cannot be checked, and its inspector did not answer — ` +
        `a launch could start a second copy beside a game that is already up. Start or stop it yourself, ` +
        `then use wait_for_game.`,
    });
  }

  const repeat = await repeatRefusal(nextTarget, args, requested);
  if (repeat !== null) {
    await restoreTarget(beforeSwitch);
    throw new Error(repeat);
  }

  try {
    await preflightSteamLaunch(launch.prepare);
  } catch (err) {
    await restoreTarget(beforeSwitch);
    throw new Error(`Could not prepare the Steam launch: ${err.message}. Nothing was launched and nothing was stopped.`);
  }

  throwIfCanceled(signal, 'launch_game');
  let stoppedFirst = false;
  if (args.restart && (config.isAgentInstance || gameRunning || (await isGameRunning(config)) === true)) {
    unityClient.disconnect('launch_game restarted the game before this command was answered');
    const signalRefusal = await steamKillRefusal(launcher);
    const killResult = await killGame({ config: activeConfig(), signalRefusal, seenRunning: ownsGame });
    stoppedFirst = !config.isAgentInstance || killResult.killed === true;
    console.error(`launch_game: ${killResult.detail}`);

    const survivors = killResult.survivors ?? [];
    if (killResult.unknown || survivors.length > 0) {
      return withTargetNotes({
        success: false,
        state: "stop-failed",
        message: asSentence(
          `${capitalized(targetDescription(nextTarget))} could not be stopped, so nothing was launched: ${killResult.detail}`
        ) + (survivors.length > 0 ? ` Stop pid ${survivors.join(', ')} by hand and try again.` : ''),
        ...(survivors.length > 0 ? { survivors } : {}),
      });
    }
    throwIfCanceled(signal, 'launch_game');
  }
  vanillaGames.delete(nextTarget);

  // The instance id is claimed before its launcher runs, so a launch that never finishes still
  // leaves the wrapper that asked for it responsible for stopping the game. A first launch has
  // no directory to claim in — the launcher is the one that creates it — and the claim follows
  // it there rather than creating it, which would leave the launcher nothing to create
  let claimed = false;
  if (config.isAgentInstance) claimed = (await claimInstance(config)) !== null;

  let spawnedAt = null;
  let launchLogMark = null;
  const carried = carriedByLaunch(launch, requested, args.launchArgs);
  const spawnLauncher = async () => {
    try {
      const outputFile = launch.waitsOnExit ? launchOutputFile(config.isAgentInstance ? 'instance' : 'steam') : null;
      launchLogMark = config.isAgentInstance ? await markLogEnd(config.launchLog).catch(() => null) : null;
      spawnedAt = Date.now();
      if (config.isAgentInstance) await fs.rm(goneInstanceMarker(), { force: true });
      const child = await spawnDetached(launch.command, launch.args, {
        stderrTo: outputFile ? { file: outputFile, limitBytes: LAUNCH_OUTPUT_LIMIT_BYTES } : null,
        stdoutToo: config.isAgentInstance,
        env: config.isAgentInstance ? process.env : withUserTempDirs(),
      });
      if (config.isAgentInstance) {
        runningInstanceLaunches++;
        child.once('exit', () => { runningInstanceLaunches--; });
      }
      if (outputFile) launcherStderr = collectLaunchOutput(child, outputFile, signal);
      recordLaunch(nextTarget, carried, config.isAgentInstance
        ? (async () => {
          const ticks = parseStatStartTicks(await defaultProcReader().stat(child.pid));
          return ticks === null ? null : `${child.pid} ${ticks}`;
        })().catch(() => null)
        : null);
      spawned++;
      return child;
    } catch (err) {
      if (spawned === 0) await restoreTarget(beforeSwitch);
      throw new Error(
        `Failed to launch Broforce with \`${launch.display}\`: ${err.message}. ` +
        (config.isAgentInstance
          ? `The configured launcher's instance mode is what starts instance ${config.id}.`
          : `Set the BROFORCE_LAUNCH_CMD environment variable to the command that starts the game on this machine.`)
      );
    }
  };

  const noteParts = launch.ignoredArgs?.length
    ? [`Ignored launch arguments ${launch.ignoredArgs.join(' ')} — ${launch.ignoredReason}`]
    : [];
  try {
    noteParts.push(...await prepareSteamLaunch(launch.prepare, {
      waitMs: launchTiming.wineserverExitMs,
      pollMs: launchTiming.wineserverPollMs,
      sleep: (ms) => pause(ms, signal),
      signal,
    }));
  } catch (err) {
    if (err.code === COMMAND_CANCELED) throw err;
    await restoreTarget(beforeSwitch);
    throw new Error(
      `Could not write ${err.wrapperArgs ? `the launch arguments to ${err.wrapperArgs}` : 'the Proton override'}: ${err.message}. ` +
      (stoppedFirst ? `The running game had already been stopped, and nothing was launched.` : `Nothing was launched.`)
    );
  }
  const ignoredArgsNote = noteParts.length > 0 ? noteParts.join(' ') : null;
  if (stopped?.aborted) {
    throwIfCanceled(signal, 'launch_game');
    return launchEndedByStop({ config, launch, withTargetNotes, note: ignoredArgsNote });
  }
  // A cancel and a stop_game of the instance alike end the wait on the launch command
  const waitSignal = stopped ? (signal ? AbortSignal.any([signal, stopped]) : stopped) : signal;

  let watcher = launcherExitWatcher(await spawnLauncher());
  const spawnedFirst = spawnedAt;
  // The port this launch's launcher allocated, which the wait may use before its game is up
  let launchedPort = null;
  let launchedPortUntil = -Infinity;

  // Waiting the launcher out is what carries an instance launch's verdict, and it is also the
  // window a first launch has to claim the id in: the watch ends with the launch command
  let launcherWaitedS = launchTiming.instanceBudgetMs / 1000;
  const waitOutLauncher = async () => {
    const waitStart = Date.now();
    const ceiling = waitStart + launchTiming.launchCommandMs;
    let extended = false;
    const wait = (async () => {
      let exited = await waitForLauncherExit(watcher, waitStart + launchTiming.instanceBudgetMs, waitSignal);
      while (!exited && Date.now() < ceiling && await launchPending(watcher, config)) {
        extended = true;
        exited = await waitForLauncherExit(watcher, Math.min(Date.now() + launchTiming.startPollMs, ceiling), waitSignal);
      }
      return exited;
    })();
    const claim = claimed ? null : claimInstanceWhenCreated(config, wait);
    const exited = await wait;
    launcherWaitedS = extended ? Number(((Date.now() - waitStart) / 1000).toFixed(1)) : launchTiming.instanceBudgetMs / 1000;
    if (claim) claimed = (await claim) !== null;
    return exited;
  };

  // An instance launch is waited out: its port is only readable once the launcher has finished,
  // and only its exit status carries the cap refusal. A vanilla launch is waited out the same
  // way, under the same budget and cap rules; only the port and the inspector are skipped
  let launcherExited = null;
  if (config.isAgentInstance) {
    let exited;
    let capStart = null;
    let attempts = 1;
    let betweenRelaunches = false;
    try {
      exited = await waitOutLauncher();
      capStart = Date.now();
      while (exited?.code === INSTANCE_CAP_EXIT) {
        const remaining = capStart + launchTiming.capWaitMs - Date.now();
        if (remaining <= 0) break;
        betweenRelaunches = true;
        await pause(Math.min(launchTiming.capPollMs, remaining), waitSignal);
        throwIfCanceled(waitSignal, 'launch_game');
        betweenRelaunches = false;
        watcher = launcherExitWatcher(await spawnLauncher());
        attempts++;
        exited = await waitOutLauncher();
      }
    } catch (err) {
      if (!stopped?.aborted || signal?.aborted) throw err;
      return launchEndedByStop({
        config, launch, withTargetNotes, note: ignoredArgsNote, spawnedFirst, capRefusals: betweenRelaunches ? attempts : null,
      });
    }
    releaseInstance();

    if (exited?.code === INSTANCE_CAP_EXIT) {
      const refused = attempts === 1
        ? 'refused its one launch'
        : `refused each of its ${attempts} launches over ${((Date.now() - capStart) / 1000).toFixed(1)}s`;
      return withTargetNotes({
        success: false,
        launchCommand: launch.display,
        state: "cap-reached",
        message: `The configured launcher was at its instance cap and ${refused}, so instance ${config.id} was not started.` +
          (await launchOutputQuote(config, launcherStderr)),
        ...(ignoredArgsNote ? { note: ignoredArgsNote } : {}),
      });
    }

    launcherExited = exited;

    if (!watcher.reason && !vanilla) {
      // Only a record or port file this launch wrote is this launch's
      const taken = await waitForLaunchEndpoint(config, { notBeforeMs: spawnedAt });
      throwIfCanceled(signal, 'launch_game');
      if (taken === null) {
        const writtenAt = await fileMtimeMs(config.portFile);
        const recordAt = await fileMtimeMs(config.endpointFile);
        const earlier = (at) => `${((spawnedAt - at) / 1000).toFixed(1)}s before this launch started (${new Date(at).toISOString()})`;
        const staleRecord = recordAt !== null && recordAt < spawnedAt;
        const record = staleRecord
          ? `the endpoint record at ${config.endpointFile} is an earlier run's, written ${earlier(recordAt)}`
          : `no endpoint record has been written to ${config.endpointFile}`;
        let about;
        if (writtenAt !== null && writtenAt >= spawnedAt) {
          const contents = String(await readPortFileText(config) ?? '').trim();
          about = `the port file at ${config.portFile} written by this launch does not hold a ` +
            `usable port: '${contents.slice(0, 40)}'`;
        } else if (writtenAt === null && !staleRecord) {
          about = `neither an inspector port has been written to ${config.portFile} nor an endpoint record to ${config.endpointFile}`;
        } else if (writtenAt === null) {
          about = `${record}, and no inspector port has been written to ${config.portFile}`;
        } else {
          // A port file this launch did not write is an earlier run's allocation, which the
          // launcher may since have handed to another instance
          about = `the port file at ${config.portFile} is an earlier run's allocation, written ${earlier(writtenAt)}, ` +
            `and ${record}`;
        }
        // A launcher still running has not failed to write the port; it has not got there yet
        const what = exited === null
          ? `\`${launch.display}\` was still running after ${launcherWaitedS}s and was ` +
            `left to finish, and ${about}`
          : `\`${launch.display}\` finished after ${((watcher.exitedAt - spawnedAt) / 1000).toFixed(1)}s and ${about}`;
        return withTargetNotes({
          success: false,
          launchCommand: launch.display,
          state: "no-port",
          message: `${what}, so there is nothing to connect to.`
            + (await launchFailureTail(config, launcherStderr, launchLogMark)),
          ...(ignoredArgsNote ? { note: ignoredArgsNote } : {}),
        });
      }
      if (taken.placed) {
        await pointClientAtTarget();
      } else {
        launchedPort = taken.port;
        launchedPortUntil = Math.floor((await fileMtimeMs(config.portFile)) ?? Date.now()) + launchTiming.portReservationMs;
        pointClient(launchedPort, config);
      }
      // The next command re-checks ownership, and a scan from before the launch would deny it
      invalidateGameProcessScan();
    }

    const recordAt = vanilla && !watcher.reason ? await fileMtimeMs(config.endpointFile) : null;
    if (recordAt !== null && recordAt < spawnedAt) {
      return withTargetNotes({
        success: false,
        launchCommand: launch.display,
        vanilla: true,
        state: "no-process",
        message: `\`${launch.display}\` ${exited === null ? `was still running after ${launcherWaitedS}s` : 'exited cleanly'}, ` +
          `but the endpoint record at ${config.endpointFile} is an earlier run's, written ` +
          `${((spawnedAt - recordAt) / 1000).toFixed(1)}s before this launch started (${new Date(recordAt).toISOString()}), ` +
          `so it says nothing of the game this launch started.` + (await launchFailureTail(config, launcherStderr, launchLogMark)),
        ...(ignoredArgsNote ? { note: ignoredArgsNote } : {}),
      });
    }
  }

  if (vanilla) {
    const steamLead = nextTarget === 'steam' && hasInstance;
    return vanillaOutcome({ signal, config, nextTarget, launch, carried, steamLead, watcher, launcherExited, launcherWaitedS, launcherStderr, launchLogMark, ignoredArgsNote, withTargetNotes });
  }

  const waitsOnUserLaunch = !config.isAgentInstance && launch.waitsOnExit;
  const poll = config.isAgentInstance && watcher.reason ? null : await pollUntilResponsive(
    config.isAgentInstance
      ? launchTiming.instanceBudgetMs
      : launch.waitsOnExit ? launchTiming.launchPollMs : launchTiming.steamStartMs,
    3000,
    // A launch command that hands off and exits cleanly says nothing; a failing one ends the wait
    watcher,
    {
      launchedPort,
      launchedPortUntil,
      signal,
      pendingLaunch: waitsOnUserLaunch
        ? { isPending: () => launchPending(watcher, config), ceilingMs: launchTiming.launchCommandMs }
        : null,
      settled: true,
    },
  );
  if (poll?.success) {
    const running = config.isAgentInstance ? (await instanceListReport())?.running ?? null : null;
    return withTargetNotes({
      success: true,
      launchCommand: launch.display,
      message: `Game ${stoppedFirst ? 'restarted' : 'launched'} and ready (${poll.attempts} attempts, ${poll.elapsed}s)`,
      ...(config.isAgentInstance
        ? {
            instance: { id: config.id, port: unityClient.port },
            logs: await instanceLogPaths(config),
            ...(running ? { runningInstances: running } : {}),
          }
        : {}),
      ...(ignoredArgsNote ? { note: ignoredArgsNote } : {}),
    });
  }

  const tail = await launchFailureTail(config, launcherStderr, launchLogMark);
  if (config.isAgentInstance && (poll === null || poll.state === "launcher-failed")) {
    return withTargetNotes({
      success: false,
      launchCommand: launch.display,
      state: "launcher-failed",
      message: `\`${launch.display}\` failed: the launcher ${watcher.reason} after ` +
        `${((watcher.exitedAt - spawnedAt) / 1000).toFixed(1)}s` +
        (poll?.answeredPort != null ? `, though port ${poll.answeredPort} answered` : '') + `.${tail}`,
      ...(poll ? { lastError: poll.lastError } : {}),
      ...(ignoredArgsNote ? { note: ignoredArgsNote } : {}),
    });
  }
  return withTargetNotes({
    success: false,
    launchCommand: launch.display,
    state: poll.state,
    message: (poll.state === "launcher-failed"
      ? `\`${launch.display}\` failed: ${poll.message}.`
      : poll.state === "no-process" && waitsOnUserLaunch && !watcher.exited
        ? `\`${launch.display}\` was still running after ${poll.elapsed}s (${poll.attempts} attempts) and no Broforce ` +
          `process is running. It was left running: call wait_for_game to wait for a game it may still start, rather than ` +
          `launching again, which would run a second launch command beside the first.`
      : poll.state === "no-process"
        ? `Ran \`${launch.display}\` but no Broforce process is running after ${poll.elapsed}s (${poll.attempts} attempts)` +
          (launch.waitsOnExit ? ` — the launch command exited without leaving a game running.` : `.`)
        : poll.state === "handshake-refused"
          ? `Game launched with \`${launch.display}\`, but its inspector refused this server's connection: ${poll.message}`
        : poll.state === "unsettled"
          ? `Game launched with \`${launch.display}\`. ${asSentence(poll.message)} It may still be starting: call wait_for_game to keep waiting for it.`
          : `${asSentence(`Game launched with \`${launch.display}\` but never answered — ${poll.message}`)} ` +
            `It may still be starting: call wait_for_game to keep waiting for it.`) + likelyCauses(launch, poll.state) +
      (poll.state === "no-process" ? await withdrawnArgsNote(launch) : '') + tail,
    lastError: poll.lastError,
    attempts: poll.attempts,
    ...(ignoredArgsNote ? { note: ignoredArgsNote } : {}),
  });
}

export async function launchPending(watcher, config) {
  if (watcher.exited || watcher.gameSeen) return false;
  invalidateGameProcessScan();
  const running = await isGameRunning(config);
  if (running === true) watcher.gameSeen = true;
  return running === false;
}

async function vanillaOutcome({ signal, config, nextTarget, launch, carried, steamLead, watcher, launcherExited, launcherWaitedS, launcherStderr, launchLogMark, ignoredArgsNote, withTargetNotes }) {
  const label = config.isAgentInstance ? `instance ${config.id}` : 'Broforce';
  const noInspector = `Started ${label} without mods, so the Unity Inspector Mod is not loaded and nothing will ` +
    `answer on the inspector port. Relaunch it with ` +
    `${relaunchAdvice(carried, { call: true, steamLead })} to drive it.`;
  const note = ignoredArgsNote ? { note: ignoredArgsNote } : {};

  // An instance has already been waited out under its own rules; waiting again would only
  // add a second budget to a launcher that was left running
  let finished = launcherExited !== null;
  let waitedS = config.isAgentInstance ? launcherWaitedS : launchTiming.vanillaExitWaitMs / 1000;
  if (!config.isAgentInstance && launch.waitsOnExit) {
    const waitStart = Date.now();
    finished = await within(watcher.exit.then(() => true), launchTiming.vanillaExitWaitMs, signal, false);
    throwIfCanceled(signal, 'launch_game');
    let extended = false;
    while (!finished && Date.now() - waitStart < launchTiming.launchCommandMs && await launchPending(watcher, config)) {
      extended = true;
      const left = launchTiming.launchCommandMs - (Date.now() - waitStart);
      finished = await within(watcher.exit.then(() => true), Math.min(launchTiming.startPollMs, left), signal, false);
      throwIfCanceled(signal, 'launch_game');
    }
    if (extended) waitedS = Number(((Date.now() - waitStart) / 1000).toFixed(1));
  }

  const launcherFailed = async () => withTargetNotes({
    success: false,
    launchCommand: launch.display,
    vanilla: true,
    state: "launcher-failed",
    message: `\`${launch.display}\` failed: the launch command ${watcher.reason}.` +
      (await launchFailureTail(config, launcherStderr, launchLogMark)),
    ...note,
  });
  if (watcher.reason) return launcherFailed();

  const how = !launch.waitsOnExit
    ? `Ran \`${launch.display}\``
    : finished
      ? `\`${launch.display}\` exited cleanly`
      : `\`${launch.display}\` was still running after ${waitedS}s and was left to finish`;
  const confirmMs = launch.waitsOnExit ? launchTiming.startConfirmMs : launchTiming.steamStartMs;
  const started = await confirmGameStarted(config, { budgetMs: confirmMs, watcher, signal });
  if (watcher.reason) return launcherFailed();
  if (started === 'gone') {
    return withTargetNotes({
      success: false,
      launchCommand: launch.display,
      vanilla: true,
      state: "no-process",
      message: `${how}, but no Broforce process of ${targetDescription(nextTarget)} was running ` +
        `${confirmMs / 1000}s later — the game did not start, or exited as it started.` +
        likelyCauses(launch, 'no-process') +
        (await withdrawnArgsNote(launch)) +
        (await launchFailureTail(config, launcherStderr, launchLogMark)),
      ...note,
    });
  }

  if (started === 'running') {
    invalidateGameProcessScan();
    vanillaGames.set(nextTarget, { startMs: await gameStartTime(config), launch: carried, steamLead });
  }
  return withTargetNotes({
    success: true,
    launchCommand: launch.display,
    vanilla: true,
    message: noInspector +
      (finished || !launch.waitsOnExit ? '' : ` The launch command was still running after ${waitedS}s and was left to finish.`) +
      (started !== 'unknown' ? ''
        : config.placed ? ` Whether its game is running could not be checked: ${placedConnectionHold(config)}.`
        : ' Process detection is unavailable, so whether the game is running could not be checked.'),
    ...note,
  });
}

async function markInstanceGone(config) {
  if (!ownInstanceMode()) return;
  const marker = goneInstanceMarker();
  try {
    await fs.mkdir(path.dirname(marker), { recursive: true });
    await writeFileAtomic(marker, `${config.root}\n`);
  } catch (err) {
    console.error(`Could not record instance ${config.id} as gone in ${marker}: ${err.message}`);
  }
}

async function stopGame(args, order) {
  const pointed = activeConfig();
  if (pointed.remote) {
    return {
      success: false,
      message: `Nothing was stopped: ${userGameOutOfReach(pointed)}, and stop_game touches nothing on this machine ` +
        `for it. Stop the game on its own machine.`,
      target: activeTarget(),
    };
  }
  // Asking whether the kill may run is also what asks the launcher again, and a retry that
  // succeeds rewrites the target's config: everything below acts on the config after that
  const signalRefusal = await steamKillRefusal();
  const config = activeConfig();
  const wantsRemove = Boolean(args.remove);
  if (!config.isAgentInstance) refuseUserGameUnderWsl('stop_game');

  if (wantsRemove && !config.isAgentInstance) {
    throw new Error(
      "remove: true deletes an agent instance's directory, and this server is pointed at the user's game. " +
      "Launch this session's own instance first, or drop remove."
    );
  }

  if (config.isAgentInstance) stopInstanceLaunches(order);
  const releaseInstance = config.isAgentInstance ? await acquireInstanceOp() : () => {};
  try {
    let gone = false;
    if (config.isAgentInstance && config.root && runningInstanceLaunches === 0 && !(await instanceDirExists(config))) {
      invalidateGameProcessScan();
      if ((await readEndpointRecord(config)) === null && (await processIdentityLive((await lastLaunch('instance'))?.launcher)) === false) {
        gone = (await ownedGameProcesses(config).catch(() => null))?.length === 0;
      }
    }
    if (gone) {
      unityClient.disconnect('stop_game stopped the game before this command was answered');
      vanillaGames.delete(targetOf(config));
      await removeOwnerFile(config);
      await markInstanceGone(config);
      return {
        success: true,
        message: `Instance ${config.id} is already gone: ${config.root} does not exist and no game or launch of it is running, ` +
          `so the configured launcher was not asked to stop${wantsRemove ? ' or remove' : ''} it.`,
        target: activeTarget(),
        ...(wantsRemove ? { removed: true } : {}),
      };
    }
    let killResult;
    // The launcher's stop clears the instance's pidfile, which is worth doing even with no game
    // left; the user's game has nothing to tidy
    if (!config.isAgentInstance && (await isGameRunning(config)) === false) {
      killResult = {
        killed: false,
        detail: `No Broforce process is running for ${targetDescription()}, so nothing was signaled.`,
      };
    } else {
      unityClient.disconnect('stop_game stopped the game before this command was answered');
      killResult = await killGame({ config, signalRefusal });
    }

    const survivorsLeft = (killResult.survivors ?? []).length > 0 || Boolean(killResult.unknown);
    if (!survivorsLeft) vanillaGames.delete(targetOf(config));
    // The wrapper stops what it still owns at session end, and a confirmed stop leaves it nothing
    if (config.isAgentInstance && !survivorsLeft) await removeOwnerFile(config);

    // Deleting the directory of a game that is still running would orphan it, and a stop that
    // left any of its targets behind is not a stop, whatever else it managed
    let removal = null;
    if (wantsRemove) {
      const survivors = killResult.survivors ?? [];
      removal = killResult.unknown || survivors.length > 0
        ? {
            removed: false,
            detail: `Instance ${config.id} was not removed, since the stop did not succeed` +
              (survivors.length > 0 ? ` (pid ${survivors.join(', ')} is still running).` : '.'),
          }
        : await removeInstance(config);
      if (removal.removed) await markInstanceGone(config);
    }

    return {
      // An instance with no game left is asked for a tidy-up, and a tidy-up that ran and
      // exited 0 did what this call asked of it
      success: killResult.killed || killResult.tidied === true,
      message: [killResult.detail, removal?.detail].filter(Boolean).map(asSentence).join(' '),
      target: activeTarget(),
      ...(killResult.unknown ? { unknown: true } : {}),
      ...(removal ? { removed: removal.removed } : {}),
    };
  } finally {
    releaseInstance();
  }
}

export const SHUTDOWN_TEARDOWN_BUDGET_MS = 15000;

const levelSeedLeft = (teardown) => (
  `The ${teardown} did not take out the level seeding, which seeds every later level load and spawn and holds progress with saves skipped. ` +
  `Run execute_code with: ${LEVEL_SEED_UNHOOK_CODE}`
);

function lateTeardown(what, { scripts = [], seeding = false, order = false, speed = null }) {
  const undo = [
    scripts.length > 0 && `unload_script on a made-up name lists the scripts still loaded: unload any of ${scripts.join(', ')}`,
    seeding && `run execute_code with: ${LEVEL_SEED_UNHOOK_CODE}`,
    order && `run execute_code with: ${OPAQUE_ORDER_LET_CODE}`,
    speed !== null && `set_game_speed ${speed} if the game stays frozen`,
  ].filter(Boolean);
  return `The ${what} was sent but not answered in time. The game runs it once its main thread is free, unless the main thread stays stuck for 60s before then `
    + `or the code runs past the CPU time the mod allows it${undo.length > 0 ? `; then ${undo.join('; ')}` : ''}.`;
}

const guarded = (what, code) => `try {\n${code}\n} catch (System.Exception ex) { left.Add(${what} + ": " + (ex.InnerException ?? ex).Message); }`;

const unloadStatement = (name) => guarded(`"the script " + ${csString(name)}`,
  `var unloaded = Newtonsoft.Json.Linq.JToken.FromObject(Unity_Inspector_Mod.ScriptManager.UnloadScript(${csString(name)}));\n`
  + `var why = (string)unloaded["error"]; if (why != null && !why.StartsWith("Script not found")) left.Add("the script " + ${csString(name)} + ": " + why);`);

// A sweep holds the clock at zero with the capture script's patches installed, so a server that just
// exits under one leaves the game frozen.
export async function shutdownServer(signal, { exit = (code) => process.exit(code) } = {}) {
  console.error(`Shutting down Unity Inspector MCP server (${signal})...`);
  const startedAt = Date.now();
  shutdownBegun = true;

  const sweep = activeSweep;
  const runs = [...activeTestScripts];
  const seededRuns = runs.filter((run) => run.levelSeed);
  const heldRuns = runs.filter((run) => run.heldOrder);
  const unloads = [...new Set(runs.flatMap((run) => [...run.scripts]))].reverse();
  const claims = [...new Set(runs.flatMap((run) => [...run.claims]))];
  for (const run of runs) run.stopping = true;
  const runNames = runs.map((run) => run.script).join(', ');
  const watched = creationWatch;
  let timer = null;
  const expired = new Promise((resolve) => { timer = setTimeout(() => resolve(true), SHUTDOWN_TEARDOWN_BUDGET_MS); });
  shutdownClaimGrace = true;
  const claim = watched
    ? claimInstanceWhenCreated(watched, expired).catch(() => null)
    : Promise.resolve(null);
  if (sweep) sweep.stopping = true;
  const sweepTeardown = sweep && (sweep.claim || sweep.scriptName || sweep.spawnSeed || sweep.levelSeed || sweep.lockstep);
  const sweepRemovals = sweepTeardown && (sweep.claim || sweep.scriptName || sweep.spawnSeed || sweep.levelSeed);
  const runTeardown = unloads.length > 0 || claims.length > 0 || seededRuns.length > 0 || heldRuns.length > 0;
  if (sweepTeardown || runTeardown) {
    const speed = sweep?.restoreSpeed > 0 ? sweep.restoreSpeed : 1;
    const fates = new Map();
    const replies = new Map();
    // The client sends one command at a time, so a command still in flight would hold the removals past the budget
    const busy = unityClient.inFlightCommands().length > 0;
    const remover = standbyClient.isConnected() && (busy || !unityClient.isConnected()) ? standbyClient : unityClient;
    const budgetLeft = () => Math.max(1, startedAt + SHUTDOWN_TEARDOWN_BUDGET_MS - Date.now());
    // One command with runToEnd: a mod that stops a closed connection's code still runs it, and a second command would not reach the game after this server exits
    const tearDown = (label, statements) => {
      fates.set(label, 'unsent');
      const code = ['var left = new System.Collections.Generic.List<string>();', ...statements, 'return string.Join("; ", left.ToArray());'].join('\n');
      return remover.sendCommand('execute_code', { code, runToEnd: true }, budgetLeft(),
        { onWrite: () => fates.set(label, 'sent'), wallDeadline: true })
        .then((reply) => {
          fates.set(label, reply?.success === false ? 'refused' : 'answered');
          replies.set(label, reply);
        }, () => {});
    };
    const teardown = (async () => {
      if (busy) unityClient.disconnect('The MCP server shut down before this command was answered');
      if (sweepRemovals) {
        await tearDown('sweep', [
          ...(sweep.spawnSeed ? [unloadStatement(sweep.spawnSeed)] : []),
          ...(sweep.levelSeed ? [guarded('"the level seeding"', LEVEL_SEED_UNHOOK_CODE)] : []),
          ...(sweep.claim ? [guarded('"the sweep\'s claim"', releaseStatements(sweep.claim))] : []),
          ...(sweep.scriptName
            ? ['int beforeUnload = left.Count;', unloadStatement(sweep.scriptName),
              `if (left.Count > beforeUnload) ${guarded('"the game speed"', `UnityEngine.Time.timeScale = ${speed}f;`)}`]
            : []),
        ]);
      }
      if (sweepTeardown && sweep.lockstep) await sweep.client.sendCommand('lockstep', { action: 'end' }, budgetLeft(), { wallDeadline: true }).catch(() => {});
      if (runTeardown) {
        await tearDown('run', [
          ...unloads.map(unloadStatement),
          ...claims.map((token) => guarded('"the recording\'s claim"', releaseStatements(token))),
          ...(heldRuns.length > 0 ? [guarded('"the order gate"', OPAQUE_ORDER_LET_CODE)] : []),
          ...(seededRuns.length > 0 ? [guarded('"the level seeding"', LEVEL_SEED_UNHOOK_CODE)] : []),
        ]);
      }
    })();

    await Promise.race([teardown, expired]);
    const outcome = (label) => {
      const fate = fates.get(label) ?? 'unsent';
      const reply = replies.get(label);
      return { fate, left: fate === 'answered' ? String(reply?.result ?? '') : `it did not run${reply?.error ? `: ${reply.error}` : ''}` };
    };
    if (sweepRemovals) {
      const { fate, left } = outcome('sweep');
      const failed = (part) => fate !== 'answered' || left.includes(part);
      if (fate === 'sent') {
        console.error(lateTeardown('capture teardown', {
          scripts: [sweep.spawnSeed, sweep.scriptName].filter(Boolean),
          seeding: sweep.levelSeed,
          speed: sweep.scriptName ? speed : null,
        }));
      } else {
        if (sweep.spawnSeed && failed(`the script ${sweep.spawnSeed}:`)) {
          console.error(
            `The capture teardown did not take out the spawn hook, which seeds every later bro spawn and pins each CustomHero's variant to 0. ` +
            `Unload the ${sweep.spawnSeed} script with unload_script.`
          );
        }
        if (sweep.levelSeed && failed('the level seeding')) console.error(levelSeedLeft('capture teardown'));
        if (sweep.scriptName && failed(`the script ${sweep.scriptName}:`) && failed('the game speed')) {
          console.error(
            `The capture teardown did not unload the ${sweep.scriptName} script, so the game may still be frozen. Unload it with ` +
            `unload_script, and set_game_speed ${speed} if it stays frozen.`
          );
        }
      }
    }
    if (runTeardown) {
      const { fate, left } = outcome('run');
      if (fate === 'sent') {
        console.error(lateTeardown(`teardown of test script ${runNames}`, { scripts: unloads, seeding: seededRuns.length > 0, order: heldRuns.length > 0 }));
      } else {
        if (seededRuns.length > 0 && (fate !== 'answered' || left.includes('the level seeding'))) {
          console.error(levelSeedLeft(`teardown of test script ${seededRuns.map((run) => run.script).join(', ')}`));
        }
        if (left !== '' && (unloads.length > 0 || claims.length > 0 || heldRuns.length > 0)) {
          console.error(
            `The teardown of test script ${runNames} did not take all of the run out of the game: ${left}.` +
            (unloads.length > 0 ? ` Unload whichever of ${unloads.join(', ')} unload_script still lists.` : '')
          );
        }
      }
    }
  }
  await claim;
  shutdownClaimGrace = false;
  clearTimeout(timer);

  unityClient.disconnect('The MCP server shut down before this command was answered');
  standbyClient.disconnect('The MCP server shut down');
  shutdownBegun = false;
  exit(0);
}

// Every wait the tool takes is in seconds, as wait_for_game takes them; the library works in ms
function captureMs(name, raw, fallbackMs, { min = 0 } = {}) {
  if (raw === undefined || raw === null) return fallbackMs;
  return captureNumber(name, raw, { min }) * 1000;
}

function captureNumber(name, raw, { min = 0, integer = false } = {}) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) {
    throw new Error(
      `${name} must be ${integer ? 'an integer' : 'a number'} >= ${min}, got ${JSON.stringify(raw)}`
    );
  }
  return value;
}

// Relative names resolve under the state-list directory the way script names resolve under
// scripts/csharp/; an absolute path is used as given, for a list kept outside the repository
function captureStatesPath(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('Every states entry must be a path to a state list');
  }
  const name = raw.trim();
  if (path.isAbsolute(name)) return name;

  const resolved = path.resolve(CAPTURE_STATES_DIR, name.endsWith('.json') ? name : `${name}.json`);
  const relative = path.relative(CAPTURE_STATES_DIR, resolved);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(
      `A relative states path must stay inside ${CAPTURE_STATES_DIR}: "${raw}". ` +
      'Pass an absolute path for a state list kept somewhere else.'
    );
  }
  return resolved;
}

async function captureOutDir(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error('out is required: the absolute path of the directory the capture is written to');
  }
  const out = raw.trim();
  if (!path.isAbsolute(out)) {
    throw new Error(`out must be an absolute path, since a caller cannot know this server's working directory: "${raw}"`);
  }

  let stat = null;
  try {
    stat = await fs.stat(out);
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`out ${out} cannot be read (${err.code || err.message}): it must be a directory this server can write`);
  }
  if (stat && !stat.isDirectory()) throw new Error(`out is not a directory: ${out}`);

  const problem = stat ? await outDirProblem(out).catch((err) => `out ${out} cannot be listed (${err.code || err.message})`) : null;
  if (problem) throw new Error(problem);
  return out;
}

function captureOnly(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((name) => typeof name === 'string' && name.trim() !== '')) {
    throw new Error('only must be a non-empty list of state names');
  }
  const twice = raw.filter((name, index) => raw.indexOf(name) !== index);
  if (twice.length > 0) throw new Error(`only names ${[...new Set(twice)].map((name) => `"${name}"`).join(', ')} more than once`);
  return raw;
}

async function captureOptions(args) {
  const remote = Boolean(activeConfig().remote || activeConfig().placed?.host);
  const givenGameOut = args.gameOut !== undefined && args.gameOut !== null && String(args.gameOut).trim() !== '';
  if (remote && givenGameOut) {
    throw new Error(
      `capture_animations takes no gameOut on ${targetDescription()}: the sweep writes into a folder of its own in the ` +
      `game's temporary cache on its machine, and the server fetches the files from there into out.`
    );
  }
  const out = await captureOutDir(args.out);
  const level = args.level === undefined || args.level === null ? null : parseLevel(args.level);
  const bro = args.bro === undefined || args.bro === null || String(args.bro).trim() === '' ? null : String(args.bro);
  const gameOut = remote ? null : givenGameOut ? String(args.gameOut).trim() : out;
  if (!remote && !isAbsoluteGamePath(gameOut)) {
    throw new Error(`gameOut must be an absolute path as the game sees it (/..., C:\\... or \\\\server\\...), got "${args.gameOut}"`);
  }

  const layers = args.states === undefined || args.states === null
    ? []
    : (Array.isArray(args.states) ? args.states : [args.states]);
  const statesPaths = layers.map(captureStatesPath);
  if (statesPaths.length === 0) statesPaths.push(DEFAULT_STATES_PATH);

  const player = args.player === undefined || args.player === null
    ? 0
    : captureNumber('player', args.player, { min: 0, integer: true });
  if (player > 3) throw new Error(`player must be an integer >= 0 and <= 3, got ${JSON.stringify(args.player)}`);

  // Checked whether or not the wait it follows was asked for: an argument silently thrown away is worse
  // than one reported back
  const settleMs = captureMs('settle', args.settle, DEFAULT_SETTLE_MS);

  const box = args.box === undefined || args.box === null ? null : captureNumber('box', args.box, { min: 1 });
  if (box !== null && box > CAPTURE_MAX_BOX) throw new Error(`box must be a number >= 1 and <= ${CAPTURE_MAX_BOX}, got ${JSON.stringify(args.box)}`);

  return {
    out,
    gameOut,
    remote,
    level,
    bro,
    statesPaths,
    // Only meaningful after the wait it follows, so an unasked-for one costs nothing
    settleMs: level ? settleMs : 0,
    swapTimeoutMs: captureMs('swapTimeout', args.swapTimeout, DEFAULT_SWAP_TIMEOUT_MS, { min: 1 }),
    timeoutMs: captureMs('timeout', args.timeout, DEFAULT_TIMEOUT_MS, { min: 1 }),
    player,
    box,
    includeLethal: args.includeLethal === true,
    allowSideEffects: args.allowSideEffects === true,
    only: captureOnly(args.only),
    backdrop: backdropColor(args.backdrop),
  };
}

export const CAPTURE_REPLY_STATE_ERRORS = 20;
const CAPTURE_MAX_BOX = 256;

function captureReply(run, options) {
  const { outcome } = run;
  return {
    // A cell mismatch is a finding, not a failed run: only a sentinel short of done, or a state that
    // errored inside the sweep, makes it one
    success: outcome.status === 'done' && run.stateErrors.length === 0,
    status: outcome.status,
    message: outcome.status === 'done' ? null : outcome.message,
    paths: {
      out: options.out,
      report: path.join(options.out, REPORT_FILE),
      capture: run.capture === null ? null : path.join(options.out, CAPTURE_FILE),
      states: path.join(options.out, STATES_COPY_NAME),
    },
    summary: run.summary,
    stateErrors: run.stateErrors.slice(0, CAPTURE_REPLY_STATE_ERRORS),
    ...(run.stateErrors.length > CAPTURE_REPLY_STATE_ERRORS
      ? { stateErrorsOmitted: run.stateErrors.length - CAPTURE_REPLY_STATE_ERRORS }
      : {}),
    swap: run.swap,
    broClass: run.broClass,
    ...(run.variant ? { variant: run.variant.index } : {}),
    classLayers: run.classLayers,
    offsets: run.offsets,
    logTail: outcome.logTail ? formatLogTail(outcome.logTail) : null,
  };
}

function readLogTruncation({ dropped, cut }) {
  const parts = [];
  if (cut) parts.push(`the newest line is cut to its last ${READ_LOG_MAX_BYTES} bytes`);
  if (dropped > 0) parts.push(`${dropped} earlier line${dropped === 1 ? '' : 's'} dropped`);
  return `Output truncated to ${READ_LOG_MAX_BYTES} bytes: ${parts.join(', and ')}. Narrow it with lines or filter.`;
}

function newestLinesWithin(lines, max, available = lines.length) {
  let kept = 0;
  let bytes = 0;
  while (kept < lines.length) {
    const cost = Buffer.byteLength(lines[lines.length - 1 - kept]) + (kept > 0 ? 1 : 0);
    if (bytes + cost > max) break;
    bytes += cost;
    kept++;
  }
  if (kept > 0 || lines.length === 0) {
    return { content: lines.slice(lines.length - kept).join('\n'), returned: kept, dropped: available - kept, cut: false };
  }

  const last = Buffer.from(lines[lines.length - 1], 'utf8');
  let start = last.length - max;
  while (start < last.length && (last[start] & 0xc0) === 0x80) start++;
  return { content: last.subarray(start).toString('utf8'), returned: 1, dropped: available - 1, cut: true };
}

const SERVER_CODE_FILES = serverCodeFiles();

export function staleCodeNotice(changed, { isError = false } = {}) {
  const stale = `${STALE_CODE_NOTICE_START} (${changed.join(', ')}), so it is running older code than its checkout`;
  const advice = isError
    ? ' and can refuse files the newer code wrote. Call restart_server once no other call is running, then repeat this call unless it may already have acted.'
    : '. This call ran, so do not repeat it. Call restart_server once no other call is running.';
  // Read directly: activeTarget() would settle a target nothing has resolved yet
  if (currentTarget === 'remote') {
    return `${stale}${advice} A restart forgets the remote game declared with launch_game { remote } and puts the ` +
      `target back on this session's default; declare it again after the restart.`;
  }
  const targetMoves = currentTarget === 'steam' && sessionInstance().isAgentInstance && instanceModeChecked() !== false;
  return `${stale}${advice}${targetMoves ? " A restart puts the target back on this session's default." : ''}`;
}

export async function handleToolCall(request, { signal = null } = {}) {
  const gate = SETTLE_FREE_TOOLS.has(request.params.name) ? null : { signal, done: false, name: request.params.name, args: request.params.arguments ?? {} };
  const reply = await unityClient.runCall(signal, () => settleGates.run(gate, () => callTool(request, signal)));
  const changed = changedSince(SERVER_CODE_FILES, performance.timeOrigin);
  if (changed.length === 0) return reply;
  return { ...reply, content: [...reply.content, { type: "text", text: staleCodeNotice(changed, reply) }] };
}

async function callTool(request, signal) {
  const name = request.params.name;
  const args = withoutNullArguments(request.params.arguments ?? {});
  const order = ++callsStarted;
  const uncut = ownInstanceMode() && process.env[UNCUT_REPLIES_ENV] === '1';
  const bound = !TARGET_FREE_TOOLS.has(name) && name !== 'launch_game' && name !== 'stop_game';
  if (bound) boundCalls.push(name);
  if (name === 'launch_game') launchesRunning++;

  try {
    const stray = unknownArgumentsProblem(name, args, toolArguments());
    if (stray) throw new Error(stray);
    const mistyped = argumentTypeProblems(name, args, toolArguments());
    if (mistyped.length > 0) throw new Error(mistyped.join('; '));
    refuseDuringSweep(name, args);

    // launch_game settles the target itself; everything else acts on the one already resolved
    if (!TARGET_FREE_TOOLS.has(name) && name !== 'launch_game') {
      await resolveTarget();
      if (targetPending === null) { if (name !== 'stop_game') await pointClientAtTarget(); }
      else if (name !== 'game_state') throw Object.assign(new Error(pendingRefusal()), targetAbsent ? { meta: { instanceAbsent: true } } : {});
      refuseDuringSweep(name, args);
    }
    let result;

    switch (name) {
      case "ping":
        result = await unityClient.sendCommand("ping");
        break;

      case "list_gameobjects":
        const listParams = {
          includeInactive: args.includeInactive ?? true,
          maxResults: args.maxResults ?? 25,
        };
        console.error(`list_gameobjects params:`, listParams);
        result = await unityClient.sendCommand("list_gameobjects", listParams);
        break;

      case "inspect_gameobject":
        if (!args.path && args.instanceId === undefined) {
          throw new Error("GameObject path or instanceId is required");
        }
        result = await unityClient.sendCommand("inspect_gameobject", {
          path: args.path,
          instanceId: args.instanceId,
          detailed: args.detailed ?? false,
        });
        break;

      case "inspect_component":
        if (!args.path && args.instanceId === undefined) {
          throw new Error("GameObject path or instanceId is required");
        }
        if (!args.componentType) {
          throw new Error("Component type is required");
        }
        result = await unityClient.sendCommand("inspect_component", {
          path: args.path,
          instanceId: args.instanceId,
          componentType: args.componentType,
          memberPath: args.memberPath,
        });
        break;

      case "query_gameobjects":
        result = await unityClient.sendCommand("query_gameobjects", {
          namePattern: args.namePattern,
          componentType: args.componentType,
          includeInactive: args.includeInactive ?? true,
          maxResults: args.maxResults ?? 100,
        });
        break;

      case "inspect_player":
        result = await unityClient.sendCommand("inspect_player");
        break;

      case "list_enemies":
        result = await unityClient.sendCommand("list_enemies");
        break;

      case "take_screenshot": {
        const shot = toolCommand("take_screenshot", args);
        result = await screenshotReply(shot, await unityClient.sendCommand(shot.method, shot.params), unityClient);
        break;
      }

      case "execute_code":
        if (!args.code) {
          throw new Error("Code is required");
        }
        result = await unityClient.sendCommand("execute_code", {
          code: args.code,
        });
        break;

      case "modify_component":
        if ((!args.path && args.instanceId === undefined) || !args.component || !args.properties) {
          throw new Error("Path or instanceId, component, and properties are required");
        }
        if (Object.keys(args.properties).length === 0) {
          throw new Error("No properties were given - pass at least one member name and value to write");
        }
        result = await unityClient.sendCommand("modify_component", {
          path: args.path,
          instanceId: args.instanceId,
          component: args.component,
          properties: args.properties,
        });
        break;

      case "teleport_player":
        if (args.x === undefined || args.y === undefined) {
          throw new Error("X and Y coordinates are required");
        }
        result = await unityClient.sendCommand("teleport_player", {
          x: args.x,
          y: args.y,
          z: args.z,
          playerNum: args.playerNum ?? 0,
        });
        break;

      case "set_player_health":
        if (args.health === undefined) {
          throw new Error("Health value is required");
        }
        result = await unityClient.sendCommand("set_player_health", {
          health: args.health,
          playerNum: args.playerNum ?? 0,
        });
        break;

      case "spawn_entity":
        if (!args.type || args.x === undefined || args.y === undefined) {
          throw new Error("Entity type and coordinates are required");
        }
        result = await unityClient.sendCommand("spawn_entity", {
          type: args.type,
          x: args.x,
          y: args.y,
          xI: args.xI,
          yI: args.yI,
          ignoreSuppression: args.ignoreSuppression,
        });
        break;

      case "trace_spawns":
        result = await unityClient.sendCommand("trace_spawns", {
          action: args.action,
          targets: args.targets,
          since: args.since,
        });
        break;

      case "set_game_speed":
        if (args.speed === undefined) {
          throw new Error("Speed value is required");
        }
        result = await unityClient.sendCommand("set_game_speed", {
          speed: args.speed,
        });
        break;

      case "list_campaigns":
        result = await unityClient.sendCommand("list_campaigns", {});
        break;

      case "go_to_level":
        if (args.campaignIndex === undefined || args.levelIndex === undefined) {
          throw new Error("Campaign index and level index are required");
        }
        result = await unityClient.sendCommand("go_to_level", {
          campaignIndex: args.campaignIndex,
          levelIndex: args.levelIndex,
        });
        break;

      case "swap_bro": {
        if (!args.broName) {
          throw new Error("Bro name is required");
        }
        const swap = toolCommand("swap_bro", {
          broName: args.broName,
          playerNum: args.playerNum ?? 0,
          ignoreUnlocks: args.ignoreUnlocks,
          nextSpawn: args.nextSpawn,
        });
        result = await unityClient.sendCommand(swap.method, swap.params);
        break;
      }

      case "list_bros":
        result = await unityClient.sendCommand("list_bros", {
          playerNum: args.playerNum ?? 0,
        });
        break;

      case "restart_level":
        result = await unityClient.sendCommand("restart_level", {});
        break;

      case "simulate_input": {
        const problem = simulateInputProblem(args);
        if (problem) throw new Error(problem);
        result = await unityClient.sendCommand("simulate_input", {
          action: args.action,
          binding: args.binding,
          sequence: args.sequence,
          tracks: args.tracks,
          duration: args.duration,
          count: args.count,
          interval: args.interval,
          player: args.player,
        });
        break;
      }

      case "list_test_scripts":
        result = await listTestScripts();
        break;

      case "wait_for_game": {
        refuseWhileInFlight('wait for the game');
        const poll = await pollUntilResponsive((args.timeout ?? 60) * 1000, (args.interval ?? 3) * 1000, null, { signal, settled: true });
        result = poll.success
          ? { success: true, message: poll.message }
          : { success: false, state: poll.state, message: poll.message, lastError: poll.lastError, attempts: poll.attempts };
        break;
      }

      case "game_state": {
        const fields = await serverStateFields({ withInstanceList: true });
        if (targetPending !== null) {
          const failed = probeFailure ?? rootDiscoveryFailure;
          const retryInMs = failed === null ? 0
            : Math.max(0, failed.at + (probeFailure ? launchTiming.probeRetryMs : launchTiming.rootRetryMs) - Date.now());
          result = { ...(targetAbsent ? {} : { success: false, instancePending: { retryInMs } }), message: pendingRefusal(), ...fields };
          break;
        }
        try {
          const state = await unityClient.sendCommand("game_state", {});
          result = { ...state, build: await targetBuild({ answered: state?.mainThreadAnswered !== false }), ...fields };
        } catch (err) {
          result = { success: false, message: err.message, build: await targetBuild({ answered: false }), ...fields };
        }
        break;
      }

      case "read_log": {
        const filter = args.filter;
        if (args.reset && !args.onlyNew) {
          throw new Error("read_log's reset moves the position onlyNew reads from, so it needs onlyNew: true");
        }
        if (args.lines != null && (!Number.isInteger(args.lines) || args.lines < 1)) {
          throw new Error(`read_log's lines must be a whole number of at least 1, got ${JSON.stringify(args.lines)}`);
        }
        if (args.onlyNew) {
          const key = newLinesKey();
          const options = { reset: args.reset, count: args.lines, filter };
          result = await serializeNewLines(() => withRemoteLogs(() =>
            withResolvedLog((resolved) => readNewLogLines(key, resolved, options), { stickTo: newLinesStates.get(key) })));
          break;
        }
        const count = args.lines ?? 50;
        result = await withRemoteLogs(() => withResolvedLog((resolved) => readLogTail(resolved, { count, filter })));
        break;
      }

      case "run_test_script": {
        const script = args.script;
        if (!script) {
          throw new Error("Script name or path is required");
        }
        const running = { script, levelSeed: false, heldOrder: false, scripts: new Set(), claims: new Set(), stopping: false };
        const config = activeConfig();
        activeTestScripts.add(running);
        holdStandby();
        try {
          result = await withHeldMirror(async (endpoint) => {
            const full = await runTestScript(script, unityClient, {
              args: args.args ?? {},
              clip: args.clip,
              logPaths: endpoint ? () => logMirrorPaths(endpoint) : () => targetLogPaths(),
              gameStart: () => gameStartTime(activeConfig()),
              crashLog: (sinceMs) => gameStdoutTail(activeConfig(), sinceMs),
              refreshLogs: endpoint ? () => withLogMirrors(unityClient, endpoint) : null,
              ...(endpoint && config.placed
                ? {
                    unfetchedLogs: `${capitalized(targetDescription())} ended before its logs were synced after the run, so the run's lines ` +
                      `were not fetched: the logs its game wrote arrive here within about a minute after it ends, at ${config.playerLog} and ${config.ummLog}`,
                  }
                : {}),
              toolArguments: toolArguments(),
              signal,
              running,
            });
            return uncut ? full : compactTestScriptReply(full, { script });
          });
        } finally {
          activeTestScripts.delete(running);
          dropStandby();
        }
        break;
      }

      case "execute_script": {
        const scriptPath = args.path;
        if (!scriptPath) {
          throw new Error("Script path is required");
        }
        const scriptData = await readScriptSource(scriptPath);
        refuseDuringSweep(name, args);
        const script = toolCommand("execute_script", {
          source: scriptData.source,
          name: scriptData.name,
          args: args.args ?? {},
          origin: scriptData.origin,
          compileOnly: args.compileOnly,
        });
        result = await unityClient.sendCommand(script.method, script.params);
        break;
      }

      case "list_scripts":
        result = await listCSharpScripts();
        break;

      case "unload_script": {
        if (!args.path) {
          throw new Error("Script path is required");
        }
        const script = toolCommand("unload_script", { path: await loadedScriptName(args.path) });
        refuseDuringSweep(name, args);
        result = await unityClient.sendCommand(script.method, script.params);
        break;
      }

      case "capture_animations": {
        const captureOpts = await captureOptions(args);

        if (launchesRunning > 0) {
          throw new Error(
            'Cannot start an animation capture sweep while launch_game is running — it may restart or re-point ' +
            'the game under the sweep. Wait for it to finish.'
          );
        }
        refuseWhileInFlight('start an animation capture sweep');
        if (activeTestScripts.size > 0) {
          const names = [...activeTestScripts].map(({ script }) => script).join(', ');
          throw new Error(
            `Cannot start an animation capture sweep while test script ${names} is running — its steps would ` +
            `drive the game under the sweep, between commands as well as during them. Wait for it to finish.`
          );
        }

        const budgetMs = captureOpts.remote
          ? claimLeaseMs(captureOpts, {}) + captureOpts.timeoutMs + fetchLeaseMs()
          : claimLeaseMs(captureOpts) + captureOpts.timeoutMs;
        const sweep = {
          out: captureOpts.out, client: unityClient, deadline: Date.now() + budgetMs,
          claim: null, scriptName: null, restoreSpeed: null, spawnSeed: null, levelSeed: false, lockstep: false,
        };
        activeSweep = sweep;
        holdStandby();

        try {
          result = await withHeldMirror(async (endpoint) => {
            const withLog = endpoint ? (use) => withLogMirrors(unityClient, endpoint, () => use()) : null;
            const resolveLog = () => resolveLogFile(activeUmmLog, gameStartTime, { endpoint });
            return captureReply(await runCapture(captureOpts, unityClient, { resolveLog, withLog, signal, sweep }), captureOpts);
          });
        } finally {
          if (activeSweep === sweep) activeSweep = null;
          dropStandby();
        }
        break;
      }

      case "launch_game":
        result = await launchGame(args, signal, order);
        break;

      case "stop_game":
        result = await stopGame(args, order);
        break;

      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [
        {
          type: "text",
          text: await replyText(name, compactReply(name, result, args.detail === true), { args, ...(uncut ? { maxChars: Infinity } : {}) }),
        },
      ],
      ...(result?.success === false ? { isError: true } : {}),
    };
  } catch (error) {
    console.error(`Tool error: ${error.message}`);
    return {
      content: [
        {
          type: "text",
          text: await replyText(name, `Error: ${error.message}`, { args, ...(uncut ? { maxChars: Infinity } : {}) }),
        },
      ],
      isError: true,
      ...(error.meta ? { _meta: error.meta } : {}),
    };
  } finally {
    if (bound) boundCalls.splice(boundCalls.indexOf(name), 1);
    if (name === 'launch_game') launchesRunning--;
  }
}

server.setRequestHandler(CallToolRequestSchema, (request, extra) => handleToolCall(request, extra));

// MCP Resource: C# Script Library Catalog
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: "scripts://csharp/catalog",
        name: "C# Script Library",
        description: "Available C# scripts for Unity runtime execution",
        mimeType: "text/plain",
      },
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri === "scripts://csharp/catalog") {
    const catalog = await buildScriptCatalog();
    return {
      contents: [
        {
          uri: "scripts://csharp/catalog",
          text: catalog,
          mimeType: "text/plain",
        },
      ],
    };
  }
  throw new Error(`Unknown resource: ${request.params.uri}`);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason);
});

let shutdownTriggered = false;

export function shutdownOnce(reason, options = {}) {
  if (shutdownTriggered) return;
  shutdownTriggered = true;
  shutdownServer(reason, options).catch((err) => {
    console.error(`Shutdown failed: ${err.message}`);
    process.exit(0);
  });
}

function installShutdownTriggers() {
  // Cleanup on exit
  const ignoreSignals = process.argv.includes(IGNORE_SIGNALS_FLAG);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { if (!ignoreSignals) shutdownOnce(signal); });
  process.stdin.on('end', () => shutdownOnce('stdin end'));
  // Node ignores SIGPIPE, so a write nobody will read fails as an error event, uncaught without this
  process.stdout.on('error', (err) => shutdownOnce(`stdout ${err.code ?? 'error'}`));
}

// Start the server
async function main() {
  installShutdownTriggers();
  ownerIdentity().catch(() => {});

  // Asking a command what it accepts takes a moment, and the handshake must not wait on it
  startLaunchHelpCapture()?.catch((err) => console.error(`Could not read the launch command's help: ${err.message}`));
  startInstanceHelpCapture().catch((err) => console.error(`Could not read the instance launcher's help: ${err.message}`));

  // Asking the launcher takes a moment, and the handshake must not wait on it
  resolveTarget().finally(async () => {
    const marker = adoptionMarker();
    const named = await fs.readFile(marker, 'utf8').catch(() => null);
    if (named !== null && named.trim() === (await ownerIdentity().catch(() => null))) await fs.rm(marker, { force: true }).catch(() => {});
  }).then(
    async (target) => console.error(
      target === null
        ? `Target: none yet (${targetPending})`
        : `Target: ${target}${target === 'instance' ? ` (instance ${sessionInstance().id}, port ${unityClient.port ?? 'not allocated yet'})` : ''}`
    ),
    (err) => console.error(`Could not resolve the target: ${err.message}`),
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Unity Inspector MCP server running on stdio");
}

if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error("Server error:", error);
    process.exit(1);
  });
}