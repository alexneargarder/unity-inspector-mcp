// The host side of the animation-capture sweep: loads the level, swaps the bro, runs the in-game
// script, waits for its sentinel file, then reports which sheet cells each state addressed. The
// capture_animations tool in index.js is what drives it; nothing here imports index.js.

import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

import { isGameRunning } from './game-process.js';
import { LOG_READ_MAX_BYTES, linesBackward, markLogEnd, markedStart } from './log-delta.js';
import {
  TRANSFER_MAX_BYTES, WRITE_CHUNK_BYTES, csString, listRemoteDir, pullFiles, readSentinel, removeRemoteDir, writeRemoteFile,
} from './remote-files.js';
import { LOCKSTEP_FPS, advanceFrames, framesOf, lacksLockstep, lockstep } from './lockstep.js';
import { LEVEL_SEED_UNHOOK_CODE, classSource, includeClasses, installLevelSeed } from './script-include.js';
import { LOCKSTEP_FRAME_ALLOWANCE_MS, canceledError, capitalized, commandTimeout, withoutUnloadAdvice } from './unity-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const CAPTURE_DIR = path.join(__dirname, 'animation-capture');
export const SCRIPT_PATH = path.join(CAPTURE_DIR, 'animation-capture.cs');
export const SCRIPT_INCLUDES = ['PlainBackdrop', 'SceneCrop', 'OpaqueOrder', 'LiveClaim', 'FreshPool', 'PhaseClock', 'LevelSeed'];
export const SCRIPT_NAME = `animation-capture-${process.pid}-${randomBytes(3).toString('hex')}`;
const SPAWN_SEED_TOKEN = `${process.pid}_${randomBytes(3).toString('hex')}`;
export const SPAWN_SEED_SCRIPT = `capture-spawn-seed-${SPAWN_SEED_TOKEN.replace('_', '-')}`;
export const SPAWN_SEED_SALT = 0;
export const PINNED_VARIANT = 0;
const SWEEP_LEVEL_SEED = 1;
export const CAPTURE_STATES_DIR = path.join(CAPTURE_DIR, 'states');
export const DEFAULT_STATES_PATH = path.join(CAPTURE_STATES_DIR, 'base-states.json');
export const SHARED_STATE_LISTS = [DEFAULT_STATES_PATH, path.join(CAPTURE_STATES_DIR, 'unplayed-states.json')];
export const CLASS_LAYERS_DIR = path.join(CAPTURE_STATES_DIR, 'classes');
export const STATES_COPY_NAME = 'states.json';
export const DONE_FILE = 'done';
export const ERROR_FILE = 'error';
export const CAPTURE_FILE = 'capture.json';
export const REPORT_FILE = 'report.md';
export const OUT_MARKER = '.capture-animations';
export const OUT_MARKER_TEXT = 'capture_animations output directory: every .png here is deleted before each sweep\n';

// Everything animation-capture.cs logs is prefixed [Script:animation-capture] by the mod, so this
// picks its lines out of the game log when the wait times out
export const LOG_MARKER = 'animation-capture';

// A level reports a live player about a second before it renders the world, and there is nothing in
// game_state that says which side of that the game is on
export const DEFAULT_SETTLE_MS = 3000;

// A swap that lands shows up within a second or two, so the poll that confirms it is not worth the
// whole sweep timeout: an unchanged slot should be reported quickly, not sit out the full sweep timeout
export const DEFAULT_SWAP_TIMEOUT_MS = 15000;

export const DEFAULT_TIMEOUT_MS = 60000;

export const DEFAULT_BOX = 24;

export const DEFAULT_POLL_MS = 500;

const CUTSCENE_PRESS = { action: 'start', duration: 200 };
export const CUTSCENE_REPRESS_MS = 3000;

// Every look at a remote sweep's folder is a compile on the game's main thread
export const REMOTE_POLL_MS = 2000;
export const REMOTE_CAPTURE_DIR = 'capture-animations';
export const LEFTOVER_REMOVALS_PER_RUN = 8;
export const LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;
export const FETCH_LEASE_MS = 60000;

export class UsageError extends Error {}

// go_to_level takes the pair as two numbers; the tool takes them the way list_campaigns prints them
export function parseLevel(raw) {
  const match = /^(\d+):(\d+)$/.exec(String(raw).trim());
  if (!match) throw new UsageError(`level must be CAMPAIGN:LEVEL with two integers, got "${raw}"`);
  return { campaignIndex: Number(match[1]), levelIndex: Number(match[2]) };
}

// The game may run under Proton, where the output directory is a Windows-view path
export function joinGamePath(base, name) {
  const windows = base.includes('\\') || /^[A-Za-z]:/.test(base);
  const separator = windows ? '\\' : '/';
  const trimmed = base.replace(/[\\/]+$/, '');
  return `${trimmed}${separator}${name}`;
}

export function isAbsoluteGamePath(raw) {
  return /^\//.test(raw) || /^[A-Za-z]:[\\/]/.test(raw) || /^\\\\[^\\]/.test(raw);
}

export function stripName(name) {
  return `${String(name).replace(/[^A-Za-z0-9._-]/g, '_')}.png`;
}

function isPinValue(value) {
  return typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function pinProblem(label, block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return `${label} must be an object of field values`;
  const bad = Object.entries(block).filter(([, value]) => !isPinValue(value)).map(([key]) => key);
  return bad.length > 0 ? `${label} holds values that are not a boolean, number or string: ${bad.join(', ')}` : null;
}

function requiresProblem(block) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return 'requires must be an object of field values';
  const bad = Object.entries(block)
    .filter(([, value]) => (Array.isArray(value) ? value.length === 0 || !value.every(isPinValue) : !isPinValue(value)))
    .map(([key]) => key);
  return bad.length > 0
    ? `requires holds values that are not a boolean, number or string, or a non-empty list of them: ${bad.join(', ')}`
    : null;
}

const CLASS_GATES = ['classes', 'exceptClasses', 'alwaysClasses'];

function classListProblem(label, names) {
  if (!Array.isArray(names) || names.length === 0) return `${label} must be a non-empty list of class names`;
  if (!names.every((entry) => typeof entry === 'string' && entry.trim() !== '')) return `${label} must hold class names`;
  if (!names.every((entry) => entry.trim() === entry)) return `${label} must hold class names without surrounding spaces`;
  return null;
}

function methodListProblem(label, names) {
  if (!Array.isArray(names) || names.length === 0) return `${label} must be a non-empty list of method names`;
  if (!names.every((entry) => typeof entry === 'string' && entry.trim() !== '')) return `${label} must hold method names`;
  return null;
}

export const PROVIDED_OBJECTS = ['zipline', 'ladder'];

const OFFSET_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.(x|y))?$/;
const OFFSET_KEYS = ['row', 'col'];

function offsetProblem(offset) {
  if (!offset || typeof offset !== 'object' || Array.isArray(offset)) return 'must be an object naming a row or col field path';
  const keys = Object.keys(offset);
  const stray = keys.filter((key) => !OFFSET_KEYS.includes(key));
  if (stray.length > 0) return `takes only row and col, not ${stray.join(', ')}`;
  if (keys.length === 0) return 'must name a row or col field path';
  const bad = keys.filter((key) => typeof offset[key] !== 'string' || !OFFSET_PATH.test(offset[key]));
  return bad.length > 0 ? `${bad.join(' and ')} must be a field name, or a field name then .x or .y` : null;
}

export function validateStates(doc) {
  const states = Array.isArray(doc) ? doc : doc && Array.isArray(doc.states) ? doc.states : null;
  if (!states) return { states: [], errors: ['the state file is neither an array nor an object with a states array'] };

  const errors = [];
  const seen = new Set();

  states.forEach((state, index) => {
    const label = `entry ${index}`;
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      errors.push(`${label}: not an object`);
      return;
    }

    const name = state.name;
    if (typeof name !== 'string' || name.trim() === '') {
      errors.push(`${label}: missing a name`);
      return;
    }
    if (seen.has(name)) errors.push(`${name}: duplicate name`);
    seen.add(name);

    if ('needsSideEffects' in state && (typeof state.needsSideEffects !== 'string' || state.needsSideEffects.trim() === '')) {
      errors.push(`${name}: needsSideEffects must be a non-empty reason string`);
    }
    if ('lethal' in state && state.lethal !== true) errors.push(`${name}: lethal must be true when present`);
    if (state.lethal === true && (typeof state.lethalReason !== 'string' || state.lethalReason.trim() === '')) {
      errors.push(`${name}: a lethal state needs lethalReason, a non-empty reason string`);
    }

    if (typeof state.unsupported === 'string' && state.unsupported.trim() !== '') return;
    if ('unsupported' in state) {
      errors.push(`${name}: unsupported must be a non-empty reason string`);
      return;
    }

    if ('setup' in state) {
      const problem = pinProblem('setup', state.setup);
      if (problem) errors.push(`${name}: ${problem}`);
    }
    if ('requires' in state) {
      const problem = requiresProblem(state.requires);
      if (problem) errors.push(`${name}: ${problem}`);
    }
    for (const gate of CLASS_GATES) {
      if (!(gate in state)) continue;
      const problem = classListProblem(gate, state[gate]);
      if (problem) errors.push(`${name}: ${problem}`);
    }

    // The game resolves these against the live character, so all this side can check is the shape
    for (const phase of ['before', 'after']) {
      if (!(phase in state)) continue;
      const problem = methodListProblem(phase, state[phase]);
      if (problem) errors.push(`${name}: ${problem}`);
    }
    if ('insert_before' in state && (typeof state.insert_before !== 'string' || state.insert_before.trim() === '')) {
      errors.push(`${name}: insert_before must name a state`);
    }
    if ('provide' in state && !PROVIDED_OBJECTS.includes(state.provide)) {
      errors.push(`${name}: provide must be one of ${PROVIDED_OBJECTS.join(', ')}`);
    }

    const step = state.step;
    if (!step || typeof step !== 'object') {
      errors.push(`${name}: needs a step block or an unsupported reason`);
      return;
    }
    if (!Array.isArray(step.values) || step.values.length === 0) {
      errors.push(`${name}: step.values must hold at least one value`);
    }
    if ('field' in step && (typeof step.field !== 'string' || step.field.trim() === '')) {
      errors.push(`${name}: step.field must be a field name`);
    }
    if ('call' in step) {
      const problem = methodListProblem('step.call', step.call);
      if (problem) errors.push(`${name}: ${problem}`);
    }
    for (const phase of ['before', 'after']) {
      if (!(phase in step)) continue;
      if (!('call' in step)) errors.push(`${name}: step.${phase} pins fields around step.call, so it needs one`);
      const problem = pinProblem(`step.${phase}`, step[phase]);
      if (problem) errors.push(`${name}: ${problem}`);
    }

    // Without this the entry has no well-formed walk, so nothing could ever match it and the
    // report would only say so after a whole sweep had run
    for (const field of ['expect', 'expectGun']) {
      const expect = state[field];
      if (!expect || typeof expect !== 'object') continue;
      if ('offset' in expect) {
        const problem = offsetProblem(expect.offset);
        if (problem) errors.push(`${name}: ${field}.offset ${problem}`);
        else {
          if ('col' in expect.offset && !('col' in expect) && !('cols' in expect)) {
            errors.push(`${name}: ${field}.offset.col needs a col or cols in ${field} to add to`);
          }
          if ('row' in expect.offset && !('row' in expect)) errors.push(`${name}: ${field}.offset.row needs a row in ${field} to add to`);
        }
      }
      const held = 'col' in expect;
      if (!held && !Array.isArray(expect.cols)) continue;

      // The row is what turns a column span into cells: without one the walk is unbuildable, and the
      // state would otherwise sweep, render an empty expectation and be counted a mismatch
      if (typeof expect.row !== 'number') errors.push(`${name}: ${field}.row must be a number`);
      if (held) {
        if ('cols' in expect) errors.push(`${name}: ${field} takes col (a held cell) or cols (a walk), not both`);
        if (!Number.isInteger(expect.col)) errors.push(`${name}: ${field}.col must be an integer`);
        continue;
      }
      if (!Array.isArray(step.values)) continue;

      const [from, to] = expect.cols;
      if (expect.cols.length !== 2 || !Number.isInteger(from) || !Number.isInteger(to)) {
        errors.push(`${name}: ${field}.cols must be [from, to], two integers`);
      } else if (Math.abs(to - from) + 1 !== step.values.length) {
        errors.push(
          `${name}: ${step.values.length} step value(s) for ${field} columns ${from}-${to} (${Math.abs(to - from) + 1} cells)`,
        );
      }
    }
  });

  return { states, errors };
}

