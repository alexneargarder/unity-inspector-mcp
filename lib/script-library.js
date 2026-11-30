import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

import { screenshotReply } from './backdrop.js';
import { RECORDER_SCRIPT_PREFIX, SIDECAR_SUFFIX, prepareClip, recordClip } from './clip-recording.js';
import { isGameRunning } from './game-process.js';
import { SESSION_ID_RE, sessionFolder } from './instance.js';
import { advanceFrames, framesOf, lacksLockstep, lockstep } from './lockstep.js';
import { collectLogDelta, readsUmmLog, snapshotLogs } from './log-delta.js';
import { INCLUDE_SOURCES, LEVEL_SEED_UNHOOK_CODE, classSource, includeClasses } from './script-include.js';
import { testResultsDir, testResultsRoot } from './session-stores.js';
import { COMMAND_CANCELED, LOCKSTEP_FRAME_ALLOWANCE_MS, LOCKSTEP_NO_FRAME_MS, REMOTE_GONE_MESSAGE, commandTimeout, toolCommand } from './unity-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts');
export const CSHARP_SCRIPTS_DIR = path.join(SCRIPTS_DIR, 'csharp');
export const TEST_SCRIPTS_DIR = path.join(SCRIPTS_DIR, 'tests');

export const NODE_ONLY_TOOLS = new Set([
  'capture_animations',
  'launch_game',
  'stop_game',
  'read_log',
  'list_scripts',
  'list_test_scripts',
  'run_test_script',
  'wait_for_game',
  'restart_server',
]);

const SOURCE_REQUIRED_TOOLS = new Set(['execute_script']);

const INCLUDING_PARAMS = { execute_code: 'code', execute_script: 'source' };

const LEVEL_SEED_NAME = /\bLevelSeed\b/;

const STEP_ONLY_PARAMS = {
  execute_script: { source: { type: 'string' }, name: { type: 'string' }, origin: { type: 'string' } },
};

export function unknownArgumentsProblem(tool, params, toolArguments, extra = {}) {
  const declared = toolArguments?.get(tool);
  if (!declared || params === null || typeof params !== 'object' || Array.isArray(params)) return null;

  const valid = [...Object.keys(declared), ...Object.keys(extra)];
  const unknown = Object.keys(params).filter((key) => !valid.includes(key));
  if (unknown.length === 0) return null;

  const names = unknown.map((key) => `"${key}"`).join(', ');
  return `${tool} has no argument${unknown.length > 1 ? 's' : ''} ${names}; ` +
    (valid.length > 0 ? `its arguments are ${valid.join(', ')}` : 'it takes no arguments');
}

const TYPE_CHECKS = {
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  integer: (value) => Number.isInteger(value),
  boolean: (value) => typeof value === 'boolean',
  object: (value) => isPlainObject(value),
  array: (value) => Array.isArray(value),
};

const TYPE_NAMES = {
  string: 'a string', number: 'a number', integer: 'an integer', boolean: 'a boolean', object: 'an object', array: 'an array',
};

function sentValue(value) {
  if (Array.isArray(value)) return 'an array';
  if (isPlainObject(value)) return 'an object';
  if (typeof value === 'string') return JSON.stringify(value.length > 60 ? `${value.slice(0, 60)}...` : value);
  return String(value);
}

function schemaProblem(schema, value, where) {
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.length > 0 && !types.some((type) => TYPE_CHECKS[type]?.(value))) {
    return `${where} must be ${types.map((type) => TYPE_NAMES[type]).join(' or ')}, got ${sentValue(value)}`;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return `${where} must be one of ${schema.enum.map((entry) => JSON.stringify(entry)).join(', ')}, got ${sentValue(value)}`;
  }
  if (Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i++) {
      const problem = schemaProblem(schema.items, value[i], `${where}[${i}]`);
      if (problem) return problem;
    }
  }
  if (isPlainObject(value) && schema.properties) {
    for (const [key, item] of Object.entries(value)) {
      if (item === null || item === undefined || !schema.properties[key]) continue;
      const problem = schemaProblem(schema.properties[key], item, `${where}.${key}`);
      if (problem) return problem;
    }
  }
  return null;
}

export function argumentTypeProblems(tool, params, toolArguments, extra = {}) {
  const declared = toolArguments?.get(tool);
  if (!declared || !isPlainObject(params)) return [];

  const schemas = { ...declared, ...extra };
  return Object.entries(params)
    .filter(([key, value]) => value !== null && value !== undefined && schemas[key])
    .map(([key, value]) => schemaProblem(schemas[key], value, key))
    .filter(Boolean)
    .map((problem) => `${tool}: ${problem}`);
}

export function withoutNullArguments(params) {
  if (!isPlainObject(params)) return params;
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== null));
}

const EXPECT_KEYS = ['success', 'contains', 'notContains'];

function expectProblems(expect) {
  if (typeof expect !== 'object' || expect === null || Array.isArray(expect)) {
    return ['"expect" must be an object'];
  }

  const problems = [];
  for (const key of Object.keys(expect)) {
    if (!EXPECT_KEYS.includes(key)) {
      problems.push(`unknown "expect" key "${key}" (allowed: ${EXPECT_KEYS.join(', ')})`);
    }
  }
  if ('success' in expect && typeof expect.success !== 'boolean') {
    problems.push('"expect.success" must be a boolean');
  }
  for (const key of ['contains', 'notContains']) {
    if (!(key in expect)) continue;
    const value = expect[key];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      problems.push(`"expect.${key}" must be an array of strings`);
    } else if (value.length === 0) {
      problems.push(`"expect.${key}" must not be empty`);
    }
  }
  if (!EXPECT_KEYS.some((key) => key in expect)) {
    problems.push(`"expect" must check at least one of ${EXPECT_KEYS.join(', ')}`);
  }
  return problems;
}

