import fs from 'fs/promises';
import path from 'path';

import { isPlainObject } from './check/format/shape.js';
import { SESSION_ID_RE, sessionFolder } from './instance.js';
import { testResultsRoot } from './session-stores.js';

// Claude Code saves an MCP result over 25,000 tokens to a file instead of showing it
export const REPLY_MAX_CHARS = 20000;
export const UNCUT_REPLIES_ENV = 'UNITY_INSPECTOR_UNCUT_REPLIES';
export const TEST_RESULTS_KEEP = 100;
export const RESULTS_SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export const RESULTS_FILE_PATTERN = /^[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.(?:json|txt)$/;

const MIN_CUT_STRING = 200;

const NARROW = {
  list_gameobjects: 'pass a smaller maxResults',
  query_gameobjects: 'pass namePattern, componentType or a smaller maxResults',
  inspect_component: 'pass memberPath to read one member',
  inspect_gameobject: 'read one component with inspect_component',
  read_log: 'pass lines or filter',
  list_test_scripts: "omit detail to list every script; the file holds each one's detail",
};

const KEPT = { run_test_script: ['resultsFile'] };

function withoutKeys(value, keys) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

const PROJECTIONS = {
  list_test_scripts: (reply) => ({
    count: reply.count,
    scriptsDirectory: reply.scriptsDirectory,
    scripts: reply.scripts.map((script) => ({
      name: script.name,
      title: script.title,
      steps: script.steps,
      ...(isPlainObject(script.args) && Object.keys(script.args).length > 0 ? { args: Object.keys(script.args) } : {}),
    })),
    ...withoutKeys(reply, ['count', 'scriptsDirectory', 'scripts']),
  }),
  list_scripts: (reply) => ({
    count: reply.count,
    scriptsDirectory: reply.scriptsDirectory,
    scripts: reply.scripts.map((script) => ({
      name: script.name,
      ...(Array.isArray(script.args) && script.args.length > 0 ? { args: script.args.map((text) => String(text).split(':')[0].trim()) } : {}),
    })),
    ...withoutKeys(reply, ['count', 'scriptsDirectory', 'scripts']),
  }),
  list_enemies: (reply) => Array.isArray(reply.enemies)
    ? {
        ...reply,
        enemies: reply.enemies.map((enemy) => ({
          name: enemy.name, type: enemy.type, x: enemy.position?.x, y: enemy.position?.y, health: enemy.health,
        })),
      }
    : reply,
  list_bros: (reply) => withoutKeys(reply, ['allNormal', 'allExpendabros', 'allUnfinished']),
  game_state: (reply) => ({
    ...withoutKeys(reply, ['logs', 'runningInstances']),
    ...(isPlainObject(reply.instance) ? { instance: withoutKeys(reply.instance, ['root', 'stage']) } : {}),
  }),
};

export function compactReply(tool, result, detail = false) {
  if (!isPlainObject(result)) return result;
  if (tool === 'list_gameobjects') {
    if (!Array.isArray(result.gameObjects)) return result;
    return {
      ...result,
      gameObjects: result.gameObjects.map((entry) => {
        if (!isPlainObject(entry)) return entry;
        const keep = { ...entry };
        if (typeof entry.name === 'string' && entry.path === `/${entry.name}`) delete keep.name;
        if ('activeInHierarchy' in entry && entry.activeInHierarchy === entry.isActive) delete keep.activeInHierarchy;
        return keep;
      }),
    };
  }
  if (detail || !Object.hasOwn(PROJECTIONS, tool)) return result;
  if ((tool === 'list_test_scripts' || tool === 'list_scripts') && !Array.isArray(result.scripts)) return result;
  return PROJECTIONS[tool](result);
}

async function pruneResults(dir, keep) {
  const entries = await fs.readdir(dir);
  const files = [];
  for (const name of entries.filter((entry) => RESULTS_FILE_PATTERN.test(entry))) {
    try {
      const stats = await fs.lstat(path.join(dir, name));
      if (stats.isFile()) files.push({ name, mtime: stats.mtimeMs });
    } catch {}
  }
  files.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
  await Promise.all(files.slice(keep).map(({ name }) => fs.rm(path.join(dir, name), { force: true })));
}

async function pruneIdleSessions(root, dir, idleMs, nowMs) {
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    const sessionDir = entry.isDirectory() && target !== dir && SESSION_ID_RE.test(entry.name);
    if (!sessionDir && !(entry.isFile() && RESULTS_FILE_PATTERN.test(entry.name))) continue;
    try {
      if (nowMs - (await fs.lstat(target)).mtimeMs < idleMs) continue;
      if (sessionDir) {
        await pruneResults(target, 0);
        await fs.rmdir(target);
      } else {
        await fs.rm(target, { force: true });
      }
    } catch {}
  }
}

