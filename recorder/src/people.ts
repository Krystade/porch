// Groups the faces in saved clips by likeness, so people can be named in the app. The numbers and pictures stay in
// recorder/.secrets/people; the app gets one small picture strip per person. Someone nobody names is forgotten after
// KEEP_DAYS. A name never opens the door: that takes an access time someone picked them for.
import { randomBytes } from 'node:crypto';
import { average, cosine } from './faces.ts';

/** `id` names its picture file (people-book.ts). `clear`: big enough to count as a visit, for one sorted by hand. */
export interface Visit { id?: string; event: string; at: number; n: number; mean: number[]; clear?: boolean; /** looked at in the app and right, however much it looks like someone else */ kept?: boolean }
/** `looks`: averages of harder pictures of them (far, looking down, glasses), kept apart from the visits. They help name
 * visits and back up someone's phone; face alone never opens the door on them. */
export interface Person { id: string; name: string | null; visits: Visit[]; looks?: Visit[] }
export interface Seen { v: ArrayLike<number>; tile: Uint8Array }
/** With where it was: seconds into the clip, the box in the picture, how sure the detector was. */
export interface Pic extends Seen { t: number; x: number; y: number; w: number; h: number; score: number }

export const KEEP_DAYS = 30;
/** Pictures of someone in one clip before it counts as a visit. */
const MIN_PICS = 3;
/** Same person, picture to group and visit to visit. Different people reached 0.29 between visits here. */
const SAME = 0.45, SAME_VISIT = 0.5;
const MAX_VISITS = 40;
/** Smaller faces than this only count as looks, or go to be sorted. */
export const CLEAR_W = 60;
/** Another person this alike somewhere in a walk-up: too close to learn from it by itself. */
const NEAR_OTHER = 0.35;
/** Pictures nobody matches, from one clip, to sort in the app. */
const MAX_UNSURE = 6;
/** Clips closer together than this are one visit. */
const APART_MS = 30 * 60_000;
/** Visits a profile needs before it may open the door by itself. One (decided 2026-12-30): fewer visits miss more, they don't
 * let more strangers in, and every visit after it counts too. Measured 2026-12-30 on three residents at 0.5: from 3
 * visits their other clips opened 72 to 94% of the time, from 1 visit 51 to 82%. No clip of anyone else ever did (best 0.41). */
export const READY = 1;

const known = (people: Person[]) => people.filter((p) => p.visits.length);
export const profileOf = (p: Person) => average(p.visits.map((v) => v.mean));

/** The people in one clip: known ones first, everyone else grouped among themselves. */
export function group(seen: Seen[], people: Person[], anchors: { name: string; face: number[] }[] = []): { person: Person | null; name: string | null; pics: Seen[]; mean: Float32Array }[] {
  const all = [...known(people).map((p) => ({ person: p as Person | null, name: p.name, face: profileOf(p) as ArrayLike<number> })),
    ...anchors.filter((a) => !people.some((p) => p.name === a.name)).map((a) => ({ person: null, name: a.name, face: a.face as ArrayLike<number> }))];
  const out: { person: Person | null; name: string | null; pics: Seen[]; mean: Float32Array }[] = [], mine = new Map<object, (typeof out)[number]>();
  const put = (g: (typeof out)[number], s: Seen) => { g.pics.push(s); g.mean = average(g.pics.map((x) => x.v)); };
  for (const s of seen) {
    const k = top(all, (x) => cosine(s.v, x.face));
    if (k && k.score >= SAME) {
      let g = mine.get(k.it);
      if (!g) { g = { person: k.it.person, name: k.it.name, pics: [], mean: new Float32Array(0) }; mine.set(k.it, g); out.push(g); }
      put(g, s); continue;
    }
    const near = top(out.filter((g) => !g.person && !g.name), (g) => cosine(s.v, g.mean));
    if (near && near.score >= SAME) put(near.it, s); else out.push({ person: null, name: null, pics: [s], mean: Float32Array.from(s.v) });
  }
  // Someone new in this clip may still be someone known, once their pictures are averaged.
  for (const g of out) if (!g.person && !g.name) { const k = top(all, (x) => cosine(g.mean, x.face)); if (k && k.score >= SAME_VISIT) { g.person = k.it.person; g.name = k.it.name; } }
  return out.filter((g) => g.pics.length >= MIN_PICS);
}
/** The same face from one picture to the next: at most a second later, close by and about as big. */
export function tracks(pics: Pic[]): Pic[][] {
  const out: Pic[][] = [];
  for (const p of pics) {
    let best: Pic[] | null = null, d = 1;
    for (const t of out) {
      const l = t[t.length - 1], w = Math.max(p.w, l.w), dt = p.t - l.t;
      if (dt <= 0 || dt > 1 || w / Math.min(p.w, l.w) > 1.6) continue;
      const far = Math.hypot(p.x + p.w / 2 - l.x - l.w / 2, p.y + p.h / 2 - l.y - l.h / 2) / w;
      if (far < d) { d = far; best = t; }
    }
    if (best) best.push(p); else out.push([p]);
  }
  return out;
}
export interface Sifted { present: Set<Person>; looks: { person: Person; pics: Pic[]; mean: Float32Array }[]; unsure: { pics: Pic[]; mean: Float32Array }[] }
/** Follows each face through a clip. Someone recognized in part of it is them all the way, so the pictures that didn't
 * match teach their harder looks. Whoever nobody matches is left to be sorted by hand. Measured 2026-12-30 on 92 clips:
 * no walk-up ever matched two people, and with these looks nobody else's clip matched three pictures in 5 s. */
