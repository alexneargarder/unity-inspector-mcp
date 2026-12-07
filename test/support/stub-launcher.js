import fs from 'fs/promises';
import net from 'net';
import path from 'path';

import { NO_LISTENER_PORT, NO_OP_LAUNCH_CMD } from './session.js';
import { serveConnection } from './stub-server.js';

// The launcher's own game root, which it reports as `root` and the server has no use for: instances
// live under `instancesRoot`, and a server that confused the two would derive every path from here
export const STUB_GAME_ROOT = '/opt/stub-launcher/game';

// A launcher that meets the launch contract and starts no game
export async function writeStubLauncher(binDir, instancesRoot) {
  const script = path.join(binDir, 'stub-launcher');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(script, `#!/bin/sh
root="\${STUB_INSTANCES_ROOT:-${instancesRoot}}"
stamp() { printf '[2026-01-02 03:04:05] %s\\n' "$1" >> "$dir/launch.log"; }
printf '%s\\n' "$*" >> "$root/calls.log"
# The shell that started the server deletes its temp dir while this call runs: tmp-vanishes-on holds the verb and that dir
if [ -s "$root/tmp-vanishes-on" ]; then
  read -r verb gone < "$root/tmp-vanishes-on"
  [ "$3" = "$verb" ] && { rm -f "$root/tmp-vanishes-on"; rm -rf "$gone"; }
fi
# A launcher that writes a temp file, as one calling mktemp does, fails once the temp dir it was handed is gone
if [ -f "$root/needs-tmp" ]; then t=$(mktemp) || exit 1; rm -f "$t"; fi
vanilla=0
for arg in "$@"; do [ "$arg" = --vanilla ] && vanilla=1; done

# A launch that places its game on another machine: the token copy first, then the record, replaced whole
write_endpoint() {
  if [ -f "$root/endpoint-malformed" ]; then
    cat "$root/endpoint-malformed" > "$dir/endpoint.tmp"
  else
    fields=""
    if [ -s "$root/endpoint-port" ] && [ "$vanilla" = 0 ]; then
      mkdir -p "$root/tokens"
      token_file="$root/tokens/$id.token"
      (umask 077; cat "$root/endpoint-token" > "$token_file.tmp") && mv "$token_file.tmp" "$token_file"
      host=$(cat "$root/endpoint-host" 2>/dev/null || printf 127.0.0.1)
      fields="\\"host\\":\\"$host\\",\\"port\\":$(cat "$root/endpoint-port"),\\"tokenFile\\":\\"$token_file\\","
    fi
    state=$(cat "$root/endpoint-state" 2>/dev/null || printf up)
    reason=""
    [ -s "$root/endpoint-reason" ] && reason=",\\"reason\\":\\"$(sed 's/[\\"\\\\]/\\\\&/g' "$root/endpoint-reason")\\""
    printf '{%s"watch":"%s","state":"%s"%s}\\n' "$fields" "$(cat "$root/endpoint-watch")" "$state" "$reason" > "$dir/endpoint.tmp"
  fi
  # A record an earlier run left behind, as far as its modification time tells
  [ -f "$root/endpoint-stale" ] && touch -d "@$(($(date +%s) - 60))" "$dir/endpoint.tmp"
  mv "$dir/endpoint.tmp" "$dir/endpoint"
  # The game's token changes after the launch, and the watcher copies it once endpoint-token-copy appears
  if [ -f "$root/endpoint-token-late" ] && [ -n "\${token_file:-}" ]; then
    (
      waited=0
      while [ ! -f "$root/endpoint-token-copy" ] && [ "$waited" -lt 600 ]; do sleep 0.1; waited=$((waited + 1)); done
      if [ -f "$root/endpoint-token-copy" ]; then
        (umask 077; cat "$root/endpoint-token-late" > "$token_file.tmp") && mv "$token_file.tmp" "$token_file"
      fi
      : > "$root/endpoint-token-copied"
    ) </dev/null >/dev/null 2>&1 &
  fi
}

# What a launcher that cannot reach the other machine does to the record: it reads lost, saying why
mark_lost() {
  "${process.execPath}" -e 'const fs = require("fs"); const [file, reason] = process.argv.slice(1); const record = JSON.parse(fs.readFileSync(file, "utf8")); fs.writeFileSync(file + ".tmp", JSON.stringify({ ...record, state: "lost", reason }) + "\\n"); fs.renameSync(file + ".tmp", file);' "$dir/endpoint" "$1"
}

# A record for a modded game the launcher can no longer confirm, written whether or not one was there
write_lost() {
  printf '{"host":"127.0.0.1","port":%s,"tokenFile":"%s","watch":"999999999 1","state":"lost","reason":"%s"}\\n' "$(cat "$root/endpoint-port" 2>/dev/null || printf 9850)" "$root/tokens/$id.token" "$1" > "$dir/endpoint.tmp"
  mv "$dir/endpoint.tmp" "$dir/endpoint"
}

while [ "\${1#-}" != "\${1:-}" ] && [ "$1" != --help ] && [ "$1" != --args-help ]; do shift; done

case "$1" in
  --help)
    [ -f "$root/slow-help" ] && sleep 2
    # Outlasts the probe budget the test sets
    [ -f "$root/hang-help" ] && exec sleep 5
    # A --help that could not answer settles nothing, and is asked again
    [ -f "$root/help-fails" ] && exit 3
    # The next <help-fails-count> asks fail as that one does, and the one after answers
    if [ -s "$root/help-fails-count" ]; then
      left=$(cat "$root/help-fails-count")
      [ "$left" -gt 0 ] && { printf '%s' "$((left - 1))" > "$root/help-fails-count"; exit 3; }
    fi
    printf 'Usage: stub [profile] [options]\\n'
    # One that answers and names no instance mode is a launcher without one, for good
    [ -f "$root/no-instance-mode" ] || printf '  stub instance <id> <cmd>   launch, stop, status or remove an agent instance\\n'
    printf '  --args-help   print the launch arguments this launcher accepts\\n'
    exit 0
    ;;
  --args-help)
    printf 'stub launch arguments:\\n  --window WxH   the size of the window it opens\\n'
    exit 0
    ;;
esac

if [ "$1" = instance ] && [ "$2" = list ]; then
  if [ -s "$root/list-fails-after" ]; then
    left=$(cat "$root/list-fails-after")
    [ "$left" -le 0 ] && exit 1
    printf '%s' "$((left - 1))" > "$root/list-fails-after"
  fi
  if [ -f "$root/list.json" ]; then
    cat "$root/list.json"
  elif [ -n "\${STUB_STAGE_ROOT:-}" ]; then
    printf '{"instancesRoot":"%s","root":"%s","stageRoot":"%s"}\\n' "$root" '${STUB_GAME_ROOT}' "$STUB_STAGE_ROOT"
  else
    printf '{"instancesRoot":"%s","root":"%s"}\\n' "$root" '${STUB_GAME_ROOT}'
  fi
  exit 0
fi

id="$2"
action="$3"
dir="$root/$id"

# A launcher that refuses a brand-new id has created nothing for the server to claim
if [ "$action" = launch ] && [ -f "$root/creates-nothing" ]; then
  printf 'launch: this instance id is not one I will create\\n' >&2
  exit 3
fi

# What the server wrote before running this command, so a test can see the ownership claim
if [ "$action" = launch ]; then
  if [ -f "$dir/owner.pid" ]; then
    cp "$dir/owner.pid" "$root/owner-at-launch"
  else
    rm -f "$root/owner-at-launch"
  fi
fi

# A launcher creates a missing instance as the first act of its launch
if [ "$action" = launch ] && [ ! -d "$dir" ]; then
  [ -f "$root/create-late" ] && sleep 1
  mkdir -p "$dir/profile"
fi
# A stop or remove of an id with no instance creates none
if [ ! -d "$dir" ] && [ "$action" != launch ]; then
  [ "$action" = stop ] && [ -f "$root/stop-fails" ] && exit 4
  exit 0
fi
mkdir -p "$dir"

case "$action" in
  launch)
    # A directory holding no profile is not an instance this launcher can launch into
    if [ ! -d "$dir/profile" ]; then
      stamp "instance profile missing: $dir/profile"
      exit 1
    fi
    # The launcher's own lock on the id: a second launch of it refuses while the first still runs
    if [ -d "$dir/.launch-lock" ]; then
      stamp "launch: instance $id is already being launched"
      printf 'Error: instance %s is already being launched by another process; nothing was started\\n' "$id" >&2
      exit 1
    fi
    # Past its early refusals a launcher empties launch.log, so it holds this launch alone
    [ -f "$root/empties-log" ] && : > "$dir/launch.log"
    # A launch that runs on after the server that started it is gone: held until outlive-server-gone,
    # it writes to its stderr, then holds the id's lock until outlive-release and places the game
    if [ -f "$root/outlive-launch" ]; then
      rm -f "$root/outlive-launch"
      mkdir "$dir/.launch-lock"
      stamp "launch: copying the stage"
      printf 'launch: copying the stage\\n' >&2
      waited=0
      while [ ! -f "$root/outlive-server-gone" ] && [ "$waited" -lt 600 ]; do sleep 0.1; waited=$((waited + 1)); done
      printf 'launch: still copying the stage after the server that started it went\\n' >&2
      : > "$root/outlive-wrote"
      waited=0
      while [ ! -f "$root/outlive-release" ] && [ "$waited" -lt 600 ]; do sleep 0.1; waited=$((waited + 1)); done
      write_endpoint
      rmdir "$dir/.launch-lock"
      stamp "launch: ready on another machine"
      : > "$root/outlive-finished"
      exit 0
    fi
    if [ -f "$root/stderr-only" ]; then
      printf 'launch: no display could be created for this instance\n' >&2
      exit 3
    fi
    if [ -f "$root/slow-launch" ]; then
      stamp "launch: still setting the instance up"
      sleep 3
      stamp "launch: set up"
      exit 0
    fi
    # A launch held until a stop of the id ends it, as the contract has a stop end an in-flight launch
    if [ -f "$root/held-until-stop" ]; then
      stamp "launch: copying the stage"
      waited=0
      while [ ! -f "$root/held-stopped" ] && [ "$waited" -lt 1200 ]; do sleep 0.1; waited=$((waited + 1)); done
      stamp "launch: ended by a stop of instance $id"
      printf 'Error: launch: ended by a stop of instance %s\n' "$id" >&2
      exit 1
    fi
    # A launch cut off by a stop's TERM before its game was admitted on the other machine leaves a lost record
    if [ -s "$root/launch-lost-on-term" ]; then
      trap 'write_lost "$(cat "$root/launch-lost-on-term")"; stamp "launch: terminated by SIGTERM"; printf "Error: launch: terminated by SIGTERM\\n" >&2; rm -f "$root/launch-pid"; exit 1' TERM
      printf '%s\\n' "$$" > "$root/launch-pid"
      stamp "launch: connecting to the other machine"
      waited=0
      while [ "$waited" -lt 1200 ]; do sleep 0.1; waited=$((waited + 1)); done
      rm -f "$root/launch-pid"
      exit 1
    fi
    # A launch that copies a stage before it starts anything, held for that many seconds
    if [ -s "$root/held-launch" ]; then
      stamp "launch: copying the stage"
      sleep "$(cat "$root/held-launch")"
    fi
    if [ -s "$root/cap-refusals" ]; then
      left=$(cat "$root/cap-refusals")
      printf '%s' "$((left - 1))" > "$root/cap-refusals"
      [ "$((left - 1))" -le 0 ] && rm -f "$root/cap-refusals"
      # A port this refusal leaves behind is not the next launch's allocation
      [ -f "$root/decoy-port" ] && cat "$root/decoy-port" > "$dir/port"
      date +%s%3N >> "$root/cap-refusal-times"
      printf '%s\\n' "$$" >> "$root/cap-refusal-pids"
      printf 'Error: cap reached: 2 of 2 slots in use by: busy-one, busy-two (refusal %s)\\n' "$(wc -l < "$root/cap-refusal-times" | tr -d ' ')" >&2
      exit 75
    fi
    if [ -f "$root/slow-fail" ]; then
      sleep 1
      stamp "launch: refused, the display could not be created"
      exit 3
    fi
    if [ -f "$root/launch-terminated" ]; then
      stamp "launch: terminated by SIGTERM (a stop or remove of instance $id sends one)"
      printf 'Error: launch: terminated by SIGTERM (a stop or remove of instance %s sends one)\\n' "$id" >&2
      exit 1
    fi
    # A launch that records its port and fails once released, while the server polls that port
    if [ -f "$root/port-then-fail" ]; then
      cat "$root/allocated-port" > "$dir/port"
      waited=0
      while [ ! -f "$root/port-then-fail-released" ] && [ "$waited" -lt 1200 ]; do sleep 0.05; waited=$((waited + 1)); done
      stamp "launch: refused, the game exited during the post-launch steps"
      exit 3
    fi
    if [ -f "$root/launch-fails" ]; then
      stamp "launch: refused, the display could not be created"
      printf 'raw game noise\\n' >> "$dir/launch.log"
      exit 3
    fi
    if [ -f "$root/bad-port" ]; then
      printf 'not-a-port\\n' > "$dir/port"
      stamp "launch: ready"
      exit 0
    fi
    if [ -f "$dir/endpoint" ] && grep -q '"state":"lost"' "$dir/endpoint"; then
      if [ -s "$root/endpoint-unreachable" ]; then
        printf 'launch: the game of instance %s on another machine could not be reached to settle its lost record: %s\\n' "$id" "$(cat "$root/endpoint-unreachable")" >&2
        exit 1
      fi
      rm -f "$dir/endpoint"
    fi
    stamp "launch: syncing the profile"
    if [ -f "$root/endpoint-watch" ]; then
      write_endpoint
      stamp "launch: ready on another machine"
      exit 0
    fi
    if [ -f "$root/allocated-port" ] && [ ! -f "$root/skip-port" ]; then
      cat "$root/allocated-port" > "$dir/port"
      printf '4242\\n' > "$dir/game.pid"
    fi
    stamp "launch: ready"
    exit 0
    ;;
  stop)
    [ -f "$root/held-until-stop" ] && : > "$root/held-stopped"
    # A stop ends a launch still in flight, and waits for it
    if [ -s "$root/launch-pid" ]; then
      kill -TERM "$(cat "$root/launch-pid")" 2>/dev/null
      waited=0
      while [ -f "$root/launch-pid" ] && [ "$waited" -lt 100 ]; do sleep 0.1; waited=$((waited + 1)); done
    fi
    if [ ! -f "$dir/endpoint" ] && [ -s "$root/stop-leaves-lost" ]; then
      write_lost "$(cat "$root/stop-leaves-lost")"
      if [ ! -f "$root/endpoint-stop-leaves" ]; then
        stamp "stop: $(cat "$root/stop-leaves-lost")"
        printf 'stop: %s\\n' "$(cat "$root/stop-leaves-lost")" >&2
        exit 1
      fi
    fi
    if [ -f "$root/stop-held" ] && [ ! -f "$root/stop-released" ]; then
      : > "$root/stop-holding"
      waited=0
      while [ ! -f "$root/stop-released" ] && [ "$waited" -lt 600 ]; do sleep 0.1; waited=$((waited + 1)); done
      rm -f "$root/stop-holding"
    fi
    if [ -s "$root/stop-refused" ]; then
      stamp "$(cat "$root/stop-refused")"
      printf 'Error: %s\\n' "$(cat "$root/stop-refused")" >&2
      exit 1
    fi
    if [ -f "$dir/endpoint" ] && [ -s "$root/endpoint-unreachable" ]; then
      mark_lost "$(cat "$root/endpoint-unreachable")"
      stamp "stop: $(cat "$root/endpoint-unreachable")"
      printf 'stop: %s\\n' "$(cat "$root/endpoint-unreachable")" >&2
      exit 1
    fi
    stamp "stop: done"
    if [ -f "$root/endpoint-stop-leaves" ]; then
      rm -f "$dir/game.pid"
      exit 0
    fi
    rm -f "$dir/game.pid" "$dir/endpoint"
    [ -f "$root/stop-fails" ] && exit 4
    exit 0
    ;;
  remove)
    stamp "remove: done"
    rm -rf "$dir"
    exit 0
    ;;
esac

printf 'unknown command: %s\\n' "$*" >&2
exit 64
`, { mode: 0o755 });
  return script;
}

