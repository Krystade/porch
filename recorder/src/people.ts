// Groups the faces in saved clips by likeness, so people can be named in the app. The numbers and pictures stay in
// recorder/.secrets/people; the app gets one small picture strip per person. Someone nobody names is forgotten after
// KEEP_DAYS. A name never opens the door: that takes an access time someone picked them for, and READY visits.
import { randomBytes } from 'node:crypto';
import { average, cosine } from './faces.ts';

export interface Visit { event: string; at: number; n: number; mean: number[] }
export interface Person { id: string; name: string | null; visits: Visit[] }
export interface Seen { v: ArrayLike<number>; tile: Uint8Array }

export const KEEP_DAYS = 30;
/** Pictures of someone in one clip before it counts as a visit. */
const MIN_PICS = 3;
/** Same person, picture to group and visit to visit. Different people reached 0.29 between visits here. */
const SAME = 0.45, SAME_VISIT = 0.5;
const MAX_VISITS = 40;
/** Clips closer together than this are one visit. */
const APART_MS = 30 * 60_000;
/** Visits a profile needs before it may open the door by itself. Measured 2026-12-30 on three residents at ALONE (0.5): from 3
 * visits their other clips opened 72 to 94% of the time, from 1 visit 51 to 82%. No clip of anyone else ever did (best 0.41). */
export const READY = 3;

export const profileOf = (p: Person) => average(p.visits.map((v) => v.mean));

/** The people in one clip: known ones first, everyone else grouped among themselves. */
export function group(seen: Seen[], people: Person[], anchors: { name: string; face: number[] }[] = []): { person: Person | null; name: string | null; pics: Seen[]; mean: Float32Array }[] {
  const known = [...people.map((p) => ({ person: p as Person | null, name: p.name, face: profileOf(p) as ArrayLike<number> })),
    ...anchors.filter((a) => !people.some((p) => p.name === a.name)).map((a) => ({ person: null, name: a.name, face: a.face as ArrayLike<number> }))];
  const out: { person: Person | null; name: string | null; pics: Seen[]; mean: Float32Array }[] = [], mine = new Map<object, (typeof out)[number]>();
  const put = (g: (typeof out)[number], s: Seen) => { g.pics.push(s); g.mean = average(g.pics.map((x) => x.v)); };
  for (const s of seen) {
    const k = top(known, (x) => cosine(s.v, x.face));
    if (k && k.score >= SAME) {
      let g = mine.get(k.it);
      if (!g) { g = { person: k.it.person, name: k.it.name, pics: [], mean: new Float32Array(0) }; mine.set(k.it, g); out.push(g); }
      put(g, s); continue;
    }
    const near = top(out.filter((g) => !g.person && !g.name), (g) => cosine(s.v, g.mean));
    if (near && near.score >= SAME) put(near.it, s); else out.push({ person: null, name: null, pics: [s], mean: Float32Array.from(s.v) });
  }
  // Someone new in this clip may still be someone known, once their pictures are averaged.
  for (const g of out) if (!g.person && !g.name) { const k = top(known, (x) => cosine(g.mean, x.face)); if (k && k.score >= SAME_VISIT) { g.person = k.it.person; g.name = k.it.name; } }
  return out.filter((g) => g.pics.length >= MIN_PICS);
}
function top<T>(list: T[], score: (x: T) => number): { it: T; score: number } | null {
  let best: { it: T; score: number } | null = null;
  for (const it of list) { const s = score(it); if (!best || s > best.score) best = { it, score: s }; }
  return best;
}

export const newId = () => randomBytes(8).toString('hex');
/** The same clip twice (two sides of one person) counts as one visit. */
export function addVisit(p: Person, v: Visit) {
  const had = p.visits.find((x) => x.event === v.event);
  if (had) v = { ...v, n: had.n + v.n, mean: [...average([had.mean, v.mean])] };
  p.visits = [...p.visits.filter((x) => x.event !== v.event), v].sort((a, b) => a.at - b.at).slice(-MAX_VISITS);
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
export function merge(into: Person, from: Person) { for (const v of from.visits) addVisit(into, v); }
export const expired = (p: Person, now: number) => !p.name && (p.visits.at(-1)?.at ?? 0) < now - KEEP_DAYS * 86_400_000;
