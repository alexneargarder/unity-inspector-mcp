---
paths:
  - "game.js"
  - "lib/game-server.js"
---

# game.js

- Keep `launcherSettingsFromMcpConfig()`'s search in Claude Code's order (local scope under the main checkout's root, each `.mcp.json` from the working directory up, user scope), the first server of each name shadowing every later one of that name, and its `${VAR}`/`${VAR:-default}` expansion Claude Code's.
- `call` prints a reply's first text block on stdout and every further one, a server notice, on stderr: a notice goes after the reply's own block.
- Every end of `serve`, `stop` included, sets the wrapper's own-instance reaper going, which can delete the id's server files (`sessionStorePaths()`): copy out what to keep before `stop`.
- Keep `serve` and `check` refusing an unusable session id before starting anything.
- Keep `serve` and `check` calling `useOwnTempDir()` before they start any process. Never delete the folder it sets, and keep nothing in it that must outlive 7 days untouched.
- Keep `check` running the code copy's `checkCommand()`, never the checkout's but to refuse an unusable session id.
- Pass `uncutReplies` to `startGameServer()` only from the check runner; keep every other start deleting `UNITY_INSPECTOR_UNCUT_REPLIES` from the wrapper's environment.
- Keep `serve` and `check` ending as on SIGHUP once the process that started them is gone, unless `game.js` leads its own process group.
- Keep `call`, `stop`, `serve` and `tools`' exit statuses: 0 success; 1 a tool or server error, or a cancel; 2 a usage error, or no answer from the server.
