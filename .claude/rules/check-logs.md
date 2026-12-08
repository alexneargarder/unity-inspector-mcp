---
paths:
  - "lib/check/accounting.js"
  - "lib/check/issues.js"
  - "lib/check/format/accounting.js"
  - "lib/check/runner.js"
  - "lib/includes/BroMakerIssues.cs"
  - "lib/log-delta.js"
---

# Check logs

- The `BroMakerIssues` include reaches BroMakerLib only by reflection: a game without BroMakerLib, or with one older than `BMLogger.GetIssues`, must still compile it.
- `BroMakerIssues.Entries()` returns BroMakerLib's live list, never a copy; `Read()`'s JSON and `readIssues()` change together.
- BroMakerLib commits queued Issues once a frame: the Issues read answers only from a frame after the one it started in.
- Never let entries whose known-line verdict differs share an accounting group.
- When a change alters how `groupEntries` builds a credited frame or a stack, update in the same change the `frame` or `stack` of every known line in a `scripts/checks/*known-lines.json` file it would stop matching.
- Some UMM lines reach `Player.log` alone: take `Log.txt`'s entries out of `Player.log`'s prefixed ones one for one, by source and message, never dropping those wholesale.
- Unknown is never a pass: a log or Issues list accounting could not read leaves the run not ok, except the Issues of a game with no BroMakerLib Issues API, gone or never run, and the player log and output of a game whose loaded-builds read named the Windows player.
