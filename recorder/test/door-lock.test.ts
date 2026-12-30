import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { DoorLock, type DoorLockDeps } from '../src/door-lock.ts';
import { accessToken, doorSwitch, forgetSession, saveSession, setSwitch } from '../src/door-switch.ts';

const dir = mkdtempSync(join(tmpdir(), 'porch-door-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function rig(o: Partial<DoorLockDeps> & { confirm?: boolean } = {}) {
  const sent: boolean[] = [], alerts: string[] = []; let connects = 0, closed = 0;
  const lock = new DoorLock({ enabled: () => true, locked: async () => true, log: () => {}, remindMs: 1e9,
    alert: async (t) => { alerts.push(t); return 1; },
    connect: async () => { connects++; return { set: async (v: boolean) => { sent.push(v); return o.confirm ?? true; }, close: () => { closed++; } }; }, ...o });
  return { lock, sent, alerts, connects: () => connects, closed: () => closed };
}

test('switched off: no connection, no command, no alert', async () => {
  const r = rig({ enabled: () => false });
  r.lock.prepare();
  expect(await r.lock.unlock('A')).toBeNull();
  expect([r.connects(), r.sent, r.alerts]).toEqual([0, [], []]);
});
test('switched off after connecting: still no command', async () => {
  let on = true; const r = rig({ enabled: () => on });
  r.lock.prepare(); on = false;
  expect(await r.lock.unlock('A')).toBeNull();
  await new Promise((d) => setTimeout(d, 0));
  expect([r.sent, r.closed()]).toEqual([[], 1]);
});
test('unlocks once over the ready connection and alerts', async () => {
  const r = rig(); r.lock.prepare();
  expect(await r.lock.unlock('A')).toBe('opened');
  expect([r.connects(), r.sent, r.alerts, r.closed()]).toEqual([1, [false], ['Front door unlocked'], 1]);
});
test('a dead connection is replaced; a sent but unconfirmed unlock is never repeated, and the alert says so', async () => {
  let n = 0; const sent: boolean[] = [];
  const line = (dead: boolean) => ({ set: async (v: boolean) => { if (dead) throw new Error('closed'); sent.push(v); return false; }, close() {} });
  const r = rig({ connect: async () => line(n++ === 0) }); r.lock.prepare();
  expect(await r.lock.unlock('A')).toBeNull();
  expect([n, sent, r.alerts]).toEqual([2, [false], ['Front door may be unlocked']]);
});
test('no connection at all: says to use the code', async () => {
  const r = rig({ connect: async () => { throw new Error('down'); } });
  expect(await r.lock.unlock('A')).toBeNull();
  expect(r.alerts).toEqual(["Couldn't unlock the front door"]);
});
test('a door left unlocked, or in an unknown state, gets a second alert; a locked one does not', async () => {
  for (const [state, extra] of [[false, ['Front door still unlocked']], [null, ['Is the front door locked?']], [true, []]] as const) {
    const r = rig({ locked: async () => state, remindMs: 1 });
    await r.lock.unlock('A'); await new Promise((d) => setTimeout(d, 30));
    expect(r.alerts).toEqual(['Front door unlocked', ...extra]);
  }
});
test('the switch is off when missing, damaged or without a lock', () => {
  const f = join(dir, 'switch.json');
  expect(doorSwitch(f).on).toBe(false);
  for (const s of ['{"on":tr', '{"on":"true","lockId":1}', '{"on":true}']) { writeFileSync(f, s); expect(doorSwitch(f).on).toBe(false); }
  setSwitch({ on: true, lockId: 5 }, f);
  expect(doorSwitch(f)).toEqual({ on: true, lockId: 5 });
});
test('the sign-in is renewed only when needed, once at a time, saved, and stays deleted once switched off', async () => {
  const f = join(dir, 'session.json'), soon = Date.now() / 1000 + 3600; let n = 0;
  const renew = async (r: string) => { n++; await new Promise((d) => setTimeout(d, 5)); return { access: `${r}+`, refresh: 'R2', expires: soon }; };
  saveSession({ access: 'A', refresh: 'R', expires: soon }, f);
  expect(await accessToken(false, f, renew)).toBe('A');
  saveSession({ access: 'A', refresh: 'R', expires: 1 }, f);
  expect(await Promise.all([accessToken(false, f, renew), accessToken(false, f, renew)])).toEqual(['R+', 'R+']);
  expect([n, await accessToken(false, f, renew)]).toEqual([1, 'R+']);
  const late = accessToken(true, f, renew); forgetSession(f); await late;
  expect(existsSync(f)).toBe(false);
});
test('a door that was already unlocked is not reported as opened by us', async () => {
  const r = rig({ confirm: false, locked: async () => false });
  expect(await r.lock.unlock('A')).toBe('already');
});
test('locking again sends one lock command, and none when it is locked by hand', async () => {
  const r = rig({ locked: async () => false });
  expect(await r.lock.lockAgain()).toBe(true);
  expect([r.sent, r.alerts]).toEqual([[true], ['Front door locked again']]);
  const h = rig();
  expect(await h.lock.lockAgain()).toBe(true);
  expect([h.sent, h.alerts]).toEqual([[], []]);
});
test('the button in Porch unlocks with the switch off, and reports the state; locking with it only alerts on failure', async () => {
  const states: unknown[] = [], r = rig({ enabled: () => false, locked: async () => false, state: (l, w) => states.push([l, w]) });
  const going = r.lock.unlock('Porch button', 'button');
  expect(r.lock.busy).toBe(true);
  expect(await going).toBe('opened');
  expect(await r.lock.lockAgain(true)).toBe(true);
  expect([r.sent, r.alerts, states, r.lock.busy]).toEqual([[false, true], ['Front door unlocked'], [[false, 'Porch button'], [true, undefined]], false]);
});
test('turning the switch off keeps the lock known', () => {
  const f = join(dir, 'off.json');
  setSwitch({ on: false, lockId: 5 }, f);
  expect(doorSwitch(f)).toEqual({ on: false, lockId: 5 });
});
test('an access time unlocks with the switch off, but not once it is over', async () => {
  let open = true; const r = rig({ enabled: () => false, timed: () => open });
  expect(await r.lock.unlock('A', 'time')).toBe('opened');
  open = false;
  expect(await r.lock.unlock('A', 'time')).toBeNull();
  expect(r.sent).toEqual([false]);
});
