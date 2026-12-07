# Unity Inspector MCP Server

Node.js MCP server bridging an MCP client to the Unity Inspector Mod, the C# mod inside Broforce, which lives in [BroforceMods](https://github.com/alexneargarder/BroforceMods) and is built and installed separately.

**Test**: `npm test`. Add a server test, or a step to a script in the in-game set, only for a defect the change fixes, and make it fail on the code before the fix. Before a tool change's PR, follow `.claude/rules/testing.md`.

After editing `index.js` or anything under `lib/`, call `restart_server` instead of reconnecting the client; after editing `wrapper.js`, reconnect the client (`/mcp` in Claude Code).

## Architecture

```
MCP client --stdio/MCP--> wrapper.js --stdio--> index.js --TCP:9999--> Unity Inspector Mod (C#) --> Unity Game
```

- `wrapper.js` is a hot-reload proxy that injects `restart_server`.
- **stdio carries the MCP protocol** — NEVER let a child process write to stdout.

## Docs and tool descriptions

- **The README is not a manual**: one line or one short paragraph per entry. Anything needing more depth goes in `docs/` (user-facing, linked from the README in one line) or the `AGENTS.md` and `.claude/rules/` files (agent-facing).
- Repo docs (`AGENTS.md` files, READMEs, tool descriptions) state the current contract only: no other project's defects, transitional caveats or fixes in progress.
- **The `AGENTS.md` and `.claude/rules/` files hold only what an agent changing the code would otherwise get wrong**: rules a change must follow, behavior and budgets it must keep, and runtime gotchas the code can't show; never how the code works, why it is built that way, or what the code or another doc already states.

## Code style

- Comment only a genuinely complex algorithm or an engine or runtime gotcha the code can't show: at most two lines, at the point of use, never wrapped to a column width. No labels, rationale, ordering or coupling notes, contracts, restatements, deletions or history; keep existing label comments.
- No doc blocks (JSDoc or XML `///`) on files, functions, classes or fields.

## Commits

- A commit is one subject line with no body: an imperative verb first, naming at most its two largest changes, with no trailing period and no version number except in a `Release vX.Y.Z` commit.

## C# scripts

Write one-off scripts to the system temp directory. Before writing a script, read `scripts/csharp/README.md` for its header, `ScriptContext` and lifecycle.

- `Unload()` must fully undo `Main()`. `ScriptContext.Args` in `Unload()` holds the args of the run being unloaded.
- A script logging after `Main()` returns keeps `ScriptContext.Logger` in a field set in `Main()`: read later, it logs without the `[Script:name]` prefix. Never log through `UnityEngine.Debug.Log`: its output never reaches the Unity Mod Manager log.
- `Object` is `UnityEngine.Object`. A bare `Main` is this mod's own; another mod's `Main` takes its full name or an alias.
- .NET 3.5: no `GetValueOrDefault`, no `async`/`await`, no local functions (use a delegate local), no `@$"` strings (use `$@"`).
- A public type wins over another assembly's internal type of the same name: `System.Tuple` is `mcs`'s, not `0Harmony`'s, and with `using Rewired;` a bare `Consts` is `Rewired.Consts`.
- Unity 2017.4: no `GameObject.TryGetComponent`, `Object.FindAnyObjectByType`/`FindObjectsByType` or `Random.onUnitCircle`; use `GetComponent` plus a null check, the `FindObjectOfType`/`FindObjectsOfType` family and `Random.insideUnitCircle`.
- Physics is 3D: `Physics`, `Collider`, `RaycastHit`, `BoxCollider`. The game and mods never use `Physics2D` or `Collider2D`, and mods never `Rigidbody2D`.
- The compiler rejects any reference to an enum a script or `execute_code` defined: use `int` constants or an enum from a mod DLL.
- MonoBehaviours die on scene load unless marked `DontDestroyOnLoad`; `ScriptContext.GameObjects` handles cleanup, not persistence.
- A script can name other loaded scripts' types and `execute_code`'s latest declarations; a replaced or unloaded script's types are gone.
- `execute_code` input may open with `using` directives and type declarations before its statements; those declarations persist across calls, and are the only way its input adds a `using` or a type that outlives the call.
- On a member whose signature names an absent assembly or holds a function pointer, a `GetParameters`/`Invoke`-style read ends the game when it goes through a delegate, an `Expression` tree, a generic type parameter, or library code acting for the script, such as `Type.GetMethod` with a type list naming such a method.

