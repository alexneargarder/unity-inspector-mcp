# Checks

A check is a file of plays, each a test script, that `node game.js check` runs unattended on the builds the check names, side by side, and leaves a results folder with a record of the run.

## The check file, the command and where a check's files live

### The check file

`<name>.check.json`, one check per file, read from any path. Paths in it are relative to the file. The run copies it into its results and records its hash in `summary.json`.

```json
{
  "check": "dash-lane",
  "description": "A dash covers the same ground on every build",
  "builds": {
    "mod": { "repo": "MyMod", "target": "release", "commit": "HEAD" }
  },
  "sides": ["head", "base"],
  "plays": [
    { "id": "dash", "script": "dash-lane", "args": { "bro": "Rambro" }, "tries": 2, "repeat": 1 }
  ]
}
```

[`scripts/checks/example/`](../scripts/checks/example/) holds a complete check, `jump.check.json`, and its play script, `jump.json`: a held record with a declared column, `expect` items and a `compare` entry.

- **`check`**: `[a-z0-9-]{1,64}`, unique among a run's check files.
- **`description`**: optional text.
- **`builds`**: `{<role>: <entry>}`, a role matching `[a-z0-9-]{1,40}`. Each entry is one of:
  - `{repo, target?, project?, with?, commit?}`: a build of a repository through the builder `BROFORCE_BUILD_CMD` names ([builder-contract.md](builder-contract.md)). `repo` is a repository name the builder knows, or a path to a repository kept with the check, such as a code fixture's, built at a revision like any other, so commit a fixture's change before the run. `target` or `project` (one, not both) picks the goal or the project file built. `with` lists the roles whose builds this one compiles against, another side's as `<side>.<role>`. `commit` is the revision built unless the command line gives one.
  - `{folder, into}`: a folder of files laid into the game's profile, a fixture or a settings folder (`into` is `Config/<dir>` for settings).
  - `{mask: true, into}`: removes that folder from the profile.

  `into` is `Mods/<dir>`, `BroMaker_Storage/<dir>` or `Config/<dir>`, one folder name, and no two roles of a side share one.
