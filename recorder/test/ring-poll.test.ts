// The poll fallbacks that stand in for Ring push on shared accounts. No network: a fake Ring REST client.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RingCameraSource, pollActive, pollHistory } from '../src/ring.ts';
import type { CameraEvent } from '../src/camera.ts';

const cam = () => {
  let push: (n: any) => void = () => {};
  const raw = { id: 7, name: 'Front Door', onNewNotification: { subscribe: (cb: any) => { push = cb; } } } as any;
  const src = new RingCameraSource(raw);
  const got: CameraEvent[] = [];
  src.onEvent((e) => got.push(e));
  return { src, got, push: (n: any) => push(n) };
};
afterEach(() => vi.useRealTimers());

describe('pollActive', () => {
  it('reports an in-progress ring once, ignores other doorbells and repeats', async () => {
    vi.useFakeTimers();
    const c = cam();
    let active: any[] = [];
    const rest: any = { request: async () => active };
    const t = pollActive(rest, [c.src], 3000);
    active = [{ id: 1, doorbot_id: 7, kind: 'ding', detection_type: 'human' }, { id: 2, doorbot_id: 99, kind: 'ding' }];
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(3000);
    clearInterval(t);
    expect(c.got).toHaveLength(1);
    expect(c.got[0]).toMatchObject({ kind: 'ring', via: 'active', person: true, ringId: '1' });
  });
  it('a push already heard for the same kind wins; a different kind still gets through', async () => {
    vi.useFakeTimers();
    const c = cam();
    c.push({ android_config: { category: 'com.ring.pn.live-event.ding' }, data: { event: { ding: { id: 'x' } } } });
    expect(c.got).toHaveLength(1);
    const rest: any = { request: async () => [{ id: 5, doorbot_id: 7, kind: 'ding' }, { id: 6, doorbot_id: 7, kind: 'motion' }] };
    const t = pollActive(rest, [c.src], 3000);
    await vi.advanceTimersByTimeAsync(3000);
    clearInterval(t);
    expect(c.got.map((e) => `${e.kind}/${e.via}`)).toEqual(['ring/push', 'motion/active']);
  });
});

describe('pollHistory', () => {
  it('skips what was already listed at start, reports a new finished event unless a faster route caught it', async () => {
    vi.useFakeTimers();
    const c = cam();
    const now = () => new Date(Date.now()).toISOString();
    let items: any[] = [{ event_id: 'old', event_type: 'motion', start_time: now() }];
    const rest: any = { request: async () => ({ items }) };
    const t = pollHistory(rest, [c.src], 15000);
    await vi.advanceTimersByTimeAsync(0);
    items = [{ event_id: 'm1', event_type: 'motion', start_time: now() }, ...items];
    await vi.advanceTimersByTimeAsync(15000);
    expect(c.got.map((e) => `${e.kind}/${e.via}`)).toEqual(['motion/history']);
    c.src.fromPoll('ring', Date.now(), 'active');
    items = [{ event_id: 'd1', event_type: 'ding', start_time: now() }, ...items];
    await vi.advanceTimersByTimeAsync(15000);
    clearInterval(t);
    expect(c.got.map((e) => `${e.kind}/${e.via}`)).toEqual(['motion/history', 'ring/active']);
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
