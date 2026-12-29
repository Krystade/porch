import { Subject } from 'rxjs';
import { expect, it } from 'vitest';
import { RingCameraSource } from '../src/ring.ts';

const setup = () => {
  const onNewNotification = new Subject<any>(), got: any[] = [];
  const src = new RingCameraSource({ id: 1, name: 'Door', onNewNotification } as any);
  src.onEvent((e) => got.push(e));
  const push = (ding: object) => onNewNotification.next({ android_config: { category: 'com.ring.pn.live-event.motion' }, data: { event: { ding } } });
  return { src, got, push };
};

it('a pushed visit starts when Ring says it did, not when the push arrived', () => {
  const { got, push } = setup(), at = Date.now() - 40_000;
  push({ id: '7', created_at: new Date(at).toISOString(), detection_type: 'human' });
  expect(got).toMatchObject([{ kind: 'motion', at, via: 'push', ringId: '7', person: true }]);
});
it('the event list repeating a visit that was pushed late is the same visit', () => {
  const { src, got, push } = setup(), at = Date.now() - 40_000;
  push({ id: '7', created_at: new Date(at).toISOString() });
  expect(src.fromPoll('motion', at + 900, 'history', { ringId: 'other-id' })).toBe(false);
  expect(got).toHaveLength(1);
});
it('falls back to now when Ring sends no start time', () => {
  const { got, push } = setup();
  push({ id: '7' });
  expect(Math.abs(got[0].at - Date.now())).toBeLessThan(2000);
});