- **`subject`**: the repo role whose build names each side in the run file. It is the check's only repo role when that is not given; a check with two or more repo roles and no `subject` is refused before the run.
- **`sides`**: the sides to run, each `[a-z0-9-]{1,64}`, default `["head", "base"]`. A side the command line names and the list lacks is added.
- **`only`**: `true` leaves out every installed mod and bro folder the check's roles don't name, default `false`.
- **`launch`**: `{args: "<launch words>"}`, the words every launch of the check gets. They are the configured launcher's, which `launch_game`'s description quotes when the launcher publishes them ([launcher-contract.md](launcher-contract.md#what-the-server-needs)), and a launcher that seeds an instance from a save you name takes it in these words ([Saves](launcher-contract.md#what-isolation-adds)). The runner adds `--build-set <file>` before any `--` in them when the side's composition has entries.
- **`plays`**: the plays, each:
  - `id`: `[a-z0-9-]{1,64}`, unique in the check.
  - `script` (a test script's name, or a path relative to the check file) or `steps` (the script's steps inline), one of the two. An `execute_script` or `unload_script` step with a relative `path` takes the `.cs` file of that name beside the play script before a library script.
  - `args`, and `sideArgs: {<side>: {...}}` laid over them for one side: the script's arguments.
  - `on`: the sides the play runs on, default every side.
  - `notOn`: sides of the check file the play skips; it runs on every other side of the run, one the command line adds included. A play gives `on` or `notOn`, not both, and is refused when `notOn` leaves it no side.
  - `tries`: the most tries a take gets, default the command line's `--tries`.
  - `repeat`: the takes after the first, each a full run of the play, default 0.
  - `setup`: lines of text describing the play, copied into the run file.

A key the format doesn't have is refused before anything runs. The check's `compare` and `knownLines` keys and a play's `expect` key are documented below.

### The command

```
node game.js check <check file>... --out <folder>
    [--build [<side>.]<role>=<value>]... [--label <side>=<words>]...
    [--instances <n>] [--tries <n>] [--only <check>/<play>,...] [--cap-wait <minutes>]
```

- **`--out <folder>`**: a new or empty folder for the run's results; a rerun takes a new one.
- **`--build <role>=<value>`** sets a role on every side, `<side>.<role>=<value>` on one side, which wins. On a repo role an absolute path is a kept build's folder (one holding `kept-build.json`, composed from that folder whatever its record's `path` names) and any other value a revision the builder resolves; on a folder role it is a folder. A role left with no value on a side that needs it is a usage error. A side that only a `--build` names is added to the check's sides.
- **`--label <side>=<words>`**: the side's name in the run file, at most 40 characters. A side that only a `--label` names is added to the check's sides.
- **`--instances <n>`** (default 1): how many games run at once, each in a server of its own. At most one game runs per check and side, so a check's sides can run at once. An instance runs only checks whose `launch` words are the ones it was created with, since a launcher can fix some of them at creation, such as the save it seeds an instance from. It takes sides of its own words first, one its running game can play as it is before the one with the most estimated play time left, ties going by check order; a side of other words it takes only once none of its own is left to it, stopping its game, removing the instance and launching it afresh with that check's words. A pending take's estimate is the mean wall time of its play's finished tries in the run, on any side, else of its check's, else of every finished try in the run; before any try has finished, each take counts the same. A check's sides stay on one machine while an instance there can run them: a side whose game starts on another machine goes back unplayed to an instance on the check's machine. An instance whose first launch or build switch gets no slot within `--cap-wait` ends and leaves its work to the others. A server whose launcher has not yet said where its instance lives is asked again each time its server would ask the launcher again; it ends, leaving its work to the others, once the launcher answers that it runs no instance, or after three asks in a row it could not answer.
- **`--tries <n>`** (default 1): the most tries a take gets, for plays that set none. A try is complete when every one of its steps ran and passed, its cleanup steps aside. A try is retried only when it is not complete, and a take stops retrying when a try fails the way the one before did or the game stops answering. A try refused before its first step for a reason no retry changes (a malformed script or record, or an event or read that does not resolve), or whose failed step's error holds a C# compile error (`error CS` and four digits), is not retried, and the play's later takes on that side are recorded `not run` with a reason naming it.
- **`--only <check>/<play>,...`**: runs only the named plays. A run with `--only` writes no run file, and an `expect` item whose `to.play` names a play it left out is not judged: its `holds` is null, with a `reason` naming that play, and it counts in neither the held nor the failed items nor the exit status.
- **`--cap-wait <minutes>`** (default 30): how long a launch the launcher refuses at its instance cap keeps waiting for a slot, after the server's own wait. A first launch or a build switch's then ends its instance, leaving its plays to the others; a recovery or refresh restart, or a launch on the last instance left, fails instead.

Every check file is validated, every play's script prepared, its records checked and every build planned before anything builds or launches; each problem is listed and nothing runs. The run, its servers included, runs a copy of the server's code taken as it starts, the checkout's uncommitted changes included, and reads its check files, play scripts and known-lines files as it starts, so a change to any of them while it runs, such as a pull, reaches only later runs. A `.cs` file beside a play script and a folder role's folder are read when a step or a launch uses them. The copies live in `unity-inspector-mcp/code/` under `$XDG_STATE_HOME` (default `~/.local/state`), one per distinct code, and a run deletes each one no run has used for 7 days. The launcher named in `BROFORCE_INSTANCE_CMD` starts the games, and a revision needs `BROFORCE_BUILD_CMD`; kept builds and folder roles run without it.

Every play on a launch starts once `launch_game` has seen the game's own startup scene loads finish (the startup and intro scenes, a mod's go-to-level-on-startup load, the loading screen), which would destroy what a play had made; a launch whose loads have not finished within the launch's wait is a failed launch, its error naming what was still loading.

A game a try may have left changed (a failed cleanup step, a lockstep or level-seed hook still in place) or one that stopped answering is restarted before the next try or play, and the run counts it as a recovery. The runner reads the size of the game's object table before each play after a launch's first; once the table holds 4M slots or more, it restarts the game on the same builds before the play, a refresh that is no recovery and leaves the exit status alone. On a game binary it doesn't know (the Windows build, another game version) the read records why and never refreshes. A launch that fails ends that side's remaining plays, which are recorded as `not run`, unless it was a first launch or a build switch's that the cap refused with another instance left. A game that stops answering twice on one instance, a part of the run that rules a side out, or an instance that could not be removed for a check of other launch words ends that side's remaining plays on that instance: another instance that can run them takes them, and they are recorded as `not run` only when none can. Every take recorded as `not run` says why in `summary.json`, quoting the launcher when it refused. SIGINT, SIGTERM and SIGHUP cancel the running call, end every game and write the results as `canceled`, and so does the end of the process that started the run, such as the shell `nix-shell --run` starts it from, unless the run leads its own process group. A canceled run writes `summary.json` at the signal, with `compare`, `accounting` and `leftovers` null, and again once its teardown ends, so a run killed during its teardown keeps the first. Each game server hands its instance's stop and remove to a process of its own, which runs them through the launcher once that server has ended. On Linux with a user service manager, that process runs in a transient unit of its own, so a kill of every process in the run's control group, which canceling the command that started the run can send, still leaves each instance stopped and removed; without one, that process shares the run's group, and such a kill can leave a game running.

