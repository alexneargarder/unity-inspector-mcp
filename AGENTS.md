# Unity Inspector MCP Server

Node.js MCP server bridging an MCP client to the Unity Inspector Mod, the C# mod inside Broforce, a project in [BroforceMods](https://github.com/alexneargarder/BroforceMods) built and installed separately.

**Test**: `npm test`. A change to `index.js` or `lib/` adds a server test for every input class it introduces. Before a tool change's PR, follow `.claude/rules/testing.md`.

After editing `index.js` or anything under `lib/`, call `restart_server` instead of reconnecting the client; after editing `wrapper.js`, reconnect the client (`/mcp` in Claude Code).

## Architecture

```
MCP client --stdio/MCP--> wrapper.js --stdio--> index.js --TCP:9999--> Unity Inspector Mod (C#) --> Unity Game
```

- `wrapper.js` is a hot-reload proxy that injects `restart_server`, started by the MCP client or, with `--own-instance`, by `game.js serve`, the command-line client.
- **stdio carries the MCP protocol** — NEVER let a child process write to stdout.

### Adding a New MCP Tool

1. Tool definition (schema + description): declare every argument the `case` reads in `inputSchema.properties`, with the `type` the mod reads it as (`integer` for an int); `handleToolCall()` refuses an undeclared key and checks each value against its `type`.
2. A `case` in the `handleToolCall()` switch.
3. Game access: `result = await unityClient.sendCommand("method_name", params)`; a flag that picks a different mod command goes in `toolCommand()`, which `run_test_script`'s steps also go through. Node-only work (file ops, process management) sends nothing.
4. A matching handler in the Unity Inspector Mod's message handler, reading numbers and booleans through its `ReadInt`, `ReadLong`, `ReadFloat` and `ReadBool`.

## Docs and tool descriptions

- **The README is not a manual**: one line or one short paragraph per entry. Anything needing more depth goes in `docs/` (user-facing, linked from the README in one line) or the `AGENTS.md` and `.claude/rules/` files (agent-facing); decide which before adding more than a sentence to the README.
- **The tool list is sent on every session start.** A description says what the tool does and what each argument means, in a few sentences; edge cases go in the `AGENTS.md` files, the rules files or `docs/`. A description over about 600 characters needs a reason; `test/tool-list.test.js` caps each tool's JSON at 2,020 characters and the list at 18,500. Prefer a library script under `scripts/csharp/` to a new tool for a one-off procedure.
- Repo docs (`AGENTS.md` files, READMEs, tool descriptions) state the current contract only: no other project's defects, transitional caveats or fixes in progress.
- **The `AGENTS.md` and `.claude/rules/` files hold only what an agent changing the code would otherwise get wrong**: rules a change must follow, behavior and budgets it must keep, and runtime gotchas the code can't show; never how the code works step by step, why it is built that way, or what the code or another doc already states.

## Code style

- Comment only a genuinely complex algorithm or an engine or runtime gotcha the code can't show: at most two lines, at the point of use, never wrapped to a column width. No labels, rationale, ordering or coupling notes, contracts, restatements, deletions or history; keep existing label comments.
- No doc blocks (JSDoc or XML `///`) on files, functions, classes or fields.

## Commits

- A commit is one subject line with no body: an imperative verb first, naming at most its two largest changes, with no trailing period and no version number except in a `Release vX.Y.Z` commit.

## C# scripts

**Tools:** `execute_script` (`compileOnly` compiles without running), `list_scripts`, `unload_script`.

Write one-off scripts to the system temp directory. A reusable utility can go in the committed library at `scripts/csharp/`, which requires this header:
```
// #name Script Name
// #description What it does
// #tags tag1, tag2
// #args paramName: Description
```

**`ScriptContext` API**, available in `Main()` and `Unload()`:
- `ScriptContext.Harmony` — isolated Harmony instance, auto-unpatched on unload
- `ScriptContext.Logger(string msg)` — `Action<string>`, logs as `[Script:name]`
- `ScriptContext.GameObjects` — `List<GameObject>`, auto-destroyed on unload
- `ScriptContext.Args` — `Dictionary<string, string>` of passed arguments
- `ScriptContext.GetArg(key, defaultValue)` — safe getter

