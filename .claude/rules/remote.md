---
paths:
  - "index.js"
  - "lib/unity-client.js"
  - "lib/remote-files.js"
  - "lib/session-stores.js"
  - "lib/game-process.js"
  - "lib/animation-capture.js"
  - "lib/script-library.js"
  - "run-script.js"
  - "test/remote*.test.js"
  - "test/placed-instance.test.js"
  - "test/run-script.test.js"
---

# Remote game target

A game on another machine, reached through an ssh tunnel on loopback or at a LAN address. User-facing setup is `docs/remote-game.md`.

An instance whose configured launcher runs its game where this machine cannot read its files is reached through its endpoint record instead (`placed` on its config, never `remote`; `instances.md`): it takes the Screenshots, Logs, `run_test_script`, `capture_animations` and `run-script.js` rules below while the record has an address, and nothing else here.

## Declaration

- `launch_game { remote: { host, port, tokenFile } }` sets the target to `remote` and launches nothing.
- **Validation** (`parseRemote()`) comes before anything is touched, every refusal ending `Nothing was changed.`: an object with no key but `host`, `port` and `tokenFile` (`schemaProblem()` skips nested keys), a nested `null` read as missing. `host` is non-empty with no whitespace, `/` or bracket, and a `:` only as an IPv6 literal, whose brackets are stripped; `port` an integer from 1 to 65535; `tokenFile` an absolute local path, which need not exist yet. `steam`, `vanilla` or `restart` true, or a non-empty `launchArgs`, is refused beside it.
- A declaration is refused while a command is in flight or a target-bound call runs, naming the remote being declared, and during a sweep; a refused one leaves the target as it was. Every declaration drops the socket and makes one `pollUntilResponsive()` attempt.
- **The reply**: the poll's `success`, `state` and `message` (`This server now points at … which answered` or `which did not answer … : <poll message>`, with `lastError`), `target: "remote"`, `remote`, and a `targetNote` when the target changed. The target stays declared when nothing answers.
- **Switching back**: `launch_game {}` and `{ steam: true }` switch as for any target, in own-instance mode `{}` alone and only with a usable instance (`instances.md`); `switchedAwayNote()` says the remote game was left as it was, never asking whether it runs.

## The env path

- The `steam` config carries `remote: { host, port: null, tokenFile: null, fromEnv: true }` when `UNITY_INSPECTOR_HOST` is set, not loopback and not under WSL. The target still reports `steam`, on `defaultPort()`.
- Its token is `UNITY_INSPECTOR_TOKEN_FILE` alone; `UNITY_INSPECTOR_LOG`, when set, is read as a local file with no mirror.
- `launch_game` onto it switches and pings and never launches; `vanilla`, `restart` and `launchArgs` are refused naming `userGameOutOfReach()`'s reason.

## Reach

- **Nothing reads the process table for a remote config** (`game-process.md`): the default proc reader is built only after the reach check, and the tests' `recordingProcReader()` asserts no call on any tool.
- The client runs no crash poll, so `wait_for_game` and the declaration end `unknown` (`Could not reach <target> …`), never `no-process` or `connection-refused`. `game_state`'s `build` carries the running version with a null `store`, `storeBuild` and `gameDir`.
- `stop_game` returns `success: false` naming the reason, touching nothing on either machine.
- The session's instance fields and its `owner.pid` claim still describe this machine, and the reaper stops the instance at session end as without a remote.

## Token and client

