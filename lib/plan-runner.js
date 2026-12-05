import { INPUT_KEY_NAMES, planFrames } from './clip-recording.js';
import { conditionProblems } from './conditions.js';
import { isPlainObject } from './check/format/shape.js';

const MAX_PLAN_FRAMES = 3600;

const MAX_HOLD_MS = 60000;
const MIN_TRACKS = 2;
const MAX_TRACKS = 8;
const STEP_KEYS = ['action', 'binding', 'duration', 'wait', 'cond', 'else'];
const UNTIL_KEYS = ['cond', 'within', 'else'];
const ELSE_VALUES = ['fail', 'go'];
const PLAIN_FORMS = ['action', 'binding', 'count', 'interval', 'duration'];

const listsOf = (params) => {
  if (!isPlainObject(params)) return [];
  if (Array.isArray(params.tracks)) return params.tracks.filter(Array.isArray);
  return Array.isArray(params.sequence) ? [params.sequence] : [];
};
const keyed = (step) => isPlainObject(step) && Boolean(step.action || step.binding);
const escapes = (step) => keyed(step) && !step.binding && String(step.action).toLowerCase() === 'escape';
const conditioned = (step) => isPlainObject(step) && Object.hasOwn(step, 'cond');
const label = (step, index) => `step ${index} (${keyed(step) ? (step.action || step.binding) : 'pause'})`;
const at = (where, path) => (/^".*"$/.test(where) ? `${where.slice(0, -1)}.${path}"` : `${where} "${path}"`);

export function isConditionedPlan(params) {
  if (!isPlainObject(params)) return false;
  return Object.hasOwn(params, 'until')
    || listsOf(params).some((list) => list.some((step) => isPlainObject(step) && (Object.hasOwn(step, 'cond') || Object.hasOwn(step, 'else'))));
}

function segmentsOf(steps) {
  const segments = [];
  for (let i = 0; i < steps.length;) {
    if (conditioned(steps[i])) {
      segments.push({ kind: keyed(steps[i]) ? 'hold' : 'pause', first: i, steps: [steps[i]] });
      i++;
      continue;
    }
    const run = { kind: 'run', first: i, steps: [] };
    while (i < steps.length && !conditioned(steps[i])) run.steps.push(steps[i++]);
    segments.push(run);
  }
  return segments;
}

const pauseFrames = (waits) => planFrames({ sequence: waits.map((wait) => ({ wait })) });

// The driver ends a plan whose last key is escape a frame after that key's up frame, so a tail of 0 or 1 frame gains one
function runBound(steps, drain) {
  const frames = planFrames({ sequence: steps });
  const last = steps.findLastIndex(keyed);
  if (last < 0) return drain ? frames + 1 : frames;
  const tail = pauseFrames(steps.slice(last).map((step) => step?.wait ?? 0));
  return frames + 1 + (tail === 0 ? 1 : 0) + (escapes(steps[last]) && tail <= 1 ? 1 : 0);
}

export function planBound(params) {
  const lists = listsOf(params);
  if (!isConditionedPlan(params)) {
    if (lists.length === 0) return planFrames(params) + 2 + (escapes(params) ? 1 : 0);
    return Math.max(0, ...lists.map((steps) => runBound(steps, true)));
  }
  const longest = Math.max(0, ...lists.map((steps) => {
    const terms = segmentsOf(steps).map((segment) => {
      const [step] = segment.steps;
      if (segment.kind === 'run') return { frames: runBound(segment.steps, false) };
      if (segment.kind === 'pause') return { frames: pauseFrames([step.wait ?? 0]) };
      const wait = pauseFrames([step.wait ?? 0]);
      const hold = planFrames({ sequence: [{ action: step.action, binding: step.binding, duration: step.duration }] });
      return { frames: hold + 2 + (escapes(step) ? 1 : 0) + wait, hold: wait === 0 };
    });
    let total = 0;
    let later = 0;
    for (let i = terms.length - 1; i >= 0; i--) {
      total += terms[i].frames + (terms[i].hold && later === 0 ? 1 : 0);
      later += terms[i].frames;
    }
    return total;
  }));
  const within = params.until?.within;
  return Number.isInteger(within) ? Math.min(within + 3, longest) : longest;
}

