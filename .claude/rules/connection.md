---
paths:
  - "index.js"
  - "lib/unity-client.js"
  - "test/support/stub-server.js"
  - "test/placed-instance.test.js"
  - "test/simulate-input.test.js"
  - "lib/lockstep.js"
  - "lib/script-library.js"
  - "lib/clip-recording.js"
  - "lib/animation-capture.js"
---

# Connection

## Handshake

- Read the token file after the TCP connect completes and before the hello, fresh on every connect, never cached.
- With no token the hello still goes out with `token: null`, so the mod's reply decides the refusal.
- One connect timeout covers the connect and the hello.
- The instance's token search never takes `UNITY_INSPECTOR_TOKEN_FILE`; a placed instance reads its endpoint record's `tokenFile`, the record read again just before the hello.
- The user's game's token search re-derives the running game's folders (`gameDataLocations()`) at every connect. `playerLogPaths()` builds its candidates from the same `unityDataDirs()`, so a new folder goes there.
- `HANDSHAKE_PROTOCOL` is the mod's too: change them together.

## Timeouts

- Keep each `commandTimeout()` value (`lib/unity-client.js`) above the main-thread CPU time the mod can spend on its command: its CPU-time limits plus every frame it waits for, at no less than 1/30s a frame. A new mod command or a changed mod limit updates it.
- Keep `NO_PROGRESS_MS` (`lib/unity-client.js`) at least the mod's `NoFrameLimitMs` plus one progress period.
- Time out a command not sent with `wallDeadline` on silence only after `NO_PROGRESS_MS` with no byte from the game, re-arming on every data event on its socket, and judge a fired silence timer only after a `setImmediate`.
- Pass the time left to a wait's own end as a command's `budgetMs`, and keep its `timeoutMs` the command's CPU allowance.
- Keep each lease a fetch renews only through its reads at least `NO_PROGRESS_MS` plus one read's `commandTimeout()`.
- Pass `wallDeadline: true` only for a deadline the server process's own end sets.
- Under a clip run's or a sweep's lockstep the mod runs a `simulate_input` plan's frames inside the request, for up to 120s of frames at the greater of 30 a second and the plan's capture rate, before it answers.
- Send every lockstep `advance` through `advancePace()` (`lib/lockstep.js`).
- Call `holdStandby()` and `dropStandby()` (`index.js`) around every activity `shutdownServer()` tears down. Send its teardowns over the standby while the standby is connected and either a command is in flight or `unityClient` is not connected.
- Keep the run's teardown and the sweep's teardown in `shutdownServer()` one `execute_code` each, sent with `runToEnd: true`; send lockstep's `end` apart, over the client that began lockstep.
- The mod answers a request it could not parse with a null `id`.

## Cancellation

- An abort drops the call's queued commands and releases it from the command the mod is running, which drops the socket unless the connection holds state the mod ends when its connection closes; then the command stays on the wire and its reply is discarded. A new such state joins `#holdsLiveState()`.
- A canceled call sends nothing more but its cleanup, which still runs: commands sent after the abort run normally.
- New waits use `within()` and `pause()` in `index.js`, which wake on the signal.
