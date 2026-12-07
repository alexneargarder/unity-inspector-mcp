import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import { INSTANCE_ID_ENV, SESSION_ID_RE, serverStateDir, sessionFolder } from './instance.js';

export const LAUNCH_RECORDS_DIR_ENV = 'UNITY_INSPECTOR_LAUNCHES_DIR';
export const TEST_RESULTS_DIR_ENV = 'UNITY_INSPECTOR_TEST_RESULTS_DIR';
export const REMOTE_DIR_ENV = 'UNITY_INSPECTOR_REMOTE_DIR';

export const LAUNCH_OUTPUT_SUFFIXES = { steam: '.steam.stderr', instance: '.instance.stderr' };
export const LAUNCH_OUTPUT_FIFO_SUFFIX = '.fifo';
export const GONE_MARKER_SUFFIX = '.gone';
export const ADOPTION_MARKER_SUFFIX = '.adopting';

export function launchRecordsRoot(env = process.env, home) {
  if (env[LAUNCH_RECORDS_DIR_ENV]) return env[LAUNCH_RECORDS_DIR_ENV];
  return path.join(serverStateDir(env, home), 'launches');
}

export function launchRecordFile(env = process.env, home) {
  return path.join(launchRecordsRoot(env, home), `${sessionFolder(env)}.json`);
}

export function launchOutputFile(target = 'steam', env = process.env, home) {
  return path.join(launchRecordsRoot(env, home), `${sessionFolder(env)}${LAUNCH_OUTPUT_SUFFIXES[target]}`);
}

export function goneInstanceMarker(env = process.env, home) {
  return path.join(launchRecordsRoot(env, home), `${sessionFolder(env)}${GONE_MARKER_SUFFIX}`);
}

export function adoptionMarker(env = process.env, home) {
  return path.join(launchRecordsRoot(env, home), `${sessionFolder(env)}${ADOPTION_MARKER_SUFFIX}`);
}

export function launchOutputFifo(capture) {
  return `${capture}.${process.pid}-${randomBytes(6).toString('hex')}${LAUNCH_OUTPUT_FIFO_SUFFIX}`;
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function launchOutputFifoPattern(capture) {
  return new RegExp(`^${escapeRe(path.basename(capture))}\\.\\d+-[0-9a-f]+${escapeRe(LAUNCH_OUTPUT_FIFO_SUFFIX)}$`);
}

export function testResultsRoot(env = process.env, home) {
  if (env[TEST_RESULTS_DIR_ENV]) return env[TEST_RESULTS_DIR_ENV];
  return path.join(serverStateDir(env, home), 'test-results');
}

export function testResultsDir(env = process.env, home) {
  return path.join(testResultsRoot(env, home), sessionFolder(env));
}

export function remoteFilesRoot(env = process.env, home) {
  if (env[REMOTE_DIR_ENV]) return env[REMOTE_DIR_ENV];
  return path.join(serverStateDir(env, home), 'remote');
}

export function remoteFilesDir(env = process.env, home) {
  return path.join(remoteFilesRoot(env, home), sessionFolder(env));
}

export async function sessionStorePaths(id, env = process.env) {
  if (!SESSION_ID_RE.test(id)) throw new Error(`${JSON.stringify(id)} is not an instance id`);
  const named = { ...env, [INSTANCE_ID_ENV]: id };
  const captures = Object.keys(LAUNCH_OUTPUT_SUFFIXES).map((target) => launchOutputFile(target, named));
  const paths = [launchRecordFile(named), ...captures, goneInstanceMarker(named), adoptionMarker(named), testResultsDir(named), remoteFilesDir(named)];
  const launches = launchRecordsRoot(named);
  const names = await fs.readdir(launches).catch(() => []);
  for (const capture of captures) {
    const fifo = launchOutputFifoPattern(capture);
    paths.push(...names.filter((name) => fifo.test(name)).map((name) => path.join(launches, name)));
  }
  return paths;
}

export async function removeSessionStores(id, env = process.env) {
  const paths = await sessionStorePaths(id, env);
  const failed = [];
  for (const target of paths) {
    try {
      await fs.rm(target, { recursive: true, force: true });
    } catch (err) {
      failed.push({ path: target, error: err.code ?? err.message });
    }
  }
  return { paths, failed };
}
