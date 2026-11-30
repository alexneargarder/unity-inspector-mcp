---
paths:
  - "wrapper.js"
  - "lib/stale-code.js"
  - "lib/session-stores.js"
  - "test/wrapper*.test.js"
  - "test/support/wrapper-harness.js"
  - "test/support/stub-child.js"
---

# Hot Reload (wrapper.js)

## restart_server and respawns

- `restart_server` stops the child, respawns it and replays the MCP `initialize` handshake; one sent while a restart runs shares its answer, and one carrying any argument is refused. A start counts only once the new child has answered `initialize` and then the wrapper's own `tools/list` with a non-empty list, both within 10s; the success message carries the tool count, and a failure names the error and the log.
- An unexpected child exit respawns the same way, and the first `tools/call` reply after it gets `FORGOTTEN_TARGET` appended as an extra `content` item, unless a `restart_server` came first.
- Restarts and respawns run one after another; a start whose child fails stops that child and no other. The third death within 30s stops respawning, and requests get a JSON-RPC error until `restart_server` clears the lockout.
- A request the wrapper cannot hand to a child during a restart or respawn is told the server is restarting and to retry; one a child had when it crashed, or when a restart stopped it, is told the command may already have run in the game and to check the log or the game.
- **The restart's `note`**, beside `message` on a success: always that a subagent already running keeps its tool list and `FORGOTTEN_TARGET`, and that a target declared with `launch_game { remote }` is forgotten; and, when any of `WRAPPER_CODE_FILES` changed or vanished since this wrapper started, those files and that the client has to reconnect the server.
- **With no child to answer them**, the wrapper answers `initialize` itself (the request's protocol version, `tools.listChanged`, the server's name and version) and `tools/list` with `restart_server` alone, so a server that dies at import still leaves `restart_server` working; a respawn sends `list_changed` only once the client has initialized.

## Pipes and the log

- **Each child's stdout, and the client's stdin, is decoded as UTF-8 and buffered per stream**, so a multi-byte character split across pipe reads survives.
- Outstanding requests are failed and the respawn decided on the child's `close`, not its `exit`, so its last answers are read first. `stopChild()` ends stdin, sends SIGTERM (on Windows, where `kill()` is abrupt, after a 2.5s wait for the stdin-end shutdown), waits 3s for `close`, then SIGKILLs.
- A child's response for an id no longer outstanding for it (answered, failed, or canceled by `notifications/cancelled`) is dropped and logged.
- **The log** is `mcp-wrapper-<pid>.log` (0600, taking the child's stderr) in `$XDG_STATE_HOME/unity-inspector-mcp/`, else `~/.local/state/unity-inspector-mcp/` (0700), and in `os.tmpdir()` on Windows only, since nix-shell deletes its TMPDIR when its command exits. A log that cannot be opened leaves the child's stderr ignored, never the wrapper without a child.
- Each start, never a reaper's, deletes this user's `mcp-wrapper-<pid>.log` and `.claim` files unwritten for 7 days, in that directory and in `/tmp` off Windows, unless that pid is a live process; a `.claim` goes only once its `.log` is that old too.
- The client logs each command as its method, id, params byte count and the first 200 characters of its params.
- **The logger never throws**: a dead stderr or stdout is dropped and noted once in the log file, so a shutdown after the client took its pipes still completes. Twenty fatal reports within 5s exit the wrapper.
- Test settings: `UNITY_INSPECTOR_MCP_CHILD` and `UNITY_INSPECTOR_MCP_WRAPPER_LOG` drive the wrapper against a stub child; `UNITY_INSPECTOR_MCP_STOP_WAIT_MS` and `UNITY_INSPECTOR_MCP_CHILD_KILL_WAIT_MS` shorten the reapers' waits, and `UNITY_INSPECTOR_MCP_WRAPPER_END_WAIT_MS` the 15s `game.js serve` waits for the wrapper's end before it SIGKILLs it.

## The session-end stop

- **The wrapper, not the child, stops the instance at session end.** Every trigger (stdin end, SIGINT, SIGTERM, SIGHUP, the fatal-burst exit) goes through one once-guarded `shutdown()`: without `--own-instance`, when the session has an instance, it spawns a reaper, `wrapper.js --reap <job>`, detached with stdio ignored so neither a group hangup nor the client's SIGKILL reaches it; then it stops the child and exits. `restart_server` never reaches any of this.
- **Clients signal**: Claude Code sends the wrapper SIGINT, SIGTERM 100ms later and SIGKILL 400ms after that, with no stdin close, on exit and on a `/mcp` reconnect alike; the MCP SDK client ends stdin and sends SIGTERM 2s later. Nothing the wrapper itself waits on survives the session end.
- **The reaper** waits for the child to be gone, killing it 3s after the trigger, so a launch the child had in flight is serialized ahead of the stop by the launcher's id lock. Then it reads its claim file (`UNITY_INSPECTOR_MCP_CLAIM_FILE`, written 0600 by the server, holding the absolute `owner.pid` path) and that `owner.pid`, and leaves when either is missing, unreadable (logged with the error's code) or names another pid.
- While `owner.pid` names the wrapper's pid and start time it polls every 500ms until `UNITY_INSPECTOR_MCP_STOP_WAIT_MS` (15s) after the trigger, so a server reconnecting on `/mcp` can take the id over; then, if it still names the wrapper, it runs `instance <id> stop` with stdio ignored under `INSTANCE_STOP_TIMEOUT_MS` (60s), logging how it ended.
- It never removes `owner.pid` and deletes the claim file as it exits; the wrapper deletes the claim file itself only when it spawned no reaper and runs without `--own-instance`.
- Every elapsed-time log line names its trigger (`after stdin end`, `after SIGINT`, `after SIGTERM`, `after SIGHUP`).
- **The wrapper imports nothing from `lib/` but `lib/instance.js`, `lib/session-stores.js` and `lib/stale-code.js`**, and those import only `os`, `path`, `fs`, `crypto`, `url`, `lib/command-line.js` and each other, which keeps `WRAPPER_CODE_FILES` complete.

