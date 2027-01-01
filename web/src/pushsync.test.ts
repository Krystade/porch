import { describe, expect, it } from 'vitest';
import { alertsWriter, applyPrefs, justTurnedOn, NO_PREFS, RINGS_ONLY, resync, type Prefs, type PushEnv, type Saved, type SubLike, type Synced } from './pushsync';

function fake(o: { perm?: NotificationPermission; sub?: string | null; docs?: Record<string, Prefs>; saved?: Saved | null; subscribeFails?: boolean; support?: PushEnv['support'] } = {}) {
  let sub: SubLike | null = null;
  let n = 0;
  const mk = (endpoint: string): SubLike => ({ endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => { if (sub?.endpoint === endpoint) sub = null; return true; } });
  if (o.sub) sub = mk(o.sub);
  const docs: Record<string, Prefs> = { ...(o.docs ?? {}) };
  let saved: Saved | null = o.saved ?? null;
  let perm: NotificationPermission = o.perm ?? 'granted';
  const calls: string[] = [];
  const env: PushEnv = {
    support: o.support ?? 'ok',
    permission: () => perm,
    requestPermission: async () => { calls.push('ask'); if (perm === 'default') perm = 'granted'; return perm; },
    getSubscription: async () => sub,
    subscribe: async () => { calls.push('subscribe'); if (o.subscribeFails) throw new Error('NotAllowedError'); sub = mk(`https://push.example/new${++n}`); return sub; },
    idOf: async (e) => `id:${e}`,
    readDevice: async (id) => docs[id] ?? null,
    writeDevice: async (id, s, p) => { calls.push(`write ${id}`); expect(s.endpoint).toMatch(/^https:/); docs[id] = p; },
    deleteDevice: async (id) => { calls.push(`delete ${id}`); delete docs[id]; },
    saved: { get: () => saved, set: (s) => { saved = s; } },
  };
  return { env, docs, calls, saved: () => saved, sub: () => sub };
}

describe('re-sync on open', () => {
  it('a subscription iOS dropped is re-subscribed with the switches this phone had', async () => {
    const f = fake({ sub: null, saved: { prefs: RINGS_ONLY, deviceId: 'id:https://push.example/old' } });
    const r = await resync(f.env);
    expect(r.state).toBe('on');
    expect(f.calls).toContain('subscribe');
    expect(f.docs['id:https://push.example/new1']).toEqual(RINGS_ONLY);
    expect(f.calls).toContain('delete id:https://push.example/old');   // the stale endpoint's doc goes
    expect(f.saved()?.deviceId).toBe('id:https://push.example/new1');
  });
  it('a device doc the PC deleted (dead subscription) means a fresh subscription, not re-saving the dead one', async () => {
    const f = fake({ sub: 'https://push.example/dead', saved: { prefs: RINGS_ONLY, deviceId: 'id:https://push.example/dead' } });
    const r = await resync(f.env);
    expect(r.state).toBe('on');
    expect(f.docs['id:https://push.example/dead']).toBeUndefined();
    expect(f.sub()?.endpoint).toBe('https://push.example/new1');
  });
  it('an existing device doc is refreshed (keys, updatedAt) and its switches win', async () => {
    const motion = { ...NO_PREFS, motion: true };
    const f = fake({ sub: 'https://push.example/a', docs: { 'id:https://push.example/a': motion }, saved: null });
    const r = await resync(f.env);
    expect(r).toMatchObject({ state: 'on', prefs: motion, deviceId: 'id:https://push.example/a' });
    expect(f.calls).toEqual(['write id:https://push.example/a']);
  });
  it('when subscribing needs a tap, it says alerts stopped instead of failing silently', async () => {
    const f = fake({ sub: null, saved: { prefs: RINGS_ONLY }, subscribeFails: true });
    expect((await resync(f.env)).state).toBe('gone');
  });
  it('never turned on, turned off on purpose, denied, or in a Safari tab: no subscribing', async () => {
    expect((await resync(fake({ sub: null }).env)).state).toBe('off');
    const opted = await resync(fake({ sub: null, saved: { prefs: NO_PREFS, optOut: true } }).env);
    expect(opted).toMatchObject({ state: 'off', optOut: true });
    expect((await resync(fake({ perm: 'denied' }).env)).state).toBe('denied');
    expect((await resync(fake({ perm: 'default' }).env)).state).toBe('off');
    expect((await resync(fake({ support: 'home-screen' }).env)).state).toBe('install');
  });
});

