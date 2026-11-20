---
paths:
  - "game.js"
  - "wrapper.js"
  - "lib/instance.js"
  - "lib/main-module.js"
  - "test/own-instance.test.js"
  - "test/wrapper-own-instance.test.js"
  - "test/game-cli.test.js"
  - "test/server-shutdown.test.js"
---

# Input-class matrix: server tests of own-instance mode, wrapper.js --own-instance and game.js

## Own-instance mode

| | class | covered by |
|---|---|---|
| N | a valid `UNITY_INSPECTOR_INSTANCE_ID`; an empty, blank, spaced, 65-character or slashed one, never replaced by `CLAUDE_SESSION_ID`, its folder `pid-<parent pid>` | OI `UNITY_INSPECTOR_INSTANCE_ID is the instance id and the session folder, and a malformed one is never dropped for CLAUDE_SESSION_ID` |
| N | the id naming the launch, the launch record, the launcher's stderr capture, the log mirror, screenshots and test results, `CLAUDE_SESSION_ID` kept in the launcher's environment | OI `the instance id names the instance and every per-instance folder, and the launcher still gets the session id` |
| N | no usable instance (no launcher, a launcher without instance mode, a malformed id, an empty id, not Linux), every tool | OI `with no usable instance every game tool is refused with the reason, game_state answers target: null, and nothing reads or signals the user's game` |
| N | a valid id whose launcher's `--help` fails; whose list cannot be read | OI `while the launcher's --help fails, game_state answers target: null and ping, launch_game {} and stop_game are refused, with nothing reaching the user's game`, `while the launcher's list cannot be read, game_state answers target: null and ping, launch_game {} and stop_game are refused, with nothing reaching the user's game` |
| N | `steam: true` alone, with `restart`, with `launchArgs` | OI `steam: true is refused while the instance is served, and the target stays on it` |
| N | every tool, `steam: true` and `stop_game` on an instance on another machine | OI `in own-instance mode no tool reads the user's game or signals anything while its instance runs on another machine` |
| N | a declared remote with an instance and with no launcher; `launch_game {}` from it | OI `a declared remote is allowed, and launch_game {} goes back to the instance, never the user's game` |
| N | `restart_server` | OI `own-instance mode outlives a restart of the server process with the same environment` |

## wrapper.js --own-instance

