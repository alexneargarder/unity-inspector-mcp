---
paths:
  - "lib/check/accounting.js"
  - "lib/check/issues.js"
  - "lib/check/runner.js"
  - "lib/includes/BroMakerIssues.cs"
  - "lib/log-delta.js"
---

# Check logs

- The `BroMakerIssues` include reaches BroMakerLib only by reflection: a game without BroMakerLib, or with one older than `BMLogger.GetIssues`, must still compile it.
- `BroMakerIssues.Entries()` returns BroMakerLib's live list, never a copy; `Read()`'s JSON and `readIssues()` change together.
- BroMakerLib commits queued Issues once a frame: the Issues read answers only from a frame after the one it started in.
- Every accounted entry and Issue fails its launch: add no way to pass one, and never narrow what is accounted.
- Some UMM lines reach `Player.log` alone: take `Log.txt`'s entries out of `Player.log`'s prefixed ones one for one, by source and message, never dropping those wholesale.
- Unknown is never a pass: a log accounting could not read, or an Issues read that did not complete, leaves the run not ok, except the Issues of a game with no BroMakerLib Issues API and the player log and output of a game whose loaded-builds read named the Windows player.
