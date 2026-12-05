import { csString } from '../remote-files.js';
import { classSource } from '../script-include.js';
import { isEventMethod } from '../check/format/frames.js';
import { isPlainObject } from '../check/format/shape.js';

const DECLARATION_KEYS = ['name', 'of', 'path', 'pick'];
const NAME = /^[A-Za-z0-9_]{1,40}$/;
const TYPED_ROOT = /^(type|find):[^\s#]+(#\S*)?$/;
const BY_ID = /^find:[^\s#]+#(\S*)$/;
const CALL = /^[A-Za-z_][A-Za-z0-9_]*\(\)$/;
const GRID = /^[0-9]+,[0-9]+$/;
export const ARG_ROOT = /^arg:[0-9]+$/;
const PLAIN_ROOTS = ['bro', 'issues', 'presets', 'ability:special', 'ability:melee', 'ability:passives', 'renderer'];

export function declarationProblems(decl, { where, inEvent = false, pending = () => false }) {
  if (!isPlainObject(decl)) return pending(decl) ? [] : [`${where} must be an object {name, of, path, pick}, got ${JSON.stringify(decl)}`];
  const problems = [];
  for (const key of Object.keys(decl)) {
    if (!DECLARATION_KEYS.includes(key)) problems.push(`${where}: unknown key "${key}" (allowed: ${DECLARATION_KEYS.join(', ')})`);
  }
  if (!pending(decl.name) && (typeof decl.name !== 'string' || !NAME.test(decl.name))) {
    problems.push(`${where}'s "name" must be 1 to 40 letters, digits or underscores, got ${JSON.stringify(decl.name)}`);
  }
  return [...problems, ...readProblems(decl, { where, inEvent, pending })];
}

export function readProblems(decl, { where, inEvent = false, pending = () => false }) {
  const problems = [];
  const roots = [...PLAIN_ROOTS, 'type:<Type>', 'find:<Type>', 'find:<Type>#<id>', ...(inEvent ? ['this', 'arg:<i>'] : [])].join(', ');
  const { of } = decl;
  if (!pending(of)) {
    if (of === 'this' && !inEvent) problems.push(`${where}'s "of" cannot be this here: only an event's values read the call's instance`);
    else if (typeof of === 'string' && ARG_ROOT.test(of) && !inEvent) problems.push(`${where}'s "of" cannot be ${of} here: only an event's values read the call's arguments`);
    else if (!(typeof of === 'string' && (PLAIN_ROOTS.includes(of) || TYPED_ROOT.test(of) || of === 'this' || ARG_ROOT.test(of)))) {
      problems.push(`${where}'s "of" must be one of ${roots}, got ${JSON.stringify(of)}`);
    } else if (of.startsWith('type:') && of.includes('#')) problems.push(`${where}'s "of": an instance id (#<id>) applies only to a find: root`);
    else if (BY_ID.test(of)) {
      const id = of.match(BY_ID)[1];
      if (!/^-?[0-9]+$/.test(id) || Number(id) < -2147483648 || Number(id) > 2147483647) {
        problems.push(`${where}'s "of": the id after # must be a whole number from -2147483648 to 2147483647, got ${JSON.stringify(id)}`);
      }
    }
  }
  if (!pending(decl.path) && typeof decl.path !== 'string') problems.push(`${where}'s "path" must be a string of members (empty reads the root itself), got ${JSON.stringify(decl.path)}`);
  else if (!pending(decl.path)) {
    const text = decl.path;
    const plain = [];
    let problem;
    let at = 0;
    scan: while (text !== '') {
      const start = at;
      while (at < text.length && text[at] !== '.' && text[at] !== '[') at++;
      let count = 0;
      if (at > start) {
        plain.push(text.slice(start, at));
        count++;
      }
      while (text[at] === '[') {
        const open = at;
        const suffix = text[open + 1] === '*';
        const quote = open + (suffix ? 2 : 1);
        let close = quote + 1;
        while (text[quote] === '"' && close < text.length && text[close] !== '"') close += text[close] === '\\' ? 2 : 1;
        let key;
        try {
          if (text[quote] === '"' && close < text.length && text[close + 1] === ']') key = JSON.parse(text.slice(quote, close + 1));
        } catch {
          key = undefined;
        }
        if (key === undefined) {
          problem = `key at character ${open + 1} must be ["key"] or [*"tail"], a JSON string in brackets`;
          break scan;
        }
        at = close + 2;
        const shown = text.slice(open, at);
        if (suffix && key === '') {
          problem = `key ${shown} names no tail`;
          break scan;
        }
        count++;
        if (at < text.length && text[at] !== '.' && text[at] !== '[') {
          problem = `key ${shown} must be followed by ., another [key] or the path's end`;
          break scan;
        }
      }
      if (count === 0) {
        problem = 'has an empty segment';
        break;
      }
      if (at >= text.length) break;
      at++;
    }
    const passed = plain.join('.').match(/([A-Za-z_][A-Za-z0-9_]*)\([^()]+\)/);
    const malformed = plain.find((segment) => (/[()]/.test(segment) && !CALL.test(segment)) || (/[,\]]/.test(segment) && !GRID.test(segment)));
    if (problem) problems.push(`${where}'s "path" ${problem}`);
    else if (passed) problems.push(`${where}'s "path" passes arguments in "${passed[0]}", which a method segment never takes: write ${passed[1]}()`);
    else if (malformed !== undefined) problems.push(`${where}'s "path" segment "${malformed}" must be a member, an index i or i,j, a method call Name() with no arguments or a key ["key"]`);
  }
  if (decl.pick !== undefined && !pending(decl.pick)) {
    if (decl.pick !== 'first' && decl.pick !== 'all') problems.push(`${where}'s "pick" must be first or all, got ${JSON.stringify(decl.pick)}`);
    else if (!pending(of) && !(typeof of === 'string' && of.startsWith('find:'))) problems.push(`${where}'s "pick" applies only to a find: root`);
    else if (decl.pick === 'all' && !pending(of) && BY_ID.test(of)) problems.push(`${where}'s "pick" must be first on a find:<Type>#<id> root, which names one object, got "all"`);
  }
  return problems;
}

export function eventMethodProblems(method, { where, pending = () => false }) {
  if (pending(method) || (typeof method === 'string' && isEventMethod(method))) return [];
  return [`${where} must be "Type.Method" or "Type.Method(P1,P2,...)", got ${JSON.stringify(method)}`];
}

export function namesProblems(decls, where, reserved = [], pending = () => false) {
  const problems = [];
  const seen = new Set();
  for (const decl of decls) {
    if (!isPlainObject(decl) || typeof decl.name !== 'string' || pending(decl.name)) continue;
    if (reserved.includes(decl.name)) problems.push(`${where} names a column "${decl.name}", which is one of the fixed columns (${reserved.join(', ')})`);
    else if (seen.has(decl.name)) problems.push(`${where} names "${decl.name}" more than once`);
    seen.add(decl.name);
  }
  return problems;
}

const TYPED_ROOTS = /^(type|find):/;

export function typedRoots(decls, where, pending = () => false) {
  return decls.filter((decl) => isPlainObject(decl) && typeof decl.of === 'string' && TYPED_ROOTS.test(decl.of)
    && ['name', 'of', 'path'].every((key) => decl[key] === undefined || (typeof decl[key] === 'string' && !pending(decl[key]))))
    .map((decl) => ({ where, root: [decl.name ?? '', decl.of, decl.path ?? ''] }));
}

export const issuesRoots = (decls, where, pending = () => false) => ([decls ?? []].flat()
  .some((decl) => (isPlainObject(decl) ? decl.of === 'issues' || pending(decl.of) : pending(decl))) ? [{ where }] : []);

export async function resolveInGame(client, { methods = [], roots = [], callers = [], issues = [] }) {
  if (methods.length === 0 && roots.length === 0 && callers.length === 0 && issues.length === 0) return [];
  const methodKey = ({ method, after, args }) => JSON.stringify(args ? [method, after, args] : [method]);
  const methodKeys = [...new Set(methods.map(methodKey))];
  const methodList = methodKeys.map((key) => JSON.parse(key));
  const rootKeys = [...new Set(roots.map((each) => JSON.stringify(each.root)))];
  const rootList = rootKeys.map((key) => JSON.parse(key));
  const callerList = [...new Set(callers.map((each) => each.caller))];
  const code = `${classSource('ReadPath')}
${classSource('BroMakerIssues')}
string[] methods = new string[] { ${methodList.map(([method]) => csString(method)).join(', ')} };
bool[] afters = new bool[] { ${methodList.map(([, after]) => after === true).join(', ')} };
string[][][] args = new string[][][] { ${methodList.map(([, , args = []]) => (args.length === 0 ? 'new string[0][]' : `new string[][] { ${args.map((arg) => `new string[] { ${arg.map(csString).join(', ')} }`).join(', ')} }`)).join(', ')} };
string[][] roots = new string[][] { ${rootList.map((root) => `new string[] { ${root.map(csString).join(', ')} }`).join(', ')} };
string[] callers = new string[] { ${callerList.map(csString).join(', ')} };
bool issues = ${issues.length > 0};
string baseline = issues ? BroMakerIssues.TakeBaseline() : null;
System.Collections.Generic.List<object> problems = new System.Collections.Generic.List<object>();
for (int i = 0; i < methods.Length; i++)
{
    try
    {
        System.Reflection.MethodBase call = ReadPath.ResolveMethod(methods[i]);
        foreach (string[] arg in args[i]) ReadPath.ArgParameter(arg[0], arg[1], arg[2], call, afters[i]);
        problems.Add(null);
    }
    catch (ReadPath.ReadPathException ex)
    {
        problems.Add(ex.Message);
    }
}
foreach (string[] root in roots)
{
    try
    {
        ReadPath.RootType(root[0], root[1], root[2]);
        problems.Add(null);
    }
    catch (ReadPath.ReadPathException ex)
    {
        problems.Add(ex.Message);
    }
}
foreach (string caller in callers)
{
    try
    {
        ReadPath.ResolveCaller(caller);
        problems.Add(null);
    }
    catch (ReadPath.ReadPathException ex)
    {
        problems.Add(ex.Message);
    }
}
if (issues) problems.Add(baseline);
return ReadPath.Json(problems);
`;
  const what = 'the run\'s event methods, declared types and expected callers';
  const sent = await client.sendCommand('execute_code', { code });
  if (!sent || sent.success === false) {
    const compiler = sent?.compilerErrors ? `\ncompiler errors:\n${sent.compilerErrors}` : '';
    throw new Error(`${what} could not be checked in the game: ${sent?.error ?? 'no reply'}${compiler}`);
  }
  let answer;
  try {
    answer = JSON.parse(sent.result);
  } catch (err) {
    throw new Error(`${what} could not be checked: the game answered no JSON (${err.message}): ${JSON.stringify(sent.result)}`);
  }
  const total = methodList.length + rootList.length + callerList.length + (issues.length > 0 ? 1 : 0);
  if (!Array.isArray(answer) || answer.length !== total) throw new Error(`${what} could not be checked: the game answered ${JSON.stringify(sent.result)}, not one entry per method, type and caller`);
  if (issues.length > 0 && answer[total - 1] !== null) throw new Error(answer[total - 1]);
  const callersAt = methodList.length + rootList.length;
  return [
    ...methods.map((entry) => ({ ...entry, problem: answer[methodKeys.indexOf(methodKey(entry))] })),
    ...roots.map((entry) => ({ ...entry, problem: answer[methodList.length + rootKeys.indexOf(JSON.stringify(entry.root))] })),
    ...callers.map((entry) => ({ ...entry, problem: answer[callersAt + callerList.indexOf(entry.caller)] })),
  ].filter(({ problem }) => problem !== null);
}