// A per-bro list restates only the entries that differ, so a later layer replaces an earlier
// entry of the same name and keeps its position; anything new is appended. A new entry that names
// insert_before goes in ahead of that state instead, for one whose setup a later state would spoil.
export function mergeStates(layers) {
  const merged = [];
  const indexOf = (name) => merged.findIndex((entry) => entry.name === name);

  for (const layer of layers) {
    for (const state of layer) {
      const existing = indexOf(state.name);
      if (existing !== -1) {
        merged[existing] = state;
        continue;
      }
      if (state.insert_before === undefined) {
        merged.push(state);
        continue;
      }

      // Checked here and not in validateStates: the state it names is usually in another layer
      const anchor = indexOf(state.insert_before);
      if (anchor === -1) {
        throw new UsageError(
          `${state.name}: insert_before names "${state.insert_before}", which is not in the merged state list`,
        );
      }
      merged.splice(anchor, 0, state);
    }
  }
  return merged;
}

export function selectOnly(states, only) {
  if (only === null || only === undefined) return states;

  const known = new Set(states.map((state) => state.name));
  const unknown = only.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new UsageError(`only names ${unknown.map((name) => `"${name}"`).join(', ')}, not in the merged state list`);
  }
  const wanted = new Set(only);
  return states.filter((state) => wanted.has(state.name));
}

export function applyClassLayers(states, shared, chain, classLayers) {
  const result = [...states];
  const replaceable = result.map((state) => shared.has(state));
  const applied = [];
  for (const className of chain) {
    const layer = classLayers.get(className);
    if (!layer) continue;
    const replaced = [];
    for (const entry of layer) {
      const index = result.findIndex((state) => state.name === entry.name);
      if (index === -1 || !replaceable[index]) continue;
      result[index] = entry;
      replaced.push(entry.name);
    }
    applied.push({ class: className, states: replaced });
  }
  return { states: result, applied };
}

function offsetsOf(state) {
  if (!state || state.unsupported) return [];
  return ['expect', 'expectGun'].flatMap((field) => {
    const offset = state[field] && state[field].offset;
    if (!offset) return [];
    return OFFSET_KEYS.filter((key) => key in offset).map((key) => ({ field, key, path: offset[key] }));
  });
}

export function offsetPaths(states) {
  return [...new Set(states.flatMap((state) => offsetsOf(state).map((entry) => entry.path)))];
}

export function resolveOffsets(states, fields, className = 'the bro') {
  const problems = [];
  const used = {};
  const resolved = states.map((state) => {
    const wanted = offsetsOf(state);
    if (wanted.length === 0) return state;
    const copy = { ...state };
    for (const { field, key, path: fieldPath } of wanted) {
      const read = fields[fieldPath];
      if (!read || !Number.isInteger(read.value)) {
        problems.push(`${state.name}: ${field}.offset.${key} names ${fieldPath}, but ${className} ${read?.problem ?? 'gave no value for it'}`);
        continue;
      }
      used[fieldPath] = read.value;
      const expect = { ...copy[field] };
      if (key === 'row') expect.row += read.value;
      else if ('col' in expect) expect.col += read.value;
      else expect.cols = expect.cols.map((col) => col + read.value);
      copy[field] = expect;
    }
    for (const field of ['expect', 'expectGun']) {
      if (copy[field] && copy[field].offset) {
        const { offset, ...rest } = copy[field];
        copy[field] = rest;
      }
    }
    return copy;
  });
  if (problems.length > 0) {
    throw new Error(`The expectation offsets could not be read off ${className}, so nothing was swept:\n  ${problems.join('\n  ')}`);
  }
  return { states: resolved, offsets: used };
}

const csQuoted = (text) => `"\\"" + ${text} + "\\""`;

export const PROBE_MARK = '// animation-capture class probe';

export function probeCode({ player, paths }) {
  const fail = (message) => `return "{\\"error\\":" + ${csQuoted(message)} + "}";`;
  return [
    PROBE_MARK,
    `if (HeroController.players == null || HeroController.players.Length <= ${player}) ${fail(csString(`HeroController.players has no slot ${player}`))}`,
    `var slot = HeroController.players[${player}];`,
    `if (slot == null) ${fail(csString(`no player in slot ${player}`))}`,
    `if (slot.character == null) ${fail(csString(`player ${player} has no character`))}`,
    'TestVanDammeAnim character = slot.character;',
    'System.Type type = character.GetType();',
    'System.Text.StringBuilder json = new System.Text.StringBuilder("{\\"classes\\":[");',
    'for (System.Type t = type; t != null && t != typeof(UnityEngine.MonoBehaviour); t = t.BaseType) {',
    '  if (t != type) json.Append(",");',
    `  json.Append(${csQuoted('t.Name')});`,
    '}',
    'json.Append("]");',
    'try {',
    '  System.Reflection.PropertyInfo current = type.GetProperty("CurrentVariant");',
    '  System.Reflection.PropertyInfo infoProperty = type.GetProperty("Info");',
    '  object info = current == null || infoProperty == null ? null : infoProperty.GetValue(character, null);',
    '  System.Reflection.FieldInfo count = info == null ? null : info.GetType().GetField("VariantCount");',
    '  if (count != null && current.PropertyType == typeof(int) && count.FieldType == typeof(int) && (int)count.GetValue(info) > 1)',
    '    json.Append(",\\"variant\\":" + (int)current.GetValue(character, null) + ",\\"variants\\":" + (int)count.GetValue(info));',
    '} catch (System.Reflection.AmbiguousMatchException) { }',
    'json.Append(",\\"fields\\":{");',
    `string[] paths = new string[] { ${paths.map((entry) => csString(entry)).join(', ')} };`,
    'for (int i = 0; i < paths.Length; i++) {',
    '  int dot = paths[i].IndexOf(\'.\');',
    '  string name = dot < 0 ? paths[i] : paths[i].Substring(0, dot);',
    '  string part = dot < 0 ? null : paths[i].Substring(dot + 1);',
    '  System.Reflection.FieldInfo field = HarmonyLib.AccessTools.Field(type, name);',
    '  if (field == null) field = HarmonyLib.AccessTools.Field(type, "_" + name);',
    '  string entry;',
    '  if (field == null) entry = "{\\"problem\\":\\"has no field " + name + "\\"}";',
    '  else if (part == null && field.FieldType == typeof(int)) entry = "{\\"value\\":" + (int)field.GetValue(character) + "}";',
    '  else if (part != null && field.FieldType == typeof(UnityEngine.Vector2Int)) {',
    '    UnityEngine.Vector2Int vector = (UnityEngine.Vector2Int)field.GetValue(character);',
    '    entry = "{\\"value\\":" + (part == "x" ? vector.x : vector.y) + "}";',
    '  }',
    '  else entry = "{\\"problem\\":\\"holds " + name + " as a " + field.FieldType.Name + ", not " + (part == null ? "an int" : "a Vector2Int") + "\\"}";',
    `  if (i > 0) json.Append(",");`,
    `  json.Append(${csQuoted('paths[i]')}).Append(":").Append(entry);`,
    '}',
    'return json.Append("}}").ToString();',
  ].join('\n');
}

export async function probeBro(client, { player, paths }) {
  const reply = await expectOk(client, 'execute_code', { code: probeCode({ player, paths }) });
  let probe = null;
  try {
    probe = JSON.parse(reply && reply.result);
  } catch {
    probe = null;
  }
  if (!probe || typeof probe !== 'object') {
    throw new Error(`The class probe of player ${player}'s bro answered ${JSON.stringify(reply && reply.result)}, so nothing was swept`);
  }
  if (typeof probe.error === 'string') throw new Error(`The class probe could not read player ${player}'s bro (${probe.error}), so nothing was swept`);
  if (!Array.isArray(probe.classes) || probe.classes.length === 0 || !probe.fields || typeof probe.fields !== 'object') {
    throw new Error(`The class probe of player ${player}'s bro answered ${JSON.stringify(probe)}, so nothing was swept`);
  }
  const variant = Number.isInteger(probe.variant) && Number.isInteger(probe.variants) ? { index: probe.variant, count: probe.variants } : null;
  return { className: probe.classes[0], chain: [...probe.classes].reverse(), fields: probe.fields, variant };
}

function exclusionGates(state, { includeLethal, allowSideEffects }) {
  const gates = [];
  if (state.lethal && includeLethal !== true) gates.push({ reason: state.lethalReason, flag: 'includeLethal' });
  if (state.needsSideEffects && allowSideEffects !== true) gates.push({ reason: state.needsSideEffects, flag: 'allowSideEffects' });
  return gates;
}

