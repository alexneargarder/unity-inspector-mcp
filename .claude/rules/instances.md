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

- **The launcher contract** is `docs/launcher-contract.md`: the instance directory's files, `instance list --json`'s JSON Lines, `port`, the endpoint record, `owner.pid` and every budget. A change to what the server runs, reads, writes or waits for there updates it. No launcher is named anywhere in this repository, the `AGENTS.md` files included.
- **Which instance**: `UNITY_INSPECTOR_INSTANCE_ID` names it whenever it is set, even empty or malformed (own-instance mode, below), else `CLAUDE_SESSION_ID`; `sessionInstanceId()` and `sessionFolder()` in `lib/instance.js` are the only readers of either.
- A server has an instance when the platform is Linux, the id matches `^[A-Za-z0-9_-]{1,64}$`, `BROFORCE_INSTANCE_CMD` names a launcher, and that launcher's `--help` names `instance <id>`. Outside own-instance mode anything else serves the user's game, never a refusal (an unanswered `--help` is pending, under Target); a malformed `CLAUDE_SESSION_ID` is logged to stderr once and treated as absent.
- The server never derives a port and never passes `--port`: the launcher allocates it and the server reads `port` back.
- **Per-id stores**: the launch record, the launcher's output capture, the remote copies and the test results are one each per `sessionFolder()` (the id when it matches the pattern, else `pid-<parent pid>`), so two servers never share one. Every such path lives in `lib/session-stores.js`.
- **Own-instance mode**: `UNITY_INSPECTOR_INSTANCE_ID` in the environment at all, even empty (`wrapper.js --own-instance` sets it, `wrapper.md`), keeps the server off the user's game: the target is `instance` or nothing. `CLAUDE_SESSION_ID` stays in the launcher's environment.
- **Own-instance mode with no usable instance** (not Linux, no launcher, one without instance mode, an empty or malformed id): every tool but `list_scripts` and `list_test_scripts` is refused naming the reason, with `_meta: { instanceAbsent: true }`; `game_state` answers it as a non-error reply with `target: null` and `instanceReason`. A valid id whose launcher's `--help` or list went unanswered is pending (Target), never a fallback.
- **`launch_game` in own-instance mode**: `steam: true` is refused, and `{}` while no instance is ready, saying nothing was launched. `remote` works with or without an instance, and `launch_game {}` from it goes back to the instance or is refused with the target left on the remote.

## Target

- The server holds one target, `instance`, `steam` or `remote` (`remote.md`). `resolveTarget()` settles it once: `instance` when `instanceTargetReady()` (an id of its own, the probe passed, the root known), else `steam`, or nothing in own-instance mode, adopting a running instance. Only `launch_game` changes it after that, pointing at a game already running rather than relaunching it unless `restart` is true.
- **Pending**: while the server has an instance id and a usable launcher whose `--help` went unanswered or whose list gave no root (`targetPendingReason()`), the target stays open. Every tool but `game_state`, `list_scripts` and `list_test_scripts` is refused with that reason, `launch_game` only without `steam: true`, `game_state` reports `target: null` and the reason, and the next call past the cooldown resolves again. A call decides from one read of the probe and the root (`readLauncher()`).
- **A tool call keeps its target**: `launch_game` refuses a switch while any call but `launch_game`, `stop_game` and the target-free ones is running (`boundCalls`), checked again with nothing awaited before `setTarget()`; `launch_game` counts itself from just before its own switch, so a second launch cannot switch back inside that switch's await.
- **A launch validates everything before it switches** (the unplaceable-instances refusal, `launchArgs`, the launch command, the restart pre-flight); a refusal, a failed pre-flight or a failed first spawn puts the previous target back (`restoreTarget()`).
- Every detection, kill, log and launch call takes `activeConfig()`. With no port, every tool fails with `noPortMessage()`'s reason, the one `pollUntilResponsive()` gives.
- `launch_game` and `wait_for_game` are refused while a command is in flight or queued, or a `simulate_input` plan is between its polls.
- **The recorded `port` is used only while a game of ours is running** (`instanceOwnsGame()`: an owned process, a validated pidfile, or an endpoint record), re-checked on every `pointClientAtTarget()`; with no owned game the client has no port.

## The launcher probe and the instances root