export function evaluateExpectations(expect, { result, errorMessage = null }) {
  const met = [];
  const unmet = [];

  const threw = errorMessage !== null && errorMessage !== undefined;
  const success = threw ? false : !(result && typeof result === 'object' && result.success === false);
  const haystack = threw ? errorMessage : JSON.stringify(result, null, 2) ?? '';

  if (expect.success !== undefined) {
    if (success === expect.success) {
      met.push(`success=${success}`);
    } else {
      unmet.push(`expected success=${expect.success}, got ${success}`);
    }
  }

  for (const needle of expect.contains || []) {
    if (haystack.includes(needle)) {
      met.push(`result contains ${JSON.stringify(needle)}`);
    } else {
      unmet.push(`expected result to contain ${JSON.stringify(needle)}`);
    }
  }

  for (const needle of expect.notContains || []) {
    if (haystack.includes(needle)) {
      unmet.push(`expected result not to contain ${JSON.stringify(needle)}`);
    } else {
      met.push(`result does not contain ${JSON.stringify(needle)}`);
    }
  }

  return { met, unmet };
}

export function parseScriptMetadata(content) {
  const metadata = {};
  const lines = content.split('\n');

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith('//')) break;

    const match = trimmed.match(/^\/\/\s*#(\w+)\s+(.*)/);
    if (match) {
      const key = match[1];
      const value = match[2].trim();
      if (key === 'args') {
        if (!metadata.args) metadata.args = [];
        metadata.args.push(value);
      } else {
        metadata[key] = value;
      }
    }
  }
  return metadata;
}

export async function listCSharpScripts(dir = CSHARP_SCRIPTS_DIR) {
  try {
    await fs.mkdir(dir, { recursive: true });
    const files = await fs.readdir(dir);
    const scripts = [];
    const errors = [];

    for (const file of files) {
      if (!file.endsWith('.cs')) continue;

      try {
        const filePath = path.join(dir, file);
        const content = await fs.readFile(filePath, 'utf-8');
        const metadata = parseScriptMetadata(content);

        scripts.push({
          file,
          name: metadata.name || file.replace('.cs', ''),
          description: metadata.description || 'No description',
          tags: metadata.tags || '',
          args: metadata.args || [],
          path: filePath,
        });
      } catch (err) {
        errors.push(`${file}: ${err.message}`);
      }
    }

    return {
      count: scripts.length,
      scripts,
      scriptsDirectory: dir,
      ...(errors.length > 0 ? { errors } : {}),
    };
  } catch (err) {
    return {
      error: err.message,
      count: 0,
      scripts: [],
    };
  }
}

export async function buildScriptCatalog() {
  const result = await listCSharpScripts();
  if (result.count === 0) {
    return '# C# Script Library\n\nNo scripts available yet. Create .cs files in scripts/csharp/ to add to the library.';
  }

  let catalog = '# C# Script Library\n\n';
  for (const script of result.scripts) {
    let line = `- ${script.name}: ${script.description}`;
    if (script.tags) {
      line += ` [tags: ${script.tags}]`;
    }
    if (script.args.length > 0) {
      line += ` [args: ${script.args.map(a => a.split(':')[0].trim()).join(', ')}]`;
    }
    catalog += line + '\n';
  }
  return catalog;
}

export function resolveInside(baseDir, candidate) {
  const resolved = path.resolve(baseDir, candidate);
  const relative = path.relative(baseDir, resolved);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Script path escapes the script library: ${candidate}`);
  }
  return resolved;
}

function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

const CLOSEST_SCRIPT_COUNT = 3;

async function scriptByCatalogName(scriptPath, filePath, dir) {
  const { scripts } = await listCSharpScripts(dir);
  const wanted = scriptPath.trim().toLowerCase();
  const named = (script) => `${script.file} ("${script.name}")`;

  const matches = scripts.filter((script) => script.name.toLowerCase() === wanted);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `Several library scripts are named "${scriptPath}" in the catalog: ${matches.map(named).join(', ')}. ` +
      'Pass the file name instead.'
    );
  }

  const distance = (script) => Math.min(
    editDistance(wanted, script.name.toLowerCase()),
    editDistance(wanted, script.file.replace(/\.cs$/, '').toLowerCase()),
  );
  const closest = scripts
    .map((script) => ({ script, score: distance(script) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, CLOSEST_SCRIPT_COUNT)
    .map(({ script }) => named(script));
  throw Object.assign(new Error(
    `Script not found: "${scriptPath}", taken as a library name, is neither a file in the script library ` +
    `(looked for ${filePath}) nor a script's catalog name.${closest.length > 0 ? ` Closest: ${closest.join(', ')}.` : ''}`
  ), { code: 'ENOENT' });
}

async function readScriptFile(file, takenAs) {
  let source;
  try {
    source = await fs.readFile(file, 'utf-8');
  } catch (err) {
    const reason = err.code === 'ENOENT' ? 'no file exists there' : `it could not be read (${err.code ?? err.message})`;
    throw Object.assign(new Error(`Script not found: ${file}, taken as ${takenAs}: ${reason}.`), { code: err.code });
  }
  const origin = await fs.realpath(file);
  return { source, name: path.basename(origin, '.cs'), origin };
}

