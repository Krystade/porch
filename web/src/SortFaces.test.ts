import { expect, test, vi } from 'vitest';
vi.mock('./firebase', () => ({ db: {}, storage: {}, auth: {} }));
import { sections, swept, type FaceTile } from './SortFaces';
import type { Person } from './data';

const ids = ['a', 'b', 'c', 'd', 'e'];
test('a swipe takes everything between, both ways, and gives it back', () => {
  expect(swept(ids, 'b', 'd', [])).toEqual(['b', 'c', 'd']);
  expect(swept(ids, 'd', 'b', ['e'])).toEqual(['e', 'b', 'c', 'd']);
  expect(swept(ids, 'b', 'b', ['e'])).toEqual(['e', 'b']);
});
test('a swipe from a selected face unselects', () => expect(swept(ids, 'b', 'd', ['a', 'b', 'd'])).toEqual(['a']));
test('a face that is gone changes nothing', () => expect(swept(ids, 'x', 'd', ['a'])).toEqual(['a']));

test('likeliest first within a person, unrated last; the rest newest first', () => {
  const f = (id: string, at: number, guess: string | null, score?: number): FaceTile => ({ id, at, event: 'e', pic: '', guess, score, n: 2, to: null });
  const s = sections([f('low', 9, 'p', 0.31), f('none', 8, 'p'), f('high', 1, 'p', 0.44), f('old', 2, null), f('new', 5, null)], [{ id: 'p', name: 'Sam' } as Person]);
  expect(s.map((x) => x.faces.map((y) => y.id))).toEqual([['high', 'low', 'none'], ['new', 'old']]);
});