| | class | covered by |
|---|---|---|
| N | the minted id over an inherited one, across `restart_server` and a crash respawn; the claim file at each spawn; an inherited `UNITY_INSPECTOR_MCP_CLAIM_FILE` | WOI `an own-instance wrapper mints <session id>-<8 hex> over an inherited instance id and keeps it across restart_server and a crash respawn, recording each server in its own claim file` |
| N | a second wrapper of the same session | WOI `a second own-instance wrapper of the same session mints an id of its own` |
| N | a session id padded with whitespace | WOI `an own-instance wrapper trims the session id before it mints the id` |
| N | a session id unset, malformed, too long to mint from | WOI `an own-instance wrapper with an unset session id refuses to start, spawning nothing`, `an own-instance wrapper with a malformed session id refuses to start, spawning nothing`, `an own-instance wrapper with a too long session id refuses to start, spawning nothing` |
| N | a graceful end by a signal, the stop held | WOI `a graceful end by a signal leaves the claim file to the reaper, which stops and removes the minted id with no takeover wait and then deletes it` |
| N | the wrapper killed outright with a slow server; its whole process group killed | WOI `after a SIGKILL of the wrapper the reaper waits for its server to go before it stops and removes the instance`, `after a SIGKILL of the wrapper's whole process group the reaper still stops and removes the instance` |
| N | a server outliving `UNITY_INSPECTOR_MCP_CHILD_KILL_WAIT_MS` | WOI `a server still running past the kill wait after its wrapper ended is killed before the instance stop` |
| N | the claim file missing; unreadable | WOI `a missing claim file leaves no server to wait for, and still the stop and remove`, `an unreadable claim file leaves no server to wait for, and still the stop and remove` |
| N | a stop that exits non-zero | WOI `a stop that exits non-zero gives no remove` |
| N | no launcher; a launcher without instance mode; a launcher whose `--help` fails | WOI `with no launcher configured the wrapper still starts, and its reaper stops nothing`, `with a launcher without instance mode the wrapper still starts, and its reaper stops nothing`, `with a launcher whose --help fails the wrapper still starts, and its reaper stops nothing` |
| N | no flag | WOI `without the flag the server gets no instance id of the wrapper's, the wrapper's claim file is the inherited one, and the session-end hand-off runs` |
| N | the reaper's end: stop and remove exiting 0; no launcher; a `--help` naming no instance mode: the id's launch record, captures, leftover FIFO, results and remote folders removed, the plain session id's and ids sharing a prefix kept | WOI `the reaper removes the minted id's server files, and no other id's, when its stop and its remove both exit 0`, `the reaper removes the minted id's server files, and no other id's, when no launcher is configured`, `the reaper removes the minted id's server files, and no other id's, when the launcher's --help names no instance mode` |
| N | the reaper's end: a stop or remove exiting non-zero; a failing `--help`: the id's files left | WOI `the reaper leaves the minted id's server files when its stop exits non-zero`, `the reaper leaves the minted id's server files when its remove exits non-zero`, `the reaper leaves the minted id's server files when the launcher's --help fails` |
| N | `UNITY_INSPECTOR_MCP_ID_FD` handing the id to the starter, kept from the server and the reaper; a value that is no descriptor of 3 or more; the setting without the flag | WOI `an own-instance wrapper hands its id over on UNITY_INSPECTOR_MCP_ID_FD, and neither its server nor its reaper inherits the setting`, `an own-instance wrapper ignores a UNITY_INSPECTOR_MCP_ID_FD that is not a descriptor of 3 or more, and still keeps it from its server`, `without the flag the wrapper writes nothing to the UNITY_INSPECTOR_MCP_ID_FD descriptor, and starts, serves and hands off as without the setting`; GC `serve stays in the foreground after one ready line naming its minted id, its stage and a 0600 socket named by the id's last 8 hex digits` |

## game.js