export function conditionedPlanProblems(params, { where = '"params"', pending = () => false } = {}) {
  if (!isConditionedPlan(params)) return [];
  const problems = [];
  for (const form of PLAIN_FORMS) {
    if (params[form] !== undefined && params[form] !== null) problems.push(`${where}: "cond" and "until" apply to a "sequence" or "tracks", not to a plan with "${form}"`);
  }
  const hasSequence = params.sequence !== undefined && params.sequence !== null;
  const hasTracks = params.tracks !== undefined && params.tracks !== null;
  if (hasSequence === hasTracks && problems.length === 0) problems.push(`${where}: a plan with "cond" or "until" takes exactly one of "sequence" and "tracks"`);
  let lists = [];
  if (hasTracks) {
    if (!Array.isArray(params.tracks) || params.tracks.length < MIN_TRACKS || params.tracks.length > MAX_TRACKS) {
      problems.push(`${at(where, 'tracks')} must be ${MIN_TRACKS} to ${MAX_TRACKS} tracks, got ${JSON.stringify(params.tracks)}`);
    } else {
      params.tracks.forEach((track, t) => {
        if (!Array.isArray(track) || track.length === 0) problems.push(`${at(where, `tracks[${t}]`)} must be a non-empty array of steps`);
      });
      lists = params.tracks.map((track, t) => ({ path: `tracks[${t}]`, steps: Array.isArray(track) ? track : [] }));
    }
  } else if (hasSequence) {
    if (!Array.isArray(params.sequence) || params.sequence.length === 0) problems.push(`${at(where, 'sequence')} must be a non-empty array of steps`);
    else lists = [{ path: 'sequence', steps: params.sequence }];
  }

  const trackOfKey = new Map();
  lists.forEach(({ path, steps }, t) => {
    for (const [i, step] of steps.entries()) {
      const here = at(where, `${path}[${i}]`);
      if (!isPlainObject(step)) {
        problems.push(`${here} must be a step object, got ${JSON.stringify(step)}`);
        continue;
      }
      problems.push(...Object.keys(step).filter((key) => !STEP_KEYS.includes(key))
        .map((key) => `${here}: unknown key "${key}" (allowed: ${STEP_KEYS.join(', ')})`));
      for (const key of ['action', 'binding']) {
        if (step[key] !== undefined && typeof step[key] !== 'string' && !pending(step[key])) problems.push(`${here}'s "${key}" must be a string, got ${JSON.stringify(step[key])}`);
      }
      if (step.action && step.binding) problems.push(`${here} has both an action and a binding; a step presses one`);
      if (typeof step.action === 'string' && step.action && !pending(step.action) && !INPUT_KEY_NAMES.includes(step.action.toLowerCase())) {
        problems.push(`${here}'s "action" ${JSON.stringify(step.action)} is no input action (${INPUT_KEY_NAMES.join(', ')})`);
      }
      for (const key of ['duration', 'wait']) {
        const value = step[key];
        if (value === undefined || pending(value)) continue;
        if (!Number.isInteger(value) || value < 0 || value > MAX_HOLD_MS) problems.push(`${here}'s "${key}" must be a whole number of ms from 0 to ${MAX_HOLD_MS}, got ${JSON.stringify(value)}`);
      }
      if (!keyed(step) && step.duration !== undefined) problems.push(`${here} has a duration but no action or binding; a pause takes only a wait`);
      if (!Object.hasOwn(step, 'cond')) {
        if (Object.hasOwn(step, 'else')) problems.push(`${here}'s "else" applies only to a step with a "cond"`);
        continue;
      }
      if (step.else !== undefined && !ELSE_VALUES.includes(step.else)) problems.push(`${here}'s "else" must be "fail" or "go", got ${JSON.stringify(step.else)}`);
      if (keyed(step) && step.duration === undefined) problems.push(`${here} holds its key until its "cond", so it needs a "duration" as its cap`);
      if (!keyed(step) && step.wait === undefined) problems.push(`${here} pauses until its "cond", so it needs a "wait" as its cap`);
      problems.push(...conditionProblems(step.cond, { where: at(where, `${path}[${i}].cond`), pending }));
    }
    for (const [i, step] of steps.entries()) {
      if (!keyed(step) || pending(step.action ?? step.binding)) continue;
      const key = step.action ? `action ${String(step.action).toLowerCase()}` : `binding ${String(step.binding).toLowerCase()}`;
      const earlier = trackOfKey.get(key);
      if (earlier !== undefined && earlier !== t) problems.push(`${at(where, `${path}[${i}]`)}: tracks ${earlier + 1} and ${t + 1} both press ${step.action ?? step.binding}; two tracks may not press the same key`);
      else trackOfKey.set(key, t);
    }
    for (const segment of segmentsOf(steps)) {
      const inRange = (value) => value === undefined || (Number.isInteger(value) && value >= 0 && value <= MAX_HOLD_MS);
      if (segment.kind !== 'run' || segment.steps.some((step) => !isPlainObject(step) || pending(step) || !inRange(step.duration) || !inRange(step.wait))) continue;
      const ms = segment.steps.reduce((sum, step) => sum + (keyed(step) ? (Number(step.duration) > 0 ? Number(step.duration) : 50) : 0) + (Number(step.wait) || 0), 0);
      if (ms > MAX_HOLD_MS) {
        const last = segment.first + segment.steps.length - 1;
        problems.push(`${at(where, path)}: ${label(steps[segment.first], segment.first)} to ${label(steps[last], last)} run as one input plan of ${ms}ms, over the ${MAX_HOLD_MS}ms limit`);
      }
    }
  });

  if (Object.hasOwn(params, 'until')) {
    const until = params.until;
    const here = at(where, 'until');
    if (!isPlainObject(until)) problems.push(`${here} must be an object {cond, within, else}, got ${JSON.stringify(until)}`);
    else {
      problems.push(...Object.keys(until).filter((key) => !UNTIL_KEYS.includes(key)).map((key) => `${here}: unknown key "${key}" (allowed: ${UNTIL_KEYS.join(', ')})`));
      if (!Object.hasOwn(until, 'cond')) problems.push(`${here} needs a "cond"`);
      else problems.push(...conditionProblems(until.cond, { where: at(where, 'until.cond'), pending }));
      if (until.within !== undefined && !pending(until.within) && (!Number.isInteger(until.within) || until.within < 1 || until.within > MAX_PLAN_FRAMES)) {
        problems.push(`${here}'s "within" must be a whole number of frames from 1 to ${MAX_PLAN_FRAMES}, got ${JSON.stringify(until.within)}`);
      }
      if (until.else !== undefined && !ELSE_VALUES.includes(until.else)) problems.push(`${here}'s "else" must be "fail" or "go", got ${JSON.stringify(until.else)}`);
    }
  }

  if (problems.length === 0 && !pending(params)) {
    const bound = planBound(params);
    if (bound > MAX_PLAN_FRAMES) {
      problems.push(`${where}: the plan can run ${bound} frames, over the ${MAX_PLAN_FRAMES} a plan with "cond" or "until" may run: lower its caps or give its "until" a "within"`);
    }
  }
  return problems;
}
