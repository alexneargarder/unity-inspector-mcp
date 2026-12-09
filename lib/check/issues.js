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

const readSince = async (execute, since) => {
  const result = await run(execute, `return BroMakerIssues.Read(${since});`);
  if (typeof result !== 'string') throw new Error(`the Issues read returned ${JSON.stringify(result)}, not text`);
  return { result, answer: JSON.parse(result) };
};

export async function readIssues(execute) {
  try {
    const start = await run(execute, 'return BroMakerIssues.Frame();');
    if (!Number.isInteger(start)) throw new Error(`the frame read returned ${JSON.stringify(start)}, not a frame number`);
    let { result, answer } = await readSince(execute, start);
    // Outside a lockstep hold the mod runs one queued batch per frame, so a Read sent after Frame()'s reply runs in a later frame
    const stalled = answer.pending ? "the game's frame did not advance after the frame read, so Issues queued in its last frame may be missing" : null;
    if (stalled) ({ result, answer } = await readSince(execute, 'BroMakerIssues.Frame() - 1'));
    const issues = Array.isArray(answer.issues) ? answer.issues : null;
    const read = issues !== null || answer.absent === true;
    const note = answer.note ?? (read ? null : `the Issues read returned ${result}`);
    return { issues, note: stalled ? [stalled, note].filter(Boolean).join('; ') : note, ok: read && !stalled };
  } catch (err) {
    return { issues: null, note: err.message, ok: false };
  }
}
