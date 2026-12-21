// The poll fallbacks that stand in for Ring push on shared accounts. No network: a fake Ring REST client.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RingCameraSource, RingLink, friendlyRingError, pollActive, pollHistory, startPush } from '../src/ring.ts';
import type { CameraEvent } from '../src/camera.ts';

const cam = () => {
  let push: (n: any) => void = () => {};
  const raw = { id: 7, name: 'Front Door', onNewNotification: { subscribe: (cb: any) => { push = cb; } } } as any;
  const src = new RingCameraSource(raw);
  const got: CameraEvent[] = [];
  src.onEvent((e) => got.push(e));
  return { src, got, push: (n: any) => push(n) };
};
const iso = (t: number) => new Date(t).toISOString();
const seq = (got: CameraEvent[]) => got.map((e) => `${e.kind}/${e.via}`);
afterEach(() => vi.useRealTimers());

describe('pollActive', () => {
  it('reports an in-progress ring once, ignores other doorbells and repeats', async () => {
    vi.useFakeTimers();
    const c = cam();
    let active: any[] = [];
    const rest: any = { request: async () => active };
    const stop = pollActive(rest, [c.src], { everyMs: 3000 });
    active = [{ id: 1, doorbot_id: 7, kind: 'ding', detection_type: 'human' }, { id: 2, doorbot_id: 99, kind: 'ding' }];
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    stop();
    expect(c.got).toHaveLength(1);
    expect(c.got[0]).toMatchObject({ kind: 'ring', via: 'active', person: true, ringId: '1' });
  });
  it('a push already heard for the same visit wins; a different kind still gets through', async () => {
    vi.useFakeTimers();
    const c = cam();
    c.push({ android_config: { category: 'com.ring.pn.live-event.ding' }, data: { event: { ding: { id: 'x' } } } });
    expect(c.got).toHaveLength(1);
    const rest: any = { request: async () => [{ id: 5, doorbot_id: 7, kind: 'ding' }, { id: 6, doorbot_id: 7, kind: 'motion' }] };
    const stop = pollActive(rest, [c.src], { everyMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    stop();
    expect(seq(c.got)).toEqual(['ring/push', 'motion/active']);
  });
  it('never has two requests out at once: a hanging Ring does not pile up calls', async () => {
    vi.useFakeTimers();
    const c = cam();
    let calls = 0, release: (v: any) => void = () => {};
    const rest: any = { request: () => { calls++; return new Promise((r) => { release = r; }); } };
    const stop = pollActive(rest, [c.src], { everyMs: 3000 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(1);
    release([]);
    await vi.advanceTimersByTimeAsync(3000);
    stop();
    expect(calls).toBe(2);
  });
  it('asks Ring to fail fast instead of retrying a dead network forever', async () => {
    vi.useFakeTimers();
    const c = cam();
    const seen: any[] = [];
    const rest: any = { request: async (o: any) => { seen.push(o); return []; } };
    const stop = pollActive(rest, [c.src], { everyMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    stop();
    expect(seen[0]).toMatchObject({ allowNoResponse: true, timeout: 20_000 });
  });
});

describe('one visit, several routes', () => {
  it('the event list showing a ring 66 s after dings/active does not report it again', async () => {
    vi.useFakeTimers();
    const c = cam();
    const start = Date.now();
    c.src.fromPoll('ring', start, 'active', { ringId: '901' });
    await vi.advanceTimersByTimeAsync(66_000);
    expect(c.src.fromPoll('ring', start + 1500, 'history', { ringId: 'h-77' })).toBe(false);   // ids from different routes may differ; the start time matches
    expect(seq(c.got)).toEqual(['ring/active']);
  });
  it('the same Ring id is the same visit even when the start times disagree', () => {
    const c = cam();
    c.src.fromPoll('motion', 1_000_000, 'active', { ringId: '42' });
    expect(c.src.fromPoll('motion', 1_000_000 + 40_000, 'history', { ringId: '42' })).toBe(false);
    expect(c.got).toHaveLength(1);
  });
  it('a second visitor 43 s after the first is a new visit', () => {
    const c = cam();
    const t = Date.now();
    c.src.fromPoll('ring', t, 'active', { ringId: '1' });
    expect(c.src.fromPoll('ring', t + 43_000, 'active', { ringId: '2' })).toBe(true);
    expect(seq(c.got)).toEqual(['ring/active', 'ring/active']);
  });
});

describe('pollHistory', () => {
  it('skips what was already listed at start, reports a new finished event unless a faster route caught it', async () => {
    vi.useFakeTimers();
    const c = cam();
    const now = () => iso(Date.now());
    let items: any[] = [{ event_id: 'old', event_type: 'motion', start_time: now() }];
    const rest: any = { request: async () => ({ items }) };
    const stop = pollHistory(rest, [c.src], { everyMs: 15000 });
    await vi.advanceTimersByTimeAsync(0);
    items = [{ event_id: 'm1', event_type: 'motion', start_time: now() }, ...items];
    await vi.advanceTimersByTimeAsync(15000);
    expect(seq(c.got)).toEqual(['motion/history']);
    c.src.fromPoll('ring', Date.now(), 'active');
    items = [{ event_id: 'd1', event_type: 'ding', start_time: now() }, ...items];
    await vi.advanceTimersByTimeAsync(15000);
    stop();
    expect(seq(c.got)).toEqual(['motion/history', 'ring/active']);
  });
  it('after Ring is unreachable for 5 min, every visit from the outage is still reported, from a deeper read', async () => {
    vi.useFakeTimers();
    const c = cam();
    const link = new RingLink(() => {});
    let down = false, items: any[] = [];
    const urls: string[] = [];
    const rest: any = { request: async (o: any) => { urls.push(o.url); if (down) throw new Error('fetch failed'); return { items }; } };
    const stop = pollHistory(rest, [c.src], { everyMs: 5000, link });
    await vi.advanceTimersByTimeAsync(0);
    const t0 = Date.now();
    down = true;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(link.check()).toBe(false);
    expect(link.lastError).toBe("Can't reach Ring");
    down = false;
    items = [{ event_id: 'r1', event_type: 'ding', start_time: iso(t0 + 30_000) }, { event_id: 'm1', event_type: 'motion', start_time: iso(t0 + 60_000) }].reverse();
    urls.length = 0;
    await vi.advanceTimersByTimeAsync(5000);
    stop();
    expect(seq(c.got)).toEqual(['ring/history', 'motion/history']);
    expect(urls[0]).toMatch(/limit=100$/);
    expect(link.check()).toBe(true);
    expect(link.lastPollAt).toBeGreaterThan(t0 + 5 * 60_000);
  });
  it('given a start time, the first read reports visits Ring lists from then on (and a little before), not older ones', async () => {
    vi.useFakeTimers();
    const c = cam();
    const start = Date.now();
    const items = [
      { event_id: 'a', event_type: 'motion', start_time: iso(start - 30 * 60_000) },   // well before: the backfill's job
      { event_id: 'b', event_type: 'ding', start_time: iso(start - 2 * 60_000) },      // began before start, ended after
      { event_id: 'c', event_type: 'on_demand', start_time: iso(start) },
    ];
    const stop = pollHistory({ request: async () => ({ items }) } as any, [c.src], { since: start });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(c.got.map((e) => `${e.kind}/${e.ringId}`)).toEqual(['ring/b']);
  });
});

describe('Ring reachability', () => {
  it('a revoked token reads as "Ring sign-in needed"; a failing poll logs once, not every few seconds', async () => {
    vi.useFakeTimers();
    const c = cam();
    const logs: string[] = [];
    const link = new RingLink((m) => logs.push(m));
    const rest: any = { request: async () => { throw new Error('Refresh token is not valid.  Unable to authenticate with Ring servers.'); } };
    const stop = pollActive(rest, [c.src], { everyMs: 3000, link, log: (m) => logs.push(m) });
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    stop();
    expect(link.lastError).toBe('Ring sign-in needed');
    expect(link.check()).toBe(false);
    expect(logs.filter((l) => /active visits failed/.test(l))).toEqual(['Ring active visits failed: Ring sign-in needed']);
    expect(logs).toContain("Ring hasn't answered for 2+ min: Ring sign-in needed");
  });
  it('the heartbeat says whether Ring answers and Live works, and why not', () => {
    let t = 1_000_000;
    const link = new RingLink(() => {}, () => t);
    link.ok(); link.polled(t);
    expect(link.status({ ok: true, failedAt: null })).toEqual({ ringOk: true, lastRingPollAt: 1_000_000, liveOk: true, lastError: null, lastErrorAt: null });
    expect(link.status({ ok: false, failedAt: 5 })).toEqual({ ringOk: true, lastRingPollAt: 1_000_000, liveOk: false, lastError: 'Live view is unavailable', lastErrorAt: 5 });
    t += 30_000;
    link.fail(new Error('fetch failed'), 'event history');
    expect(link.status({ ok: true, failedAt: null }).ringOk).toBe(true);   // one failed poll isn't an outage
    t += 2 * 60_000;
    expect(link.status({ ok: true, failedAt: null })).toEqual({ ringOk: false, lastRingPollAt: 1_000_000, liveOk: true, lastError: "Can't reach Ring", lastErrorAt: 1_030_000 });
  });
  it('maps what Ring throws to short reasons', () => {
    expect(friendlyRingError(Object.assign(new Error('x'), { response: { status: 429 } }))).toBe('Ring is limiting requests');
    expect(friendlyRingError(Object.assign(new Error('x'), { response: { status: 500 } }))).toBe('Ring answered 500');
    expect(friendlyRingError(new Error('The operation was aborted due to timeout'))).toBe("Ring didn't answer in time");
    expect(friendlyRingError(new Error('Failed to refresh Ring access token (invalid_grant)'))).toBe('Ring sign-in needed');
  });
});

describe('Ring push registration', () => {
  it('is logged step by step, and one that never gets ready is torn down and tried again', async () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const receivers: any[] = [];
    const api: any = {
      registerPushReceiver() {
        const handlers: Record<string, () => void> = {};
        let ready: () => void = () => {};
        const pr = { whenReady: new Promise<void>((r) => { ready = r; }), destroyed: false, on: (n: string, f: () => void) => { handlers[n] = f; },
          onCredentialsChanged: () => {}, onNotification: () => {}, destroy() { this.destroyed = true; }, ready: () => ready(), handlers };
        receivers.push(pr);
        api.pushReceiver = pr;
        return new Promise(() => {});   // ring-client-api's connect() waits for "ready" with no timeout
      },
    };
    const stop = startPush(api, [], (m) => logs.push(m), { readyMs: 1000, firstRetryMs: 5000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(receivers[0].destroyed).toBe(true);
    expect(logs).toEqual(['Ring push: registering', 'Ring push: not ready after 1 s; trying again in 5 s']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(logs.at(-1)).toBe('Ring push: registering (attempt 2)');
    receivers[1].handlers.ON_CONNECT();
    receivers[1].ready();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(logs.slice(-2)).toEqual(['Ring push: connected to Google (FCM)', 'Ring push: ready; rings and motion should now arrive in seconds ("via push" in this log)']);
    expect(receivers).toHaveLength(2);
  });
});

describe('ringAnalysis', () => {
  it('maps detections, named faces and a real description; drops the placeholder text', async () => {
    const { ringAnalysis } = await import('../src/ring.ts');
    expect(ringAnalysis({ person_detected: true, detection_type: 'human', detection_types: [{ detection_type: 'human' }, { detection_type: 'package_delivery' }],
      profiles: [{ resolution_status: 'named', profile_name: 'Alex' }, { resolution_status: 'unknown', profile_name: null }],
      full_description: 'Alex drops off a box at the door.' }))
      .toEqual({ tags: ['person', 'package'], names: ['Alex'], description: 'Alex drops off a box at the door.' });
    expect(ringAnalysis({ person_detected: null, detection_type: null, full_description: 'Motion detected.' }))
      .toEqual({ tags: [], names: [], description: null });
    expect(ringAnalysis(null)).toEqual({ tags: [], names: [], description: null });
  });
});
