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

- Processes are spawned in `lib/`, never by the tool layer in `index.js`.
- **stdout is never piped from a spawn**: it carries the MCP protocol. Spawns use `stdio: "ignore"` or `runChild`'s capture, with an `error` handler; never `exec()` inheriting stdio.
- **A launch command that `waitsOnExit` (paths 1, 2 and 5) writes its stderr to a detached drain** (`lib/stderr-drain.js`), never to a pipe the server reads: what the command starts inherits the stream, so a full unread pipe would block it and the server's exit would turn its next write into a SIGPIPE that can kill the game. On Linux and macOS the stream is a FIFO, so a launch script's `> /dev/stderr` works. An instance's launch writes stdout to the same drain end and capture file.
- **The failure reply quotes the launch command's error output**: its last 20 lines up to the marker written at the command's exit, waiting at most `launchTiming.launchOutputMs` (2s) for it. The drain keeps the first 1 MiB and the quote says when that cut it. On an instance the `launch.log` tail comes first, then the launcher's output, with every standalone `launch=<n>` token removed.
- **A hand-off that cannot be set up never fails the launch**: the command runs with every stream closed, and the reply carries no quote. The Steam executable (`waitsOnExit` false) always runs with every stream closed, since it may become the Steam client.
- **`runChild()` settles on the child's `exit`**, giving its pipes 250ms and then one more event-loop poll to drain, so one that exits 0 while something it started holds its stdout or stderr is judged by its exit; once its exit is seen its timeout no longer applies, and a timeout carries `code: 'ETIMEDOUT'`.
- **`/proc/<pid>/cmdline` and `environ` reads give up after 500ms**: they take the process's mmap lock, which a process stuck in the kernel holds, and each hung read holds one of libuv's four fs threads, so a pid whose read still hangs is not asked again.
- **Windows** start time and the Doorstop-target lookup ask CIM through PowerShell (`-EncodedCommand`), since WMIC is off by default on current Windows 11, falling back to `wmic`.
- **Bracket trick** (macOS only, where there is no `/proc`): pgrep/pkill patterns bracket their first character *and* the extension (`[B]roforce.*[.]e[x]e`) so the wrapping `sh -c` command line can't match itself. Verify any new pattern with the game closed and confirm a non-zero exit.
- Keep `index.js` starting its transport only when run directly.
- **`index.js` shuts down on its own** through `installShutdownTriggers()`, called from `main()` only: `shutdownServer()` runs once on SIGINT, SIGTERM, SIGHUP, stdin end, and a stdout `error` (EPIPE from a wrapper that died without signaling).

## Detection

- **Ownership, not names** on Linux (`instances.md`): `isGameRunning`, `gameStartTime`, `killGame`, `activeUmmLog` and `gameDataLocations` take the target's config and go through `ownedGameProcesses()`, which reads `/proc` through `createProcReader()`. A process in stat state `Z` is not running.
- **A game this machine cannot see**: `userGameOutOfReach()` names why for a config carrying `remote` (`remote.md`), the user's game under WSL, and an instance with an endpoint record. Then `isGameRunning`, `gameStartTime`, `activeUmmLog` and `runningGameDir` answer null, `gameDataLocations()` nothing, `ownedGameProcesses()` throws it and `killGame` answers `unknown: true` naming it, except that `isGameRunning` and `killGame` read an instance's endpoint record first (`instances.md`).
- **Scan cache**: `scanGameProcesses()` and `readEndpointRecord()` memoize for 750ms; `invalidateGameProcessScan()` drops both, and `killGame` runs it.
- **Which host**: the instance's is `127.0.0.1` or its endpoint record's `host`, a remote config's its own. The user's game takes `UNITY_INSPECTOR_HOST`, else `127.0.0.1`, and on WSL `127.0.0.1` then the default route's gateway, tried only when the TCP connect itself fails, within one connect budget. The failure's `reachHint()` names the hosts tried, the LAN setting, the Windows firewall and `UNITY_INSPECTOR_HOST`.

## launch_game