export async function readScriptSource(scriptPath, { dir = CSHARP_SCRIPTS_DIR } = {}) {
  if (path.isAbsolute(scriptPath)) {
    return readScriptFile(scriptPath, 'an absolute path');
  }

  let resolved = scriptPath;
  if (!resolved.endsWith('.cs')) {
    resolved += '.cs';
  }

  const filePath = resolveInside(dir, resolved);
  try {
    return await readScriptFile(filePath, 'a library name');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const script = await scriptByCatalogName(scriptPath, filePath, dir);
  return readScriptFile(script.path, 'a library name');
}

export async function loadedScriptName(given, { dir = CSHARP_SCRIPTS_DIR } = {}) {
  try {
    return (await readScriptSource(given, { dir })).name;
  } catch {
    return given;
  }
}

export async function listTestScripts(dir = TEST_SCRIPTS_DIR) {
  const scripts = [];
  const errors = [];

  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') errors.push(`${dir}: ${err.message}`);
  }

  for (const file of files) {
    if (!file.endsWith('.json')) continue;

    const filePath = path.join(dir, file);
    try {
      const content = await fs.readFile(filePath, 'utf-8');
      const script = JSON.parse(content);

      scripts.push({
        name: file,
        title: script.name || file,
        description: script.description || 'No description',
        steps: script.steps?.length || 0,
        ...(script.args && typeof script.args === 'object' ? { args: script.args } : {}),
        path: filePath,
      });
    } catch (err) {
      errors.push(`${file}: ${err.message}`);
    }
  }

  return {
    count: scripts.length,
    scripts,
    scriptsDirectory: dir,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

export async function resolveTestScriptPath(scriptNameOrPath) {
  if (path.isAbsolute(scriptNameOrPath)) return scriptNameOrPath;

  let name = scriptNameOrPath;
  if (!name.endsWith('.json')) name += '.json';

  const resolved = resolveInside(TEST_SCRIPTS_DIR, name);
  try {
    await fs.access(resolved);
    return resolved;
  } catch {
    throw new Error(`Test script not found: ${scriptNameOrPath} (looked in ${resolved})`);
  }
}

const UNTIL_KEYS = ['timeout', 'interval'];
// setTimeout runs a longer delay at once
const MAX_WAIT_MS = 2147483647;
const STEP_KEYS = ['command', 'params', 'wait', 'expect', 'until', 'report', 'record'];
const SCRIPT_KEYS = ['name', 'description', 'args', 'steps', 'cleanup', 'continueOnFailure'];

function unknownKeyProblems(value, allowed, what) {
  return Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .map((key) => `unknown ${what} key "${key}" (allowed: ${allowed.join(', ')})`);
}

function untilProblems(until) {
  if (typeof until !== 'object' || until === null || Array.isArray(until)) {
    return ['"until" must be an object'];
  }

  const problems = [];
  for (const key of Object.keys(until)) {
    if (!UNTIL_KEYS.includes(key)) {
      problems.push(`unknown "until" key "${key}" (allowed: ${UNTIL_KEYS.join(', ')})`);
    }
  }
  if (typeof until.timeout !== 'number' || !Number.isFinite(until.timeout) || until.timeout < 0) {
    problems.push('"until.timeout" must be a number of seconds, 0 or more');
  }
  if ('interval' in until
    && (typeof until.interval !== 'number' || !Number.isFinite(until.interval) || until.interval <= 0)) {
    problems.push('"until.interval" must be a positive number of seconds');
  }
  return problems;
}

export function validateTestScriptSteps(steps, { label = 'step', toolArguments = null } = {}) {
  const unsupported = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const where = `${label} ${i + 1}`;
    const command = step?.command;
    if (isPlainObject(step)) {
      for (const problem of unknownKeyProblems(step, STEP_KEYS, 'step')) unsupported.push(`${where}: ${problem}`);
    }
    if (!command) {
      unsupported.push(`${where}: missing "command"`);
    } else if (NODE_ONLY_TOOLS.has(command)) {
      unsupported.push(`${where}: "${command}" is implemented by the MCP server, not the game`);
    } else if (toolArguments && !toolArguments.has(command)) {
      const gameTools = [...toolArguments.keys()].filter((tool) => !NODE_ONLY_TOOLS.has(tool));
      unsupported.push(`${where}: "${command}" is not a tool; the game-side tools are ${gameTools.join(', ')}`);
    } else {
      if (SOURCE_REQUIRED_TOOLS.has(command)) {
        const hasPath = typeof step.params?.path === 'string' && step.params.path.length > 0;
        const hasSource = Boolean(step.params?.source);
        if (hasPath && hasSource) {
          unsupported.push(`${where}: "${command}" takes params.path or params.source, not both`);
        } else if (!hasPath && !hasSource) {
          unsupported.push(`${where}: "${command}" needs params.path (a library script) or params.source`);
        } else if (hasSource && !(typeof step.params.name === 'string' && step.params.name.length > 0)) {
          unsupported.push(`${where}: "${command}" with params.source needs params.name, the name the script loads under`);
        }
      }
      try {
        toolCommand(command, step.params ?? {});
      } catch (err) {
        unsupported.push(`${where}: ${err.message}`);
      }
    }

    const gameCommand = command && !NODE_ONLY_TOOLS.has(command);
    const stray = gameCommand && unknownArgumentsProblem(command, step.params, toolArguments, STEP_ONLY_PARAMS[command]);
    if (stray) unsupported.push(`${where}: ${stray}`);
    if (gameCommand) {
      for (const problem of argumentTypeProblems(command, step.params, toolArguments, STEP_ONLY_PARAMS[command])) {
        unsupported.push(`${where}: ${problem}`);
      }
    }

    if (step?.expect !== undefined) {
      for (const problem of expectProblems(step.expect)) {
        unsupported.push(`${where}: ${problem}`);
      }
    }
    if (step?.until !== undefined) {
      for (const problem of untilProblems(step.until)) {
        unsupported.push(`${where}: ${problem}`);
      }
      if (step.expect === undefined) {
        unsupported.push(`${where}: "until" needs an "expect" to poll for`);
      }
    }
    if (step?.wait !== undefined
      && (typeof step.wait !== 'number' || !Number.isFinite(step.wait) || step.wait < 0 || step.wait > MAX_WAIT_MS)) {
      unsupported.push(`${where}: "wait" must be a number of milliseconds from 0 to ${MAX_WAIT_MS}`);
    }
    if (step?.report !== undefined && typeof step.report !== 'boolean') {
      unsupported.push(`${where}: "report" must be a boolean`);
    }
  }

  return unsupported;
}

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

const ARG_DECLARATION_KEYS = ['default', 'description'];

function argDeclarationProblems(declared) {
  if (declared === undefined) return [];
  if (!isPlainObject(declared)) return ['"args" must be an object of { default, description } declarations'];

  const problems = [];
  for (const [name, declaration] of Object.entries(declared)) {
    if (!isPlainObject(declaration)) {
      problems.push(`args.${name}: must be an object with "default" and/or "description"`);
      continue;
    }
    for (const key of Object.keys(declaration)) {
      if (!ARG_DECLARATION_KEYS.includes(key)) {
        problems.push(`args.${name}: unknown key "${key}" (allowed: ${ARG_DECLARATION_KEYS.join(', ')})`);
      }
    }
    if ('description' in declaration && typeof declaration.description !== 'string') {
      problems.push(`args.${name}: "description" must be a string`);
    }
  }
  return problems;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;
const WHOLE_PLACEHOLDER = /^\{\{\s*([A-Za-z_][\w-]*)\s*\}\}$/;

const hasArg = (args, name) => Object.hasOwn(args, name) && args[name] !== undefined;

function substitute(value, args, missing) {
  if (typeof value === 'string') {
    const whole = value.match(WHOLE_PLACEHOLDER);
    if (whole) {
      if (hasArg(args, whole[1])) return structuredClone(args[whole[1]]);
      missing.add(whole[1]);
      return value;
    }
    return value.replace(PLACEHOLDER, (placeholder, name) => {
      if (!hasArg(args, name)) {
        missing.add(name);
        return placeholder;
      }
      const arg = args[name];
      return typeof arg === 'string' ? arg : JSON.stringify(arg);
    });
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, args, missing));
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, args, missing)]));
  }
  return value;
}