## `--own-instance`

- As `game.js serve` starts it: `mintInstanceId()` mints `<CLAUDE_SESSION_ID, trimmed>-<8 random hex>` once per wrapper, and every child gets it as `UNITY_INSPECTOR_INSTANCE_ID` over an inherited one, so the id survives `restart_server` and a respawn and the child runs in own-instance mode (`instances.md`).
- A session id that is unset, malformed or too long for the minted id to match the pattern refuses the start: exit 1, the reason on stderr, nothing spawned or logged. With no launcher, or one without instance mode, the wrapper still starts.
- **The id descriptor**: when `UNITY_INSPECTOR_MCP_ID_FD` names a descriptor of 3 or more, the wrapper writes the id and a newline there and closes it; the setting leaves the environment before any child starts, and a failed write is only logged.
- **The claim file**, `mcp-wrapper-<wrapper pid>.claim` beside the log (0600), holds the current child's `<pid> <starttime>` (the pid alone when its stat cannot be read), rewritten through a `.tmp` and a rename at every spawn. An inherited `UNITY_INSPECTOR_MCP_CLAIM_FILE` is dropped from the child's environment. Only the reaper deletes the file.
- **The reaper** (`reapOwnInstance()`, `wrapper.js --reap-own-instance <job> <claim file>`) is started detached before stdin is read, so a wrapper killed outright still has its instance stopped, and `shutdown()` hands nothing off under the flag. It polls every 250ms for the wrapper's end, then waits for the claimed child, killing it `UNITY_INSPECTOR_MCP_CHILD_KILL_WAIT_MS` (3s) after that end. It has no takeover wait and acts on the minted id alone.
- **The stop**: only after the launcher's `--help` exits 0 naming `instance <id>` within 5s does the reaper run `instance <id> stop` and, after an exit 0, `instance <id> remove`, each under `INSTANCE_STOP_TIMEOUT_MS`; each outcome is logged.
- **An instance its server saw gone**: when the directory the id's gone marker (`instances.md`) names is absent, the reaper asks the launcher nothing.
- **The file clean-up**: when the stop and remove both exit 0, the instance was already gone, or there was nothing to stop, `removeSessionStores()` deletes the id's server files (the launch record, both launcher captures, the gone marker, a FIFO a crash left, the test results and the remote folder) for that exact id and no id it prefixes. After a failed `--help`, stop or remove it logs that it left them for the age-based prunes. Its own log stays, and its log lines count from `wrapper <pid> ended`.

## Tests and gotchas

- The reaper paths are tested against both clients' real sequences: `claudeCodeClose()` and `sdkClientClose()` in `test/support/wrapper-harness.js`, `startWrapper(env, { detached: true })` for a group hangup, and `waitForReaper()` for the detached process's end.
- **id=0 gotcha**: MCP uses `id: 0` for init — check ids with `!== undefined && !== null`, never truthiness.
