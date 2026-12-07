# lib

- Keep state a later compile must find in an `AppDomain` slot, never a static: every compile is its own assembly with its own statics.

## The command queue

- The mod answers one command at a time per connection: `sendCommand` writes only once the previous command was answered or its socket dropped, and starts its timeout at its own write.

## The animation-capture sweep driver

- **The claim**: `claimLeaseMs()` covers setup: a new setup wait adds its budget there and polls through `waits`. `liveRule()` and the `LiveClaim` include (`live-claim.cs`) are one rule: change both together.
- **Cutscenes**: press only `CutscenePause`; any other pause is the caller's. A bro swapped in under a cutscene is lost and respawned, so look for a cutscene before the swap.
- **The class probe**: change `probeCode()` together with the script's `ResolveCharacter` and `ResolveField`, and with `test/support/capture-probe.js`.

## Imports and includes

- Where two modules import each other, read the other's exports only inside a function, never at top level.
- **A C# include is one `lib/includes/<Name>.cs`**, a class body like the other included sources, `<Name>` a C# identifier: never an `INCLUDE_SOURCES` entry in `script-include.js`. An included source declares no enum and no generic type, and nests no other include.

## Game-side patches

- **Residents**: a game-side class whose patches outlive a run keeps a resident, the copy its `AppDomain` slot names beside its `SourceHash`, named before its first patch. The resident patches each method once under its own fixed Harmony id, never `ScriptContext.Harmony`. Never unpatch per run: while its gate is off, every handler it installs does what the unpatched game does. Only a copy of another hash than the slot names unpatches the id, one `Unpatch` per method.
  - A lookup whose miss reads every loaded assembly runs once per resident, never per run or per record; a per-run type's static initializer runs on every record. A walk over `GetAssemblies()` for a mod's type or assembly skips `AssemblyBuilder` assemblies.
- **Inlined targets**: patch all the targets one call patches first, then rebuild their callers through `LevelSeed.PatchCallers` under the same id; never pin caller lists. Build the caller index once per launch and hand out only a complete one. A caller leaves a target's pending set (`PendingSlot`) only once a rebuild of it begun after that target's patch succeeds. Follow every unpatch of a whole id with `LevelSeed.ForgetCallers` of that id, and take no `Recompile` off any other way.
- **`ClockReaders`** and **`RealClockReaders`** list the methods reading `Time.time` as a phase and those whose real-time reads change the simulation, as `Type:Method:reads`, a mod's type named in full with each known build's count joined by `|`. Recount `reads` when the game or a mod changes a method. Put every game method the walk moves to the held real clock on `RealClockReaders`, and none it moves to the level clock on `ClockReaders`.
- **Pools** (`FreshPool`, `fresh-pool.cs`): set banks aside only in `LevelSeed.SetAsideSlot`, and destroy banked effects only in `LevelSeed`'s gated-load purge; never otherwise destroy, detach or re-index a pooled effect.

## The level seed

`LevelSeed` (`level-seed.cs`):

- **`Set(seed)`**: never make any of the `Map.Awake` prefix's resets in `Set`. The prefix's `_TintColor` reset reads the cutout shader's built value once per resident; never clear BroMakerLib's `ResourcesController._materials` or replace a material in it.
- **The prefix**: resolve every member the prefix reads or writes in `Set`'s install, with its code-shape checks: a later `Set` repeats neither.
- `installLevelSeed()` (`script-include.js`) reads `InstallStep`'s `{done, stage, progress}`, `progress` growing with each unit done: change both together.
- **The install** (`InstallStages`, `InstallStep(budgetMs)`): an `InstallStep` cut short in any way loses only the unit in hand:
  - Keep install progress in the resident's own statics, never in `ResidentSlot`.
  - Route every install patch through `PatchOnce`, mark an assembly scanned only after its units are patched, and take no unit over 500 ms at normal load.
  - A patch a stop interrupts, inside Harmony's detour included, is settled from its patch info at the next call; one that fails otherwise is retried at every call, failing it, except a unit method or a mod method held only for its `AudioSource` calls, which is left out.
  - A new stage is one entry in `InstallStages`; one whose patches need their callers rebuilt adds its targets to `unrebuiltUnits` before `InstallCallers`, the last stage.
  - `Set` turns its gate on only once `RunInstall` reports done.