// The environment an instance test runs in: its own instances root, its own session id, and
// BROFORCE_INSTANCE_CMD pointing straight at the stub, so no real launcher is reachable. The server
// learns both roots from the stub's own list header, exactly as it would from a real launcher
export async function useStubLauncher({ session, root, binDir, stageRoot = path.join(root, 'stages') }) {
  const launcher = await writeStubLauncher(binDir, root);
  process.env.CLAUDE_SESSION_ID = session;
  process.env.BROFORCE_INSTANCE_CMD = launcher;
  process.env.STUB_INSTANCES_ROOT = root;
  // A stage root of its own, reported in the same header, so no test can read the stages of the
  // session running them
  process.env.STUB_STAGE_ROOT = stageRoot;
  // The user's-game launch stays the no-op every test entry point starts with: a launch that fell
  // through to the `steam` target must never be a real one
  process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD;
  // Restored, never deleted: unset, the `steam` target falls back to the port the user's game listens on
  process.env.UNITY_INSPECTOR_PORT = NO_LISTENER_PORT;
  delete process.env.UNITY_INSPECTOR_LOG;
  return { instanceDir: path.join(root, session), launcher, stageRoot, stagePath: path.join(stageRoot, session, 'UMM') };
}

// An instance directory as a launch has already left it: the profile is what tells the launcher the
// instance exists, so a test that wants a launch into an existing instance seeds one
export async function seedInstanceDir(instanceDir) {
  await fs.mkdir(path.join(instanceDir, 'profile'), { recursive: true });
  return instanceDir;
}

