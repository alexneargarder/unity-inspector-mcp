---
paths:
  - "index.js"
  - "lib/unity-client.js"
  - "lib/remote-files.js"
  - "lib/game-process.js"
  - "lib/animation-capture.js"
  - "lib/clip-recording.js"
  - "lib/script-library.js"
  - "test/placed-instance.test.js"
---

# Remote game target

- An instance whose endpoint record has an address (`config.placed.host`, never `config.remote`) takes a remote target's screenshot pulls, log mirrors, `run_test_script` log refreshes and `capture_animations` folder handling, and nothing else of it.
- `config.remote` is also set, with `fromEnv: true`, on the `steam` target when `UNITY_INSPECTOR_HOST` names another machine outside WSL; only `config.declared` marks a remote declared with `launch_game`.
- `REMOTE_GONE_MESSAGE` (`lib/unity-client.js`) matches every remote connection failure message but the connect timeout's, and `run_test_script` reads a match as the game gone: reword a message and the pattern together.
- Never take an endpoint record's running state as proof the game is up.
- Read, sync or delete a log mirror only inside `withLogMirrors()`, which queues per endpoint.
- A mirror's mtime is the game file's: the log choice ranks candidates by mtime.
- Every game process of an OS user shares `temporaryCachePath`, so a game-side capture folder is keyed by game process id and claim token (`REMOTE_CAPTURE_DIR`).
- Once the capture script has started, the sweep's `finally` writes this run's lease over the sweep entry before the teardown's unload, so the slot never reads free while the server fetches.
- A sweep's or clip's fetch sends its commands through `leasedClient()` and has no deadline of its own.
