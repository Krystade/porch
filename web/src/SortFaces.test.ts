import { expect, test, vi } from 'vitest';
vi.mock('./firebase', () => ({ db: {}, storage: {}, auth: {} }));
import { sections, stranger, swept, toCheck, whyCheck, type FaceTile, type Picture } from './SortFaces';
import type { Person } from './data';

const ids = ['a', 'b', 'c', 'd', 'e'];
test('the pictures to check: what switches off the most first, and why', () => {
  const p = (id: string, off: number, like: string[], to: string | null = null): Picture => ({ id, person: 'x', score: 0, at: 1, pic: null, off, like, to });
  const l = [p('a', 0, ['s']), p('b', 8, ['s', 'k', 'gone']), p('c', 0, []), p('d', 9, ['s'], 'no'), p('e', 1, ['s'])], who = [{ id: 's', name: 'Sam' }, { id: 'k', name: 'Kim' }] as Person[];
  expect(toCheck(l).map((x) => whyCheck(x, who))).toEqual(["Looks a lot like Sam and Kim. 8 of their pictures aren't used because of it.", "Looks a lot like Sam. 1 of their pictures isn't used because of it.", "Looks a lot like Sam. It isn't used at the door."]);
});
test('a swipe takes everything between, both ways, and gives it back', () => {
  expect(swept(ids, 'b', 'd', [])).toEqual(['b', 'c', 'd']);
  expect(swept(ids, 'd', 'b', ['e'])).toEqual(['e', 'b', 'c', 'd']);
  expect(swept(ids, 'b', 'b', ['e'])).toEqual(['e', 'b']);
});
test('a swipe from a selected face unselects', () => expect(swept(ids, 'b', 'd', ['a', 'b', 'd'])).toEqual(['a']));
test('a face that is gone changes nothing', () => expect(swept(ids, 'x', 'd', ['a'])).toEqual(['a']));

test('strangers who look alike are Person 1, Person 2, and keep that name when saved', () => {
  const f = (id: string, no: number | null, guess: string | null = null): FaceTile => ({ id, at: 1, event: 'e', pic: '', guess, no, n: 2, to: null });
  const faces = [f('a', 2), f('b', 2), f('c', 1), f('d', 1), f('e', null), f('g', 1, 'p')], sam = { id: 'p', name: 'Sam' } as Person;
  expect(sections(faces, [sam]).map((s) => [s.title, s.faces.length])).toEqual([['Probably Sam', 1], ['Person 1', 2], ['Person 2', 2], ['No idea', 1]]);
  expect(stranger(['a', 'b'], faces, [sam])).toBe('Person 2');
  expect(stranger(['e'], faces, [sam])).toBe('Person 3');
  expect(stranger(['a', 'c'], faces, [sam, { name: 'Person 7' } as Person])).toBe('Person 8');
  expect(stranger(['a'], faces, [{ name: 'person 2' } as Person])).toBe('Person 3');
});
test('likeliest first within a person, unrated last; the rest newest first', () => {
  const f = (id: string, at: number, guess: string | null, score?: number): FaceTile => ({ id, at, event: 'e', pic: '', guess, score, n: 2, to: null });
  const s = sections([f('low', 9, 'p', 0.31), f('none', 8, 'p'), f('high', 1, 'p', 0.44), f('old', 2, null), f('new', 5, null)], [{ id: 'p', name: 'Sam' } as Person]);
  expect(s.map((x) => x.faces.map((y) => y.id))).toEqual([['high', 'low', 'none'], ['new', 'old']]);
});
