---
paths:
  - "lib/script-library.js"
  - "lib/clip-recording.js"
  - "lib/steps/record-columns.js"
  - "lib/conditions.js"
  - "lib/includes/ReadPath.cs"
  - "lib/includes/BroMakerIssues.cs"
  - "lib/includes/Conditions.cs"
  - "lib/includes/EventHook.cs"
  - "lib/clip-recorder.cs"
---

# Reads

- Send every entry the script's keys name to the game in `runTestScript()`'s one pre-run `resolveInGame()` (`steps/record-columns.js`), never a call per key.

## Declared reads

- Add no per-frame member lookup or reflection read: compile a path's segments once per runtime class into a cached `DynamicMethod`.
- Compile an instance method segment as a virtual call.
- Read an `AudioSource`'s `isPlaying`, `time` and `timeSamples` through the readers `LevelSeed.PatchAudio` publishes at `AudioSlot`'s index 3, in `HeldAudioReads`' order; `ReadPath.HeldAudioSlot` is `LevelSeed.AudioSlot`: change both together.
- Keep `record-columns.js`' path check refusing, in `ReadPath.Resolve`'s words, the path grammar `Resolve` refuses before it reads a type, and an `arg:` root outside an event in `ArgParameter()`'s; the past-the-last-argument, `out` and by-ref refusals are `ArgParameter()`'s alone.
- Cache a segment's accessor under its `Slot`: a suffix key's is the key it resolved to, never its tail.
- A `this` or `arg:` path searches the types deriving from its declared type only at arm, once per `Resolve`, reading of a derived type's members only `Name`, except those the segment names, and building no closest-name list for one.
- Keep `CallTarget` refusing property getters and `Refusal` refusing a method with a `GetShared`/`Shared` twin.
- Keep the `issues` root's baseline (`BroMakerIssues.TakeBaseline()`) in the `AppDomain` slot `BaselineSlot`, never a static. A key holding declared reads adds an `issues` entry to the pre-run check (`resolveInGame()`) for an `issues` root.
- An Issues entry snapshots with the fields and values `BroMakerIssues.Read()` writes: change both together.
- Write every sidecar and events cell through `ReadPath.Cell()`, JSON cells included.
- Name every caller frame through `ReadPath.CallerFrame`, which `ReadPath.ResolveCaller` matches against; a change to its naming changes `CALLER_RE` in `lib/compare/expect.js` and `CALLER_FRAME` in `lib/check/format/frames.js` with it.
- Resolve every event method through `ReadPath.ResolveMethod`, a `Derived.Method`'s type through `ReadPath.EventType` and every `arg:` value through `ArgParameter()`.
- Check an event method string's shape on the server through `eventMethodProblems()` (`record-columns.js`), wherever a key takes one.
- `expect` tells one events entry's rows from another's by the `method` and `when` cells alone: keep `record-columns.js` refusing two entries of one record with the same method string and `when`.
- Keep every `find:` and `type:` root's type resolving through `ReadPath.RootType`.
- Keep each `find:` type's one search, or tracked-set read, shared only inside one `ReadPath.ReadAll()` call.
- Find a `find:<Type>#<id>` root's object once, in `Resolve`: never give it a tracked set (its reader's `FindType` stays null).
- A recorder's per-frame `find:` of a type whose constructors it patched reads its tracked set, never a scene search: keep the set's read equal to `FindObjectsOfType`, dropping destroyed, scene-less and inactive objects, in instance-id order.
- Admit an object a loading thread constructs only through the refill on `SceneManager.sceneLoaded`, never from `Constructed`, and remove the handler in `Untrack()`. `Constructed` runs on loading threads: read or write nothing before its main-thread check.
- Patch every constructor a tracked type declares, and while one is `LevelSeed.Inlinable` each loaded subclass's constructors down the chain; patch each constructor once (`trackedConstructors`). A type whose constructors cannot be patched keeps the per-frame scene search, logged once per record.
- Take `FindType`'s dynamic-assembly types only from the mod's `ScriptManager.LoadedScriptAssemblies` and `ScriptCompiler.LatestEvalTypes`, through reflection.

## Event patches

- Keep the event patches in `EventPatch`, apart from the recorder's scope patches.
- The prefix runs at `int.MaxValue` priority and the postfix takes no `__args`.
- Patch an event method with the prefix and the postfix together, and empty the entries through `ClearEvents()` on every end path.
- Run every column read and event record under the `reading` flag, and record no event while it is set.

## The event hook

`EventHook` (`lib/includes/EventHook.cs`):

- **The resident** (`ResidentSlot`, `HarmonyId`): only a `Watch` from a copy of another hash unpatches, then patches the methods with live arms again; with no live arm on a method, its prefix returns at once.
- A target stays in the slot's unrebuilt list from its patch until a `PatchCallers` of it rebuilds, with no failure, every caller still pending for it (`lib/AGENTS.md` › Inlined targets), and every `Watch` that patches its method passes each target the list holds to `PatchCallers`.
- Its prefix keeps `EventPatch.Before`'s priority: change them together.
- `Conditions` finds `EventHook` by name in its own compile and binds `Watch`, `Arm.FirstFrame` and `Arm.Release` by name: rename them together.

## Conditions

- Compute the verdict when `inspect_component` reads it (`ConditionWatcher.Verdict`), never in a per-frame callback.
- A frame waited costs one `advance 1` and one read: nothing compiles or resolves per frame.
- Every key taking a condition checks it before the run through `conditionProblems()` and `conditionResolves()` (`lib/conditions.js`) and arms it in game through `Conditions.Compile`, then `Begin()`, with the includes `conditionIncludes()` gives for it: give no key a condition check, op list or include list of its own.
- An include `conditionIncludes()` gives joins `RECORDER_INCLUDES` in `clip-recording.js`.
- Keep `Condition.Evaluate()` reading each part at most once per `Time.frameCount`: a second call in a frame returns the first call's verdict and `Values`.
- An event leaf whose `on` reads null at `Begin()` arms nothing and never holds: never call `EventHook.Watch` with a null instance for it.
- A named condition is a `Conditions.Named` entry and a `NAMED_CONDITIONS` name in `lib/conditions.js`: add both together.
- A script a step loads for itself, a watcher or a plan runner, has a script name and top-level type unique per step, and is unloaded on every path, a failed unload added to the step's outcome, never hiding it.
- A leaf's right side read takes the literal's place: resolve it at arm and read it in the same `Evaluate()` as the left.
- A `float` left read compares with the literal or right side narrowed to float.
- `ready` reads the private `Unit.Invulnerable`, never the `invulnerable` property, and keeps its `health > 0`, `invulnerable` and `bubbleHidden` parts.
- Keep `rest` the one leaf `bro.IsStandingStill == true`.
- Keep a lone leaf's `Values` key `value`: `lib/compare/producers.js` reads `values.value`.
- A change to the recorder's start or to when a plan's first press goes down keeps `waitFor`'s frame offsets (`.claude/skills/unity-inspector-test-scripts/references/script-format.md`).
