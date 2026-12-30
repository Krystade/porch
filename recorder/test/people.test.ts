// Synthetic faces: random directions, with a little noise per picture. No real person's numbers.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { allowedNow, covers, readAccess, type AccessTime } from '../src/access.ts';
import { PeopleBook, type BookDeps } from '../src/people-book.ts';
import { KEEP_DAYS, READY, addVisit, countVisits, group, notReady, sameAs, type Person, type Seen } from '../src/people.ts';
import { AGAIN_MS, DoorDecision } from '../src/residents.ts';

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const face = () => Array.from({ length: 64 }, rnd);
const near = (f: number[], much = 0.4) => f.map((x) => x + rnd() * much);
const tile = new Uint8Array(160 * 160 * 3);
const clip = (f: number[], n = 4): Seen[] => Array.from({ length: n }, () => ({ v: near(f), tile }));
const DAY = 86_400_000, A = face(), B = face(), C = face();
const person = (name: string | null, f: number[], visits: number): Person => { const p: Person = { id: name ?? 'x', name, visits: [] }; for (let i = 0; i < visits; i++) addVisit(p, { event: `${name}${i}`, at: i * DAY, n: 4, mean: near(f) }); return p; };

describe('grouping', () => {
  it('tells two people in one clip apart, finds the known one, and ignores a passing glimpse', () => {
    const g = group([...clip(A), ...clip(B), ...clip(C, 2)], [person('Sam', A, 3)]);
    expect(g.map((x) => [x.name, x.pics.length])).toEqual([['Sam', 4], [null, 4]]);
  });
  it('counts clips close together as one visit', () => {
    const p = person('Sam', A, 2);
    addVisit(p, { event: 'soon', at: DAY + 60_000, n: 3, mean: near(A) });
    expect([p.visits.length, countVisits(p)]).toEqual([3, 2]);
  });
  it('is ready only after enough visits that agree, and not while someone else looks alike', () => {
    expect(notReady(person('Sam', A, READY - 1), [])).toEqual({ more: 1 });
    expect(notReady(person('Sam', A, READY), [person('Alex', B, 5)])).toBeNull();
    const mixed = person('Sam', A, READY); addVisit(mixed, { event: 'wrong', at: 99 * DAY, n: 3, mean: B });
    expect(notReady(mixed, [])).toEqual({ mixed: true });
    expect(notReady(person('Sam', A, READY), [person('Twin', A, 5)])).toEqual({ mixed: true });
  });
});

it('an unnamed group that looks like someone on file is them; two named people never are', () => {
  const side = A.map((x, i) => x + B[i] * 0.9), sam = person('Sam', A, 3), odd = person(null, side, 1), jo = person('Jo', side, 1);
  expect(sameAs([sam, odd, person('Kim', C, 2)])).toMatchObject({ from: odd, into: sam });
  expect(sameAs([sam, jo, person(null, C, 1)])).toBeNull();
});

