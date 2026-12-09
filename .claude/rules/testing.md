---
paths:
  - "scripts/tests/**"
  - "scripts/checks/inspector-set-*"
---

# Testing

## In-game set

Before its PR, a tool change runs `npm test` and the set from its branch's checkout: `node game.js check scripts/checks/inspector-set-*.check.json --instances 3 --out <new folder>`. Run a single script by hand with `run_test_script` on a game of your own: this session's instance where instances are configured, never a game someone else is using.

The set's checks fail whenever a launch logs an entry, its plays that cause errors on purpose included. A change meets the set's bar when every play is complete with every `expect` holding, with no recovery, no leftover, no missing or cut log and no Issues read that did not complete, every launch's loaded builds proven, and the change's report tracing each accounted entry to its cause.

- Add a new in-game script as a play in one of `scripts/checks/inspector-set-*.check.json`, keeping each check file's play order so every play starts where the play before it leaves the game.
- Start a script run by hand in campaign 0 level 2 (`go_to_level {campaignIndex: 0, levelIndex: 1}`).
- The table's Control Enemies Mod needs apply only to a script run by hand.
- A test leaning on one store's behavior checks `build.store` with `game_state` before its run, or an `execute_code` step reading `Application.dataPath`.

| script | needs |
|---|---|
| any play of an `inspector-set-*.check.json` | Utility Mod enabled with go to level on startup on, campaign 0 level 2 (`goToLevelOnStartup`, `campaignNum` 0, `levelNum` 1) |
| `bros.json` | Swap Bros Mod with BroMaker enabled and `alwaysChosen` on; Cobro, Test_Rambro, Bronobi, R.J. Brocready and Test_LegacySpriteKey installed and unlocked; Control Enemies Mod disabled, or its spawn-as-enemy off |
| `game-states.json` | Swap Bros Mod; BroMakerLib; a current save slot holding a campaign that is not IronBro; Control Enemies Mod disabled, or its spawn-as-enemy off |
| `player-states.json` | Swap Bros Mod; BroMakerLib; the second player slot empty; Control Enemies Mod disabled, or its spawn-as-enemy off |
| `execute-code-shapes.json` | RocketLib; BroMakerLib with Cobro; Swap Bros Mod |
| `execute-code-errors.json` | BroMakerLib and RocketLib |
| `scripts-lifecycle.json` | RocketLib; BroMakerLib; Swap Bros Mod |
| `inspection.json` | Swap Bros Mod; BroMakerLib |
| `spawning.json` | Swap Bros Mod; BroMakerLib; Utility Mod enabled with `disableEnemySpawn` on; campaign 16 |
| `input.json` | Swap Bros Mod; BroMakerLib with Furibrosa installed; RocketLib; Utility Mod; a current save slot holding a campaign that is not IronBro; Control Enemies Mod disabled, or its spawn-as-enemy off |
| `levels.json` | Swap Bros Mod; BroMakerLib; Utility Mod enabled with `disableEnemySpawn` on; a save slot holding a campaign that is not an IronBro run; Control Enemies Mod disabled, or its spawn-as-enemy off |
| `library-scripts.json` | RocketLib; a vanilla bro for player 1; Control Enemies Mod disabled, or its spawn-as-enemy off |
| `capture-helpers.json` | Swap Bros Mod; BroMakerLib with Imperator Furibrosa and Brostbuster installed, Brostbuster's only-certain-skins option off; Utility Mod with level-edit replay on and a saved edit placing a test dummy in campaign 0 level 2; the second and third player slots empty; Control Enemies Mod disabled, or its spawn-as-enemy off |

## Rule for changes

An in-game script follows the `unity-inspector-test-scripts` skill's Writing a script rules 1, 2, 3 and 7, and one that loads levels rules 4 and 5 too.