export function partitionExcluded(states, options = {}) {
  const held = (state) => exclusionGates(state, options).length > 0;
  return { states: states.filter((state) => !held(state)), excluded: states.filter(held) };
}

export function exclusionLine(state, options = {}) {
  const gates = exclusionGates(state, options);
  const flags = gates.map((gate) => `${gate.flag}: true`).join(' and ');
  return `${gates.map((gate) => gate.reason).join('; ')}; set ${flags} to sweep it`;
}

export function stripCollisions(states) {
  const byFile = new Map();
  for (const state of states) {
    const file = stripName(state.name).toLowerCase();
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(state.name);
  }
  return [...byFile.entries()].filter(([, names]) => names.length > 1)
    .map(([file, names]) => `${names.map((name) => `"${name}"`).join(' and ')} would both write ${file}`);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cancelableSleep(sleep, signal) {
  if (!signal) return sleep;
  return async (ms) => {
    throwIfCanceled(signal);
    let wake;
    const aborted = new Promise((resolve) => { wake = resolve; });
    signal.addEventListener('abort', wake, { once: true });
    try {
      await Promise.race([sleep(ms), aborted]);
    } finally {
      signal.removeEventListener('abort', wake);
    }
    throwIfCanceled(signal);
  };
}

function throwIfCanceled(signal) {
  if (signal?.aborted) throw canceledError('capture_animations');
}

async function readIfPresent(file) {
  try {
    return await fs.readFile(file, 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function statSignature(file) {
  try {
    const stat = await fs.stat(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

export function gameWatch(isRunning) {
  let sawAlive = false;
  return async () => {
    if (!isRunning) return false;
    let alive = null;
    try {
      alive = await isRunning();
    } catch {
      alive = null;
    }
    if (alive === true) sawAlive = true;
    return alive === false && sawAlive;
  };
}

export class GameGoneError extends Error {}

const STOOD_DOWN = 'The MCP server shut down mid-sweep, and its own teardown takes the sweep out of the game.';

async function localSentinel(dir, progressFile) {
  return {
    error: await readIfPresent(path.join(dir, ERROR_FILE)),
    done: (await readIfPresent(path.join(dir, DONE_FILE))) !== null,
    progress: progressFile ? await statSignature(progressFile) : null,
  };
}

export async function waitForSentinel({
  dir,
  timeoutMs,
  pollMs = 500,
  sleep = delay,
  now = Date.now,
  isRunning = null,
  progressFile = null,
  probe = null,
  stopped = () => false,
}) {
  const look = probe ?? (() => localSentinel(dir, progressFile));
  let deadline = now() + timeoutMs;
  let progress = probe ? undefined : progressFile ? await statSignature(progressFile) : null;
  const gone = gameWatch(isRunning);

  for (;;) {
    if (stopped()) return { status: 'stopped', message: STOOD_DOWN };
    const seen = await look();
    // Error first: a failed sweep never writes done, and a stale done must not mask it
    if (seen && seen.error !== null) {
      return { status: 'error', message: seen.error.trim() || 'The script reported an unspecified failure' };
    }
    if (seen && seen.done) return { status: 'done' };

    if (await gone()) {
      return {
        status: 'game-gone',
        message: `The game stopped while the sweep was running; nothing more will be written to ${dir}`,
      };
    }

    if (seen && (probe || progressFile)) {
      if (progress === undefined) {
        progress = seen.progress;
      } else if (seen.progress !== progress) {
        progress = seen.progress;
        deadline = now() + timeoutMs;
      }
    }

    if (now() >= deadline) {
      return {
        status: 'timeout',
        message: `No ${DONE_FILE} or ${ERROR_FILE} in ${dir} after ${Math.round(timeoutMs / 1000)}s without progress`,
      };
    }
    await sleep(pollMs);
  }
}

export function playerSlots(state) {
  const players = state && typeof state === 'object' ? state.players : null;
  return Array.isArray(players) ? players : null;
}

export function slotOf(state, player) {
  const slots = playerSlots(state);
  if (slots === null) return null;

  const slot = slots.find((entry) => entry && entry.playerIndex === player);
  return slot === undefined ? null : slot;
}

export function levelIsReady(state, player = 0, levelIndex = null) {
  if (!state || state.isInGame !== true || state.levelFinished === true) return false;
  if (levelIndex !== null && state.levelIndex !== levelIndex) return false;

  const slot = slotOf(state, player);
  return slot !== null && slot.isAlive === true;
}

export function sweepableProblem(state, player = 0) {
  if (playerSlots(state) === null) return describeGameState(state);
  if (state.isInGame !== true) return `no level is being played (scene ${state.scene ?? 'unknown'})`;
  if (state.levelFinished === true) return 'the level has finished';
  if (state.pauseState && state.pauseState !== 'UnPaused') return `the game is paused (${state.pauseState})`;

  const slot = slotOf(state, player);
  if (slot === null) return `no player in slot ${player}`;
  if (slot.state !== 'alive') return `player ${player} is ${slot.state ?? 'not alive'}`;
  if (slot.piloting) return `player ${player} is piloting ${slot.piloting}`;
  return null;
}

export function describeGameState(state) {
  const slots = playerSlots(state);
  // No list at all is the interesting failure: it means this reads the payload wrong, so hand back
  // enough of it to see that rather than a tidy summary of nothing
  if (slots === null) return `no players array in ${JSON.stringify(state ?? null).slice(0, 200)}`;

  const live = slots.filter((entry) => entry && entry.isAlive === true).length;
  const indexes = slots.map((entry) => (entry ? entry.playerIndex : entry)).join(',');
  const names = slots.map((entry) => (entry ? entry.broName : entry)).join(',');
  return `scene=${state.scene ?? 'unknown'} players=${slots.length} live=${live} `
    + `playerIndex=[${indexes}] broName=[${names}]`;
}

// `before` is null once the swap_bro reply has already confirmed the change, leaving only liveness.
export function swapLanded(state, player, before) {
  const slot = slotOf(state, player);
  if (slot === null || slot.isAlive !== true) return false;

  // Nothing was in the slot to begin with, so anything alive in it now is the swap
  if (!before) return true;
  return slot.broName !== before.broName;
}

export function describeSlot(slot) {
  if (!slot) return 'no player';
  return `${slot.broName} (${slot.className}), isAlive=${slot.isAlive}`;
}

// A held game advances only as fast as the host runs it
function waitOver({ now, timeoutMs, pollMs, held = null, spent = { ms: 0, polls: 0 } }) {
  const startedAt = now() - spent.ms;
  const polls = held?.() ? Math.ceil(timeoutMs / Math.max(1, pollMs)) : 0;
  return () => {
    spent.ms = now() - startedAt;
    spent.polls += 1;
    return spent.ms >= timeoutMs && spent.polls > polls;
  };
}

async function pollGameState({ client, timeoutMs, pollMs, sleep, now, held = null, spent, isRunning, ready, unmet, during, nudge = null }) {
  const over = waitOver({ now, timeoutMs, pollMs, held, spent });
  const gone = gameWatch(isRunning);
  let last = null;

  for (;;) {
    try {
      last = await client.sendCommand('game_state', {});
      if (ready(last)) return last;
    } catch (err) {
      last = { error: err.message };
    }

    if (await gone()) throw new GameGoneError(`The game stopped while the sweep was ${during}`);
    if (over()) {
      throw new Error(`${unmet(Math.round(timeoutMs / 1000), last)}; last game_state: ${describeGameState(last)}`);
    }
    if (nudge) await nudge(last);
    await sleep(pollMs);
  }
}

async function pressPastCutscene({ client, player, state, cutscene, now }) {
  if (!state || state.pauseState !== 'CutscenePause') return;
  const clock = cutscene.clock ?? now;
  // The game ignores a skip pressed in a cutscene's first second of game time (SkippableCutsceneControl.delayBeforeSkippable)
  if (cutscene.pressedAt != null && clock() - cutscene.pressedAt < CUTSCENE_REPRESS_MS) return;

  cutscene.presses = (cutscene.presses || 0) + 1;
  cutscene.pressedAt = clock();
  try {
    const result = await client.sendCommand('simulate_input', { ...CUTSCENE_PRESS, player });
    cutscene.error = result && result.success === false ? result.error || 'refused' : null;
  } catch (err) {
    cutscene.error = err.message;
  }
}

function describePresses(cutscene) {
  if (!cutscene || !cutscene.presses) return '';
  const times = cutscene.presses === 1 ? 'once' : `${cutscene.presses} times`;
  return `; start was pressed ${times} to dismiss a cutscene${cutscene.error ? `, the last press answering: ${cutscene.error}` : ''}`;
}

export async function dismissCutscene({
  client,
  player = 0,
  timeoutMs,
  settleMs = 0,
  pollMs = 500,
  sleep = delay,
  now = Date.now,
  held = null,
  isRunning = null,
  cutscene,
}) {
  const over = waitOver({ now, timeoutMs, pollMs, held });
  const gone = gameWatch(isRunning);
  let pressed = false;

  for (;;) {
    let state = null;
    try {
      state = await client.sendCommand('game_state', {});
    } catch {
      state = null;
    }

    if (!state || state.pauseState !== 'CutscenePause') {
      if (!pressed) return state;
      pressed = false;
      if (settleMs > 0) await sleep(settleMs);
      continue;
    }

    if (await gone()) throw new GameGoneError('The game stopped while the sweep was dismissing a cutscene');
    if (over()) {
      throw new Error(`Nothing was swept: after ${Math.round(timeoutMs / 1000)}s the game is paused (CutscenePause)`
        + `${describePresses(cutscene)}; last game_state: ${describeGameState(state)}`);
    }
    await pressPastCutscene({ client, player, state, cutscene, now });
    pressed = true;
    await sleep(pollMs);
  }
}

export function waitForLevel({
  client,
  player = 0,
  levelIndex = null,
  timeoutMs,
  pollMs = 500,
  sleep = delay,
  now = Date.now,
  held = null,
  isRunning = null,
}) {
  return pollGameState({
    client,
    timeoutMs,
    pollMs,
    sleep,
    now,
    held,
    isRunning,
    during: 'waiting for the level to load',
    ready: (state) => levelIsReady(state, player, levelIndex),
    unmet: (seconds) => `The game never reported ${levelIndex === null ? 'a level' : `level index ${levelIndex}`} in play with a live player in slot ${player} after ${seconds}s`,
  });
}

export async function waitForSweepable({
  client,
  player = 0,
  timeoutMs,
  pollMs = 500,
  sleep = delay,
  now = Date.now,
  held = null,
  isRunning = null,
  cutscene = null,
  settleMs = 0,
}) {
  const spent = { ms: 0, polls: 0 };
  let settledAfter = cutscene ? cutscene.presses || 0 : 0;
  for (;;) {
    const state = await pollGameState({
      client,
      timeoutMs,
      pollMs,
      sleep,
      now,
      held,
      spent,
      isRunning,
      during: 'waiting for the bro to be sweepable',
      ready: (candidate) => sweepableProblem(candidate, player) === null,
      unmet: (_, last) => `Nothing was swept: after ${Math.round(timeoutMs / 1000)}s ${last && last.error ? 'game_state still fails' : sweepableProblem(last, player)}${describePresses(cutscene)}`,
      nudge: cutscene ? (last) => pressPastCutscene({ client, player, state: last, cutscene, now }) : null,
    });
    if (!cutscene || (cutscene.presses || 0) === settledAfter || settleMs <= 0) return state;
    settledAfter = cutscene.presses;
    await sleep(settleMs);
  }
}

function dismissSettleMs(options) {
  return options.level ? options.settleMs || 0 : DEFAULT_SETTLE_MS;
}

// The slot is polled until it holds a live character other than `before`, when one is given. A slot
// that never changes comes back as landed:false rather than thrown, leaving the caller to say what an
// unconfirmed swap means to it.
export async function waitForSwap({
  client,
  player = 0,
  before,
  timeoutMs,
  pollMs = 500,
  sleep = delay,
  now = Date.now,
  held = null,
  isRunning = null,
}) {
  const over = waitOver({ now, timeoutMs, pollMs, held });
  const gone = gameWatch(isRunning);
  let last = null;

  for (;;) {
    try {
      last = await client.sendCommand('game_state', {});
      if (swapLanded(last, player, before)) return { landed: true, slot: slotOf(last, player) };
    } catch (err) {
      last = { error: err.message };
    }

    if (await gone()) throw new GameGoneError('The game stopped while the sweep was waiting for the bro swap');
    if (over()) {
      // The state comes back too: a game that stopped answering leaves nothing in the slot, and the
      // error that ended the polling is the only thing that says why
      return { landed: false, slot: slotOf(last, player), state: last, seconds: Math.round(timeoutMs / 1000) };
    }
    await sleep(pollMs);
  }
}

export async function confirmBro({ client, player = 0, bro }) {
  const reply = await client.sendCommand('list_bros', { playerNum: player });
  if (!reply || reply.success === false) {
    throw new Error(`list_bros could not confirm the swap to "${bro}": ${(reply && reply.error) || 'no reply'}`);
  }
  const current = typeof reply.currentBro === 'string' ? reply.currentBro : null;
  if (current === null || current.trim().toLowerCase() !== bro.trim().toLowerCase()) {
    throw new Error(
      `Slot ${player} holds ${current === null ? 'no bro list_bros can name' : `"${current}"`} after the swap to "${bro}", `
        + 'so nothing was swept',
    );
  }
  return current;
}

function compressRanges(values) {
  const sorted = [...new Set(values)].sort((a, b) => a - b);
  const ranges = [];

  for (const value of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && value === last[1] + 1) last[1] = value;
    else ranges.push([value, value]);
  }

  return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(',');
}

function isCarried(cell) {
  return cell && cell.written === 'carried';
}

// compressRanges is for display only: it sorts and dedupes, so it cannot tell a correct walk from
// the same columns in the wrong order or with a step repeated. cellSequence keeps the order.
export function cellSequence(frames, key) {
  const sequence = [];

  for (const frame of frames || []) {
    const cell = frame && frame[key];
    if (!cell || typeof cell.row !== 'number' || typeof cell.col !== 'number' || cell.enabled === false || isCarried(cell)) {
      sequence.push(null);
      continue;
    }
    sequence.push([cell.row, cell.col]);
  }
  return sequence;
}

export function expectedSequence(state, field = 'expect') {
  const expect = state && state[field];
  const values = state && state.step && state.step.values;
  if (!expect || !Array.isArray(values) || typeof expect.row !== 'number') return null;

  if ('col' in expect) {
    if (!Number.isInteger(expect.col) || 'cols' in expect) return null;
    return values.map(() => [expect.row, expect.col]);
  }
  if (!Array.isArray(expect.cols)) return null;

  const [from, to] = expect.cols;
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  if (Math.abs(to - from) + 1 !== values.length) return null;

  const direction = to >= from ? 1 : -1;
  return values.map((_, index) => [expect.row, from + direction * index]);
}

export function sameSequence(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
  if (actual.length !== expected.length) return false;

  return actual.every((cell, index) => {
    const wanted = expected[index];
    return Array.isArray(cell) && cell[0] === wanted[0] && cell[1] === wanted[1];
  });
}

export function describeCells(frames, key, sheet) {
  const rows = new Map();

  for (const frame of frames || []) {
    const cell = frame && frame[key];
    if (!cell || typeof cell.row !== 'number' || typeof cell.col !== 'number') continue;
    // A deactivated gun still carries the cell it was last pointed at; it is not on screen
    if (cell.enabled === false) continue;
    if (!rows.has(cell.row)) rows.set(cell.row, []);
    rows.get(cell.row).push(cell.col);
  }

  if (rows.size === 0) return '';
  return [...rows.entries()]
    .map(([row, cols]) => `${sheet} row ${row} cols ${compressRanges(cols)}`)
    .join('; ');
}

export function describeExpectation(expect, defaultSheet = 'main') {
  if (!expect || typeof expect.row !== 'number') return '';
  const sheet = expect.sheet || defaultSheet;
  if ('col' in expect) return `${sheet} row ${expect.row} col ${expect.col} held`;
  if (!Array.isArray(expect.cols)) return '';
  const [from, to] = expect.cols;
  const cols = from === to ? `${from}` : `${from}-${to}`;
  return `${sheet} row ${expect.row} cols ${cols}`;
}

// The reason on a knownMismatch entry only ever excuses its last step. Everything before that must
// still walk the expected columns in order, or the state is really broken and the known reason is
// just a footnote. A one-column expectation is all terminal step, so there is nothing left to vouch
// for it and it can never be excused — hence the length guard.
export function knownMismatchHolds(frames, state) {
  const walk = expectedSequence(state);
  if (walk === null || walk.length < 2) return false;

  const actual = cellSequence(frames, 'body');
  if (actual.length !== walk.length) return false;

  return sameSequence(actual.slice(0, -1), walk.slice(0, -1));
}

export function contributionOf(frames) {
  const judged = (frames || []).filter((frame) => frame && typeof frame.contributed === 'boolean');
  const contributed = judged.filter((frame) => frame.contributed).length;
  const empty = judged.filter((frame) => !frame.contributed && frame.cellEmpty === true).length;
  return { judged: judged.length, contributed, empty, failed: judged.length - contributed - empty };
}

function contributionFigure({ judged, contributed, empty }) {
  return `${contributed}/${judged}${empty > 0 ? ` (${empty} empty)` : ''}`;
}

function framesWhere(frames, test) {
  const steps = [];
  (frames || []).forEach((frame, index) => { if (frame && test(frame)) steps.push(index); });
  return steps;
}

export function carriedGunFrames(frames) {
  return framesWhere(frames, (frame) => frame.gun && frame.gun.enabled !== false && isCarried(frame.gun));
}

export function emptyCellFrames(frames) {
  return {
    body: framesWhere(frames, (frame) => frame.bodyCellEmpty === true),
    gun: framesWhere(frames, (frame) => frame.gunCellEmpty === true),
  };
}

const LEVEL_KINDS = ['blocks', 'units', 'doodads'];

function levelChangeEntries(record) {
  const changes = record && record.levelChanges;
  if (!changes || typeof changes !== 'object') return 0;
  return LEVEL_KINDS.reduce((sum, kind) => sum + (Array.isArray(changes[kind]) ? changes[kind].length : 0), 0);
}

export function describeLevelChanges(changes) {
  const parts = [];
  for (const kind of LEVEL_KINDS) {
    const entries = changes && Array.isArray(changes[kind]) ? changes[kind] : [];
    if (entries.length === 0) continue;
    const counts = new Map();
    for (const entry of entries) counts.set(entry.change, (counts.get(entry.change) || 0) + 1);
    parts.push(`${kind}: ${[...counts.entries()].map(([change, count]) => `${count} ${change}`).join(', ')}`);
  }
  return parts.join('; ');
}

function describeCalls(entries) {
  return (entries || []).map((entry) => {
    const hits = typeof entry.hits === 'number' ? `, ${entry.hits} hit` : '';
    return `${entry.method} ×${entry.calls}${hits}`;
  }).join(', ');
}

export function buildReport({ capture, states, outDir, options }) {
  const byName = new Map(states.map((state) => [state.name, state]));
  const records = (capture && capture.states) || [];
  const bro = (capture && capture.bro) || {};
  const broLabel = [bro.customName, bro.type, bro.heroType].filter(Boolean).join(' / ') || options?.broClass || 'unknown';

  const captured = [];
  const skipped = [];

  for (const record of records) {
    const state = byName.get(record.name) || {};
    if (record.skipped) {
      skipped.push({ name: record.name, reason: record.skipped, note: state.note || '', contribution: contributionOf(record.frames) });
      continue;
    }

    const sheet = (state.expect && state.expect.sheet) || 'main';
    const gunSheet = (state.expectGun && state.expectGun.sheet) || 'gun';
    const body = describeCells(record.frames, 'body', sheet);
    const expected = [describeExpectation(state.expect), describeExpectation(state.expectGun, 'gun')]
      .filter(Boolean)
      .join('; ');

    // An expectation that yields no walk is malformed, not absent: nothing can satisfy it. A state
    // that states both has to walk both — a gun expectation is the only check on a state whose body
    // row is the one it would address anyway.
    const verdict = (field, key) => {
      const walk = expectedSequence(state, field);
      if (walk === null) return state[field] ? false : null;
      return sameSequence(cellSequence(record.frames, key), walk);
    };
    const bodyMatches = verdict('expect', 'body');
    const gunMatches = verdict('expectGun', 'gun');
    const matches = bodyMatches === null && gunMatches === null
      ? null
      : bodyMatches !== false && gunMatches !== false;

    // A knownMismatch only ever excuses the body's terminal step, so it cannot cover a gun that
    // walked somewhere else
    const known = state.knownMismatch && gunMatches !== false && knownMismatchHolds(record.frames, state)
      ? state.knownMismatch
      : null;
    captured.push({
      name: record.name,
      frames: (record.frames || []).length,
      body,
      gun: describeCells(record.frames, 'gun', gunSheet),
      expected,
      matches,
      knownMismatch: known,
      knownReason: state.knownMismatch || null,
      offscreen: (record.frames || []).some((frame) => frame && frame.offscreen),
      contribution: contributionOf(record.frames),
      strip: path.join(outDir, stripName(record.name)),
    });
  }

  const knownMismatches = captured.filter((entry) => entry.matches === false && entry.knownMismatch);
  const mismatched = captured.filter((entry) => entry.matches === false && !entry.knownMismatch);

  // A state whose after methods threw keeps its frames and its verdict; the teardown failure rides
  // on the record and is listed here. The game reports it too, so the same text is not repeated.
  const errors = [...((capture && capture.errors) || [])];
  for (const record of records) {
    const problem = record && record.afterError;
    if (typeof problem === 'string' && problem !== '' && !errors.includes(problem)) errors.push(problem);
  }

  const erroredStates = new Set();
  for (const record of records) {
    if (!record) continue;
    if ((typeof record.skipped === 'string' && record.skipped.startsWith('error: '))
      || (typeof record.afterError === 'string' && record.afterError !== '')
      || typeof record.clockDisturbed === 'number'
      || (Array.isArray(record.nonFinite) && record.nonFinite.length > 0)) erroredStates.add(record.name);
  }
  for (const message of errors) {
    const named = /^state '(.*?)'[: ]/.exec(message);
    if (named) erroredStates.add(named[1]);
  }

  const excluded = (options && options.excluded) || [];

  const contributionTotals = records.map((record) => contributionOf(record.frames));
  const contributionChecked = contributionTotals.some((entry) => entry.judged > 0);
  const contributionFailures = contributionTotals.reduce((sum, entry) => sum + entry.failed, 0);

  const empties = records
    .map((record) => ({ name: record.name, ...emptyCellFrames(record.frames) }))
    .filter((entry) => entry.body.length > 0 || entry.gun.length > 0);
  const emptyFrames = records.reduce((sum, record) => sum + framesWhere(
    record.frames,
    (frame) => frame.bodyCellEmpty === true || frame.gunCellEmpty === true,
  ).length, 0);

  const carried = records
    .map((record) => ({ name: record.name, frames: carriedGunFrames(record.frames) }))
    .filter((entry) => entry.frames.length > 0);
  const carriedFrames = carried.reduce((sum, entry) => sum + entry.frames.length, 0);

  const retired = records
    .filter((record) => record && Array.isArray(record.retired) && record.retired.length > 0)
    .map((record) => ({ name: record.name, objects: record.retired }));
  const retiredObjects = retired.reduce(
    (sum, entry) => sum + entry.objects.reduce((count, object) => count + (Number(object.count) || 0), 0),
    0,
  );

  const levelChanged = records.filter((record) => levelChangeEntries(record) > 0);
  const firstLevelChange = levelChanged.length > 0 ? levelChanged[0].name : null;
  const calls = records.filter((record) => (Array.isArray(record.suppressed) && record.suppressed.length > 0)
    || (Array.isArray(record.damageCalls) && record.damageCalls.length > 0));

  const notFetched = (options && options.notFetched) || [];
  const unlisted = notFetched.some((entry) => entry.folder);
  const captureUnfetched = unlisted || notFetched.some((entry) => /[\\/]capture\.json$/.test(entry.gamePath));
  const params = capture && capture.params ? capture.params : null;
  const sideEffects = (params ? params.allowSideEffects : options && options.allowSideEffects) === true;
  const only = options && Array.isArray(options.only) ? options.only : null;

  const lines = [
    `# Animation capture — ${broLabel}`,
    '',
    `- Output: ${outDir}`,
    `- States: ${captured.length} captured, ${skipped.length} skipped, ${excluded.length} excluded`,
  ];
  if (only) lines.push(`- Only: ${only.length} of ${options.mergedCount ?? states.length} states`);
  lines.push(`- Side effects: ${sideEffects ? 'allowed' : 'suppressed'}`);
  if (capture && capture.complete === false) {
    lines.push(`- Capture incomplete: the sweep stopped after ${records.length} of ${states.length} states`);
  }
  lines.push(
    `- Cell mismatches against the state list: ${mismatched.length}`,
    `- States that errored mid-sweep: ${erroredStates.size}`,
    `- First level change: ${firstLevelChange ?? 'none'}`,
  );
  if (contributionChecked) lines.push(`- Frames the character contributed no pixel to: ${contributionFailures}`);
  if (emptyFrames > 0) lines.push(`- Frames addressing empty sheet cells: ${emptyFrames}`);
  lines.push(`- Frames with a carried-over gun cell: ${carriedFrames}`);
  if (retiredObjects > 0) lines.push(`- Objects retired between states: ${retiredObjects}`);
  if (unlisted) lines.push("- Files not fetched from the game's machine: all of them, since the sweep's folder could not be listed");
  else if (notFetched.length > 0) lines.push(`- Files not fetched from the game's machine: ${notFetched.length}`);
  if (options && options.bro) lines.push(`- Requested bro: ${options.bro}`);
  if (options && options.variant) lines.push(`- Variant: ${options.variant.index} of ${options.variant.count}`);
  if (options && Array.isArray(options.classLayers)) {
    const layers = options.classLayers.map((layer) => `${layer.class} (${layer.states.length > 0 ? layer.states.join(', ') : 'no state replaced'})`);
    lines.push(`- Class layers applied: ${layers.length > 0 ? layers.join('; ') : 'none'}`);
  }
  if (options && options.offsets && typeof options.offsets === 'object') {
    const used = Object.entries(options.offsets).map(([field, value]) => `${field} = ${value}`);
    lines.push(`- Offsets: ${used.length > 0 ? used.join(', ') : 'none'}`);
  }
  if (options && options.classMismatch) lines.push(`- Class mismatch: ${options.classMismatch}`);
  const presses = (options && options.cutscenePresses) || 0;
  if (presses > 0) lines.push(`- Cutscene dismissed before the sweep: start pressed ${presses === 1 ? 'once' : `${presses} times`}`);
  lines.push('');

  lines.push(`## Captured (${captured.length})`, '');
  if (captured.length === 0) {
    lines.push('_none_', '');
  } else {
    const showContribution = captured.some((entry) => entry.contribution.judged > 0);
    lines.push(`| State | Frames |${showContribution ? ' Contributed |' : ''} Body cells | Gun cells | Expected | Strip |`);
    lines.push(`| --- | --- |${showContribution ? ' --- |' : ''} --- | --- | --- | --- |`);
    for (const entry of captured) {
      const flag = entry.matches ? '✓' : entry.knownMismatch ? '(known)' : '✗';
      const expected = entry.expected === '' ? '—' : `${entry.expected} ${flag}`;
      const name = entry.offscreen ? `${entry.name} (offscreen frames)` : entry.name;
      const counts = entry.contribution.judged === 0 ? '—' : contributionFigure(entry.contribution);
      const contribution = showContribution ? ` ${counts} |` : '';
      lines.push(`| ${name} | ${entry.frames} |${contribution} ${entry.body || '—'} | ${entry.gun || '—'} | ${expected} | ${entry.strip} |`);
    }
    lines.push('');
  }

  lines.push(`## Known mismatches (${knownMismatches.length})`, '');
  if (knownMismatches.length === 0) {
    lines.push('_none_', '');
  } else {
    for (const entry of knownMismatches) {
      lines.push(`- **${entry.name}** — addressed ${entry.body || 'nothing'}; ${entry.knownMismatch}`);
    }
    lines.push('');
  }

  if (mismatched.length > 0) {
    lines.push(`## Mismatches (${mismatched.length})`, '');
    for (const entry of mismatched) {
      const suffix = entry.knownReason
        ? ` (more than the known terminal-step mismatch: ${entry.knownReason})`
        : '';
      lines.push(`- **${entry.name}** — addressed ${entry.body || 'nothing'}, expected ${entry.expected}${suffix}`);
    }
    lines.push('');
  }

  lines.push(`## Level changes (${levelChanged.length})`, '');
  if (levelChanged.length === 0) {
    lines.push('_none_', '');
  } else {
    for (const record of levelChanged) lines.push(`- **${record.name}** — ${describeLevelChanges(record.levelChanges)}`);
    lines.push('');
  }

  if (calls.length > 0) {
    lines.push(`## Damage calls (${calls.length})`, '');
    for (const record of calls) {
      const parts = [];
      if (record.suppressed && record.suppressed.length > 0) parts.push(`suppressed ${describeCalls(record.suppressed)}`);
      if (record.damageCalls && record.damageCalls.length > 0) parts.push(`ran ${describeCalls(record.damageCalls)}`);
      lines.push(`- **${record.name}** — ${parts.join('; ')}`);
    }
    lines.push('');
  }

  if (carried.length > 0) {
    lines.push(`## Carried-over gun cells (${carried.length})`, '');
    for (const entry of carried) lines.push(`- **${entry.name}** — frames ${compressRanges(entry.frames)}`);
    lines.push('');
  }

  if (empties.length > 0) {
    lines.push(`## Empty sheet cells (${empties.length})`, '');
    for (const entry of empties) {
      const parts = [];
      if (entry.body.length > 0) parts.push(`body frames ${compressRanges(entry.body)}`);
      if (entry.gun.length > 0) parts.push(`gun frames ${compressRanges(entry.gun)}`);
      lines.push(`- **${entry.name}** — ${parts.join('; ')}`);
    }
    lines.push('');
  }

  if (excluded.length > 0) {
    lines.push(`## Excluded (${excluded.length})`, '');
    for (const entry of excluded) {
      lines.push(`- **${entry.name}** — ${exclusionLine(entry, options)}`);
    }
    lines.push('');
  }

  if (errors.length > 0) {
    lines.push(`## Errors (${errors.length})`, '', ...errors.map((message) => `- ${message}`), '');
  }

  lines.push(`## Skipped (${skipped.length})`, '');
  if (skipped.length === 0) {
    lines.push('_none_', '');
  } else {
    for (const entry of skipped) {
      const figure = entry.contribution.judged > 0 ? ` — contributed ${contributionFigure(entry.contribution)}` : '';
      const reason = entry.reason.startsWith('error: ') ? 'errored (see Errors)' : entry.reason;
      lines.push(`- **${entry.name}** — ${reason}${figure}`);
    }
    lines.push('');
  }

  if (retired.length > 0) {
    lines.push(`## Retired between states (${retired.length})`, '');
    for (const entry of retired) {
      const objects = entry.objects.map((object) => `${object.name} ×${object.count}`).join(', ');
      lines.push(`- **${entry.name}** — ${objects}`);
    }
    lines.push('');
  }

  if (unlisted) {
    const folder = notFetched.find((entry) => entry.folder);
    lines.push('## Not fetched', '', `- The sweep's folder ${folder.gamePath} could not be listed, so nothing was fetched: ${folder.reason}`, '');
  } else if (notFetched.length > 0) {
    lines.push(`## Not fetched (${notFetched.length})`, '', ...notFetched.map((entry) => `- ${entry.gamePath} — ${entry.reason}`), '');
  }

  const missing = states
    .filter((state) => !records.some((record) => record.name === state.name))
    .map((state) => state.name);
  if (missing.length > 0 && !captureUnfetched) {
    lines.push(`## Never reached (${missing.length})`, '', ...missing.map((name) => `- ${name}`), '');
  }

  return {
    text: lines.join('\n'),
    summary: {
      captured: captured.length,
      skipped: skipped.length,
      excluded: excluded.length,
      mismatches: mismatched.length,
      errors: erroredStates.size,
      contributionFailures,
      emptyCellFrames: emptyFrames,
      carriedGunFrames: carriedFrames,
      retiredObjects,
      levelChangeStates: levelChanged.length,
      firstLevelChange,
      complete: capture ? capture.complete !== false : false,
      cutscenePresses: presses,
    },
  };
}

export function describeFailure(method, result) {
  const parts = [`${method} failed: ${(result && result.error) || 'unknown error'}`];
  if (result && result.compilerErrors) parts.push(`compiler errors:\n${result.compilerErrors}`);
  const output = linesOf(result && result.output);
  if (output.length > 0) parts.push(`script output:\n${output.join('\n')}`);
  return parts.join('\n');
}

function linesOf(output) {
  if (Array.isArray(output)) return output.map(String);
  if (typeof output === 'string' && output !== '') return output.split('\n');
  return [];
}

const LOG_TAIL_SCAN_BYTES = 4 * 1024 * 1024;

export async function markCaptureLog(resolveLog, withLog = null) {
  if (typeof resolveLog !== 'function') return null;
  const mark = async () => {
    const chosen = await resolveLog();
    return chosen?.path ? await markLogEnd(chosen.path) : null;
  };
  try {
    return await (withLog ? withLog(mark) : mark());
  } catch {
    return null;
  }
}

export async function captureLogTail({ resolveLog, since = null, maxLines = 20, withLog = null } = {}) {
  if (typeof resolveLog !== 'function') return { path: null, lines: [], error: 'no log resolver was supplied' };
  if (!withLog) return logTail(resolveLog, since, maxLines);
  try {
    return await withLog(() => logTail(resolveLog, since, maxLines));
  } catch (err) {
    return { path: since?.path ?? null, lines: [], error: err.message };
  }
}

async function logTail(resolveLog, since, maxLines) {
  let chosen = since;
  if (!chosen) {
    try {
      chosen = await resolveLog();
    } catch (err) {
      return { path: null, lines: [], error: err.message };
    }
  }
  if (!chosen || !chosen.path) return { path: null, lines: [], error: 'no game log found' };

  try {
    const start = since ? await markedStart(since) : 0;
    if (start === null) return { path: chosen.path, lines: [], error: `${chosen.path} is gone` };
    const hits = [];
    let scanned = 0;
    for await (const line of linesBackward(chosen.path, { start, maxLineBytes: 4096 })) {
      if (line.text.includes(LOG_MARKER)) hits.unshift(line.text);
      scanned += Buffer.byteLength(line.text) + 1;
      if (hits.length >= maxLines || scanned >= LOG_TAIL_SCAN_BYTES) break;
    }
    return { path: chosen.path, lines: hits };
  } catch (err) {
    return { path: chosen.path, lines: [], error: err.message };
  }
}

export function formatLogTail(tail) {
  if (!tail) return '';
  if (tail.lines.length > 0) {
    return `Last ${tail.lines.length} ${LOG_MARKER} line(s) from ${tail.path}:\n${tail.lines.join('\n')}`;
  }
  return tail.error
    ? `No ${LOG_MARKER} lines available: ${tail.error}`
    : `No ${LOG_MARKER} lines in ${tail.path} — the script may never have started`;
}

async function expectOk(client, method, params, timeoutMs) {
  const result = await client.sendCommand(method, params, timeoutMs);
  if (result && result.success === false) {
    throw new Error(describeFailure(method, result));
  }
  return result;
}

async function startScript(client, params) {
  const reply = await client.sendCommand('execute_script', params);
  if (reply && reply.success === false) throw new Error(describeFailure('execute_script', { ...reply, error: reply.error && withoutUnloadAdvice(reply.error) }));
}

export async function teardownGame(client, { name = SCRIPT_NAME, speed = null } = {}) {
  const problems = [];
  let unloaded = false;
  try {
    const reply = await client.sendCommand('unload_script', { name });
    unloaded = !(reply && reply.success === false);
    if (!unloaded) problems.push(`unload_script: ${(reply && reply.error) || 'refused'}`);
  } catch (err) {
    problems.push(`unload_script: ${err.message}`);
  }
  if (unloaded) return problems;

  try {
    await client.sendCommand('set_game_speed', { speed: speed > 0 ? speed : 1 });
  } catch (err) {
    problems.push(`set_game_speed: ${err.message}`);
  }
  return problems;
}

export function spawnSeedSource() {
  return includeClasses([
    `public static class CaptureSpawnSeed_${SPAWN_SEED_TOKEN}`,
    '{',
    '    public static void Main()',
    '    {',
    `        LevelSeed.SeedSpawns(true, ${SPAWN_SEED_SALT}, ${PINNED_VARIANT});`,
    '    }',
    '',
    '    public static void Unload()',
    '    {',
    `        LevelSeed.SeedSpawns(false, ${SPAWN_SEED_SALT}, ${PINNED_VARIANT});`,
    '    }',
    '',
    '    // #include LevelSeed',
    '}',
    '',
  ].join('\n'), ['LevelSeed']);
}

export async function removeSpawnSeed(client) {
  const reply = await client.sendCommand('unload_script', { name: SPAWN_SEED_SCRIPT });
  if (reply && reply.success === false) throw new Error(describeFailure('unload_script', reply));
}

export const LIVE_SWEEP_SLOT = 'UnityInspector.AnimationCapture.Live';
export const CLAIM_SLACK_MS = 10000;

function liveRule(token) {
  return [
    `object[] live = System.AppDomain.CurrentDomain.GetData(${csString(LIVE_SWEEP_SLOT)}) as object[];`,
    'string held = null;',
    'if (live != null && live.Length == 2 && (live[0] as UnityEngine.GameObject) != null) held = "" + live[1];',
    `if (live != null && live.Length == 3 && live[0] is string && live[2] is float && (string)live[0] != ${csString(token)}`
      + ' && (float)live[2] > UnityEngine.Time.realtimeSinceStartup) held = "" + live[1];',
  ];
}

const leaseEntry = ({ token, out, leaseMs }) => `new object[] { ${csString(token)}, ${csString(out)}, `
  + `UnityEngine.Time.realtimeSinceStartup + ${(leaseMs / 1000).toFixed(1)}f }`;

export function claimCode(claim) {
  return [
    ...liveRule(claim.token),
    `if (held == null) System.AppDomain.CurrentDomain.SetData(${csString(LIVE_SWEEP_SLOT)}, ${leaseEntry(claim)});`,
    'return held;',
  ].join('\n');
}

export function leaseCode(lease) {
  return [
    ...liveRule(lease.token),
    `bool mine = held == null || (live.Length == 2 && ("" + live[1]) == ${csString(lease.out)});`,
    `if (mine) System.AppDomain.CurrentDomain.SetData(${csString(LIVE_SWEEP_SLOT)}, ${leaseEntry(lease)});`,
    'return mine;',
  ].join('\n');
}

export function releaseStatements(token) {
  return [
    `object[] live = System.AppDomain.CurrentDomain.GetData(${csString(LIVE_SWEEP_SLOT)}) as object[];`,
    `bool mine = live != null && live.Length == 3 && (live[0] as string) == ${csString(token)};`,
    `if (mine) System.AppDomain.CurrentDomain.SetData(${csString(LIVE_SWEEP_SLOT)}, null);`,
  ].join('\n');
}

const LOG_SYNC_CALLS = Math.ceil((2 * LOG_READ_MAX_BYTES) / TRANSFER_MAX_BYTES);

export function remoteSetupMs({ removals = 0, statesBytes = 0 } = {}) {
  const writes = Math.max(1, Math.ceil(statesBytes / WRITE_CHUNK_BYTES));
  return commandTimeout('execute_code') * (removals + writes + LOG_SYNC_CALLS);
}

export function fetchLeaseMs() {
  return commandTimeout('unload_script') + commandTimeout('set_game_speed') + FETCH_LEASE_MS + CLAIM_SLACK_MS;
}

export function claimLeaseMs(options, remote = null) {
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const poll = commandTimeout('game_state');
  const press = commandTimeout('simulate_input', CUTSCENE_PRESS);
  const frames = (ms) => framesOf(ms) * LOCKSTEP_FRAME_ALLOWANCE_MS;
  const wait = timeout + poll + frames(DEFAULT_POLL_MS);
  let ms = commandTimeout('lockstep', { action: 'begin' }) + wait + commandTimeout('execute_code') + commandTimeout('execute_script');
  if (options.level) {
    ms += commandTimeout('go_to_level') + commandTimeout('execute_code')
      + wait + poll + press + wait + frames(options.settleMs || 0);
  }
  if (options.level || options.bro) ms += wait + poll + press + frames(dismissSettleMs(options));
  if (!options.level) ms += poll + 2 * press + frames(DEFAULT_SETTLE_MS);
  if (options.bro) {
    ms += poll + 2 * commandTimeout('swap_bro') + commandTimeout('list_bros') + (options.swapTimeoutMs ?? DEFAULT_SWAP_TIMEOUT_MS) + frames(DEFAULT_POLL_MS)
      + commandTimeout('execute_script') + commandTimeout('unload_script');
  }
  if (remote) ms += remoteSetupMs(remote);
  return ms + CLAIM_SLACK_MS;
}

export async function claimSweep(client, claim) {
  const reply = await expectOk(client, 'execute_code', { code: claimCode(claim) });
  return reply && typeof reply.result === 'string' ? reply.result : null;
}

export async function releaseClaim(client, token) {
  try {
    await client.sendCommand('execute_code', { code: `${releaseStatements(token)}\nreturn mine;` });
  } catch {
  }
}

export function leasedClient(client, { token, out, leaseMs, now = Date.now }) {
  let renewAt = now() + leaseMs / 2;
  return {
    async sendCommand(method, params = {}, timeoutMs = null) {
      const reply = await client.sendCommand(method, params, timeoutMs);
      if (now() >= renewAt) {
        renewAt = now() + leaseMs / 2;
        await client.sendCommand('execute_code', { code: leaseCode({ token, out, leaseMs }) }).catch(() => {});
      }
      return reply;
    },
  };
}

// Every game process of the user shares temporaryCachePath, and a held claim speaks only for this one's runs
export function remoteLeftovers({ root, pid, now, dirs }) {
  const own = String(pid);
  const idle = (entry) => now - entry.newest > LEFTOVER_AGE_MS;
  const runs = (dir, keep) => dir.dirs.filter(keep).map((run) => joinGamePath(joinGamePath(root, dir.name), run.name));
  const earlier = dirs.filter((dir) => dir.name === own).flatMap((dir) => runs(dir, () => true));
  const others = dirs.filter((dir) => dir.name !== own).flatMap((dir) => {
    if (/^\d+$/.test(dir.name)) return runs(dir, idle);
    return idle(dir) ? [joinGamePath(root, dir.name)] : [];
  });
  return [...earlier, ...others].slice(0, LEFTOVER_REMOVALS_PER_RUN);
}

async function fetchSweep(client, { gameOut, out, claim, sweep }) {
  const notFetched = [];
  const bounded = leasedClient(client, { token: claim, out: gameOut, leaseMs: FETCH_LEASE_MS + CLAIM_SLACK_MS });
  try {
    let listing = null;
    try {
      listing = await listRemoteDir(bounded, gameOut);
    } catch (err) {
      notFetched.push({ gamePath: gameOut, reason: err.message, folder: true });
    }
    if (listing) {
      const files = [
        ...listing.files.filter((name) => name === CAPTURE_FILE),
        ...listing.files.filter((name) => name.endsWith('.png')),
      ].map((name) => ({ gamePath: joinGamePath(gameOut, name), localPath: path.join(out, name) }));
      try {
        notFetched.push(...(await pullFiles(bounded, files)).failed);
      } catch (err) {
        notFetched.push(...files.map((file) => ({ gamePath: file.gamePath, reason: err.message })));
      }
    }
    await removeRemoteDir(bounded, gameOut, { pruneParent: true }).catch(() => {});
  } finally {
    await releaseClaim(client, claim);
    if (sweep && !sweep.stopping) sweep.claim = null;
  }
  return notFetched;
}

const CLASS_LAYER_FILE = /^[A-Za-z_][A-Za-z0-9_]*\.json$/;

export async function loadClassLayers(dir = CLASS_LAYERS_DIR) {
  let entries;
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return new Map();
    throw new UsageError(`The class layer folder ${dir} could not be read (${err.code || err.message})`);
  }
  const files = entries.sort();
  const bad = files.filter((file) => !CLASS_LAYER_FILE.test(file));
  if (bad.length > 0) {
    throw new UsageError(`${bad.map((file) => path.join(dir, file)).join(', ')}: a class layer is named after a game class, `
      + 'then .json, and nothing else belongs in its folder');
  }
  const layers = await loadStateLayers(files.map((file) => path.join(dir, file)));
  const shared = new Set((await loadStateLayers(SHARED_STATE_LISTS)).flat().map((state) => state.name));
  const strays = files.flatMap((file, index) => {
    const names = layers[index].filter((state) => !shared.has(state.name)).map((state) => `"${state.name}"`);
    return names.length > 0 ? [`${path.join(dir, file)}: ${names.join(', ')}`] : [];
  });
  if (strays.length > 0) {
    throw new UsageError(`A class layer names a state in neither ${SHARED_STATE_LISTS.map((file) => path.basename(file)).join(' nor ')}, `
      + `so it could never apply:\n  ${strays.join('\n  ')}`);
  }
  return new Map(files.map((file, index) => [file.slice(0, -'.json'.length), layers[index]]));
}

export async function loadStateLayers(statesPaths) {
  const layers = [];

  for (const statesPath of statesPaths) {
    let text;
    try {
      text = await fs.readFile(statesPath, 'utf-8');
    } catch (err) {
      throw new UsageError(err.code === 'ENOENT'
        ? `No state list at ${statesPath}: states names a JSON state list file`
        : `The state list ${statesPath} could not be read (${err.code || err.message})`);
    }
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      throw new UsageError(`The state list ${statesPath} is not valid JSON: ${err.message}`);
    }
    const { states, errors } = validateStates(doc);
    if (errors.length > 0) {
      throw new UsageError(`${statesPath} is not a usable state list:\n  ${errors.join('\n  ')}`);
    }
    layers.push(states);
  }
  return layers;
}

export async function outDirProblem(out) {
  let entries;
  try {
    entries = await fs.readdir(out);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  if (entries.length === 0) return null;
  const mark = entries.includes(OUT_MARKER) ? await readIfPresent(path.join(out, OUT_MARKER)) : null;
  if (mark === OUT_MARKER_TEXT) return null;
  return `${out} already holds files and no ${OUT_MARKER} mark from an earlier sweep, and the sweep deletes every .png `
    + 'in its output directory. Pass a new or empty directory, or one this tool wrote before.';
}

const PROBE_PARAMS_BYTES = 4096;

function refuseCollisions(states) {
  const collisions = stripCollisions(states);
  if (collisions.length > 0) throw new UsageError(`State names collide as strip files: ${collisions.join('; ')}`);
}

function outDirError(out, err) {
  return new UsageError(
    `Could not prepare the output directory ${out} (${err.code || err.message}${err.path && err.path !== out ? ` on ${err.path}` : ''}): `
      + 'out must be a directory this server can create and write',
  );
}

export function sweepParams(options) {
  return {
    allowSideEffects: options.allowSideEffects === true,
    includeLethal: options.includeLethal === true,
    only: Array.isArray(options.only) ? options.only : null,
    states: options.statesPaths,
    level: options.level ? `${options.level.campaignIndex}:${options.level.levelIndex}` : null,
    bro: options.bro ?? null,
    box: options.box ?? DEFAULT_BOX,
    backdrop: options.backdrop ?? null,
  };
}

export async function runCapture(options, gameClient, {
  sleep: injectedSleep = delay,
  pollMs = DEFAULT_POLL_MS,
  remotePollMs = REMOTE_POLL_MS,
  resolveLog = undefined,
  withLog = null,
  isRunning = null,
  sweep = null,
  signal = null,
  classLayersDir = CLASS_LAYERS_DIR,
} = {}) {
  const realSleep = cancelableSleep(injectedSleep, signal);
  const standingDown = () => sweep?.stopping === true;
  const record = (fields) => { if (sweep && !standingDown()) Object.assign(sweep, fields); };
  // Once the shutdown teardown starts it owns every removal, and any command of the sweep's would race it
  const client = {
    get gameConfig() { return gameClient.gameConfig; },
    sendCommand: (method, params, timeoutMs) => (standingDown() ? Promise.reject(new Error(STOOD_DOWN)) : gameClient.sendCommand(method, params, timeoutMs)),
  };
  const hold = { active: false, held: false, frames: 0 };
  const game = {
    get gameConfig() { return client.gameConfig; },
    sendCommand: (method, params, timeoutMs = null) => client.sendCommand(method, params, timeoutMs ?? (hold.held ? commandTimeout(method, params, { lockstep: true }) : null)),
  };
  const sleep = async (ms) => {
    if (!hold.held) return realSleep(ms);
    throwIfCanceled(signal);
    const frames = framesOf(ms);
    if (frames > 0) await advanceFrames(client, frames);
    hold.frames += frames;
    throwIfCanceled(signal);
  };
  const gameIsRunning = isRunning ?? (() => isGameRunning(client.gameConfig ?? undefined));
  const remote = options.remote === true;
  const player = options.player ?? 0;

  const layers = await loadStateLayers(options.statesPaths);
  const all = mergeStates(layers);
  const shared = new Set(layers.filter((_, index) => SHARED_STATE_LISTS.includes(path.resolve(options.statesPaths[index]))).flat());
  const classLayers = await loadClassLayers(classLayersDir);
  const selected = selectOnly(all, options.only);
  refuseCollisions(partitionExcluded(selected, options).states);
  const selectedNames = new Set(selected.map((state) => state.name));
  const candidates = [...classLayers.values()].flat().filter((entry) => selectedNames.has(entry.name));
  const probePaths = offsetPaths([...selected, ...candidates]);
  const statesBound = Buffer.byteLength(JSON.stringify({ params: sweepParams(options), states: [...selected, ...candidates] }, null, 2))
    + PROBE_PARAMS_BYTES;
  let states;
  let excluded;
  let probe = null;
  let appliedLayers = [];
  let offsets = {};

  throwIfCanceled(signal);
  await expectOk(client, 'ping', {});
  const claim = randomBytes(8).toString('hex');
  let gameOut = options.gameOut ?? options.out;
  let leftovers = [];
  if (remote) {
    const cache = await listRemoteDir(client, REMOTE_CAPTURE_DIR, { underCache: true });
    gameOut = joinGamePath(joinGamePath(cache.root, String(cache.pid)), claim);
    leftovers = remoteLeftovers(cache);
  }
  const setup = remote ? { removals: leftovers.length, statesBytes: statesBound } : null;
  const running = await claimSweep(client, { token: claim, out: gameOut, leaseMs: claimLeaseMs(options, setup) });
  if (running !== null) {
    throw new Error(`Another animation-capture sweep or clip recording, into ${running}, holds this game: wait for it to finish. `
      + 'This sweep changed nothing.');
  }
  record({ claim });
  const waitClient = leasedClient(game, { token: claim, out: gameOut, leaseMs: claimLeaseMs(options, setup) });
  const logMark = await markCaptureLog(resolveLog, withLog);
  try {
    await lockstep(client, 'begin');
  } catch (err) {
    await releaseClaim(client, claim);
    throw new Error(lacksLockstep(err)
      ? 'The Unity Inspector Mod in this game lacks lockstep, which a sweep needs so its setup runs the same frames however long it takes in real time: update the mod. This sweep changed nothing.'
      : `Lockstep could not hold the game: ${err.message.replace(/\.$/, '')}. This sweep changed nothing.`);
  }
  Object.assign(hold, { active: true, held: true });
  record({ lockstep: true });

  let levelSeeded = false;
  const releaseHold = async () => {
    if (levelSeeded) {
      levelSeeded = false;
      await expectOk(game, 'execute_code', { code: LEVEL_SEED_UNHOOK_CODE }).then(() => record({ levelSeed: false }), () => {});
    }
    if (hold.active) {
      Object.assign(hold, { active: false, held: false });
      await lockstep(client, 'end').then(() => record({ lockstep: false }), () => {});
    }
  };

  let source;
  let waits;
  let swapResult = null;
  let restoreSpeed;
  let spawnSeeded = false;
  const cutscene = { presses: 0, clock: () => (hold.frames * 1000) / LOCKSTEP_FPS };
  try {
    try {
      await fs.mkdir(options.out, { recursive: true });
      await fs.writeFile(path.join(options.out, OUT_MARKER), OUT_MARKER_TEXT);
      for (const stale of [STATES_COPY_NAME, DONE_FILE, ERROR_FILE, CAPTURE_FILE, REPORT_FILE]) {
        await fs.rm(path.join(options.out, stale), { force: true });
      }
      for (const entry of await fs.readdir(options.out)) {
        if (entry.endsWith('.png')) await fs.rm(path.join(options.out, entry), { force: true });
      }
    } catch (err) {
      throw outDirError(options.out, err);
    }
    if (remote) {
      for (const folder of leftovers) await removeRemoteDir(game, folder, { pruneParent: true }).catch(() => {});
    }

    source = includeClasses(await fs.readFile(SCRIPT_PATH, 'utf-8'), SCRIPT_INCLUDES);
    waits = { client: waitClient, player: options.player, pollMs, sleep, held: () => hold.held, isRunning: gameIsRunning };

    if (options.level) {
      throwIfCanceled(signal);
      levelSeeded = true;
      record({ levelSeed: true });
      await expectOk(game, 'execute_code', { code: `${classSource('LevelSeed')}\nLevelSeed.Hold(${Boolean(options.bro)});` });
      const lease = leaseCode({ token: claim, out: gameOut, leaseMs: claimLeaseMs(options, setup) });
      await installLevelSeed(game, { signal, afterSlice: () => expectOk(game, 'execute_code', { code: lease }) }).catch((err) => {
        throw new Error(`Nothing was swept, since the level seed could not install: ${err.message}`, { cause: err });
      });
      throwIfCanceled(signal);
      await expectOk(game, 'execute_code', { code: `LevelSeed.Set(${SWEEP_LEVEL_SEED});` });
      throwIfCanceled(signal);
      const loaded = await expectOk(game, 'go_to_level', options.level);
      if (loaded && loaded.cutscene) await dismissCutscene({ ...waits, timeoutMs: options.timeoutMs, cutscene });
      await waitForLevel({ ...waits, levelIndex: options.level.levelIndex, timeoutMs: options.timeoutMs });
      if (options.settleMs > 0) await sleep(options.settleMs);
    }

    const looked = options.level || options.bro
      ? await dismissCutscene({ ...waits, timeoutMs: options.timeoutMs, cutscene, settleMs: dismissSettleMs(options) })
      : null;

    if (options.bro) {
      const before = slotOf(looked, options.player);
      const swapParams = { broName: options.bro, playerNum: options.player };
      throwIfCanceled(signal);
      record({ spawnSeed: SPAWN_SEED_SCRIPT });
      spawnSeeded = true;
      await startScript(game, { source: spawnSeedSource(), name: SPAWN_SEED_SCRIPT });
      throwIfCanceled(signal);
      let reply = await game.sendCommand('swap_bro', swapParams);
      if (reply && reply.success === false && reply.reason === 'unreachable') {
        throwIfCanceled(signal);
        reply = await game.sendCommand('swap_bro', { ...swapParams, ignoreUnlocks: true });
      }
      if (reply && reply.success === false) throw new Error(describeFailure('swap_bro', reply));

      // StateModifier.SwapBro reads the new character's GameObject name on the main thread after the swap; the
      // snapshot's own name means the slot already held that bro, and the swap respawned it all the same
      const replyName = reply && typeof reply.objectName === 'string' ? reply.objectName : null;

      if (before && replyName !== null && replyName === before.broName) {
        swapResult = { requested: options.bro, slot: before, alreadyHeld: true };
      } else {
        const swap = await waitForSwap({
          ...waits,
          // A reply that named a different character has settled the change already, leaving liveness;
          // a reply with no name to compare falls back to watching the slot for the change itself
          before: replyName === null ? before : null,
          // Falls back rather than reading undefined: a NaN deadline would poll forever
          timeoutMs: options.swapTimeoutMs ?? DEFAULT_SWAP_TIMEOUT_MS,
        });

        // The already-held case is settled by the reply above, so reaching the cap means the slot
        // never reported the swap landing, and a sweep would file whatever it holds under the bro asked for
        if (!swap.landed) {
          throw new Error(
            `Slot ${options.player} still reports ${describeSlot(swap.slot)} ${swap.seconds}s after swapping to `
              + `"${options.bro}": the swap never landed, so nothing was swept; `
              + `last game_state: ${describeGameState(swap.state)}`,
          );
        }
        swapResult = { requested: options.bro, slot: swap.slot, alreadyHeld: false };
      }
      swapResult.currentBro = await confirmBro({ client: game, player: options.player, bro: options.bro });
    }

    const ready = await waitForSweepable({
      ...waits,
      timeoutMs: options.timeoutMs,
      cutscene: options.level ? null : cutscene,
      settleMs: DEFAULT_SETTLE_MS,
    });
    if (spawnSeeded) {
      await removeSpawnSeed(game);
      spawnSeeded = false;
      record({ spawnSeed: null });
    }
    throwIfCanceled(signal);
    restoreSpeed = typeof ready.timeScale === 'number' && ready.timeScale > 0 ? ready.timeScale : 1;
    record({ scriptName: SCRIPT_NAME, restoreSpeed });

    probe = await probeBro(game, { player, paths: probePaths });
    throwIfCanceled(signal);
    const layered = applyClassLayers(all, shared, probe.chain, classLayers);
    appliedLayers = layered.applied;
    const chosen = partitionExcluded(selectOnly(layered.states, options.only), options);
    refuseCollisions(chosen.states);
    ({ states, offsets } = resolveOffsets(chosen.states, probe.fields, probe.className));
    excluded = chosen.excluded;
    const params = { ...sweepParams(options), class: probe.className, classLayers: appliedLayers, offsets };
    const statesText = JSON.stringify({ params, states }, null, 2);
    try {
      await fs.writeFile(path.join(options.out, STATES_COPY_NAME), statesText);
    } catch (err) {
      throw outDirError(options.out, err);
    }
    if (remote) await writeRemoteFile(game, joinGamePath(gameOut, STATES_COPY_NAME), Buffer.from(statesText));
  } catch (err) {
    if (!(err instanceof GameGoneError)) {
      if (spawnSeeded) {
        await removeSpawnSeed(game).then(() => record({ spawnSeed: null }), () => {});
      }
      await releaseHold();
      await releaseClaim(client, claim);
    }
    throw err;
  }

  let outcome;
  let started = false;
  let notFetched = [];
  try {
    // The script freezes the clock itself: freezing it here first would have it snapshot 0
    const scriptArgs = {
      outDir: gameOut,
      statesFile: joinGamePath(gameOut, STATES_COPY_NAME),
      player: String(options.player),
      claim,
    };
    // Left out unless asked for, so the script's own default stays the single source of truth
    if (options.box !== null && options.box !== undefined) scriptArgs.box = String(options.box);
    if (options.allowSideEffects) scriptArgs.suppress = 'false';
    if (options.backdrop) scriptArgs.backdrop = options.backdrop;
    if (remote) scriptArgs.hold = String(fetchLeaseMs() / 1000);

    try {
      await startScript(client, { source, name: SCRIPT_NAME, args: scriptArgs });
    } catch (err) {
      await releaseHold();
      await releaseClaim(client, claim);
      throw err;
    }
    started = true;
    record({ claim: null });
    // A dropped connection has released lockstep already, and run then reaches a fresh one
    await lockstep(client, 'run').catch(async () => {
      hold.active = false;
      await lockstep(client, 'end');
      record({ lockstep: false });
    });
    hold.held = false;

    const names = { done: DONE_FILE, error: ERROR_FILE, progress: CAPTURE_FILE };
    outcome = await waitForSentinel({
      dir: remote ? gameOut : options.out,
      timeoutMs: options.timeoutMs,
      pollMs: remote ? remotePollMs : pollMs,
      sleep,
      isRunning: gameIsRunning,
      progressFile: remote ? null : path.join(options.out, CAPTURE_FILE),
      probe: remote ? () => readSentinel(client, gameOut, names).catch(() => null) : null,
      stopped: standingDown,
    });
  } finally {
    const fetching = remote && started && !standingDown();
    if (fetching) {
      record({ claim });
      await client.sendCommand('execute_code', { code: leaseCode({ token: claim, out: gameOut, leaseMs: fetchLeaseMs() }) })
        .catch(() => {});
    }
    // A game that is gone has nothing to unfreeze, and every command would only time out against it
    if (!outcome || outcome.status !== 'game-gone') {
      await releaseHold();
      await teardownGame(client, { speed: restoreSpeed });
    }
    if (remote) record({ scriptName: null });
    if (fetching) notFetched = await fetchSweep(client, { gameOut, out: options.out, claim, sweep });
  }
  if (standingDown()) throw new Error(STOOD_DOWN);

  if (outcome.status === 'timeout') {
    const tail = await captureLogTail({ resolveLog, since: logMark, withLog });
    outcome = { ...outcome, logTail: tail, message: `${outcome.message}\n${formatLogTail(tail)}` };
  }

  const captureRaw = await readIfPresent(path.join(options.out, CAPTURE_FILE));
  let capture = null;
  if (captureRaw !== null) {
    try {
      capture = JSON.parse(captureRaw);
    } catch (err) {
      capture = null;
    }
  }
  const swept = capture && capture.bro && typeof capture.bro.type === 'string' ? capture.bro.type : null;
  const classMismatch = swept !== null && swept !== probe.className
    ? `the sweep ran on a ${swept}, but the class probe read a ${probe.className}, whose class layers and offsets the list and report carry`
    : null;
  if (classMismatch) {
    outcome = outcome.status === 'done'
      ? { status: 'error', message: capitalized(classMismatch) }
      : { ...outcome, message: `${outcome.message}\n${capitalized(classMismatch)}` };
  }
  const { text, summary } = buildReport({
    capture,
    states,
    outDir: options.out,
    options: {
      ...options,
      excluded,
      mergedCount: all.length,
      cutscenePresses: cutscene.presses,
      notFetched,
      classLayers: appliedLayers,
      offsets,
      classMismatch,
      broClass: probe.className,
      variant: probe.variant,
    },
  });
  await fs.writeFile(path.join(options.out, REPORT_FILE), `${text}\n`);

  const stateErrors = (capture && capture.errors) || [];
  return {
    outcome, report: text, summary, capture, states, excluded, stateErrors, swap: swapResult, broClass: probe.className, variant: probe.variant, classLayers: appliedLayers, offsets,
  };
}