function applyArgs(steps, args, label, problems) {
  return steps.map((step, i) => {
    if (!isPlainObject(step) || step.params === undefined) return step;
    const missing = new Set();
    const params = substitute(step.params, args, missing);
    for (const name of missing) {
      problems.push(`${label} ${i + 1}: no value for {{${name}}} (pass it in args or declare a default)`);
    }
    return { ...step, params };
  });
}

function expandIncludes(steps, label, problems) {
  steps.forEach((step, i) => {
    const key = INCLUDING_PARAMS[step?.command];
    const source = key && step.params?.[key];
    if (typeof source !== 'string') return;
    try {
      const expanded = includeClasses(source, Object.keys(INCLUDE_SOURCES), []);
      if (expanded !== source) step.sendParams = { ...step.params, [key]: expanded };
    } catch (err) {
      problems.push(`${label} ${i + 1}: ${err.message}`);
    }
  });
}

async function resolveScriptPaths(steps, label, problems) {
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.command === 'unload_script' && typeof step.params?.path === 'string') {
      step.sendParams = { ...step.params, path: await loadedScriptName(step.params.path) };
      continue;
    }
    if (!SOURCE_REQUIRED_TOOLS.has(step.command) || !step.params?.path) continue;
    try {
      const { path: scriptPath, ...rest } = step.params;
      const script = await readScriptSource(scriptPath);
      step.sendParams = {
        ...rest,
        source: script.source,
        name: rest.name ?? script.name,
        origin: rest.origin ?? script.origin,
      };
    } catch (err) {
      problems.push(`${label} ${i + 1}: params.path "${step.params.path}": ${err.message}`);
    }
  }
}

export async function prepareTestScript(scriptNameOrPath, givenArgs = {}, { toolArguments = null } = {}) {
  if (!isPlainObject(givenArgs)) throw new Error('"args" must be an object');

  const scriptPath = await resolveTestScriptPath(scriptNameOrPath);
  console.error(`Loading test script: ${scriptPath}`);
  const script = JSON.parse(await fs.readFile(scriptPath, 'utf-8'));

  if (!script.steps || !Array.isArray(script.steps)) {
    throw new Error('Script must have a "steps" array');
  }
  if (script.cleanup !== undefined && !Array.isArray(script.cleanup)) {
    throw new Error('"cleanup" must be an array of steps');
  }

  const problems = [...unknownKeyProblems(script, SCRIPT_KEYS, 'script'), ...argDeclarationProblems(script.args)];
  if (script.continueOnFailure !== undefined && typeof script.continueOnFailure !== 'boolean') {
    problems.push('"continueOnFailure" must be a boolean');
  }
  const args = {};
  if (isPlainObject(script.args)) {
    for (const [name, declaration] of Object.entries(script.args)) {
      if (isPlainObject(declaration) && declaration.default !== undefined) args[name] = declaration.default;
    }
  }
  const allowedArgs = new Set(isPlainObject(script.args) ? Object.keys(script.args) : []);
  for (const step of [...script.steps, ...(script.cleanup ?? [])]) {
    if (isPlainObject(step)) substitute(step.params, {}, allowedArgs);
  }
  for (const [name, value] of Object.entries(givenArgs)) {
    if (value === undefined) continue;
    if (allowedArgs.has(name)) args[name] = value;
    else problems.push(`unknown arg "${name}" (allowed: ${[...allowedArgs].join(', ') || 'none'})`);
  }

  const steps = applyArgs(script.steps, args, 'step', problems);
  const cleanup = applyArgs(script.cleanup ?? [], args, 'cleanup step', problems);
  problems.push(
    ...validateTestScriptSteps(steps, { toolArguments }),
    ...validateTestScriptSteps(cleanup, { label: 'cleanup step', toolArguments }),
  );
  expandIncludes(steps, 'step', problems);
  expandIncludes(cleanup, 'cleanup step', problems);

  if (problems.length === 0) {
    await resolveScriptPaths(steps, 'step', problems);
    await resolveScriptPaths(cleanup, 'cleanup step', problems);
  }

  if (problems.length > 0) {
    throw new Error(
      'Test script steps run directly against the game, so they are limited to game-side commands ' +
      'and the arguments each one declares. ' +
      `Invalid script: ${problems.join('; ')}`
    );
  }

  return { script, steps, cleanup, args };
}

