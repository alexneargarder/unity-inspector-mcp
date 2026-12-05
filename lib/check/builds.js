import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import { tokenizeCommand } from '../command-line.js';
import { validateBuildSet } from './format/build-set.js';
import { validateKeptBuild } from './format/kept-build.js';
import { validateBuilds } from './format/results.js';
import { INTO } from './format/shape.js';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;
const TAIL_LINES = 20;
const KEPT_LOG = /^.*(?:^|[ \t])(\/.*\.log)[ \t]*$/m;

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const roleKind = (entry) => ('repo' in entry ? 'repo' : 'folder' in entry ? 'folder' : 'mask');

const recordProblems = (record) => [
  ...validateKeptBuild(record),
  ...(Array.isArray(record?.mods) ? record.mods : [])
    .filter((mod) => typeof mod?.kind === 'string' && typeof mod?.folder === 'string' && !INTO.test(`${mod.kind}/${mod.folder}`))
    .map((mod) => `$.mods: ${JSON.stringify(mod.folder)} is not one folder name`),
];

async function recordFileSha256(folder) {
  try {
    return sha256(await fs.readFile(path.join(folder, 'kept-build.json')));
  } catch (error) {
    throw new Error(`${folder} holds no readable kept-build.json (${error.code ?? error.message})`);
  }
}

function intoProblems(side, entries) {
  const problems = [];
  const seen = new Map();
  for (const entry of entries) {
    if (!seen.has(entry.into)) seen.set(entry.into, entry.role);
    else problems.push(`${entry.role} on ${side}: goes into ${entry.into}, as ${seen.get(entry.into)} does`);
  }
  return problems;
}

function withsOf({ check, sides }, side, role) {
  const builds = check.builds ?? {};
  return (builds[role].with ?? []).flatMap((named) => {
    const dot = named.indexOf('.');
    const other = named.slice(dot + 1);
    const otherSide = dot === -1 ? side : named.slice(0, dot);
    return Object.hasOwn(builds, other) && roleKind(builds[other]) === 'repo' && sides.includes(otherSide) ? [`${otherSide}.${other}`] : [];
  });
}

function entriesOf({ check, nodes }, side) {
  return Object.keys(check.builds ?? {}).flatMap((role) => {
    const node = nodes.get(`${side}.${role}`);
    if (node.kind === 'mask') return [{ role, into: node.entry.into, mask: true }];
    if (node.kind === 'folder') return [{ role, into: node.entry.into, folder: node.folder, record: null }];
    return (node.record?.mods ?? []).map((mod) => ({
      role,
      into: `${mod.kind}/${mod.folder}`,
      folder: path.join(node.path, 'UMM', mod.kind, mod.folder),
      record: path.join(node.path, 'kept-build.json'),
    }));
  });
}

