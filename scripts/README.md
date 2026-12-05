# Test Scripts

`tests/` holds the JSON test scripts: sequences of tool calls with optional waits and checks, for running the same scenario the same way every time.

## Script Format

```json
{
  "name": "Runner",
  "description": "Arms a runner script, loads a level and collects the runner's report",
  "args": { "level": { "default": 0, "description": "Level index" } },
  "steps": [
    { "command": "execute_script", "params": { "path": "my-runner" } },
    { "command": "go_to_level", "params": { "campaignIndex": 1, "levelIndex": "{{level}}" } },
    { "command": "execute_code", "params": { "code": "return MyRunner.Phase;" },
      "until": { "timeout": 300, "interval": 2 }, "expect": { "contains": ["done"] } },
    { "command": "execute_code", "params": { "code": "return MyRunner.ReportJson;" }, "report": true }
  ],
  "cleanup": [
    { "command": "unload_script", "params": { "path": "my-runner" },
      "expect": { "notContains": ["Unload() failed", "Unload() was stopped", "\"mainThreadAnswered\": false"] } }
  ]
}
```

### Fields

- **name** (required): display name for the script
- **description** (optional): what the script tests
- **steps** (required): the steps to run, in order
- **cleanup** (optional): steps run after `steps` however they ended, unless the game is gone
- **continueOnFailure** (optional): `true` records a failed step and moves on instead of stopping
- **hold** (optional): `true` holds the whole run in the game's lockstep from before step 1 to the end of the last step, records or none, so `wait` and `until` count frames and every take runs on the same frames. A run held by `hold` or `clip` gives in its reply `startFrame`, the game frame its hold began on, and, when it saves a game frame, `loadFrames`, the frame of each scene load while it ran
- **expectCallers** (optional, which a check's `expect` sets): a list of `{ "record", "caller" }`, each a `Type.Method` caller frame a record's events are judged by. One that no loaded type declares a method, coroutine or lambda for, as the events file names it, refuses the run before its first step, naming the closest; one whose type a step before its record declares is checked again at the record's turn, failing that step when it still doesn't resolve
- **args** (optional): the arguments the script takes, each `{ "default": <value>, "description": "..." }`; `run_test_script`'s `args` override the defaults

### Step Fields

- **command** (required, except on a `read` or `waitFor` step): the name of a game-side tool. Steps go straight to the game, so server-side tools such as `read_log` and `launch_game` can't be steps
- **read** (in place of `command`): a list of 1 to 64 [declared reads](#declared-reads), all read in one frame. The step's result is one object holding each value under its name, so `expect`, `save` and `report` work on it. The step's record carries `threw`, how many reads threw (a `pick: "all"` read counts once when any of its objects threw). Declarations take no `{{placeholders}}`
- **params** (optional): the tool's arguments, except that an `execute_script` step can give inline `source` and the `name` it loads under in place of `path`. `{{name}}` in a string in `params`, `record` (its stills included), `expect` or `waitFor` is replaced by that arg, or by the value an earlier step saved under that name, and a string that is only the placeholder takes the value's own type. `{{name.a.b}}` takes a member of the value instead, an array's by its index. An arg's value may itself hold a saved value's placeholder, filled at the step's turn; any other placeholder in an arg's value stays as written
- **Include lines** (in `params`): a `// #include PlainBackdrop`, `SceneCrop`, `LiveClaim`, `LevelSeed`, `FreshPool`, `PhaseClock` or `TieBreak` line, or one naming a class in `lib/includes/` such as `EventHook`, in an `execute_code` step's `code` or an inline `source` is replaced by that class from `lib/`. No class brings in the ones it calls: `EventHook` needs `LevelSeed`, `ReadPath` and `BroMakerIssues` lines too
- **wait** (optional): milliseconds to wait after the step
- **expect** (optional): `success` (boolean), `contains` and `notContains` (substrings of the result). The step passes when every check holds, so a step can be expected to fail
- **until** (optional, needs `expect`): `{ "timeout": <seconds>, "interval": <seconds, default 1> }` re-sends the step until its `expect` holds or the timeout passes
- **waitFor** (in place of `command`): `{ "cond", "within" }` advances a held run one frame at a time until `cond` holds, so the game stands on the first frame F it holds: a `take_screenshot` next shows F, a `simulate_input` press goes down on F+2, and a `record` step's first frame is F+2 and its plan's first press F+3. `cond` is a condition `{ "of", "path", "op", "value" }` over a [declared read](#declared-reads), any root and path one takes, a `find:<Type>#<id>` root and `Name()` segments included, with `"pick": "first"` on a `find:` root, `op` one of `==`, `!=`, `<`, `<=`, `>`, `>=` and an enum compared by its name (`"value": "Idle"`); or `"ready"`: player 0's bro alive, out of the level-start transport, under no cutscene or trigger control, unpaused with no input delay or block, with invulnerability over and the spawn bubble hidden; or `"rest"`: player 0's bro at rest, read from the game's own `IsStandingStill`: on the ground with `xI` and `yI` each under 0.5 in magnitude, or the bro class's own test where it overrides that (Cherry Broling's allows `xI` under 10). An event condition `{ "event", "on" }`, its method string written as a record's `events` entry is, holds from the end of the first frame the method is called in after the step starts, its value that frame; with `on`, a root with no path, only calls on that object count, and an `on` reading null never holds. A list of names and conditions holds when all of them hold, an event condition never among them. A condition's `value` may be a member `{ "of", "path" }` in place of a literal, with the roots and placeholders `of` and `path` take, read in the same frame as them and recorded in `values` under the leaf's key plus `:right`. A read of null meets `!=` against any value, so `"path": "IsAlive()", "op": "!=", "value": true` holds for a dead unit or a destroyed one, and a read on either side that threw or names a member the object lacks meets no op. `within` is 1 to 3600 frames. It needs `"hold": true`, and is refused in `cleanup` and with `until`. A condition still false after `within` frames fails the step with the last values read, and a path that doesn't resolve fails when the watcher arms. The result has `frames` advanced, `frame`, the game frame of the verdict, comparable with a sidecar's `gameFrame`, `values` and `msPerFrame`
- **Conditions in a plan** (in a `simulate_input` step's `params`): a `sequence` or track step may carry `cond`, a condition as `waitFor` takes it. A key step holds its key until `cond` holds, its `duration` the cap, and presses nothing when `cond` already holds as the step starts, its `wait` following the hold; a pause ends when `cond` holds, its `wait` the cap. The press after a condition first holds on frame G goes down on G+2, and a track waiting on its `cond` holds back no other track. An event condition counts the calls from its step's start. `else` on such a step is `"fail"` (default): a step whose cap runs out is unmet, the plan runs on and fails at its end, naming the first unmet step and the values it last read; or `"go"`: an unmet step is recorded and fails nothing, for a play's `expect` to judge. `until: { "cond", "within", "else" }` beside `sequence` or `tracks` ends the plan once `cond` holds, stopping every track, releasing its keys and skipping its remaining steps; `within`, 1 to 3600, caps it in frames from the plan's start, an event condition there counting the calls from that start, and a plan that ends without `cond` holding leaves `until` unmet, judged by its `else`. A plan whose caps let it run past 3600 frames is refused: lower them or give `until` a `within`. A plan with a `cond` or `until` runs only in a `record` step or a run with `"hold": true`, never in `cleanup` or on a step with `until`; outside a record its first press goes down two frames after the step starts, as a plain press's does. Its result is the plan's, plus `cond`, one entry per plan step, null for a plain step and `{ "frames", "met", "values" }` for a conditioned one, and `until: { "met", "values" }` for a plan with one. A hold its `cond` ends early has a null `framesRead` entry and no unread-press error, as has every press of a stretch of plain steps that the `until` cuts into
- **report** (optional): `true` lifts the step's result, a JSON object, into the run's `report`
- **save** (optional): a name to keep the step's result under when the step passes, for `{{name}}` in a later step's `params`, `record`, `expect` or `waitFor`, or any cleanup step's. The value is the reply's `result`, or the whole reply when it has none, with a string holding a JSON object or array read as JSON; under `until` it is the passing attempt's. It fills an `execute_script` step's `params` only in `args` and never an `unload_script` step's `params`, and a step whose value was never saved fails
- **image** (optional, on a `take_screenshot` step in `steps`, never `cleanup`): `{ "crop", "scale", "name" }` cuts and scales the screenshot's PNG as a still's `crop` and `scale` do, and writes it beside the screenshot as `<screenshot name>-<name>.png`. `name` is 1 to 64 lowercase letters, digits and `-`, `shot<N>` for step N by default. The step's result gains `image` with `path`, `width` and `height`, and a crop outside the screenshot fails the step. With a `crop` or a `scale` over 1 it runs through the configured ffmpeg, which has to list the `png` encoder. A view of a mod's on-screen GUI, Unity Mod Manager's window included, is cut this way, since a screen still doesn't hold it. In a check, each try folder gets a copy as `screenshots/<name>.png`, listed in its `play.json` `files` as a `screenshot`
- **record** (optional): marks a `simulate_input` step whose plan `run_test_script`'s `clip` records; without `clip` it is ignored, except that a plan with `cond` or `until` is then refused before the run. See [Recording a Clip](#recording-a-clip)

A key the format doesn't have, or a placeholder or arg that doesn't match, is rejected before the script runs; a step using a saved value is checked in full only when it runs, and fails then.

## Running Scripts

Run one with `run_test_script`, giving `script` as a name in `tests/` (with or without `.json`) or an absolute path, and `args` for its arguments. `list_test_scripts` lists the scripts in `tests/` with the args each takes.

The reply has `passed`, any `report`, the log errors the run caused and a preview of each step; the whole run, every step's full result included, goes in `resultsFile` under `~/.local/state/unity-inspector-mcp/test-results/` (`UNITY_INSPECTOR_TEST_RESULTS_DIR` to choose another folder).

## Declared Reads

A declared read is `{ "name", "of", "path", "pick" }`. `name` is 1 to 40 letters, digits or underscores. `of` is the root the path starts from:

- `bro`: player 0's character, read live each frame, so a respawn or a swap is followed
- `type:<Type>`: the type's statics
- `find:<Type>`: the live objects of the type. `pick` is `first` (the default) or `all`, which reads a JSON array with one value per object in instance-id order. In a record, a game or mod `MonoBehaviour` type is followed as its objects are made, from those present when the record starts; an engine type, such as `Renderer`, is searched for every frame
- `find:<Type>#<id>`: one object by its instance id, a whole number that can be negative: the object of the type in a scene, active or not, whose instance id is `<id>`, or the one of the type on the GameObject whose instance id it is, the lowest-id one when that GameObject holds several. A `spawn_entity` reply's `instanceId` is its GameObject's. It is found once, when a record starts, a `read` step runs, or a `waitFor` or a plan with conditions arms, and reads null once it is destroyed. `pick` can only be `first`, and an id no live object of the type answers to is refused, naming the root
- `issues`: the BroMaker Issues the run added: each Issues entry that occurred since the run's first step, its count the occurrences since then, so an Issue from before the run that didn't occur again is left out. The whole list, or one entry (`0`), reads each entry as `{severity, mod, bro, message, count}`, severity lowercased and an empty mod or bro null; a path also reads `Count` or an entry's `Message`, `Severity`, `ModName`, `BroName` and `OccurrenceCount`, which is that same count
- `presets`: `<kind>.<preset>` or `<kind>.<preset>.<field>`, with kind `hero`, `special`, `melee`, `passive` or `customObject`. `<kind>.<preset>` alone reads the registered type's name, and a field reads the preset's default
- `ability:special`, `ability:melee` and `ability:passives`: the bro's abilities through BroMaker
- `renderer`: `body` or `gun`, then `renderer`, `material` (the shared one) or `tint`
- `this`: the instance of the call, only in an event's `values`
- `arg:<i>`: the call's argument at index i, counting from 0, only in an event's `values`. A by-ref argument is read only with `when: "before"`, and an `out` one isn't read at all

A `this` or `arg:<i>` path resolves against the runtime type of the call's instance or argument: it's accepted when each member exists on the declared type or on a loaded type deriving from it, and reads `!absent` on a call whose runtime type lacks the member.

A type name is a full or a short name. A short name more than one assembly has is refused, naming them, so write the full one (`type:UnityEngine.Time`). A type `execute_code` declared more than once is its latest declaration, and a replaced or unloaded script's types are gone. A `find:` or `type:` type the game can't resolve, in a record's columns or event values, a `read` step or a condition, a `waitFor`'s or a plan's, refuses the run before its first step, as does an event condition's method that matches no method or several overloads, naming the step and the declaration; one holding a saved value is checked at its turn, as is one whose type an earlier step declares: an `execute_code`, or an `execute_script` without `compileOnly`, earlier in `steps`, or for a `cleanup` step anywhere in `steps` or earlier in `cleanup`, whose code declares a class, struct, interface or enum of that name.

`path` walks fields and properties by dots, and a segment of only digits indexes a list or a one-dimensional array (`players.0.character.health`). A segment `Name()` calls a parameterless method that returns a value: an instance method, the runtime class's override if it has one (`IsAlive()`, `GetFoo().bar`), or as a `type:` root's first segment a static one. One that takes parameters, is generic or void, is a property's getter, is ambiguous between declarations or is static after the root is refused. A segment `i,j` indexes a two-dimensional array (`Map.blocks.12,7.health`). A key in brackets reads a dictionary with string keys, and it's a JSON string, so it can hold dots and slashes. `["key"]` reads that exact key, and `[*"tail"]` reads the one key that ends with that tail on whole path segments, with `/` and `\` treated the same (`_materials[*"BroMaker_Storage/Foo/bar.png"].mainTexture`). A tail is matched once, when the read starts, and no match or more than one is refused, naming the keys. A key that's missing reads null. An empty path reads the root itself. Indexers aren't supported, and a property or method that makes a copy (`Renderer.material`, `Renderer.GetMaterial()`) is refused. A path that doesn't resolve on its first object fails before the record's first frame, or at the `read` step, naming the path and the closest members.

A value is a number in invariant culture, `true` or `false`, a string, or an object or list as JSON one level deep, and every cell has tab, newline, carriage return and backslash escaped, a JSON one's included. It is empty for null, and a null or destroyed object anywhere on the path reads null. `!<ExceptionType>` is a read that threw, and `!absent` a member the current object's class doesn't have, as after a swap to another class.

## Recording a Clip

Set `clip` to the absolute path of a new or empty folder and `run_test_script` records the plan of each step that carries `record`, as an H.264 clip unless `video` is `false`, at 30 frames a second of a box around the player's bro. Each such step has to be a `simulate_input` step, and its plan (usually a `sequence` or `tracks`) should hold everything you want in its clip. A record holding a saved value gets its range and size checks when its step runs, failing that step then, and neither its `name` nor the whole `record` can be one.

- **seconds** (required): the clip's length, 1 to 30, in whole frames at 30 a second
- **name** (optional): 1 to 40 lowercase letters, digits and `-`, naming the record's files in place of `step<N>`
- **box** (default 24): half the box's size in world units, a number or `[halfWidth, halfHeight]`, each 1 to 256 and making a whole number of units across
- **offset** (default `[0, 0]`): `[x, y]` in whole world units added to the box's center, which is otherwise the middle of the bro's sprite, not his feet
- **follow** (default `true`): the box follows the bro every frame, and `false` keeps it where it was on the first frame, which shows a dash or a teleport as movement across the box
- **backdrop** (default `false`): `true`, `false` or a color as `#RRGGBB`, same as `take_screenshot`
- **video** (default `true`): `false` records no clip, only the sidecar and the stills. With no still or only `screen` stills such a record also runs while the player has no bro, the sidecar's bro and center cells left empty meanwhile
- **stills** (optional): a list of `{ "at", "frames", "box", "center", "screen", "crop", "scale", "edges" }`. Each still saves lossless PNGs, one of the scene and one on the plain backdrop (the record's `backdrop` color, else `#FF00FF`), of its box at one pixel per world unit or of the whole screen. A still with `crop`, a `scale` over 1 or `edges` runs through the configured ffmpeg, which has to list the `png` encoder, even with `video` off
  - `at`: a recorded frame number counted from 0, or an action name such as `"jump"`, which starts the still on the first frame a press of that action goes down. A press goes down on the recorded frame after the plan frame its step starts on, each earlier step taking its `duration` and its `wait`, each rounded on its own to whole frames (a hold at least one) and a key pressed again right after its last press first taking one release frame, so start a still on a press with an action `at`
  - `frames` (default 1): how many frames in a row it takes
  - `box`: same rules as above, the record's box by default
  - `center`: a fixed `[x, y]` in whole world units, else each frame's clip center
  - `screen` (default `false`): `true` takes the whole game screen at the game's own resolution, HUD included but not the GUI mods draw on screen, like Unity Mod Manager's window, and takes no `box` or `center`
  - `crop`: `[x, y, w, h]` in the still's own pixels from its top left. Each frame's PNGs are cut to it, and a crop outside the still is refused before the run
  - `scale` (default 1): a whole number from 1 to 8 that enlarges the still after the crop, nearest-neighbor
  - `edges`: `"backdrop"` fails the step when any border pixel of a frame's backdrop PNG, after the crop, isn't the record's backdrop color. It's for a still that has to show all of its subject
- **columns** (optional): 1 to 64 [declared reads](#declared-reads), each one sidecar column read every frame. A name can't be one of the fixed columns
- **events** (optional): 1 to 32 methods whose calls the record logs while it records. A method with several catch clauses on one `try` runs differently from its original for the rest of the launch once logged or watched by an event condition, a later clause catching what an earlier handler throws, and one with an exception filter can't be logged or watched. An entry is `"Type.Method"`, `"Type.Method(P1,P2)"` to pick one overload (short type names or C# keywords, `&` after a by-ref parameter, `[]` for an array, no spaces), or `{ "method", "when", "values", "caller" }`
  - `when`: `before` (default) or `after` the call
  - `values`: declared reads taken at each call, which may use `this` and `arg:<i>`
  - `caller`: `true` adds the frames that called the method
  - A method string that matches no method, or several overloads, is refused before the run's first step, listing each overload in the form that picks it; one holding a saved value, or whose type a step before its record declares (see [Declared reads](#declared-reads)), is refused at its record's turn. `Derived.Method` logs only calls on a `Derived`, and an inherited method is patched once. The patches record nothing once the record ends, however it ends
  - Naming a virtual method records the implementation that type declares, so an override that never calls `base` records nothing: name the overriding class's method to record an override
  - An entry logs only the calls that run through its method, so one the action never reaches reads empty: name a method on every path the action takes
  - A method short enough for the game's runtime to inline is recorded from every caller in the game's, Unity's and the mods' assemblies, `base` calls included, but not from code a script or `execute_code` compiled

```json
{ "command": "simulate_input", "params": { "sequence": [ { "action": "jump", "duration": 100 }, { "wait": 400 } ] },
  "record": { "seconds": 3, "box": 32, "backdrop": "#404040", "stills": [ { "at": "jump", "frames": 3 } ] } }
```

A record named `<name>` writes `<name>.mp4` (unless `video` is `false`), its per-frame sidecar `<name>.frames.tsv`, `<name>.events.tsv` when it has `events`, and for its Mth still `<name>-still<M>-<i>-scene.png` and `<name>-still<M>-<i>-backdrop.png`, `<i>` counting the still's frames from 0. An unnamed record uses `step<N>`, N being its step's number, for `<name>`. Two records whose files would share a name are refused. A still whose press never comes, or comes too late for all its frames, fails the step and keeps what it wrote. Steps between two records run on the game's held frames, so each record starts from the same state on every take: the step after a record that is not the run's last starts on that record's last frame, or, when its plan is as long as the record or longer, on the frame the plan finishes, and a `wait` there advances round(ms × 30 / 1000) frames. Under `hold`, the steps after the last record stay on held frames too.

Two takes only show the same level, and a truck drops the bro in the same place, when each one seeds a `go_to_level` load with the `LevelSeed` include. Equal `levelSeed` values in the reply's `clips` show the seeding took.

The sidecar's fixed columns end with `gameFrame`, the game's frame number, and each declared column follows in the order declared. Each call of a logged method writes a row to the events file with `gameFrame`, `frame` (the sidecar row with the same `gameFrame`), `method` as declared, `when` (`before` or `after`, the entry that wrote the row), `args` (a JSON array one level deep, which for an `after` entry holds the values the call came in with), `values` (a JSON object) and `caller` (with `caller: true`, up to 8 `Type.Method` frames above the method, nearest first, the type by its own name with no namespace or enclosing type, joined by `<`, a coroutine or lambda named by the method it comes from, a constructor as `Type.ctor` and a static constructor as `Type.cctor`). Values are read each frame and kept in memory, and formatting and writing wait for the record's end. A Unity object is written as `<Type>#<instance id>`, in the sidecar and the events file alike. Instance ids change from launch to launch, so a [check](../docs/checks.md)'s comparison matches object references by the order each first appears in its own record or results, not by id.

Each clip frame is the box at one pixel per world unit, enlarged 8 times in the video, or 4 times when the box is over 256 units on a side. Encoding needs ffmpeg with libx264, either `ffmpeg` on `PATH` or the program `UNITY_INSPECTOR_FFMPEG` points to. The reply's `clips` has an entry for each record that finished, with its step, its name when it has one, the clip's path and pixel size, its frame count, the real frame rate the game rendered at, `sidecar`, `threw` (how many cells, columns and event values together, hold `!<ExceptionType>`), and each still's first frame and frame count, plus a screen still's pixel size. A still with `crop` or `scale` also lists each as given, and its pixel size is that of its cut PNGs.

## Scenarios for a Mod Change

The `scenario-*.json` scripts run a mod change end to end in the game. Pick by what changed:

| Change | Run | Args to set |
| --- | --- | --- |
| A bro's kit, an ability | `scenario-bro-swap`, which swaps to the bro and holds it until it has fired and run its melee and special | `customBro`, the bro's BroMakerLib name; `kitHoldSec`, the seconds each check allows |
| A new bro | `scenario-bro-swap`, then `capture_animations` for its sprites | `customBro` |
| A bro's animations | `capture_animations` (a tool, not a scenario) | |
| Menus or a mod's settings UI | `scenario-menus`, on its own, since it returns to the main menu | `mod`, the UnityModManager mod id |
| Co-op | `scenario-player-join` | `driver`: `bot` or `idle` |
| A level mechanic | `scenario-level-run`, with `survey: true` first to see what the level has | `campaign`, `level`, `requireMechanics`; `bro`, the roster name of the bro to run as |

A call looks like `script: "scenario-bro-swap", args: { "customBro": "Bronobi" }`. Each scenario's description, which `list_test_scripts` shows, says what it needs. Its `report` carries `checks` (`name`, `passed`, `detail`), where a failed check's `detail` says why, and `outcome`, how the run ended.
