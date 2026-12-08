---
name: unity-inspector-csharp-scripts
description: Format, lifecycle and compiler limits of the C# scripts and code that the unity-inspector-mcp server compiles and runs inside Broforce through the Unity Inspector Mod. Use when writing, editing or debugging a C# script that execute_script runs or the scripts/csharp/ library holds, or C# code sent to execute_code; when a script's header, args, ScriptContext, Main() or Unload() need writing, when one fails to compile, run or unload, or when a script must run from the shell in the game's first seconds. Applies even when the user doesn't name the skill.
---

# Unity Inspector C# scripts

Paths below are relative to the server checkout. `scripts/csharp/` is the library of C# scripts that compile and run inside the game.

## Running a Script

`execute_script` takes a script's file name or its `// #name`, plus `args` for its arguments. A script outside `scripts/csharp/` runs by absolute path; it just won't show up in `list_scripts`. `compileOnly: true` compiles it without running it, to check for errors.

`run-script.js` runs one script from the shell as soon as the game answers, for a script that has to be running in the game's first few seconds. `--wait` keeps trying until the game is up, and `--new-token` waits for a token other than the one the file held when it started, so it can start before a relaunch.

```bash
node run-script.js --port <port> --token-file <file> [--host <host>] [--wait <seconds>] [--new-token] [--arg <key>=<value>]... <script>
```

## Script Format

Scripts are `.cs` files with optional comment-header metadata, which `list_scripts` reads:

```csharp
// #name Human-Readable Name
// #description What this script does and when to use it
// #tags comma, separated, tags
// #args paramName: Description of the parameter

public static class MyScript
{
    public static void Main()
    {
        var arg = ScriptContext.GetArg("paramName", "default");
        ScriptContext.Logger("Hello from script!");
    }

    public static void Unload()
    {
        // Undo what Main() did
    }
}
```

`Main()` runs the script and `Unload()` undoes it, and both are optional. Running a loaded script again unloads it first: `Unload()` runs and its patches and tracked GameObjects are removed, then `Main()` runs.

`ScriptContext` holds `Harmony` (the script's own Harmony instance, unpatched on unload), `Logger(msg)` (logs as `[Script:name]`), `GameObjects` (a `List<GameObject>` destroyed on unload), `Args` (a `Dictionary<string, string>` of the `args` passed) and `GetArg(key, defaultValue)`. `args` values arrive as strings, a non-string as its JSON text: `5`, `true`, `{"a":1}`.

- `Main()` and `Unload()` are each stopped at their next loop iteration once they have used 15 seconds of the game's main-thread CPU time.
- `ScriptContext.Harmony`, `GameObjects` and `Args` are null outside `Main()` and `Unload()`, so code that runs later (patches, coroutines, MonoBehaviours) keeps what it needs in a static field set in `Main()`.
- Opening the pause menu offline deactivates every GameObject not tagged `Unpausable`, and returning to the world map from it can lose an untagged `DontDestroyOnLoad` object for good, so tag a GameObject that outlives a scene `Unpausable`. `Time.time` keeps counting under the pause menu.

## Rules and Limits

- `Unload()` must fully undo `Main()`. `ScriptContext.Args` in `Unload()` holds the args of the run being unloaded.
- A script logging after `Main()` returns keeps `ScriptContext.Logger` in a field set in `Main()`: read later, it logs without the `[Script:name]` prefix. Never log through `UnityEngine.Debug.Log`: its output never reaches the Unity Mod Manager log.
- MonoBehaviours die on scene load unless marked `DontDestroyOnLoad`; `ScriptContext.GameObjects` handles cleanup, not persistence.
- `Object` is `UnityEngine.Object`. A bare `Main` is the Unity Inspector Mod's own; another mod's `Main` takes its full name or an alias.
- .NET 3.5: no `GetValueOrDefault`, `async`/`await`, `string.IsNullOrWhiteSpace` or `@$"` strings (use `$@"`), and `string.Join` needs a `string[]`, so call `.ToArray()` on a list first. No local functions either: use a delegate local.
- A public type wins over another assembly's internal type of the same name: `System.Tuple` is `mcs`'s, not `0Harmony`'s, and with `using Rewired;` a bare `Consts` is `Rewired.Consts`.
- Unity 2017.4: no `GameObject.TryGetComponent`, `Object.FindAnyObjectByType`/`FindObjectsByType` or `Random.onUnitCircle`; use `GetComponent` plus a null check, the `FindObjectOfType`/`FindObjectsOfType` family and `Random.insideUnitCircle`.
- Physics is 3D: `Physics`, `Collider`, `RaycastHit`, `BoxCollider`. The game and mods never use `Physics2D` or `Collider2D`, and mods never `Rigidbody2D`.
- The game's own `Math` class hides `System.Math` and has no `Min`, `Max`, `Log` or `Abs`: use `System.Math` or `Mathf`.
- The compiler rejects any reference to an enum a script or `execute_code` defined: use `int` constants or an enum from a mod DLL.
- A script can name other loaded scripts' types and `execute_code`'s latest declarations; a replaced or unloaded script's types are gone.
- `execute_code` input may open with `using` directives and type declarations before its statements; those declarations persist across calls, and are the only way its input adds a `using` or a type that outlives the call.
- On a member whose signature names an absent assembly or holds a function pointer, a `GetParameters`/`Invoke`-style read ends the game when it goes through a delegate, an `Expression` tree, a generic type parameter, or library code acting for the script, such as `Type.GetMethod` with a type list naming such a method.
- Stack traces name the script's methods but carry no file names or line numbers.

## Capturing Spawn Calls

`spawn-capture` writes to the log `read_log` reads, and its patches stay after it has logged `captureCount` calls, so unload it once you have the captures.
