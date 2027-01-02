// Keeps the groups from people.ts: learns from each new clip, follows names given in the app, and tells the app who there is.
import { keepListening } from './listening.ts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { type FaceEngine, cosine } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { frames } from './frames.ts';
import { writeAtomic } from './ops.ts';
import { type Person, type Pic, type Visit, CLEAR_W, KEEP_DAYS, addLook, addSorted, addVisit, countVisits, culprits, expired, group, guess, likeness, lookAlikes, merge, newId, notReady, ownLooks, picturesOf, profileOf, sameAs, sift } from './people.ts';
import { FieldValue } from 'firebase-admin/firestore';
import { TILE, portrait, tileOf } from './portrait.ts';
import type { EventDoc, Store } from './store.ts';

const STRIP = 6, MIN_W = 40;
/** Raise it to have everyone's strip made again. 2: best picture first (it used to be the newest). 3: every
 * picture is its own (a clip's second one used to show the first). */
const STRIPS = 3;
/** After a face is dropped on someone, this long to undo it in the app. */
export const UNDO_MS = 12_000;
/** Same as web/src/colors.ts. */
export const PALETTE = ['#4DA3FF', '#FF9F43', '#3DD68C', '#FF6FAE', '#B18CFF', '#F5CF45', '#39D0D8', '#D9A47A'];
export interface PersonDoc { name: string | null; visits: number; lastAt: number; pic: string | null; ready: boolean; more: number; mixed: boolean }
/** Someone the PC isn't sure of, to be sorted in the app (faces/{id}). */
export interface FaceDoc { at: number; event: string; pic: string; guess: string | null; /** how alike they are, 0 to 1; null without a guess */ score: number | null; /** shown together as Person 1, 2, ... */ no: number | null; n: number; to: null }
/** A learned picture of someone (pictures/{id}), to move or delete in the app. `off`: how many pictures of others aren't used
 * because of it, `like`: who those are; 0 and nobody for most. */
