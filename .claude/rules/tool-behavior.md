---
paths:
  - "index.js"
  - "scripts/**"
  - "test/tool*"
---

# Tool behavior

## Tools

- `handleToolCall()` enforces no `minimum`, `maximum` or `minProperties`: a handler that needs one checks it.
- Send every reply, an error's text included, through `replyText()` (`lib/reply-bound.js`), honoring `UNITY_INSPECTOR_UNCUT_REPLIES` only in own-instance mode. Keep the `expect` haystack pretty-printed JSON: scripts' `contains` match `"key": value` with its space.
- A mod change keeps every reply field the server branches on or `compactReply()` reads: every reply's `mainThreadAnswered`; `game_state`'s `isInGame`, `levelFinished`, `levelIndex`, `pauseState` and `players`, and each slot's `playerIndex`, `state`, `isAlive`, `broName` and `piloting`; `go_to_level`'s `cutscene`; `swap_bro`'s `reason` and `objectName`; `list_bros`' `currentBro`, `allNormal`, `allExpendabros` and `allUnfinished`; `execute_code`'s `result` and `stopped`; `inspect_component`'s `value` and `instanceId`; `simulate_input`'s and `input_plan`'s `pending`, `planId` and `started`; `take_screenshot`'s `path`; `list_enemies`' `enemies` and each entry's `name`, `type`, `position` and `health`; `list_gameobjects`' `gameObjects` and each entry's `name`, `path`, `isActive` and `activeInHierarchy`.
- `execute_script` sends the file's source, never a path for the game to read.
- Put a tool in `SETTLE_FREE_TOOLS` only when it sends the game a command and must answer while the game's startup scene loads run; every other tool's first command waits in `unityClient.beforeSend` until they end. Keep that wait in `beforeSend`, never before a handler's own refusals, and its settled record keyed by the token's digest, one per run of the game's server.
- A main-thread stall answers every tool `success: false` with `mainThreadAnswered: false`, except `ping`, which answers it as a non-error with a null `frame`, and `game_state`, which answers it as a success carrying `mainThreadAnswered: false` and `error`; neither counts as ready.
- Every level is the scene `Test Evan2` and the world map `WorldMap3D`: a level change shows in `levelNumber`, never in `scene`.
- A level load begun while the game is paused leaves every object the pause deactivated, persistent ones included, inactive for good: release the pause first.
- A scene load, a cutscene and the slow motion on a bro's death set `Time.timeScale` to 1, `TimeController`'s slow motion and the hero time boost rewrite it every frame while they run, and the offline pause menu holds it at 1 until it closes.
- In an IronBro run, a bro `set_player_health` kills is lost from the run, and a bro swapped in with `ignoreUnlocks` that the run has not collected joins its `hardcoreModeDeadBros` when it dies.
- A spawned citizen joins `Map.citizens`, where a bro's high-five looks, on its first `Update`, which it skips off camera.
- Every drop of the server's socket ends the `trace_spawns` trace begun on that connection, its records kept for `read`.
- In `index.js`, nothing is awaited between `capture_animations`' refusals and its `activeSweep` record, and `refuseDuringSweep()` runs before and after a call's target wait, after `execute_script`'s and `unload_script`'s file reads and after the settle wait in `unityClient.beforeSend`, with `capture_animations`' own call excepted: keep both, or a call sent in the sweep's turn slips past.

## Adding a tool

Prefer a library script under `scripts/csharp/` to a new tool for a one-off procedure.

1. Declare every argument the `case` reads in the tool's `inputSchema.properties`, with the `type` the mod reads it as (`integer` for an int).
2. Add its `case` to `handleToolCall()`'s switch: game access is `await unityClient.sendCommand("method_name", params)`, and a flag that picks a different mod command goes in `toolCommand()`.
3. Add the matching handler to the Unity Inspector Mod's message handler, reading numbers and booleans through its `ReadInt`, `ReadLong`, `ReadFloat` and `ReadBool`.

A description says what the tool does and what each argument means, in a few sentences; edge cases go in the `AGENTS.md` files, the rules files or `docs/`. A description over 600 characters needs a reason.

## Compiled C# code

These hold for `execute_code` input and scripts alike.

- An `execute_code` call gets 9s of the main thread's CPU time to run, and a script's `Main()` or `Unload()` 15s; time the thread spends sleeping or waiting counts toward neither.
- A call that runs past its budget is stopped at its next loop iteration or method entry. Time inside a game, engine or library method, or a loop the script compiler did not compile, cannot be stopped, and every later main-thread command waits behind it. A stop runs the `finally` and `catch` blocks it unwinds through for 500ms.
- A call waits for the main thread to pick it up. A call the mod never started can be sent again: the mod gives one up once 60s pass after the latest of its queuing, the last finished frame and the last started action, or, unless sent with `runToEnd`, when its connection closes.
- A loop in a static initializer is stopped as a `TypeInitializationException`, and that type stays unusable for the rest of the game's run.
- An exception thrown inside an exception filter (`catch ... when`) replaces the one it was testing rather than counting as false.
- A call chain past 512KB of the main thread's stack throws `RunawayRecursionException` at method entry. `finally` blocks and filters on the way out run for the first 500ms and 64KB past the limit and are skipped after that, a skipped filter counting as false and a skipped `lock` or `using` leaving its lock held or its object undisposed.
