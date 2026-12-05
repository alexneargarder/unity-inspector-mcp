# Builder contract

The contract a builder named in `BROFORCE_BUILD_CMD` implements. `node game.js check` calls it to build the commits a check's roles name.

`BROFORCE_BUILD_CMD` holds a command plus optional leading arguments, parsed with shell-style quoting, and the server appends the call to it, so the program name doesn't matter. With it unset, a check still runs on kept builds named by their folder and on folder roles, and a role named by a rev is refused before anything is built.

## The call

`build <repo> <rev> [--target <target> | --project <project>] [--with <kept build folder>]...`

- **`<repo>`**: the role's `repo`. A name with no path separator is passed as written, for the builder to find among its own repositories. One with a separator is a path, passed as an absolute path resolved against the check file's folder, such as a code fixture's repository kept with the check.
- **`<rev>`**: the role's value from the command line, or else its `commit` in the check file: any revision the repository resolves. An absolute path is never passed: the server reads it as a kept build's folder itself.
- **`--target <target>`**: the role's `target`, the goal the repository builds. **`--project <project>`**: the role's `project`, a project file relative to the repository, built in place of a target. The server passes at most one of them, and neither when the role names neither.
- **`--with <kept build folder>`**: one for each role the role's `with` lists, in that order, naming that role's kept build, whose libraries the build compiles against.
- The server calls the builder for a role once every role its `with` lists has its kept build, and starts every call whose inputs are ready at once, so the builder takes concurrent calls, calls with the same arguments included. A check's builds make one call per distinct argument list.
- The call runs in the server's environment with stdin closed, and the server waits for it with no time limit.

## Exit status

- **0**: the build is kept. stdout holds the kept build's record, the JSON object its `kept-build.json` holds, and nothing else.
- **1**: the build failed. stderr names the failed build's kept log at the end of a line, after whitespace or alone on it, as an absolute path ending in `.log` that may hold spaces but never a space followed by `/`. The server quotes the last 20 lines of stderr, and the path of the first such line when they don't show it, and ends the run before any launch.
- **2**: bad input, such as a rev the repository cannot resolve or a `--with` the builder cannot use. The server quotes stderr, naming the role, and the run ends as a usage error.
- Any other exit, a builder that cannot start, or a record the server refuses fails the run as exit 1 does.
- After any failure the server starts no further call, lets the running calls finish, and names every failure.

## Kept builds

- Calls with the same inputs (the arguments, the commit and whatever else the builder keys on) return the same kept build without building again.
- A kept build never changes once written: its record and every file in its folder stay as they are for as long as it exists.
- Its folder holds `kept-build.json` and, for each mod it installs, `UMM/<kind>/<folder>/`.
- The server reads only `kept-build.json` and takes no lock.

## The record

The server reads these fields and refuses a record whose fields don't take these forms. Any other field is the builder's own.

- **`recordVersion`**: `1`.
- **`id`**: a non-empty string naming the kept build. The run's results record it, and name a kept build given by its folder with it.
- **`path`**: the kept build's absolute folder, holding `kept-build.json`. The results record that file's sha256, a role compiling against the build gets the folder as its `--with`, and the game is composed from the mod folders under it. For a build named by its folder on the command line, the server uses that folder in place of `path`.
- **`commit`**: the 40-character lowercase hex commit built, which the results record for the role.
- **`dirty`**: a boolean, true only when the sources built differ from `commit` in a file other than the build files `buildFiles` names. The results record it beside the commit.
- **`buildFiles.overlaid`**: a boolean, true when build files other than the commit's own were laid over it. **`buildFiles.templatesCommit`**: the 40-character lowercase hex commit of those build files, required when `overlaid` is true. The results record it as the build's overlay, or null when nothing was overlaid.
- **`mods`**: at least one item, each with **`kind`**, `Mods` or `BroMaker_Storage`, and **`folder`**, one folder name. Each item's `UMM/<kind>/<folder>/` under `path` (or the folder named on the command line) becomes `<kind>/<folder>` in the game the check launches, in the record's order. Two roles of one side whose builds install the same folder are refused.
- **`mods[].files`**: every file in that mod folder, DLLs included, each with **`path`**, relative to the mod folder and `/`-separated, and **`sha256`**, 64 lowercase hex characters; a DLL also with **`mvid`**, its module version id as a lowercase GUID with hyphens, or null for a DLL with no CLI metadata. These are the identity each composed file and loaded DLL is checked against.
