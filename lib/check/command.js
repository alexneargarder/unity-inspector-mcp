import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { parseArgs } from 'util';

import { recordProblems } from '../clip-recording.js';
import { expectedCallers } from '../compare/expect.js';
import { isConditionedPlan } from '../plan-runner.js';
import { prepareTestScript, savedPending } from '../script-library.js';
import { planBuilds } from './builds.js';
import { DEFAULT_SIDES, playSides, validateCheckFile } from './format/check-file.js';
import { derivePlayScript } from './play-script.js';
import { outputProblems } from './run-file.js';
import { ownInstanceSessionProblem } from '../instance.js';
import { runChecks } from './runner.js';
import { ROLE, SIDE, isPlainObject } from './format/shape.js';

export const CHECK_USAGE = '  node game.js check <check file>... --out <folder> [--build [<side>.]<role>=<value>]... [--label <side>=<words>]... '
  + '[--instances <n>] [--tries <n>] [--only <check>/<play>,...] [--cap-wait <minutes>]';
const EXIT_USAGE = 2;
const MAX_LABEL = 40;

export async function checkCommand(argv, { server } = {}) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        build: { type: 'string', multiple: true },
        label: { type: 'string', multiple: true },
        instances: { type: 'string' },
        tries: { type: 'string' },
        only: { type: 'string' },
        'cap-wait': { type: 'string' },
      },
    });
  } catch (err) {
    process.stderr.write(`${err.message}\nUsage:\n${CHECK_USAGE}\n`);
    return EXIT_USAGE;
  }
  const { values, positionals } = parsed;
  const usage = [];
  const sessionProblem = ownInstanceSessionProblem();
  if (sessionProblem) usage.push(sessionProblem);
  if (positionals.length === 0) usage.push('no check file given');
  if (!values.out) usage.push('--out <folder> is required');
  else {
    let entries = [];
    try {
      entries = readdirSync(values.out);
    } catch (err) {
      if (err.code !== 'ENOENT') usage.push(`--out ${values.out}: ${err.code === 'ENOTDIR' ? 'is not a folder' : err.code ?? err.message}`);
    }
    if (entries.length > 0) usage.push(`--out ${values.out} is not empty: a run takes a new or empty folder`);
  }
  const added = [];
  const given = [];
  for (const build of values.build ?? []) {
    const at = build.indexOf('=');
    const name = at === -1 ? '' : build.slice(0, at);
    const dot = name.indexOf('.');
    const side = dot === -1 ? null : name.slice(0, dot);
    const role = dot === -1 ? name : name.slice(dot + 1);
    if (at === -1 || build.slice(at + 1) === '') usage.push(`--build ${build} must be <role>=<value> or <side>.<role>=<value>`);
    else if ((side !== null && !SIDE.test(side)) || !ROLE.test(role)) usage.push(`--build ${build}: a side must match ${SIDE.source} and a role ${ROLE.source}`);
    else {
      given.push({ side, role, value: build.slice(at + 1) });
      if (side !== null) added.push(side);
    }
  }
  for (const label of values.label ?? []) {
    const at = label.indexOf('=');
    if (at === -1 || !SIDE.test(label.slice(0, at))) usage.push(`--label ${label} must be <side>=<words>, the side matching ${SIDE.source}`);
    else if ([...label.slice(at + 1)].length > MAX_LABEL) usage.push(`--label ${label}: a label is at most ${MAX_LABEL} characters`);
    else added.push(label.slice(0, at));
  }
  for (const option of ['instances', 'tries']) {
    const given = values[option];
    if (given !== undefined && !(/^\d+$/.test(given) && Number(given) >= 1 && Number.isSafeInteger(Number(given)))) usage.push(`--${option} takes a whole number of at least 1, got ${given}`);
  }
  if (values['cap-wait'] !== undefined && !(Number(values['cap-wait']) > 0 && Number.isFinite(Number(values['cap-wait'])))) {
    usage.push(`--cap-wait takes a positive number of minutes, got ${values['cap-wait']}`);
  }

  const problems = [];
  const checks = [];
  const plays = new Map();
  const roles = new Set();
  for (const file of positionals) {
    let check;
    try {
      check = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      problems.push(`${file}: ${err.code === 'ENOENT' ? 'no such file' : err.message}`);
      continue;
    }
    const playScripts = {};
    const found = new Set();
    const sides = [...new Set([...(isPlainObject(check) && Array.isArray(check.sides) ? check.sides.filter((side) => typeof side === 'string') : DEFAULT_SIDES), ...added])];
    const roleKinds = isPlainObject(check) && isPlainObject(check.builds) ? Object.values(check.builds).filter(isPlainObject) : [];
    if (isPlainObject(check) && Array.isArray(check.plays)) {
      for (const play of check.plays) {
        if (!isPlainObject(play) || typeof play.id !== 'string' || Object.hasOwn(playScripts, play.id)) continue;
        const scripts = {};
        playScripts[play.id] = scripts;
        const derivable = (typeof play.script === 'string' && !('steps' in play)) || (Array.isArray(play.steps) && !('script' in play));
        for (const side of playSides(play, sides)) {
          scripts[side] = null;
          if (!derivable) continue;
          let derived;
          try {
            derived = await derivePlayScript(play, side, { checkDir: path.dirname(path.resolve(file)) });
          } catch (err) {
            for (const problem of err.problems ?? [`play ${play.id}: ${err.message}`]) found.add(problem);
            continue;
          }
          const records = new Set(derived.steps.map((step) => step?.record?.name).filter((name) => typeof name === 'string'));
          const callers = expectedCallers(check.plays, play.id, side).filter(({ record }) => records.has(record));
          const held = derived.steps.some((step) => step !== null && typeof step === 'object'
            && (Object.hasOwn(step, 'record') || Object.hasOwn(step, 'waitFor') || (step.command === 'simulate_input' && isConditionedPlan(step.params))));
          try {
            scripts[side] = await prepareTestScript({ ...derived, ...(callers.length > 0 ? { expectCallers: callers } : {}), ...(held ? { hold: true } : {}) });
          } catch (err) {
            found.add(`play ${play.id} on ${side}: ${err.message}`);
            continue;
          }
          if ([...derived.steps, ...(derived.cleanup ?? [])].some((step) => isPlainObject(step?.record))) {
            const { steps, cleanup, savers } = scripts[side];
            for (const problem of recordProblems({ steps, cleanup, pending: savedPending(savers) }).problems) found.add(`play ${play.id} on ${side}: ${problem}`);
          }
        }
      }
    }
    const invalid = validateCheckFile(check, { file: path.resolve(file), sides: added, playScripts });
    problems.push(...[...found, ...invalid].map((problem) => `${file}: ${problem}`));
    if (!isPlainObject(check) || typeof check.check !== 'string') continue;
    const buildValues = Object.fromEntries(sides.map((side) => [side, {}]));
    for (const { side, role, value } of [...given.filter((one) => one.side === null), ...given.filter((one) => one.side !== null)]) {
      for (const each of side === null ? sides : [side]) buildValues[each][role] = value;
    }
    let buildPlan = null;
    if (invalid.length === 0) {
      const planned = await planBuilds({ check, file, sides, values: buildValues });
      if (planned.ok) buildPlan = planned.plan;
      else problems.push(...planned.message.split('\n').map((problem) => `${file}: ${problem}`));
    }
    checks.push({
      given: file,
      id: check.check,
      file: path.resolve(file),
      value: check,
      sides,
      plays: Array.isArray(check.plays) ? check.plays : [],
      prepared: Object.fromEntries(Object.entries(playScripts).map(([id, scripts]) => [id, Object.fromEntries(Object.entries(scripts).map(([side, prepared]) => [side, prepared && { script: prepared.script, steps: prepared.steps }]))])),
      hasRoles: roleKinds.length > 0,
      buildPlan,
    });
    if (plays.has(check.check)) problems.push(`${file}: the check ${JSON.stringify(check.check)} is also ${plays.get(check.check).file}'s`);
    else plays.set(check.check, { file, ids: new Set((Array.isArray(check.plays) ? check.plays : []).map((play) => play?.id)) });
    if (isPlainObject(check.builds)) for (const role of Object.keys(check.builds)) roles.add(role);
  }

  for (const build of values.build ?? []) {
    const name = build.slice(0, Math.max(build.indexOf('='), 0));
    const role = name.slice(name.indexOf('.') + 1);
    if (role && ROLE.test(role) && !roles.has(role)) usage.push(`--build ${build}: no check file has the role ${JSON.stringify(role)}`);
  }
  for (const named of values.only === undefined ? [] : values.only.split(',')) {
    const [check, play, extra] = named.split('/');
    if (extra !== undefined || !check || !play) usage.push(`--only names ${JSON.stringify(named)}, not <check>/<play>`);
    else if (!plays.get(check)?.ids.has(play)) usage.push(`--only names ${named}, which no check file holds`);
  }

  for (const check of checks) {
    for (const [id, scripts] of Object.entries(check.prepared)) {
      for (const [side, prepared] of Object.entries(scripts)) {
        for (const problem of prepared === null ? [] : outputProblems({ steps: prepared.steps })) problems.push(`${check.given}: play ${id} on ${side}: ${problem}`);
      }
    }
  }

  for (const problem of [...usage, ...problems]) process.stderr.write(`${problem}\n`);
  if (usage.length > 0) process.stderr.write(`Usage:\n${CHECK_USAGE}\n`);
  if (usage.length > 0 || problems.length > 0) return EXIT_USAGE;
  return runChecks({ checks, values, argv: ['check', ...argv], out: path.resolve(values.out), server });
}
