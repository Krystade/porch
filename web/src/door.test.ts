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
it("keeps the phone's own trouble apart from the lock's", () => {
  const old = d({ at: now - DOOR_STALE_MS });
  expect(doorView(old, now, 'checking')).toMatchObject({ can: null, title: 'Checking the lock…' });
  expect(doorView(d(), now, 'checking')).toMatchObject({ can: 'unlock', title: 'Locked' });
  expect(doorView(d(), now, 'offline')).toMatchObject({ can: null, online: false, title: 'No connection' });
  expect(doorView(old, now, 'ok')).toMatchObject({ can: null, title: 'Lock not answering' });
});
it('offers nothing while the PC cannot hear the app', () => {
  expect(doorView(d({ hears: false }), now)).toMatchObject({ can: null, online: false, title: 'Lock not answering' });
});
it('says who it opens for and what is going on at the door', () => {
  expect(doorView(d({ who: ['Sam'] }), now)!.sub).toBe('Unlocks for Sam on arrival');
  expect(doorView(d({ who: ['Sam', 'Alex', 'Kim'] }), now)!.sub).toBe('Unlocks for Sam, Alex and Kim on arrival');
  expect(doorView(d({ who: ['Sam'], video: false }), now)!.sub).toBe('No doorbell video: use your code');
  expect(doorView(d({ who: ['Sam'], doing: 'looking' }), now)).toMatchObject({ title: 'Locked', can: 'unlock', sub: 'Looking for a face…' });
  expect(doorView(d({ doing: 'unlocking' }), now)).toMatchObject({ title: 'Unlocking…', can: null, online: true });
  expect(doorView(d({ doing: 'unlocking', at: now - DOOR_STALE_MS }), now)!.title).toBe('Lock not answering');
});
it('says who unlocked last, with the day if it was not today', () => {
  expect(doorView(d({ last: { who: 'Sam', at: now - 3600_000 } }), now)!.last).toBe('Sam, 7:00 PM');
  expect(doorView(d({ last: { who: 'Sam', at: now - 25 * 3600_000 } }), now)!.last).toBe('Sam, Tue 7:00 PM');
});
it('only success is silent', () => {
  expect(doorError('unlock', 'ok')).toBeNull();
  for (const r of ['failed', 'busy', 'late', 'offline', 'no-answer', 'no-phones', '?']) expect(doorError('lock', r)).toBeTruthy();
});