**Lifecycle:** `public static void Main()` (entry point) and `public static void Unload()` (cleanup), both optional.
- Re-running a loaded script restarts it: `Unload()`, the Harmony unpatch and the tracked-GameObject destroy run first, then `Main()`. `Main()` need not be idempotent; `Unload()` must fully undo `Main()`.
- `ScriptContext.Logger` is never null but carries the `[Script:name]` prefix only while `Main()` or `Unload()` runs; a script logging later (e.g. from `Update()`) captures it into a field in `Main()`.
- `ScriptContext.Args` in `Unload()` holds the args of the run being unloaded.
- Log through `ScriptContext.Logger`, never `UnityEngine.Debug.Log`: its output never reaches the Unity Mod Manager log.

**Auto-imported namespaces** (`execute_script` and `execute_code`): those `execute_code`'s description lists, with `Object` aliased to `UnityEngine.Object`.

**Constraints:**
- .NET 3.5: no `GetValueOrDefault`, no `async`/`await`. LINQ works. `string.Join` on a `List<string>` or `IEnumerable<string>` fails with CS1502: call `.ToArray()` first.
- No local functions (use a delegate local) and no `@$"` strings (use `$@"`).
- Every loaded assembly is referenced, and a type outside the auto-imported namespaces needs a `using` or its full name: the game's namespaced types (`Utility.SceneLoader`, `World.Generation.MapGenV4.ProcGenGameMode`, `TFBGames.Systems.GameSystems`), every mod's (`RocketLib`, `BroMakerLib`, `Utility_Mod`, …) and `UnityModManagerNet`'s.
- Private and internal members and types of every assembly are reachable by name; a bare `Main` is this mod's own, so another mod's `Main` takes its full name or an alias.
- A public type wins over another assembly's internal type of the same name: `System.Tuple` is `mcs`'s, not `0Harmony`'s, and with `using Rewired;` a bare `Consts` is `Rewired.Consts`, not the internal global `Consts`.
- The game's global `Math` class shadows `System.Math`, so `Math.Min` fails with CS0117: use `System.Math` or `Mathf`.
- Unity 2017.4: no `GameObject.TryGetComponent`, `Object.FindAnyObjectByType`/`FindObjectsByType` or `Random.onUnitCircle`; use `GetComponent` plus a null check, the `FindObjectOfType`/`FindObjectsOfType` family and `Random.insideUnitCircle`.
- 3D physics: `Physics`, `Collider`, `RaycastHit`, `BoxCollider`. `Physics2D` and `Collider2D` appear nowhere in the game or the mods; `Rigidbody2D` only in a few vanilla joint rigs, never in mods.
- A script-defined enum used as a field type (at compile) or a local (at run) crashes the game natively, so the script compiler rejects any reference to an enum a script or `execute_code` defined, from any script or `execute_code`; use `int` constants or an enum from a mod DLL.
- Iterator methods (`yield return`) work.
- MonoBehaviours die on scene load unless marked `DontDestroyOnLoad`; `ScriptContext.GameObjects` handles cleanup, not persistence.
- Script-defined types are reachable from `execute_code` by reflection, and by name except enums; a script can name the types of other loaded scripts and `execute_code`'s latest declarations, enums again excepted. A replaced or unloaded script's types are gone.
- `execute_code` input may open with `using` directives and type declarations, then continue with statements. Those declarations persist across calls, and are the only way `execute_code` input adds a `using` or a type that outlives the call.
- On a member whose signature names an absent assembly or holds a function pointer, a `GetParameters`/`Invoke`-style read still ends the game when the reflection guards miss it: through a delegate, an `Expression` tree or a generic type parameter, or made by library code for the script, such as `Type.GetMethod` with a type list naming such a method.

## Game runs

- Before reporting a game run, a `run_test_script` run included, account for every crash, error, exception and BroMaker Issues entry its log holds: trace it to its cause in source, or show it in a vanilla or default-branch run of the same steps.
- Never crash the game on purpose, or drive it with a load normal play doesn't produce.

## Animation capture

`capture_animations` loads `level`, swaps to `bro`, waits until the bro is sweepable, runs the in-game `AnimationCapture` script on the server's current target and waits for its `done`/`error` sentinel. The script writes one PNG strip per state, `capture.json` (each frame's sheet cell and what the level did) and the sentinel into `gameOut`; the server writes `states.json` and `report.md` (cells against the state list) into `out`.

