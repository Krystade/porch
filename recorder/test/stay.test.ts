import { expect, test } from 'vitest';
import { Stays } from '../src/stay.ts';

const told = (secs: number[], s = new Stays(120_000)) => secs.filter((t) => !s.same(1e12 + t * 1000, 'door'));
test('motion every 90 s is one alert, and a new one after 5 min', () => {
  expect(told([0, 90, 180, 270, 360, 450])).toEqual([0, 360]);
});
test('two minutes without motion is the end of a visit', () => { expect(told([0, 119, 240, 360, 480])).toEqual([0, 240, 360, 480]); });
test('each line has its own, and a ring counts for all', () => {
  const s = new Stays(120_000), t = 1e12;
  expect([s.same(t, 'door 0.5', 'door'), s.same(t, 'door 0.7', 'door')]).toEqual([false, false]);
  s.told('door', t + 200_000);
  expect([s.same(t + 260_000, 'door 0.5', 'door'), s.same(t + 260_000, 'door 0.7', 'door')]).toEqual([true, true]);
});
