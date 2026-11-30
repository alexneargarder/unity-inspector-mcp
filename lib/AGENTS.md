# lib

## The TCP client

- Protocol: `{"id":"...","method":"...","params":{...}}\n` → `{"id":"...","success":true,"result":{...}}\n`. Every connection opens with the hello, `{"id":"...","method":"hello","params":{"token":...,"protocol":1}}`; `connect()` resolves only once the mod accepts it (Handshake in `.claude/rules/connection.md`).
- The mod answers one line at a time per connection, so `sendCommand` writes a command only once the previous one settled, and its timeout starts at its own write. A command that times out, or is canceled while the mod still runs it, drops the socket, so the next command gets a fresh connection and mod receive thread. Replies route by `id`; one arriving after its command timed out is dropped. A `success: false` reply rejects with the mod's `error` and `code` `COMMAND_FAILED`.

## The animation-capture sweep driver

`animation-capture.js` is the host side of `capture_animations`.

- The script goes to the game as `SCRIPT_NAME`, unique per server process.
- **The claim between servers**: after its `ping`, and on a remote target the folder listing `gameOut` is built from, a run claims the game with one `execute_code` (`claimCode()`), a single main-thread action, setting the `AppDomain` slot `UnityInspector.AnimationCapture.Live` to its token, `gameOut` and a lease (`claimLeaseMs()`) covering every wait setup can spend, unless the slot holds a live sweep or another run's unexpired claim. The slot is in the `AppDomain` because every compile is its own assembly with its own statics. The script's `Main()` replaces the claim with the sweep; a failed setup releases it (`releaseClaim()`) only while the slot still holds its token. `liveRule()` and the `LiveClaim` include (`live-claim.cs`), which the capture script and the clip recorder both take, are one rule: change both together.
- **Cutscenes**: only `CutscenePause` is pressed, with `start` for `player`; any other pause is the caller's. A press is repeated whenever the pause outlasts it by `CUTSCENE_REPRESS_MS` of the frames the sweep's lockstep has advanced. A bro swapped in under a cutscene is lost and respawned, so one `game_state` after the settle looks for a cutscene before the swap, and is also the swap's snapshot.
- **The swap**: a reply naming the snapshot's own character is `swap.alreadyHeld`, the slot already holding that bro, which the swap respawned all the same. Every landed swap is confirmed with `list_bros {playerNum}`, whose `currentBro` is compared to `bro` without regard to case.
- **The spawn hook** `SPAWN_SEED_SCRIPT` is unloaded before the class probe, and by a failed setup before it releases the claim; an unload that fails fails the run before the capture script.
- **The class probe**: once the bro is sweepable, one `execute_code` (`probeCode()`, opening with `PROBE_MARK`) reads the slot's character as the script's `ResolveCharacter` does, and each offset path's field as the script's `ResolveField` does: change both together. The class layers, `only`, the exclusions and the offsets are applied only after it, so a remote claim's lease counts a size bound: the selected states plus every class-layer entry that could replace one. A probe that fails, or an offset it cannot read, releases the claim and fails the run before the script; `test/support/capture-probe.js` answers the probe in the stub games.

## The clip recorder

`clip-recording.js` is the host side of `run_test_script`'s `clip`, and `clip-recorder.cs` its in-game half.

