import { realpathSync } from 'fs';
import { fileURLToPath } from 'url';

import { fakeProcReader } from './fake-proc.js';

// index.js run as the wrapper's child, with the process table a fixed one: under the test marker the
// real one is refused. FENCED_SERVER_WATCH names the one process it holds, `<pid> <starttime>`
const { setProcReader, setWslProbe } = await import('../../lib/game-process.js');
setWslProbe(() => false);
const [pid, startTicks] = (process.env.FENCED_SERVER_WATCH ?? '').split(' ');
setProcReader(fakeProcReader(pid ? { [pid]: { comm: 'node', startTicks: Number(startTicks) } } : {}));

const server = realpathSync(fileURLToPath(new URL('../../index.js', import.meta.url)));
process.argv[1] = server;
await import(server);
if (process.env.FENCED_SERVER_LAUNCH_TIMING) {
  const { configureLaunchTiming } = await import(server);
  configureLaunchTiming(JSON.parse(process.env.FENCED_SERVER_LAUNCH_TIMING));
}
