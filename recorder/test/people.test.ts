// Synthetic faces: random directions, with a little noise per picture. No real person's numbers.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { allowedNow, covers, readAccess, type AccessTime } from '../src/access.ts';
import { PeopleBook, type BookDeps } from '../src/people-book.ts';
import { cosine } from '../src/faces.ts';
import { ffmpegPath } from '../src/ffmpeg.ts';
import { KEEP_DAYS, READY, addVisit, countVisits, culprits, group, notReady, ownLooks, profileOf, sameAs, sift, tracks, type Person, type Pic } from '../src/people.ts';
import { AGAIN_MS, DoorDecision } from '../src/residents.ts';

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
const face = () => Array.from({ length: 64 }, rnd);
const near = (f: number[], much = 0.4) => f.map((x) => x + rnd() * much);
const tile = new Uint8Array(160 * 160 * 3);
/** Someone standing at `x` for n pictures, half a second apart. */
const clip = (f: number[], n = 4, x = 0, w = 100, t0 = 0): Pic[] => Array.from({ length: n }, (_, i) => ({ v: near(f), tile, t: t0 + i / 2, x: x + i, y: 0, w, h: w, score: 0.9 }));
/** The same person, hard to make out: some of their face, most of it something else. */
const hard = (f: number[], seed2: number[]) => f.map((v, i) => v * 0.35 + seed2[i]);
const DAY = 86_400_000, A = face(), B = face(), C = face();
const person = (name: string | null, f: number[], visits: number): Person => { const p: Person = { id: name ?? 'x', name, visits: [] }; for (let i = 0; i < visits; i++) addVisit(p, { event: `${name}${i}`, at: i * DAY, n: 4, mean: near(f) }); return p; };

describe('grouping', () => {
  it('tells two people in one clip apart, finds the known one, and ignores a passing glimpse', () => {
    const g = group([...clip(A), ...clip(B, 4, 500), ...clip(C, 2, 900)], [person('Sam', A, 3)]);
    expect(g.map((x) => [x.name, x.pics.length])).toEqual([['Sam', 4], [null, 4]]);
  });
  it('counts clips close together as one visit', () => {
    const p = person('Sam', A, 2);
    addVisit(p, { event: 'soon', at: DAY + 60_000, n: 3, mean: near(A) });
    expect([p.visits.length, countVisits(p)]).toEqual([3, 2]);
  });
  it('a learned picture that looks like someone else is left out', () => {
    const at = (x: number) => [x, Math.sqrt(1 - x * x), 0], v = (mean: number[]) => ({ event: 'e', at: 1, n: 3, mean });
    const jo: Person = { id: '1', name: 'Jo', visits: [v([0, 0, 1])], looks: [v(at(0.39)), v(at(0.41))] };
    const who = (name: string | null): Person => ({ id: '2', name, visits: [v([1, 0, 0])] });
    expect([who('Al'), who(null), who('Jo')].map((o) => ownLooks(jo, [jo, o]).length)).toEqual([1, 2, 2]);
  });
  it('of pictures of two people that look alike, the one in most such pairs is the one to check', () => {
    const at = (x: number, i: number) => { const m = Array(8).fill(0); m[0] = x; m[i] = Math.sqrt(1 - x * x); return m; }, v = (mean: number[]) => ({ event: 'e', at: 1, n: 3, mean }), base = (i: number) => { const m = Array(8).fill(0); m[i] = 1; return m; };
    const jo: Person = { id: 'jo', name: 'Jo', visits: [v(base(1))], looks: [v(at(0.5, 2)), v(at(0.5, 3)), v(base(7))] }, al: Person = { id: 'al', name: 'Al', visits: [v(base(4))], looks: [v(at(0.5, 5))] };
    const bad: Person = { id: 'bad', name: 'Bo', visits: [v(base(6))], looks: [v(base(0))] };
    expect([...culprits([jo, al, bad])]).toEqual([[bad.looks![0], { off: 3, like: expect.toSatisfy((l: string[]) => [...l].sort().join() === 'al,jo') }]]);
    expect(culprits([jo, al, { ...bad, name: null }]).size).toBe(0);
    // Without it everything of theirs counts again.
    expect([ownLooks(jo, [jo, al, bad]).length, ownLooks(jo, [jo, al]).length]).toEqual([1, 3]);
    // Someone with no clear visit switches nothing off: only their own picture is left out.
    expect([...culprits([{ ...jo, looks: [] }, { id: 'n', name: 'Ny', visits: [], looks: [v(base(1))] }]).values()]).toEqual([{ off: 0, like: ['jo'] }]);
  });
  it('is ready from the first visit, while all of them agree and not while someone else looks alike', () => {
    expect(notReady(person('Sam', A, READY - 1), [])).toEqual({ more: 1 });
    expect(notReady(person('Sam', A, READY), [person('Alex', B, 5)])).toBeNull();
    const mixed = person('Sam', A, 3); addVisit(mixed, { event: 'wrong', at: 99 * DAY, n: 3, mean: B });
    expect(notReady(mixed, [])).toEqual({ mixed: true });
    expect(notReady(person('Sam', A, READY), [person('Twin', A, 5)])).toEqual({ mixed: true });
  });
});