- `out`: the sweep deletes every `.png` in it, so a non-empty one is accepted only when it holds the `.capture-animations` mark an earlier sweep wrote.
- `gameOut` must be absolute, in either path style; set it whenever the server's and the game's path spaces differ (Proton, WSL). A wrong one surfaces as the script's `state file not found` refusal. On a declared remote, or a `UNITY_INSPECTOR_HOST` naming another machine outside WSL, `gameOut` is refused and the server picks the game's folder itself (`.claude/rules/remote.md`).
- `settle` waits after the level reports its player, who goes live about a second before the world renders. A bro's intro cutscene starts about half a second after `go_to_level` replies where the bro spawns straight in; a `settle` shorter than that misses it and the readiness wait refuses it. Raise `settle` for a bro still on the level-start helicopter.
- **Lockstep**: the sweep refuses a mod without lockstep before it changes anything, and ends lockstep on every path but a game gone.
- **Seeding**: with `level`, the sweep seeds the load with `LevelSeed.Set` (`lib/AGENTS.md`), whose seeding stops, and what it held goes back, at the sweep's end on the same paths.
- `bro` is the `list_bros` roster name. The swap respawns the slot's character even when it already holds that bro, and the sweep removes the recalled one from the crop, so a sweep naming a bro works at any game speed, 0 included. A swap `swap_bro` refuses as `unreachable` is retried once with `swap_bro`'s `ignoreUnlocks`, which lets in a locked bro or a disabled custom bro but not one Swap Bros Mod's filter or roster options leave out, and leaves Swap Bros Mod's selection unchanged, so a respawn brings the selected bro back. A slot left holding another bro (a BroMaker substitution that left plain Rambro) fails the run before any sweep.
- `states` layers (a single string is one layer; a relative name must stay inside `lib/animation-capture/states/`, an absolute path is used as given) merge by name, later winning: a same-name entry replaces the earlier one whole, in its position. Names whose strip files would collide (`a b` and `a_b`, `Run` and `run`) fail the run. `only` filters the merged list; a repeated name, or one the list lacks, fails the run; `includeLethal` and `allowSideEffects` still gate what it names. The class layers for the swept bro's class and its base classes (`lib/animation-capture/AGENTS.md`) apply automatically, before `only`.
- `allowSideEffects`: without it the swept bro's attack and special calls and the game's damaging `Map`/`MapController` calls are skipped and counted on each state's `suppressed`; with it they run, counted on `damageCalls`.
- `box`: the script refuses one whose widest strip passes the GPU texture limit.
- `backdrop`, here and on `take_screenshot`: any value other than `true`, `false` or a `#RRGGBB` string is refused before anything is sent, and `take_screenshot` refuses it with `highlight`. A failed render is a tool error on `take_screenshot` and a filed state error in a sweep.
- `timeout` bounds each wait, and a sweep with no progress: every finished state rewrites `capture.json` and moves the deadline on.

Reply: `success` is true only when the sentinel was `done` and no state errored; a cell mismatch is a finding, not a failure. `broClass`, `classLayers` and `offsets` name the class the probe read, the class layers applied with the states each replaced, and the offset values used, as `report.md` does, and `variant`, present only for a BroMaker bro with more than one, the variant he spawned as, which a swap pins to 0 for a `CustomHero`; a script that swept another class than the probe read turns a `done` into `status: "error"`. A state that errors is filed as `skipped: "error: …"` and the sweep moves on. `status` is `done`, `error`, `timeout` or `game-gone`; `report` is `report.md`'s text. `report.md` and `capture.json` land even when the client stops waiting, but a canceled call writes no `report.md`. A run that never reaches the script is a tool error with no report, as is one `Main()` refuses. One whose recalled bro is still in the crop when the script's frame bound runs out answers `status: "error"` naming the bro, and its report reads the capture incomplete with every state never reached.

