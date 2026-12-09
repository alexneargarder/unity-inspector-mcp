import { groupEntries, parsePlayerLog, parseUmmLog } from '../log-delta.js';

const LAUNCHER_STAMP = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /;
const OUTPUT_SOURCE = 'output';

export function accountLaunch({ launch, logs, texts = null, issues = null, issuesNote = null }) {
  const { player = null, umm = null, output = null } = texts ?? {};
  const ummEntries = umm === null ? [] : parseUmmLog(umm);
  const key = (entry) => `${entry.source}\u0000${entry.message}`;
  const copies = new Map();
  for (const entry of ummEntries) copies.set(key(entry), (copies.get(key(entry)) ?? 0) + 1);

  // The Utility Mod's [Unity] lines in Log.txt mirror Unity's own calls, which Player.log holds with their frames
  const logEntries = ummEntries.filter((entry) => player === null || entry.source !== 'Unity');
  if (player !== null) {
    logEntries.push(...parsePlayerLog(player, { includePrefixed: true, umm }).filter((entry) => {
      if (!entry.prefixed || !copies.get(key(entry))) return true;
      copies.set(key(entry), copies.get(key(entry)) - 1);
      return false;
    }));
  }
  if (output !== null) {
    const gameLines = output.split('\n').map((line) => (LAUNCHER_STAMP.test(line) ? '' : line)).join('\n');
    logEntries.push(...parsePlayerLog(gameLines, { includePrefixed: true }).map((entry) => ({ ...entry, source: OUTPUT_SOURCE })));
  }

  const entries = groupEntries(logEntries, { clipText: false }).bySource.flatMap((source) =>
    source.groups.map((group) => ({
      source: source.source,
      severity: group.severity === 'info' && group.flood ? 'flood' : group.severity === 'error' && /\w+Exception\b/.test(group.message) ? 'exception' : group.severity,
      text: group.message,
      count: group.count,
      frame: group.frame ?? null,
    })));
  const accountedIssues = issues === null ? null : issues.map(({ severity, mod, bro, message, count }) => ({ severity, mod, bro, message, count }));
  return {
    launch,
    logs: { player: logs.player, umm: logs.umm, output: logs.output },
    entries,
    issues: accountedIssues,
    issuesNote,
    entryCount: entries.length + (accountedIssues ?? []).length,
  };
}
