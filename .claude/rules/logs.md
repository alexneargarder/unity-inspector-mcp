---
paths:
  - "index.js"
  - "lib/log-delta.js"
  - "test/read-log.test.js"
  - "test/log-delta.test.js"
  - "test/placed-instance.test.js"
---

# Log Files

`resolveLogFile()` in `index.js` picks the file for `read_log`; every response carries `path` and `modifiedAt`.

## The user's game

- **Player-log candidates** (`playerLogPaths()`): `Player.log` / `output_log.txt` in every folder `unityDataDirs()` names (`connection.md`), the macOS log roots, and `output_log.txt` in `<gamePath>/Broforce_Data` and `Broforce_beta_Data` (the Windows build's, which Proton runs). `Player-prev.log` is never a candidate.
- **UMM-log candidates**: the `Log.txt` beside each Doorstop target the game's processes name; `UMM/Core/Log.txt` in an absolute `BROFORCE_PROFILE`; `<profiles>/*/UMM/Core/Log.txt` under each of `r2modmanProfileRoots()` on every platform (profile names are arbitrary: glob, never hardcode); and on Linux `Managed/UnityModManager/Log.txt` in `Broforce_Data` and `Broforce_beta_Data` of the game `findSteamGame()` finds.
- **The player log is the log**: UMM's `Logger` writes each line to the console at once, which Unity copies into the player log, and to its own file only in batches every 0.5s of game time (never at time scale 0 short of 100 lines, never again once a write fails); Unity's own output (uncaught exceptions, `Debug.Log*`) reaches the player log alone.
- **A new run**: the player log is a new file when the launcher removes the previous one first (`docs/launcher-contract.md`), and on Linux otherwise the same file truncated in place by Unity. A changed `dev`+`ino` marks a new run, while an unchanged one proves nothing alone, so `sameLogRun()` in `lib/log-delta.js` also checks the game's start time and the 256 bytes before the read position.
- **The game's own folders** (`gameDataLocations()`, Linux, the user's game only): nothing for an instance or while `userGameOutOfReach()` names a reason, and neither derived nor remembered while the unplaceable-instances reason holds (`instances.md`). For each owned process it reads the config home (`XDG_CONFIG_HOME` when absolute, else `$HOME/.config`), the Wine prefix (`WINEPREFIX` when absolute, else `$STEAM_COMPAT_DATA_PATH/pfx`) and the Doorstop target.
- **The Doorstop target** is the argument after `--doorstop-target-assembly` (Doorstop 4) or `--doorstop-target` (Doorstop 3) on the NUL-split argv, a `Z:` path mapped to `/`; else `DOORSTOP_TARGET_ASSEMBLY` or `DOORSTOP_INVOKE_DLL_PATH` in its environment; else the flag on the argv of up to 8 ancestors, since `run_umm.sh` turns the argument into the variable and execs the game.
- The last derivation that found anything stands in for the server's lifetime while a later one finds nothing: its folders and UMM logs stay candidates, its UMM log never the active one, and every list is ranked by mtime.
- **The active UMM log** (`activeUmmLog()`) is the one beside the running game's Doorstop target, null when two owned games name different targets. Windows reads Broforce's own processes' `CommandLine` from CIM (`wmic` when PowerShell cannot answer) and macOS `pgrep -lf '[d]oorstop-target'`; the argument after the flag is a `"…"`-quoted one whole, or an unquoted one up to the first `.dll` that ends a token, spaces included. With no target every UMM candidate stays in.
- **Order**: `UNITY_INSPECTOR_LOG` is authoritative, a missing file there the error with no fallback. Otherwise the newest player log written since the game started, else the newest UMM log written since then (the active one when there is one). With no start time the newest player log wins unless a UMM log is more than 60s newer (`SAME_RUN_WINDOW_MS`). Nothing written since the start takes the most recently modified candidate.
- **Staleness**: `gameStartTime()` minus a 3s tolerance is the cutoff; a chosen file predating it carries `stale: true` and a `warning`.

## Other targets

- **The instance target** skips all of the above. With no endpoint record its candidates are its own `home/unity3d/Free Lives/Broforce/Player.log` and `profile/UMM/Core/Log.txt`, in that order, with the same staleness rules and no `UNITY_INSPECTOR_LOG`, which neither the not-found error nor the stale warning advises there.
- Its not-found error names the two paths and says each appears only once the game writes it, the UMM log only in a game with mods, and that for a game on another machine those its game wrote arrive within about a minute after it ends; the stale warning says neither has been written since the game started.
- While its endpoint record has an address it reads the mirror, as a remote target does. While the record has none, `read_log` refuses (`placedLogsRefusal()`): a vanilla game's record says only its player log, when the game writes one, arrives at its path within about a minute after it ends, and a broken record says the logs its game wrote arrive at the two paths. Once the record is gone it reads the two paths, which hold only the latest game's copies (`docs/launcher-contract.md`).
- **A remote target**, and an instance whose endpoint record has an address, reads a local mirror of the game's player log and UMM log, synced through `execute_code` before each read, with no staleness; `UNITY_INSPECTOR_LOG` is ignored on a declared remote, and on the env path read locally with no mirror (`remote.md`).
- **`targetLogPaths()`** gives `game_state`'s `logs`: on an instance its two paths whether or not they exist, or the mirror paths while its endpoint record has an address; with `UNITY_INSPECTOR_LOG` the override as the player log when it is named `Player.log`, `Player-prev.log` or `output_log.txt`, else as the UMM log beside the newest player log; otherwise the UMM log `resolveLogFile()` chose or would fall back to, and the newest player log. While a start time is known, the player log is only ever one written since the game started, else null.

## read_log

- `lines` must be a whole number of at least 1, with `onlyNew` too. No read holds the file: without `onlyNew` it is read backwards from its end in 64KB chunks, and with `filter` streamed keeping only the newest matches. The text is capped at 64KB, keeping the newest lines; a cut reply carries `truncated: true` and `droppedLines`, and a single line over the cap keeps its end.
- **`onlyNew`**: calls run one at a time, and each target (the instance, `steam`, each remote endpoint) keeps its own position. 64KB per call, cut forward to a line start, the remainder flagged truncated; a line not yet ended by a newline is held back, and lines split on `\r?\n`.
- `filter` matches as without `onlyNew`, and `lines` keeps the newest that many of the filtered new lines, blank ones counted, the rest in `droppedLines` with `truncated: true`; `newLines` counts the non-blank lines returned. The position moves past every line the call read.
- `isBaseline` is explicit on every read: `true`, with the last `lines` (20 by default) complete lines of the file's last 64KB, filtered, on the first call and whenever the file underneath changes, and `true` with no lines on `reset`.
- The position remembers the path, `dev`+`ino`, offset, the 256 bytes before the offset and the game's start time; a different start time (beyond the 3s tolerance) or changed bytes rebaseline. While the game that started it still runs and writes it, the read stays on its file even when `resolveLogFile()` would now choose another.