// What the launcher's watcher does to the record while the game runs: replace it whole, or remove it
export async function writeEndpointRecord(instanceDir, record) {
  const file = path.join(instanceDir, 'endpoint');
  await fs.mkdir(instanceDir, { recursive: true });
  await fs.writeFile(`${file}.tmp`, typeof record === 'string' ? record : `${JSON.stringify(record)}\n`);
  await fs.rename(`${file}.tmp`, file);
  return file;
}

export const removeEndpointRecord = (instanceDir) => fs.rm(path.join(instanceDir, 'endpoint'), { force: true });

export function fakeInspector({ answers = true, hello = 'accept' } = {}) {
  return new Promise((resolve, reject) => {
    const sockets = [];
    const state = { hello, hellos: [], firstLines: [], lines: [] };
    const server = net.createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => {});
      serveConnection(socket, state, (request, served) => {
        if (answers) served.write(JSON.stringify({ id: request.id, success: true, result: request.method === 'lockstep' ? { success: true } : {} }) + '\n');
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      get hello() { return state.hello; },
      set hello(mode) { state.hello = mode; },
      hellos: state.hellos,
      firstLines: state.firstLines,
      lines: state.lines,
      close: () => {
        for (const socket of sockets) socket.destroy();
        return new Promise(done => server.close(done));
      },
    }));
  });
}