- **Under WSL** `launch_game` and `stop_game` refuse the user's game before any detection; an instance target is unaffected.
- `resolveLaunchCommand()` builds one of five paths. `vanilla: true`, or `--vanilla` in `launchArgs` before any `--`, makes the launch vanilla, the flag removed from the arguments. A path's resolve sets `vanilla` true exactly when its command carries the vanilla instruction; `vanillaTookEffect()` reads nothing else.
  - **1, the instance target**: `<launcher> instance <id> launch [--vanilla] <launchArgs>` from `BROFORCE_INSTANCE_CMD`.
  - **2, the user's game with `BROFORCE_LAUNCH_CMD`**: `<cmd> [cmd args] [--vanilla] <launchArgs>`, run exactly as configured; `--vanilla` is the only flag the server adds.
  - **3, Windows with no `BROFORCE_LAUNCH_CMD`**: `<SteamDir>\steam.exe -applaunch 274190 <Doorstop> <launchArgs>`; `<SteamDir>` is HKLM `SOFTWARE\WOW6432Node\Valve\Steam` `InstallPath`, then HKCU `Software\Valve\Steam` `SteamPath`.
  - **4, Linux with no `BROFORCE_LAUNCH_CMD`**: `<steam> -applaunch 274190 <Doorstop> <launchArgs>`, `--r2profile <name>` following a modded launch's Doorstop arguments. `<steam>` is `steam` on PATH, else the first of `steamRoots()` holding `steam.sh`; Flatpak's root runs `flatpak run com.valvesoftware.Steam` when `flatpak` is on PATH, and the snap's root is passed over, since neither `steam.sh` runs outside its sandbox.
  - **4, a Flatpak r2modman profile**: launched as r2modman's Flatpak build does, `xdg-open steam://run/274190/` once a Steam executable is found, else path 5. The server writes `wrapper_args.txt` in the profile's data root, beside the `web_start_wrapper.sh` that Broforce's Launch Options must run: one argument per line, `\n`-joined with none trailing, first `<data root>/linux_wrapper.sh` (native) or `--` (Proton), then the Doorstop arguments with `--r2profile` or the vanilla one, then `launchArgs`. An argument holding a newline, empty or starting with `#` is refused.
  - **When a Flatpak launch's wait ends**, however it ends, `withdrawWrapperArgs()` blanks the file if it still holds exactly what this launch wrote, so a launch Steam never ran leaves the next ordinary launch unmodded; a `no-process` reply after such a blank says the arguments were withdrawn.
  - **5, the protocol fallback** (macOS always; Windows or Linux with no Steam executable): `open`, `cmd /c start ""` or `xdg-open` of `steam://rungameid/274190`. It carries no arguments, so `ignoredArgs` names them and any `--vanilla`, and the launch is polled as modded.
