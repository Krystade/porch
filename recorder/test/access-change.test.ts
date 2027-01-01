import { expect, test } from 'vitest';
import { accessLabel, opened, type AccessTime } from '../src/access.ts';

const a = (o: Partial<AccessTime> = {}): AccessTime => ({ on: true, days: [1], from: 1110, to: 1320, people: ['p'], ...o });
const diff = (b: AccessTime | null, n: AccessTime) => opened(new Map(b ? [['x', b]] : []), new Map([['x', n]])).length;
test('only a change that lets someone in counts', () => {
  expect([diff(null, a()), diff(a({ on: false }), a()), diff(a(), a({ days: [1, 2] })), diff(a(), a({ people: ['p', 'q'] })), diff(a(), a({ to: 1380 }))]).toEqual([1, 1, 1, 1, 1]);
  expect([diff(a(), a({ from: 1000 })), diff(a({ from: 1320, to: 60 }), a({ from: 1320, to: 120 })), diff(a(), a({ to: 60 }))]).toEqual([1, 1, 1]);
  expect([diff(a(), a({ to: 1200 })), diff(a(), a({ from: 1200 })), diff(a({ from: 1320, to: 120 }), a({ from: 1320, to: 60 }))]).toEqual([0, 0, 0]);
  expect([diff(a(), a()), diff(a(), a({ on: false })), diff(a({ days: [1, 2] }), a()), diff(a({ people: ['p', 'q'] }), a()), diff(null, a({ people: [] }))]).toEqual([0, 0, 0, 0, 0]);
});
test('reads like a person would say it', () => {
  expect([accessLabel(a()), accessLabel(a({ days: [0, 1, 2, 3, 4, 5, 6], from: 0, to: 720 }))]).toEqual(['Mon, 6:30 PM to 10:00 PM', 'Every day, 12:00 AM to 12:00 PM']);
});