export interface PictureDoc { person: string; /** how alike they are to the rest of this person, 0 to 1, in steps of 0.05 */ score: number; at: number; event: string; pic: string | null; off: number; like: string[] }
interface Tile extends Visit { pic: string; clear: boolean; guess?: string; no?: number | null; /** the unnamed group it stands for */ person?: string }
export interface BookDeps {
  dir: string;
  anchors: { name: string; face: number[] }[];
  /** Adds to people/{id}. A name is only in it when the PC gives one: otherwise it could undo one just typed. */
  save: (id: string, d: Omit<PersonDoc, 'name'> & { name?: string | null }) => Promise<unknown>;
  drop: (id: string) => Promise<unknown>;
  /** Who is in a clip, by id, for the app to name and color the visit. */
  tag: (event: string, ids: string[]) => Promise<unknown>;
  ask: (id: string, d: FaceDoc) => Promise<unknown>;
  asked: (id: string) => Promise<unknown>;
  /** Changes the guess or the group of a face already waiting. Must leave the rest alone: it may be being sorted right now. */
  rate: (id: string, d: Partial<Pick<FaceDoc, 'guess' | 'score' | 'no'>>) => Promise<unknown>;
  /** Adds to pictures/{id}. `fresh`: new or just moved, so nobody is asking for anything about it. */
  show: (id: string, d: PictureDoc, fresh: boolean) => Promise<unknown>;
  unshow: (id: string) => Promise<unknown>;
  untag: (event: string, id: string) => Promise<unknown>;
  /** Access times and visits that name `from` now name `to`. */
  moved: (from: string, to: string) => Promise<unknown>;
  upload: (path: string, jpg: Buffer) => Promise<unknown>;
  remove: (path: string) => Promise<unknown>;
  /** How good a saved picture is to show (portrait.ts). */
  quality: (tile: Uint8Array) => Promise<number>;
  log: (m: string) => void;
}
export class PeopleBook {
  people: Person[] = [];
  private done: Record<string, number> = {};
  /** Clips looked through for hard and unknown faces (since 2026-12-30; `done` alone means grouped before that). */
  private sifted: Record<string, number> = {};
  private tray: Record<string, Tile> = {};
  private pics: Record<string, string> = {};
  private told = new Set<string>();
  /** Quality of the saved pictures, by tile file. */
  private quality: Record<string, number[]> = {};
  private strips = 0;
  /** What the app has been told of each learned picture. */
  private shown: Record<string, { pic: string | null; said: string }> = {};
  private file: string;
  constructor(private d: BookDeps) {
    mkdirSync(d.dir, { recursive: true });
    this.file = join(d.dir, 'people.json');
    if (existsSync(this.file)) ({ people: this.people, done: this.done, pics: this.pics, sifted: this.sifted = {}, tray: this.tray = {}, quality: this.quality = {}, strips: this.strips = 0, shown: this.shown = {} } = JSON.parse(readFileSync(this.file, 'utf8')));
    // Until 2027-01-02 one file held all the pictures of someone in a clip. The same picture always gets the same id.
    for (const p of this.people) for (const v of picturesOf(p)) if (!v.id) {
      v.id = createHash('sha1').update(`${p.id} ${v.event} ${v.mean.slice(0, 8)}`).digest('hex').slice(0, 16);
      const old = this.tiles(p.id, v.event);
      if (!existsSync(this.picture(v)) && existsSync(old)) copyFileSync(old, this.picture(v));
    }
    for (const id of Object.keys(this.pics)) this.told.add(id);
  }
  private keep() { this.looks.clear(); writeAtomic(this.file, JSON.stringify({ people: this.people, done: this.done, pics: this.pics, sifted: this.sifted, tray: this.tray, quality: this.quality, strips: this.strips, shown: this.shown })); }
  private picture(v: Visit) { return join(this.d.dir, `${v.id}.rgb`); }
  /** Someone waiting to be sorted. */
  private tiles(id: string, event: string) { return join(this.d.dir, `${id}-${event}.rgb`); }
  knows(event: string) { return event in this.sifted; }

