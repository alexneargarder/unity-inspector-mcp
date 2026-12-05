import { classSource } from '../script-include.js';
import { COMMAND_FAILED } from '../unity-client.js';

async function run(execute, statement) {
  let reply;
  try {
    reply = await execute(`${classSource('BroMakerIssues')}${statement}`);
  } catch (err) {
    throw err.code === COMMAND_FAILED ? err : Object.assign(new Error(`the game did not answer: ${err.message}`), { cause: err });
  }
  if (!reply) throw new Error('the game did not answer: no reply came back');
  if (reply.success !== true) {
    throw new Error(reply.error ?? (reply.mainThreadAnswered === false ? "the game's main thread did not answer" : JSON.stringify(reply)));
  }
  return reply.result;
}

const FRAME_WAIT_MS = 5000;
const FRAME_POLL_MS = 50;

export async function readIssues(execute) {
  try {
    const start = await run(execute, 'return BroMakerIssues.Frame();');
    if (!Number.isInteger(start)) throw new Error(`the frame read returned ${JSON.stringify(start)}, not a frame number`);
    const deadline = Date.now() + FRAME_WAIT_MS;
    let stalled = null;
    for (;;) {
      const result = await run(execute, `return BroMakerIssues.Read(${stalled ? 'BroMakerIssues.Frame() - 1' : start});`);
      if (typeof result !== 'string') throw new Error(`the Issues read returned ${JSON.stringify(result)}, not text`);
      const answer = JSON.parse(result);
      if (stalled || !answer.pending) {
        const issues = Array.isArray(answer.issues) ? answer.issues : null;
        const ok = issues !== null || answer.absent === true;
        const note = answer.note ?? (ok ? null : `the Issues read returned ${result}`);
        return { issues, note: stalled ? [stalled, note].filter(Boolean).join('; ') : note, ok };
      }
      if (Date.now() >= deadline) stalled = `the game's frame did not advance within ${FRAME_WAIT_MS}ms, so Issues queued in its last frame may be missing`;
      else await new Promise((resolve) => setTimeout(resolve, FRAME_POLL_MS));
    }
  } catch (err) {
    return { issues: null, note: err.message, ok: false };
  }
}
