# lib/animation-capture

## State lists

`base-states.json` holds the animations `TestVanDammeAnim` and `BroBase` share, each gated to the bros that reach it in play; a shared one the game never plays for a player's bro goes in `unplayed-states.json`, layered after the base. A per-bro list (`drunken-broster.json` is the worked example) carries only its own states, those a bro reaches through its own code included, plus any base entry it must restate.

Layers merge by name, later winning: a same-name entry replaces the earlier one whole, in its position, so restate a whole entry, never a patch over the base one. Restate a base entry whenever the bro overrides its dispatch: `special_new` on a bro whose `AnimateSpecial` steps `usingSpecialFrame` instead of `frame` needs its own entry, or the base one drives a field the animation never reads.

**Class layers** are `states/classes/<ClassName>.json`, in the layer format, `<ClassName>` a game class's `Type.Name`, correcting the shared lists for classes whose own code writes other cells. A sweep applies, unasked, every class layer whose class is the swept bro's class or one of its base classes, base-most first. A class layer entry replaces only a same-name entry from `base-states.json` or `unplayed-states.json`, whole and in place: never one from a layer the caller named, and never adds a state.

A file is a bare array of entries or an object with a `states` array; its other keys are documentation.

```json
{
  "name": "running",
  "requires": { "useNewFrames": true },
  "setup": { "actionState": "Running", "ducking": false, "dashing": false, "health": 3, "gunFrame": 0 },
  "step": { "field": "frame", "values": [0, 1, 2, 3, 4, 5, 6, 7] },
  "expect": { "sheet": "main", "row": 2, "cols": [0, 7] },
  "note": "ChangeFrame's Running arm -> AnimateRunning; ..."
}
```

- **`setup`** — fields pinned on the character to steer `ChangeFrame` to this animation: booleans, numbers, or an enum member name as a string. Names resolve against the character and its base classes, retried with a leading underscore (`frame` resolves to `_frame`). The whole bro is restored when the state ends, so name a field only to pin it. A pin of a field the bro's prefab sets and play leaves alone (`canAirdash`) needs a `requires` of the same value; a pin that changes no cell needs none. A state whose gun write `ChangeFrame` gates on `gunFrame <= 0` pins `gunFrame: 0`.
- **`before`** / **`after`** — parameterless instance methods called on the character, for states reachable only by having it swap an object reference for itself (`running_holding_item` in `drunken-broster.json`). `before` runs once after `setup`, before the first step; `after` when the state ends, after the bro is restored and on error teardown, and the bro is restored again after it. `after` also undoes what real side effects left outside the bro, which the restore never covers (lists he holds, statics), as `special_new` in `drunken-broster.json` calls `BecomeSober` for `DrunkenCameraManager`'s static list.
- **`insert_before`** — on a layer entry, place the new state ahead of the named one, which must already be in the merged list; otherwise new entries append. Ignored when the entry restates a state already present.
- **`step`** — `field` (default `frame`) and the `values` to drive it through; countdown-driven animations name their own counter (`rollingFrames`, `flexSpecialFrame`, `gunFrame`, …). `setup` is re-applied before each value.
- **`step.call`**, **`step.before`**, **`step.after`** — methods called on every step right after `ChangeFrame` in the same frame, as the game's `Update` runs `RunGun`; `step.before` pins fields just ahead of the calls and `step.after` just after, all restored with `setup`. A call is a parameterless instance method or, on a state provided a zipline, one taking it (`AttachToZipline`). This draws cells written outside `ChangeFrame`: a firing state pins `gunFrame` one above the cell and `gunCounter: 0.06` (over every hero `RunGun`'s threshold on those frames, the highest `BroveHeart`'s strict 0.05), calls `RunGun`, then puts `gunCounter` back to 0 so the bro's own `Update` does not step the gun again.
- **`provide`** — `ladder` or `zipline`, an object the level would supply, present for the state's length.
- **`expect`** — the cells the animation should address: `row`, and either an inclusive `cols` range walked one column per step in the order given (`[3, 0]` walks 3, 2, 1, 0) and as long as `step.values`, or `col`, held on every step. Take a new state's values off a capture run rather than deriving them. Only `row` and `col` are compared, so the right cells of a different texture still pass; read `texture`, `texId` and `texW`/`texH` in `capture.json` when a sheet swap is the point. A cell recorded `written: "carried"`, left over from an earlier step, never satisfies an expectation.
- **`expectGun`** — the same over the gun overlay; a state stating both matches only when both walks do.
- **`offset`** — inside `expect` or `expectGun`, `{ "row": "<path>", "col": "<path>" }`, either key alone, for cells the bro's own fields place: the expected row is `row` plus the row path's value, and every expected column plus the col path's value. A path names an `int` field of the swept bro, resolved as `setup` names resolve, or `<field>.x` / `<field>.y` of a `Vector2Int` field (`dancingFramesSheetPosition.y`), read once per sweep at readiness.
- **`requires`** — fields that must hold on the live character (`useNewFrames`, `canAirdash`), each a value or a list of values any of which matches (`"meleeType": ["Punch", "JetpackPunch"]`); otherwise the state is skipped, not errored.
- **`classes`**, **`exceptClasses`**, **`alwaysClasses`** — lists of class names; the bro is of a class when his type or a base type has that simple name, so `NebroM` is a `Nebro`. `classes` limits the state to those classes, checked along with `requires`; `exceptClasses` skips it for them; `alwaysClasses` sweeps it for them even when `classes` or `requires` fails, though `exceptClasses` still skips it.
- **`knownMismatch`** — reason a one-shot that clears its own flag on its last frame addresses less than its span. It excuses only the last step, and is ignored when `expectGun` failed or on a single-column span.
- **`lethal`** — `true`, with a non-empty `lethalReason`, when entering the state reads as a death: a BroMaker hero runs its own `OnDeath` when it sees `actionState` Dead. Pinning `actionState: Dead` with `health: 0` calls neither `Death()` nor `ReduceLives()`.
- **`needsSideEffects`** — reason string, for a state whose frames only show when its calls run for real. Swept only with `allowSideEffects`, and with `includeLethal` too when also `lethal`.
- **`unsupported`** — reason, in place of `setup`/`step`, for an animation needing a reference only the world can supply or a path `ChangeFrame` never reaches. Keep such entries so the report shows the hole.
- **`note`** — where the dispatch and cell arithmetic live in the decompiled source, and known limitations. Cite code by member, never by line; unqualified members are `TestVanDammeAnim`'s.

## The capture script

- **The slot**: an unload clears the sweep's `AppDomain` slot only while it still holds the sweep's own entry.
- **Rendering**: never `ReadPixels` off the backbuffer.
- **The restore**: restoring a cell is no write, so an untouched cell still reads `carried`.
- **The retire pass**, one frame after each state, deactivates what it retires, never destroys it, and keeps units, cameras, reaction bubbles and the sweep's own object. `FreshPool.Release` runs after it, before the next state.
- **Random draws**: each state's `before` calls and each step start `UnityEngine.Random` and `NonDeterministicRandom` from a seed the state's name and step index fix; anything a step calls goes after that seed. The game's own state of both goes back, and every seeded particle system gets its own seed setting back, when the clock is released, on every path.
- **The held clock**: reset any clock game code sets every `Update` and `LateUpdate`. Put back a recorded float or vector field or transform that goes non-finite, except one non-finite at sweep start, the bro's own sentinel.
- **The invulnerability flash**: end every flash in `Begin()` before `SnapshotBro()`.
- **Scene change**: a level load or restart mid-sweep errors that state and every later one and skips the retire, leak and level passes.
