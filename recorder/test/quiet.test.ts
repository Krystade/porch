import { expect, test } from 'vitest';
import { WhoWatch, quietList, verdict } from '../src/quiet.ts';

test('quiet only when everyone recognized is on the list', () => {
  const v = (list: string[], ids: string[], opened = false) => verdict(list, { ids, opened });
  expect([v([], ['a']), v(['a'], ['a']), v(['a'], ['a', 'b'], true), v(['a'], []), v(['a'], [], true), v(['a'], ['b'])]).toEqual(['alert', 'quiet', 'alert', 'wait', 'quiet', 'alert']);
});
test('two pictures each, for a face and for the open door', () => {
  const w = new WhoWatch();
  expect([w.face('a'), w.face('b'), w.face('a'), w.face('a')]).toEqual([false, false, true, false]);
  expect([w.door(false), w.door(true), w.door(false), w.door(false)]).toEqual([false, false, true, false]);
  expect(w.who).toEqual({ ids: ['a'], opened: true });
});
test('a broken list is no list', () => { expect([quietList({}), quietList({ quietFor: 'a' }), quietList({ quietFor: ['b', 3, 'a'] })]).toEqual([[], [], ['a', 'b']]); });