export async function planBuilds({ check, file, sides, values }) {
  const checkDir = path.dirname(path.resolve(file));
  const builds = check.builds ?? {};
  const roles = Object.keys(builds);
  const problems = [];

  let builder = null;
  let noBuilder = 'BROFORCE_BUILD_CMD is not set';
  const configured = String(process.env.BROFORCE_BUILD_CMD ?? '').trim();
  if (configured) {
    try {
      builder = tokenizeCommand(configured);
    } catch (error) {
      noBuilder = `BROFORCE_BUILD_CMD could not be read as a command (${error.message})`;
    }
    if (builder?.length === 0) {
      builder = null;
      noBuilder = 'BROFORCE_BUILD_CMD holds no command';
    }
  }

  const state = new Map();
  const cycles = new Set();
  const visit = (key, stack) => {
    if (state.get(key) === 'done') return;
    if (state.get(key) === 'open') {
      const cycle = [...stack.slice(stack.indexOf(key)), key];
      const name = cycle.slice(0, -1).sort().join(' ');
      if (!cycles.has(name)) {
        cycles.add(name);
        problems.push(`"with" goes round in a cycle: ${cycle.join(' -> ')}`);
      }
      return;
    }
    state.set(key, 'open');
    const [side, role] = [key.slice(0, key.indexOf('.')), key.slice(key.indexOf('.') + 1)];
    for (const next of withsOf({ check, sides }, side, role)) visit(next, [...stack, key]);
    state.set(key, 'done');
  };
  for (const side of sides) for (const role of roles) if (roleKind(builds[role]) === 'repo') visit(`${side}.${role}`, []);

  const nodes = new Map();
  for (const side of sides) {
    for (const role of roles) {
      const entry = builds[role];
      const kind = roleKind(entry);
      const given = values[side]?.[role];
      const node = { side, role, entry, kind, value: null };
      nodes.set(`${side}.${role}`, node);
      if (kind === 'mask') continue;
      if (kind === 'folder') {
        node.value = given ?? entry.folder;
        node.folder = given !== undefined ? path.resolve(given) : path.resolve(checkDir, entry.folder);
        const isDirectory = await fs.stat(node.folder).then((stat) => stat.isDirectory(), () => false);
        if (!isDirectory) {
          problems.push(`${role} on ${side}: the folder ${node.folder} is not a directory`);
          continue;
        }
        try {
          const files = [];
          const walk = async (dir, rel) => {
            for (const name of await fs.readdir(dir)) {
              const full = path.join(dir, name);
              const stat = await fs.stat(full);
              if (stat.isDirectory()) await walk(full, `${rel}${name}/`);
              else if (stat.isFile()) files.push([`${rel}${name}`, full]);
            }
          };
          await walk(node.folder, '');
          files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
          const tree = crypto.createHash('sha256');
          for (const [rel, full] of files) tree.update(`${rel}\0${sha256(await fs.readFile(full))}\n`);
          node.treeSha256 = tree.digest('hex');
        } catch (error) {
          problems.push(`${role} on ${side}: the folder ${node.folder} cannot be read (${error.code ?? error.message})`);
        }
        continue;
      }
      node.value = given ?? entry.commit ?? null;
      if (node.value === null) {
        problems.push(`${role} on ${side}: no value; give --build ${role}=<value> or --build ${side}.${role}=<value>, or a "commit" in the check file`);
      } else if (path.isAbsolute(node.value)) {
        const recordPath = path.join(node.value, 'kept-build.json');
        try {
          const record = JSON.parse(await fs.readFile(recordPath, 'utf8'));
          const invalid = recordProblems(record);
          if (invalid.length > 0) throw new Error(`is not a valid kept build record: ${invalid.join('; ')}`);
          node.path = await fs.realpath(node.value);
          node.recordSha256 = await recordFileSha256(node.path);
          node.record = record;
        } catch (error) {
          problems.push(`${role} on ${side}: ${node.value} is no kept build: ${recordPath} ${error.code === 'ENOENT' ? 'does not exist' : error.message}`);
        }
      } else if (builder === null) {
        problems.push(`${role} on ${side}: the rev ${node.value} needs the configured builder, and ${noBuilder}`);
      }
    }
  }

  const plan = { check, checkDir, sides, builder, nodes };
  for (const side of sides) problems.push(...intoProblems(side, entriesOf(plan, side)));
  if (problems.length > 0) return { ok: false, exit: EXIT_USAGE, message: problems.join('\n') };
  return { ok: true, plan };
}

