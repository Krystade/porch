// "Send test alert" on the PC side. No emulators, no real push: fake devices, a fake sender and a fake Firestore watch.
import { describe, expect, it } from 'vitest';
import { handleTestPush, serveTestPush, TEST_MAX_AGE_MS, type TestDevice, type TestPushDeps } from '../src/testpush.ts';

const dev = (id: string): TestDevice => ({ id, path: `members/u1/devices/${id}`, subscription: { endpoint: `https://web.push.apple.com/${id}`, keys: { p256dh: 'p', auth: 'a' } } });
function deps(devs: TestDevice[], dead: string[] = []) {
  const sent: { endpoint: string; body: any }[] = [], dropped: string[] = [], logs: string[] = [];
  const d: TestPushDeps = {
    devices: async (uid) => (uid === 'u1' ? devs : []),
    send: async (s, body) => {
      if (dead.some((x) => s.endpoint.endsWith(x))) throw Object.assign(new Error('gone'), { statusCode: 410 });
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
    expect(await handleTestPush({ id: 'b', by: 'u1', at: 1_000_000 }, t.d)).toBe(1);
    expect(t.sent.map((s) => s.endpoint)).toEqual(['https://web.push.apple.com/b']);
    expect(t.sent[0].body).toMatchObject({ title: 'Porch test alert', url: '/porch/', tag: 'porch-test' });
    expect(t.logs).toContain('test alert to members/u1/devices/b: 201');
  });
  it("an id that isn't one of the member's phones goes to all of them", async () => {
    const t = deps([dev('a'), dev('b')]);
    expect(await handleTestPush({ id: 'zzz', by: 'u1', at: 1_000_000 }, t.d)).toBe(2);
  });
  it('a stale or malformed request sends nothing; a dead phone is removed', async () => {
    const t = deps([dev('a')], ['a']);
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 1_000_000 - TEST_MAX_AGE_MS - 1 }, t.d)).toBe(0);
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 'now' }, t.d)).toBe(0);
    expect(t.sent).toEqual([]);
    expect(await handleTestPush({ id: 'a', by: 'u1', at: 1_000_000 }, t.d)).toBe(0);
    expect(t.dropped).toEqual(['members/u1/devices/a']);
  });
  it('the watcher answers each request once and deletes it', async () => {
    let next: (s: any) => void = () => {};
    const deleted: string[] = [], sent: string[] = [];
    const devices = { get: async () => ({ docs: [{ id: 'p1', ref: { path: 'members/u1/devices/p1' }, get: () => dev('p1').subscription }] }) };
    const db: any = {
      collection: (c: string) => c === 'pushtest'
        ? { onSnapshot: (cb: any) => { next = cb; return () => {}; } }
        : { doc: () => ({ collection: () => devices }) },
      doc: () => ({ delete: async () => {} }),
    };
    serveTestPush(db, async (s) => { sent.push(s.endpoint); return { statusCode: 201 }; }, () => {});
    const change = { type: 'added', doc: { id: 'p1', data: () => ({ by: 'u1', at: Date.now() }), ref: { delete: async () => { deleted.push('p1'); } } } };
    next({ docChanges: () => [change] });
    next({ docChanges: () => [{ ...change, type: 'modified' }] });   // same request seen again: not sent twice
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual(['https://web.push.apple.com/p1']);
    expect(deleted).toEqual(['p1']);
  });
});