export function sift(pics: Pic[], people: Person[]): Sifted {
  const out: Sifted = { present: new Set(), looks: [], unsure: [] }, all = known(people).map((p) => ({ p, face: profileOf(p) }));
  for (const t of tracks(pics)) {
    const best = t.map((s) => top(all, (x) => cosine(s.v, x.face))), hits = new Map<Person, number>();
    for (const b of best) if (b && b.score >= SAME) hits.set(b.it.p, (hits.get(b.it.p) ?? 0) + 1);
    for (const p of hits.keys()) out.present.add(p);
    if (hits.size) {
      const [[p, n]] = hits, hard = t.filter((_, i) => best[i]!.score < SAME);
      if (hits.size === 1 && n >= 2 && p.name && hard.length >= 2 && !t.some((s) => all.some((x) => x.p !== p && cosine(s.v, x.face) >= NEAR_OTHER))) out.looks.push({ person: p, pics: hard, mean: average(hard.map((s) => s.v)) });
      continue;
    }
    const by = all.find((x) => x.p.looks?.length && t.filter((s) => likeness(s.v, x.p.looks!.map((l) => l.mean)) >= SAME).length >= 2);
    if (by) { out.present.add(by.p); continue; }
    const mean = average(t.map((s) => s.v)), near = out.unsure.find((g) => cosine(g.mean, mean) >= SAME);
    if (near) { near.pics.push(...t); near.mean = average(near.pics.map((s) => s.v)); } else out.unsure.push({ pics: [...t], mean });
  }
  const size = (g: { pics: Pic[] }) => Math.max(...g.pics.map((s) => s.w));
  out.unsure = out.unsure.filter((g) => g.pics.length >= 2 || (g.pics[0].w >= CLEAR_W && g.pics[0].score >= 0.8)).sort((a, b) => size(b) - size(a)).slice(0, MAX_UNSURE);
  return out;
}
/** A harder picture this much like anyone else's could let that person pass for them. */
const LIKE_OTHER = 0.4;
/** The learned pictures of `p` that look like nobody else with a name. Judged again each time, so a new picture of either
 * counts at once. Measured 2027-01-01: leaves out 3 of one resident's 28, and the closest other person went from 0.446
 * to 0.397 with none of their own matches lost. */
export function ownLooks(p: Person, people: Person[]): Visit[] {
  const others = known(people).filter((o) => o !== p && o.name && o.name !== p.name).flatMap((o) => [...o.visits, ...o.looks ?? []]);
  return (p.looks ?? []).filter((l) => !others.some((o) => cosine(l.mean, o.mean) >= LIKE_OTHER));
}
/** Everything learned of someone. */
export const picturesOf = (p: Person) => [...p.visits, ...p.looks ?? []];
/** The pictures to look at first: ownLooks() leaves out both of two people's pictures that look alike, so one picture given
 * to the wrong person can switch off many good ones. Whichever is in most such pairs comes first, until none are left;
 * of two alike the one less like its own person. `off`: learned pictures of others not used because of it. */
export function culprits(people: Person[]): Map<Visit, { off: number; like: string[] }> {
  const all = people.filter((p) => p.name).flatMap((p) => picturesOf(p).map((v) => ({ p, v, look: !p.visits.includes(v) }))), pairs: [number, number][] = [];
  const off = (i: number, j: number) => all[i].look && all[j].p.visits.length > 0;   // j switches i off
  for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) if (all[i].p.name !== all[j].p.name && (off(i, j) || off(j, i)) && cosine(all[i].v.mean, all[j].v.mean) >= LIKE_OTHER) pairs.push([i, j]);
  const own = (i: number) => (all[i].p.visits.length ? cosine(all[i].v.mean, profileOf(all[i].p)) : 0), out = new Map<Visit, { off: number; like: string[] }>();
  for (let left = pairs; left.length;) {
    const n = new Map<number, number>();
    for (const k of left.flat()) n.set(k, (n.get(k) ?? 0) + 1);
    const [[worst]] = [...n].sort((a, b) => b[1] - a[1] || own(a[0]) - own(b[0])), alike = pairs.filter((x) => x.includes(worst)).map(([i, j]) => (i === worst ? j : i));
    out.set(all[worst].v, { off: alike.filter((k) => off(k, worst)).length, like: [...new Set(alike.map((k) => all[k].p.id))] });
    left = left.filter((x) => !x.includes(worst));
  }
  return out;
}
/** The best match among several pictures of one person. */
export const likeness = (v: ArrayLike<number>, faces: ArrayLike<number>[]) => faces.reduce((m, f) => Math.max(m, cosine(v, f)), -1);
/** Who it might be, for the app to suggest. Measured the same day: from 0.3 up, 26 of 27 were right. */
export function guess(mean: ArrayLike<number>, people: Person[]): Person | null {
  const k = top(known(people).filter((p) => p.name), (p) => cosine(mean, profileOf(p)));
  return k && k.score >= 0.3 ? k.it : null;
}
/** Sets of faces that look like one person, by index, largest first; the average likeness between two sets decides. Only
 * for showing them together. Measured 2026-12-30 on hard pictures of 8 named people: at 0.3, 1 in 4 pairs put together
 * was wrong (0.35: 1 in 11, but it found half as many); on clear visits, under 1 in 100. */
