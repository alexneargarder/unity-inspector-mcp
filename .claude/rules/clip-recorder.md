---
paths:
  - "lib/clip-recording.js"
  - "lib/clip-recorder.cs"
  - "lib/tie-break.cs"
---

# The clip recorder

- The recorder's script name and top-level type are unique per run (`record-clip-<pid>-<token>`, `ClipRecorder_<token>`, renamed into the source). The server takes the component it reads `Status` on, the resident's, from `Progress()`, never from the run's class name.
- **The frame end**: keep every per-frame write and the plan runner's tick (`StepPlan()`, under the `reading` guard) in `EndFrame()`, each at most once per `Time.frameCount`; the only other tick is `Run()`'s first, before `PhaseClock.Start`, which starts the plan.
- **The plan runner** (`PlanRunner`, `.claude/rules/plan-runner.md`) is armed in `Main()` before the recorder creates anything, and released on every end path, a `Main()` that throws before the recorder exists included. The recorder calls no `InputSimulator` plan method itself. `RECORDER_INCLUDES` lists by name the runner's includes. A new plan form changes `PlanRunner` and `planBound()`, never `recordClip()`.
- `planFrames()` mirrors the frame branch of the mod's `Estimate` (`SpanFrames`), and `INPUT_KEY_NAMES` the mod's `InputSimulator.KeyNames`: change them with the mod.
- The recorder's arguments, its folder's files (`RECORDER_FILES` and the stills' file names) and the `done` JSON are one contract between the module and the script: change both together.
- **No character**: keep a record needing no box (`video: false` and no still or only `screen` stills) recording while its player has no character, its `centerX` and `centerY` cells empty meanwhile.
- `validateFramesTsv()` and `validateEventsTsv()` (`lib/check/format/frames.js`) hold the format's column lists: change them with the recorder's `frames.tsv` and `events.tsv`. `sidecarStats()` finds `realMs` by header name, never by position.
- **`RealClockReaders`** lists the methods whose real-time reads change what the game simulates, counted as in `ClockReaders`.
- **The fixed step** (`alignStage`): never align from the absolute clocks alone, and never leave the step resized past the plan's first frame.
- **The random streams**: the plan and shared seeds never coincide; a newly found hit method on a `Block` or `Doodad` type goes on `HitMethods`, and a behaviour alive before the plan that draws for objects other code creates goes on `SharedServices`.
- **The resident** (`ResidentSlot`, `HarmonyId`) installs every recorder patch in `Run()`, before `PhaseClock.Start` and with no `yield` added before it.
  - Its statics outlive its run: reset a new per-run static in `Main()`.
  - Stamp `SourceHash` in `recorderSource()` from the whole assembled text, before the rename.
  - The recorder's transpilers take `Priority.Last`; the sweep's `PhaseClock.Patch` keeps the default.
- **The tie-break** (`TieBreak`, `tie-break.cs`), in the recorder's render, moves tied renderers along the camera axis by `TieStep` per rank and puts them back before the readback. Never rank from instance ids or enable order, never rank a renderer above one whose depth it does not overlap, never change the relative depth of two opaque-queue renderers with different run-time materials that overlap at one depth and were both made before the plan or both during it, never move a see-through renderer (`SeeThroughTint`), and keep `TieStep` at two 24-bit depth steps, never more.
