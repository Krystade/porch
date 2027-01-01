import { describe, expect, it } from 'vitest';
import { decide, DOOR, duration, optedIn, pacificTime, ringWatch, settled, STALE_MS, tick, type Beat, type Deps, type Device, type PushBody, type Watchdog } from '../src/watchdog';

const MIN = 60_000;
// Mon 21 Dec 2026, 10:39 UTC = 2:39 AM PST (UTC-8).
const T = Date.UTC(2026, 11, 21, 10, 39);

describe('pacificTime', () => {
  it('formats in Pacific standard time in winter', () => {
    expect(pacificTime(T, T + 30 * MIN)).toBe('2:39 AM');
  });
  it('follows daylight time in summer (UTC-7), not a fixed offset', () => {
    const july = Date.UTC(2026, 6, 4, 9, 39);
    expect(pacificTime(july, july + MIN)).toBe('2:39 AM');
  });
  it('uses the Pacific day, not the UTC day, to decide when to add the weekday', () => {
    // 07:58 UTC Mon = 11:58 PM Sun Pacific; asked at 2:39 AM Mon Pacific.
    expect(pacificTime(Date.UTC(2026, 11, 21, 7, 58), T)).toBe('Sun 11:58 PM');
    // 23:00 UTC Sun = 3 PM Sun Pacific; asked at 11 PM Sun Pacific, which is already Monday in UTC.
    expect(pacificTime(Date.UTC(2026, 11, 20, 23, 0), Date.UTC(2026, 11, 21, 7, 0))).toBe('3:00 PM');
  });
});

describe('duration', () => {
  it('reads hours and minutes', () => {
    expect(duration(7 * 60 * MIN + 50 * MIN)).toBe('7 h 50 m');
    expect(duration(3 * 60 * MIN)).toBe('3 h');
    expect(duration(12 * MIN + 20_000)).toBe('12 m');
    expect(duration(5_000)).toBe('1 m');
  });
});

describe('decide', () => {
  const up: Watchdog = { state: 'up', since: T - 86_400_000, notifiedAt: null };

  it('is not down at exactly 10 minutes, and is just past it', () => {
    expect(STALE_MS).toBe(10 * MIN);
    expect(decide(T + 10 * MIN, { at: T }, up)).toEqual({ next: up, alert: null });
    const d = decide(T + 10 * MIN + 1, { at: T }, up);
    expect(d.next).toEqual({ state: 'down', since: T, notifiedAt: null });
    expect(d.alert).toEqual({ title: 'Porch is offline', body: "The recorder hasn't checked in since 2:39 AM." });
  });

  it('alerts the first time there is no stored state and the beat is stale', () => {
    expect(decide(T + 30 * MIN, { at: T }, null).alert?.title).toBe('Porch is offline');
  });

  it('does not repeat the offline alert once it was delivered', () => {
    const down: Watchdog = { state: 'down', since: T, notifiedAt: T + 12 * MIN };
    expect(decide(T + 17 * MIN, { at: T }, down)).toEqual({ next: down, alert: null });
    expect(decide(T + 5 * 3600_000, { at: T }, down)).toEqual({ next: down, alert: null });
  });

  it('retries an offline alert that reached nobody, keeping the original time', () => {
    const down: Watchdog = { state: 'down', since: T, notifiedAt: null };
    const d = decide(T + 40 * MIN, { at: T }, down);
    expect(d.next).toEqual(down);
    expect(d.alert?.body).toBe("The recorder hasn't checked in since 2:39 AM.");
  });

  it('says back online with how long it was out (from the latest beat)', () => {
    const down: Watchdog = { state: 'down', since: T, notifiedAt: T + 12 * MIN };
    const back = T + 7 * 60 * MIN + 50 * MIN;
    const d = decide(back + 2 * MIN, { at: back }, down);
    expect(d.next).toEqual({ state: 'up', since: back, notifiedAt: null });
    expect(d.alert).toEqual({ title: 'Porch is back online', body: 'Offline 7 h 50 m.' });
  });

  it('measures the outage to the restart when the recorder restarted after it began', () => {
    const down: Watchdog = { state: 'down', since: T, notifiedAt: T + 12 * MIN };
    const beat: Beat = { at: T + 64 * MIN, startedAt: T + 60 * MIN };
    expect(decide(T + 65 * MIN, beat, down).alert?.body).toBe('Offline 1 h.');
    // A startedAt from before the outage (network blip, same process) is ignored.
    expect(decide(T + 65 * MIN, { at: T + 64 * MIN, startedAt: T - 3600_000 }, down).alert?.body).toBe('Offline 1 h 4 m.');
  });

  it('ends a down nobody was told about without a back-online alert', () => {
    const d = decide(T + 30 * MIN, { at: T + 29 * MIN }, { state: 'down', since: T, notifiedAt: null });
    expect(d).toEqual({ next: { state: 'up', since: T + 29 * MIN, notifiedAt: null }, alert: null });
  });

  it('stays quiet while up, and when the recorder never wrote a heartbeat', () => {
    expect(decide(T + MIN, { at: T }, up)).toEqual({ next: up, alert: null });
    expect(decide(T + MIN, { at: T }, null)).toEqual({ next: { state: 'up', since: T, notifiedAt: null }, alert: null });
    expect(decide(T, null, up)).toEqual({ next: up, alert: null });
  });
});

