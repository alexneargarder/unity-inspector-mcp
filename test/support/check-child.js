import { NO_OP_LAUNCH_CMD } from './session.js';
import './fake-game-server.js';

process.env.CLAUDE_SESSION_ID = process.env.CHECK_CHILD_SESSION;
process.env.BROFORCE_INSTANCE_CMD = process.env.CHECK_CHILD_INSTANCE_CMD;
process.env.BROFORCE_STOP_CMD = NO_OP_LAUNCH_CMD;