// The launcher prints its list as JSON Lines: a header carrying instancesRoot — the stub's own
// instances root, which is where the server learns where instances live — stageRoot where the
// launcher stages one and its own unrelated `root`, then one line per instance directory. The
// fixtures are that layout and nothing else.
export function instanceListJsonl(
  instances = [],
  instancesRoot = process.env.STUB_INSTANCES_ROOT,
  stageRoot = process.env.STUB_STAGE_ROOT,
) {
  return [
    JSON.stringify({ instancesRoot, root: STUB_GAME_ROOT, stageRoot }),
    ...instances.map(entry => JSON.stringify({
      id: String(entry.id),
      running: entry.running ? 1 : 0,
      pid: entry.pid ?? null,
      port: entry.port ?? null,
      display: entry.display ?? '',
      last_launch: entry.last_launch ?? 1788687953,
      stale: entry.stale ?? 0,
    })),
  ].join('\n') + '\n';
}

// A stop command for the user's game, as BROFORCE_STOP_CMD names one: it leaves a marker the fake
// /proc reader follows, or a control file makes it leave the game running
export async function writeStubStopCommand(binDir, root) {
  const script = path.join(binDir, 'stub-stop');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(script, `#!/bin/sh
printf 'stop %s\\n' "$*" >> '${root}/calls.log'
if [ -f '${root}/stop-leaves-survivor' ]; then
  printf 'stop: the game did not go away\\n' >&2
  exit 0
fi
: > '${root}/user-game-stopped'
exit 0
`, { mode: 0o755 });
  return script;
}