## Game runs

- Before reporting a game run, account for every crash, error, exception and BroMaker Issues entry its log holds: trace it to its cause in source, or show it in a vanilla or default-branch run of the same steps.
- Never crash the game on purpose, or drive it with a load normal play doesn't produce.

## Rules files

Each loads when a file matching its `paths:` is read; otherwise read the one the work needs.

- `.claude/rules/instances.md` — the launcher contract doc, reading the instance id, per-id stores, own-instance mode (`UNITY_INSPECTOR_INSTANCE_ID`), target, the launcher probe, ownership and unplaceable instances, an instance on another machine and its endpoint record, launch and stop, the gone marker, `owner.pid` claims, the help channel
- `.claude/rules/game-process.md` — spawning processes, the launch commands' stderr drain, detection through `ownedGameProcesses()`, `launch_game`'s order and repeat rule, `pollUntilResponsive()`
- `.claude/rules/connection.md` — the handshake and token search, command timeouts, lockstep advance pacing, the standby connection and the stop's teardowns, cancellation
- `.claude/rules/wrapper.md` — the session-end stop and its reaper, the pipes, the wrapper's imports, the temp folder
- `.claude/rules/game-cli.md` — `game.js`: the launcher settings it takes from the MCP config, what `call` prints, what an end of `serve` removes, the temp folder, `check`'s code copy
- `.claude/rules/checks.md` — the check runner, the proof of loaded builds
- `.claude/rules/check-logs.md` — a check's launch logs and known lines
- `.claude/rules/check-compare.md` — a check's comparisons and expected results
- `.claude/rules/reads.md` — the pre-run check, declared reads, the event patches, the event hook and the conditions a step waits for or acts on
- `.claude/rules/tool-behavior.md` — per-tool behavior and reply fields, the mod reply fields the server branches on, `execute_script`'s source, argument checking, the compiled C# limits, the sweep guards in `index.js`, adding a tool
- `.claude/rules/input.md` — `simulate_input`: plan parsing, frame reads and counting, which controller reads a press, actions, `binding`
- `.claude/rules/plan-runner.md` — conditions in plans: the runner's mod calls, ticks and frame offsets, end paths, result shape, `planBound()`
- `.claude/rules/scripts.md` — `run_test_script`'s step args, saved values and conditioned plans, its `clip` recordings, and the draw order of held frames
- `.claude/rules/clip-recorder.md` — the clip recorder: its names, frame end, plan runner, contracts, clock readers, fixed step, random streams, resident and tie-break
- `.claude/rules/logs.md` — `read_log`'s log files: profile names, UMM's write timing, a relaunch's truncation, tailing
- `.claude/rules/remote.md` — the remote game target and what an instance on another machine shares: `config.remote`, `REMOTE_GONE_MESSAGE`, the endpoint record's lag, log mirrors, the capture folder and lease, the fetch lease
- `.claude/rules/test-suite.md` — the test fixtures and fences, the stub launcher, the wrapper harness and fake mods, waits and cleanup
- `.claude/rules/testing.md` — the in-game set and what its scripts need, the rule for changes

## Folder AGENTS.md files

- `lib/AGENTS.md` — the `AppDomain` slot rule, the command queue, the animation-capture sweep driver, imports and includes, game-side patches (residents, inlined targets, clock readers, pools), the level seed, the backdrop render, the scene crop, the remote file transfers and the shared helpers
- `lib/animation-capture/AGENTS.md` — the state lists and the in-game capture script
