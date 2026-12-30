import { describe, expect, it } from 'vitest';
import { NOBODY, PALETTE, blend, colorsOf, visitColor, whoIn } from './colors';

const [BLUE, ORANGE, GREEN, PINK, PURPLE, YELLOW, TEAL] = PALETTE;
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const diff = (a: string, b: string) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));
const vivid = (h: string) => Math.max(...rgb(h)) - Math.min(...rgb(h));

describe('one color for several people', () => {
  it('any two make a color that is neither gray nor one of the two', () => {
    for (const a of PALETTE) for (const b of PALETTE) if (a !== b) {
      const m = blend([a, b]);
      expect(m).toMatch(/^#[0-9A-F]{6}$/);
      expect(vivid(m), `${a} + ${b} = ${m}`).toBeGreaterThan(50);
      expect(Math.min(diff(m, a), diff(m, b)), `${a} + ${b} = ${m}`).toBeGreaterThan(20);
    }
  });
  it('does not depend on the order, and one person keeps their own', () => {
    expect(blend([ORANGE, BLUE])).toBe(blend([BLUE, ORANGE]));
    expect(blend([PINK, YELLOW, BLUE])).toBe(blend([BLUE, PINK, YELLOW]));
    expect([blend([BLUE]), blend([BLUE, BLUE]), blend([])]).toEqual([BLUE, BLUE, NOBODY]);
  });
  it('opposite colors take the side nobody else has: blue and orange are not the green person', () => {
    const m = blend([BLUE, ORANGE], [BLUE, ORANGE, GREEN]);
    expect(diff(m, GREEN)).toBeGreaterThan(80);
    expect(m).not.toBe(blend([BLUE, ORANGE], [BLUE, ORANGE, PINK]));
  });
  it('close colors stay between the two, whoever has them', () => {
    const [r, g] = rgb(blend([BLUE, PURPLE], [BLUE, PURPLE, TEAL]));
    expect(r).toBeGreaterThan(rgb(BLUE)[0]); expect(r).toBeLessThan(rgb(PURPLE)[0] + 1); expect(g).toBeLessThan(rgb(BLUE)[1]);
  });
});

describe('who has which color', () => {
  const p = (id: string, name: string | null = id, color?: string) => ({ id, name, color });
  it('a picked color stays; everyone else gets one nobody has; unnamed people get none', () => {
    const c = colorsOf([p('b'), p('a', 'a', ORANGE), p('c'), p('x', null)]);
    expect([...c].sort()).toEqual([['a', ORANGE], ['b', BLUE], ['c', GREEN]]);
  });
  it('more people than colors still all have one', () => expect(colorsOf(Array.from({ length: 11 }, (_, i) => p(`p${i}`))).size).toBe(11));
  it('Ring and our own groups naming one person is one person; a rename shows on old visits', () => {
    const known = [p('1', 'Sam'), p('2', 'Alex'), p('3', null)];
    expect(whoIn({ names: ['sam', 'Guest'], people: ['1', '2', '3', 'gone'] }, known)).toEqual([{ id: '1', name: 'Sam' }, { id: null, name: 'Guest' }, { id: '2', name: 'Alex' }]);
    expect(whoIn({}, known)).toEqual([]);
  });
  it('a visit is gray only when nobody in it is known', () => {
    const c = colorsOf([p('1'), p('2')]);
    expect([visitColor([], c), visitColor([{ id: null }], c), visitColor([{ id: '2' }, { id: null }], c)]).toEqual([NOBODY, NOBODY, ORANGE]);
  });
});
