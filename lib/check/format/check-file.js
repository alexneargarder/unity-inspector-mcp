import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { expectProblems, reportProblems } from '../../compare/expect.js';
import { knownLinesFiles, loadKnownLines } from '../accounting.js';
import { EVENT_COLUMNS, FRAME_COLUMNS } from './frames.js';
import {
  CHECK_ID, INTO, PLAY_ID, ROLE, SIDE,
  array, boolean, integer, isPlainObject, keyPath, literal, map, object, oneOf, optional, string, text, validate,
} from './shape.js';

const SERVER_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CHECK_KEYS = ['check', 'description', 'builds', 'subject', 'sides', 'only', 'launch', 'plays', 'compare', 'knownLines'];
const PLAY_KEYS = ['id', 'script', 'steps', 'args', 'sideArgs', 'on', 'notOn', 'tries', 'repeat', 'setup', 'expect'];
export const DEFAULT_SIDES = ['head', 'base'];

export const playSides = (play, sides) => sides.filter((side) => (Array.isArray(play.notOn) ? !play.notOn.includes(side) : !Array.isArray(play.on) || play.on.includes(side)));

const WITH = /^(?:[a-z0-9-]{1,64}\.)?[a-z0-9-]{1,40}$/;

const repoEntry = object({
  repo: text,
  target: optional(text),
  project: optional(text),
  with: optional(array(string(WITH, 'a role or <side>.<role>'), { unique: true })),
  commit: optional(text),
});
const folderEntry = object({ folder: text, into: string(INTO, 'Mods/<dir>, BroMaker_Storage/<dir> or Config/<dir>') });
const maskEntry = object({ mask: literal(true), into: string(INTO, 'Mods/<dir>, BroMaker_Storage/<dir> or Config/<dir>') });

const roleKind = (entry) => (!isPlainObject(entry) ? null : 'repo' in entry ? 'repo' : 'folder' in entry ? 'folder' : 'mask' in entry ? 'mask' : null);

const pixels = object({ pixels: optional(integer(0)), delta: optional(integer(0, 255)) });
const compareShared = {
  expected: oneOf(['match', 'differ', 'either']),
  rows: optional(object({
    allowance: map(null, (value, at, problems) => {
      if (value !== 'ignore' && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
        problems.push(`${at}: must be a number of at least 0 or "ignore", got ${JSON.stringify(value)}`);
      }
    }),
  })),
  stills: optional(pixels),
  clips: optional(pixels),
};

function allowanceProblems(entry, where, covered, playScripts) {
  const allowance = isPlainObject(entry.rows) && isPlainObject(entry.rows.allowance) ? Object.keys(entry.rows.allowance) : [];
  if (allowance.length === 0 || covered.length === 0) return [];
  const columns = new Set([...FRAME_COLUMNS, ...EVENT_COLUMNS]);
  for (const [id, side] of covered) {
    const script = playScripts?.[id]?.[side];
    if (!script) return [];
    for (const step of [...(script.steps ?? []), ...(script.cleanup ?? [])]) {
      if (!isPlainObject(step) || !isPlainObject(step.record) || !Array.isArray(step.record.columns)) continue;
      for (const column of step.record.columns) if (typeof column?.name === 'string') columns.add(column.name);
    }
  }
  return allowance.filter((name) => name === 'realMs' || !columns.has(name)).map((name) => (name === 'realMs'
    ? `${where}.rows.allowance.realMs: realMs is never compared`
    : `${where}.rows.allowance.${name}: no table the entry compares has this column: it is no fixed frames or events column, and no record of its plays declares it`));
}