export function replyFileName(base, value, now = Date.now) {
  const safe = String(base).replace(/[^A-Za-z0-9_-]+/g, '-') || 'reply';
  return `${safe}-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.${typeof value === 'string' ? 'txt' : 'json'}`;
}

export async function writeReplyFile(base, value, {
  root = testResultsRoot(), session = sessionFolder(), dir = path.join(root, session),
  keep = TEST_RESULTS_KEEP, now = Date.now, idleMs = RESULTS_SESSION_IDLE_MS, name = replyFileName(base, value, now),
} = {}) {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await fs.writeFile(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'utf-8');
  try {
    await pruneResults(dir, keep);
    if (path.dirname(dir) === root) await pruneIdleSessions(root, dir, idleMs, now());
  } catch (err) {
    console.error(`Pruning ${dir} failed: ${err.message}`);
  }
  return file;
}

const sizeOf = (value) => JSON.stringify(value)?.length ?? 0;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function pickTarget(node, keys, at, excess) {
  if (typeof node === 'string') return node.length > MIN_CUT_STRING ? { keys, at, kind: 'string' } : null;
  const entries = Array.isArray(node) ? node.map((child, index) => [index, child]) : isPlainObject(node) ? Object.entries(node) : [];
  if (entries.length === 0) return null;
  let [bigKey, big] = entries[0];
  let bigSize = -1;
  for (const [key, child] of entries) {
    const size = sizeOf(child);
    if (size > bigSize) [bigKey, big, bigSize] = [key, child, size];
  }
  if (bigSize >= excess && bigSize * 2 >= sizeOf(node)) {
    const childPath = typeof bigKey === 'number' ? `${at}[${bigKey}]` : IDENTIFIER.test(bigKey) ? `${at}.${bigKey}` : `${at}[${JSON.stringify(bigKey)}]`;
    const inner = pickTarget(big, [...keys, bigKey], childPath, excess);
    if (inner) return inner;
  }
  return { keys, at, kind: Array.isArray(node) ? 'array' : 'object' };
}

const getAt = (root, keys) => keys.reduce((node, key) => node[key], root);

function setAt(root, keys, value) {
  if (keys.length === 0) return value;
  getAt(root, keys.slice(0, -1))[keys[keys.length - 1]] = value;
  return root;
}

function keptPrefix(sizes, budget) {
  let used = 2;
  let kept = 0;
  while (kept < sizes.length && used + sizes[kept] + (kept > 0 ? 1 : 0) <= budget) {
    used += sizes[kept] + (kept > 0 ? 1 : 0);
    kept++;
  }
  return kept;
}

let replyFiles = 0;

