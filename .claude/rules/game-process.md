---
paths:
  - "index.js"
  - "lib/game-process.js"
  - "lib/unity-client.js"
  - "lib/stderr-drain.js"
  - "lib/steam-launch.js"
  - "lib/launch-record.js"
  - "lib/session-stores.js"
  - "test/steam-launch.test.js"
  - "test/launch-*.test.js"
  - "test/instance-*.test.js"
  - "test/placed-instance.test.js"
  - "test/wait-for-game-states.test.js"
  - "test/support/fake-proc.js"
---

# Game process

## Processes

- Spawn processes in `lib/`, never from the tool layer in `index.js`, with `stdio: "ignore"` or `runChild()`'s capture and an `error` handler; never `exec()` inheriting stdio.
- **A launch command that `waitsOnExit` writes its stderr to a detached drain** (`lib/stderr-drain.js`), never to a pipe the server reads: what the command starts inherits the stream, so a full unread pipe would block it and the server's exit would turn its next write into a SIGPIPE that can kill the game.
- The Steam executable (`waitsOnExit` false) runs with every stream closed, since it may become the Steam client.
- Keep every process the server spawns inheriting the temp folder `useOwnTempDir()` set in `wrapper.js` or `game.js`; only a launch of the user's own game gets the user's temp settings back, through `env: withUserTempDirs()`. Never delete that folder, and keep nothing in it that must outlive 7 days untouched.
- Bracket the first character and the extension of a macOS `pgrep`/`pkill` pattern (`[B]roforce.*[.]e[x]e`) so the `sh -c` line can't match itself, and verify it with the game closed: it must exit non-zero.

## Detection

- On Linux every detection, start time and kill goes through `ownedGameProcesses()` (`instances.md` › Ownership), and nothing is ever killed by name.
- `scanGameProcesses()` and `readEndpointRecord()` memoize for 750ms until `invalidateGameProcessScan()`.
- `sendCommand` declares the game dead only once it saw the process alive during that command.

## launch_game

- `docs/steam-launch.md` describes the Steam launches of the user's game with no `BROFORCE_LAUNCH_CMD`: a change to what they run, write or wait for updates it.
- A launch path's resolve sets `vanilla` true exactly when its command carries the vanilla instruction; `vanillaTookEffect()` reads nothing else.
- **Order**: every refusal, the repeat rule (`repeatRefusal()`) and the pre-flight (`preflightSteamLaunch()`) run before a `restart`'s kill, a refusal after the switch putting the previous target back (`restoreTarget()`); the Steam write (`prepareSteamLaunch()`) runs after the kill, just before the spawn. A restart launches only once the kill has seen the old process gone.
- Every reply advising a relaunch takes its call from `relaunchAdvice()`, so it names one the repeat rule accepts.

## The poll

- `pollUntilResponsive()` makes at least one attempt and ends no later than its deadline plus the 5s connect timeout and the 2s ping floor, which the two share; a read the game's progress lines show working runs until its CPU allowance or that end, whichever comes first.
- A handshake refusal ends the poll at once as `handshake-refused`, except a token refusal on an instance whose endpoint record has an address, retried to the deadline: the launcher copies a changed token within 2s.
