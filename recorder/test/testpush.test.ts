// "Send test alert" on the PC side. No emulators, no real push: fake devices, a fake sender and a fake Firestore watch.
import { describe, expect, it } from 'vitest';
import { handleTestPush, serveTestPush, TEST_MAX_AGE_MS, type TestDevice, type TestPushDeps } from '../src/testpush.ts';

const dev = (id: string): TestDevice => ({ id, path: `members/u1/devices/${id}`, subscription: { endpoint: `https://web.push.apple.com/${id}`, keys: { p256dh: 'p', auth: 'a' } } });
function deps(devs: TestDevice[], dead: string[] = [], down: string[] = []) {
  const sent: { endpoint: string; body: any }[] = [], dropped: string[] = [], logs: string[] = [];
  const d: TestPushDeps = {
    devices: async (uid) => (uid === 'u1' ? devs : []),
    send: async (s, body) => {
      if (dead.some((x) => s.endpoint.endsWith(x))) throw Object.assign(new Error('gone'), { statusCode: 410 });
      if (down.some((x) => s.endpoint.endsWith(x))) throw new Error('getaddrinfo ENOTFOUND');
      sent.push({ endpoint: s.endpoint, body: JSON.parse(body) }); return { statusCode: 201 };
    },
    dropDevice: async (p) => { dropped.push(p); },
    log: (m) => logs.push(m), now: () => 1_000_000, url: '/porch/',
  };
  return { d, sent, dropped, logs };
}

describe('test alert', () => {
  it('goes only to the phone that asked (doc id = its device id) and logs the status', async () => {
    const t = deps([dev('a'), dev('b')]);
    expect(await handleTestPush({ id: 'b', by: 'u1', at: 1_000_000 }, t.d)).toEqual({ reason: 'sent', sent: 1, status: 201, mine: true });
    expect(t.sent.map((s) => s.endpoint)).toEqual(['https://web.push.apple.com/b']);
    expect(t.sent[0].body).toMatchObject({ title: 'Porch test alert', url: '/porch/', tag: 'porch-test' });
    expect(t.logs).toContain('test alert to members/u1/devices/b: 201');
  });
  it("an id that isn't one of the member's phones goes to all of them, and says this phone wasn't on file", async () => {
    const t = deps([dev('a'), dev('b')]);
    expect(await handleTestPush({ id: 'zzz', by: 'u1', at: 1_000_000 }, t.d)).toMatchObject({ reason: 'sent', sent: 2, mine: false });
  });
  it('every failure says which one: stale, malformed, dead subscription (removed), network error, no phones', async () => {
    const t = deps([dev('a')], ['a']);
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 1_000_000 - TEST_MAX_AGE_MS - 1 }, t.d)).toMatchObject({ reason: 'stale', sent: 0 });
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 'now' }, t.d)).toMatchObject({ reason: 'malformed', sent: 0 });
    expect(t.sent).toEqual([]);
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 1_000_000 }, t.d)).toEqual({ reason: 'gone', sent: 0, status: 410, mine: true });
    expect(t.dropped).toEqual(['members/u1/devices/a']);
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 1_000_000 }, deps([dev('a')], [], ['a']).d)).toEqual({ reason: 'failed', sent: 0, status: null, mine: true });
    expect(await handleTestPush({ id: 'a', by: 'u2', at: 1_000_000 }, t.d)).toMatchObject({ reason: 'no-phones', sent: 0 });
  });

  function watcher(dead = false) {
    let next: (s: any) => void = () => {};
    const ops: string[] = [], sent: string[] = [];
    const devices = { get: async () => ({ docs: [{ id: 'p1', ref: { path: 'members/u1/devices/p1' }, get: () => dev('p1').subscription }] }) };
    const db: any = {
      collection: (c: string) => c === 'pushtest'
        ? { onSnapshot: (cb: any) => { next = cb; return () => {}; } }
        : { doc: () => ({ collection: () => devices }) },
      doc: () => ({ delete: async () => {} }),
    };
    const ref = {
      update: async (data: any, pre: any) => { ops.push(`update ${JSON.stringify({ ...data, doneAt: typeof data.doneAt })} if ${pre.lastUpdateTime}`); return { writeTime: 'w1' }; },
      delete: async (pre?: any) => { ops.push(`delete${pre ? ` if ${pre.lastUpdateTime}` : ''}`); },
    };
    serveTestPush(db, async (s) => { if (dead) throw Object.assign(new Error('gone'), { statusCode: 410 }); sent.push(s.endpoint); return { statusCode: 201 }; }, () => {}, '/porch/', 10);
    const change = (type: string, data: any) => ({ type, doc: { id: 'p1', data: () => data, ref, updateTime: 't0' } });
    return { next: (...c: any[]) => next({ docChanges: () => c }), change, ops, sent };
  }
  const settle = () => new Promise((r) => setTimeout(r, 40));

  it('the watcher answers each request once, writes the result back on that request, then deletes it', async () => {
    const w = watcher();
    const at = Date.now();
    w.next(w.change('added', { by: 'u1', at }));
    w.next(w.change('modified', { by: 'u1', at }));   // same request seen again: not sent twice
    await settle();
    expect(w.sent).toEqual(['https://web.push.apple.com/p1']);
    expect(w.ops).toEqual([
      'update {"reason":"sent","sent":1,"status":201,"mine":true,"doneAt":"number"} if t0',
      'delete if w1',   // and only if nobody wrote a new request since
    ]);
  });
  it('a failed push is written back as failed with its status, never left to look like "sent"', async () => {
    const w = watcher(true);
    w.next(w.change('added', { by: 'u1', at: Date.now() }));
    await settle();
    expect(w.ops[0]).toMatch(/^update \{"reason":"gone","sent":0,"status":410,"mine":true/);
  });
  it('forgets a request once it is deleted (so the set never grows), and answers the next one from the same phone', async () => {
    const w = watcher();
    const at = Date.now();
    w.next(w.change('added', { by: 'u1', at }));
    await settle();
    w.next(w.change('modified', { by: 'u1', at, reason: 'sent', sent: 1, status: 201 }));   // our own result write
    w.next(w.change('removed', { by: 'u1', at }));
    w.next(w.change('added', { by: 'u1', at }));   // same phone, same ms: only answerable if it was forgotten
    await settle();
    expect(w.sent).toHaveLength(2);
  });
  it('a request answered before a restart is just deleted', async () => {
    const w = watcher();
    w.next(w.change('added', { by: 'u1', at: Date.now(), reason: 'sent', sent: 1, status: 201 }));
    await settle();
    expect(w.sent).toEqual([]);
    expect(w.ops).toEqual(['delete']);
  });
});
