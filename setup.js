import { spawnSync } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const nodeVersion = process.versions.node;
if (parseInt(nodeVersion.split('.')[0], 10) < 18) {
    console.error(`Error: Node.js 18 or newer is required (found v${nodeVersion}).`);
    process.exit(1);
}

const dir = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';

console.log('Installing dependencies with npm...');
// npm is npm.cmd on Windows, which spawnSync refuses to run without a shell
const install = windows ? spawnSync('npm install', { cwd: dir, stdio: 'inherit', shell: true }) : spawnSync('npm', ['install'], { cwd: dir, stdio: 'inherit' });
if (install.error) {
    if (install.error.code === 'ENOENT') {
        console.error("Error: 'npm' was not found on PATH.");
        console.error('Install Node.js 18 or newer (https://nodejs.org) and run this script again.');
    } else {
        console.error(`Error: ${install.error.message}`);
    }
    process.exit(1);
}
if (install.status !== 0) {
    process.exit(install.status || 1);
}

const wrapper = windows ? join(dir, 'wrapper.js').replace(/\\/g, '/') : join(dir, 'wrapper.js');

console.log(`
Dependencies installed.

--- Standard config: most MCP clients (Claude Desktop, Cursor, Windsurf, ...) ---
{
  "mcpServers": {
    "unity-inspector": {
      "command": "node",
      "args": ["${wrapper}"]
    }
  }
}

--- Claude Code ---
claude mcp add unity-inspector -- node "${wrapper}"

--- Codex CLI: add to ~/.codex/config.toml ---
[mcp_servers.unity-inspector]
command = "node"
args = ["${wrapper}"]

Other clients: see README.md, section "Client configuration".

Then reconnect the client and make sure Broforce is running with the Unity
Inspector Mod loaded.`);