- The recorder's script name and top-level type are unique per run (`record-clip-<pid>-<token>`, `ClipRecorder_<token>`, renamed into the source): a loaded script's type refuses any other script declaring it, and the deadline's `Progress()` read names it.
- `planFrames()` mirrors the frame branch of the mod's `Estimate` (`SpanFrames`): change it with the mod.
- The recorder's arguments, its folder's files (`RECORDER_FILES`) and the `done` JSON are one contract between the module and the script: change both together.
- **`ClockReaders`** (`phase-clock.cs`) lists the game methods that read `Time.time` as a phase, as `Type:Method:reads`. Recount `reads` against the game's source when the game changes a method. A method that also compares `Time.time` with a stored time goes on `LevelSeed`'s `IntervalReaders` instead.
- **`RealClockReaders`** lists the methods whose real-time reads change what the game simulates, counted as in `ClockReaders`.
- **The fixed step** (`alignStage`): never align from the absolute clocks alone, and never leave the step resized past the plan's first frame.
- **The random streams**: the plan and shared seeds never coincide; a newly found hit method on a `Block` or `Doodad` type goes on `HitMethods`, and a behaviour alive before the plan that draws for objects other code creates goes on `SharedServices`; every patch goes through the Harmony `Main()` keeps.
- **The tie-break** (`TieBreak`, `tie-break.cs`), in the recorder's render, moves tied renderers along the camera axis by `TieStep` per rank and puts them back before the readback. Never rank from instance ids or enable order, never rank a renderer above one whose depth it does not overlap, never change the relative depth of two opaque-queue renderers with different run-time materials that overlap at one depth and were both made before the plan or both during it, never move a see-through renderer (`SeeThroughTint`), and keep `TieStep` at two 24-bit depth steps, never more.
- **Pools** (`FreshPool`, `fresh-pool.cs`): while the clock is held, `EffectPool.Request` always takes the fresh-instance path, and an instance made during the hold is never banked.

## The level seed

`LevelSeed` (`level-seed.cs`) makes two loads of a level, and the spawns on them, draw the same.

- **`Set(seed)`**: the `Map.Awake` prefix clears Utility Mod's replay key on the first load after `Set`, so Utility Mod replays its saved level edits on a load of the level it last replayed, empties the effect pools' banks, and puts back the statics no level load resets. Never make any of the prefix's resets in `Set`. `ScriptContext.Harmony` is null in `execute_code` declarations, so `Set` patches through its own `Harmony` under `HookId`; `HookId` is `LEVEL_SEED_HOOK_ID` (`script-include.js`): change both together.
- **The prefix**: resolve in `Set` every member the prefix reads or writes.
- **Held state**: `Set` never overwrites a filled restore slot. `RestoreSlot` is `LEVEL_SEED_RESTORE_SLOT`: change both together.
- **The run start**: `Set` never pins or resets what the run's steps set before it. A new reset of what a script sets on purpose before `Set` goes in `Hold()` under `pin`, or compares with the run-start value; one of what play changes stays in the prefix, unconditional.
- **`SeedSpawns`**: a spawn's seeded draws never move the game's stream. With `byPosition`, a swapped-in bro draws the same whatever bro the level started with; the sweep's class-alone keys hold only while its spawn hook loads after the level start.
- **`IntervalReaders`**: an entry's stored times must live on objects the level load creates.
- **`InstantiateOverloads`** is the one list of `Object.Instantiate` overloads every `Instantiate` patch takes. Never patch a closed generic `Instantiate<T>`, in this list or elsewhere.
- **Particles**: seed a particle system only on its scene instance. A seeded load's seeds come from keys. Seed only through `Reseed`. Every `HoldParticles` is undone by `ReleaseParticles` on each path that puts the clock back.
- **Removal**: the hook `Set` installs comes out through `LEVEL_SEED_UNHOOK_CODE` at the end of every run that installed it, a game gone excepted. Never remove it by `UnpatchAll(HookId)` alone.

## The backdrop render

- **The source** is a class body, read at call time. `classSource()` (`script-include.js`) wraps it in a top-level class for `execute_code`: `PlainBackdrop`, declared again on every shot. `includeClasses()` nests an included class into a script at its `// #include <Class>` line, which closes the script's class. An included source must declare no enum and no generic type.
- **The render** (`Render()`) composites the capture script's screen cameras, less any that draw nothing or a UI layer, through one temporary camera, so no game camera is touched and none of their image effects run.
- **Restore**: exactly the renderers the render disabled are enabled again in a `finally`, before the readback and in the same main-thread action, so no frame runs while anything is hidden.

## The scene crop

`SceneCrop.Render()` (`scene-crop.cs`) is the one render of a box at one pixel per world unit: never resample a screen-sized readback.

- Without a backdrop it renders the game's own screen cameras and puts back each camera's target and projection in the same main-thread action.
- **The opaque order**: each render, backdrop or not, gives every opaque-queue renderer a camera sees a `sortingOrder` by rank, and puts it back before the readback. Never drop one of Unity's keys or put another ahead of it, and key a run-time material on its whole instance id.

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
