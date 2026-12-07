import { NO_OP_LAUNCH_CMD } from './session.js';
import { answerRunTestScript } from './fake-game-server.js';

process.env.CLAUDE_SESSION_ID = process.env.CHECK_CHILD_SESSION;
process.env.BROFORCE_INSTANCE_CMD = process.env.CHECK_CHILD_INSTANCE_CMD;
process.env.BROFORCE_STOP_CMD = NO_OP_LAUNCH_CMD;
if (process.env.CHECK_CHILD_RUN_TEST_SCRIPT) answerRunTestScript(() => JSON.parse(process.env.CHECK_CHILD_RUN_TEST_SCRIPT));
