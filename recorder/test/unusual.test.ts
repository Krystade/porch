import { describe, expect, it } from 'vitest';
import { unusualness } from '../src/unusual.ts';

const DAY = 86_400_000;
const at = (daysAgo: number, h: number, m = 0, now = new Date(2026, 11, 20, 12).getTime()) => {
  const d = new Date(now - daysAgo * DAY); d.setHours(h, m, 0, 0); return d.getTime();
};
const NOW = new Date(2026, 11, 20, 12).getTime();
// A door that's busy 8 AM–8 PM every day for three weeks, and quiet at night.
const busy = Array.from({ length: 21 }, (_, d) => [9, 12, 15, 18].map((h) => at(d + 1, h))).flat();

describe('unusual activity', () => {
  it('says nothing until there are 14 days of history', () => {
    expect(unusualness(at(0, 3), busy.filter((t) => t > NOW - 10 * DAY), NOW)).toMatchObject({ ready: false, unusual: false });
  });
  it('3 AM at a daytime door is unusual; noon is not; 8 AM is next to a busy hour so it is not', () => {
    expect(unusualness(at(0, 3), busy, NOW).unusual).toBe(true);
    expect(unusualness(at(0, 12), busy, NOW).unusual).toBe(false);
    expect(unusualness(at(0, 8), busy, NOW).unusual).toBe(false);
  });
  it('a night that happens a couple of times a week is learned and stops being unusual', () => {
    const nights = [2, 5, 9, 12, 16, 19].map((d) => at(d, 3, 10));
    expect(unusualness(at(0, 3), [...busy, ...nights], NOW).unusual).toBe(false);
  });
  it('wraps midnight: visits at 11:30 PM make 12:15 AM ordinary', () => {
    const late = Array.from({ length: 20 }, (_, d) => at(d + 1, 23, 30));
    expect(unusualness(at(0, 0, 15), [...busy, ...late], NOW).unusual).toBe(false);
  });
});
