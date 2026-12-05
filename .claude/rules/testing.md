---
paths:
  - "scripts/tests/**"
---

# Testing

A tool change runs the set, `npm test` plus the in-game scripts below on a game of one's own, before its PR.

## Running the set

### In-game scripts

Run each script below with `run_test_script` on a game of your own: this session's instance where instances are configured, never a game someone else is using.

- A check of a server branch runs the set in three groups at once, each in its own subagent through its own `node game.js serve` started in the background from that branch's checkout, running its scripts back to back; copy out the results and screenshots to keep before `stop` (`game-cli.md`).
  - **A:** `execute-code-errors`, `input`
  - **B:** `scripts-lifecycle`, `levels`, `bros`, `library-scripts`, `capture-helpers`
  - **C:** `execute-code-shapes`, `player-states`, `inspection`, `game-states`, `spawning`
- Start each script in campaign 0 level 2 (`go_to_level {campaignIndex: 0, levelIndex: 1}`).

| script | needs |
|---|---|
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

1. A tool change adds a step in an in-game script for every branch in the mod and every game state it introduces.
2. An in-game script follows the `unity-inspector-test-scripts` skill's Writing a script rules 1, 2, 3 and 7.
3. A script that loads levels follows the `unity-inspector-test-scripts` skill's Writing a script rules 4 and 5.