A sweep holds the game exclusively: while it runs, every tool that could change the game is refused, a highlighted `take_screenshot` included, and only `stop_game`, the read-only tools in `SWEEP_SAFE_TOOLS` and a `take_screenshot` without `highlight` pass, `wait_for_game` not among them. `stop_game` ends every wait within one poll: the sentinel wait with `status: "game-gone"`, a setup wait with a tool error saying the game stopped. Another server's sweep or setup in the same game fails the run before it changes anything. `capture_animations` is refused while a `run_test_script` or a `launch_game` runs. A server stopped mid-sweep tries to unload the spawn hook, take the level seeding out, unload the script, which puts the clock back, and end lockstep; when the unload fails, the teardown sets the speed read at readiness (the pre-sweep `timeScale`, 1 when that was 0). Each command gets 800ms and the whole teardown 2s, then the server exits anyway and can leave the game frozen, the spawn seeding gated on or the level seeding in place, warning only in the wrapper log.

In `index.js`, nothing is awaited between `capture_animations`' refusals and its `activeSweep` record, and `refuseDuringSweep()` runs before and after a call's target wait and after `execute_script`'s and `unload_script`'s file reads: keep both, or a call sent in the sweep's turn slips past.

## Rules files

Claude Code loads each when a file matching its `paths:` is read; otherwise read the one the work needs directly.

- `.claude/rules/instances.md` — per-session instances: which instance, per-id stores, own-instance mode (`UNITY_INSPECTOR_INSTANCE_ID`), target, launcher probe, instances root, ownership, an instance on another machine and its endpoint record, launch and the cap relaunches, stop, `owner.pid`, the help channel
- `.claude/rules/game-process.md` — process detection, the launch commands' stderr drain, `launch_game`'s paths and waits, `stop_game`, `pollUntilResponsive()`, crash detection, the server's shutdown triggers
- `.claude/rules/connection.md` — the handshake and token search, command timeouts, cancellation
- `.claude/rules/wrapper.md` — `restart_server`, the respawn lockout, the wrapper's log, the reaper at session end, `--own-instance`: the minted id, the id descriptor, its claim file, reaper, stop and file clean-up
- `.claude/rules/game-cli.md` — `game.js`: its commands, socket, line protocol, canceling, `serve`'s start, its ends and what they remove, what `call` and `stop` print, exit statuses
- `.claude/rules/checks.md` — the check runner, the proof of loaded builds
- `.claude/rules/check-logs.md` — a check's launch logs and known lines
- `.claude/rules/check-compare.md` — a check's comparisons and expected results
- `.claude/rules/reads.md` — the pre-run check, declared reads, event patches and the event hook, and the conditions a step waits for or acts on
- `.claude/rules/tool-behavior.md` — per-tool behavior and reply fields, argument checking, `list_enemies`, the `execute_code` contract
- `.claude/rules/input.md` — `simulate_input`: plan limits, frame reads, takeover, stops, tracks, which controller reads a press, the pause rule, bindings
- `.claude/rules/plan-runner.md` — conditions in plans: the runner's mod calls, ticks and frame offsets, end paths, result shape, `planBound()`
- `.claude/rules/scripts.md` — the C# script library, `execute_script`, `run_test_script`'s shape, cleanup and `logs`, and its `clip` recordings
- `.claude/rules/clip-recorder.md` — the clip recorder: its names, frame end, plan runner, contracts, real-time readers, fixed step, random streams, resident and tie-break
- `.claude/rules/logs.md` — `read_log`: which file, in what order, staleness, an instance's logs, `onlyNew`
- `.claude/rules/remote.md` — the remote game target, and what of it an instance on another machine shares: declaration, the env path, reach, the token search and the connection's failure replies, the `run-script.js` client, file transfers and local copies, screenshots, the log mirror, `run_test_script` and `capture_animations` on it, restart
- `.claude/rules/test-suite.md` — the test fixtures and fences, the stub launcher, the wrapper harness and fake mods, waits and cleanup
- `.claude/rules/testing.md` — the in-game set to run before a pull request, the rule for changes

## Folder AGENTS.md files

- `lib/AGENTS.md` — the TCP protocol and command queue, the animation-capture sweep driver (claim, cutscenes, swap), imports and includes, game-side patches (residents, inlined targets, clock readers, pools), the level seed, the backdrop render, the scene crop, the remote file transfers and the shared command and log helpers
- `lib/animation-capture/AGENTS.md` — animation-capture state lists and the in-game capture script's mechanics
