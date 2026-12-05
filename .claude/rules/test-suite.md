---
paths:
  - "test/**"
---

# Test suite

Put shared stubs in `test/support/`. Every test file imports `test/support/session.js` first, before `index.js` or anything under `lib/`; a test that wants a setting it clears or overrides sets a temp value of its own and restores it.

- **An instance**: a test that wants one sets its own session id and calls `useStubLauncher()` with a launcher from `writeStubLauncher()` in `test/support/stub-launcher.js`, and `writeStubStopCommand()` gives a user's-game stop. Control files under the instances root drive the stub's launches and stops; `writeStubLauncher()`'s script names each. A test launching into an instance that already exists seeds it with `seedInstanceDir()`.
- **Fences**, under the `UNITY_INSPECTOR_TEST` marker `session.js` sets:
  - **Steam**: a unit test wanting a Steam launch's shape passes its own `env` object and every lookup and only resolves it; one driving the wait through `launch_game` points `setLaunchResolver()` at such a resolve with a stub `steam.sh` in a fixture root, or for a Flatpak r2modman profile with the resolve's `command` replaced by a stub script.
  - **Signals**: a test that reaches a stop injects `kill` (`setKillSignaler()` or the `kill` option), and off Linux also `run`.
  - **The port**: a test that would clear `UNITY_INSPECTOR_PORT` restores `NO_LISTENER_PORT` instead.
  - **The process table**: `defaultProcReader()` throws, and a caller that swallows the error reads detection as unavailable. A test whose outcome turns on whether a game is running reads a fixed table on Linux — `setProcReader(fakeProcReader(...))` from `test/support/fake-proc.js`, `fakeProcReader({})` for none, `conditionalProcReader()` for a game that appears once its launch has run, or an injected `isRunning` — and a test that must read the real one opts in with `setProcReader(createProcReader())` and checks for a game before and after.
- **The wrapper**: `test/support/wrapper-harness.js` drives `wrapper.js` against `index.js` or against `test/support/fenced-server.js`, which runs `index.js` with a fixed process table holding only the process `FENCED_SERVER_WATCH` names.
- **A fake mod** comes from `startStubServer()` or `fakeInspector()`, whose `hello` option sets its answer to the hello (`answerHello()` in `test/support/stub-server.js`); a command handler never sees the hello. A remote game's files come from `fakeRemoteFs()` in `test/support/remote-fs.js`. A port a connect must find refused comes from `refusedPort()`, and a stub on `127.0.0.2` whose port must refuse on `127.0.0.1` from `startStubBesideLoopback()`.
- **Waits and cleanup**: a test waits on state with `until()` from `test/support/until.js`, passing it the test context, or a number only where that limit is what the test checks or the wait is in the test's cleanup. A test ends in its own cleanup any server work it started, which `cancelAtEnd()` from the same file does for a call taking a signal, and `callCapture()` against a `toolStub()`, both from `test/capture-animations.test.js`, does for a `capture_animations` sweep; a test running several sweeps takes its timeout from `sweepCeiling()` in `test/support/capture-probe.js`.