- **`--help` is the only question safe to put to a launcher that may have no instance mode**: one without it takes any other first word for a profile name and launches the user's game. The verdict is that phrase anywhere in an exit-0 `--help`'s output; the setting's leading arguments go to `--help` as to every verb.
- The probe runs once per server process, started at startup, and commands await it. A `--help` that could not spawn, timed out (5s), exited non-zero or printed nothing is asked again after 15s (`launchTiming.probeRetryMs`), and how it ended is appended to every reason naming it; a clean answer printing text without the phrase is final for the process. `restart_server` re-asks.
- **The instances root**: `discoverInstancesRoot()` runs `instance list --json` (4s) only after the probe passed, and reads `instancesRoot` and `stageRoot` from the header, both resolved through symlinks since `/proc/<pid>/cwd` reads the resolved path. A non-absolute one is null; no `stageRoot` means no stage.
- **The probe and the discovery run whenever `BROFORCE_INSTANCE_CMD` is set**, whatever the id, on Linux only. With no launcher every Broforce process counts as the user's.
- A failed discovery is retried after 15s (`launchTiming.rootRetryMs`). Until it answers, a server with an id is pending, one without serves the user's game under the unplaceable-instances guard, and the reason reaches `game_state`'s `instanceReason` and `launch_game`'s reply.
- A discovered root is `Object.assign`ed into the memoized configs, never replacing them.

## Ownership

- A Broforce process is one whose `/proc/<pid>/comm` is `Broforce.x86_64`; one whose comm starts with `Broforce` and whose `argv[0]` basename matches `/^Broforce.*\.x86_64$/` (a renamed binary); or one whose command line names `Broforce*.exe` and whose comm is a wine/proton form or `Broforce`-prefixed. `comm` truncates at 15 characters (`Broforce_beta.exe` arrives as `Broforce_beta.e`). The Proton half has not been exercised against a live Proton launch.
- An instance owns the process whose `/proc/<pid>/cwd` is its `work/`; the user's game is any whose cwd is not under the instances root, and with no root known, any at all. Every detection, start time and kill obeys this.
- Windows and macOS keep the name-based behavior. Switching target leaves the other target's game running, which the launch reply says when that game is still up.

## An instance on another machine

- The launcher may run the game where this machine cannot see its process or read its files, and write an endpoint record. The target stays `instance`, so claim, launch, restart, stop, remove and the failure tail still go through the local directory and the launcher.
- `parseEndpointRecord()` checks `host`, `port` and `tokenFile` by the declared remote's rules: a null field is absent, none of the three is a vanilla game's record, some but not all a broken one. Callers take it from `readEndpointRecord()`, which also sets it as `placed` on the memoized instance config, the field the client, `noPortMessage()` and the log readers read.
- **Liveness**: `up` with a live, non-zombie `watch` pid whose start time matches is running, any other record unknown, no record the local scan; no `game.pid` beside a record is read. Any record counts as owned, so the instance is adopted after `restart_server` or a crash respawn.
- **A placed instance's address**: only while the record has one, the port, the token file and the client's host come from it, reread on every connect, so a command after the record moved goes to the new address and a call whose record goes mid-call stays on the last host. The socket is keyed on host and port, so a changed address, or a local game on the same port number, gets a fresh socket.
- `game_state` and `launch_game` reply `remote: {host, port, tokenFile}` beside `instance`, and logs, screenshots, `run_test_script` and `capture_animations` handle files as on a remote target (`remote.md`).
- A vanilla game's record gives no port: `noPortMessage()` words it as a vanilla game, with relaunch advice from the launch record, and it counts as an already-running vanilla game only while it reads running.
- **A placed instance's replies**: connect failures, closes, token refusals, the readiness poll's no-answer state and the vanilla start confirmation are worded as the launcher holding the connection (`placedConnectionHold()`), quoting the record's `state` and `reason` or naming a broken record's file, never in the crash or remote-gone wording, and never with `REMOTE_COPY_HINT`. Each takes the record read again at the failure, a token refusal the one read just before the hello; a record gone by then gets the local instance's wording.

## Launch

