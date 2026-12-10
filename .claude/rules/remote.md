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
  - "test/support/remote-fs.js"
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
- A sweep's or clip's fetch renews its claim's lease only through its reads: register every file it reads with the lease. It has no deadline of its own.

## Remote file transfers

`remote-files.js`'s game-side code and reader:

- The code writes `System.IO` names in full, quotes every path through `csString()`, declares no generic type or enum, and opens the game files it reads with `FileShare.ReadWrite` (`openShared()`).
- A read's result is one string, never an array: a result array is cut at 100 items.
- Change the stub mod in `test/support/remote-fs.js` together with what a builder's C# does.
- **Reads compile nothing**: every chunk is a member read of the resident reader (`readerCode()`, `READER_TYPE`) through `inspect_component`, one `TRANSFER_MAX_BYTES` each. Once the reader is installed, log syncs and screenshot pulls send no `execute_code`, and a clip's or sweep's fetch sends no compile per chunk.
- A member path's segments are `int` indexes from 0 to 2^31 − 2, since the reader's lists hold `int.MaxValue` items: carry a log offset as two 30-bit segments, or as a distance back from an `end` so carried.
- The registrations' `object[]` layout in `READS_SLOT` is written by `register()` and read by `readerSource()`: change both, and `READ_FIELDS`, together.
- `screenshotHandle()` and the reader's `NameHandle` are one hash: change both together.
- Keep the reader component fieldless and its members private static; its getters catch every exception and answer a failure as a string starting with `!`.
- No registration expires: each operation drops its own on every end path it controls, an unanswered command excepted.
