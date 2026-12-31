import { expect, it } from 'vitest';
import { EDGES, bands, doorMarks } from '../src/review-data.ts';

it('puts a tone in its own band, 50 rows a second', () => {
  const rate = 16_000, pcm = Float32Array.from({ length: rate }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 2000 * i / rate));
  const rows = bands(pcm, rate), top = rows[10].indexOf(Math.max(...rows[10]));
  expect(rows.length).toBeGreaterThan(46);
  expect(EDGES[top]).toBeLessThanOrEqual(2000);
  expect(EDGES[top + 1]).toBeGreaterThan(1900);
  expect(bands(new Float32Array(rate), rate)[0].every((v) => v === 0)).toBe(true);
});
it('lines the door log up with the clip, leaving other visits out', () => {
  const log = ['2026-01-02T03:04:06.500Z Sam: ARRIVED via join request, after 900 s away', '2026-01-02T03:04:10.000Z UNLOCKING for Sam, 3.5 s after', '2026-01-02T09:00:00.000Z UNLOCKING for Sam, 3.5 s after', 'junk'].join('\r\n');
  expect(doorMarks(log, '20260102-030405000-1')).toEqual([{ t: 1.5, label: 'phone joined Wi-Fi' }, { t: 5, label: 'unlock sent' }]);
});