export function validateCheckFile(check, { file, sides: added, playScripts }) {
  if (!isPlainObject(check)) return validate(object({}), check);

  const problems = validate(object({
    check: string(CHECK_ID),
    description: optional(string()),
    builds: optional(() => {}),
    subject: optional(string(ROLE)),
    sides: optional(array(string(SIDE), { min: 1, unique: true })),
    only: optional(boolean),
    launch: optional(object({ args: string() })),
    plays: array(() => {}, { min: 1 }),
  }, { open: true }), check);

  const fileSides = Array.isArray(check.sides) ? check.sides.filter((side) => typeof side === 'string') : DEFAULT_SIDES;
  const sides = [...new Set([...fileSides, ...added])];
  const { builds } = check;
  if (builds !== undefined && !isPlainObject(builds)) problems.push(`$.builds: must be an object of roles, got ${JSON.stringify(builds)}`);
  const repoRoles = isPlainObject(builds) ? Object.keys(builds).filter((role) => roleKind(builds[role]) === 'repo') : [];
  const into = new Map();
  for (const [role, entry] of Object.entries(isPlainObject(builds) ? builds : {})) {
    const where = keyPath('$.builds', role);
    if (!ROLE.test(role)) problems.push(`$.builds: role ${JSON.stringify(role)} must match ${ROLE.source}`);
    const kind = roleKind(entry);
    if (kind === null) {
      problems.push(`${where}: must be {repo, ...}, {folder, into} or {mask: true, into}`);
      continue;
    }
    ({ repo: repoEntry, folder: folderEntry, mask: maskEntry })[kind](entry, where, problems);
    if (kind === 'repo') {
      if (entry.target !== undefined && entry.project !== undefined) problems.push(`${where}: gives both "target" and "project"`);
      for (const [i, named] of (Array.isArray(entry.with) ? entry.with : []).entries()) {
        if (typeof named !== 'string') continue;
        const dot = named.indexOf('.');
        const side = dot === -1 ? null : named.slice(0, dot);
        const other = dot === -1 ? named : named.slice(dot + 1);
        if (!repoRoles.includes(other)) problems.push(`${where}.with[${i}]: ${JSON.stringify(other)} is no repo role of this check`);
        else if (side === null && other === role) problems.push(`${where}.with[${i}]: names the role itself`);
        if (side !== null && !sides.includes(side)) problems.push(`${where}.with[${i}]: ${JSON.stringify(side)} is no side of this check (${sides.join(', ')})`);
      }
    } else if (typeof entry.into === 'string') {
      if (into.has(entry.into)) problems.push(`${where}.into: ${JSON.stringify(entry.into)} is also ${into.get(entry.into)}'s`);
      else into.set(entry.into, role);
    }
  }
  if (typeof check.subject === 'string' && !repoRoles.includes(check.subject)) {
    problems.push(`$.subject: ${JSON.stringify(check.subject)} is no repo role of this check`);
  } else if (check.subject === undefined && repoRoles.length > 1) {
    problems.push(`$: has ${repoRoles.length} repo roles (${repoRoles.join(', ')}) and no "subject" naming the one that names each side`);
  }

  const sideName = (value, where) => {
    if (typeof value === 'string' && SIDE.test(value) && !sides.includes(value)) problems.push(`${where}: ${JSON.stringify(value)} is no side of this check (${sides.join(', ')})`);
  };
  const ids = new Set();
  const plays = Array.isArray(check.plays) ? check.plays : [];
  const expectSides = [...new Set([...fileSides, ...Object.values(playScripts).flatMap((each) => Object.keys(each ?? {}))])];
  plays.forEach((play, i) => {
    const at = `$.plays[${i}]`;
    if (!isPlainObject(play)) {
      problems.push(`${at}: must be an object, got ${JSON.stringify(play)}`);
      return;
    }
    object({
      id: string(PLAY_ID),
      script: optional(text),
      steps: optional(array(object({}, { open: true }), { min: 1 })),
      args: optional(map(null, () => {})),
      sideArgs: optional(map(SIDE, map(null, () => {}))),
      on: optional(array(string(SIDE), { min: 1, unique: true })),
      notOn: optional(array(string(SIDE), { min: 1, unique: true })),
      tries: optional(integer(1)),
      repeat: optional(integer(0)),
      setup: optional(array(string())),
    }, { open: true })(play, at, problems);
    if (('script' in play) === ('steps' in play)) problems.push(`${at}: must give one of "script" and "steps"`);
    if (isPlainObject(play.sideArgs)) for (const side of Object.keys(play.sideArgs)) sideName(side, keyPath(`${at}.sideArgs`, side));
    if (Array.isArray(play.on)) play.on.forEach((side, j) => sideName(side, `${at}.on[${j}]`));
    if ('on' in play && 'notOn' in play) problems.push(`${at}: gives both "on" and "notOn"`);
    else if (Array.isArray(play.notOn)) {
      play.notOn.forEach((side, j) => {
        if (typeof side === 'string' && SIDE.test(side) && !fileSides.includes(side)) problems.push(`${at}.notOn[${j}]: ${JSON.stringify(side)} is no side of the check file (${fileSides.join(', ')})`);
      });
      if (play.notOn.length > 0 && playSides(play, sides).length === 0) problems.push(`${at}.notOn: leaves the play no side of this run (${sides.join(', ')})`);
    }
    for (const key of Object.keys(play)) {
      if (!PLAY_KEYS.includes(key)) problems.push(`${at}: unknown key "${key}" (allowed: ${PLAY_KEYS.join(', ')})`);
    }
    const scripts = typeof play.id === 'string' && Object.hasOwn(playScripts, play.id) ? playScripts[play.id] : {};
    const expectAt = keyPath(at, 'expect');
    if (play.expect !== undefined && !Array.isArray(play.expect)) problems.push(`${expectAt}: must be an array, got ${JSON.stringify(play.expect)}`);
    else {
      problems.push(
        ...expectProblems(play.expect ?? [], { at: expectAt, plays, sides: expectSides, playId: play.id, scripts, playScripts: (id) => playScripts[id] }),
        ...reportProblems(play, scripts, expectSides, expectAt),
      );
    }
    if (typeof play.id !== 'string') return;
    if (ids.has(play.id)) problems.push(`${at}.id: ${JSON.stringify(play.id)} names an earlier play too`);
    ids.add(play.id);
  });

  for (const key of Object.keys(check)) {
    if (!CHECK_KEYS.includes(key)) problems.push(`$: unknown key "${key}" (allowed: ${CHECK_KEYS.join(', ')})`);
  }

  const compareAt = keyPath('$', 'compare');
  const compareShape = check.compare === undefined ? [] : validate(array(() => {}), check.compare, compareAt);
  problems.push(...compareShape);
  if (check.compare !== undefined && compareShape.length === 0) {
    const byId = new Map(plays.filter((play) => typeof play?.id === 'string').map((play) => [play.id, play]));
    const seen = new Map();
    const once = (key, where, what) => {
      if (seen.has(key)) problems.push(`${where}: ${what} as ${seen.get(key)} does`);
      else seen.set(key, where);
    };
    const lacks = (side, where) => {
      if (!SIDE.test(side)) return true;
      if (sides.includes(side)) return false;
      problems.push(`${where}: side ${JSON.stringify(side)} is not a side of this run (${sides.join(', ')})`);
      return true;
    };
    check.compare.forEach((entry, i) => {
      const where = `${compareAt}[${i}]`;
      if (!isPlainObject(entry) || ('pair' in entry) === ('plays' in entry)) {
        problems.push(`${where}: must be {play, pair, expected, ...} or {plays, on, expected, ...}`);
        return;
      }
      if ('pair' in entry) {
        object({
          play: (value, at, found) => (value === '*' ? undefined : string(PLAY_ID, 'a play id or "*"')(value, at, found)),
          pair: array(string(SIDE), { min: 2, max: 2, unique: true }),
          ...compareShared,
        })(entry, where, problems);
        if (typeof entry.play === 'string' && entry.play !== '*' && PLAY_ID.test(entry.play) && !byId.has(entry.play)) {
          problems.push(`${where}.play: ${JSON.stringify(entry.play)} is no play of this check`);
        }
        const { pair } = entry;
        if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((side) => typeof side === 'string')) return;
        const unknown = pair.map((side, k) => lacks(side, `${where}.pair[${k}]`));
        if (pair[0] !== pair[1] && !pair.includes('base')) {
          problems.push(`${where}.pair: must name "base" on one end, since every side is compared with base, got ${JSON.stringify(pair)}`);
          return;
        }
        const target = byId.get(entry.play);
        if (target !== undefined) pair.forEach((side, k) => { if (!unknown[k] && !playSides(target, sides).includes(side)) problems.push(`${where}.pair[${k}]: play "${entry.play}" does not run on ${JSON.stringify(side)}`); });
        if (typeof entry.play === 'string') once(`pair ${entry.play} ${[...pair].sort().join(' ')}`, where, `compares ${entry.play === '*' ? 'every play' : `play "${entry.play}"`} on ${pair.join(' and ')}`);
        const compared = entry.play === '*' ? [...byId.values()] : target === undefined ? [] : [target];
        problems.push(...allowanceProblems(entry, where, compared.flatMap((play) => pair.filter((side) => playSides(play, sides).includes(side)).map((side) => [play.id, side])), playScripts));
        return;
      }
      object({ plays: array(string(PLAY_ID), { min: 2, max: 2, unique: true }), on: string(SIDE), ...compareShared })(entry, where, problems);
      const { plays: named, on } = entry;
      const unknownOn = typeof on === 'string' && lacks(on, `${where}.on`);
      if (!Array.isArray(named) || named.length !== 2 || named[0] === named[1] || !named.every((id) => typeof id === 'string')) return;
      for (const [j, id] of named.entries()) {
        const play = byId.get(id);
        if (!PLAY_ID.test(id)) continue;
        if (play === undefined) problems.push(`${where}.plays[${j}]: ${JSON.stringify(id)} is no play of this check`);
        else if (typeof on === 'string' && !unknownOn && !playSides(play, sides).includes(on)) problems.push(`${where}.plays[${j}]: play "${id}" does not run on ${JSON.stringify(on)}`);
      }
      if (typeof on === 'string') once(`plays ${on} ${[...named].sort().join(' ')}`, where, `compares plays "${named[0]}" and "${named[1]}" on ${on}`);
      const compared = named.map((id) => byId.get(id)).filter((play) => play !== undefined && typeof on === 'string' && playSides(play, sides).includes(on));
      problems.push(...allowanceProblems(entry, where, compared.map((play) => [play.id, on]), playScripts));
    });
  }

  const linesAt = keyPath('$', 'knownLines');
  const linesShape = [];
  if (check.knownLines !== undefined) array(text)(check.knownLines, linesAt, linesShape);
  problems.push(...linesShape);
  if (linesShape.length === 0) {
    const named = new Map();
    (check.knownLines ?? []).forEach((name, i) => {
      const resolved = path.resolve(path.dirname(file), name);
      if (existsSync(resolved)) named.set(resolved, `${linesAt}[${i}]`);
      else problems.push(`${linesAt}[${i}]: no known-lines file at ${resolved}`);
    });
    try {
      loadKnownLines(knownLinesFiles(SERVER_ROOT, [...named.keys()]));
    } catch (err) {
      if (!err.problems) throw err;
      for (const problem of err.problems) {
        const owner = [...named].find(([where]) => problem.startsWith(`${where} `) || problem.startsWith(`${where}:`));
        problems.push(owner ? `${owner[1]}: ${problem}` : problem);
      }
    }
  }
  return problems;
}
