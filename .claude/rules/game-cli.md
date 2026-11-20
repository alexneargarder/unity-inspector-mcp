---
paths:
  - "game.js"
  - "test/game-cli.test.js"
---

# game.js

`game.js` runs a server with a game instance of its own (`wrapper.js --own-instance`, `wrapper.md`, from its own checkout, with its own environment) behind a unix socket, and calls it from the shell. From `lib/` it takes only the id pattern, `serverStateDir()` and `isMainModule()`.

```
node game.js serve [--socket <path>] [--idle <minutes>]
node game.js call <id | --socket <path>> <tool> <json|@file|->
node game.js tools <id | --socket <path>> [name]
node game.js stop <id | --socket <path>>
```

- **Naming a server**: an id is the one `serve` printed or its last 8 hex digits, anything else a usage error. It names the default socket, `<serverStateDir()>/games/<last 8 hex>.sock` in a 0700 folder (`socketForId()`), the suffix alone since a socket path is capped at 107 bytes; `--socket` names any other path, resolved against the working directory
- **The socket**: `serve` never takes over a path it does not own. Before it starts the wrapper and again just before listening, `socketOwner()` refuses a path that exists and is not a socket or that a live server answers on, and replaces a dead socket only while it is still the file it found dead. The socket is 0600 (umask 0177), and `serve`'s end unlinks it only once it has listened there
- **The protocol**: one JSON-RPC message per line; a line that is not a JSON object, or has no id, is ignored. `serve` forwards `tools/call` and `tools/list` under ids of its own and answers on the asking connection under the caller's id; `serve/stop` goes up as `stop_game { remove: true }` and ends the server once answered. Any other method, and every request once the server is ending, gets a `-32000` error saying so
- **Canceling**: a connection that closes before its answer sends the wrapper `notifications/cancelled` for each of its calls, `serve/stop` excepted, and the server's cancellation (`connection.md`) does the rest. `call`, `tools` and `stop` close their connection on SIGINT, SIGTERM or SIGHUP and exit 1, `call` saying the call was canceled
- **`serve`'s start**: the wrapper hands the minted id over on fd 3 (`UNITY_INSPECTOR_MCP_ID_FD`, `wrapper.md`); a wrapper that exits first is a start refusal, its text on `serve`'s stderr, with no ready line and exit 1. `serve` then sends `initialize` and one `game_state`, each answer awaited up to 60s, takes the stage from `instance.stage` (null without one), and once it listens prints `{"id","stage","socket"}` as its one stdout line
- **Its ends**: `stop`, the idle limit (`--idle` minutes, default 30, never reached while a call runs) and SIGINT, SIGTERM or SIGHUP each stop listening, fail every running call with an error saying it may already have run in the game, end the wrapper's stdin and exit 0, SIGKILLing a wrapper still running 15s later (`UNITY_INSPECTOR_MCP_WRAPPER_END_WAIT_MS` for the tests). A wrapper that exits on its own, or a socket `serve` cannot listen on, ends it the same way with exit 1
- **What an end removes**: the wrapper's end sets its reaper going (`wrapper.md`), which stops the instance, removes it after a clean stop and then deletes the server's files for the id (test results, pulled screenshots, the log mirror, the launch record and capture), so a caller copies out what it keeps before `stop`. After `stop` that is a second stop and remove behind `stop_game`'s own
- **What `call` and `stop` print**: stdout is the reply's first text block alone, the tool's own reply; every further text block, a server notice (`staleCodeNotice()`, `tool-behavior.md`; the wrapper's `FORGOTTEN_TARGET` after a crash respawn, `wrapper.md`), goes to stderr, one per line. A JSON-RPC error goes to stderr, with nothing on stdout
- **`stop`'s exit** (`stopCommand()`), once the server has ended: 0 when `stop_game` succeeded, or did not apply because the target was a declared remote (`target: "remote"`, read by `targetNotOwnInstance()` and never from the text), in which case it prints the answer on stdout and, on stderr, that the server ended. 1 when there is no usable instance (the gate's `_meta.instanceAbsent`, `instances.md`; the server-ended sentence is still on stderr), when the instance's stop failed or its outcome is unknown, a pending target's refusal included
- **Exit statuses**: 0 a success; 1 a tool error (`isError`), a JSON-RPC error, `tools` naming a tool the server lacks, a signal before the answer, or a `serve` that did not start or whose wrapper exited; 2 a usage error, with the usage text on stderr, no server answering at the socket, or a connection closed before its answer
