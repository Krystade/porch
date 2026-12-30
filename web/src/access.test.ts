import { expect, it } from 'vitest';
import { accessProblem, daysText, fromInput, spanText, timeText, toInput, waitingFor, type PersonInfo } from './access';

const a = { days: [1], from: 1110, to: 1320, people: ['p'], on: true };
it('says a time the way a person would', () => {
  expect(timeText(a)).toBe('Mondays, 6:30–10 PM');
  expect([[0, 6], [1, 2, 3, 4, 5], [0, 1, 2, 3, 4, 5, 6], [5, 1, 3], []].map(daysText)).toEqual(['Sat and Sun', 'Weekdays', 'Every day', 'Mon, Wed and Fri', 'No days']);
  expect([spanText(660, 780), spanText(1320, 60), spanText(0, 720), spanText(1320, 1260)]).toEqual(['11 AM–1 PM', '10 PM–1 AM', '12 AM–12 PM', '10 PM–9 PM']);
});
it('reads and writes the time field', () => { for (const m of [0, 65, 1439]) expect(fromInput(toInput(m))).toBe(m); expect(fromInput('')).toBeNull(); });
it('refuses a time that could never work', () => {
  expect(accessProblem(a)).toBeNull();
  for (const x of [{ days: [] }, { to: 1110 }, { people: [] }]) expect(accessProblem({ ...a, ...x })).toBeTruthy();
});
it('says what someone still needs', () => {
  const p: PersonInfo = { name: 'Sam', visits: 4, lastAt: 0, pic: null, ready: false, more: 1, mixed: false };
  expect([waitingFor(p), waitingFor({ ...p, more: 2 }), waitingFor({ ...p, ready: true })]).toEqual(['Needs a clear visit first', 'Needs 2 more visits first', null]);
});