Exit status: 0 when every selected take is complete, every judged expected result holds, no game needed a recovery and every part of the run reports ok; 1 otherwise, including a build that fails and a server that runs stale code; 2 on a usage error, a build the builder refuses as bad input, or when no server with an instance starts.

### Where a check's files live

A check file and its inputs (play scripts, settings and fixture folders, known-lines files, code fixtures' repositories) live in `.runs/<check set>/` in the main checkout of the repository whose change the check checks, except the repository's committed set in `scripts/checks/`. The folder is ignored through `.git/info/exclude`, and holds `checks/` and each run's `--out` under `results/`. Remove a check set's folder when the last change that reruns it lands.

### The results folder

The `--out` folder of one run:

```
summary.json
accounting.json
leftovers.json
launches/<n>/launch.json
launches/<n>/receipt.jsonl
launches/<n>/loaded.json
launches/<n>/identity.json
launches/<n>/accounting.json
launches/<n>/logs/
checks/<check>/check.json
checks/<check>/run.json
checks/<check>/sides/<side>/builds.json
checks/<check>/sides/<side>/build-set.json
checks/<check>/plays/<play>/<side>/take<t>/script.json
checks/<check>/plays/<play>/<side>/take<t>/try<k>/play.json
checks/<check>/plays/<play>/<side>/take<t>/try<k>/results.json
checks/<check>/plays/<play>/<side>/take<t>/try<k>/records/
checks/<check>/plays/<play>/<side>/take<t>/try<k>/screenshots/
```

- **`summary.json`**: the run's verdict: `status` (`passed`, `failed`, `stopped` or `canceled`) and `exit`, the checks run, the server's commit and whether its checkout was dirty as the run started, each side's label, launches and whether its loaded builds were proven, every play's take with its status (`complete`, `incomplete`, `not run` or `canceled`), tries and expected results, the recoveries, the time spent building, launching, picking bros and waiting at the launcher's cap, `compare` (`ok`, whether every compared pair was as expected, and `unexpected`, the count of pairs that were not; null when no pair was compared), `accounting` (`ok` and `new`, the count of new log entries and Issues) and `leftovers` (`ok`), and the counts of plays, takes, takes not run (`notRun`), tries, launches, switches, recoveries, refreshes and picks. `counts.plays` counts each check's plays once, whatever their sides and takes, while `plays` lists every selected take, one entry per check, play, side and take: its length is `counts.takes`, the takes that got a try, plus `counts.notRun`.
- **`launches/<n>/launch.json`**: one game launch, numbered from 1 across the run: its instance, side, why it happened (`first`, `switch`, `recover` or `refresh`, a launch after the instance was removed for other launch words being a `first`), the machine its game ran on (the one the launcher's list names for the instance whatever its state, this machine when the instance runs and its entry names none, and otherwise the machine its previous launch recorded, this machine before any), launch words, build set, the launcher's launch number (`seq`), start and ready times, each wait at the launcher's cap, each object-table read's slot count or error (`scans`, with the check and play it came before), and the error of a launch that failed.
- **`receipt.jsonl`**: the launcher's receipt of what it composed into the launch's profile, kept only when it is this launch's. **`loaded.json`**: every mod and bro assembly the game loaded, with its folder, file, MVID and hash, and the game's `platform` (`WindowsPlayer` for the Windows build). **`identity.json`**: whether the loaded assemblies are the builds the side names (`identity` `ok`, `mismatch` or `unknown`), with each mismatch and why the proof is unknown.
- **`accounting.json`** in a launch's folder: the launch's `logs` (each log's copy in `logs/`, `absent` for one the game's build never writes, or `missing`), its log `entries` and its Issues (`issues`, null with `issuesNote` saying why when they were not read), each with the `known` line that matched it and `new`, and `newCount`. **`logs/`** holds the game's `Player.log`, Unity Mod Manager's `Log.txt` and the game output (`launch.log`, or `host-launch.log` for a game on another machine). The run's **`accounting.json`** lists the launches accounted, `newTotal` and `ok`, and **`leftovers.json`** what each instance left behind once the run ended (`ok: false`) or could not be shown gone (`ok: null`).
- **`builds.json`**: what each role of a side resolved to: the revision's commit, whether the tree was dirty, the build overlay, the kept build's id, folder and record hash, or a folder's tree hash. **`build-set.json`** is the side's build set, written only when the side's composition has entries ([launcher-contract.md](launcher-contract.md#the-build-set---build-set)).
- **`script.json`**: the script the take runs, with the play's arguments applied.
- **`play.json`**: one try: its launch, timing, whether it was complete, the signature of how it failed, the arguments, each record's frame rate, and every output file with its kind and hash. **`results.json`** is `run_test_script`'s full result for the try, `records/` holds the clip, rows and still files its steps recorded, and `screenshots/` every screenshot it took.

An output has a name matching `[a-z0-9-]{1,64}`: a record's clip is named by the record's name (`step<N>` for an unnamed record, N its step's number), its rows `<record>-frames`, its events `<record>-events`, a still `<record>-s<M>-<i>-<scene|backdrop>`, an `image` screenshot by its `name` or `shot<N>`, and the try's results `results`. Two outputs of one take with one name are refused before the run.

### The run file

`checks/<check>/run.json` is the record of a check with a repo build: the file a review reads. It is written once every play of the check has run, so a run that ends later keeps it, and never for a run with `--only`.

- `format`, `id` (the run's), `check` and `endedAt`, the check's own end.
- `builds`: for each side, the `subject` role's `ref`, the revision it was named by or, for a kept build named by its folder, the build's id, never a local path; its `commit`, `dirty` and `overlay`; and the side's `label`.
- `plays`: for each play, its `setup` lines and, for each side, the first take's counted try: `complete`, its `expected` results as `{text, holds}`, and its `outputs`, each `{kind, file, sha256}` with `file` relative to the check's folder. The counted try of a take is its first complete try, or its last when none completed.

## Starting conditions

A play picks its own bro: a `swap_bro {nextSpawn: true}` step before its seeded `go_to_level`, the bro named through an argument the play's `args` or `sideArgs` set. That needs a Swap Bros Mod build that has its `API`, such as BroforceMods master's, composed as a repo role.

A check pins a mod setting with a folder role whose `into` is `Config/<Id>`, `<Id>` being the mod's Unity Mod Manager id. The folder replaces the mod's whole config folder at every launch, so it has to hold every file the mod keeps there. Start it from a copy of that mod's folder in an instance's `profile/UMM/Config/`.

## Comparisons and the run file

A run compares, for every play that runs on `base`, each other side's first take against `base`'s first take; two plays on one side that a `compare` entry names; and each repeat take against its side's first take. A pair is read output by output, outputs matched by name: per-frame rows and event rows, stills and screenshots, clips, the values of the report and of saved steps, and files only one side wrote. A pair whose take is not complete, or whose takes ran on different hosts, is `incomparable`.

`compare` is a list at the top of the check file:

```json
"compare": [
  { "play": "*", "pair": ["head", "base"], "expected": "differ", "rows": { "allowance": { "broX": 0.5, "keys": "ignore" } }, "stills": { "pixels": 4, "delta": 2 } },
  { "plays": ["jump", "jump-high"], "on": "head", "expected": "differ" }
]
```

- `{play, pair, expected, rows, stills, clips}` states one side pair of a play, or of every play with `"*"`; a play's own entry wins over `"*"`. `pair` is a side and `base`, in either order: a pair without `base` is refused, since every side is compared with `base`. Two entries for one play, or two `"*"` entries, naming the same pair are refused.
- `{plays: [a, b], on, expected, rows, stills, clips}` compares the first takes of two plays on one side, a side both plays run on. Two entries naming the same two plays on one side, in either order, are refused.
- `expected`, which every entry gives, is `match`, `differ` or `either`. A side pair no entry names expects `either`; a repeat expects `match` and takes no entry.
- An entry naming a side the run does not have is refused before the run; a side the command line adds counts.
- An object reference, written `<Type>#<instance id>`, compares by its type and the order it first appears in its own record file, or among its take's report and saved values, so two takes in which the same objects take part in the same order match though their ids differ. A difference lists each side's cell as written.
- A saved engine instance id that is a plain number takes the same order of first appearance, one count per take shared with its object references. A saved absolute game frame counts from the take's latest scene load at or before it, or from its start when none came first: a held run records `startFrame` in its `results.json`, and `loadFrames` when it saves a frame. A take without `loadFrames` counts every frame from `startFrame`, and one without `startFrame` compares its frames as written. A value is either only by what saved it: `spawn_entity`'s `instanceId`, the `instanceId` fields of `list_gameobjects`, `query_gameobjects`, `inspect_gameobject`, `inspect_component` and `modify_component` replies, `ping`'s and `waitFor`'s `frame`, the value of an event condition (a `waitFor`'s `values.value`, a conditioned `simulate_input` step's `cond.<i>.values.value` (`tracks.<t>.cond.<i>.values.value` in a track) and its `until.values.value`, a call's frame, or -1 for none, which compares as it is), a `read` entry whose path ends in `GetInstanceID()` (each element under `pick: "all"`) or that reads `frameCount` at a `type:Time` root, or what an `execute_code` returns whose code is one `return <expression>;`: an id when the expression ends in `.GetInstanceID()`, a frame when it is `Time.frameCount`, qualified or not, either alone or after one string literal and `+`, whose text must be the same on both takes. Every other saved number compares as it is. A saved reply field holding real time or a value that changes with each launch is not compared, and matches whenever both takes have it: `waitFor`'s `msPerFrame`, `ping`'s and `take_screenshot`'s `timestamp`, a screenshot's `path`, `gamePath` and `image.path`, `go_to_level`'s and `restart_level`'s `seconds`, and `trace_spawns`' `seq` and its records' `seq` and `time`.
- `rows.allowance.<column>` is a number, the largest difference between two numeric cells that still counts as within the allowance, or `"ignore"`, which leaves the column out. It applies to per-frame rows and event rows alike, never to report and saved values, and `realMs` is never compared. A column no table of the compared plays has, `realMs` included, is refused before the run.
- `stills` and `clips` are `{pixels, delta}`, both 0 unless given: `delta` is the channel difference (0 to 255) a pixel may have, and `pixels` is how many pixels (per frame, for a clip) may differ by more than that. Allowances never apply to a repeat.

Each output of a pair is `match`, `differs-as-allowed`, `differs` or `incomparable`, and the pair takes its worst output's verdict, or `expected-difference-missing` when it expects `differ` and its outputs only match or differ within allowances. A pair is as expected when:

- `match` expects `match` or `differs-as-allowed`;
- `differ` expects `differs`;
- `either` expects anything but `incomparable` and `expected-difference-missing`.

A run's exit status is 1 when any pair is not as expected or any judged `expect` item does not hold.

Each pair's report is a file in the check's folder of the results folder: `compare/<play>/<side>~base.json`, `compare/<play>/<side>.take1~take<n>.json` for a repeat and `compare/<a>~<b>/<side>.json` for two plays. A report lists each output's difference, the first 50 of them, and only those past their allowance when any are. `compare.json` indexes every pair with its verdict, whether it was as expected, and its report's path.

`expect` on a play states what each take should show:

```json
"expect": [
  { "on": "*", "path": "report.passed", "op": "equals", "value": true },
  { "on": "head", "path": "rows.jump.broY", "agg": "max", "op": ">", "to": { "path": "rows.jump.broY", "at": 0 }, "plus": 2 }
]
```

- `on` is a side or `"*"`. `path` is `report.<path>` (`report.<i>.<path>` when the script lifts several reports), `saved.<name>[.<path>]`, `rows.<record>.<column>` or `events.<record>.<method>`.
- A rows path takes `at`, a frame, or `agg` over the whole record or over `frames: [from, to]`, `to` null running to the record's end: `first`, `last`, `min`, `max`, `mean`, `span`, `count` (the rows kept), `firstFrame` or `lastFrame` (the frame of the first or last row kept), `values` (the distinct values in first-seen order), `distinct` (the number of distinct values, by the same equality as `values`) or `list` (every value in order). An events path takes `agg`: `count`, `first` or `last` (the record's frame of that call, the number `at` and `frames` count in, or with `cell` that call's value), or `values`, `distinct` or `list` with `cell`; `when: "before"` or `"after"` keeps only the calls that entry of the record wrote, a plain method string being a `before` entry. An events path, `from` included, takes `when` wherever the record declares its method both before and after, and its `when` must name an entry the record declares; either fault is refused before the run. `caller: "<Assembly:Namespace.Type.Method>"` keeps only the calls with that frame in their caller chain, named as the recorder writes it: the assembly's name, then the type's full name, with an enclosing type joined by `+` and ``Name`N`` for a generic type (`Utility Mod:Utility_Mod.Main.OnUpdate`), a type a script compiled by its full name alone, a constructor as `Type.ctor`, a static constructor as `Type.cctor`, a coroutine or lambda as the method it comes from, an explicit interface implementation by its method's own name and a patched method as the original. Any other form is refused before the run. A `caller` that no loaded type declares a method, coroutine or lambda for, as the recorder names it (a misspelling, a generic type without its `` `N ``, or a game or mod type without its assembly), refuses each try's run before its first step, naming the closest, unless a step before its record declares a type of that name; then it is checked again at the record's turn, failing that step when it still doesn't resolve. `from.caller` is named and checked the same way. A `report.` or `saved.` array takes `count`, `values`, `distinct` or `list`.
- `cell` names the value an events or array aggregate reads: a call's `args.<i>` or `values.<name>`, either followed by `.<member>` or `.<index>` steps into its JSON, or a member path into each array element.
- `where` keeps the rows, calls or elements an aggregate runs over: one condition `{cell, op, value}`, or a list of conditions that must all hold, `to: {cell}` in place of `value` comparing two cells of the same row, call or element. On rows `cell` is a column of the record, the item's own by default; on events a call's cell as above, required, a missing or unreadable one reading as absent; on an array a member path of the element, the element itself by default. Any op but `approx` applies.
- `from` counts `at`, `frames`, `firstFrame`, `lastFrame` and an event's `first` and `last` in game frames from an anchor, negative before it: `{path: "rows.<record>.<column>", op, value}`, the first row of any record of the take meeting the condition, or `{path: "events.<record>.<method>", when, caller}`, that event's first call. An item whose anchor never holds does not hold, even under `absent`.
- `to` takes `at`, `agg`, `frames`, `when`, `caller`, `from`, `where` and `cell` as an item does.
- A frame read is in one of two units. A record-relative frame is an events path's `first` or `last` without `cell`, a rows path's `firstFrame` or `lastFrame` on any column, and `rows.<record>.frame` read by `at`, `first`, `last`, `min`, `max`, `mean`, `values` or `list`. An absolute game frame is `rows.<record>.gameFrame` read by those same reads. `from` moves only `at`'s row choice, `frames`, `firstFrame` and `lastFrame` and an event's `first` and `last`, never the value of a `frame` or `gameFrame` cell: `rows.<record>.frame` stays counted in its record under `from`, and `gameFrame` stays absolute. `span`, `count` and `distinct` of either column are durations and counts, in neither unit. An item whose `to` reads the other unit than the item does, whatever its `op`, `times`, `plus` or `to.play`, is refused before the run, as is a rows `where` condition comparing `frame` with `gameFrame` through `to.cell`. Compare with `rows.<record>.frame`; under `from`, read the other side as a frame position with the same `from`: `firstFrame` or `lastFrame` with a `where` picking the row, or an event's `first` or `last`. The same mix through a declared column, an event value, a saved value or a reported value is not caught: those carry no unit the grammar can see.
- `op` is `equals`, `notEquals`, `contains`, `notContains`, `<`, `<=`, `>`, `>=`, `approx` (with `tolerance`), `exists` or `absent`. The value compared with is `value`, or `to`: another value of the same take, or of another play's take on the same side (`to.play`), times `times` plus `plus`. When `to` reads another take, object references, saved ids and saved frames compare as a pair's outputs do, references and ids by order of first appearance and frames from their load; within one take, as written. `text` replaces the item's generated description. A rows cell reads as a number when it parses as one, `true` and `false` as booleans, an empty cell (a read of null) as null, a `pick: "all"` column's cell as its parsed JSON array, and anything else as its text, so a `""` compared with any other column's cell, in `value`, `where` or `from`, is refused before the run. A value that cannot be read does not hold, except under `absent`; a member the object lacks (`!absent`) counts as unread, in a row's cell, an event's cell and a `read` step's saved or reported value alike, while an `!absent` element of a `pick: "all"` list stays the string `!absent`. On an item without `from`, an `at` or `frames` past the take's rows holds under no op, `absent` and a `count` of 0 included, and its `seen` names the record's rows and the frame.
- A path, `from`, `where` or `cell` naming a record, column, event or event value the play's script does not declare, an `at` or `frames` outside the frames its record's `seconds` make on an item without `from`, a `saved.<name>` no step saves, a `report.` path where no step lifts a report, and a play with a `report: true` step and no `report.` item for a side it runs on, are refused before the run. A refused run lists every problem of every check file, each with its place in the file (`$.plays[0].expect[1]`), and runs nothing.

Each take's items, `{text, holds, seen}` with `seen` the value read, or a sentence saying the anchor never held or nothing was kept, land in its counted try's `play.json` as `expected`. `run.json` gets, for each play, a `comparisons` entry per compared output (`output`, `roles`, `same`, `differences`, `verdict` and the pair's `report`, plus `repeat` or `with`) and, for each take, its `expected` items with `text` and `holds`. `differences` is the first 50 difference lines of the output: the frame or event row, the column and each side's value. How a record, a report and `save` are written in a play's script is in [the test-script format](../.claude/skills/unity-inspector-test-scripts/references/script-format.md).

## Launch logs and known lines

Once a launch's game has ended, its player log, Unity Mod Manager log, game output and the BroMaker Issues its game listed are accounted. The logs' errors, warnings, exceptions (errors naming an `…Exception`) and floods (any other message logged 50 times or more) are grouped by source and by the frame each is credited to, and each group, and each Issue, is matched against the known lines. One that no known line matches is `new` and fails the run, as do a missing or cut log and an Issues list that could not be read. The Windows build of the game writes no player log and no game output, so a launch whose `loaded.json` names that `platform` accounts those two as absent, which fails nothing.

`knownLines` at the top of the check file lists known-lines files, relative to the check file. Every `scripts/checks/*known-lines.json` file of the server's repository loads for every check as well. A launch is accounted against the known lines of the check that started it and of every check with a try on it.

A known-lines file is a JSON list of lines, each `{id, source?, severity?, match, frame?, stack?, why}`, or an object `{patterns, lines}` whose `patterns` names regular expressions its own and every other loaded file's lines can use:

```json
[
  { "id": "dash-early-target", "source": "MyMod", "severity": "exception", "match": "^NullReferenceException: .*$", "frame": "^MyMod\\.Dash\\.Update$", "why": "The dash step fires before its target spawns" }
]
```

- `id`: `[a-z0-9-]{1,64}`, unique across every file loaded.
- `source`: the entry's source as `accounting.json` lists it, or an Issue's mod; a line without one matches any source.
- `severity`: `error`, `warning`, `exception`, `flood` or `issue`; a line without one matches log entries of any severity and Issues alike.
- `match`: a regular expression tested against the entry's whole message, never cut to a length.
- `frame`: a regular expression tested against the frame the entry is credited to, named as a `stack` frame is. A line with a `frame` never matches an entry with no credited frame, or an Issue.
- `stack`: a regular expression tested against the entry's whole stack, every frame's method name innermost first, joined by ` < ` (`Block.AddBlockPiece < DirtBlock.FirstFrame`), a frame Unity logs as `Type:Method` keeping its colon, and a frame of a method Harmony patched named as that method (`Map.RemoveProjectile`, never `…Map.RemoveProjectile_Patch1`); a native crash report's stack is its credited frame. Anchored at both ends, it can require a chain of game frames that a mod frame anywhere in the stack breaks. A line with a `stack` never matches an entry without frames, or an Issue.
- `why`: the cause.
- `patterns`: each name `[a-z0-9-]{1,64}`, unique across every file loaded, maps to a regular expression that compiles alone and names no other pattern. `(?&name)`, unescaped and outside a character class, in a line's `match`, `frame` or `stack` stands for that pattern as a group. `scripts/checks/known-lines.json` defines `game-frame`, one frame of the game's own, never a mod's or this server's, so a check's own file can use it too.

A known-lines file that does not parse, or a line or pattern that breaks these rules, is refused before the run, as is a line naming a pattern no loaded file defines.
