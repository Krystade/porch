import { expect, test } from 'vitest';
import { ASK_MAX_AGE_MS, handleDoorAsk, serveDoorAsks, type DoorAskDeps } from '../src/door-asks.ts';

function rig(o: Partial<DoorAskDeps> = {}) {
  const did: string[] = [];
  const d: DoorAskDeps = { unlock: async () => { did.push('unlock'); return true; }, lock: async () => { did.push('lock'); return false; }, auto: async (on) => { did.push(`auto ${on}`); return 'ok'; },
    check: async () => { did.push('check'); }, busy: () => false, answer: async (id, r) => { did.push(`${id}=${r}`); }, log: () => {}, ...o };
  return { d, did };
}
test('does what is asked and says how it went', async () => {
  const r = rig();
  expect([await handleDoorAsk('unlock', 500, r.d), await handleDoorAsk('lock', 500, r.d), await handleDoorAsk('auto-off', 500, r.d), await handleDoorAsk('check', 500, r.d), await handleDoorAsk('open sesame', 0, r.d)])
    .toEqual(['ok', 'failed', 'ok', null, 'failed']);
  expect(r.did).toEqual(['unlock', 'lock', 'auto false', 'check']);
});
test('a late request never reaches the lock or the switch', async () => {
  const r = rig();
  for (const w of ['unlock', 'lock', 'auto-on', 'check']) await handleDoorAsk(w, ASK_MAX_AGE_MS + 1, r.d);
  expect(r.did).toEqual([]);
});
test('while a command is on its way, another is refused', async () => {
  const r = rig({ busy: () => true });
  expect(await handleDoorAsk('unlock', 0, r.d)).toBe('busy');
  expect(r.did).toEqual([]);
});
test('each request is done once, one from before a restart not at all, and a failure is answered', async () => {
  const r = rig({ lock: async () => { throw new Error('down'); } });
  let fire: (s: any) => void = () => {};
  serveDoorAsks({ collection: () => ({ onSnapshot: (f: any) => { fire = f; return () => {}; } }) } as any, r.d);
  const at = (ms: number) => ({ toMillis: () => ms });
  const snap = (what: string, id: string, written: number, now: number) => ({ readTime: at(now), docChanges: () => [{ type: 'modified', doc: { id: 'do', data: () => ({ do: what, id }), updateTime: at(written) } }] });
  fire(snap('unlock', 'old', 0, 60_000));
  fire(snap('unlock', 'a', 100_000, 100_200)); fire(snap('unlock', 'a', 100_000, 100_300));
  fire(snap('lock', 'b', 101_000, 101_100));
  await new Promise((d) => setTimeout(d, 5));
  expect(r.did.sort()).toEqual(['a=ok', 'b=failed', 'old=late', 'unlock']);
});