  /** Files one clip's faces under the people in it. `ring`: who Ring says it was. */
  async learn(event: string, at: number, pics: Pic[], ring: string[] = []) {
    if (this.knows(event)) return;
    const changed = new Set<Person>(), before = event in this.done;
    this.done[event] = this.sifted[event] = at;
    for (const g of before ? [] : group(pics.filter((s) => s.w >= CLEAR_W), this.people, this.d.anchors)) {
      const p = g.person ?? (g.name ? this.people.find((x) => x.name === g.name) : undefined) ?? { id: newId(), name: g.name, visits: [] };
      if (!this.people.includes(p)) this.people.push(p);
      const like = [...g.pics].sort((a, b) => cosine(b.v, g.mean) - cosine(a.v, g.mean)).slice(0, 6), good = new Map<object, number>();
      for (const s of like) good.set(s, cosine(s.v, g.mean) + await this.d.quality(s.tile).catch(() => 0));
      const best = like.sort((a, b) => good.get(b)! - good.get(a)!).slice(0, 2);
      const v = addVisit(p, { event, at, n: g.pics.length, mean: [...g.mean] });
      writeFileSync(this.picture(v), Buffer.concat(best.map((s) => s.tile)));
      changed.add(p);
    }
    const s = sift(pics, this.people);
    for (const l of s.looks) writeFileSync(this.picture(addLook(l.person, { event, at, n: l.pics.length, mean: [...l.mean] })), Buffer.concat(l.pics.slice(0, 2).map((s) => s.tile)));
    this.keep();
    const here = [...new Set([...s.present, ...this.people.filter((p) => p.visits.some((v) => v.event === event))])];
    if (here.length) await this.d.tag(event, here.map((p) => p.id)).catch((e) => this.d.log(`a visit wasn't tagged: ${(e as Error).message}`));
    for (const p of await this.join()) changed.add(p);
    for (const p of changed) if (this.people.includes(p)) await this.tell(p);
    const only = ring.length === 1 ? this.people.find((p) => p.name?.toLowerCase() === ring[0].toLowerCase()) : undefined;
    for (const g of s.unsure) {
      const id = newId();
      this.saveTiles(id, event, [...g.pics].sort((a, b) => b.w * b.score - a.w * a.score).slice(0, 2));
      await this.ask(id, { event, at, n: g.pics.length, mean: [...g.mean], clear: g.pics.filter((x) => x.w >= CLEAR_W).length >= g.pics.length / 2, pic: '' }, guess(g.mean, this.people) ?? only);
    }
    await this.askGroups();
    await this.arrange();
    await this.showPictures();
  }
  private saveTiles(id: string, event: string, pics: Pic[]) { writeFileSync(this.tiles(id, event), Buffer.concat(pics.slice(0, 2).map((s) => s.tile))); }
  private async ask(id: string, t: Tile, who?: Person | null) {
    const jpg = await this.jpeg([readFileSync(this.tiles(id, t.event)).subarray(0, TILE * TILE * 3)]);
    t.pic = `people/face-${id}.jpg`;
    await this.d.upload(t.pic, jpg);
    t.guess = who?.id;
    this.tray[id] = t; this.keep();
    await this.d.ask(id, { at: t.at, event: t.event, pic: t.pic, guess: who?.id ?? null, score: this.alike(t, who), no: null, n: t.n, to: null });
  }
  private alike(t: Tile, who?: Person | null) { return who?.visits.length ? +cosine(t.mean, profileOf(who)).toFixed(3) : null; }
  /** Looks again at the faces waiting: someone named since may be the guess for one, and strangers who look alike are
   * shown together as Person 1, Person 2. A number stays with its faces until someone saves it as a name. */
  async arrange() {
    const all = Object.entries(this.tray), was = new Map(all.map(([id, t]) => [id, { guess: t.guess, no: t.no ?? null }]));
    for (const [, t] of all) if (!this.people.some((p) => p.id === t.guess)) t.guess = guess(t.mean, this.people)?.id ?? t.guess;
    const open = all.filter(([, t]) => !this.people.some((p) => p.id === t.guess && p.name)).map(([, t]) => t);
    const taken = new Set(this.people.map((p) => +(p.name?.match(/^person (\d+)$/i)?.[1] ?? 0)));
    for (const [, t] of all) if (!open.includes(t)) t.no = null;
    for (const set of lookAlikes(open.map((t) => t.mean))) {
      const mine = set.map((i) => open[i]);
      let no: number | null = null;
      if (mine.length > 1) { no = mine.map((t) => t.no).find((n) => n && !taken.has(n)) ?? 0; if (!no) { no = 1; while (taken.has(no) || open.some((t) => t.no === no)) no++; } taken.add(no); }
      for (const t of mine) t.no = no;
    }
    this.keep();
    for (const [id, t] of all) {
      const w = was.get(id)!, who = this.people.find((p) => p.id === t.guess);
      if (t.guess !== w.guess || t.no !== w.no) await this.d.rate(id, { no: t.no ?? null, ...(t.guess !== w.guess && who ? { guess: who.id, score: this.alike(t, who) } : {}) }).catch(() => {});   // sorted meanwhile
    }
  }
  /** Every group without a name is one picture to sort. */
  private async askGroups() {
    for (const [id, t] of Object.entries(this.tray)) if (t.person && !this.people.some((p) => p.id === t.person && !p.name)) await this.sortedOut(id);
    for (const p of this.people) {
      const v = p.visits.at(-1);
      if (p.name || !v || Object.values(this.tray).some((t) => t.person === p.id) || !existsSync(this.picture(v))) continue;
      // Until 2026-12-30 they were listed among the people instead.
      if (this.told.delete(p.id)) { const pic = this.pics[p.id]; delete this.pics[p.id]; await this.d.drop(p.id).catch(() => {}); if (pic) await this.d.remove(pic).catch(() => {}); }
      const id = newId();
      writeFileSync(this.tiles(id, v.event), readFileSync(this.picture(v)));
      await this.ask(id, { ...v, clear: true, pic: '', person: p.id }, guess(profileOf(p), this.people));
    }
  }
  private async sortedOut(id: string) {
    const t = this.tray[id];
    delete this.tray[id]; this.keep();
    if (t) { rmSync(this.tiles(id, t.event), { force: true }); if (t.pic) await this.d.remove(t.pic).catch(() => {}); }
    await this.d.asked(id).catch(() => {});
  }
  /** A face dropped on someone in the app: their id, 'new' with a name, or 'no' to throw it away. */
  async sort(id: string, to: string, name = '') {
    const t = this.tray[id], clean = name.trim().slice(0, 40);
    if (!t) { await this.sortedOut(id); return; }
    const group = this.people.find((p) => p.id === t.person);
    let who = to === 'new' ? this.people.find((p) => clean && p.name?.toLowerCase() === clean.toLowerCase()) : this.people.find((p) => p.id === to && p.name);
    if (to === 'no') { if (group) await this.forget(group.id); }
    else if (group && !who && to === 'new' && clean) await this.name(group.id, clean);
    else if (who ?? (to === 'new' && clean)) {
      if (!who) this.people.push(who = { id: newId(), name: clean, visits: [] });
      if (group) await this.absorb(group, who);
      else {
        copyFileSync(this.tiles(id, t.event), this.picture(addSorted(who, { event: t.event, at: t.at, n: t.n, mean: t.mean }, t.clear)));
        await this.d.tag(t.event, [who.id]).catch((e) => this.d.log(`a visit wasn't tagged: ${(e as Error).message}`));
      }
      this.keep();
      await this.tell(who); await this.tellNamed();
    } else { await this.d.ask(id, { at: t.at, event: t.event, pic: t.pic, guess: null, score: null, no: null, n: t.n, to: null }); return; }   // that person is gone: ask again
    await this.sortedOut(id);
    await this.showPictures();
  }
  /** A picture already given to someone, moved in the app: to someone else's id, 'new' with a name, 'no' to delete it, or 'keep' when
   * it only looks wrong. */
  async move(id: string, to: string, name = '') {
    const from = this.people.find((p) => p.name && picturesOf(p).some((v) => v.id === id)), v = from && picturesOf(from).find((x) => x.id === id), clean = name.trim().slice(0, 40);
    const pic = this.shown[id]?.pic;
    if (!v || to !== 'no') delete this.shown[id];   // told again; a deleted one is taken out of the app below
    if (!from || !v) { await this.d.unshow(id).catch(() => {}); if (pic) await this.d.remove(pic).catch(() => {}); return; }
    if (to === 'keep') v.kept = true;
    let who = to === 'new' ? this.people.find((p) => clean && p.name?.toLowerCase() === clean.toLowerCase()) : this.people.find((p) => p.id === to && p.name);
    if (!who && to === 'new' && clean) this.people.push(who = { id: newId(), name: clean, visits: [] });
    if (who === from || (!who && to !== 'no')) { await this.showPictures(); return; }   // nowhere to go: it stays, and can be asked again
    const clear = v.clear ?? from.visits.includes(v);
    from.visits = from.visits.filter((x) => x !== v); from.looks = from.looks?.filter((x) => x !== v);
    if (who) {
      delete v.kept;
      addSorted(who, v, clear);
      await this.d.tag(v.event, [who.id]).catch((e) => this.d.log(`a visit wasn't tagged: ${(e as Error).message}`));
      if (!picturesOf(from).some((x) => x.event === v.event)) await this.d.untag(v.event, from.id).catch((e) => this.d.log(`a visit kept a wrong name: ${(e as Error).message}`));
    }
    this.keep();
    if (picturesOf(from).length) await this.tell(from); else await this.forget(from.id);
    if (who) await this.tell(who);
    await this.tellNamed();
    await this.showPictures();
  }
  /** Brings pictures/{id} in line with what is known: every picture of everyone with a name, and which to check. */
  private async showPictures() {
    const bad = culprits(this.people), want = new Map(this.people.filter((p) => p.name).flatMap((p) => picturesOf(p).map((v) => [v.id!, { p, v }] as const)));
    const faces = new Map([...new Set([...want.values()].map((x) => x.p))].map((p) => [p, profileOf(p.visits.length ? p : { ...p, visits: p.looks ?? [] })]));
    const jobs = [...Object.keys(this.shown).filter((id) => !want.has(id)).map((id) => async () => {
      const { pic } = this.shown[id];
      await this.d.unshow(id); delete this.shown[id];
      if (pic) await this.d.remove(pic).catch(() => {});
    }), ...[...want].map(([id, { p, v }]) => async () => {
      const b = v.kept ? undefined : bad.get(v), d = { person: p.id, score: Math.round(cosine(v.mean, faces.get(p)!) * 20) / 20, off: b?.off ?? 0, like: b?.like ?? [] }, said = JSON.stringify(d), had = this.shown[id];
      if (had?.said === said) return;
      let pic = had?.pic ?? null;
      if (!pic && existsSync(this.picture(v))) await this.d.upload(pic = `people/pic-${id}.jpg`, await this.jpeg([readFileSync(this.picture(v)).subarray(0, TILE * TILE * 3)]));
      await this.d.show(id, { ...d, at: v.at, event: v.event, pic }, !had);
      this.shown[id] = { pic, said };
    })];
    let failed: unknown;
    await Promise.all(Array.from({ length: 6 }, async () => { for (let j; (j = jobs.shift());) await j().catch((e) => { failed = e; }); }));
    if (failed) this.d.log(`some learned pictures aren't up to date in the app: ${(failed as Error).message}`);
    // Files nobody has any more, and the shared ones from before.
    const keep = new Set([...this.people.flatMap(picturesOf).map((v) => basename(this.picture(v))), ...Object.entries(this.tray).map(([id, t]) => basename(this.tiles(id, t.event)))]);
    for (const f of readdirSync(this.d.dir)) if (f.endsWith('.rgb') && !keep.has(f)) rmSync(join(this.d.dir, f), { force: true });
    this.keep();
  }
  /** Joins groups that are the same person. Returns who gained pictures. */
  private async join() {
    const grew = new Set<Person>();
    for (let s = sameAs(this.people); s; s = sameAs(this.people)) { await this.absorb(s.from, s.into); grew.add(s.into); }
    return grew;
  }
  private async absorb(from: Person, into: Person) {
    merge(into, from);
    from.visits = []; from.looks = [];   // its pictures are theirs now
    await this.d.moved(from.id, into.id);
    await this.forget(from.id);
  }
  /** The app shows named people. The others wait to be sorted. */
  private async tell(p: Person, fresh = true) {
    const visits = countVisits(p), last = Math.max(0, ...[...p.visits, ...p.looks ?? []].map((v) => v.at));
    if (!p.name) return;
    const old = this.pics[p.id];
    if (fresh || !old) { const jpg = await this.strip(p); if (jpg) { const path = `people/${p.id}-${Date.now()}.jpg`; await this.d.upload(path, jpg); this.pics[p.id] = path; } }
    const not = notReady(p, this.people);
    await this.d.save(p.id, { visits, lastAt: last, pic: this.pics[p.id] ?? null, ready: !not, more: not && 'more' in not ? not.more : 0, mixed: !!not && 'mixed' in not, ...(this.told.has(p.id) ? {} : { name: p.name }) });
    this.told.add(p.id);
    if (old && old !== this.pics[p.id]) await this.d.remove(old).catch(() => {});
    this.keep();
  }
  /** The best picture first: it is the one shown next to the name. From as many visits as there are. */
  private async strip(p: Person): Promise<Buffer | null> {
    const size = TILE * TILE * 3, face = profileOf(p.visits.length ? p : { ...p, visits: p.looks ?? [] }), all: { jpg: Buffer; score: number; second: boolean }[] = [], seen = new Set<string>();
    for (const v of picturesOf(p)) {
      const f = this.picture(v), key = basename(f), again = seen.has(v.event);
      if (!existsSync(f)) continue;
      seen.add(v.event);
      const b = readFileSync(f), n = Math.floor(b.length / size), cut = (k: number) => b.subarray(k * size, (k + 1) * size);
      if (this.quality[key]?.length !== n) { const q: number[] = []; for (let k = 0; k < n; k++) q.push(+(await this.d.quality(cut(k)).catch(() => 0)).toFixed(3)); this.quality[key] = q; }
      const like = cosine(v.mean, face);
      this.quality[key].map((q, k) => ({ jpg: cut(k), score: like + q, second: false })).sort((a, b) => b.score - a.score).forEach((x, i) => all.push({ ...x, second: again || i > 0 }));
    }
    all.sort((a, b) => +a.second - +b.second || b.score - a.score);
    return all.length ? this.jpeg(all.slice(0, STRIP).map((x) => x.jpg)) : null;
  }
  private jpeg(all: Buffer[]): Promise<Buffer> {
    const w = all.length * TILE, out = Buffer.alloc(w * TILE * 3);
    all.forEach((t, i) => { for (let y = 0; y < TILE; y++) t.copy(out, (y * w + i * TILE) * 3, y * TILE * 3, (y + 1) * TILE * 3); });
    return new Promise((yes, no) => {
      const c = spawn(ffmpegPath(), ['-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${TILE}`, '-i', '-', '-frames:v', '1', '-q:v', '3', '-f', 'mjpeg', '-'], { windowsHide: true }), b: Buffer[] = [];
      c.stdout.on('data', (x) => b.push(x)); c.on('error', no); c.on('close', (k) => (k === 0 ? yes(Buffer.concat(b)) : no(new Error('picture strip failed')))); c.stdin.on('error', () => {}); c.stdin.end(out);
    });
  }
  /** A name typed in the app. The same name as someone else means they are the same person. */
  async name(id: string, name: string) {
    const p = this.people.find((x) => x.id === id), clean = name.trim();
    if (!p || !clean || p.name === clean) return;
    const twin = this.people.find((x) => x !== p && x.name?.toLowerCase() === clean.toLowerCase());
    if (!twin) { p.name = clean; this.keep(); await this.tellNamed(); await this.showPictures(); return; }
    this.d.log('two groups were given one name: joined');
    await this.absorb(p, twin);
    await this.tell(twin);
    await this.tellNamed();
    await this.showPictures();
  }
  /** Who is ready can depend on who else there is. */
  private async tellNamed() { for (const p of this.people) if (p.name) await this.tell(p, false); }
  /** Removed in the app. */
  async remove(id: string) { await this.forget(id); await this.tellNamed(); await this.showPictures(); }
  async forget(id: string) {
    const p = this.people.find((x) => x.id === id), pic = this.pics[id];
    this.people = this.people.filter((x) => x.id !== id);
    delete this.pics[id]; this.told.delete(id); this.keep();
    for (const v of p ? picturesOf(p) : []) rmSync(this.picture(v), { force: true });
    await this.d.drop(id).catch(() => {});
    if (pic) await this.d.remove(pic).catch(() => {});
  }
  async tidy(now = Date.now()) {
    for (const p of this.people.filter((x) => expired(x, now))) await this.forget(p.id);
    for (const [id, t] of Object.entries(this.tray)) if (t.at < now - KEEP_DAYS * 86_400_000) await this.sortedOut(id);
    for (const p of await this.join()) if (this.people.includes(p)) await this.tell(p);
    const redo = this.strips !== STRIPS;
    for (const p of this.people) if (p.name) await this.tell(p, redo);
    this.strips = STRIPS;
    for (const k of Object.keys(this.quality)) if (!existsSync(join(this.d.dir, k))) delete this.quality[k];
    await this.askGroups();
    await this.showPictures();
    for (const l of [this.done, this.sifted]) for (const [e, at] of Object.entries(l)) if (at < now - (KEEP_DAYS + 5) * 86_400_000) delete l[e];
    this.keep();
  }
  /** Named people with their faces: `ids` picks who may come in by face alone, and only ready ones are. */
  faces(ids: Set<string>) {
    const named = this.people.filter((p) => p.name && p.visits.length);
    return named.map((p) => ({ name: p.name!, face: profileOf(p), allowed: ids.has(p.id) && !notReady(p, this.people) }));
  }
  /** Everything learned about a resident since they enrolled, for when their phone backs it up. Nothing if it has come to
   * look like somebody else (a name on the wrong group). */
  grown(name: string, enrolled: ArrayLike<number>): ArrayLike<number>[] {
    const p = this.people.find((x) => x.name === name);
    if (!p?.visits.length) return [];
    const face = profileOf(p);
    return likeness(enrolled, [face]) >= 0.5 ? [face, ...this.looksOf(p)] : [];
  }
  /** Worked out again only when someone's pictures change: the door asks for every face. */
  private looks = new Map<Person, ArrayLike<number>[]>(); private looksFor = '';
  private looksOf(p: Person) {
    const now = this.people.map((x) => `${x.id} ${x.name} ${x.visits.length} ${x.visits.at(-1)?.at} ${x.looks?.length} ${x.looks?.at(-1)?.at}`).join();
    if (now !== this.looksFor) { this.looks.clear(); this.looksFor = now; }
    let l = this.looks.get(p);
    if (!l) this.looks.set(p, l = ownLooks(p, this.people).map((x) => x.mean));
    return l;
  }
  /** Who this face is, by id, of everyone with a name; null when nobody is close enough. For alerts only. */
  who(v: ArrayLike<number>, least: number): string | null {
    let best: Person | null = null, score = least;
    for (const p of this.people) if (p.name && p.visits.length) { const s = likeness(v, [profileOf(p), ...this.looksOf(p)]); if (s >= score) { best = p; score = s; } }
    return best?.id ?? null;
  }
}

/** Watches for saved clips and for changes made in the app. `busy`: the door needs the processor now. */
export function servePeople(store: Store, engine: FaceEngine, o: { dir: string; anchors: BookDeps['anchors']; busy: () => boolean; log: (m: string) => void }) {
  const { db } = store, { log } = o;
  const quiet = async () => { while (o.busy()) await new Promise((r) => setTimeout(r, 1000)); };
  const book = new PeopleBook({
    dir: o.dir, anchors: o.anchors, log,
    quality: async (tile) => { await quiet(); return portrait(engine, tile); },
    save: (id, d) => db.doc(`people/${id}`).set(d, { merge: true }),
    drop: (id) => db.doc(`people/${id}`).delete(),
    tag: (event, ids) => db.doc(`events/${event}`).update({ people: FieldValue.arrayUnion(...ids) }),
    ask: (id, d) => db.doc(`faces/${id}`).set(d),
    asked: (id) => db.doc(`faces/${id}`).delete(),
    rate: (id, d) => db.doc(`faces/${id}`).update({ ...d }),
    show: (id, d, fresh) => db.doc(`pictures/${id}`).set({ ...d, ...(fresh ? { to: null, name: FieldValue.delete() } : {}) }, { merge: true }),
    unshow: (id) => db.doc(`pictures/${id}`).delete(),
    untag: (event, id) => db.doc(`events/${event}`).update({ people: FieldValue.arrayRemove(id) }),
    moved: async (from, to) => { for (const c of ['access', 'events']) for (const d of (await db.collection(c).where('people', 'array-contains', from).get()).docs) await d.ref.update({ people: [...new Set((d.get('people') as string[]).map((x) => (x === from ? to : x)))] });
      for (const v of await store.devices()) if (v.quietFor?.includes(from)) await db.doc(v.path).update({ quietFor: [...new Set(v.quietFor.map((x) => (x === from ? to : x)))] }); },
    upload: (path, jpg) => store.upload(path, jpg, 'image/jpeg'),
    remove: (path) => store.bucket().file(path).delete(),
  });
  // One thing at a time: a name typed while a clip is being filed must not land halfway.
  let turn: Promise<unknown> = Promise.resolve();
  const next = (what: string, f: () => Promise<unknown>) => { turn = turn.then(f).catch((e) => log(`people, ${what}: ${(e as Error).message}`)); };
  const look = async (e: EventDoc & { id: string }) => {
    if (book.knows(e.id)) return;
    const file = join(tmpdir(), `porch-people-${process.pid}-${e.id}.mp4`), seen: Pic[] = [];
    let n = 0;
    try {
      writeFileSync(file, await store.download(e.clip!));
      for await (const f of frames(file, { fps: 2 })) {
        await quiet();
        const t = n++ / 2;
        for (const face of await engine.detect(f)) if (face.w >= MIN_W) seen.push({ t, x: face.x, y: face.y, w: face.w, h: face.h, score: face.score, v: await engine.embed(f, face), tile: tileOf(f, face.marks) });
      }
    } finally { rmSync(file, { force: true, maxRetries: 5, retryDelay: 200 }); }
    await book.learn(e.id, e.at, seen, e.names);
  };
  keepListening(db.collection('events').where('at', '>=', Date.now() - KEEP_DAYS * 86_400_000).orderBy('at'), (s) => {
    for (const ch of s.docChanges()) { const e = { ...(ch.doc.data() as EventDoc), id: ch.doc.id }; if (ch.type !== 'removed' && e.status === 'ready' && e.clip && !book.knows(e.id)) next('a clip', () => look(e)); }
  }, { log, what: 'new clips' });
  keepListening(db.collection('people'), (s) => {
    for (const ch of s.docChanges()) {
      if (ch.type === 'removed') continue;
      const id = ch.doc.id, d = ch.doc.data();
      if (d.gone === true) next('removing', () => book.remove(id));
      else if (typeof d.name === 'string' && d.name) next('naming', () => book.name(id, d.name));
    }
    // Everyone gets a color nobody has yet. One picked in the app is never replaced.
    const used = s.docs.map((x) => x.get('color') as string | undefined);
    for (const x of s.docs) if (x.get('name') && x.get('gone') !== true && !x.get('color')) {
      const color = PALETTE.find((c) => !used.includes(c)) ?? PALETTE[parseInt(x.id.slice(0, 4), 16) % PALETTE.length] ?? PALETTE[0];
      used.push(color); void x.ref.update({ color }).catch(() => {});
    }
  }, { log, what: 'names' });
  // Sorted in the app: done after the time to undo it is over.
  const answers = (from: 'faces' | 'pictures', what: string, act: (id: string, to: string, name: string) => Promise<unknown>) => { const sorting = new Map<string, NodeJS.Timeout>(); keepListening(db.collection(from).where('to', '!=', null), (s) => {
    for (const ch of s.docChanges()) {
      const id = ch.doc.id, d = ch.doc.data();
      clearTimeout(sorting.get(id)); sorting.delete(id);
      if (ch.type !== 'removed' && typeof d.to === 'string') sorting.set(id, setTimeout(() => { sorting.delete(id); next('sorting', () => act(id, d.to, typeof d.name === 'string' ? d.name : '')); if (!sorting.size) next('grouping faces', () => book.arrange()); }, UNDO_MS));
    }
  }, { log, what }); };
  answers('faces', 'sorted faces', (id, to, name) => book.sort(id, to, name));
  answers('pictures', 'moved pictures', (id, to, name) => book.move(id, to, name));
  next('tidying', () => book.tidy());
  next('grouping faces', () => book.arrange());
  setInterval(() => next('tidying', () => book.tidy()), 12 * 3600_000);
  return book;
}
