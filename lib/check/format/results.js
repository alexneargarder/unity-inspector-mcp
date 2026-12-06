import {
  CHECK_ID, PLAY_ID, RECORD_NAME, ROLE, SIDE,
  absolutePath, any, array, boolean, commit, integer, map, nullable, number, object, oneOf, optional,
  relativePath, sha256, string, text, timestamp, validate,
} from './shape.js';

const play = object({
  check: string(CHECK_ID),
  play: string(PLAY_ID),
  side: string(SIDE),
  take: integer(1),
  try: integer(1),
  launch: integer(1),
  startedAt: timestamp,
  ms: number(0),
  complete: boolean,
  signature: nullable(string()),
  canceled: boolean,
  args: map(null, any),
  expected: array(object({ text: string(), holds: nullable(boolean), seen: any, reason: optional(string()) })),
  records: array(object({ name: string(RECORD_NAME), realFps: nullable(number(0)), longestFrameMs: number(0) })),
  files: array(object({
    path: relativePath,
    kind: oneOf(['clip', 'frames', 'events', 'still', 'screenshot', 'results']),
    record: optional(nullable(string(RECORD_NAME))),
    still: optional(nullable(integer(1))),
    frame: optional(nullable(integer(0))),
    width: optional(nullable(integer(1))),
    height: optional(nullable(integer(1))),
    sha256,
  })),
});

const repoBuild = object({
  value: text,
  commit,
  dirty: boolean,
  overlay: nullable(commit),
  id: text,
  path: absolutePath,
  record: absolutePath,
  recordSha256: sha256,
});
const folderBuild = object({ value: text, folder: absolutePath, treeSha256: sha256 });
const builds = map(ROLE, (value, at, problems) => (value !== null && typeof value === 'object' && 'folder' in value ? folderBuild : repoBuild)(value, at, problems));

export const validatePlay = (value) => validate(play, value);
export const validateBuilds = (value) => validate(builds, value);
