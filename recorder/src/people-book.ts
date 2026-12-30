// Keeps the groups from people.ts: learns from each new clip, follows names given in the app, and tells the app who there is.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FaceEngine, TEMPLATE, cosine, similarity, warp } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { frames } from './frames.ts';
import { writeAtomic } from './ops.ts';
import { type Person, type Seen, KEEP_DAYS, addVisit, countVisits, expired, group, merge, newId, notReady, profileOf, sameAs } from './people.ts';
import type { EventDoc, Store } from './store.ts';

const TILE = 160, STRIP = 6, MIN_W = 60;
export interface PersonDoc { name: string | null; visits: number; lastAt: number; pic: string | null; ready: boolean; more: number; mixed: boolean }
export interface BookDeps {
  dir: string;
  anchors: { name: string; face: number[] }[];
  /** Adds to people/{id}. A name is only in it when the PC gives one: otherwise it could undo one just typed. */
  save: (id: string, d: Omit<PersonDoc, 'name'> & { name?: string | null }) => Promise<unknown>;
  drop: (id: string) => Promise<unknown>;
  /** Access times that name `from` now name `to`. */
  moved: (from: string, to: string) => Promise<unknown>;
  upload: (path: string, jpg: Buffer) => Promise<unknown>;
  remove: (path: string) => Promise<unknown>;
  log: (m: string) => void;
}
export class PeopleBook {
  people: Person[] = [];
  private done: Record<string, number> = {};
  private pics: Record<string, string> = {};
  private told = new Set<string>();
  private file: string;
  constructor(private d: BookDeps) {
    mkdirSync(d.dir, { recursive: true });
    this.file = join(d.dir, 'people.json');
    if (existsSync(this.file)) ({ people: this.people, done: this.done, pics: this.pics } = JSON.parse(readFileSync(this.file, 'utf8')));
    for (const id of Object.keys(this.pics)) this.told.add(id);
  }
  private keep() { writeAtomic(this.file, JSON.stringify({ people: this.people, done: this.done, pics: this.pics })); }
  private tiles(id: string, event: string) { return join(this.d.dir, `${id}-${event}.rgb`); }
  knows(event: string) { return event in this.done; }

  /** Files one clip's faces under the people in it. */
  async learn(event: string, at: number, seen: Seen[]) {
    if (this.knows(event)) return;
    this.done[event] = at;
    const changed = new Set<Person>();
    for (const g of group(seen, this.people, this.d.anchors)) {
      const p = g.person ?? (g.name ? this.people.find((x) => x.name === g.name) : undefined) ?? { id: newId(), name: g.name, visits: [] };
      if (!this.people.includes(p)) this.people.push(p);
      const best = [...g.pics].sort((a, b) => cosine(b.v, g.mean) - cosine(a.v, g.mean)).slice(0, 2);
      addVisit(p, { event, at, n: g.pics.length, mean: [...g.mean] });
      writeFileSync(this.tiles(p.id, event), Buffer.concat(best.map((s) => s.tile)));
      changed.add(p);
    }
    this.keep();
    for (const p of await this.join()) changed.add(p);
    for (const p of changed) if (this.people.includes(p)) await this.tell(p);
  }
  /** Joins groups that are the same person. Returns who gained pictures. */
  private async join() {
    const grew = new Set<Person>();
    for (let s = sameAs(this.people); s; s = sameAs(this.people)) { await this.absorb(s.from, s.into); grew.add(s.into); }
    return grew;
  }
  private async absorb(from: Person, into: Person) {
    for (const v of from.visits) { const f = this.tiles(from.id, v.event), to = this.tiles(into.id, v.event); if (existsSync(f) && !existsSync(to)) writeFileSync(to, readFileSync(f)); }
    merge(into, from);
    await this.d.moved(from.id, into.id);
    await this.forget(from.id);
  }
  /** The app shows named people, and unnamed ones once they've come back. */
  private async tell(p: Person, fresh = true) {
    const visits = countVisits(p);
    if (!p.name && visits < 2) return;
    const old = this.pics[p.id];
    if (fresh || !old) { const jpg = await this.strip(p); if (jpg) { const path = `people/${p.id}-${Date.now()}.jpg`; await this.d.upload(path, jpg); this.pics[p.id] = path; } }
    const not = notReady(p, this.people);
    await this.d.save(p.id, { visits, lastAt: p.visits.at(-1)?.at ?? 0, pic: this.pics[p.id] ?? null, ready: !not, more: not && 'more' in not ? not.more : 0, mixed: !!not && 'mixed' in not, ...(this.told.has(p.id) ? {} : { name: p.name }) });
    this.told.add(p.id);
    if (old && old !== this.pics[p.id]) await this.d.remove(old).catch(() => {});
    this.keep();
  }
  private async strip(p: Person): Promise<Buffer | null> {
    const each = p.visits.slice(-STRIP).reverse().map((v) => { const f = this.tiles(p.id, v.event); return existsSync(f) ? readFileSync(f) : Buffer.alloc(0); });
    const size = TILE * TILE * 3, all: Buffer[] = [];
    for (const k of [0, 1]) for (const b of each) if (b.length >= (k + 1) * size && all.length < STRIP) all.push(b.subarray(k * size, (k + 1) * size));
    if (!all.length) return null;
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
    if (!twin) { p.name = clean; this.keep(); await this.tellNamed(); return; }
    this.d.log('two groups were given one name: joined');
    await this.absorb(p, twin);
    await this.tell(twin);
    await this.tellNamed();
  }
  /** Who is ready can depend on who else there is. */
  private async tellNamed() { for (const p of this.people) if (p.name) await this.tell(p, false); }
  async forget(id: string) {
    const p = this.people.find((x) => x.id === id), pic = this.pics[id];
    this.people = this.people.filter((x) => x.id !== id);
    delete this.pics[id]; this.told.delete(id); this.keep();
    for (const v of p?.visits ?? []) rmSync(this.tiles(id, v.event), { force: true });
    await this.d.drop(id).catch(() => {});
    if (pic) await this.d.remove(pic).catch(() => {});
  }
  async tidy(now = Date.now()) {
    for (const p of this.people.filter((x) => expired(x, now))) await this.forget(p.id);
    for (const p of await this.join()) if (this.people.includes(p)) await this.tell(p);
    await this.tellNamed();
    for (const [e, at] of Object.entries(this.done)) if (at < now - (KEEP_DAYS + 5) * 86_400_000) delete this.done[e];
    this.keep();
  }
  /** Named people with their faces: `ids` picks who may come in by face alone, and only ready ones are. */
  faces(ids: Set<string>) {
    const named = this.people.filter((p) => p.name);
    return named.map((p) => ({ name: p.name!, face: profileOf(p), allowed: ids.has(p.id) && !notReady(p, this.people) }));
  }
}

