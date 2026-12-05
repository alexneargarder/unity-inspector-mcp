import { isPlainObject } from '../check/format/shape.js';

export const ID = 'id';
export const FRAME = 'frame';
export const VARIES = 'varies';

export const PRODUCED_FIELDS = {
  spawn_entity: [['instanceId', ID]],
  list_gameobjects: [['gameObjects.*.instanceId', ID]],
  query_gameobjects: [['results.*.instanceId', ID]],
  inspect_gameobject: [['instanceId', ID], ['children.*.instanceId', ID], ['components.*.properties.**.instanceId', ID]],
  inspect_component: [['instanceId', ID], ['properties.**.instanceId', ID], ['value.**.instanceId', ID]],
  modify_component: [['instanceId', ID], ['values.**.instanceId', ID], ['errors.*.value.**.instanceId', ID], ['reverted.*.value.**.instanceId', ID]],
  ping: [['frame', FRAME], ['timestamp', VARIES]],
  waitFor: [['frame', FRAME], ['msPerFrame', VARIES]],
  take_screenshot: [['timestamp', VARIES], ['path', VARIES], ['gamePath', VARIES], ['image.path', VARIES]],
  go_to_level: [['seconds', VARIES]],
  restart_level: [['seconds', VARIES]],
  trace_spawns: [['seq', VARIES], ['records.*.seq', VARIES], ['records.*.time', VARIES]],
};

const PATTERNS = Object.fromEntries(Object.entries(PRODUCED_FIELDS)
  .map(([producer, fields]) => [producer, fields.map(([path, form]) => ({ segments: path.split('.'), form }))]));

const FRAME_COUNT = /^(?:(?:global\s*::\s*)?UnityEngine\s*\.\s*)?Time\s*\.\s*frameCount$/;
const INSTANCE_ID_CALL = /\.\s*GetInstanceID\s*\(\s*\)$/;
const PREFIXED = /^"((?:[^"\\\r\n]|\\["'\\0abfnrtv])*)"\s*\+\s*([^]*)$/;
const ESCAPES = { '"': '"', "'": "'", '\\': '\\', 0: '\0', a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };

function matches(pattern, segments, p = 0, s = 0) {
  if (p === pattern.length) return s === segments.length;
  if (pattern[p] === '**') return matches(pattern, segments, p + 1, s) || (s < segments.length && matches(pattern, segments, p, s + 1));
  if (s === segments.length) return false;
  return (pattern[p] === '*' || pattern[p] === segments[s]) && matches(pattern, segments, p + 1, s + 1);
}

const isEvent = (cond) => isPlainObject(cond) && Object.hasOwn(cond, 'event');

function eventFrames(step) {
  if (isPlainObject(step?.waitFor)) return isEvent(step.waitFor.cond) ? ['values.value'] : [];
  if (step?.command !== 'simulate_input' || !isPlainObject(step.params)) return [];
  const { sequence, tracks, until } = step.params;
  const plan = (list, at) => (Array.isArray(list) ? list : []).flatMap((entry, i) => (isEvent(entry?.cond) ? [`${at}cond.${i}.values.value`] : []));
  return [
    ...(Array.isArray(tracks) ? tracks.flatMap((track, t) => plan(track, `tracks.${t}.`)) : plan(sequence, '')),
    ...(isEvent(until?.cond) ? ['until.values.value'] : []),
  ];
}

export function savesFrame(step) {
  if (!step?.save) return false;
  if (eventFrames(step).length > 0) return true;
  if (Array.isArray(step.read)) return step.read.some((entry) => savedForm(step, [entry?.name])?.form === FRAME);
  if (step.command === 'execute_code') return savedForm(step, [])?.form === FRAME;
  return (PATTERNS[step.command ?? Object.keys(PATTERNS).find((key) => Object.hasOwn(step, key))] ?? []).some((pattern) => pattern.form === FRAME);
}

export function savedForm(step, segments) {
  if (Array.isArray(step?.read)) {
    const entry = step.read.find((each) => each?.name === segments[0]);
    if (!entry || !(segments.length === 1 || (segments.length === 2 && entry.pick === 'all' && /^[0-9]+$/.test(segments[1])))) return null;
    if (/(?:^|\.)GetInstanceID\(\)$/.test(entry.path)) return { form: ID, prefix: null };
    return /^type:(?:UnityEngine\.)?Time$/.test(entry.of) && entry.path === 'frameCount' ? { form: FRAME, prefix: null } : null;
  }
  if (eventFrames(step).includes(segments.join('.'))) return { form: FRAME, prefix: null };
  if (step?.command !== 'execute_code') {
    const producer = step?.command ?? Object.keys(PATTERNS).find((key) => Object.hasOwn(step ?? {}, key));
    const found = (PATTERNS[producer] ?? []).find((pattern) => matches(pattern.segments, segments));
    return found ? { form: found.form, prefix: null } : null;
  }
  const code = step.params?.code;
  if (segments.length > 0 || typeof code !== 'string') return null;
  const text = code.trim();
  const head = /^return\s+/.exec(text);
  if (!head) return null;
  let end = -1;
  for (let i = head[0].length; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const verbatim = c === '"' && text[i - 1] === '@';
      for (i++; i < text.length; i++) {
        if (verbatim ? text[i] === '"' && text[i + 1] === '"' : text[i] === '\\') i++;
        else if (text[i] === c) break;
      }
      if (i >= text.length) return null;
    } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      return null;
    } else if (c === ';') {
      if (end !== -1) return null;
      end = i;
    }
  }
  if (end !== text.length - 1) return null;
  const expression = text.slice(head[0].length, end).trim();
  const prefixed = PREFIXED.exec(expression);
  const returned = prefixed ? prefixed[2].trim() : expression;
  const prefix = prefixed ? prefixed[1].replace(/\\(.)/g, (_, escaped) => ESCAPES[escaped]) : null;
  if (INSTANCE_ID_CALL.test(returned)) return { form: ID, prefix };
  return FRAME_COUNT.test(returned) ? { form: FRAME, prefix } : null;
}
