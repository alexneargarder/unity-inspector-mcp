---
paths:
  - "lib/check/**"
  - "lib/includes/LoadedBuilds.cs"
---

# Check runner

## The runner

- Run every runner handler through `judge()`.
- A play's sides come from `playSides()` (`format/check-file.js`); never read a play's `on` or `notOn` directly.
- Run one `afterStop` per recorded launch, a launch whose call failed included, and only once a game that may still run is stopped.
- Pass `cancellable: false` to every call the run's end makes.
- Start every game server with `startGameServer({ uncutReplies: true })`.
- A run runs from its code copy (`copyServerCode()`): find every server file it reads by the module's own location, and keep each file the runner or the run's servers read at run time under one of `CODE_COPY_PATHS`.
- Start no play on a launch until `launch_game` has answered success.
- Reserve a launch's `n` before the launch call's first await.
- Copy every file a run keeps out of an instance and its server before that instance's `stop_game { remove: true }` and the server's end.
- Every change that can open a queue to a waiting instance wakes it through `changed()`, never a timed poll.
- An instance's launch words are the check's `launch` words (`comp.words`), never the `--build-set` the runner adds.

## Proof of loaded builds

- Read the `*.mod.json` manifests from the composition entry's `folder`, never the receipt's `path`.

## The format

- `validateFramesTsv()` and `validateEventsTsv()` (`format/frames.js`) hold the format's column lists: change them with the recorder's `frames.tsv` and `events.tsv`.
