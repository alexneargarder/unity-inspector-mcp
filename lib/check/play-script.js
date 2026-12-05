import { existsSync, statSync } from 'fs';
import fs from 'fs/promises';
import path from 'path';

import { readScriptSource, resolveTestScriptPath } from '../script-library.js';
import { isPlainObject } from './format/shape.js';

const PATH_STEP_COMMANDS = new Set(['execute_script', 'unload_script']);
const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)(?:\.[\w-]+)*\s*\}\}/g;

const isFile = (file) => existsSync(file) && statSync(file).isFile();

export async function derivePlayScript(play, side, { checkDir }) {
  const problems = [];
  let script;
  let scriptDir = checkDir;
  if (play.steps !== undefined) {
    script = { name: play.id, steps: structuredClone(play.steps) };
  } else {
    const beside = path.resolve(checkDir, play.script);
    const file = isFile(beside) ? beside : await resolveTestScriptPath(play.script);
    script = JSON.parse(await fs.readFile(file, 'utf8'));
    scriptDir = path.dirname(file);
  }
  if (!isPlainObject(script) || !Array.isArray(script.steps)) throw new Error(`Play ${play.id}'s script must be an object with a "steps" array`);
  const cleanup = Array.isArray(script.cleanup) ? script.cleanup : [];

  const args = { ...(play.args ?? {}), ...(play.sideArgs?.[side] ?? {}) };
  const declared = isPlainObject(script.args) ? script.args : {};
  const placeholders = new Set([...JSON.stringify([script.steps, cleanup]).matchAll(PLACEHOLDER)].map((match) => match[1]));
  if (Object.keys(args).length > 0) {
    script.args = { ...declared };
    for (const [name, value] of Object.entries(args)) {
      if (!Object.hasOwn(declared, name) && !placeholders.has(name)) {
        problems.push(`play ${play.id} on ${side}: arg "${name}" is neither declared by the script nor named by a placeholder`);
      } else {
        script.args[name] = { ...(isPlainObject(declared[name]) ? declared[name] : {}), default: value };
      }
    }
  }

  script.steps.forEach((step, i) => {
    if (isPlainObject(step) && isPlainObject(step.record) && step.record.name === undefined) step.record = { ...step.record, name: `step${i + 1}` };
  });

  for (const [list, label] of [[script.steps, 'step'], [cleanup, 'cleanup step']]) {
    for (const [i, step] of list.entries()) {
      const given = step?.params?.path;
      if (!isPlainObject(step) || !PATH_STEP_COMMANDS.has(step.command) || typeof given !== 'string' || path.isAbsolute(given) || given.includes('{{')) continue;
      const beside = path.resolve(scriptDir, given.endsWith('.cs') ? given : `${given}.cs`);
      if (isFile(beside)) {
        step.params = { ...step.params, path: beside };
        continue;
      }
      try {
        step.params = { ...step.params, path: (await readScriptSource(given)).origin };
      } catch (err) {
        if (step.command === 'execute_script') problems.push(`play ${play.id}: ${label} ${i + 1}: params.path "${given}": ${err.message}`);
      }
    }
  }

  if (problems.length > 0) throw Object.assign(new Error(problems.join('; ')), { problems });
  return script;
}

export async function writePlayScript({ out, check, play, side, take, script }) {
  const file = path.join(out, 'checks', check, 'plays', play, side, `take${take}`, 'script.json');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(script, null, 2)}\n`);
  return file;
}
