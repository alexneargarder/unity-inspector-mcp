# lib

## The TCP client

- Protocol: `{"id":"...","method":"...","params":{...}}\n` → `{"id":"...","success":true,"result":{...}}\n`. Every connection opens with the hello, `{"id":"...","method":"hello","params":{"token":...,"protocol":1}}`; `connect()` resolves only once the mod accepts it (Handshake in `.claude/rules/connection.md`).
- The mod answers one line at a time per connection, so `sendCommand` writes a command only once the previous one was answered or its socket dropped, and its timeout starts at its own write. A command that times out drops the socket; a canceled one follows Cancellation in `.claude/rules/connection.md`. Replies route by `id`; one arriving after its command timed out is dropped. A `success: false` reply rejects with the mod's `error` and `code` `COMMAND_FAILED`.

## The animation-capture sweep driver

`animation-capture.js` is the host side of `capture_animations`.

- The script goes to the game as `SCRIPT_NAME`, unique per server process.
- **The claim between servers**: after its `ping`, and on a remote target the folder listing `gameOut` is built from, a run claims the game with one `execute_code` (`claimCode()`), a single main-thread action, setting the `AppDomain` slot `UnityInspector.AnimationCapture.Live` to its token, `gameOut` and a lease (`claimLeaseMs()`) covering every wait setup can spend, unless the slot holds a live sweep or another run's unexpired claim. The slot is in the `AppDomain` because every compile is its own assembly with its own statics. The script's `Main()` replaces the claim with the sweep; a failed setup releases it (`releaseClaim()`) only while the slot still holds its token. `liveRule()` and the `LiveClaim` include (`live-claim.cs`), which the capture script and the clip recorder both take, are one rule: change both together.
- **Cutscenes**: only `CutscenePause` is pressed, with `start` for `player`; any other pause is the caller's. A press is repeated whenever the pause outlasts it by `CUTSCENE_REPRESS_MS` of the frames the sweep's lockstep has advanced. A bro swapped in under a cutscene is lost and respawned, so one `game_state` after the settle looks for a cutscene before the swap, and is also the swap's snapshot.
- **The swap**: a reply naming the snapshot's own character is `swap.alreadyHeld`, the slot already holding that bro, which the swap respawned all the same. Every landed swap is confirmed with `list_bros {playerNum}`, whose `currentBro` is compared to `bro` without regard to case.
- **The spawn hook** `SPAWN_SEED_SCRIPT` is unloaded before the class probe, and by a failed setup before it releases the claim; an unload that fails fails the run before the capture script.
- **The class probe**: once the bro is sweepable, one `execute_code` (`probeCode()`, opening with `PROBE_MARK`) reads the slot's character as the script's `ResolveCharacter` does, and each offset path's field as the script's `ResolveField` does: change both together. The class layers, `only`, the exclusions and the offsets are applied only after it, so a remote claim's lease counts a size bound: the selected states plus every class-layer entry that could replace one. A probe that fails, or an offset it cannot read, releases the claim and fails the run before the script; change `test/support/capture-probe.js` together with `probeCode()`.

## Imports and includes

- Where two modules import each other, read the other's exports only inside a function, never at a module's top level.
- **A C# include is one `lib/includes/<Name>.cs`**, a class body like the other included sources, `<Name>` a C# identifier: never an `INCLUDE_SOURCES` entry in `script-include.js`. No include nests another.

## Game-side patches

- **Residents**: a game-side class whose patches outlive a run keeps a resident, the copy its `AppDomain` slot names beside its `SourceHash`, named before its first patch. The resident patches each method once, under its own fixed Harmony id, never through `ScriptContext.Harmony`. Never unpatch per run: while its gate is off, every handler it installs does what the unpatched game does. Only a copy of another hash than the slot names unpatches the id, one `Unpatch` per method.
  - A lookup whose miss reads every loaded assembly runs once per resident, never per run or per record; a per-run type's static initializer runs on every record. A walk over `GetAssemblies()` for a mod's type or assembly skips `AssemblyBuilder` assemblies.