- **Linux refuses** (`LAUNCH_REFUSED`) a Doorstop argument or `launchArgs` token holding whitespace on path 4's `-applaunch`, since Steam splits it at the space even quoted.
- **Proton or native** (`BROFORCE_LAUNCH_TYPE`, `auto` is Proton when the game folder holds `.forceproton` or a `*.exe`), for a modded launch only. Proton's Doorstop target is `Z:` plus the preloader's real path, and `prepareSteamLaunch()` ensures `"winhttp"="native,builtin"` in `[Software\\Wine\\DllOverrides]` of `<steamapps>/compatdata/274190/pfx/user.reg`, keeping `user.reg.bak` when it changes the file; a missing `user.reg` is a reply `note`. Native's target is the real path, and `preflightSteamLaunch()` makes the profile's `*.sh` executable.
- **The pre-flight** (the chmod, or for Proton a read and write check of `user.reg`, and `wrapper_args.txt` on the Flatpak variant) runs after the already-running replies and before a `restart`'s kill; a failure restores the target and says nothing was stopped. **The write** runs after the kill, just before the spawn, and a failure says the game had already been stopped.
- **Before writing `user.reg`** the server waits up to `launchTiming.wineserverExitMs` (10s) for no `wineserver` with this prefix as its `WINEPREFIX` (`wineserverHoldsPrefix()`): a wineserver saves its in-memory registry over `user.reg` as it exits, and a stop followed by a launch lands in that window. Past the bound the override is written anyway with a `note` that it may be lost.
- **The profile** `<P>` of paths 3 and 4 is `<r2modman profiles>/<BROFORCE_PROFILE>` (default `Default`), or `BROFORCE_PROFILE` itself when absolute. The profiles folder is `%APPDATA%\r2modmanPlus-local\Broforce\profiles` on Windows and `<config>/r2modmanPlus-local/Broforce/profiles` on Linux, `<config>` being `$XDG_CONFIG_HOME` when absolute, else `~/.config`.
- On Linux a profile name is also looked up in the Flatpak r2modman's `~/.var/app/io.github.ebkr.r2modman/config/r2modmanPlus-local/Broforce/profiles`; a preloader in only one folder picks it, and one in both refuses the launch naming both and the settings that pick one. An absolute `BROFORCE_PROFILE` under that folder is a Flatpak profile, unless `BROFORCE_PROFILE_FLATPAK` is `false`.
- **`BROFORCE_PROFILE_FLATPAK`** (Linux, trimmed, case-insensitive, empty is unset): `true` looks a name up in the Flatpak folder alone and makes an absolute `BROFORCE_PROFILE` a Flatpak profile wherever it lies, its data root two levels above it; `false` uses the regular folder alone. Any other value refuses the launch.
- **Doorstop arguments**: Doorstop 4 is `--doorstop-enabled true --doorstop-target-assembly <P>/UMM/Core/UnityModManager.dll`, vanilla `--doorstop-enabled false`; Doorstop 3 is `--doorstop-enable` and `--doorstop-target`. The version is the major of the profile's `.doorstop_version`, else the game folder's, else 3, and a major over 3 is 4.
- `BROFORCE_PROFILE` set with no preloader there refuses the launch, naming every path looked at and both settings. Unset with no usable `Default` profile, Unity Mod Manager may be installed into the game: modded carries no Doorstop arguments, and vanilla carries the disable argument only when the game folder holds `winhttp.dll`, `doorstop_config.ini`, or `run_umm.sh` with `.doorstop_version`, else `ignoredArgs` names `--vanilla` and the launch is polled as modded.

## Waits

