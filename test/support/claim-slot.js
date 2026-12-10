import assert from 'node:assert/strict';
import { OPAQUE_ORDER_LET_CODE, opaqueOrderHoldCode } from '../../lib/script-include.js';

// The AppDomain slot the claim, the sweep and the fetch lease share, read back from the code the server sends
export function fakeSlot() {
  const literal = '("(?:[^"\\\\]|\\\\.)*")';
  const entry = new RegExp(`new object\\[\\] \\{ ${literal}, ${literal}, UnityEngine\\.Time\\.realtimeSinceStartup \\+ ([\\d.]+)f \\}`);
  const own = new RegExp(`\\(string\\)live\\[0\\] != ${literal}`);
  const ours = new RegExp(`\\("" \\+ live\\[1\\]\\) == ${literal}`);
  const released = new RegExp(`\\(live\\[0\\] as string\\) == ${literal}`);
  const slot = { entry: null, now: 0, history: [] };
  const set = (value, why) => {
    slot.entry = value;
    slot.history.push({ why, entry: value });
  };
  const held = (token) => {
    const { entry: live } = slot;
    if (live?.kind === 'sweep') return live.out;
    if (live?.kind === 'claim' && live.token !== token && live.leaseEnd > slot.now) return live.out;
    return null;
  };
  const leased = (code) => {
    const [, token, out, seconds] = entry.exec(code);
    return { kind: 'claim', token: JSON.parse(token), out: JSON.parse(out), lease: Number(seconds), leaseEnd: slot.now + Number(seconds) };
  };
  slot.lease = ({ token, out, leaseMs }) => {
    const mine = held(token) === null || (slot.entry?.kind === 'sweep' && slot.entry.out === out);
    const seconds = Number((leaseMs / 1000).toFixed(1));
    if (mine) set({ kind: 'claim', token, out, lease: seconds, leaseEnd: slot.now + seconds }, 'lease');
    return mine;
  };
  slot.answer = (code) => {
    if (code === opaqueOrderHoldCode() || code === OPAQUE_ORDER_LET_CODE) return null;
    if (code.includes('bool mine = held == null')) {
      const token = JSON.parse(own.exec(code)[1]);
      const mine = held(token) === null || (slot.entry?.kind === 'sweep' && slot.entry.out === JSON.parse(ours.exec(code)[1]));
      if (mine) set(leased(code), 'lease');
      return mine;
    }
    if (code.includes('if (held == null)')) {
      const holder = held(JSON.parse(own.exec(code)[1]));
      if (holder === null) set(leased(code), 'claim');
      return holder;
    }
    const match = released.exec(code);
    assert.ok(match, `execute_code the fake slot cannot read:\n${code}`);
    const mine = slot.entry?.kind === 'claim' && slot.entry.token === JSON.parse(match[1]);
    if (mine) set(null, 'release');
    return mine;
  };
  return slot;
}
