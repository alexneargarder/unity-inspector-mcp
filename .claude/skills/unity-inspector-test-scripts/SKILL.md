---
name: unity-inspector-test-scripts
description: Procedure for writing and debugging the JSON test scripts that the unity-inspector-mcp server's run_test_script tool runs against Broforce through the Unity Inspector Mod. Use when writing, editing or reviewing a test script in scripts/tests/, a check file that runs scripts on named builds, or any other driver of the inspector's tools or game.js; when deciding whether to script a sequence of game tool calls instead of making them by hand, when checking a mod change in the game with a scenario script, and when a run_test_script run fails, hangs on an until step, leaves the game changed, or its results, report or logs need reading. Applies even when the user doesn't name the skill.
---

# Unity Inspector test scripts

Read the script format and every field in [scripts/README.md](https://github.com/alexneargarder/unity-inspector-mcp/blob/master/scripts/README.md) before writing a script, and the server checkout's root `AGENTS.md` › C# scripts before writing C# in a step. Take a tool's arguments and reply from its description (`node game.js tools <id> <tool>` against a running `game.js serve`), not its source. Paths below are relative to the server checkout.

## Choosing to script

1. Run `list_test_scripts` and, for a mod change, read the README's "Scenarios for a Mod Change" table. When an existing script covers the case, run it and go to Reading a run.
2. Write a script when the same game-side tool calls will run more than once, when a step must wait on game state, or when the game must be restored however the run ends. Otherwise call the tools by hand.
3. Save it in `scripts/tests/`.

## Writing a script

1. Open with steps that undo whatever an earlier failed run of this script left changed, each a no-op when nothing is left.
2. Give the first press `until` with an `expect`, so a run started on the loading screen waits the load out.
3. Take any record of what the run found (a value its last steps compare against or restore) on every run, never only when absent.
4. In a script that loads levels, poll after the restore steps until any load in progress has settled, as the `settled in` step of `scripts/tests/game-states.json` does, and only then record the level the run started in.
5. Wait for game state by polling, never with a fixed wait: `until` in a script, a loop reading the state back through a tool in any other driver:
   - Compare a float the game or a mod stores from `Time.time`, in a field or a collection field's item, alone or plus or minus another value, with `LevelSeed.LevelTime()`, never `Time.time`. Declare `LevelSeed` before the first such poll with an `execute_code` step whose code is `// #include LevelSeed`.
   - After a `go_to_level` or `restart_level` step the next step needs no wait, unless a bro's once-only intro holds the game, the reply carrying `cutscene: "CutscenePause"`. Poll an `execute_code` step with `until` for `LevelSeed.LevelTime()` past the active `SkippableCutsceneControl`'s `startTime + delayBeforeSkippable`, then add a `simulate_input` `start` step and poll `game_state` with `until` for `"pauseState": "UnPaused"` and a live bro, as `scripts/tests/levels.json` does. On a level where the bro spawns straight in, the intro starts after the reply: when the bro's intro hasn't played, poll `game_state` with `until` for `"pauseState": "CutscenePause"` first, then skip it the same way.
   - After any other load whose next steps need a level or a bro — a load started from `execute_code`, menu input — add:
     ```json
     { "command": "game_state", "until": { "timeout": 60, "interval": 1 }, "expect": { "contains": ["\"state\": \"alive\""] } }
     ```
   - Before each menu press, poll an `execute_code` step with `until` for the menu to take it, as `scripts/tests/game-states.json` does: the pressed menu's `MenuActive` true and, in a `Menu` subclass that runs `Menu.RunInput`, `LevelSeed.LevelTime() - Menu.LastInputTime` at least 0.2 before a direction and 0.05 before an accept or decline. `SaveSlotsMenu` and `OnlineOrOfflineMenu` don't run it: poll only their open flags, and `OnlineOrOfflineMenu`'s `canInput` and `onlineAvalable` before a direction.
   - Open a pause for player 0 with `start`; its `down` and `fire` work whichever controller player 0 is on. Press a menu the keyboard owns, a pause `escape` opened included, only with a keyboard player's directions, `fire` and `special`.
   - Make every poll's timeout at least 10 s.
   - Use a fixed wait only after a step whose effect no command can read back.
6. Give every step that can fail an `expect`. In an `execute_code` step, return a fixed word on success and `expect` it with `contains`; in an `until` step, make every other return lack at least one `contains` string. A step that should fail gets `"success": false` and a `contains` naming the error. `contains` matches the result as pretty-printed JSON, a space after each key's colon, an `execute_code` result holding JSON text included, not the compact JSON a direct tool call returns.
7. Repeat in `cleanup` every restore the steps make, the run's records included, and in a script that changes level, a reload of the level it started in. End `steps` with that same reload. Give every cleanup `unload_script` step `expect: {"notContains": ["Unload() failed", "Unload() was stopped", "\"mainThreadAnswered\": false"]}`.
8. Set `continueOnFailure: true` only when the steps are independent checks and every failure should be listed.

## Writing a check

Use to run test scripts on more than one build, and to show a change to a bro, an ability or a movement as a before and after clip pair. Read `docs/checks.md` before writing one.

### Writing the plays

1. Put each play's `swap_bro {nextSpawn: true}` after its settle step; never pick through Swap Bros Mod's selection grid.
2. Seed the level load: an `execute_code` step with `// #include LevelSeed` declares the class, and the step before the `go_to_level` that loads the level runs `LevelSeed.Set(n);`, the same `n` on every side and take. Load with `go_to_level`, not `restart_level`. Undo none of the seeding in `cleanup`.
3. Set `backdrop: "#404040"` on a record whose bro is judged, and each still's `crop` and `scale` to the geometry the review publishes.
4. The runner holds a play whose script has a `record` step, a `waitFor` step or a plan with `cond` or `until`; set `hold: true` in any other play's script whose `wait` and `until` steps must count frames.
5. Compare held takes by frames, never wall time. Time anything inside a held take by frames or `Time.deltaTime`, never `Time.unscaledDeltaTime`, `Time.unscaledTime`, `Time.realtimeSinceStartup` or an absolute `Time.time`. Compare a stored `Time.time` with `LevelSeed.LevelTime()`, as step 5 of Writing a script says.

### Declared reads

1. Trial each new declaration in a `read` step before using it elsewhere.
2. Read a value a virtual method decides with a `Name()` segment calling that method, not the fields it reads.
3. Key a dictionary by file path with a suffix key, `[*"<folder>/<file>"]`, from a folder every machine shares, never the full path.
4. Give a `read` step `"threw": 0` in its `expect`'s `contains` unless a read is meant to throw.
5. In a record, give `find:` a game or mod type, not an engine one; `caller: true` only on an entry whose caller the check reads.

### Acting on a condition

1. In a held play, wait with a `waitFor` step wherever a state marks the moment, not a fixed `wait` or an `until` poll.
2. Size a `cond: "ready"` wait's `within` above 139 frames. To act on the bro's first possible frame, wait on `bro.enabled == true` after a load or `bro.health > 0` after a death.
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

1. Run `node game.js check <check file> --out <new folder> --build head.<role>=<rev> --build base.<role>=<rev>`, the folder under the check set's `results/`, first with `--only <check>/<play>` for each new play, then for the whole check once each play is complete and its items hold.
2. Read `summary.json`'s `status`, each play's status and `recoveries`. For a take not complete, read its try's `play.json` and `results.json` as Reading a run directs.
3. Read each clip's `clips` entry in its try's `results.json`. When the sides' `levelSeed`s differ, fix step 2 of Writing the plays and rerun. When `offscreenFrames` is above 0, or a `follow: false` clip's sidecar `broX`/`broY` leave the box, fix the `box` or `offset` and rerun; when `noCharacterFrames` is above 0 and the play means the bro to be there, start the record once he exists (`waitFor` on `bro.enabled == true`).
4. On a run its accounting failed, find the entries and Issues with `new: true` in each `launches/<n>/accounting.json`. Write a known line with `match` anchored `^…$` and matching only that message, on every exception `frame` anchored or, on one the game throws with no mod frame in its stack, `stack` anchored at both ends on that chain of game frames, a stretch of game frames written `(?: < (?&game-frame))*`, never a copy of that pattern, and `why` naming a script's step by what it does, never by its number. Put a line the check's own steps cause on purpose in a file the check names in `knownLines`; `scripts/checks/known-lines.json` holds only lines any check can meet, a line without `frame` or `stack` only for a message the game logs by itself.

## Reading a run

1. With `passed: false`, `results` and `cleanup` list the failed steps; when both are empty, a `report` holding `"passed": false` failed the run.
2. Read `logs`. `cleanupSkipped` means the game is gone: read `crashLog` when present, relaunch with `launch_game`, and rerun.
3. When the cause is still unclear, make the steps up to the failing one as tool calls by hand and inspect the state before making the failing call. What a command does inside the game is in the [Unity Inspector Mod's source](https://github.com/alexneargarder/BroforceMods/tree/master/Unity%20Inspector%20Mod).
