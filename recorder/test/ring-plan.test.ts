import { expect, test } from 'vitest';
import { RingCameraSource } from '../src/ring.ts';

test('the plan is read past a run of live calls', async () => {
  const src = new RingCameraSource({ id: 1, name: 'x' } as never);
  const all = [...Array(40).fill({ event_type: 'on_demand', had_subscription: false }), { event_type: 'motion', had_subscription: true }];
  src.rest = { request: async (o: { url: string }) => ({ items: all.slice(0, +new URL(o.url).searchParams.get('limit')!) }) } as never;
  await src.refreshPlan();
  expect(src.cloudRecording()).toBe(true);
});
