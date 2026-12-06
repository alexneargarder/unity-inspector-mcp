import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { groupEntries, parsePlayerLog, parseUmmLog } from '../log-delta.js';
import { resolvePatterns, validateKnownLines } from './format/accounting.js';
import { isPlainObject } from './format/shape.js';

const LAUNCHER_STAMP = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /;
const OUTPUT_SOURCE = 'output';

export function loadKnownLines(files) {
  const parsed = [];
  const loaded = [];
  const problems = [];
  const seen = new Map();
  const patterns = new Map();
  const definedIn = new Map();
  for (const file of files) {
    let value;
    try {
      value = JSON.parse(readFileSync(file, 'utf-8'));
    } catch (err) {
      problems.push(`${file}: ${err.message}`);
      continue;
    }
    parsed.push({ file, value });
    if (!isPlainObject(value) || !isPlainObject(value.patterns)) continue;
    for (const [name, pattern] of Object.entries(value.patterns)) {
      if (definedIn.has(name)) {
        problems.push(`${file}: pattern ${JSON.stringify(name)} is also defined in ${definedIn.get(name)}`);
        continue;
      }
      definedIn.set(name, file);
      patterns.set(name, pattern);
    }
  }
  for (const { file, value } of parsed) {
    const fileProblems = validateKnownLines(value, patterns);
    problems.push(...fileProblems.map((problem) => `${file} ${problem}`));
    if (fileProblems.length > 0) continue;
    const entries = Array.isArray(value) ? value : value.lines;
    for (const entry of entries) {
      if (seen.has(entry.id)) problems.push(`${file}: ${JSON.stringify(entry.id)} is also an id in ${seen.get(entry.id)}`);
      else seen.set(entry.id, file);
    }
    loaded.push({ file, entries });
  }
  if (problems.length > 0) {
    throw Object.assign(new Error(`Invalid known-lines files:\n${problems.join('\n')}`), { problems });
  }
  const compile = (value) => new RegExp(resolvePatterns(value, patterns));
  return loaded.flatMap(({ file, entries }) => entries.map((entry) => ({
    ...entry,
    file,
    regex: compile(entry.match),
    frameRegex: 'frame' in entry ? compile(entry.frame) : null,
    stackRegex: 'stack' in entry ? compile(entry.stack) : null,
  })));
}

export function knownLinesFiles(repoRoot, extra = []) {
  const dir = path.join(repoRoot, 'scripts', 'checks');
  let names = [];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const own = names.filter((name) => name.endsWith('known-lines.json')).sort().map((name) => path.join(dir, name));
  return [...new Set([...own, ...extra].map((file) => path.resolve(file)))];
}

export function accountLaunch({ launch, logs, texts = null, issues = null, issuesNote = null, knownLines }) {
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

  const severityOf = (severity, text) => (severity === 'error' && /\w+Exception\b/.test(text) ? 'exception' : severity);
  const knownLine = ({ source, severities, text, frame, stack }) => knownLines.find((line) =>
    line.severity !== 'issue'
    && (line.severity === undefined || severities.includes(line.severity))
    && (line.source === undefined || line.source === source)
    && line.regex.test(text)
    && (!line.frameRegex || (frame !== null && line.frameRegex.test(frame)))
    && (!line.stackRegex || (stack !== null && line.stackRegex.test(stack))))?.id ?? null;

  const entries = groupEntries(logEntries, {
    clipText: false,
    splitBy: (entry, { severity, frame, stack }) => {
      const text = entry.message.trim();
      const own = severityOf(severity, text);
      return knownLine({ source: entry.source, severities: own === 'info' ? ['info', 'flood'] : [own], text, frame: frame ?? null, stack: stack ?? null }) ?? '';
    },
  }).bySource.flatMap((source) =>
    source.groups.map((group) => {
      const entry = {
        source: source.source,
        severity: group.severity === 'info' && group.flood ? 'flood' : severityOf(group.severity, group.message),
        text: group.message,
        count: group.count,
        frame: group.frame ?? null,
      };
      const known = knownLine({ ...entry, stack: group.stack ?? null, severities: [entry.severity] });
      return { ...entry, known, new: known === null };
    }));
  const accountedIssues = issues === null ? null : issues.map(({ severity, mod, bro, message, count }) => {
    const known = knownLines.find((line) =>
      (line.severity === undefined || line.severity === 'issue')
      && !line.frameRegex
      && !line.stackRegex
      && (line.source === undefined || line.source === mod)
      && line.regex.test(message))?.id ?? null;
    return { severity, mod, bro, message, count, known, new: known === null };
  });
  const newCount = entries.filter((entry) => entry.new).length + (accountedIssues ?? []).filter((issue) => issue.new).length;
  return {
    launch,
    logs: { player: logs.player, umm: logs.umm, output: logs.output },
    entries,
    issues: accountedIssues,
    issuesNote,
    newCount,
  };
}