| | class | covered by |
|---|---|---|
| N | `serve` on the default socket: the ready line, the stage, the socket's name and mode, the foreground | GC `serve stays in the foreground after one ready line naming its minted id, its stage and a 0600 socket named by the id's last 8 hex digits` |
| N | `serve` with no launcher: a ready line with a null stage | GC `with no launcher configured serve still prints its ready line, naming its minted id and a null stage` |
| N | a wrapper still running past `serve`'s end wait | GC `serve kills a wrapper that has not exited within its end wait, and exits` |
| N | `serve --socket`: a dead leftover socket; a path a live server holds | GC `serve --socket listens there, replaces a dead leftover socket and refuses a path a live server holds, starting nothing` |
| N | `serve --socket` on a path that exists and is not a socket | GC `serve --socket refuses a path that exists and is not a socket before it starts anything, and leaves the file as it was` |
| N | the `--socket` path taken between `serve`'s two checks, by a live server or a file | GC `a serve whose --socket path is taken after its first check refuses it and leaves it: a live server's socket still answering, a file as it was` |
| N | `serve`'s end before it listens, a signal's included, after a refusal and after it listened; a dead socket replaced by a live one during its check | GC `serve removes its socket only once it listens there: never a file it never claimed, as at a signal before the listen, nor a path it refused`, `a dead socket another serve replaces with a live one while it is checked is refused, never unlinked` |
| N | a client line of `null`, a number, an array, no JSON | GC `serve ignores a client line of null, a number, an array or no JSON at all, and answers the next call` |
| N | two calls in flight on one connection, the first held in the game | GC `two calls in flight on one connection are each answered there under their own id, the unheld one first` |
| N | `call` by id, by its last 8 hex and by `--socket`; inline, `@file` and stdin arguments; a tool error; arguments not JSON, not an object or missing, a bad id, a missing file, an unknown command; no server | GC `call by id and by --socket takes inline, @file and stdin arguments, prints the result's text and exits 0, 1 or 2` |
| N | a `call` signaled before its answer | GC `a call signaled before its answer cancels its command in the server, and the server answers the next call` |
| N | a `call` whose server ends without answering it | GC `a call whose server ends without answering it exits 2, saying the connection closed` |
| N | a `call` and a `stop` on a server whose code changed after it started: a success reply and an error reply carrying the stale-code notice | GC `a call on a server whose code changed after it started prints the tool's reply alone on stdout and the notice on stderr` |
| N | the first `call` after a crash respawn, its reply carrying the forgotten-target sentence; the call after it | GC `the first call after a crash respawn prints the tool's reply alone on stdout and the forgotten-target sentence on stderr, and the next call none` |
| N | `tools` with no name, a name, an unknown name; `restart_server` through `call` | GC `tools lists every tool with its description, or one tool's whole definition, and restart_server through call keeps the instance` |
| N | `stop` | GC `stop sends stop_game { remove: true }, prints its result and ends the server, and the reaper then stops and removes the id` |
| N | `stop` with nothing launched; on a declared remote; with no usable instance; a launcher stop exiting non-zero; a target pending on a failing `--help` | GC `stop with nothing launched on a usable instance exits 0 once the launcher stopped and removed it, and serve exits 0`, `stop on a declared remote exits 0, saying the server ended and the remote game was left running, which it was, and serve exits 0`, `stop on a server with no usable instance exits 1, saying the server ended, and serve exits 0`, `stop exits 1 when the launcher's stop of the instance fails, and serve still exits 0`, `stop exits 1 while the server's target waits on the launcher's --help, and serve still exits 0 with nothing stopped` |
| N | `UNITY_INSPECTOR_PORT` and `UNITY_INSPECTOR_HOST` naming a live game, the session id's own instance held by a live `owner.pid`, its `up` endpoint record and `port` file naming a live game, before and after the server's own launch; the same with no launcher | GC `a served id reaches no game but its own: neither UNITY_INSPECTOR_PORT and UNITY_INSPECTOR_HOST nor the session id's own instance is dialed, before or after its own launch`, `with no launcher configured a served id reaches no game: game_state answers target: null, and ping and wait_for_game are refused` |
| N | the files a server wrote for its id (launch record, capture, test results, log mirror) after a `stop`, SIGTERM, a SIGKILL of `serve`, the idle limit; the settings set and unset | GC `after a stop that succeeded the reaper removes the files the server wrote for its id, and no other id's, leaving its own log`, `after SIGTERM the reaper removes the files the server wrote for its id, and no other id's, leaving its own log`, `after a SIGKILL of serve, with the stores in their default folders, the reaper removes the files the server wrote for its id, and no other id's, leaving its own log`, `after the idle limit the reaper removes the files the server wrote for its id, and no other id's, leaving its own log` |
| N | a `stop` whose client is killed before the answer | GC `a stop whose client goes away before the answer still ends the server, and the reaper then stops and removes the id` |
| N | the idle limit, a call running past it | GC `the idle limit ends the server, not while a call runs, and the reaper stops and removes the id` |
| N | a signal with a call running | GC `a signal ends the server, failing the call it had running, and the reaper stops and removes the id` |
| N | two servers at once; a call held in one game while another call on its server and one on the other server are answered | GC `two servers at once each answer by their own id from their own game, and a call held in one game holds up no other call on either server` |
| N | a wrapper that refuses to start; `serve` with `--idle` 0 or not a number, an empty `--socket`, an extra argument | GC `a wrapper that refuses to start leaves serve exiting 1 with its text and no ready line, and a usage error exits 2` |
| N | `node game` without the `.js`, by absolute path and from the checkout | GC `node game, without its .js, runs game.js: a bad command prints the usage error and exits 2` |
| N | `node index` without the `.js`, from the checkout; `node` on a symlink to `index.js`; a program importing `index.js` | SS `node index, without its .js, run from the checkout starts the server`, `node run on a symlink to index.js starts the server`, `a program that imports index.js starts no server` |