function buildStepResult(step, index, duration, { result, errorMessage = null }) {
  const threw = errorMessage !== null && errorMessage !== undefined;
  const record = {
    step: index + 1,
    command: step.command,
    params: step.params,
    success: threw ? false : !(result && typeof result === 'object' && result.success === false),
    duration,
  };
  if (!threw) record.result = result;

  if (step.expect === undefined) {
    if (!record.success) {
      record.error = threw ? errorMessage : (result.error || 'Command reported failure');
    }
    return record;
  }

  const { met, unmet } = evaluateExpectations(step.expect, { result, errorMessage });
  record.success = unmet.length === 0;
  record.expect = step.expect;
  record.expectations = { met, unmet };
  if (threw) record.commandError = errorMessage;
  if (unmet.length > 0) record.error = `Unmet expectations: ${unmet.join('; ')}`;
  return record;
}

const LOCAL_GONE_MESSAGE = /Game process died|game likely crashed|Game is not running/;
const isGoneMessage = (message) => LOCAL_GONE_MESSAGE.test(message) || REMOTE_GONE_MESSAGE.test(message);

const delay = (ms, signal = null) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const done = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  signal?.addEventListener('abort', done, { once: true });
});

// UMM flushes its log buffer only after more than 0.5s of summed Time.deltaTime
export const UMM_FLUSH_WAIT_MS = 600;

const activeLogRuns = new Set();

function liftReport(record, reply) {
  let value = isPlainObject(reply) && 'result' in reply ? reply.result : reply;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch (err) {
      record.success = false;
      record.error = `report: the step's result is not JSON (${err.message})`;
      return null;
    }
  }
  if (!isPlainObject(value)) {
    record.success = false;
    record.error = 'report: the step\'s result is not a JSON object';
    return null;
  }
  delete record.result;
  record.reportLifted = true;
  return value;
}

async function runStep(step, index, { client, sleep, now, signal, hold = null }) {
  const command = toolCommand(step.command, step.sendParams ?? step.params ?? {});
  const { method, params } = command;
  const held = Boolean(hold?.held);
  const timeout = held ? commandTimeout(method, params, { lockstep: true }) : null;
  const started = now();
  const untilFrames = step.until ? framesOf(step.until.timeout * 1000) : 0;
  const intervalFrames = step.until ? Math.max(1, framesOf((step.until.interval ?? 1) * 1000)) : 0;
  const deadline = !step.until ? null
    : held ? started + LOCKSTEP_NO_FRAME_MS + untilFrames * LOCKSTEP_FRAME_ALLOWANCE_MS
      : started + step.until.timeout * 1000;
  const intervalMs = step.until ? (step.until.interval ?? 1) * 1000 : 0;

  let attempts = 0;
  let advanced = 0;
  let outcome;
  let record;
  for (;;) {
    attempts++;
    const attemptStarted = now();
    try {
      let result = await client.sendCommand(method, params, timeout);
      if (step.command === 'take_screenshot') result = await screenshotReply(command, result, client);
      outcome = { result };
    } catch (err) {
      outcome = { errorMessage: err.message, canceled: err.code === COMMAND_CANCELED || Boolean(signal?.aborted) };
    }
    record = buildStepResult(step, index, now() - attemptStarted, outcome);
    if (outcome.canceled) {
      record.success = false;
      record.canceled = true;
      record.error = `the run was canceled before the step's command answered (${outcome.errorMessage})`;
    }

    if (!step.until || record.success || signal?.aborted) break;
    if (outcome.errorMessage && isGoneMessage(outcome.errorMessage)) break;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (held) {
      const frames = Math.min(intervalFrames, untilFrames - advanced);
      if (frames <= 0) break;
      try {
        await advanceFrames(client, frames);
      } catch (err) {
        const canceled = err.code === COMMAND_CANCELED || Boolean(signal?.aborted);
        outcome = { errorMessage: err.message, canceled };
        record.success = false;
        record.error = `the game was not advanced ${frames} frames to the next attempt: ${err.message}`;
        if (canceled) record.canceled = true;
        break;
      }
      advanced += frames;
    } else {
      await sleep(Math.min(intervalMs, remaining), signal);
    }
    if (signal?.aborted) break;
  }

  if (step.until) {
    record.duration = now() - started;
    record.attempts = attempts;
    if (held) record.frames = advanced;
  }

  const report = step.report && record.success ? liftReport(record, outcome.result) : null;
  return { record, report, errorMessage: outcome.errorMessage ?? null };
}

function canceledLine(results, total) {
  const last = results[results.length - 1];
  if (last?.canceled) return `the run was canceled during step ${last.step} of ${total}, before its command answered`;
  return `the run was canceled after ${results.length} of ${total} steps`;
}

function failureLine(record) {
  const unmet = record.expectations?.unmet?.[0];
  const text = unmet ?? String(record.error ?? 'failed').split('\n')[0];
  return { step: record.step, command: record.command, error: text };
}

async function gameGoneReason(errorMessage, isRunning) {
  if (!errorMessage) return null;
  let alive = null;
  try {
    alive = await isRunning();
  } catch {
    alive = null;
  }
  if (alive === true) return null;
  if (alive === false || isGoneMessage(errorMessage)) return errorMessage;
  return null;
}

async function logDeltaFor(baseline, started) {
  if (baseline.error) return { error: baseline.error };
  try {
    return await collectLogDelta(baseline.snapshot, { started });
  } catch (err) {
    return { error: `log delta failed: ${err.message}` };
  }
}

async function optional(read) {
  try {
    return await read();
  } catch {
    return null;
  }
}