describe('switches from a tap', () => {
  it('turning rings on asks first, subscribes, writes the doc and remembers it', async () => {
    const f = fake({ perm: 'default', sub: null });
    const r = await applyPrefs(f.env, RINGS_ONLY);
    expect(f.calls[0]).toBe('ask');
    expect(r.state).toBe('on');
    expect(f.saved()).toMatchObject({ prefs: RINGS_ONLY, optOut: false });
  });
  it('turning everything off deletes the doc and remembers it was on purpose', async () => {
    const f = fake({ sub: 'https://push.example/a', docs: { 'id:https://push.example/a': RINGS_ONLY } });
    const r = await applyPrefs(f.env, NO_PREFS);
    expect(r).toMatchObject({ state: 'off', optOut: true });
    expect(f.docs).toEqual({});
  });
  it('a refused permission is an error with the way back', async () => {
    await expect(applyPrefs(fake({ perm: 'denied' }).env, RINGS_ONLY)).rejects.toThrow(/Notifications > Porch/);
  });
});

it('"Porch offline" alone keeps the phone signed up', async () => {
  const f = fake({ sub: null });
  const only = { ...NO_PREFS, offlineAlerts: true };
  expect(await applyPrefs(f.env, only)).toMatchObject({ state: 'on', prefs: only, optOut: false });
  expect(await resync(f.env)).toMatchObject({ state: 'on', prefs: only });
});

describe('re-sync with no signal', () => {
  it('does not wait on the refresh write (offline it never settles), so the switches still load', async () => {
    const f = fake({ sub: 'https://push.example/a', docs: { 'id:https://push.example/a': RINGS_ONLY } });
    f.env.writeDevice = () => new Promise(() => {});   // Firestore offline: queued, never resolves
    const r = await Promise.race([resync(f.env), new Promise((res) => setTimeout(() => res('hung'), 200))]);
    expect(r).toMatchObject({ state: 'on', prefs: RINGS_ONLY, deviceId: 'id:https://push.example/a' });
  });
});

describe('a tap always wins over a re-sync', () => {
  const later = <T,>() => { let r!: (v: T) => void; const p = new Promise<T>((x) => { r = x; }); return { p, r }; };
  const s = (rings: boolean): Synced => ({ state: 'on', prefs: { ...NO_PREFS, rings } });
  it('a re-sync that started before a tap and lands after it is dropped', async () => {
    const seen: Synced[] = [];
    const w = alertsWriter<Synced>((v) => seen.push(v));
    const sync = later<Synced>(), tap = later<Synced>();
    const a = w.sync(sync.p), b = w.tap(tap.p);
    tap.r(s(false)); await b;
    sync.r(s(true)); await a;
    expect(seen).toEqual([s(false)]);
  });
  it('a re-sync that started during a tap is dropped too (it may have read the doc before the tap wrote it)', async () => {
    const seen: Synced[] = [];
    const w = alertsWriter<Synced>((v) => seen.push(v));
    const tap = later<Synced>(), sync = later<Synced>();
    const b = w.tap(tap.p), a = w.sync(sync.p);
    tap.r(s(false)); await b;
    sync.r(s(true)); await a;
    expect(seen).toEqual([s(false)]);
  });
  it('a re-sync after the tap applies; of two re-syncs only the newest does', async () => {
    const seen: Synced[] = [];
    const w = alertsWriter<Synced>((v) => seen.push(v));
    await w.tap(Promise.resolve(s(false)));
    const one = later<Synced>(), two = later<Synced>();
    const a = w.sync(one.p), b = w.sync(two.p);
    two.r(s(true)); await b;
    one.r(s(false)); await a;
    expect(seen).toEqual([s(false), s(true)]);
  });
});

describe('test alert after turning on', () => {
  it('only when this phone goes from not-on to on', () => {
    const on: Synced = { state: 'on', prefs: RINGS_ONLY, deviceId: 'd' };
    expect(justTurnedOn({ state: 'off', prefs: NO_PREFS }, on)).toBe(true);
    expect(justTurnedOn(null, on)).toBe(true);
    expect(justTurnedOn({ state: 'gone', prefs: RINGS_ONLY }, on)).toBe(true);
    expect(justTurnedOn(on, { ...on, prefs: { ...RINGS_ONLY, motion: true } })).toBe(false);
    expect(justTurnedOn({ state: 'on', prefs: RINGS_ONLY }, { state: 'off', prefs: NO_PREFS })).toBe(false);
  });
});