describe('the door unlock and Ring', () => {
  const up: Watchdog = { state: 'up', since: T - 86_400_000, notifiedAt: null };
  it('say what stopped and what to do, under their own tags', () => {
    expect(decide(T + 11 * MIN, { at: T }, up, DOOR).alert).toEqual({ title: 'The door unlock stopped', body: 'Use your code. No sign of it since 2:39 AM; the recorder is still on.' });
    const ring = ringWatch('Ring sign-in needed');
    expect(decide(T + 20 * MIN, { at: T }, up, ring).alert).toBeNull();
    expect(decide(T + 21 * MIN, { at: T }, up, ring).alert).toEqual({ title: "Porch can't reach Ring", body: 'No visits seen since 2:39 AM: Ring sign-in needed.' });
    expect(new Set([DOOR.tag, ring.tag, 'porch-recorder']).size).toBe(3);
  });
  it('are only judged while the recorder is up and has been for 10 minutes', () => {
    const beat = { at: T - MIN, startedAt: T - 60 * MIN };
    expect(settled(T, beat, up)).toBe(true);
    expect([settled(T, null, up), settled(T, beat, null), settled(T, { at: T - 11 * MIN }, up), settled(T, beat, { ...up, state: 'down' }), settled(T, beat, { ...up, since: T - 5 * MIN }), settled(T, { at: T, startedAt: T - 5 * MIN }, up)])
      .toEqual([false, false, false, false, false, false]);
  });
});

describe('optedIn', () => {
  const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' } };
  it('keeps only devices with offlineAlerts === true and a usable subscription', () => {
    const got = optedIn([
      { name: 'n/jack', fields: { subscription: sub, rings: true, motion: true, offlineAlerts: true } },
      { name: 'n/off', fields: { subscription: sub, rings: true, motion: true, offlineAlerts: false } },
      { name: 'n/unset', fields: { subscription: sub, rings: true, motion: true } },
      { name: 'n/string', fields: { subscription: sub, offlineAlerts: 'true' } },
      { name: 'n/http', fields: { subscription: { ...sub, endpoint: 'http://x' }, offlineAlerts: true } },
      { name: 'n/nokeys', fields: { subscription: { endpoint: sub.endpoint }, offlineAlerts: true } },
    ]);
    expect(got).toEqual([{ name: 'n/jack', endpoint: sub.endpoint, p256dh: 'p', auth: 'a' }]);
  });
});

describe('tick', () => {
  function world(beat: Beat | null, state: Watchdog | null, statuses: Record<string, number>) {
    const w = { state, pushes: [] as { name: string; body: PushBody }[], removed: [] as string[], saves: 0, now: T };
    const deps = (): Deps => ({
      now: w.now, url: 'https://example.test/porch/',
      heartbeat: async () => beat, watchdog: async () => w.state,
      save: async (s) => { w.state = s; w.saves++; },
      devices: async () => Object.keys(statuses).map((name): Device => ({ name, endpoint: `https://push.test/${name}`, p256dh: 'p', auth: 'a' })),
      push: async (d, body) => { w.pushes.push({ name: d.name, body }); return statuses[d.name]; },
      remove: async (d) => { w.removed.push(d.name); },
      log: () => {},
    });
    return { w, deps };
  }

  it('alerts once, removes 404/410 devices, records the delivery, and stays quiet on the next ticks', async () => {
    const { w, deps } = world({ at: T - 11 * MIN }, { state: 'up', since: T - 86_400_000, notifiedAt: null }, { ok: 201, gone: 410, missing: 404, flaky: 500 });
    const r = await tick(deps());
    expect(r.sent).toBe(1);
    expect(w.removed.sort()).toEqual(['gone', 'missing']);
    expect(w.pushes[0].body).toMatchObject({ title: 'Porch is offline', url: 'https://example.test/porch/', tag: 'porch-recorder' });
    expect(w.state).toEqual({ state: 'down', since: T - 11 * MIN, notifiedAt: T });
    w.pushes = []; w.now = T + 5 * MIN;
    await tick(deps());
    w.now = T + 60 * MIN;
    await tick(deps());
    expect(w.pushes).toEqual([]);
    expect(w.saves).toBe(1);
  });

  it('keeps notifiedAt null when nothing was delivered, so the next tick retries', async () => {
    const { w, deps } = world({ at: T - 11 * MIN }, null, { flaky: 500 });
    await tick(deps());
    expect(w.state).toEqual({ state: 'down', since: T - 11 * MIN, notifiedAt: null });
    w.pushes = []; w.now = T + 5 * MIN;
    await tick(deps());
    expect(w.pushes.map((p) => p.body.title)).toEqual(['Porch is offline']);
  });

  it('sends back online when the heartbeat returns after a delivered offline alert', async () => {
    const { w, deps } = world({ at: T }, { state: 'down', since: T - 470 * MIN, notifiedAt: T - 460 * MIN }, { ok: 201 });
    await tick(deps());
    expect(w.pushes.map((p) => p.body.body)).toEqual(['Offline 7 h 50 m.']);
    expect(w.state).toEqual({ state: 'up', since: T, notifiedAt: T });
  });

  it('sends nothing and writes nothing while the recorder is healthy', async () => {
    const up: Watchdog = { state: 'up', since: T - 86_400_000, notifiedAt: null };
    const { w, deps } = world({ at: T - MIN }, up, { ok: 201 });
    await tick(deps());
    expect(w.pushes).toEqual([]);
    expect(w.saves).toBe(0);
  });
});
