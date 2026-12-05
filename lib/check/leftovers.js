import fs from 'fs/promises';

import { runChild } from '../game-process.js';
import { launcherConfig } from '../instance.js';
import { sessionStorePaths } from '../session-stores.js';
import { validateResidue } from './format/archive.js';

const RESIDUE_TIMEOUT_MS = 45000;
const STORE_WAIT_MS = 60000;
const STORE_POLL_MS = 1000;

export async function leftovers(ids, { serverEnds }) {
  const launcher = launcherConfig(process.env);
  const instances = await Promise.all(ids.map(async (id) => {
    let residue = null;
    let error = launcher.reason;
    if (launcher.launchCommand !== null) {
      const args = [...launcher.leadingArgs, 'instance', id, 'residue', '--json'];
      const { code, signal, stdout, stderr, error: failure } = await runChild(launcher.launchCommand, args, { timeoutMs: RESIDUE_TIMEOUT_MS });
      const text = String(stdout ?? '');
      const problems = failure || code !== 0 ? [] : validateResidue(text);
      if (failure) error = failure.message;
      else if (code !== 0) error = String(stderr ?? '').trim() || `residue exited with ${code === null ? `signal ${signal}` : `status ${code}`}`;
      else if (problems.length > 0) error = problems.join('; ');
      else residue = text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
    }

    const deadline = (serverEnds[id] ?? Date.now()) + STORE_WAIT_MS;
    let stores;
    for (;;) {
      stores = [];
      for (const target of await sessionStorePaths(id, process.env)) if (await fs.access(target).then(() => true, () => false)) stores.push(target);
      const remaining = deadline - Date.now();
      if (stores.length === 0 || remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(STORE_POLL_MS, remaining)));
    }

    const left = (residue?.length ?? 0) > 0 || stores.length > 0;
    return { id, residue, stores, error, ok: left ? false : residue === null ? null : true };
  }));
  return { instances, ok: instances.every((instance) => instance.ok === true) };
}