export async function resolveBuilds({ out, plan }) {
  const { checkDir, builder, nodes } = plan;
  const roles = Object.keys(plan.check.builds ?? {});
  const invocations = new Map();
  const built = new Map();
  const failures = [];
  let firstStart = null;
  let lastEnd = null;
  const build = (key) => {
    if (built.has(key)) return built.get(key);
    const node = nodes.get(key);
    const done = (async () => {
      if (node.record) return node;
      const inputs = await Promise.all(withsOf(plan, node.side, node.role).map(build));
      if (inputs.includes(null) || failures.length > 0) return null;
      const { repo, target, project } = node.entry;
      const args = [
        'build', /[\\/]/.test(repo) ? path.resolve(checkDir, repo) : repo, node.value,
        ...(target !== undefined ? ['--target', target] : project !== undefined ? ['--project', project] : []),
        ...inputs.flatMap((input) => ['--with', input.path]),
      ];
      const invocationKey = JSON.stringify(args);
      if (!invocations.has(invocationKey)) {
        const invocation = { rev: node.value, nodes: [] };
        firstStart ??= Date.now();
        invocation.result = new Promise((resolve) => {
          let stdout = '';
          let stderr = '';
          let settled = false;
          const fail = (exit, text) => {
            failures.push({ invocation, exit, text });
            return null;
          };
          const settle = async (outcome) => {
            if (settled) return;
            settled = true;
            lastEnd = Date.now();
            resolve(await outcome());
          };
          const child = spawn(builder[0], [...builder.slice(1), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
          child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
          child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data; });
          child.on('error', (error) => settle(() => fail(EXIT_FAILED, `the builder could not start (${error.code ?? error.message})`)));
          child.on('close', (code, signal) => settle(async () => {
            const lines = stderr.trimEnd().split('\n');
            const tail = stderr.trim() === '' ? 'The builder wrote nothing to stderr.' : `The builder's stderr ends:\n${lines.slice(-TAIL_LINES).join('\n')}`;
            if (code === 1) {
              const log = stderr.match(KEPT_LOG)?.[1];
              return fail(EXIT_FAILED, `${!log ? 'the builder named no kept log. ' : tail.includes(log) ? '' : `its log is kept at ${log}. `}${tail}`);
            }
            if (code === 2) return fail(EXIT_USAGE, `the builder refused it:\n${stderr.trim()}`);
            if (code !== 0) return fail(EXIT_FAILED, `the builder ${signal ? `was ended by ${signal}` : `exited ${code}`}. ${tail}`);
            let record;
            try {
              record = JSON.parse(stdout);
            } catch (error) {
              return fail(EXIT_FAILED, `the builder printed no record JSON (${error.message})`);
            }
            const invalid = recordProblems(record);
            if (invalid.length > 0) return fail(EXIT_FAILED, `the builder printed an invalid record: ${invalid.join('; ')}`);
            try {
              return { record, recordSha256: await recordFileSha256(record.path) };
            } catch (error) {
              return fail(EXIT_FAILED, error.message);
            }
          }));
        });
        invocations.set(invocationKey, invocation);
      }
      const invocation = invocations.get(invocationKey);
      invocation.nodes.push(node);
      const result = await invocation.result;
      if (result === null) return null;
      node.record = result.record;
      node.recordSha256 = result.recordSha256;
      node.path = result.record.path;
      return node;
    })();
    built.set(key, done);
    return done;
  };
  await Promise.all([...nodes.keys()].filter((key) => nodes.get(key).kind === 'repo').map(build));
  const timing = { buildStartedAt: firstStart, buildEndedAt: lastEnd };

  if (failures.length > 0) {
    const message = failures.map(({ invocation, text }) => {
      const byRole = new Map();
      for (const node of invocation.nodes) byRole.set(node.role, [...(byRole.get(node.role) ?? []), node.side]);
      const who = [...byRole].map(([role, onSides]) => `${role} on ${onSides.join(' and ')}`).join(', ');
      return `The build of ${who} at ${invocation.rev} failed: ${text}`;
    }).join('\n');
    return { ok: false, exit: failures.some((failure) => failure.exit === EXIT_USAGE) ? EXIT_USAGE : EXIT_FAILED, message, ...timing };
  }

  const duplicates = plan.sides.flatMap((side) => intoProblems(side, entriesOf(plan, side)));
  if (duplicates.length > 0) return { ok: false, exit: EXIT_USAGE, message: duplicates.join('\n'), ...timing };

  const result = {};
  for (const side of plan.sides) {
    const sideBuilds = {};
    for (const role of roles) {
      const node = nodes.get(`${side}.${role}`);
      if (node.kind === 'folder') sideBuilds[role] = { value: node.value, folder: node.folder, treeSha256: node.treeSha256 };
      if (node.kind !== 'repo') continue;
      const { record } = node;
      sideBuilds[role] = {
        value: node.value,
        commit: record.commit,
        dirty: record.dirty,
        overlay: record.buildFiles.overlaid ? record.buildFiles.templatesCommit : null,
        id: record.id,
        path: node.path,
        record: path.join(node.path, 'kept-build.json'),
        recordSha256: node.recordSha256,
      };
    }
    const invalid = validateBuilds(sideBuilds);
    if (invalid.length > 0) throw new Error(`builds.json for ${side} is invalid: ${invalid.join('; ')}`);
    const folder = path.join(out, 'checks', plan.check.check, 'sides', side);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'builds.json'), `${JSON.stringify(sideBuilds, null, 2)}\n`);
    result[side] = { builds: sideBuilds, entries: entriesOf(plan, side) };
  }
  return { ok: true, sides: result, ...timing };
}

export async function writeBuildSet(file, { check, side, entries, only }) {
  const set = { buildSet: 1, check, side, only, entries };
  const problems = validateBuildSet(set);
  if (problems.length > 0) throw new Error(`the build set for ${side} is invalid: ${problems.join('; ')}`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(set, null, 2)}\n`);
}
