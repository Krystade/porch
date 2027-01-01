import { expect, it, vi } from 'vitest';
import { RingCameraSource, readPush, startPush } from '../src/ring.ts';

const cam = (id: number) => { const got: any[] = [], src = new RingCameraSource({ id, name: 'Door', onNewNotification: { subscribe() {} } } as any); src.onEvent((e) => got.push(e)); return { src, got }; };
const ding = '{"category":"com.ring.pn.live-event.ding"}', motion = '{"category":"com.ring.pn.live-event.motion"}';
it('reads what a raw push is about, keeping long ids exact', () => {
  const a = cam(7), b = cam(8), at = '2026-12-31T16:03:21.000Z';
  const data = `{"device":{"kind":"x","id":8},"event":{"ding":{"created_at":"${at}","id":7589012345678901234}}}`;
  expect(readPush({ android_config: ding, data }, [a.src, b.src])).toEqual({ cam: b.src, kind: 'ring', at: Date.parse(at), ringId: '7589012345678901234' });
  expect(readPush({ android_config: motion, data: '{}' }, [a.src])).toMatchObject({ cam: a.src, kind: 'motion', at: null });
  expect([readPush({ android_config: ding, data: '{}' }, [a.src, b.src]), readPush({ android_config: '{"category":"other"}' }, [a.src]), readPush({ android_config: ding, data: '{"device":{"id":99}}' }, [a.src]), readPush({ android_config: '{' }, [a.src]), readPush(undefined, [a.src])])
    .toEqual([null, null, null, null, null]);
});
it('a ring the library passes over is still told at once, and one it reported is not told twice', async () => {
  vi.useFakeTimers();
  const c = cam(7), logs: string[] = [];
  let say: (m: any) => void = () => {}, connect = () => {};
  const api: any = { async registerPushReceiver() { api.pushReceiver = { whenReady: Promise.resolve(), on: (n: string, f: () => void) => { if (n === 'ON_CONNECT') connect = f; }, onCredentialsChanged() {}, onNotification: (f: any) => { say = f; }, destroy() {} }; } };
  const stop = startPush(api, [], (m) => logs.push(m), { cams: [c.src] });
  await vi.advanceTimersByTimeAsync(0);
  const ring = { message: { data: { android_config: ding, data: '{"device":{"id":7},"event":{"other":{"secret":"s3"}}}' } } };
  say(ring); await vi.advanceTimersByTimeAsync(3_000);
  expect(c.got).toHaveLength(0);   // a repeat of an old one, just after connecting
  say(ring); await vi.advanceTimersByTimeAsync(500);
  expect(c.got).toMatchObject([{ kind: 'ring', via: 'push' }]);
  expect(logs.at(-1)).toContain('data{device{id} event{other}}');
  expect(logs.join()).not.toContain('s3');
  c.src.fromPoll('ring', Date.now(), 'history', { ringId: '5' });
  say(ring); await vi.advanceTimersByTimeAsync(500);
  expect(c.got).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60_000);
  connect(); say(ring); await vi.advanceTimersByTimeAsync(500);
  expect(c.got).toHaveLength(1);   // just reconnected
  stop(); vi.useRealTimers();
});
