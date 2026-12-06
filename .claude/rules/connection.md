---
paths:
  - "index.js"
  - "lib/unity-client.js"
  - "test/support/stub-server.js"
  - "test/placed-instance.test.js"
  - "test/simulate-input.test.js"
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

- `commandTimeout()` in `lib/unity-client.js`, keyed by mod command, is the mod's worst-case reply for the command plus 2s; a new mod command or a changed mod budget updates it.
- Under a clip run's or a sweep's lockstep the mod runs a `simulate_input` plan's frames inside the request, for up to 120s, before it answers.
- The mod answers a request it could not parse with a null `id`.

## Cancellation

- An abort drops the call's queued commands and releases it from the command the mod is running, which drops the socket unless the connection holds state the mod ends when its connection closes; then the command stays on the wire and its reply is discarded. A new such state joins `#holdsLiveState()`.
- A canceled call sends nothing more but its cleanup, which still runs: commands sent after the abort run normally.
- New waits use `within()` and `pause()` in `index.js`, which wake on the signal.