- **`restart` always runs the launcher's stop first**; one that could not stop the game (`unknown`, or survivors) launches nothing and reports the survivors, and the reply says `restarted` only when a game was stopped. No `unknown` refusal applies to an instance, a `lost` record included.
- Whether a game is already running is the cwd rule's answer or the record's, never a ping. A validated pidfile naming a live game refuses the launch; a listener on the instance's port does not.
- **The launch command is waited out**: 180s (`launchTiming.instanceBudgetMs`), then on while the launch is pending (`launchPending()`) up to 600s (`launchTiming.launchCommandMs`), the reply giving the time waited past 180s. A launch outlives its server: a second launch meets the launcher's lock and quotes it, and the next call once the record is written adopts the game.
- **Launch and stop are serialized** (`acquireInstanceOp()`). A `stop_game` of the instance started after an instance `launch_game` ends that launch before its verdict (at once on the command or between cap relaunches, unrun if still queued for the lock), and the launch answers `state: "stopped"`. A stop started before the launch never ends it; one arriving after the command exited runs once the launch lets go.
- **Exit 75 is the launcher's refusal at its cap**: the server launches again every 5s (`launchTiming.capPollMs`) for up to 120s (`launchTiming.capWaitMs`), then answers `cap-reached` quoting the last refusal and how many launches were refused over how long, with no `runningInstances`. A relaunch failing another way ends the loop as that failure, and a cancel wakes the pause.
- **A failed launch command**: any other non-zero exit is answered as `launcher-failed` with the launcher's run time, plus the poll's `lastError` when it failed during the poll; a vanilla launch's reply gives no run time.
- **The failure's quote** (`launchFailureTail()`): the last 20 timestamped lines this launch wrote to `launch.log` (the whole file when the launcher emptied it), from at most its last 64KB (the game's own stdout lands in `launch.log` untimestamped); then the launcher's output capture (`game-process.md`).
- **After a clean exit** (not `vanilla`) the server waits up to 10s for an endpoint record or a `port` file written since the spawn (`waitForLaunchEndpoint()`). A `port` file's port stands in during that launch's own poll only, until 180s after the file's mtime (`launchTiming.portReservationMs`); a record points the client at its address.
- Neither appearing is a `no-port` failure naming both files, worded apart for a launcher that had not finished and for a file the launch did not write, which the message dates. A vanilla launch takes only a record written since its spawn, and an older one answers `no-process` naming it.
- A polled launch's reply carries `instance: {id, port}`, `logs` (the instance's two paths, or the mirror paths while a record has an address) and `runningInstances`; a vanilla one has no port. A launch that finds the instance already running carries the same `instance` and `logs`.
- **`seq`**: every reply of a call that spawned `instance <id> launch` adds `seq` to `instance`, a reply with no `instance` getting `{id, seq}`. It is the last standalone `launch=<n>` token in the capture before the exit marker of the call's last spawn, else `null`.

## Unplaceable instances

- While a launcher is configured and the server cannot place its instances (the `--help` went unanswered, or the mode is there and the root is not), every Broforce process reads as the user's, and `unplaceableInstancesReason()` gates three things:
  - `stop_game` of the user's game signals nothing and fails with `unknown: true` naming the reason; `BROFORCE_STOP_CMD` still runs first when set.
  - `launch_game` on `steam` answers `state: "root-unknown"`, launching and stopping nothing, `restart` included, before it decides whether a game is running.
  - `gameDataLocations()` derives and remembers nothing (`logs.md`).
- Only a clean `--help` verdict of no instance mode lifts it; with no launcher, or off Linux, there is no guard. `game_state` awaits `readLauncher()` whatever the id, so it drives both retries, and its `instanceReason` tells an unanswered `--help` from a launcher with no instance mode.

## Stop

