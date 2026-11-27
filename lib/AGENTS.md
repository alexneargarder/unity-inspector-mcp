# lib

## The TCP client

- Protocol: `{"id":"...","method":"...","params":{...}}\n` → `{"id":"...","success":true,"result":{...}}\n`. Every connection opens with the hello, `{"id":"...","method":"hello","params":{"token":...,"protocol":1}}`; `connect()` resolves only once the mod accepts it (Handshake in `.claude/rules/connection.md`).
- The mod answers one line at a time per connection, so `sendCommand` writes a command only once the previous one settled, and its timeout starts at its own write. A command that times out, or is canceled while the mod still runs it, drops the socket, so the next command gets a fresh connection and mod receive thread. Replies route by `id`; one arriving after its command timed out is dropped. A `success: false` reply rejects with the mod's `error` and `code` `COMMAND_FAILED`.

## The animation-capture sweep driver

`animation-capture.js` is the host side of `capture_animations`.

- The script goes to the game as `SCRIPT_NAME`, unique per server process.
- **The claim between servers**: after its `ping`, and on a remote target the folder listing `gameOut` is built from, a run claims the game with one `execute_code` (`claimCode()`), a single main-thread action, setting the `AppDomain` slot `UnityInspector.AnimationCapture.Live` to its token, `gameOut` and a lease (`claimLeaseMs()`) covering every wait setup can spend, unless the slot holds a live sweep or another run's unexpired claim. The slot is in the `AppDomain` because every compile is its own assembly with its own statics. The script's `Main()` replaces the claim with the sweep; a failed setup releases it (`releaseClaim()`) only while the slot still holds its token. `liveRule()` and the `LiveClaim` include (`live-claim.cs`), which the capture script and the clip recorder both take, are one rule: change both together.
- **Cutscenes**: only `CutscenePause` is pressed, with `start` for `player`; any other pause is the caller's. A press is repeated whenever the pause outlasts it by `CUTSCENE_REPRESS_MS`, since the game ignores a skip in a cutscene's first second. A bro swapped in under a cutscene is lost and respawned, so one `game_state` after the settle looks for a cutscene before the swap, and is also the swap's snapshot.
- **The swap**: a reply naming the snapshot's own character is `swap.alreadyHeld`, the slot already holding that bro, which the swap respawned all the same. Every landed swap is confirmed with `list_bros {playerNum}`, whose `currentBro` is compared to `bro` without regard to case.
- **The class probe**: once the bro is sweepable, one `execute_code` (`probeCode()`, opening with `PROBE_MARK`) reads the slot's character as the script's `ResolveCharacter` does, and each offset path's field as the script's `ResolveField` does: change both together. The class layers, `only`, the exclusions and the offsets are applied only after it, so a remote claim's lease counts a size bound: the selected states plus every class-layer entry that could replace one. A probe that fails, or an offset it cannot read, releases the claim and fails the run before the script; `test/support/capture-probe.js` answers the probe in the stub games.

## The clip recorder

`clip-recording.js` is the host side of `run_test_script`'s `clip`, and `clip-recorder.cs` its in-game half.

- The recorder's script name and top-level type are unique per run (`record-clip-<pid>-<token>`, `ClipRecorder_<token>`, renamed into the source): a loaded script's type refuses any other script declaring it, and the deadline's `Progress()` read names it.
- `planFrames()` mirrors the frame branch of the mod's `Estimate` (`SpanFrames`): change it with the mod.
- The recorder's arguments, its folder's files (`RECORDER_FILES`) and the `done` JSON are one contract between the module and the script: change both together.

## The backdrop render

- **The source** is a class body, read at call time. `classSource()` (`script-include.js`) wraps it in a top-level `PlainBackdrop` for `execute_code`, declared again on every shot; `includeClasses()` nests the same class, the shared crop `SceneCrop` (`scene-crop.cs`) and the claim rule `LiveClaim`, into the capture script and the clip recorder at their `// #include <Class>` lines, which close the script's class so the script's own line numbers hold. An included source must declare no enum and no generic type.
- **The render** (`Render()`) composites the capture script's screen cameras, less any that draw nothing or a UI layer, through one temporary camera, so no game camera is touched and none of their image effects run.
- **Restore**: exactly the renderers the render disabled are enabled again in a `finally`, before the readback and in the same main-thread action, so no frame runs while anything is hidden.

## Remote file transfers

`remote-files.js` moves files to and from a game on another machine (`.claude/rules/remote.md`) through server-sent `execute_code`, each call under its own command timeout.

- The code writes `System.IO` names in full, quotes every path through `csString()`, declares no generic type or enum, and opens the game files it reads with `FileShare.ReadWrite` (`openShared()`).
- A read's result is one string, a JSON object of index → base64 (null for a file it could not read), never an array, since a result array is cut at 100 items. A call carries at most `TRANSFER_MAX_BYTES` (2 MiB) of file bytes, a larger file going in 2 MiB segments, and a write at most `WRITE_CHUNK_BYTES` (96 KiB).
- The code's first line is `CODE_MARK`, the operation and its JSON parameters. The stub mod in `test/support/remote-fs.js` rebuilds the code from those parameters with the same builder and answers from its own model, so a change to what a builder's C# does needs the same change in the stub's answers.

## Shared helpers

- `tokenizeCommand()` is the one splitter for every setting holding a command plus arguments.
- `session-stores.js` holds the path of every store kept per instance id and `removeSessionStores()`, which the own-instance reaper runs; a new per-id store goes there.
- `isMainModule()` (`main-module.js`) is the one test of whether a file is the process's main entry, for `index.js` and `game.js`.
- The log readers share `linesBackward()`, `sameLogRun()` (the relaunch check), `readDelta()` (capped by `LOG_READ_MAX_BYTES`) and `markLogEnd()`.