describe('the book', () => {
  const dir = mkdtempSync(join(tmpdir(), 'porch-people-t-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  function book(sub: string, anchors: BookDeps['anchors'] = []) {
    const docs = new Map<string, any>(), files = new Set<string>(), moved: string[][] = [];
    const make = () => new PeopleBook({ dir: join(dir, sub), anchors, log: () => {}, save: async (id, d) => docs.set(id, { ...docs.get(id), ...d }), drop: async (id) => docs.delete(id),
      moved: async (a, b) => { moved.push([a, b]); }, upload: async (p, j) => { expect(j.length).toBeGreaterThan(100); files.add(p); }, remove: async (p) => files.delete(p) });
    return { b: make(), docs, files, moved, again: make };
  }
  it('shows someone new once they come back; a name sticks through later visits and a restart', async () => {
    const t = book('a');
    await t.b.learn('e1', 0, clip(A));
    expect(t.docs.size).toBe(0);
    await t.b.learn('e2', DAY, clip(A));
    const [[id, d]] = [...t.docs];
    expect(d).toMatchObject({ name: null, visits: 2, ready: false, more: READY - 2 });
    t.docs.get(id).name = 'Sam';   // typed in the app
    await t.b.name(id, 'Sam');
    const b = t.again();
    for (let i = 2; i < READY; i++) await b.learn(`e${i + 1}`, i * DAY, clip(A));
    await b.learn('e1', 0, clip(B));   // already filed
    expect(t.docs.get(id)).toMatchObject({ name: 'Sam', visits: READY, ready: true });
    expect([t.docs.size, t.files.size]).toEqual([1, 1]);   // old strips are removed
    expect(b.faces(new Set([id])).map((f) => [f.name, f.allowed])).toEqual([['Sam', true]]);
    expect(b.faces(new Set()).map((f) => f.allowed)).toEqual([false]);
  });
  it('someone enrolled already is known by name from the first clip', async () => {
    const t = book('b', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, clip(A));
    expect([...t.docs.values()][0]).toMatchObject({ name: 'Jo', visits: 1 });
  });
  it('joins such a group by itself, pictures and all, without asking', async () => {
    const t = book('e', [{ name: 'Jo', face: A }]), side = A.map((x, i) => x + B[i] * 1.1);
    await t.b.learn('e1', 0, clip(A)); 
    t.b.people.push({ id: 'odd', name: null, visits: [{ event: 'e0', at: -DAY, n: 3, mean: side }] });
    await t.b.learn('e2', DAY, clip(A));
    expect(t.b.people.map((p) => [p.name, p.visits.length])).toEqual([['Jo', 3]]);
  });
  it('two groups given one name become one person, and their access times follow', async () => {
    const t = book('c');
    for (const [e, f, at] of [['a1', A, 0], ['a2', A, DAY], ['b1', B, 2 * DAY], ['b2', B, 3 * DAY]] as const) await t.b.learn(e, at, clip([...f]));
    const [x, y] = [...t.docs.keys()];
    await t.b.name(x, 'Sam'); await t.b.name(y, 'sam ');
    expect([t.moved, [...t.docs.keys()], t.docs.get(x).visits, t.files.size]).toEqual([[[y, x]], [x], 4, 1]);
  });
  it('forgets who was removed, and strangers after a while, pictures included', async () => {
    const t = book('d');
    await t.b.learn('e1', 0, clip(A)); await t.b.learn('e2', DAY, clip(A)); await t.b.learn('f1', DAY, clip(B));
    await t.b.forget([...t.docs.keys()][0]);
    expect([t.docs.size, t.files.size, t.b.people.length]).toEqual([0, 0, 1]);
    await t.b.tidy((KEEP_DAYS + 2) * DAY);
    expect(t.b.people).toEqual([]);
    expect(readdirSync(join(dir, 'd')).filter((f) => f.endsWith('.rgb'))).toEqual([]);
    expect(existsSync(join(dir, 'd', 'people.json'))).toBe(true);
  });
});

describe('access times', () => {
  const mon: AccessTime = { days: [1], from: 1110, to: 1320, people: ['p'], on: true };
  const at = (day: number, h: number, m = 0) => new Date(2026, 5, 7 + day, h, m);   // June 7 2026 is a Sunday
  it('covers its own day and hours only', () => {
    expect([[1, 18, 29], [1, 18, 30], [1, 21, 59], [1, 22, 0], [2, 19, 0]].map(([d, h, m]) => covers(mon, at(d, h, m)))).toEqual([false, true, true, false, false]);
    expect(covers({ ...mon, on: false }, at(1, 19))).toBe(false);
  });
  it('one past midnight belongs to the day it starts', () => {
    const late = { ...mon, from: 1320, to: 60 };
    expect([[1, 23], [2, 0], [2, 2], [1, 0], [2, 23]].map(([d, h]) => covers(late, at(d, h)))).toEqual([true, true, false, false, false]);
  });
  it('anything malformed is no access at all', () => {
    for (const d of [undefined, {}, { ...mon, on: 'true' }, { ...mon, to: 1440 }, { ...mon, from: 1320 }, { ...mon, people: 'p' }]) expect(readAccess(d)).toBeNull();
    expect([...allowedNow([mon, { ...mon, days: [2], people: ['q'] }], at(1, 20))]).toEqual(['p']);
  });
});

describe('a face alone', () => {
  const see = (d: DoorDecision, v: number[], from: number, n = 3) => Array.from({ length: n }, (_, i) => d.face(v, from + i * 300).open);
  const who = (allowed: boolean) => [{ name: 'Sam', face: A, allowed }, { name: 'Alex', face: B, allowed: false }];
  it('opens on the third picture during their time, and never outside it', () => {
    expect(see(new DoorDecision([], () => who(true)), A, 0)).toEqual([false, false, true]);
    expect(see(new DoorDecision([], () => who(false)), A, 0, 9)).not.toContain(true);
  });
  it('never opens for a stranger, or for someone named who is not in the time', () => {
    const d = new DoorDecision([], () => who(true));
    expect([...see(d, C, 0, 9), ...see(d, B, 9000, 9)]).not.toContain(true);
  });
  it('does not open again right away', () => {
    const d = new DoorDecision([], () => who(true));
    see(d, A, 0);
    expect(see(d, A, 2000, 9)).not.toContain(true);
    expect(see(d, A, 2000 + AGAIN_MS)).toContain(true);
  });
  it('a resident without their phone still gets in during their own time, and still not outside it', () => {
    const r = [{ name: 'Sam', face: A, confirmed: true, phone: { ip: '192.0.2.1', mac: '02' } }];
    expect(see(new DoorDecision(r, () => who(true)), A, 0)).toContain(true);
    expect(see(new DoorDecision(r, () => who(false)), A, 0, 9)).not.toContain(true);
  });
});