- **The assembly walk** (`WalkAssemblies`): publish a visitor's results only once every file its `needs` asks for is walked; a visit must take a repeat of the same method. Keep the stored-time visitor out of a walk with no `tick`.
- **Held state**: `Set` never overwrites a filled restore slot. `RestoreSlot` is `LEVEL_SEED_RESTORE_SLOT`: change both together.
- **The run start**: `Set` never pins or resets what the run's steps set before it. A new reset of what a script sets on purpose before `Set` goes in `Hold()` under `pin`, or compares with the run-start value; one of what play changes stays in the prefix, unconditional.
- **Spawn keys**: a spawn's seeded draws never move the game's stream. `Set` keys by position too; the sweep's class-alone keys hold only while its spawn seeding is gated on after the level start. While the sweep's gate is on, each `Set` handler seeding or isolating `Random` draws on a method the sweep's resident also patches does what the unpatched game does.
- **`SeedSpawns`**, the sweep's spawn seeding, keeps its own resident (`SweepSlot`, `SweepId`), patching through `PatchOnce`; a copy of another hash unpatches only at its gate-on, and its gate-off never touches `Set`'s gate or the audio gates.
- **The bro's arrival**: `Set` seeds the truck's release draw (`HeroTransport.ReleaseBros`) per player on its own stream, never moving the game's stream; seed another level's transport the same way.
- **Stored times**: move those the stored-time visitor's comments define onto the level or held real clock. List the game's `Time.time` ones in `IntervalReaders` as `Type:field:reads`, `reads` summing the `Time.time` reads of the game methods touching it, a static one adding `:` and the constant its static constructor stores. Advance the level clock only from a read outside a fixed step.
- **`InstantiateOverloads`** lists the `Object.Instantiate` overloads every `Instantiate` patch takes; never patch a closed generic `Instantiate<T>`.
- **Particles**: seed a particle system only on its scene instance, only through `Reseed`, on a seeded load from keys. Undo every `HoldParticles` with `ReleaseParticles` on each path putting the clock back.
- **The resident** (`ResidentSlot`, `HookId`, gate `active`): only `Set` and `InstallStep` install, and only they unpatch `HookId` from a copy of another hash; they and `LevelTime` forward to the resident, every other member but `SeedSpawns` running on the calling copy. Every transpiler `Set` installs takes `Priority.Last`. With the gate off, only the moved stored-time methods, until the first `Map.Awake` after the run, and the held clocks differ from the unpatched game. Keep per-run state on the resident; `Deactivate` clears all of it but the held window. Send `LevelSeed`'s source only through `classSource()` or `includeClasses()`, which stamp `SourceHash`; `ResidentSlot` is `LEVEL_SEED_RESIDENT_SLOT` (`script-include.js`): change both together.
- **Held audio**: `AudioDraws` lists the methods whose `Random` draws only choose audio, counted as in `ClockReaders`, `Method(P1,P2)` naming an overload by parameter types; add a newly found one. `PatchAudio` patches them, the clock readers, the `InstantiateOverloads` and every walked game and mod caller of an `AudioSource` member `HeldAudioCalls` names, one `AudioId` patch per method; never give the recorder or the seed one of its own. Unlike other residents, `AudioInstallSlot` names the installing copy before its first patch and `AudioSlot` takes the hash only once the install is done, until when every other copy unpatches `AudioId`; all keep `AudioSlot`'s shared state.
  - Give the draws' save prefix `Priority.Last`, their restore finalizer `Priority.First`, and every transpiler `PatchAudio` installs `Priority.Last`, `PhaseClock.Patch`'s the default.
  - **The held clocks** reach the held window and the recorder only through `AudioSlot`'s state, the window through `Set`'s delegates there.
  - **Playback**: a `Held*` setter or play runs its native member first; with `AudioHeld()` false, every `Held*` member does only what its native one does. A window opening or the recorder gate going on empties the source entries. Advance a source `pitch / Time.captureFramerate` s a frame, never `RealStep`. Keep the native rules `test/held-audio.test.js`'s model test pins.
  - **The fixed step**: move `Time.fixedDeltaTime` only through `AlignFixedStep`, `FixedAlignStep` and `DropAlignment`, never from the absolute clocks alone.
- **Removal**: `LEVEL_SEED_UNHOOK_CODE` ends every run that called `Set`, a game gone excepted, restoring what was held and deactivating the resident; it never unpatches.
- Keep `LevelSeed.Inlinable` mirroring Mono's `mono_method_check_inlining`, and the caller index (`PatchCallers`) Mono's call-site test. Build the index from the assembly files through Cecil, never from `GetMethodBody()` over every loaded method.
- Rebuild a generic caller in each value-type instantiation of it the assembly files name, never in shared code; skip a type initializer.

## The backdrop render

- **The render** (`Render()`) composites the screen cameras through one temporary camera: never touch a game camera.
- **Restore**: re-enable exactly the renderers the render disabled, in a `finally` before the readback, in the same main-thread action.

## The scene crop

`SceneCrop.Render()` (`scene-crop.cs`) is the one render of a box at one pixel per world unit: never resample a screen-sized readback.

- Without a backdrop it renders the game's own screen cameras and puts back each camera's target and projection in the same main-thread action.
- **The opaque order**: each render, backdrop or not, ranks the opaque-queue renderers through `OpaqueOrder` (`.claude/rules/scripts.md`) and puts their orders back before the readback.

## Remote file transfers

`remote-files.js`'s `execute_code`:

- The code writes `System.IO` names in full, quotes every path through `csString()`, declares no generic type or enum, and opens the game files it reads with `FileShare.ReadWrite` (`openShared()`).
- A read's result is one string, never an array: a result array is cut at 100 items.
- Change the stub mod in `test/support/remote-fs.js` together with what a builder's C# does.

## Shared helpers

- Split every setting holding a command plus arguments, and `launchArgs`, with `tokenizeCommand()`.
- Spawn a configured program that can run on Windows through `spawnArgs()`.
- Spawn every launcher command, and every command a teardown runs, through `spawnArgs()` or with `env: withoutVanishedTempDirs()`.
- Test whether a file is the process's main entry with `isMainModule()` (`main-module.js`).
- Read logs through `linesBackward()`, `sameLogRun()` (the relaunch check), `readDelta()` and `markLogEnd()`.
