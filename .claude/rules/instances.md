---
paths:
  - "index.js"
  - "lib/instance.js"
  - "lib/session-stores.js"
  - "lib/game-process.js"
  - "lib/unity-client.js"
  - "docs/launcher-contract.md"
  - "test/instance*.test.js"
  - "test/placed-instance.test.js"
  - "test/support/stub-launcher.js"
---

# Instances

- `docs/launcher-contract.md` is the launcher contract: a change to what the server runs, reads, writes or waits for from the launcher updates it. Name no launcher anywhere in this repository, the `AGENTS.md` files included.
- Read the instance id only through `sessionInstanceId()` and `sessionFolder()` in `lib/instance.js`, and the session id (`CLAUDE_SESSION_ID`, else `CLAUDE_CODE_SESSION_ID` when that is unset or blank) only through `claudeSession()`.
- A per-id store takes its path from `lib/session-stores.js`, keyed by `sessionFolder()`, and is listed in `sessionStorePaths()`, whose paths the own-instance reaper deletes.
- **Own-instance mode** (`UNITY_INSPECTOR_INSTANCE_ID` set at all, even empty): the target is the instance or nothing, never the user's game. Both session variables stay in the launcher's environment.
- `game.js` reads the instance-absent refusal's `_meta.instanceAbsent`, `game_state { detail: true }`'s `instance.stage` and `stop_game`'s `target: "remote"`, and `lib/check` reads `launch_game`'s `state` and `instance.seq`, `game_state`'s `instancePending.retryInMs` and `game_state { detail: true }`'s `instance.root`, `instance.host` and `runningInstances`: keep each.

## Target

- **Pending**: an instance id whose launcher's `--help` went unanswered, or whose list gave no root (`targetPendingReason()`), leaves the target open, never falling back to the user's game.
- **A tool call keeps its target**: `launch_game` refuses a switch while `boundCalls` holds a call, checked again with nothing awaited before `setTarget()`; it counts itself from just before its own switch, so a second launch cannot switch back inside that switch's await.
- Every detection, kill, log and launch call takes `activeConfig()`.

## The launcher probe

- Put no verb but `--help` to a launcher until its `--help` has named `instance <id>`: a launcher without instance mode takes any other first word for a profile name and launches the user's game.

## Ownership

- On Linux an instance owns the Broforce process whose `/proc/<pid>/cwd` is its `work/`, and the user's game is any whose cwd is outside the instances root, any at all with no root known. Every detection, start time and kill obeys this.
- **Unplaceable instances**: while a launcher is configured and the server cannot place its instances (`unplaceableInstancesReason()`), every Broforce process reads as the user's, another session's included: `stop_game` signals nothing, `launch_game` on `steam` launches and stops nothing, and `gameDataLocations()` derives and remembers nothing.

## An instance on another machine

- Read the endpoint record only through `readEndpointRecord()`: it sets `placed` on the memoized instance config, which the client, `noPortMessage()` and the log readers read.
- A placed instance's host, port and token file come from the record, reread on every connect: a command after the record moved goes to the new address, and a call whose record goes mid-call stays on the last host. The socket is keyed on host and port.
- Every connection failure on a placed instance is worded by `placedConnectionHold()` from the record read again at the failure (for a token refusal, the one read just before the hello), never in the crash, remote-gone or `REMOTE_COPY_HINT` wording.

## Launch and stop

- Instance launches and stops are serialized (`acquireInstanceOp()`): a `stop_game` of the instance started after an instance `launch_game` ends that launch, and one started before never does.
- `restart` runs the launcher's stop first, and launches nothing when that stop answered `unknown` or left survivors.
- A placed instance is never signaled, nor one whose `game.pid` names a live non-Broforce process in its `work/`: only the launcher stops it (`stopPlacedInstance()`). A stop of an instance with no record at its start reads the record again afterwards (`placedAfterLocalStop()`); a record there makes the stop `unknown`, so `owner.pid` stays, `remove` is skipped and a restart launches nothing.
- **The gone marker**: in own-instance mode, a stop that found the instance already gone, or a remove that exited 0, writes the id's `goneInstanceMarker()`, on which the own-instance reaper asks the launcher nothing; every instance launch deletes it before its spawn. The gone check fails while any launch is still running, an earlier server process's included.
- Every claim of `owner.pid` goes through `claimInstance()`, and no claim creates the instance directory.

## The help channel

- Only the first tool listing waits for launch-argument help (`launchTiming.argsHelpGraceMs`); a later change to the help goes out as one `notifications/tools/list_changed` (`scheduleTailFollowUp()`).