export async function runTestScript(scriptNameOrPath, unityClient, options = {}) {
  const {
    args: givenArgs = {},
    logPaths = null,
    gameStart = async () => null,
    crashLog = null,
    toolArguments = null,
    sleep = delay,
    now = Date.now,
    isRunning = () => isGameRunning(unityClient.gameConfig ?? undefined),
    refreshLogs = null,
    unfetchedLogs = "the remote game is gone, so its log was not fetched after the run: read it on the game's own machine",
    signal = null,
    clip = null,
    resultsFile = null,
    running = null,
  } = options;

  let prepared;
  try {
    prepared = await prepareTestScript(scriptNameOrPath, givenArgs ?? {}, { toolArguments });
  } catch (err) {
    console.error(`Error running test script: ${err.message}`);
    return { error: err.message, scriptPath: scriptNameOrPath, passed: false };
  }
  const { script, steps, cleanup, args } = prepared;
  const namesLevelSeed = [...steps, ...cleanup].some((step) => {
    const key = INCLUDING_PARAMS[step.command];
    const source = key && (step.sendParams ?? step.params)?.[key];
    return typeof source === 'string' && LEVEL_SEED_NAME.test(source);
  });

  let clipRun = null;
  if (clip !== null && clip !== undefined) {
    try {
      clipRun = await prepareClip({ clip, steps, cleanup });
    } catch (err) {
      return { error: err.message, scriptPath: scriptNameOrPath, passed: false };
    }
  }
  let hold = null;
  if (clipRun) {
    try {
      await lockstep(unityClient, 'begin');
    } catch (err) {
      const error = lacksLockstep(err)
        ? 'Nothing was run: the Unity Inspector Mod in this game lacks lockstep, which a clip run needs so every take reaches the recorded plan in the same state. Update the mod.'
        : `Nothing was run, since lockstep could not hold the game: ${err.message}`;
      return { error, scriptPath: scriptNameOrPath, passed: false };
    }
    let refusal = null;
    try {
      const listed = await unityClient.sendCommand('list_active_scripts', {});
      const own = new Set([...steps, ...cleanup]
        .map((step) => (step.command === 'execute_script' ? step.sendParams ?? step.params : null))
        .filter((params) => params && !params.compileOnly)
        .map((params) => params.name));
      const foreign = (Array.isArray(listed?.scripts) ? listed.scripts : []).map((loaded) => loaded?.name)
        .filter((name) => typeof name === 'string' && !name.startsWith(RECORDER_SCRIPT_PREFIX) && !own.has(name));
      if (foreign.length > 0) {
        const named = foreign.map((name) => `"${name}"`).join(', ');
        refusal = `Nothing was run: ${foreign.length === 1 ? `the script ${named} is` : `the scripts ${named} are`} loaded and this run does not load `
          + `${foreign.length === 1 ? 'it' : 'them'}, and a loaded script's patches and objects can change what the clip records. `
          + `Unload ${foreign.length === 1 ? 'it' : 'each'} with unload_script, then run again.`;
      }
    } catch (err) {
      refusal = `Nothing was run, since the loaded scripts could not be listed: ${err.message}`;
    }
    if (refusal) {
      const refused = { error: refusal, scriptPath: scriptNameOrPath, passed: false };
      try {
        await lockstep(unityClient, 'end');
      } catch (err) {
        refused.lockstep = `not ended: ${err.message}`;
      }
      return refused;
    }
    hold = { held: true };
  }
  const sidecarPath = (resultsFile ?? path.join(testResultsDir(), resultsFileName(scriptNameOrPath, now))).replace(/\.json$/, SIDECAR_SUFFIX);
  let clipReply = null;

  let baseline = null;
  let logRun = null;
  if (logPaths) {
    try {
      if (refreshLogs) await refreshLogs();
      baseline = { snapshot: await snapshotLogs(await logPaths(), await optional(gameStart)), since: Date.now() };
    } catch (err) {
      baseline = { error: `log baseline failed: ${err.message}` };
    }
    logRun = { overlapped: activeLogRuns.size > 0 };
    for (const other of activeLogRuns) other.overlapped = true;
    activeLogRuns.add(logRun);
  }

  const context = { client: unityClient, sleep, now, signal, hold };
  const startTime = now();
  const results = [];
  const reports = [];
  let lastError = null;
  let runError = null;
  let gameGone = false;
  let canceled = false;

  console.error(`Executing script: ${script.name || scriptNameOrPath}`);
  console.error(`Steps: ${steps.length}`);

  try {
    if (namesLevelSeed && !signal?.aborted) {
      if (running) running.levelSeed = true;
      try {
        const held = await unityClient.sendCommand('execute_code', { code: `${classSource('LevelSeed')}\nLevelSeed.Hold();` });
        if (held?.success === false) throw new Error(String(held.error ?? 'the hold failed'));
      } catch (err) {
        throw new Error(`No step was run, since the level seed could not hold the game's state at the run's start: ${err.message}`);
      }
    }
    for (let i = 0; i < steps.length; i++) {
      if (signal?.aborted) {
        canceled = true;
        break;
      }
      const step = steps[i];
      console.error(`Step ${i + 1}/${steps.length}: ${step.command}`);

      let outcome;
      if (clipRun?.index === i) {
        const stepStarted = now();
        const recording = await recordClip(clipRun, { client: unityClient, step, sidecarPath, signal, isRunning, hold });
        if (recording.failure) {
          const record = buildStepResult(step, i, now() - stepStarted, { errorMessage: recording.failure });
          record.success = false;
          record.error = `the clip was not recorded: ${recording.failure}`;
          if (recording.canceled) record.canceled = true;
          outcome = { record, report: null, errorMessage: recording.failure };
        } else {
          const record = buildStepResult(step, i, now() - stepStarted, { result: recording.plan });
          outcome = { record, report: step.report && record.success ? liftReport(record, recording.plan) : null, errorMessage: null };
          clipReply = recording.clip;
        }
      } else {
        outcome = await runStep(step, i, context);
      }
      const { record, report, errorMessage } = outcome;
      results.push(record);
      lastError = errorMessage;
      if (report) reports.push(report);
      if (signal?.aborted) {
        canceled = true;
        break;
      }

      if (!record.success) {
        console.error(`Step ${i + 1} failed: ${record.error}`);
        if (!script.continueOnFailure) break;
        if (await gameGoneReason(errorMessage, isRunning)) {
          gameGone = true;
          break;
        }
      }

      if (step.wait && hold?.held) {
        const frames = framesOf(step.wait);
        console.error(`Advancing ${frames} frames...`);
        try {
          await advanceFrames(unityClient, frames);
        } catch (err) {
          if (signal?.aborted) {
            canceled = true;
            break;
          }
          throw new Error(`step ${i + 1}'s wait of ${frames} frames did not run: ${err.message}`);
        }
      } else if (step.wait) {
        console.error(`Waiting ${step.wait}ms...`);
        await sleep(step.wait, signal);
      }
    }
    if (signal?.aborted) canceled = true;
  } catch (err) {
    runError = err.message;
    lastError ??= err.message;
  }

  const goneAfterSteps = cleanup.length > 0 || hold ? (gameGone ? lastError : await gameGoneReason(lastError, isRunning)) : null;
  let lockstepLeft = null;
  if (hold) {
    hold.held = false;
    if (!goneAfterSteps) {
      try {
        await lockstep(unityClient, 'end');
      } catch (err) {
        lockstepLeft = err.message;
      }
    }
  }

  const cleanupResults = [];
  let cleanupSkipped = null;
  if (cleanup.length > 0) {
    const gone = goneAfterSteps;
    if (gone) {
      gameGone = true;
      cleanupSkipped = `the game is gone (${gone}), so no cleanup step ran`;
    } else {
      for (let i = 0; i < cleanup.length; i++) {
        const step = cleanup[i];
        console.error(`Cleanup step ${i + 1}/${cleanup.length}: ${step.command}`);

        let outcome;
        try {
          outcome = await runStep(step, i, { ...context, signal: null });
        } catch (err) {
          outcome = {
            record: { step: i + 1, command: step.command, params: step.params, success: false, error: err.message },
            report: null,
            errorMessage: err.message,
          };
        }
        cleanupResults.push(outcome.record);
        if (outcome.report) reports.push(outcome.report);
        if (outcome.errorMessage) lastError = outcome.errorMessage;

        const goneNow = await gameGoneReason(outcome.errorMessage, isRunning);
        if (goneNow) {
          gameGone = true;
          const left = cleanup.length - i - 1;
          if (left > 0) cleanupSkipped = `the game is gone (${goneNow}); ${left} cleanup step(s) did not run`;
          break;
        }

        if (step.wait) {
          try {
            await sleep(step.wait);
          } catch {}
        }
      }
    }
  }

  let levelSeedHookLeft = null;
  if (namesLevelSeed && !gameGone && !(await gameGoneReason(lastError, isRunning))) {
    try {
      const result = await unityClient.sendCommand('execute_code', { code: LEVEL_SEED_UNHOOK_CODE });
      if (result?.success === false) levelSeedHookLeft = String(result.error ?? 'the removal failed');
    } catch (err) {
      levelSeedHookLeft = err.message;
    }
  }
  if (running) running.levelSeed = false;

  const successCount = results.filter((r) => r.success).length;
  const stepsPassed = !canceled && runError === null && results.length === steps.length
    && successCount === steps.length;
  const cleanupPassed = cleanupSkipped === null
    && cleanupResults.length === cleanup.length
    && cleanupResults.every((r) => r.success);
  const reportsPassed = reports.every((report) => report.passed !== false);

  const reply = {
    scriptName: script.name || scriptNameOrPath,
    description: script.description,
    passed: stepsPassed && cleanupPassed && reportsPassed,
    ...(Object.keys(args).length > 0 ? { args } : {}),
    totalSteps: steps.length,
    completedSteps: results.length,
    successfulSteps: successCount,
    failedSteps: results.length - successCount,
    totalDuration: now() - startTime,
    ...(runError !== null ? { error: runError } : {}),
    ...(canceled ? { canceled: canceledLine(results, steps.length) } : {}),
    results,
  };
  if (script.continueOnFailure) {
    reply.failures = [
      ...results.filter((r) => !r.success).map((r) => failureLine(r)),
      ...cleanupResults.filter((r) => !r.success).map((r) => ({ ...failureLine(r), cleanup: true })),
    ];
  }
  if (cleanup.length > 0) {
    reply.cleanup = cleanupResults;
    if (cleanupSkipped) reply.cleanupSkipped = cleanupSkipped;
  }
  if (clipReply) reply.clip = clipReply;
  if (levelSeedHookLeft) reply.levelSeedHook = `not removed: ${levelSeedHookLeft}`;
  if (lockstepLeft) reply.lockstep = `not ended: ${lockstepLeft}`;
  if (reports.length === 1) reply.report = reports[0];
  else if (reports.length > 1) reply.report = reports;
  if (baseline) {
    const alive = await optional(isRunning);
    const gone = gameGone || alive === false || Boolean(await gameGoneReason(lastError, isRunning));
    let refreshError = gone && refreshLogs && baseline.snapshot ? unfetchedLogs : null;
    const refresh = async () => {
      if (gone || !refreshLogs || !baseline.snapshot) return;
      try {
        await refreshLogs();
        refreshError = null;
      } catch (err) {
        refreshError = `log refresh failed: ${err.message}`;
      }
    };
    await refresh();
    if (!gone && baseline.snapshot && (await readsUmmLog(baseline.snapshot))) {
      await sleep(UMM_FLUSH_WAIT_MS);
      await refresh();
    }
    reply.logs = refreshError ? { error: refreshError } : await logDeltaFor(baseline, gone ? null : await optional(gameStart));
    activeLogRuns.delete(logRun);
    if (logRun.overlapped && !reply.logs.error) reply.logs.overlappingRun = true;
    if (gone && crashLog && baseline.since) {
      const tail = await optional(() => crashLog(baseline.since));
      if (tail) reply.logs.crashLog = tail;
    }
  }

  return reply;
}

