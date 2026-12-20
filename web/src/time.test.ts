import { describe, expect, it } from 'vitest';
import { dayPct, nextDay, startOfDay, dayTitle, prevDay, ago } from './time';

describe('time', () => {
  it('places noon in the middle of the strip', () => {
    const noon = new Date(2026, 11, 20, 12, 0).getTime();
    expect(dayPct(noon)).toBeCloseTo(50, 5);
    expect(dayPct(startOfDay(noon))).toBe(0);
  });
  it('steps days by local midnight', () => {
    const s = startOfDay(new Date(2026, 11, 20, 15).getTime());
    expect(new Date(nextDay(s)).getDate()).toBe(21);
    expect(new Date(prevDay(s)).getDate()).toBe(19);
    expect(new Date(nextDay(s)).getHours()).toBe(0);
  });
  it('titles today and yesterday', () => {
    const now = new Date(2026, 11, 20, 15).getTime();
    expect(dayTitle(startOfDay(now), now)).toBe('Today, Dec 20');
    expect(dayTitle(prevDay(startOfDay(now)), now)).toBe('Yesterday, Dec 19');
    expect(dayTitle(prevDay(prevDay(startOfDay(now))), now)).toBe('Fri, Dec 18');
  });
  it('says how long ago', () => {
    expect(ago(0, 30_000)).toBe('just now');
    expect(ago(0, 5 * 60_000)).toBe('5 min ago');
    expect(ago(0, 3 * 3600_000)).toBe('3 h ago');
  });
});
