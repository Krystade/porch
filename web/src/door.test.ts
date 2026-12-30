import { expect, it } from 'vitest';
import { DOOR_STALE_MS, doorError, doorView, type DoorStatus } from './door';

const now = new Date(2026, 5, 10, 20).getTime();
const d = (o: Partial<DoorStatus> = {}): DoorStatus => ({ at: now, locked: true, lockedAt: now, auto: true, relocks: false, ...o });
it('offers only what makes sense, and nothing when the state is unknown or old', () => {
  expect(doorView(null, now)).toBeNull();
  expect(doorView(d(), now)).toMatchObject({ can: 'unlock', title: 'Locked', open: false });
  expect(doorView(d({ locked: false }), now)).toMatchObject({ can: 'lock', open: true, sub: "Won't lock by itself" });
  expect(doorView(d({ locked: false, relocks: true }), now)!.sub).toMatch(/15 s/);
  for (const x of [d({ locked: null }), d({ locked: false, at: now - DOOR_STALE_MS })]) expect(doorView(x, now)).toMatchObject({ can: null, open: false, title: 'Lock not answering' });
});
it('says who unlocked last, with the day if it was not today', () => {
  expect(doorView(d({ last: { who: 'Sam', at: now - 3600_000 } }), now)!.last).toBe('Sam, 7:00 PM');
  expect(doorView(d({ last: { who: 'Sam', at: now - 25 * 3600_000 } }), now)!.last).toBe('Sam, Tue 7:00 PM');
});
it('only success is silent', () => {
  expect(doorError('unlock', 'ok')).toBeNull();
  for (const r of ['failed', 'busy', 'late', 'offline', 'no-answer', 'no-phones', '?']) expect(doorError('lock', r)).toBeTruthy();
});