- **Inlined targets**: a batch of patches (a whole install, a record's new `events` methods, the methods one `Join` or one `Watch` patches) patches every target first, then rebuilds their callers from the caller index through `LevelSeed.PatchCallers` under the same id. Never pin caller lists, and never rebuild a caller before every target of its batch is patched. Build the caller index once per launch and hand out only a complete one. A caller leaves a target's pending set (`PendingSlot`) only once a rebuild of it begun after that target's patch succeeds, whatever it was rebuilt for before. Follow every unpatch of a whole id with `LevelSeed.ForgetCallers` of that id, and take no `Recompile` off any other way.
- **`ClockReaders`** (`phase-clock.cs`) lists the game methods that read `Time.time` as a phase, as `Type:Method:reads`. Recount `reads` against the game's source when the game changes a method. A method that also compares `Time.time` with a stored time goes on `LevelSeed`'s `IntervalReaders` instead.
- **Pools** (`FreshPool`, `fresh-pool.cs`): never destroy, detach or re-index a pooled effect.

## The level seed

`LevelSeed` (`level-seed.cs`) makes two loads of a level, and the spawns on them, draw the same.

- **`Set(seed)`**: never make any of the `Map.Awake` prefix's resets in `Set`. The prefix's `_TintColor` reset reads the cutout shader's built value once per resident; never clear BroMakerLib's `ResourcesController._materials` or replace a material in it.
- **The prefix**: resolve every member the prefix reads or writes in `Set`'s install, with its code-shape checks: a later `Set` of the resident repeats neither.
- `InstallStep` answers `{done, stage, progress}`, `progress` growing with each unit done, which `installLevelSeed()` (`lib/script-include.js`) reads: change both together.
- **The install** (`InstallStages`, `InstallStep(budgetMs)`): an `InstallStep` cut short in any way loses only the unit in hand:
  - Keep install progress in the resident's own statics, never in `ResidentSlot`, which names only the copy and its hash.
  - Route every install patch through `PatchOnce`, mark an assembly scanned only after its units are patched, and take no unit over 500 ms at normal load.
  - A patch a stop interrupts, inside Harmony's detour included, is settled from its patch info at the next call; one that fails otherwise is tried again at every call, failing it, except a unit method, which is left out.
  - A new stage is one entry in `InstallStages`; one whose patches need their callers rebuilt adds its targets to `unrebuiltUnits` before `InstallCallers`, the last stage.
  - `Set` turns its gate on only once `RunInstall` reports the install done.
- **The assembly walk** (`WalkAssemblies`) publishes each visitor's results to its slot only once every file is walked, and a `WalkVisitors` visit must take a repeat of the same method.
- **Held state**: `Set` never overwrites a filled restore slot. `RestoreSlot` is `LEVEL_SEED_RESTORE_SLOT`: change both together.
- **The run start**: `Set` never pins or resets what the run's steps set before it. A new reset of what a script sets on purpose before `Set` goes in `Hold()` under `pin`, or compares with the run-start value; one of what play changes stays in the prefix, unconditional.
- **Spawn keys**: a spawn's seeded draws never move the game's stream. `Set` keys by position too, so a swapped-in bro draws the same whatever bro the level started with; the sweep's class-alone keys hold only while its spawn seeding is gated on after the level start. While the sweep's gate is on, every handler `Set` installs that seeds or isolates `Random` draws on a method the sweep's resident also patches does what the unpatched game does.
- **`SeedSpawns`**, the sweep's spawn seeding, keeps a resident of its own apart from `Set`'s (`SweepSlot`, `SweepId`), patching through `PatchOnce`; a copy of another hash unpatches only at its gate-on, and its gate-off never touches `Set`'s gate or the audio gates.
- **The bro's arrival**: `Set` seeds the truck's release draw (`HeroTransport.ReleaseBros`) per player on a stream of its own, never moving the game's stream; a transport another level uses goes on the same rule.
- **`IntervalReaders`**: an entry's stored times must live on objects the level load creates.
- **`InstantiateOverloads`** is the one list of `Object.Instantiate` overloads every `Instantiate` patch takes. Never patch a closed generic `Instantiate<T>`, in this list or elsewhere.
- **Particles**: seed a particle system only on its scene instance. A seeded load's seeds come from keys. Seed only through `Reseed`. Every `HoldParticles` is undone by `ReleaseParticles` on each path that puts the clock back.
- **The resident** (`ResidentSlot`, `HookId`, gate `active`): only `Set` and `InstallStep` install and forward to the resident, and only they unpatch `HookId` from a copy of another hash; every other member but `SeedSpawns` runs on the calling copy. Every transpiler `Set` installs takes `Priority.Last`. Per-run state lives on the resident, and `Deactivate` clears all of it. Send `LevelSeed`'s source only through `classSource()` or `includeClasses()`, which stamp `SourceHash`; `ResidentSlot` is `LEVEL_SEED_RESIDENT_SLOT` (`script-include.js`): change both together.
- **Held audio**: `AudioDraws` lists the methods whose `Random` draws only choose audio, and `AudioTimeReaders` those whose play reads an `AudioSource`'s `time`, each counted as in `ClockReaders`, `Method(P1,P2)` naming one overload by its parameter type names; a newly found one goes on its list. `PatchAudio` patches them under `AudioId`, whichever of `Set` and the recorder runs first. This resident differs from the Residents rule: `AudioInstallSlot` names the installing copy from before its first patch, and `AudioSlot` takes the hash only once the install is done; while an install is under way, a copy other than the one `AudioInstallSlot` names unpatches `AudioId` whatever its hash, and once `AudioSlot` holds a hash only a copy of another hash does; either keeps `AudioSlot`'s shared state. Never give the recorder or the seed a patch of its own on these methods.
  - The draws' save prefix takes `Priority.Last` and their restore finalizer `Priority.First`, keeping both inside the recorder's `EnterScope` stream switch and before `LeaveScope` stores the stream; the readers' transpiler takes `Priority.Last`.
- **Removal**: `LEVEL_SEED_UNHOOK_CODE` ends every run that called `Set`, a game gone excepted, restoring what was held and deactivating the resident; it never unpatches.
- `LevelSeed.Inlinable` mirrors Mono's `mono_method_check_inlining`.
- The caller index (`LevelSeed.PatchCallers`) mirrors Mono's call-site test: `call`, `callvirt` and `newobj` sites of a non-virtual, final or sealed-type target; only `call` sites (`base` calls) of a virtual one. Build it from the assembly files through Cecil, never from `GetMethodBody()` over every loaded method.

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
- The code's first line is `CODE_MARK`, the operation and its JSON parameters; change the stub mod in `test/support/remote-fs.js` together with what a builder's C# does.

## Shared helpers

- `tokenizeCommand()` is the one splitter for every setting holding a command plus arguments.
- `session-stores.js` holds the path of every store kept per instance id and `removeSessionStores()`, which the own-instance reaper runs; a new per-id store goes there.
- `isMainModule()` (`main-module.js`) is the one test of whether a file is the process's main entry, for `index.js` and `game.js`.
- The log readers share `linesBackward()`, `sameLogRun()` (the relaunch check), `readDelta()` (capped by `LOG_READ_MAX_BYTES`) and `markLogEnd()`.
