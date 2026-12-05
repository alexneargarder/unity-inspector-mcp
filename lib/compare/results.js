import { identityMap } from './identity.js';
import { ID, VARIES, savedForm } from './producers.js';

const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

export function takeValues(results, script) {
  const report = results?.report;
  const reports = report === undefined ? [] : Array.isArray(report) ? report : [report];
  let lifted = 0;
  const saved = {};
  const producers = {};
  const walk = (steps, records) => {
    (steps ?? []).forEach((step, index) => {
      const record = records?.[index];
      if (!isPlainObject(record)) return;
      const liftedReport = record.reportLifted ? reports[lifted++] : undefined;
      if (!step?.save || !record.success) return;
      if (record.reportLifted) {
        if (liftedReport !== undefined) {
          saved[step.save] = liftedReport;
          producers[step.save] = step;
        }
        return;
      }
      if (record.result === undefined) return;
      let value = isPlainObject(record.result) && 'result' in record.result ? record.result.result : record.result;
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value);
          if (typeof parsed === 'object' && parsed !== null) value = parsed;
        } catch {}
      }
      saved[step.save] = value;
      producers[step.save] = step;
    });
  };
  walk(script?.steps, results?.results);
  walk(script?.cleanup, results?.cleanup);
  const loadFrames = Array.isArray(results?.loadFrames) ? results.loadFrames.filter(Number.isInteger) : [];
  return { report, saved, producers, startFrame: Number.isInteger(results?.startFrame) ? results.startFrame : null, loadFrames };
}

function leaves(value, at, out) {
  if (Array.isArray(value) && value.length > 0) value.forEach((each, index) => leaves(each, `${at}.${index}`, out));
  else if (isPlainObject(value) && Object.keys(value).length > 0) for (const [key, each] of Object.entries(value)) leaves(each, `${at}.${key}`, out);
  else out.set(at, value);
  return out;
}

function sideLeaves({ report, saved }) {
  const out = new Map();
  if (report !== undefined) leaves(report, 'report', out);
  for (const [name, value] of Object.entries(saved ?? {})) leaves(value, `saved.${name}`, out);
  return out;
}

const UNJUDGED = Symbol('a value the compare does not judge');

export function identityValues({ report, saved, producers = {}, startFrame = null, loadFrames = [] }, { judgeAll = true } = {}) {
  const map = identityMap();
  const origin = (frame) => loadFrames.filter((load) => load <= frame).pop() ?? startFrame;
  const leaf = (value, found) => {
    if (found?.form === VARIES) return judgeAll ? value : UNJUDGED;
    const text = found?.prefix ?? '';
    const tail = found === null ? null : found.prefix === null ? value : typeof value === 'string' && value.startsWith(text) ? value.slice(text.length) : null;
    const number = Number.isInteger(tail) ? tail : typeof tail === 'string' && /^-?[0-9]+$/.test(tail) ? Number(tail) : null;
    if (number === null) return map.value(value);
    if (found.form === ID) return `${text}${map.id(number)}`;
    // An event condition that saw no call writes -1, which is no frame
    if (!Number.isInteger(startFrame) || number < 0) return value;
    const offset = number - origin(number);
    return found.prefix === null ? offset : `${text}${offset}`;
  };
  const walk = (value, step, segments) => {
    if (Array.isArray(value)) return value.map((each, index) => walk(each, step, [...segments, String(index)]));
    if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, walk(each, step, [...segments, key])]));
    return leaf(value, step ? savedForm(step, segments) : null);
  };
  return {
    report: report === undefined ? undefined : walk(report, null, []),
    saved: Object.fromEntries(Object.entries(saved ?? {}).map(([name, value]) => [name, walk(value, producers[name], [])])),
  };
}

const emptyLeaf = (value) => (Array.isArray(value) ? 'array' : isPlainObject(value) ? 'object' : null);

export function compareResults(a, b) {
  const aLeaves = sideLeaves(a);
  const bLeaves = sideLeaves(b);
  const aKeys = sideLeaves(identityValues(a, { judgeAll: false }));
  const bKeys = sideLeaves(identityValues(b, { judgeAll: false }));
  return [...new Set([...aLeaves.keys(), ...bLeaves.keys()])].map((path) => {
    const both = aLeaves.has(path) && bLeaves.has(path);
    const aKey = aKeys.get(path);
    const bKey = bKeys.get(path);
    const same = both && (aKey === bKey || (emptyLeaf(aKey) !== null && emptyLeaf(aKey) === emptyLeaf(bKey)));
    return { kind: 'result', output: 'results', path, a: aLeaves.get(path) ?? null, b: bLeaves.get(path) ?? null, verdict: same ? 'match' : 'differs' };
  });
}
