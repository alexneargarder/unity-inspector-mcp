---
paths:
  - "test/placed-instance.test.js"
---

# Input-class matrix: server tests of an instance on another machine

## Every tool

| | class | covered by |
|---|---|---|
| N | an endpoint record: read by the declared remote's rules, carried as `placed` on the memoized config, never `remote`; out of reach with or without an address | PL `an endpoint record is read by the declared remote's own rules`, `the record is carried on the memoized config as placed, never remote, and updated in place`, `an instance with a record is out of this machine's reach, address or none, and never a declared remote` |
| N | an endpoint record's liveness and ownership; no process read or signal but the watcher's stat | PL `liveness comes from the record: up with a live watcher runs, anything else is unknown, and no record is the local scan`, `a record is a game this instance owns, so the claim runs with no game in the process table`, `no tool reads the process table but the watcher's stat, or signals anything, for an instance with a record` |
| N | an endpoint record during a command or after a close: removed, `lost`, a dead watcher, malformed; removed before the crash poll looks; the 6 s settle; `lost` before the close | PL `a record removed during a command is the game gone, in the crash wording`, `a record gone lost, a dead watcher or a malformed record during a command gives no crash verdict`, `a close is settled by rereading the record for up to 6s, so a removal inside that reads as a crash`, `a record removed as the connection closes, before the crash poll first looks, is the settle's crash verdict`, `a record that turns lost in the settle after a close is quoted, with no crash wording`, `a close on a record that already reads lost is answered at once, not after the settle` |
| N | an endpoint record's socket; a connect that fails, a close during the hello; a vanilla game's record, a broken one | PL `the socket is keyed on the record's host, so a local game on the same port number gets a fresh one`, `a connect that fails, and a close during the hello, name the launcher and quote the record`, `a vanilla game's record answers every game tool in the vanilla wording, its relaunch one the gate accepts, after a restart too`, `a record that cannot be used, and a vanilla game's record gone lost, name the record in every reply` |
| N | an endpoint record removed or turned `lost` between two commands of one call: a refused connect, a connect timeout, a token refusal, a vanilla game's no-port reply | PL `a connect failing after the record went, between two steps of one run, is the local not-running wording and the game gone`, `a connect failing after the record turned lost, between two steps of one run, quotes lost and its reason`, `a connect that times out after the record changed, with no re-point between, is worded from the record as it stands`, `a token refused after the record changed, with no re-point between, is worded from the record as it stands`, `a vanilla game's record that changed with no re-point between is quoted as it stands, and once gone no record is named` |

## Connection handshake

| | class | covered by |
|---|---|---|
| N | an endpoint record's token: its `tokenFile` reread on every connect; refused until the launcher's copy lands; missing or malformed | PL `the client goes to the record's address with the token from its tokenFile, read again on every connect`, `a token refused between the game's token change and its copy names tokenFile, and the next command after the copy is ready`, `a token file missing or malformed is worded for the launcher's copy, never the token file setting` |

## game_state

| | class | covered by |
|---|---|---|
| N | an instance with an endpoint record: `remote` from its address, none from a vanilla game's | PL `game_state names the record's address beside the instance, and nothing for a vanilla game's record` |
| N | `runningInstances`: a running row with a null `port`; one carrying `host`, `state` and `reason` | PL `a running instance the launcher lists with a null port is running with no port`, `a listed instance carrying host, state and reason is read for its id, running, port, last_launch and stale alone` |

## take_screenshot

| | class | covered by |
|---|---|---|
| N | an instance whose endpoint record has an address: pulled, with `gamePath` | PL `a screenshot of a game on another machine is pulled here, its reply naming the game's own path` |

## launch_game