- `stop_game` acts on the target only. With no game running, the user's game is left alone and no launcher is called, the reply saying nothing was signaled; an instance not already gone still goes through the launcher's stop, the reply saying it tidied the instance up, `success: true` only when that stop ran and exited 0.
- **An instance already gone** (`stopGame()`'s check, failed by any launch still running, an earlier server process's included) gets no launcher stop or remove and answers `success: true`, with `removed: true` under `remove`. In own-instance mode that stop, and a remove that exited 0, write the id's gone marker (`goneInstanceMarker()`), which every instance launch deletes before its spawn.
- **An instance** is stopped with `instance <id> stop` under `INSTANCE_STOP_TIMEOUT_MS` (60s). A command past its budget is reported as not finished within it (`commandFailure()`), never as one that could not run. A process still alive afterwards, by a fresh `/proc` scan, falls back to signaling; a non-zero exit that left nothing running is still a stop, the exit status a note. The answer says which path stopped it.
- **The user's game** goes through `BROFORCE_STOP_CMD` first when set (60s), verified by the ownership rule; a non-zero exit, a command that could not run or a survivor falls back to the pid-scoped kill and says so, while a non-zero exit that left nothing running is a stop with the status noted. `launch_game { restart: true }` takes the same path. `BROFORCE_STOP_CMD` is never consulted on the instance target.
- **`remove: true`** then runs `instance <id> remove` under the same budget; it is refused while the target is `steam`, and skipped with `removed: false` and the reason whenever the stop answered `unknown` or left `survivors`.
- **A placed instance** is stopped through the launcher alone, never a signal (`stopPlacedInstance()`). It is a stop only when the command exited 0 and a fresh read finds the record gone; anything else answers `unknown: true`, quoting the launcher's error or the record's `state`, `reason` and stderr.
- A stop of an instance with no record at its start reads the record again afterwards (`placedAfterLocalStop()`); a record there answers `unknown: true` the same way, so `stop_game` keeps `owner.pid` and skips `remove`, and a restart launches nothing.
- An instance's stop by signal prefers the validated `game.pid` (the pid's cwd must still match; one failing validation is deleted) and falls back to the scan. The pidfile is removed only once every target is gone. Nothing on Linux is ever killed by name.
- A stop by signal leaves the instance's display up, and the next launch reuses it.

## `owner.pid`

- It records only that this wrapper owns the id, never that a launch succeeded. Every claim goes through `claimInstance()`, and no claim creates the instance directory.
- `writeOwnerFile()` refuses once `process.ppid` is no longer the wrapper's pid read at startup, except during `shutdownServer()`'s grace, where it writes naming that recorded identity.
- **When it is claimed**: at startup as soon as the root is known, before the client is pointed, when the directory exists, else at the first `pointClientAtTarget()` after it appears; afterwards by `pointClientAtTarget()` and the already-running reply whenever a game of the instance runs; and by a launch before its spawn, or once the launcher creates the directory (`claimInstanceWhenCreated()`, for as long as the command runs, a shutdown's 2s grace included).
- Every write also records the `owner.pid` path in `UNITY_INSPECTOR_MCP_CLAIM_FILE` when the wrapper named one (`wrapper.md`).
- `stop_game` removes both once the stop left no survivors; the wrapper and its reapers never remove `owner.pid`, and the own-instance reaper's `remove` deletes it with the instance directory.

## The help channel

- `launch_game`'s description ends with launch-argument help (`launchArgumentHelp()`) from `BROFORCE_LAUNCH_CMD` and, while `instanceTargetReady()`, the instance launcher. Each is asked `--help`, then `--args-help` only when `--help` exited 0 and names it.
- A `--help` or `--args-help` that fails in one of the probe's ways is re-asked by a later listing, at most once per 15s (`launchTiming.probeRetryMs`) and four times in all per command line; a clean answer is cached for the process, as is `BROFORCE_LAUNCH_CMD`'s exit-0 `--help` printing nothing unless the instance launcher has the same command line.
- Only the first listing waits, up to `launchTiming.argsHelpGraceMs` (1500ms); later listings never wait. When outstanding answers change the tail, `notifications/tools/list_changed` goes out once per change, never before the first listing or while answers are outstanding, never thrown (`scheduleTailFollowUp()`).
- Each block is capped at 1KB.

## `game_state`

- Every reply names the target's log paths (`logs.md`), `target`, `port` (the target's own: 9999 or `UNITY_INSPECTOR_PORT` on `steam`, the instance's while a game of ours runs there or its endpoint record gives one, else null), `remote` from an endpoint record with an address, `instance` (its `port` by the same rule, whatever the target), `runningInstances` (the launcher's list whenever the root is known, on either target) and `build`.
- `instance.stage` is `<stageRoot>/<id>/UMM`, null from a launcher reporting no stage root.
- **`build`** (`gameBuild()`): the store from the running game's directory, `gog` from a `goggame-<id>.info` (its `buildId` as `storeBuild`) or `steam` from a `steamapps/common/<dir>` path whose `steamapps/appmanifest_274190.acf` carries `buildid`; `version` and `buildDate` are the game's own, asked once per connection through one `execute_code`. macOS reports no directory, and `build` is null with no game running.
- A test leaning on one store's behavior checks `build.store` with `game_state` before its run, or an `execute_code` step reading `Application.dataPath`.