export async function replyText(tool, value, { maxChars = REPLY_MAX_CHARS, files = {}, args = {} } = {}) {
  const textReply = typeof value === 'string';
  const full = textReply ? value : JSON.stringify(value);
  if (full === undefined || full.length <= maxChars) return full;

  const tail = tool === 'read_log' ? '$.content' : null;
  const state = { value: textReply ? value : JSON.parse(full), fields: new Map(), keys: new Map(), next: null };
  const name = replyFileName(`${tool}-${++replyFiles}`, {}, files.now);
  const cut = { file: path.join(files.dir ?? path.join(files.root ?? testResultsRoot(), files.session ?? sessionFolder()), name), chars: full.length };

  const note = () => ({
    ...cut,
    fields: [...state.fields.values()],
    ...(state.next ? { next: state.next } : {}),
    ...(NARROW[tool] && (tool !== 'list_test_scripts' || args.detail === true)
      ? { narrow: tool === 'inspect_gameobject' && args.detailed === true ? `${NARROW[tool]}, or pass detailed: false` : NARROW[tool] }
      : {}),
  });
  const render = () => (textReply ? `${state.value}\n\ncut: ${JSON.stringify(note())}` : JSON.stringify(
    isPlainObject(state.value) ? { ...state.value, cut: note() } : { value: state.value, cut: note() },
  ));
  const record = (target, entry) => {
    const of = state.fields.get(target.at)?.of ?? entry.of;
    state.fields.set(target.at, { at: target.at, ...entry, of });
    state.keys.set(target.at, target.keys);
  };

  const shrink = () => {
    for (let text = render(); ; text = render()) {
      const excess = text.length - maxChars;
      if (excess <= 0) return text;
      const target = pickTarget(state.value, [], '$', excess);
      if (!target) return text;
      const node = getAt(state.value, target.keys);
      if (target.kind === 'string') {
        const budget = sizeOf(node) - excess;
        let length = Math.max(0, Math.min(node.length, budget - 2));
        let kept;
        if (target.at === tail) {
          while (length > 0 && sizeOf(node.slice(node.length - length)) > budget) length -= Math.max(1, sizeOf(node.slice(node.length - length)) - budget);
          const start = node.length - length;
          const newline = start === 0 || node[start - 1] === '\n' ? -1 : node.indexOf('\n', start);
          kept = node.slice(newline === -1 ? start : newline + 1);
        } else {
          while (length > 0 && sizeOf(node.slice(0, length)) > budget) length -= Math.max(1, sizeOf(node.slice(0, length)) - budget);
          if (length > 0 && /[\uD800-\uDBFF]/.test(node[length - 1])) length--;
          kept = node.slice(0, length);
        }
        state.value = setAt(state.value, target.keys, kept);
        record(target, { keptChars: kept.length, of: node.length });
      } else if (target.kind === 'array') {
        const kept = keptPrefix(node.map(sizeOf), sizeOf(node) - excess);
        state.value = setAt(state.value, target.keys, node.slice(0, kept));
        record(target, { kept, of: node.length });
        if (tool === 'trace_spawns' && target.at === '$.records' && kept > 0) state.next = { since: node[kept - 1]?.seq };
      } else {
        const pinned = target.keys.length === 0 ? KEPT[tool] ?? [] : [];
        const entries = Object.entries(node).sort(([a], [b]) => pinned.includes(b) - pinned.includes(a));
        const kept = keptPrefix(entries.map(([key, child]) => sizeOf(key) + 1 + sizeOf(child)), sizeOf(node) - excess);
        state.value = setAt(state.value, target.keys, Object.fromEntries(entries.slice(0, kept)));
        record(target, { kept, of: entries.length });
      }
    }
  };

  shrink();
  const fields = [...state.fields.values()];
  const single = fields.length === 1 && 'keptChars' in fields[0] ? fields[0] : null;
  const original = textReply ? value : JSON.parse(full);
  const stored = single ? getAt(original, state.keys.get(single.at)) : original;
  try {
    const file = await writeReplyFile(null, stored, { ...files, name: typeof stored === 'string' ? name.replace(/\.json$/, '.txt') : name });
    cut.file = file;
  } catch (err) {
    delete cut.file;
    cut.fileError = `the uncut reply could not be written: ${err.message}`;
  }
  return shrink();
}