describe('following a face through a clip', () => {
  const sam = () => person('Sam', A, 3), alex = () => person('Alex', B, 3);
  it('keeps two people standing apart in two tracks, and does not join pictures far apart in time', () => {
    const l = [...clip(A), ...clip(B, 4, 300), ...clip(A, 2, 0, 100, 9)].sort((a, b) => a.t - b.t);
    expect(tracks(l).map((t) => t.length)).toEqual([4, 4, 2]);
  });
  it('someone recognized in part of it is them all the way: the hard pictures teach their looks', () => {
    const s = sam(), turned = clip(hard(A, C), 3, 2, 100, 2), r = sift([...clip(A), ...turned], [s, alex()]);
    expect([[...r.present], r.looks.map((x) => [x.person, x.pics.length]), r.unsure]).toEqual([[s], [[s, 3]], []]);
  });
  it('learns nothing when somebody else on file comes close, or on a single lucky match', () => {
    const s = sam(), unit = (v: number[]) => { const n = Math.hypot(...v); return v.map((x) => x / n); }, b = unit([...profileOf(alex())]), k = C.reduce((n, x, i) => n + x * b[i], 0);
    const rest = unit(C.map((x, i) => x - k * b[i])), between = rest.map((x, i) => x * Math.sqrt(1 - 0.4 ** 2) + b[i] * 0.4);   // 0.4 like Alex
    expect(sift([...clip(A), ...clip(A, 3, 2, 100, 2).map((x) => ({ ...x, v: between }))], [s, alex()]).looks).toEqual([]);
    expect(sift([...clip(A, 1), ...clip(hard(A, C), 3, 2, 100, 0.5)], [s, alex()]).looks).toEqual([]);
  });
  it('asks about whoever nobody matches: one picture each, not a small glimpse', () => {
    const r = sift([...clip(C), ...clip(B, 1, 500, 45)], [sam()]);
    expect([r.present.size, r.unsure.map((g) => g.pics.length)]).toEqual([0, [4]]);
  });
});

it('an unnamed group that looks like someone on file is them; two named people never are', () => {
  const side = A.map((x, i) => x + B[i] * 0.6), sam = person('Sam', A, 3), odd = person(null, side, 1), jo = person('Jo', side, 1);
  expect(sameAs([sam, odd, person('Kim', C, 2)])).toMatchObject({ from: odd, into: sam });
  expect(sameAs([sam, jo, person(null, C, 1)])).toBeNull();
});

