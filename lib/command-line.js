import { existsSync } from 'fs';

// Shell-style tokenizing, shared by every setting that holds a command plus arguments; on Windows, the rules Windows programs parse their own command line by
export function tokenizeCommand(input, platform = process.platform) {
  const tokens = [];
  let current = '';
  let hasCurrent = false;

  if (platform === 'win32') {
    let quoted = false;

    // A backslash is literal unless a run of them ends at a double quote, which they escape in pairs
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];

      if (ch === '\\') {
        let run = 1;
        while (input[i + run] === '\\') run++;
        i += run - 1;
        hasCurrent = true;
        if (input[i + 1] !== '"') {
          current += '\\'.repeat(run);
          continue;
        }
        current += '\\'.repeat(Math.floor(run / 2));
        if (run % 2 === 1) {
          current += '"';
          i++;
        }
        continue;
      }
      if (ch === '"') {
        hasCurrent = true;
        if (quoted && input[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          quoted = !quoted;
        }
        continue;
      }
      if (!quoted && /\s/.test(ch)) {
        if (hasCurrent) {
          tokens.push(current);
          current = '';
          hasCurrent = false;
        }
        continue;
      }
      current += ch;
      hasCurrent = true;
    }

    if (quoted) throw new Error('Unbalanced double quote in command string');
    if (hasCurrent) tokens.push(current);
    return tokens;
  }

  let quote = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[++i];
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      hasCurrent = true;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      current += input[++i];
      hasCurrent = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasCurrent) {
        tokens.push(current);
        current = '';
        hasCurrent = false;
      }
      continue;
    }
    current += ch;
    hasCurrent = true;
  }

  if (quote) {
    throw new Error(`Unbalanced ${quote === '"' ? 'double' : 'single'} quote in command string`);
  }
  if (hasCurrent) tokens.push(current);
  return tokens;
}

const TEMP_DIR_SETTINGS = ['TMPDIR', 'TMP', 'TEMP', 'TEMPDIR'];

// nix-shell deletes the temp dir it names when its shell exits, which a signal makes happen before this process and its children end
export function withoutVanishedTempDirs(env = process.env) {
  const gone = TEMP_DIR_SETTINGS.filter((name) => env[name] && !existsSync(env[name]));
  if (gone.length === 0) return env;
  const kept = { ...env };
  for (const name of gone) delete kept[name];
  return kept;
}

// Node refuses to spawn a batch file without a shell, so cmd.exe runs it
export function spawnArgs(command, args, options = {}, platform = process.platform, env = process.env) {
  const given = options.env ?? env;
  const childEnv = withoutVanishedTempDirs(given);
  if (childEnv !== given) options = { ...options, env: childEnv };
  if (platform !== 'win32' || !/\.(?:bat|cmd)[\s.]*$/i.test(command)) return [command, args, options];
  if (/["%^]/.test(command)) {
    throw new Error(`a batch file path cannot hold ", % or ^: ${command}`);
  }
  const line = [`"${command}"`, ...args.map((arg) => {
    if (/[\r\n]/.test(arg)) throw new Error(`a batch file cannot take an argument holding a line break: ${JSON.stringify(arg)}`);
    const quote = arg === '' || arg.endsWith('\\') || [...arg].some((ch) => (ch < '\x80' ? !/^[A-Za-z0-9#$*+\-./:?@\\_]$/.test(ch) : /\p{Cc}/u.test(ch)));
    let out = '';
    let backslashes = 0;
    for (const ch of arg) {
      if (ch === '\\') {
        backslashes++;
      } else {
        if (ch === '"') out += '\\'.repeat(backslashes) + '"';
        // cmd.exe expands %VAR% even inside quotes: an empty %cd:~,% substring breaks the name
        else if (ch === '%') out += '%%cd:~,';
        backslashes = 0;
      }
      out += ch;
    }
    return quote ? `"${out}${'\\'.repeat(backslashes)}"` : out;
  })].join(' ');
  return [env.ComSpec || 'cmd.exe', ['/d', '/e:ON', '/v:OFF', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true }];
}