- A remote target's token search is that one file (the declared `tokenFile`, or `UNITY_INSPECTOR_TOKEN_FILE` on the env path), reread on every connect, so a recopied file works on the next command. The host is the remote's alone, and the socket is keyed by host and port.
- Handshake refusals on a remote search add `REMOTE_COPY_HINT` (copy the game's current `unity-inspector-<port>.token` again): a malformed file, a refused token, a missing file (`No token file at …`), and on the env path an unset `UNITY_INSPECTOR_TOKEN_FILE`.
- **Failure replies**, each worded by whether the host is loopback:
  - connect failure on loopback: nothing listening, so the ssh tunnel is not running, with `ssh -N -L <local port>:127.0.0.1:<mod port> <host>`; on a direct host, the error code, or the 5s timeout with `reachHint()`, both naming the mod's "Allow remote connections" setting and the firewall
  - a close during the hello: on loopback nothing is behind the tunnel (the game not running there, its mod's server stopped, or the tunnel forwarding to another port); direct, the mod's server stopped or restarting or another program on the port
  - a close under a command: the command may have run, naming the tunnel only on loopback
- `REMOTE_GONE_MESSAGE` in `lib/unity-client.js` matches those messages but the timeout, and `run_test_script` reads a match as the game gone: rewording one means updating it.

## run-script.js

`node run-script.js --port <port> --token-file <file> [--host <host>] [--wait <seconds>] [--new-token] [--arg <key>=<value>]... <script>`

- It runs one C# script as soon as the game answers, over its own connection made as a remote target's client makes one.
- `--wait` retries every 100ms, for up to that many seconds, while the game is not ready (no token file, nothing listening, a hello closed, unanswered or refused for its token), and ends at once on a protocol or old-mod refusal or an answer that is not the mod's.
- `--new-token` (needs `--wait`) makes no attempt until the token file holds a valid token other than the one it held at the start.
- Against an instance on another machine, pass the `host`, `port` and `tokenFile` from `game_state`'s `remote`; a relaunch that moves the port leaves a waiting run on the old one.
- stdout is the `execute_script` result alone, or `{success: false, error}` for the mod's own refusal. Exit 0 when the script ran, 1 when it failed in the game or got no reply, 2 on a usage error or an unreadable script, 3 with no connection.

## Transfers (`lib/remote-files.js`)

- The constraints, the reply shape and the per-call bounds are in `lib/AGENTS.md`. Each transfer runs on the game's main thread.
- `pullFiles()` names a file missing, or changed while it was read, in `failed`; every local file a pull writes is written as `.part` and renamed once whole.

## Local copies

- Root: `UNITY_INSPECTOR_REMOTE_DIR`, else `serverStateDir()/remote`; then the instance id's folder (`sessionFolder()`). Other such folders idle for 7 days are removed, at most once an hour.
- **Screenshots**: on a remote config, or an instance whose endpoint record has an address, every shot is pulled through `pullScreenshot()` into `screenshots/` under its game-side name, the newest 50 kept, never mapped through this machine's Proton prefix or drives. The reply adds the game's path as `gamePath` beside the local `path`; a failed pull is a tool error naming the game's path.

## Logs

- Each endpoint (`host:port`, IPv6 bracketed; the env path's port is `defaultPort()`; an endpoint record's address, so a changed one starts a new baseline) has a mirror of the player log and UMM's log, `logs/<endpoint>/Player.log` and `Log.txt` (`logMirrorPaths()`), read with no staleness.
- **Game side** (`logSyncCode()`): the player log is the newest by mtime of `persistentDataPath/Player.log`, `persistentDataPath/output_log.txt`, `dataPath/output_log.txt` and on macOS `$HOME/Library/Logs/Unity/Player.log`; UMM's is `UnityModManager.Logger.filepath`.
- **A sync appends** to a mirror only when the same game file still holds the mirror's last 256 bytes just before its end, no more than `LOG_READ_MAX_BYTES` (4 MiB) was appended, and the sync's connection authenticated with the token of the mirror's last sync (held only as its sha256). Anything else (a first sync, a server restart, a new game, a rotated or shrunk file, a gap past the window) truncates the mirror in place and refills it with the newest window, cut forward to a line start.
- A log missing on the game deletes its mirror, and a mirror's mtime is the game file's.
- The first call's budget is 2 MiB across both logs; later chunks go at offsets fixed at the first call, and a chunk finding the file shorter or its last 256 bytes changed aborts the sync with an error, the mirror untouched.
- `withLogMirrors(client, endpoint, use)` queues per endpoint and runs `use` inside the queue after the sync, so `read_log`, `onlyNew`, `run_test_script`'s refreshes, the sweep's log mark and tail, and a mirror's deletion never interleave.
- `game_state`'s `logs` and an instance's launch replies give the mirror paths without syncing, sending nothing to the game; unless the target's token file holds the token of this process's last sync they delete the mirror first, so after a relaunch or a server restart those paths name absent files until the next `read_log`, `run_test_script` or sweep.
- **A moved endpoint record**: the earlier endpoint's mirror folder is deleted once no running call holds it, and a declared remote's mirrors stay; `read_log` reads the mirror of the address its sync reached, while a `run_test_script` run and a sweep keep the mirror they started with.
- **`onlyNew` on a mirror**: a new game's token starts a new baseline, and the read re-chooses its file instead of sticking to the one it was on.
- `read_log` syncs before every read, and a failed sync is its error. `UNITY_INSPECTOR_LOG` is ignored on a declared remote.

## run_test_script

- On a target with a mirror the logs are synced before the snapshot, after the run, and again after the UMM flush wait; a failed refresh makes `logs` `{error: "log refresh failed: …"}`.
- Game-gone on a remote target rests on step failures matching `REMOTE_GONE_MESSAGE`, never the process table; a gone remote game's `logs` is an error saying its log was not fetched.
- On an instance with an endpoint record, game-gone comes from the record's liveness, which can read running for up to about a minute after the game exits while the launcher copies its files back. A game gone before the sync after the steps makes `logs` an error naming the instance's two local log paths, where the logs its game wrote arrive within about a minute; `crashLog` comes from the game's output in the local `launch.log`, absent when the launcher appends that output only after removing the record or has none.

## capture_animations

- A `gameOut` on a remote config (declared or env), or on an instance whose endpoint record has an address, is refused before anything is sent. `sweepRefusal()` offers `stop_game` on such an instance, never on a remote config.
- **The game-side folder** is `<temporaryCachePath>/capture-animations/<game process id>/<claim token>` (`REMOTE_CAPTURE_DIR`), since every game process of the OS user shares `temporaryCachePath`. The claim's lease adds `remoteSetupMs()`, one `execute_code` budget per leftover removal, states write and log-sync call.
- **Leftovers**: only once the claim holds, up to 8 (`LEFTOVER_REMOVALS_PER_RUN`) are removed, this process's run folders first; another process's run folder, or a folder not named by a process id, only when nothing in it was written for 24 hours (`LEFTOVER_AGE_MS`) by the game's clock. A removal also removes the folder holding it when that leaves it empty.
- **The sweep** passes the script `hold` (seconds of `fetchLeaseMs()`), which keeps the slot claimed after `Finish()` (`lib/animation-capture/AGENTS.md`). The sentinel and `capture.json`'s progress are polled every `REMOTE_POLL_MS` (2s), a failed probe counting as no news, and the log mark and tail sync the mirror first. A dead remote game ends as `timeout`; an instance whose endpoint record goes ends `game-gone`.
- **The `finally`**: once the script started and unless the server is stopping, this run's lease replaces the sweep entry before the teardown's unload, so the slot never reads free. Then `fetchSweep()`, within `FETCH_BUDGET_MS` (60s), pulls `capture.json` and every `.png` into `out`, removes the folder and releases the claim, on done, error, timeout and cancel alike; a shutdown fetches nothing.
- What did not arrive goes to `report.md` as a summary count and a `Not fetched` section; a folder that could not be listed is one entry saying nothing was fetched, and with `capture.json` unfetched the report lists no state as never reached.
- `callTool()`'s sweep deadline on remote is `claimLeaseMs(options, {})` plus `timeout` plus `fetchLeaseMs()`.

## Restart

- `restart_server` and a crash respawn start a new process, which has no declaration: `staleCodeNotice()` on a remote target says a restart forgets it, and the wrapper's `FORGOTTEN_TARGET` sentence says so too (`wrapper.md`).
