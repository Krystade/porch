import { expect, it } from 'vitest';
import { pushSummary } from '../src/push-summary.ts';

it('says what the push was and how late', () => {
  const at = Date.parse('2026-12-28T20:00:00.000Z');
  const data = { android_config: '{"category":"com.ring.pn.live-event.motion"}', data: JSON.stringify({ event: { ding: { created_at: '2026-12-28T20:00:00.000Z', detection_type: 'human' } } }) };
  expect(pushSummary(data, at + 2300)).toBe('com.ring.pn.live-event.motion: 2.3 s after it started, human');
  expect(pushSummary({ android_config: 'junk' }, at)).toBe('no category: no start time, no detection type');
  expect(pushSummary(undefined, at)).toBe('no category: no start time, no detection type');
});
