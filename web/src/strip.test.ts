import { expect, it } from 'vitest';
import { VIEW, centered, clampHours, inView, labelStep, nearest, openOn, outside, under } from './strip';
import { dayPct } from './time';

const t = (h: number, m = 0) => new Date(2026, 11, 20, h, m).getTime();
const hours = (v: { from: number; to: number }) => [v.from * 0.24, v.to * 0.24].map((x) => Math.round(x * 100) / 100);

it('opens on now, with the hours before it', () => {
  expect(hours(openOn([t(9)], t(12), null))).toEqual([6.75, 12.75]);
  expect(hours(openOn([], t(12), null))).toEqual([6.75, 12.75]);
  expect(hours(openOn([], t(2), null))).toEqual([0, 6]);      // never past midnight
  expect(hours(openOn([], t(23, 50), null))).toEqual([18, 24]);
});
it('opens on the newest visit when nobody came lately, or on another day', () => {
  expect(hours(openOn([t(6), t(8)], t(20), null))).toEqual([2.75, 8.75]);
  expect(hours(openOn([t(6), t(18, 15)], null, null))).toEqual([13, 19]);
  expect(hours(openOn([], null, null))).toEqual([9, 15]);
});
it('always shows the picked visit', () => {
  expect(hours(openOn([t(7), t(18)], null, t(7)))).toEqual([4, 10]);
  expect(hours(openOn([t(17), t(18)], null, t(17)))).toEqual([12.75, 18.75]);
});
it('lists what is out of view on each side, nearest first', () => {
  const e = [3, 5, 12, 18, 22].map((h) => ({ at: t(h), h })), v = centered(50), o = outside(e, v);
  expect([o.before.map((x) => x.h), o.after.map((x) => x.h)]).toEqual([[5, 3], [18, 22]]);
  expect([inView(dayPct(t(12)), v), v.to - v.from]).toEqual([true, VIEW]);
});
it('a mark the edge would cut is out of view, but not at midnight', () => {
  const v = { from: 25, to: 50 };
  expect([inView(25.2, v), inView(26, v), inView(49.8, v), inView(0.1, { from: 0, to: 25 }), inView(99.9, { from: 75, to: 100 })]).toEqual([false, true, false, true, true]);
});
it('zoomed, the moment under the fingers stays there, except at the ends of the day', () => {
  expect(hours(under(50, 0.5, 2))).toEqual([11, 13]);
  expect(hours(under(50, 0.25, 12))).toEqual([9, 21]);
  expect(hours(under(4, 0.9, 6))).toEqual([0, 6]);
  expect(hours(under(50, 0.3, 24))).toEqual([0, 24]);
  expect([0.2, 5, 90].map(clampHours)).toEqual([1, 5, 24]);
});
it('labels thin out as it zooms out', () => { expect([1, 3, 6, 12, 24].map((h) => labelStep(327 / h))).toEqual([15, 30, 60, 120, 180]); });
it('a tap goes to the nearest visit within reach', () => {
  const e = [t(14, 12), t(14, 21)].map((at) => ({ at })), near = (h: number, m: number) => nearest(e, dayPct(t(h, m)), 2)?.at ?? null;
  expect([near(14, 15), near(14, 18), near(14, 40), near(16, 0), nearest([], 50, 2)]).toEqual([t(14, 12), t(14, 21), t(14, 21), null, null]);
});
