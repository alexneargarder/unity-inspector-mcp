---
paths:
  - "index.js"
  - "lib/unity-client.js"
  - "test/support/stub-server.js"
  - "test/placed-instance.test.js"
  - "test/simulate-input.test.js"
---

# Connection

## Handshake

- **The token**: the mod writes `unity-inspector-<port>.token` (`tokenFileName()`) in the game's Unity `persistentDataPath` at every server start, before it listens. The client reads it after the TCP connect completes and before the hello, fresh on every connect, never cached.
- Whitespace is trimmed, and a file holding anything but 64 lowercase hex characters is no token (`malformed: true`), its refusal naming the file. With no token the hello still goes out with `token: null`, so the mod's reply decides the message.
- **Where**, by target: the instance looks in its own `unityDataDir` only, where `UNITY_INSPECTOR_TOKEN_FILE` never applies. A remote target reads its declared `tokenFile` (`remote.md`); an instance whose endpoint record has an address reads the record's, read again just before the hello, and its own `unityDataDir` once the record is gone.
- **The user's game** takes `UNITY_INSPECTOR_TOKEN_FILE` as the file when set, else the newest-mtime readable candidate across `unityDataDirs()`: first the running game's own folders from `gameDataLocations()` (`logs.md`), derived at every connect, then the fixed Steam, Flatpak, snap, Proton-prefix and WSL folders, plus macOS's Application Support folder for the token alone. `playerLogPaths()` builds its candidates from the same `unityDataDirs()`, so a new folder goes there.
- **`findSteamGame()`** gives the game path and the Proton prefix from every library `steamapps/libraryfolders.vdf` lists under `~/.local/share/Steam`, `~/.steam/steam`, Flatpak Steam's `~/.var/app/com.valvesoftware.Steam/.local/share/Steam` and snap Steam's `~/snap/steam/common/.local/share/Steam` (the snap sets `HOME` to `~/snap/steam/common`). On WSL the Windows users' folders are `<automount root>c/Users/*`, the root read from `/etc/wsl.conf`, `/mnt/` by default.
- **Outcomes** (`handshakeOutcome()`, tested by `isHandshakeRefusal()`): a refusal has `code` `HANDSHAKE_REFUSED` and `refusal` `old-mod` (`Unknown method: hello`), `protocol` or `token`, and destroys the socket. `HANDSHAKE_PROTOCOL` (1) is shared with the mod.
- A `protocol` refusal (a top-level `protocol` beside the error, or an acceptance naming another protocol) says to update the server when the mod's is higher, and that a session whose server files are already updated loads them with `restart_server`; otherwise to update the mod.
- A `token` refusal names the file it came from plus the mod's text, or with no file every directory searched or the `UNITY_INSPECTOR_TOKEN_FILE` path; from an endpoint record's search, `tokenFile` and the launcher's copy of the token, a missing file worded apart and naming no setting.
- Not refusals, all carrying `stage: 'handshake'`: a hello unanswered within the connect timeout (`HANDSHAKE_TIMEOUT`; one budget covers connect and hello), an answer that is not JSON (`HANDSHAKE_UNREADABLE`), and a socket closed during it (`Connection closed before it was established`).
- **Callers**: `pollUntilResponsive()` returns `handshake-refused` with the refusal's message on the first refusal, except a `token` refusal on an instance whose endpoint record has an address, which it retries to the deadline (the launcher copies a changed token within 2s) and then ends `handshake-refused` with that wording. It reads a `stage: 'handshake'` failure as the game having taken the connection: `connected-unresponsive` for the timeout, `connection-dropped`/`no-process` for a close.
- `launch_game`'s already-running check counts a refusal as a running game, answering `alreadyRunning: true, success: false, state: "handshake-refused"` and launching nothing; with `restart` it stops and relaunches, and the relaunch's poll reports the refusal. `sendCommand` rewords only `ECONNREFUSED`, so a refusal reaches every tool as a tool error carrying its own message.

## Timeouts

`commandTimeout()` in `lib/unity-client.js`, keyed by mod command, is the mod's worst-case reply for the command plus 2s; a new mod command or a changed mod budget updates it.

- 6s default (commands with no main-thread action, and `ping`); 12s for one main-thread action of 5s or less; `modify_component` 15s; `take_screenshot` 19s (with `backdrop` it goes as `execute_code`); `go_to_level` 70.25s; `restart_level` 74.25s; `swap_bro` 16.5s; `set_game_speed` 17.02s; `execute_code` 29s; `execute_script`, `compile_script` and `unload_script` 57s; connect 5s.
- `lockstep`: `begin` 72s and `advance` 72s plus 100ms a frame; `run` and `end` 12s. While a clip run's or a sweep's lockstep holds the game, `go_to_level`, `restart_level`, `swap_bro`, `set_game_speed`, `modify_component` and `take_screenshot` add 70s.
- `simulate_input`: the plan's own time plus 250ms per press for its frame floors (at most 60s of that), plus 2s, floored at 6s and capped at 2³¹−1ms; while a clip run's or a sweep's lockstep holds the game, 192s, the mod running the plan's frames inside the request for up to 120s. The request is timed to that budget and each `input_plan` poll to the budget's remainder, at least 6s, counted from the request's write. Outside lockstep the mod answers the request at once; it gives the plan's result to the poll that finds it finished, and answers a request it could not parse with a null id.

## Cancellation

- The SDK aborts a request's `extra.signal` on `notifications/cancelled`, which `wrapper.js` forwards, and sends no reply for it. `handleToolCall()` runs the call inside `unityClient.runCall(signal, ...)`: aborting drops that call's commands still queued and releases it from the command the mod is running. That command drops the socket unless the connection holds live state the mod ends when its connection closes and no canceled call owns; then it stays on the wire and its reply is discarded. Commands sent after the abort run normally.
- New waits use `within()` and `pause()` in `index.js`, which wake on the signal.
- **A canceled `simulate_input`** stops polling at once and sends `cancel_input_plan` under a 1s budget, not waited on and not counted by `inFlightCommands()`; a budget that runs out drops the socket unless the connection holds other live state. A plan past its own budget is canceled the same way.
- The cancel runs only on the connection the plan started on, since the mod ties a plan to its connection, and sends nothing once that socket is dropped. It goes out behind any command the connection is running; a plan already finished answers `canceled: false`, and a failed cancel is only logged. A `simulate_input` sent after its call was canceled, as a canceled run's cleanup step is, polls its plan to the end.
- `pollUntilResponsive()` checks the signal each attempt and wakes its sleep on it. `launch_game` checks it before the restart's kill and before every cap relaunch, and wakes every wait on it, a signal already aborted included; an instance `stop_game` sent after it ends it too (`instances.md`).
- `capture_animations`: every wait wakes on the signal and throws, no further setup command is sent, a canceled setup releases its claim and a canceled sweep's `finally` runs the teardown.
- **`run_test_script`** sends no step after the abort, checking after every step and between `until` attempts, and its waits wake on it. A step the abort cut short fails with `canceled: true` whatever its `expect`, and `continueOnFailure` stops there too. The cleanup still runs, unsignaled, and the run answers `passed: false` with `canceled` naming the step; the SDK sends that answer nowhere, so it is read from the run's `resultsFile`.