export function lookAlikes(means: ArrayLike<number>[], least = 0.3): number[][] {
  const sets = means.map((_, i) => [i]), sum = means.map((a) => means.map((b) => cosine(a, b)));   // summed over every pair between two sets
  for (;;) {
    let best = least, from = -1, into = -1;
    for (let i = 0; i < sets.length; i++) for (let j = 0; j < i; j++) if (sets[i].length && sets[j].length) {
      const s = sum[i][j] / (sets[i].length * sets[j].length);
      if (s >= best) { best = s; from = i; into = j; }
    }
    if (from < 0) return sets.filter((s) => s.length).sort((a, b) => b.length - a.length);
    sets[into].push(...sets[from]); sets[from] = [];
    for (let k = 0; k < sets.length; k++) { sum[into][k] += sum[from][k]; sum[k][into] = sum[into][k]; }
  }
}
function top<T>(list: T[], score: (x: T) => number): { it: T; score: number } | null {
  let best: { it: T; score: number } | null = null;
  for (const it of list) { const s = score(it); if (!best || s > best.score) best = { it, score: s }; }
  return best;
}

export const newId = () => randomBytes(8).toString('hex');
/** The same clip twice (two sides of one person) counts as one visit. */
export function addVisit(p: Person, v: Visit): Visit {
  const had = p.visits.find((x) => x.event === v.event);
  v = had ? { ...v, id: had.id, n: had.n + v.n, mean: [...average([had.mean, v.mean])] } : { ...v, id: v.id ?? newId() };
  p.visits = [...p.visits.filter((x) => x.event !== v.event), v].sort((a, b) => a.at - b.at).slice(-MAX_VISITS);
  return v;
}
export function addLook(p: Person, v: Visit): Visit { v = { ...v, id: v.id ?? newId() }; p.looks = [...(p.looks ?? []), v].sort((a, b) => a.at - b.at).slice(-MAX_VISITS); return v; }
/** Pictures someone says are this person. Clear ones that agree with the rest count as a visit; the others are a look.
 * A second one from the same clip stays apart, so it can be taken back. */
export function addSorted(p: Person, v: Visit, clear: boolean): Visit {
  if (clear && v.n >= MIN_PICS && !p.visits.some((x) => x.event === v.event) && (!p.visits.length || cosine(v.mean, profileOf(p)) >= SAME)) return addVisit(p, v);
  return addLook(p, { ...v, ...(clear ? { clear } : {}) });
}
export function countVisits(p: Person): number {
  let n = 0, last = -Infinity;
  for (const v of p.visits) { if (v.at - last > APART_MS) n++; last = v.at; }
  return n;
}
/** Why someone can't be let in by face alone yet; null when they can. */
export function notReady(p: Person, others: Person[]): { more: number } | { mixed: true } | null {
  const more = READY - countVisits(p);
  if (more > 0) return { more };
  const face = profileOf(p);
  // A visit unlike the rest means two people share this profile; a close other person means a mix-up at the door.
  if (p.visits.some((v) => cosine(v.mean, face) < SAME) || others.some((o) => o.id !== p.id && o.name && o.name !== p.name && cosine(profileOf(o), face) >= 0.4)) return { mixed: true };
  return null;
}
/** An unnamed group that has turned out to be someone else already on file: their pictures from the side often start a
 * group of their own. Two named people are never joined by likeness. */
export function sameAs(people: Person[]): { from: Person; into: Person } | null {
  let best: { from: Person; into: Person; score: number } | null = null;
  for (const from of people) if (!from.name) for (const into of people) {
    if (into === from || (!into.name && into.visits.length < from.visits.length)) continue;
    const score = cosine(profileOf(from), profileOf(into));
    if (score >= SAME_VISIT && (!best || score > best.score)) best = { from, into, score };
  }
  return best;
}
export function merge(into: Person, from: Person) { for (const v of from.visits) if (into.visits.some((x) => x.event === v.event) && cosine(v.mean, profileOf(into)) >= SAME) addVisit(into, v); else addSorted(into, v, true); for (const v of from.looks ?? []) addLook(into, v); }
export const expired = (p: Person, now: number) => !p.name && (p.visits.at(-1)?.at ?? 0) < now - KEEP_DAYS * 86_400_000;