| | class | covered by |
|---|---|---|
| N | a record the launch wrote, its token refused until copied; one older than the spawn; a local instance's port file | PL `a launch that writes an endpoint record answers on the record's address, with its token`, `launch_game's readiness poll waits out a token refusal`, `an endpoint record older than the launch is an earlier run's and is not taken`, `a port file written since the spawn is still taken for a local instance` |
| N | a `restart_server` in the middle of a launch | PL `a launch outlives a restart_server in its middle: never signaled, its stderr drained, the launcher's lock quoted, its record adopted` |
| C | `restart` on an instance with a record: the stop stopping or not | PL `restart on an instance with a record stops it through the launcher first, and launches nothing when that stop did not stop` |
| C | `restart` on an instance with no record whose stop leaves a `lost` one | PL `a restart of an instance with no record whose stop leaves a lost one launches nothing, saying the stop could not be confirmed` |
| N | a `lost` record, settled or refused by the launcher; one whose inspector does not answer | PL `a plain launch on a lost record goes to the launcher, which settles it or refuses in its own words`, `wait_for_game and a plain launch on a record whose inspector does not answer name the launcher and quote the record` |
| C | `vanilla` on another machine: a record written since the spawn, an older one, one reading `lost` | PL `a vanilla launch takes only an endpoint record written since its spawn to confirm its game started`, `a vanilla launch whose record reads lost confirms no start, quoting the record rather than process detection` |
| C | a launch word in `launchArgs`, then a restart without it | PL `a launch word in launchArgs reaches the launcher and is recorded, so a restart without it is refused, never as a declared remote` |

## stop_game

| | class | covered by |
|---|---|---|
| C | an endpoint record: stopped, the other machine unreachable, an exit 0 leaving it; `remove` after each; a vanilla game's | PL `stop_game stops an instance on another machine through the launcher: an exit 0 with the record gone is a stop`, `a stop that cannot reach the other machine is unknown, quoting the launcher, with no signal and the record left lost`, `a stop that exits 0 but leaves the record is unknown, naming the record`, `stop_game { remove: true } skips the remove after a stop that failed, and removes after one that stopped`, `stop_game and stop_game { remove: true } stop and remove a vanilla game on another machine through the launcher` |
| C | no record at the stop's start, the launcher's stop leaving a `lost` one: exiting non-zero, `remove` after it, exiting 0; a launch still running that the stop cut off | PL `a stop of an instance with no record whose launcher stop leaves a lost one is unknown, keeps the claim and removes nothing`, `a stop of an instance with no record that exits 0 but leaves a lost one is unknown, not a tidy-up`, `a stop_game during a launch_game, whose cut-off launch leaves a lost record, is unknown and keeps the claim` |

## wait_for_game

| | class | covered by |
|---|---|---|
| N | an endpoint record written mid-wait; one whose inspector does not answer | PL `wait_for_game reads the record again on every attempt, so one written mid-wait is answered`, `wait_for_game and a plain launch on a record whose inspector does not answer name the launcher and quote the record` |
| N | a token refused with an endpoint record: copied mid-wait or never; its file missing or malformed; a local instance, a declared remote | PL `wait_for_game begun between the game's token change and its copy waits for the copy, with no token failure reaching the caller`, `wait_for_game waits out a missing or malformed token file`, `wait_for_game whose token copy never lands ends at its deadline in the launcher's token wording`, `a local instance and a declared remote still end the wait at the first token refusal` |

## capture_animations

| | class | covered by |
|---|---|---|
| N | an endpoint record's address: no `gameOut`, the game's own folder, `game-gone` when it goes | PL `capture_animations on a game on another machine takes no gameOut, sweeps in the game's own folder, and ends game-gone when the record goes` |

## read_log

| | class | covered by |
|---|---|---|
| N | an endpoint record: the mirror at its address, a new one, the copied logs once it goes; a vanilla or broken one | PL `read_log reads the mirror keyed by the record's address, starts again at a new address, and reads the copied logs once the record is gone`, `read_log on a vanilla game's record, or one that cannot be used, says its logs arrive here within about a minute after it ends` |
| N | an endpoint record gone and the copied logs not there yet | PL `read_log once the record is gone and the logs are not copied yet says they arrive within about a minute after the game ends` |

## restart_server

| | class | covered by |
|---|---|---|
| N | an instance on another machine | PL `restart_server and a crash respawn adopt the instance from its directory and record, and claim it` |

## run_test_script

| | class | covered by |
|---|---|---|
| N | an endpoint record gone mid-run | PL `a run_test_script whose record goes mid-run carries the mirror's delta as of its last good sync and the crash log from launch.log` |