- **What the launch waits on** follows `waitsOnExit`. True (paths 1, 2 and 5): the command's exit is a verdict. False (paths 3 and 4): only a non-zero exit ends the wait, as `launcher-failed`, within `launchTiming.steamStartMs` (120s).
- **A pending launch** (`launchPending()`) is one whose command still runs while no Broforce process of the target has been seen during the wait; once one is seen it is never pending again. Unavailable detection is not pending.
- **A `vanilla` launch is never polled.** It waits for the command's exit: 45s on the user's game (`launchTiming.vanillaExitWaitMs`), extended while pending up to 600s (`launchTiming.launchCommandMs`); on an instance as any instance launch (`instances.md`); on paths 3 and 4 not at all. A command still running is left running, the reply giving the time waited. Then the process must appear and stay up 2s within 15s (`confirmGameStarted()`), else `no-process`; with detection unavailable the reply says the start is unchecked.
- **A modded launch on paths 2 and 5 polls for `launchTiming.launchPollMs` (60s)**, extended while pending to 60s after the last attempt that found it pending, never past 600s from the poll's start. A `no-process` with the command still running says it was left running and points at `wait_for_game`.
- **On the user's game with detection unavailable** and no game answering, `launch_game` launches and stops nothing and answers `state: "unknown"`, `restart` and `vanilla` included. An instance never gets that reply.
- The command is resolved and checked for an executable (a regular file with `X_OK`, by path or `PATH`; on Windows only an absolute command, as a file that exists) before a `restart` kills anything. Spawn failures are a tool error naming the command.
- **A confirmed vanilla game** is recorded per target with its start time (`vanillaGames`; an instance's endpoint record stands in for it). While it runs the client has no port and `noPortMessage()` says it was launched without mods, as does the already-running reply; a stop that left nothing, a later launch, or another start time drops it.
- `launchArgs` is tokenized shell-style and appended to the launch; the protocol fallback cannot take it and says so.
- **`likelyCauses()`** adds the Steam path's `startCauses` to a failed reply: on `no-process` Steam's "Allow game launch?" confirmation (not on the Flatpak variant), and on `no-process` and `connection-refused` the Steam Launch Options the path needs.
- **A restart** drops the client's socket and launches only once the kill has seen the old process gone; `wait_for_game` knows of no restart and takes whatever game answers.

## The repeat rule

- **A launch that drops the last launch's arguments is refused** (`repeatRefusal()`), once the launch will spawn and before the pre-flight and a `restart`'s kill, nothing launched or stopped and the target put back: when `launchArgs` is absent while that target's last launch carried launch arguments, or `vanilla` is absent and the call is not vanilla while that launch was. A given `launchArgs` (`""` included) or `vanilla` (`false` included) states the field.
- The error names the last launch's fields to repeat and the `""`/`false` that launch without them. `steam` and `instance` each have their own record; a remote target returns before the rule.
- Every reply advising a relaunch names a call the rule accepts (`relaunchAdvice()`): `restart: true`, the record's `launchArgs`, and `vanilla: false` for a vanilla record, saying to take out a `--vanilla` the recorded `launchArgs` carries; the vanilla replies lead with `steam: true` when the user's game's call would otherwise go to the instance.
- **The record** (`lib/launch-record.js`) is taken once the call's first spawn succeeds, whatever the launch ends as: `vanilla` as it took effect, `launchArgs` the call's raw string unless every token is in `ignoredArgs`. It lives in `<root>/<sessionFolder()>.json`, the root `UNITY_INSPECTOR_LAUNCHES_DIR` or `serverStateDir()/launches`, so `restart_server` and a crash respawn keep it.
- A missing or unparseable record file reads as no record, a failed write is logged and the launch goes on, and every write removes other ids' record files unwritten for 7 days.

## stop_game and the poll

- `stop_game` on Linux runs `<launcher> instance <id> stop` for the instance (with an endpoint record, that alone: `instances.md`) and `BROFORCE_STOP_CMD` for the user's game when set; otherwise, and whenever either leaves the game running, SIGTERM to the owned pids and SIGKILL after a 3s grace. Windows uses `taskkill` and macOS `pkill`, each followed by up to 5s of the name-based check: a game still running then answers `unknown: true`, and one detection cannot see is a stop said to be unchecked.
- "Nothing matched" and "the tool is missing" are distinct results; the latter answers `unknown: true`.
- `wait_for_game` and `launch_game`'s post-launch wait share `pollUntilResponsive()`: at least one attempt, overrunning its deadline by at most the 5s connect timeout plus the 2s ping floor. Every attempt re-resolves the target's port, so an instance whose game comes up mid-wait is picked up; with no port the state is `no-port`.
- **Poll states**: once the launch command exited non-zero the poll ends `launcher-failed` on every target, even from a port that answers, saying it answered. With an endpoint record, a port that never took a connection ends `connection-refused` while the record reads running and `unknown` otherwise, quoting the record.
- `connected-unresponsive` is only a ping-stage command timeout or an unanswered hello; any other failure there is `no-process` when detection confirms no game, else `connection-dropped`. A handshake refusal ends the poll at once as `handshake-refused`, except a token refusal on an instance whose endpoint record has an address (`connection.md`).
- A launch whose poll runs out points at `wait_for_game` unless it ended `launcher-failed`, `handshake-refused`, or `no-process` with no launch command of the user's game still running.

## Crash detection

- `sendCommand` polls `isGameRunning()` for `unityClient.gameConfig` every 500ms while waiting, and answers `"Game process died — the command likely caused a crash"` when the process disappears. Death is declared only after the process was seen alive during that command; with detection unavailable the command degrades to a normal timeout.
- **A socket that closes or resets first** is judged by the game, re-read every 250ms for up to 1s, since a crashed game's socket can close before its process leaves the table: gone is `"Connection closed — game likely crashed"`, still running is the mod having closed the connection, unknowable a neutral close.
- **On an instance with an endpoint record** that settle rereads the record, unmemoized, for up to 6s, since the launcher removes it up to 5s after the game's end: gone is the crash wording, and one reading other than running, or still running at 6s, gets the launcher's wording (`placedConnectionHold()`), never a neutral close. A command timeout does not pre-empt it.
- **A refused connect**: `"Game is not running. Use launch_game to start it."` only when detection says so, the listener blamed when the game runs, neither when detection cannot answer; an instance with an endpoint record gets the launcher's wording from the record read again, the local wording once it is gone.
- `disconnect(reason)` gives the commands it drops its reason: `stop_game`, `launch_game`'s restart, a target switch, a port change and the shutdown each name themselves.
