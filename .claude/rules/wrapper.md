---
paths:
  - "wrapper.js"
  - "lib/stale-code.js"
  - "lib/session-stores.js"
  - "test/support/wrapper-harness.js"
---

# Hot Reload (wrapper.js)

## The session-end stop

- **The wrapper, not the child, stops the instance at session end**, through a reaper spawned detached with stdio ignored (`--reap` at shutdown, or under `--own-instance` `--reap-own-instance` before stdin is read).
- Start the `--reap-own-instance` reaper in a transient scope of the user's service manager wherever one answers, never under the test marker.
- The reaper waits for the child to be gone, killing it `SERVER_STOP_GRACE_MS` after the session end.
- `--reap` waits until 15s after the trigger while `owner.pid` names the wrapper, and longer while `adoptionMarker()` names a live newer wrapper. A wrapper with a session instance writes that marker as it starts, and its server deletes it once its first target resolution ends, never before its claim; each reaper poll reads the marker before `owner.pid`.
- Neither the wrapper nor a reaper removes `owner.pid`.

## The temp folder

- Keep `wrapper.js` calling `useOwnTempDir()` before it starts any process, in every mode.

## The pipes

- Each child's stdout and the client's stdin are decoded as UTF-8 per stream, so a multi-byte character split across pipe reads survives.
- A notice the wrapper adds to a reply (`FORGOTTEN_TARGET`) goes in a `content` item after the reply's own: `game.js call` prints only the first as the reply.
- **id=0**: MCP uses `id: 0` for init — check ids with `!== undefined && !== null`, never truthiness.

## Imports

- The wrapper imports nothing from `lib/` but `lib/instance.js`, `lib/session-stores.js` and `lib/stale-code.js`, and those import only `os`, `path`, `fs`, `crypto`, `url`, `lib/command-line.js` and each other, which keeps `WRAPPER_CODE_FILES` complete.