// Claude Code saves an MCP result over 25,000 tokens to a file instead of showing it
export const TEST_REPLY_MAX_CHARS = 40000;
export const STEP_PREVIEW_MAX_CHARS = 300;
export const TEST_RESULTS_KEEP = 100;
export const RESULTS_SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export const REPORT_FIELD_MAX_CHARS = 2000;
const BULKY_REPORT_FIELDS = new Set(['events', 'stuck', 'survey']);

const REPLY_LEVELS = [
  { previews: 'all' },
  { previews: 'failed' },
  { previews: 'none' },
  { previews: 'none', logs: false },
  { previews: 'none', logs: false, report: 'trimmed' },
  { previews: 'none', logs: false, report: false },
  { previews: 'none', logs: false, report: false, steps: false },
];

function stepPreview(record) {
  const text = record.success
    ? (record.result === undefined ? undefined : JSON.stringify(record.result))
    : String(record.error ?? 'failed');
  if (text === undefined) return {};
  if (text.length <= STEP_PREVIEW_MAX_CHARS) return { preview: text };
  return { preview: text.slice(0, STEP_PREVIEW_MAX_CHARS), truncated: true };
}

function compactStep(record, previews) {
  const step = { step: record.step, command: record.command, passed: record.success };
  if (previews === 'all' || (previews === 'failed' && !record.success)) Object.assign(step, stepPreview(record));
  return step;
}

