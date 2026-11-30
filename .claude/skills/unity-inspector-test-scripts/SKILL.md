---
name: unity-inspector-test-scripts
description: Procedure for writing and debugging the JSON test scripts that the unity-inspector-mcp server's run_test_script tool runs against Broforce through the Unity Inspector Mod. Use when writing, editing or reviewing a test script in scripts/tests/, when deciding whether to script a sequence of game tool calls instead of making them by hand, when checking a mod change in the game with a scenario script, and when a run_test_script run fails, hangs on an until step, leaves the game changed, or its results, report or logs need reading. Applies even when the user doesn't name the skill.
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
4. In a script that loads levels, poll after the restore steps until any load in progress has settled — the scene unchanged for 4 s, not `LoadingScreen`, and in a level, the level built and not moving on, as the third step of `scripts/tests/game-states.json` does — and only then record the level the run started in.
5. Wait for game state by polling with `until`, never with `wait`:
   - A `go_to_level` or `restart_level` step replies once a slot's bro is alive; the next step needs nothing in between. When a bro's once-only intro holds the game instead, the reply carries `cutscene: "CutscenePause"` and a `warning`. Poll an `execute_code` step with `until` for `Time.time` past the active `SkippableCutsceneControl`'s `startTime + delayBeforeSkippable`, then add a `simulate_input` `start` step and poll `game_state` with `until` for `"pauseState": "UnPaused"` and a live bro, as `scripts/tests/levels.json` does. On a level where the bro spawns straight in, the intro starts just after the reply, so the reply carries no `cutscene`. A script loading one with a bro whose intro hasn't played polls `game_state` with `until` for `"pauseState": "CutscenePause"` first, then skips it the same way.
   - After any other load whose next steps need a level or a bro — a load started from `execute_code`, menu input — add:
     ```json
     { "command": "game_state", "until": { "timeout": 60, "interval": 1 }, "expect": { "contains": ["\"state\": \"alive\""] } }
     ```
   - Before each menu press, poll an `execute_code` step with `until` for the menu to take it, as `scripts/tests/game-states.json` does: the pressed menu's `MenuActive` true and, in a `Menu` subclass that runs `Menu.RunInput`, `Time.time - Menu.LastInputTime` at least 0.2 before a direction and 0.05 before an accept or decline. `SaveSlotsMenu` and `OnlineOrOfflineMenu` don't run it: poll only their open flags, and `OnlineOrOfflineMenu`'s `canInput` and `onlineAvalable` before a direction.
   - Make every `until` timeout at least 10 s, enough for the first load after a launch.
   - Use `wait` only after a step whose effect no command can read back.
6. Give every step that can fail an `expect`. Without one a step fails only when its command throws or returns `success: false`, so an `execute_code` step whose returned text reports a failure still passes: return a fixed word on success and `expect` it with `contains`; in an `until` step, make every other return lack at least one `contains` string. A step that should fail gets `"success": false` and a `contains` naming the error. `contains` matches the result pretty-printed as the tool returns it, a space after each key's colon.
7. Repeat in `cleanup` every restore the steps make: settings, speed, pause, spawned objects, loaded scripts (`unload_script`, its `path` the `execute_script` step's `path` or an inline script's `name`), the run's records, and in a script that changes level, a reload of the level it started in. End `steps` with that same reload.
8. Set `continueOnFailure: true` only when the steps are independent checks and every failure should be listed.

## Recording a clip pair

Use when a change to a bro, an ability or a movement is shown as a before and after video. The `record` key's fields are in the README's "Recording a Clip".

1. Put everything the clip shows in the plan of the `simulate_input` step carrying `record`, a `sequence` or `tracks`: later steps run after the recording. Run every setup command as an earlier step of the same script, not in a separate call.
2. Take every recording of a build in one launch, each take's script naming its bro with `swap_bro` `nextSpawn` before the level load. Launch fresh only for a new build of a mod. Record both takes of a pair on the same machine.
3. Seed the level load: an `execute_code` step with `// #include LevelSeed` declares the class, and the step before the `go_to_level` that loads the level runs `LevelSeed.Set(n);`, the same `n` in both takes. Load with `go_to_level`, not `restart_level`.
4. Set `backdrop: "#404040"` when a bro is judged. Set `follow: false` when the clip must show displacement, such as a dash or a teleport, since a box following the bro on a plain backdrop shows a bro standing still.
5. Call `run_test_script` once per build or setup with the same script and the same `record`, `clip` naming `<id>-before.mp4` for the first and `<id>-after.mp4` for the second, in a folder that exists.
6. Read each reply's `clip`: the two `levelSeed`s must be equal, else fix step 3's seeding in both scripts and rerun both clips; `offscreenFrames` counts frames where the box ran past the screen's edge and `noCharacterFrames` frames where the player had no character; nothing counts the bro leaving the box, which a `follow: false` clip's sidecar `broX`/`broY` against the box show. Fix the `box` or `offset` and rerun both clips when frames are flagged.

## Reading a run

1. A script with a bad key, param, placeholder or arg runs nothing, and the reply's error names the problem: fix the script and rerun.
2. With `passed: false`, find the step in `results` or `cleanup` whose `passed` is false. Its `preview` is the start of its unmet expectations or its error; with `continueOnFailure`, `failures` lists every failed step. A `report` holding `"passed": false` fails the run too; a scenario report's `checks` entry with `passed: false` says why in its `detail`.
3. When the preview is `truncated` or the reply has `omitted`, read the step's full record in `resultsFile`. An `until` step's record carries `attempts`, and its result is the last attempt's.
4. Read `logs` for the errors, warnings and floods the game and the mods wrote during the run, by source. `cleanupSkipped` means the game is gone: read `crashLog` when present, relaunch with `launch_game`, and rerun.
5. When the reply adds a notice that the server's code changed on disk after it started, the server is older than its checkout and may refuse what the README allows: run `restart_server`, then rerun.
6. When the cause is still unclear, make the steps up to the failing one as tool calls by hand and inspect the state (`game_state`, `inspect_player`, `inspect_component`) before making the failing call. What a command does inside the game is in the [Unity Inspector Mod's source](https://github.com/alexneargarder/BroforceMods/tree/master/Unity%20Inspector%20Mod).