describe('the book', () => {
  const dir = mkdtempSync(join(tmpdir(), 'porch-people-t-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  function book(sub: string, anchors: BookDeps['anchors'] = [], quality = (t: Uint8Array) => t[0] / 255) {
    const docs = new Map<string, any>(), files = new Set<string>(), moved: string[][] = [], tray = new Map<string, any>(), tags: Record<string, string[]> = {}, pictures = new Map<string, any>(), single = new Map<string, Buffer>(), last: { jpg: Buffer } = { jpg: Buffer.alloc(0) };
    const make = () => new PeopleBook({ show: async (id, d, fresh) => { pictures.set(id, { ...pictures.get(id), ...d, ...(fresh ? { to: null } : {}) }); }, unshow: async (id) => { pictures.delete(id); }, untag: async (e, id) => { tags[e] = (tags[e] ?? []).filter((x) => x !== id); },
      dir: join(dir, sub), anchors, log: () => {}, quality: async (q) => quality(q), save: async (id, d) => docs.set(id, { ...docs.get(id), ...d }), drop: async (id) => docs.delete(id),
      tag: async (e, ids) => { tags[e] = [...new Set([...tags[e] ?? [], ...ids])]; }, ask: async (id, d) => { tray.set(id, d); }, asked: async (id) => { tray.delete(id); },
      rate: async (id, d) => { tray.set(id, { ...tray.get(id), ...d }); },
      moved: async (a, b) => { moved.push([a, b]); for (const e of Object.keys(tags)) tags[e] = [...new Set(tags[e].map((x) => (x === a ? b : x)))]; }, upload: async (p, j) => { expect(j.length).toBeGreaterThan(100); if (p.startsWith('people/pic-')) { single.set(p, j); return; } files.add(p); last.jpg = j; }, remove: async (p) => files.delete(p) || single.delete(p) });
    return { b: make(), pictures, single, docs, files, moved, tray, tags, last, again: make };
  }
  /** How bright each picture of a strip is. */
  const greys = (jpg: Buffer) => { const out = spawnSync(ffmpegPath(), ['-loglevel', 'error', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { input: jpg }).stdout, w = out.length / 160; return Array.from({ length: w / 160 }, (_, i) => Math.round(out[80 * w + i * 160 + 80] / 10) * 10); };
  const shade = (v: number, n = 4) => clip(A, n).map((p) => ({ ...p, tile: new Uint8Array(160 * 160 * 3).fill(v) }));
  it('someone new waits to be sorted, as one picture however often they come; a name sticks through later visits and a restart', async () => {
    const t = book('a');
    await t.b.learn('e1', 0, clip(A));
    await t.b.learn('e2', DAY, clip(A));
    expect([t.docs.size, t.tray.size]).toEqual([0, 1]);
    const [[tile, d]] = [...t.tray];
    expect(d).toMatchObject({ guess: null, to: null, event: 'e1' });
    await t.b.sort(tile, 'new', ' Sam ');
    const [[id, p]] = [...t.docs];
    expect(p).toMatchObject({ name: 'Sam', visits: 2, ready: true, more: 0 });
    expect([t.tray.size, t.tags]).toEqual([0, { e1: [id], e2: [id] }]);   // both visits show the name
    const b = t.again();
    await b.learn('e3', 2 * DAY, clip(A));
    await b.learn('e1', 0, clip(B));   // already filed
    expect(t.docs.get(id)).toMatchObject({ name: 'Sam', visits: 3, ready: true });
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
    const [x, y] = t.b.people.map((p) => p.id), [i, j] = [...t.tray.keys()];
    await t.b.sort(i, 'new', 'Sam'); await t.b.sort(j, 'new', 'sam ');
    // The second face is nothing like the first: it is kept, but never counts toward face alone.
    expect([t.moved, [...t.docs.keys()], t.docs.get(x).visits, t.b.people[0].looks?.length, t.tray.size, t.files.size]).toEqual([[[y, x]], [x], 2, 2, 0, 1]);
    expect(cosine(profileOf(t.b.people[0]), A)).toBeGreaterThan(0.9);
  });
  it('dropping a face on someone names that visit; a clear picture that agrees is a visit, any other only a look', async () => {
    const t = book('f', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, clip(A));
    const jo = t.b.people[0].id;
    await t.b.learn('e2', DAY, clip(hard(A, C), 2));
    const [[tile, d]] = [...t.tray];
    expect([d.guess, t.tags.e2]).toEqual([expect.toSatisfy((g) => g === jo || g === null), undefined]);
    await t.b.sort(tile, jo);
    expect([t.tray.size, t.tags.e2, t.docs.get(jo).visits, t.b.people[0].looks?.length]).toEqual([0, [jo], 1, 1]);
    expect(t.b.grown('Jo', A).length).toBe(2);
    expect(t.b.grown('Jo', B)).toEqual([]);   // not who enrolled: nothing learned counts
    expect([t.b.who(A, 0.45), t.b.who(B, 0.45)]).toEqual([t.b.people.find((p) => p.name === 'Jo')!.id, null]);
    // Face alone goes by the one clear visit; the hard picture has no part in it.
    const [f] = t.b.faces(new Set([jo]));
    expect([f.allowed, cosine(f.face, profileOf({ ...t.b.people[0], looks: [] }))]).toEqual([true, expect.closeTo(1, 5)]);
  });
  it('a guess comes with how alike they are', async () => {
    const t = book('rate', [{ name: 'Sam', face: A }]);
    await t.b.learn('e1', 0, clip(A));
    await t.b.learn('e2', DAY, clip(A.map((x, i) => x * 0.4 + C[i])));
    const [d] = [...t.tray.values()];
    expect([d.guess, d.no]).toEqual([t.b.people[0].id, null]);
    expect(d.score).toBeGreaterThan(0.3); expect(d.score).toBeLessThan(0.45);
  });
  it('strangers who look alike share a number, which others keep once one is saved; a face like the saved one becomes a guess', async () => {
    const t = book('alike'), like = (v: number[], w: number[]) => v.map((x, i) => x * 0.65 + w[i] * 0.76), D = face(), E = face(), F = face(), G = face();
    for (const [k, v] of [like(A, D), like(A, E), like(B, F), like(B, G), C].entries()) await t.b.learn(`e${k}`, k * DAY, clip(v));
    const by = (e: string) => [...t.tray].find(([, d]) => d.event === e)!;
    expect(['e0', 'e1', 'e2', 'e3', 'e4'].map((e) => by(e)[1].no)).toEqual([1, 1, 2, 2, null]);
    await t.b.sort(by('e0')[0], 'new', 'Person 1'); await t.b.arrange();
    expect(by('e1')[1]).toMatchObject({ guess: t.b.people.find((p) => p.name === 'Person 1')!.id, no: null });
    expect([by('e2')[1].no, by('e3')[1].no]).toEqual([2, 2]);
  });
  it('Ring naming one person is the guess for a face it cannot tell', async () => {
    const t = book('g', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, clip(A));
    await t.b.learn('e2', DAY, clip(C, 2), ['jo']);
    await t.b.learn('e3', DAY, clip(B, 2), ['jo', 'Sam']);
    expect([...t.tray.values()].map((d) => d.guess)).toEqual([t.b.people[0].id, null]);
  });
  it('throwing a face away forgets the whole group; one dropped on somebody since removed is asked again', async () => {
    const t = book('h');
    await t.b.learn('e1', 0, clip(A)); await t.b.learn('e2', DAY, clip(B, 2));
    const [a, b] = [...t.tray.keys()];
    await t.b.sort(b, 'gone-person');
    expect(t.tray.get(b)).toMatchObject({ to: null });
    await t.b.sort(a, 'no'); await t.b.sort(b, 'no'); await t.b.sort(b, 'no');
    expect([t.tray.size, t.files.size, t.b.people]).toEqual([0, 0, []]);
    expect(readdirSync(join(dir, 'h')).filter((f) => f.endsWith('.rgb'))).toEqual([]);
  });
  it('a clip filed before there was a tray is gone through once more, without counting its visit twice', async () => {
    const t = book('i', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, clip(A));
    const b = t.again();
    (b as any).sifted = {};
    await b.learn('e1', 0, [...clip(A), ...clip(B, 2, 700)]);
    expect([b.people.map((p) => p.visits.map((v) => v.n)), t.tray.size, b.knows('e1')]).toEqual([[[4]], 1, true]);
  });
  it('forgets who was removed, and strangers after a while, pictures included', async () => {
    const t = book('d');
    await t.b.learn('e1', 0, clip(A)); await t.b.learn('e2', DAY, clip(A)); await t.b.learn('f1', DAY, clip(B));
    await t.b.sort([...t.tray.keys()][0], 'new', 'Sam');
    await t.b.forget([...t.docs.keys()][0]);
    expect([t.docs.size, t.files.size, t.tray.size, t.b.people.length]).toEqual([0, 1, 1, 1]);   // the other one still waits to be sorted
    await t.b.tidy((KEEP_DAYS + 2) * DAY);
    expect([t.b.people, t.tray.size, t.files.size]).toEqual([[], 0, 0]);
    expect(readdirSync(join(dir, 'd')).filter((f) => f.endsWith('.rgb'))).toEqual([]);
    expect(existsSync(join(dir, 'd', 'people.json'))).toBe(true);
  });
  it('shows the best picture first, one of each visit before a second, and keeps it when worse ones come', async () => {
    const t = book('best', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, shade(100));
    await t.b.learn('e2', DAY, [...shade(40, 2), ...shade(200, 2)]);
    expect(greys(t.last.jpg)).toEqual([200, 100, 200, 100]);
    await t.b.learn('e3', 2 * DAY, shade(20));
    expect(greys(t.last.jpg)).toEqual([200, 100, 20, 200, 100, 20]);
  });
  it('makes the strips from before again, once, and works out each picture once', async () => {
    let asked = 0;
    const t = book('redo', [{ name: 'Jo', face: A }], (q) => { asked++; return q[0] / 255; });
    await t.b.learn('e1', 0, shade(100));
    const f = join(dir, 'redo', 'people.json'), { quality: _, strips: __, ...old } = JSON.parse(readFileSync(f, 'utf8'));
    writeFileSync(f, JSON.stringify(old));
    asked = 0; t.last.jpg = Buffer.alloc(0);
    await t.again().tidy(DAY);
    expect([asked, greys(t.last.jpg)]).toEqual([2, [100, 100]]);
    t.last.jpg = Buffer.alloc(0);
    await t.again().tidy(DAY);
    expect([asked, t.last.jpg.length]).toEqual([2, 0]);
  });
  it('every learned picture is shown as itself, also the second one from a clip', async () => {
    const t = book('each', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, shade(200));
    await t.b.learn('e2', DAY, [...clip(hard(A, C), 2).map((p) => ({ ...p, tile: new Uint8Array(160 * 160 * 3).fill(100) })), ...clip(hard(A, B), 2, 700).map((p) => ({ ...p, tile: new Uint8Array(160 * 160 * 3).fill(50) }))]);
    const jo = t.b.people[0].id;
    for (const id of [...t.tray.keys()]) await t.b.sort(id, jo);
    expect([...t.pictures.values()].map((d) => [d.person, d.event, greys(t.single.get(d.pic)!)[0]]).sort((a, b) => b[2] - a[2])).toEqual([[jo, 'e1', 200], [jo, 'e2', 100], [jo, 'e2', 50]]);
  });
  it('a picture given to the wrong person moves, with the name on that visit; the last one takes its person along', async () => {
    const t = book('move', [{ name: 'Jo', face: A }, { name: 'Al', face: B }]);
    await t.b.learn('e1', 0, clip(A)); await t.b.learn('e2', DAY, clip(B));
    await t.b.learn('e3', 2 * DAY, clip(C));
    const id = (n: string) => t.b.people.find((p) => p.name === n)!.id, jo = id('Jo'), al = id('Al');
    await t.b.sort([...t.tray.keys()][0], jo);   // nothing like Jo: only a look, and wrong
    const [pic] = [...t.pictures].find(([, d]) => d.event === 'e3')!;
    expect([t.pictures.get(pic).person, t.tags.e3]).toEqual([jo, [jo]]);
    t.pictures.get(pic).to = 'new';
    await t.b.move(pic, 'new', 'Kim');
    const kim = id('Kim');
    expect([t.pictures.get(pic), t.tags.e3]).toMatchObject([{ person: kim, to: null }, [kim]]);
    expect(t.b.people.map((p) => [p.name, p.visits.length, p.looks?.length ?? 0])).toEqual([['Jo', 1, 0], ['Al', 1, 0], ['Kim', 1, 0]]);   // clear, so it counts as a visit again
    expect([t.docs.get(kim).visits, t.pictures.size, t.single.size]).toEqual([1, 3, 3]);
    // To somebody gone, to the same person: it stays, and can be moved again.
    for (const to of ['nobody', kim]) { t.pictures.get(pic).to = to; await t.b.move(pic, to); expect(t.pictures.get(pic)).toMatchObject({ person: kim, to: null }); }
    await t.b.move(pic, al);
    expect([t.docs.has(kim), t.b.people.map((p) => p.name), t.tags.e3]).toEqual([false, ['Jo', 'Al'], [al]]);
    await t.b.move(pic, 'no'); await t.b.move(pic, 'no');
    expect([t.pictures.size, t.single.size, readdirSync(join(dir, 'move')).filter((f) => f.endsWith('.rgb')).length, t.tags.e3]).toEqual([2, 2, 2, [al]]);
    // The same after a restart: nothing is sent again.
    const b = t.again(); t.pictures.clear(); await b.tidy(3 * DAY);
    expect(t.pictures.size).toBe(0);
  });
  it('points at the picture that keeps good ones from being used, until it is moved or kept', async () => {
    const t = book('check'), twin = face(), u = (f: number[]) => { const k = Math.hypot(...f); return f.map((x) => x / k); }, mix = (f: number[]) => u(f).map((x, i) => x + u(twin)[i]);
    const v = (event: string, f: number[]) => ({ event, at: 0, n: 3, mean: f });
    t.b.people.push({ id: 'jo', name: 'Jo', visits: [v('a', A)], looks: [v('b', mix(A)), v('c', mix(A))].map((x, i) => ({ ...x, id: `jo${i}` })) }, { id: 'al', name: 'Al', visits: [v('d', B)], looks: [{ ...v('e', twin), id: 'bad' }] });
    for (const p of t.b.people) p.visits[0].id = `${p.id}-v`;
    await t.b.tidy(1);
    expect([t.pictures.get('bad'), t.pictures.get('jo0')]).toMatchObject([{ off: 2, like: ['jo'] }, { off: 0, like: [] }]);
    expect(t.b.grown('Jo', A).length).toBe(1);
    await t.b.move('bad', 'keep');
    expect(t.pictures.get('bad')).toMatchObject({ person: 'al', off: 0, like: [], to: null });
    expect(t.b.grown('Jo', A).length).toBe(1);   // kept is no reason to trust a look-alike
    await t.b.move('bad', 'no');
    expect(t.b.grown('Jo', A).length).toBe(3);
  });
  it('pictures from before each had a file keep theirs', async () => {
    const t = book('old', [{ name: 'Jo', face: A }]);
    await t.b.learn('e1', 0, shade(200));
    const d = join(dir, 'old'), f = join(d, 'people.json'), j = JSON.parse(readFileSync(f, 'utf8')), [v] = j.people[0].visits;
    writeFileSync(join(d, `${j.people[0].id}-e1.rgb`), readFileSync(join(d, `${v.id}.rgb`))); rmSync(join(d, `${v.id}.rgb`));
    delete v.id; delete j.shown; writeFileSync(f, JSON.stringify(j)); t.pictures.clear();
    await t.again().tidy(DAY);
    const [[id, p]] = [...t.pictures];
    expect([greys(t.single.get(p.pic)!)[0], readdirSync(d).filter((x) => x.endsWith('.rgb'))]).toEqual([200, [`${id}.rgb`]]);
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
  it('what was learned since enrolling opens with the phone, never without it', () => {
    const look = hard(A, C), r = [{ name: 'Sam', face: A, confirmed: true, phone: { ip: '192.0.2.1', mac: '02' } }];
    const plain = new DoorDecision(r, () => []), d = new DoorDecision(r, () => who(true), () => [look]);
    plain.phone('Sam', 0); expect(see(plain, look, 0, 9)).not.toContain(true);
    expect(see(d, look, 0, 9)).not.toContain(true);
    d.phone('Sam', 20_000); expect(see(d, look, 20_000)).toEqual([false, false, true]);
  });
  it('a resident without their phone still gets in during their own time, and still not outside it', () => {
    const r = [{ name: 'Sam', face: A, confirmed: true, phone: { ip: '192.0.2.1', mac: '02' } }];
    expect(see(new DoorDecision(r, () => who(true)), A, 0)).toContain(true);
    expect(see(new DoorDecision(r, () => who(false)), A, 0, 9)).not.toContain(true);
  });
});