/** Watches for saved clips and for changes made in the app. `busy`: the door needs the processor now. */
export function servePeople(store: Store, engine: FaceEngine, o: { dir: string; anchors: BookDeps['anchors']; busy: () => boolean; log: (m: string) => void }) {
  const { db } = store, { log } = o;
  const book = new PeopleBook({
    dir: o.dir, anchors: o.anchors, log,
    save: (id, d) => db.doc(`people/${id}`).set(d, { merge: true }),
    drop: (id) => db.doc(`people/${id}`).delete(),
    moved: async (from, to) => { for (const d of (await db.collection('access').where('people', 'array-contains', from).get()).docs) await d.ref.update({ people: [...new Set((d.get('people') as string[]).map((x) => (x === from ? to : x)))] }); },
    upload: (path, jpg) => store.upload(path, jpg, 'image/jpeg'),
    remove: (path) => store.bucket().file(path).delete(),
  });
  // One thing at a time: a name typed while a clip is being filed must not land halfway.
  let turn: Promise<unknown> = Promise.resolve();
  const next = (what: string, f: () => Promise<unknown>) => { turn = turn.then(f).catch((e) => log(`people, ${what}: ${(e as Error).message}`)); };
  const look = async (e: EventDoc & { id: string }) => {
    if (book.knows(e.id)) return;
    const file = join(tmpdir(), `porch-people-${process.pid}-${e.id}.mp4`), seen: Seen[] = [], k = TILE / 112;
    try {
      writeFileSync(file, await store.download(e.clip!));
      for await (const f of frames(file, { fps: 2 })) {
        while (o.busy()) await new Promise((r) => setTimeout(r, 1000));
        for (const face of await engine.detect(f)) if (face.w >= MIN_W) seen.push({ v: await engine.embed(f, face), tile: warp(f, similarity(face.marks, TEMPLATE.map(([x, y]) => [(x * 0.7 + 17) * k, (y * 0.7 + 17) * k])), TILE) });
      }
    } finally { rmSync(file, { force: true, maxRetries: 5, retryDelay: 200 }); }
    await book.learn(e.id, e.at, seen);
  };
  db.collection('events').where('at', '>=', Date.now() - KEEP_DAYS * 86_400_000).orderBy('at').onSnapshot((s) => {
    for (const ch of s.docChanges()) { const e = { ...(ch.doc.data() as EventDoc), id: ch.doc.id }; if (ch.type !== 'removed' && e.status === 'ready' && e.clip && !book.knows(e.id)) next('a clip', () => look(e)); }
  }, (e) => log(`people can't be learned: ${e.message}`));
  db.collection('people').onSnapshot((s) => {
    for (const ch of s.docChanges()) {
      if (ch.type === 'removed') continue;
      const id = ch.doc.id, d = ch.doc.data();
      if (d.gone === true) next('removing', () => book.forget(id));
      else if (typeof d.name === 'string' && d.name) next('naming', () => book.name(id, d.name));
    }
  }, (e) => log(`names can't be heard: ${e.message}`));
  next('tidying', () => book.tidy());
  setInterval(() => next('tidying', () => book.tidy()), 12 * 3600_000);
  return book;
}
