---
name: unity-inspector-test-scripts
description: Procedure for writing and debugging the JSON test scripts that the unity-inspector-mcp server's run_test_script tool runs against Broforce through the Unity Inspector Mod. Use when writing, editing or reviewing a test script in scripts/tests/, a check file that runs scripts on named builds, or any other driver of the inspector's tools or game.js; when deciding whether to script a sequence of game tool calls instead of making them by hand, when checking a mod change in the game with a scenario script, and when a run_test_script run fails, hangs on an until step, leaves the game changed, or its results, report or logs need reading. Applies even when the user doesn't name the skill.
---

# Unity Inspector test scripts

Read the script format and every field in [scripts/README.md](https://github.com/alexneargarder/unity-inspector-mcp/blob/master/scripts/README.md) before writing a script. Paths below are relative to the server checkout.

## Choosing to script

1. Run `list_test_scripts` and, for a mod change, read the README's "Scenarios for a Mod Change" table. When an existing script covers the case, run it with its `args` and go to Reading a run.
2. Write a script when the same game-side tool calls will run more than once, when a step must wait on game state, or when the game must be restored however the run ends. Otherwise call the tools by hand.
3. Save it in `scripts/tests/`, where `run_test_script` finds it by bare name; a script kept anywhere else runs by absolute path. An `execute_script` step names a library script in `scripts/csharp/` by name, or any C# file by absolute path.

## Writing a script

1. Open with steps that undo whatever an earlier failed run of this script left changed — a pause, the game speed, a joined player, a mod setting, a loaded script — each a no-op when nothing is left.
2. Give the first press `until` with an `expect`, so a run started on the loading screen waits the load out.
3. Take any record of what the run found (a value its last steps compare against or restore) on every run, never only when absent.
4. In a script that loads levels, poll after the restore steps until any load in progress has settled, as the `settled in` step of `scripts/tests/game-states.json` does, and only then record the level the run started in.
5. Wait for game state by polling, never with a fixed wait: `until` in a script, a loop reading the state back through a tool in any other driver:
   - A `go_to_level` or `restart_level` step replies once a slot's bro is alive; the next step needs nothing in between. When a bro's once-only intro holds the game instead, the reply carries `cutscene: "CutscenePause"` and a `warning`. Poll an `execute_code` step with `until` for `Time.time` past the active `SkippableCutsceneControl`'s `startTime + delayBeforeSkippable`, then add a `simulate_input` `start` step and poll `game_state` with `until` for `"pauseState": "UnPaused"` and a live bro, as `scripts/tests/levels.json` does. On a level where the bro spawns straight in, the intro starts just after the reply, so the reply carries no `cutscene`. A script loading one with a bro whose intro hasn't played polls `game_state` with `until` for `"pauseState": "CutscenePause"` first, then skips it the same way.
   - After any other load whose next steps need a level or a bro — a load started from `execute_code`, menu input — add:
     ```json
     { "command": "game_state", "until": { "timeout": 60, "interval": 1 }, "expect": { "contains": ["\"state\": \"alive\""] } }
     ```
   - Before each menu press, poll an `execute_code` step with `until` for the menu to take it, as `scripts/tests/game-states.json` does: the pressed menu's `MenuActive` true and, in a `Menu` subclass that runs `Menu.RunInput`, `Time.time - Menu.LastInputTime` at least 0.2 before a direction and 0.05 before an accept or decline. `SaveSlotsMenu` and `OnlineOrOfflineMenu` don't run it: poll only their open flags, and `OnlineOrOfflineMenu`'s `canInput` and `onlineAvalable` before a direction.
   - Make every poll's timeout at least 10 s.
   - Use a fixed wait only after a step whose effect no command can read back.
6. Give every step that can fail an `expect`. Without one a step fails only when its command throws or returns `success: false`, so an `execute_code` step whose returned text reports a failure still passes: return a fixed word on success and `expect` it with `contains`; in an `until` step, make every other return lack at least one `contains` string. A step that should fail gets `"success": false` and a `contains` naming the error. `contains` matches the result pretty-printed as the tool returns it, a space after each key's colon.
7. Repeat in `cleanup` every restore the steps make: settings, speed, pause, spawned objects, loaded scripts (`unload_script`, its `path` the `execute_script` step's `path` or an inline script's `name`), the run's records, and in a script that changes level, a reload of the level it started in. End `steps` with that same reload. Give every cleanup `unload_script` step `expect: {"notContains": ["Unload() failed", "Unload() was stopped", "\"mainThreadAnswered\": false"]}`.
8. Set `continueOnFailure: true` only when the steps are independent checks and every failure should be listed.

## Writing a check

Use to run test scripts on more than one build, and to show a change to a bro, an ability or a movement as a before and after clip pair. Read `docs/checks.md` before writing one.

### Writing the plays

1. Put each play's `swap_bro {nextSpawn: true}` after its settle step; never pick through Swap Bros Mod's selection grid.
2. Seed the level load: an `execute_code` step with `// #include LevelSeed` declares the class, and the step before the `go_to_level` that loads the level runs `LevelSeed.Set(n);`, the same `n` on every side and take. Load with `go_to_level`, not `restart_level`.
3. Set `backdrop: "#404040"` on a record whose bro is judged, and each still's `crop` and `scale` to the geometry the review publishes.
4. The runner holds a play whose script has a `record` step, a `waitFor` step or a plan with `cond` or `until`; set `hold: true` in any other play's script whose `wait` and `until` steps must count frames.
5. Compare held takes by frames, never wall time. Time anything inside a held take by frames or `Time.deltaTime`, never `Time.unscaledDeltaTime`, `Time.unscaledTime`, `Time.realtimeSinceStartup` or an absolute `Time.time`.

### Declared reads

1. Trial each new declaration in a `read` step before using it elsewhere.
2. Read a value a virtual method decides with a `Name()` segment calling that method, not the fields it reads.
3. Key a dictionary by file path with a suffix key, `[*"<folder>/<file>"]`, from a folder every machine shares, never the full path.
4. Give a `read` step `"threw": 0` in its `expect`'s `contains` unless a read is meant to throw.
5. In a record, give `find:` a game or mod type, not an engine one; `caller: true` only on an entry whose caller the check reads.

### Acting on a condition

1. In a held play, wait with a `waitFor` step wherever a state marks the moment, not a fixed `wait` or an `until` poll.
2. `cond: "ready"` holds more than 139 frames after a release or a respawn's appearance: size `within` above that. To act on the bro's first possible frame, wait on `bro.enabled == true` after a load or `bro.health > 0` after a death.
3. Wait for the bro at rest with `cond: "rest"`, never your own test of `xI` or `actionState`.
4. When the moment is one member passing another, give the leaf's `value` as a member `{of, path}`, never a value saved before the step.
5. When a hold or a pause inside one plan ends on a state, give that plan step a `cond`, or the plan an `until`; never split the plan around `waitFor` steps or press from C#.
   - Set `else: "go"` only on a step whose cap running out is a normal outcome of the play, or one the play's `expect` judges.
   - Repeat an action until a state as enough copies of its steps under a plan `until` on that state.

### Comparisons and expected results

1. Give each side pair the check judges a `compare` entry with `expected`: `differ` when the change must alter what the play shows, `match` when it must not.
2. Start every allowance at zero, and widen one only for a difference the check's claim does not cover, never on an output meant to differ. A repeat pair that differs, or a pair failing `expected-difference-missing`, is a problem of the play or the claim: fix that, not the allowance.
3. Judge a color change by a still.
4. Judge a per-frame or per-call reading with `expect`, never with a C# probe.

### Running and reading a check

1. Run `node game.js check <check file> --out <new folder> --build head.<role>=<rev> --build base.<role>=<rev>`, the folder under the check set's `results/`.
2. Read `summary.json`'s `status`, each play's status and `recoveries`. For a take not complete, read its try's `play.json` and `results.json` as Reading a run directs.
3. Read each clip's `clips` entry in its try's `results.json`. When the sides' `levelSeed`s differ, fix step 2 of Writing the plays and rerun. `offscreenFrames` counts frames where the box ran past the screen's edge and `noCharacterFrames` frames where the player had no character; nothing counts the bro leaving the box, which a `follow: false` clip's sidecar `broX`/`broY` against the box show. When `offscreenFrames` is above 0 or the bro leaves the box, fix the `box` or `offset` and rerun; when `noCharacterFrames` is above 0 and the play means the bro to be there, start the record once he exists (`waitFor` on `bro.enabled == true`).
4. On a run its accounting failed, find the entries and Issues with `new: true` in each `launches/<n>/accounting.json`. Write a known line with `match` anchored `^…$` and matching only that message, `frame` anchored on every exception, and `why` naming a script's step by what it does, never by its number. Put a line the check's own steps cause on purpose in a file the check names in `knownLines`; `scripts/checks/known-lines.json` holds only lines any check can meet, a line without `frame` only for a message the game logs by itself.

## Reading a run

1. A script with a bad key, param, placeholder or arg runs nothing, and the reply's error names the problem: fix the script and rerun.
2. With `passed: false`, find the step in `results` or `cleanup` whose `passed` is false. Its `preview` is the start of its unmet expectations or its error; with `continueOnFailure`, `failures` lists every failed step. A `report` holding `"passed": false` fails the run too; a scenario report's `checks` entry with `passed: false` says why in its `detail`.
3. When the preview is `truncated` or the reply has `omitted`, read the step's full record in `resultsFile`. An `until` step's record carries `attempts`, and its result is the last attempt's.
4. Read `logs` for the errors, warnings and floods the game and the mods wrote during the run, by source. `cleanupSkipped` means the game is gone: read `crashLog` when present, relaunch with `launch_game`, and rerun.
5. When the reply adds a notice that the server's code changed on disk after it started, the server is older than its checkout and may refuse what the README allows: run `restart_server`, then rerun.
6. When the cause is still unclear, make the steps up to the failing one as tool calls by hand and inspect the state (`game_state`, `inspect_player`, `inspect_component`) before making the failing call. What a command does inside the game is in the [Unity Inspector Mod's source](https://github.com/alexneargarder/BroforceMods/tree/master/Unity%20Inspector%20Mod).