const RESULTS_FILE_PATTERN = /^[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/;
const SIDECAR_PATTERN = /^[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.frames\.tsv$/;

function resultsFileName(script, now) {
  const base = path.basename(String(script ?? 'script')).replace(/\.json$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-') || 'script';
  return `${base}-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.json`;
}

export function testResultsFile(script, { dir = testResultsDir(), now = Date.now } = {}) {
  return path.join(dir, resultsFileName(script, now));
}

function trimReport(report, dropped) {
  if (!isPlainObject(report)) return report;
  const kept = {};
  for (const [key, value] of Object.entries(report)) {
    const bulky = key !== 'checks'
      && (BULKY_REPORT_FIELDS.has(key) || (JSON.stringify(value)?.length ?? 0) > REPORT_FIELD_MAX_CHARS);
    if (bulky) dropped.add(`report.${key}`);
    else kept[key] = value;
  }
  return kept;
}

function shapeReply(full, level, file, maxChars) {
  const reply = {};
  const shed = { logs: [], reportFields: [], report: [], steps: [] };
  for (const [key, value] of Object.entries(full)) {
    if (key === 'results' || key === 'cleanup') {
      if (level.steps === false) shed.steps.push(key === 'results' ? 'the per-step list' : 'the cleanup list');
      else reply[key] = value.map((record) => compactStep(record, level.previews));
    } else if (key === 'logs' && level.logs === false) {
      shed.logs.push('logs');
    } else if (key === 'report' && level.report === false) {
      shed.report.push('report');
    } else if (key === 'report' && level.report === 'trimmed') {
      const dropped = new Set();
      reply.report = Array.isArray(value) ? value.map((one) => trimReport(one, dropped)) : trimReport(value, dropped);
      shed.reportFields.push(...dropped);
    } else {
      reply[key] = value;
    }
    if (key === 'passed') Object.assign(reply, file);
  }
  const omitted = [...shed.logs, ...shed.reportFields, ...shed.report, ...shed.steps];
  if (level.steps !== false && level.previews !== 'all') {
    omitted.unshift(level.previews === 'failed' ? 'the previews of passing steps' : 'every step preview');
  }
  if (omitted.length > 0) {
    reply.omitted = `Left out to fit ${maxChars} characters: ${omitted.join(', ')}`
      + (file.resultsFile ? '; resultsFile has them' : '');
  }
  return reply;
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
  const removed = files.slice(keep).flatMap(({ name }) => [name, name.replace(/\.json$/, SIDECAR_SUFFIX)]);
  if (keep === 0) removed.push(...entries.filter((entry) => SIDECAR_PATTERN.test(entry)));
  await Promise.all(removed.map((name) => fs.rm(path.join(dir, name), { force: true })));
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

export async function compactTestScriptReply(full, {
  script, root = testResultsRoot(), session = sessionFolder(), dir: givenDir = path.join(root, session), resultsFile: givenFile = null,
  maxChars = TEST_REPLY_MAX_CHARS, keep = TEST_RESULTS_KEEP, now = Date.now, idleMs = RESULTS_SESSION_IDLE_MS,
} = {}) {
  if (!Array.isArray(full?.results)) return full;

  const dir = givenFile ? path.dirname(givenFile) : givenDir;
  let file;
  try {
    await fs.mkdir(dir, { recursive: true });
    const resultsFile = givenFile ?? path.join(dir, resultsFileName(script, now));
    await fs.writeFile(resultsFile, JSON.stringify(full, null, 2), 'utf-8');
    file = { resultsFile };
  } catch (err) {
    file = { resultsFileError: `the full results could not be written: ${err.message}` };
    if (full.clip?.sidecar) {
      await fs.rm(full.clip.sidecar, { force: true });
      delete full.clip.sidecar;
    }
  }
  if (file.resultsFile) {
    try {
      await pruneResults(dir, keep);
      if (path.dirname(dir) === root) await pruneIdleSessions(root, dir, idleMs, now());
    } catch (err) {
      console.error(`Pruning ${dir} failed: ${err.message}`);
    }
  }

  let reply = null;
  for (const level of REPLY_LEVELS) {
    reply = shapeReply(full, level, file, maxChars);
    if (JSON.stringify(reply, null, 2).length <= maxChars) return reply;
  }
  return reply;
}
