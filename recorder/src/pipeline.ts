// Each ring/motion → event doc → push → 30 s clip (+ snapshot) → Storage. Events on a camera while its clip is
// still recording join that clip: motion then a ring becomes one "ring" event (and the ring still pushes).
// A visit heard about late (Ring unreachable, or the recorder off) gets a row and, with Ring's plan, Ring's own clip.
import { copyFileSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CameraEvent, CameraSource, EventKind } from './camera.ts';
import { type Device, type Store, type EventDoc, isAlreadyExists } from './store.ts';
import { type Pusher, wants } from './push.ts';
import type { Listen } from './listen.ts';
import { LEFT_CELLS, type NearDoor, lineOf } from './near-door.ts';
import { unusualness, LEARN_DAYS, DAY } from './unusual.ts';
import { faststart, runFfmpeg } from './ffmpeg.ts';
import { retry } from './ops.ts';
import { doorClip } from './own-clip.ts';
import { compare, inspect, keep } from './rehearsal.ts';
import { Stays } from './stay.ts';
import { HOLD_MS, NOBODY, type Who, quietList, verdict } from './quiet.ts';

export type Mode = 'home' | 'away' | 'disarmed';
export interface RecorderOptions {
  /** Hears a saved clip (sound labels; a transcript for rings). */
  listen?: Listen | null;
  /** Tells from a clip how close anyone came (phones with "Near the door" wait for it, unless the live video already told). */
  nearDoor?: (clip: string) => Promise<NearDoor>;
  /** Those phones are alerted anyway after this long without an answer (ms). */
  nearWaitMs?: number;
  /** How long an alert may wait to find out who it is. */
  holdMs?: number;
  /** Household mode (Ring's Modes): home = motion saved but silent; away = every alert; disarmed = motion ignored. */
  mode?: () => Mode;
  mergeAlertsMs?: number;
  /** How long to wait for the camera service's own clip, and how often to look (ms). */
  cloudWaitMs?: number; cloudPollMs?: number;
  /** For a visit that's already over: when to look for the camera service's clip (ms after the first look). */
  pastTries?: number[];
  /** Waits between retries of a failed Firestore write (ms). */
  retryDelays?: number[];
  /** Downloads a URL to a file (tests swap it). */
  fetchFile?: (url: string, file: string) => Promise<void>;
  packageCheckMs?: number;
  /** The door watcher needs the doorbell's video to let someone in: a recording waits, or hangs up, for that. */
  doorBusy?: () => boolean;
  /** How long the door watcher gets to say so once a visit starts (ms). */
  doorFirstMs?: number;
  /** Where the door watcher leaves its own video of such a visit, and how long to wait for it once it's done there (ms). */
  doorClips?: string; doorClipMs?: number;
  /** Asked once per visit Ring records: record it through Porch as well, to compare. */
  rehearse?: () => boolean;
  /** Delays (ms after the visit started) at which to fetch the camera service's analysis. */
  describeAt?: number[]; clipSeconds?: number; tmpDir: string; appUrl?: string; log?: (m: string) => void; now?: () => number;
  /** Called with the bytes each finished event added to Storage (the budget check runs off it). */
  onSaved?: (bytes: number) => void }

interface Active { id: string; kind: EventKind; endsAt: number; tags: Set<string>; done: Promise<void> }

export function eventId(at: number, camId: string): string {
  const d = new Date(at);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${p(d.getUTCMilliseconds(), 3)}-${camId}`;
}

/** Push, Ring's active-visits poll and its event list can all report one visit, seconds to a minute apart. It's the same
 * visit when Ring's id matches, or it's the same kind starting within this long of the other (their clocks differ by a
 * few seconds). Never by when it arrived: the event list shows a ring about a minute after the push. */
export const VISIT_SLACK_MS = 15_000;
export function sameVisit(a: { kind: EventKind; at: number; ringId?: string; ringIds?: string[] }, b: { kind: EventKind; at: number; ringId?: string }) {
  if (b.ringId && (a.ringId === b.ringId || !!a.ringIds?.includes(b.ringId))) return true;
  return a.kind === b.kind && Math.abs(a.at - b.at) <= VISIT_SLACK_MS;
}
/** sameVisit against a saved event, which may be a motion a ring joined (now kind 'ring', with ringAt). */
export function savedAs(h: EventDoc, e: { kind: EventKind; at: number; ringId?: string }) {
  const near = (t?: number) => t != null && Math.abs(t - e.at) <= VISIT_SLACK_MS;
  return sameVisit(h, e) || (e.kind === 'ring' && near(h.ringAt)) || (e.kind === 'motion' && h.kind === 'ring' && near(h.at));
}

/** What the live video showed: how close someone was, and when. */
export interface LiveNear { reach: number; seen: number; who?: Who; /** Someone's phone just came home: the door may be about to unlock. */ arriving?: boolean }
class NearVisit {
  reach = 0;
  private who: Who = NOBODY; private arriving = false; private unlocked = false;
  private asking = new Set<() => void>();
  private over = false; private all = false;
  private waiting: { line: number; tell: (near: boolean) => void }[] = [];
  constructor(readonly at: number) {}
  /** Whether anyone gets past `line`: as soon as it's seen, or once the visit is over. */
  crossed(line: number): Promise<boolean> {
    if (this.all || this.reach >= line) return Promise.resolve(true);
    return this.over ? Promise.resolve(false) : new Promise((tell) => this.waiting.push({ line, tell }));
  }
  saw(l: LiveNear) {
    if (l.who) this.who = { ids: [...new Set([...this.who.ids, ...l.who.ids])], opened: this.who.opened || l.who.opened };
    this.arriving ||= !!l.arriving;
    this.reach = Math.max(this.reach, l.reach); this.tell();
  }
  unlock() { this.unlocked = true; this.tell(); }
  /** Whether someone near the door is worth an alert on a phone that is quiet for these people. An answer that may still
   * come is waited for HOLD_MS at most; someone else turning up later in the visit does alert. */
  worth(quietFor: string[], holdMs: number): Promise<boolean> {
    return new Promise((yes) => {
      let held = false;
      const look = () => {
        const v = this.unlocked ? 'no' : this.arriving && !quietFor.length ? 'wait' : verdict(quietFor, this.who);
        if (v === 'quiet' && !this.over) return;
        if (v === 'wait' && !held && !this.over) return;
        this.asking.delete(look); clearTimeout(t); yes(v === 'alert' || v === 'wait');
      };
      const t = setTimeout(() => { held = true; look(); }, holdMs);
      t.unref?.();
      this.asking.add(look); look();
    });
  }
  /** Null: nothing could tell. */
  end(n: NearDoor | null) {
    if (this.over) return;
    this.over = true;
    if (!n || n.left >= LEFT_CELLS) this.all = true; else this.reach = Math.max(this.reach, n.reach);
    if (n?.opened) this.who = { ...this.who, opened: true };
    this.tell();
  }
  private tell() {
    this.waiting = this.waiting.filter((w) => {
      const near = this.all || this.reach >= w.line;
      if (near || this.over) w.tell(near);
      return !near && !this.over;
    });
    for (const look of [...this.asking]) look();
  }
}

/** A visit heard about this long after it started is over: it gets a row (Ring's clip with the plan) but no alert, and no
 * live recording of what is by now an empty porch. */
export const LATE_MS = 5 * 60_000;

const timeLabel = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const STOPPED_MID_CLIP = 'the recorder stopped before the clip finished';
/** Ring's recordings are fetched for missed visits from the last day only: after a long outage, re-encoding hundreds of
 * clips would tie the PC up for hours. */
const PAST_CLIPS_MS = 86_400_000;

export class Recorder {
  private active = new Map<string, Active>();
  private past: Promise<void> = Promise.resolve();
  private clipSeconds: number;
  private log: (m: string) => void;
  private now: () => number;
  constructor(private store: Store, private pusher: Pusher, private o: RecorderOptions) {
    this.clipSeconds = o.clipSeconds ?? 30;
    this.log = o.log ?? (() => {});
    this.now = o.now ?? Date.now;
    const gap = o.mergeAlertsMs ?? 120_000;
    this.stays = new Stays(gap); this.nearStays = new Stays(gap);
    mkdirSync(o.tmpDir, { recursive: true });
  }

  /** Adds rows for visits the camera logged between `since` (last heartbeat) and `until` (this start): "Not saved", or
   * Ring's own clip when the plan is on. */
  async backfill(cam: CameraSource, since: number, until: number): Promise<number> {
    if (!cam.pastEvents) return 0;
    let n = 0;
    const have = await this.store.eventsBetween(since - 90_000, until + 90_000);
    for (const e of await cam.pastEvents(since) as { kind: EventKind; at: number; ringId?: string }[]) {
      if (e.at <= since || e.at >= until) continue;
      // Already recorded (push time and Ring's start time differ by seconds) or already backfilled.
      if (have.some((h) => h.cameraId === cam.id && savedAs(h, e))) continue;
      const doc = await this.addPast(cam, e.kind, e.at, e.ringId);
      if (doc) { have.push(doc); n++; }
    }
    if (n) this.log(`backfill: ${n} visit(s) on ${cam.name} while the recorder was off`);
    return n;
  }

  /** Clips a previous run left at 'recording' (it stopped mid-clip: a shutdown, crash or power cut). Ring's own recording
   * replaces them when the plan is on; otherwise they're marked failed, with the reason. */
  async sweepStuck(cams: CameraSource[], before: number): Promise<number> {
    const stuck = (await this.store.eventsWithStatus('recording')).filter((e) => e.at < before);
    const failed = { status: 'failed' as const, error: STOPPED_MID_CLIP, endedAt: this.now() };
    for (const e of stuck) {
      const cam = cams.find((c) => c.id === e.cameraId);
      if (cam?.cloudRecording?.() && cam.cloudClip) this.queuePast(() => this.fetchPast(cam, e.id, e.kind, e.at, failed));
      else await this.store.updateEvent(e.id, failed).catch((err) => this.log(`could not close ${e.id}: ${(err as Error).message}`));
    }
    if (stuck.length) this.log(`${stuck.length} clip(s) left unfinished by the last run`);
    return stuck.length;
  }

  /** A row for a visit that's already over. With Ring's plan on, Ring's recording is fetched in the background, one at a
   * time (visits from the last day); until then, or if Ring has none, it shows as not saved. Null when it already has a row. */
  private async addPast(cam: CameraSource, kind: EventKind, at: number, ringId?: string): Promise<EventDoc | null> {
    const id = eventId(at, cam.id);
    const doc: EventDoc = { kind, at, camera: cam.name, cameraId: cam.id, status: 'missed', tags: [], ...(ringId ? { ringId } : {}) };
    if (!(await this.create(id, doc))) return null;
    this.enrich(cam, id, kind, at);
    if (cam.cloudRecording?.() && cam.cloudClip && this.now() - at < PAST_CLIPS_MS) this.queuePast(() => this.fetchPast(cam, id, kind, at, null));
    return doc;
  }

  private queuePast(job: () => Promise<void>) {
    this.fetching++;
    this.past = this.past.then(job).catch((err) => this.log(`fetching a past clip failed: ${(err as Error).message}`)).finally(() => { this.fetching--; });
  }

  /** Downloads Ring's recording of a finished visit. `fail` is written when there isn't one (null: leave the row as is). */
  private async fetchPast(cam: CameraSource, id: string, kind: EventKind, at: number, fail: Partial<EventDoc> | null) {
    const dir = join(this.o.tmpDir, id);
    mkdirSync(dir, { recursive: true });
    const raw = join(dir, 'raw.mp4');
    try {
      let c: { url: string; durationS: number } | null = null;
      // A visit that ended a while ago is either saved at Ring by now or never will be: one look. A recent one gets three.
      for (const wait of this.o.pastTries ?? (this.now() - at > 10 * 60_000 ? [0] : [0, 20_000, 60_000])) {
        if (wait) await sleep(wait);
        c = await cam.cloudClip!(kind, at).catch(() => null);
        if (c) break;
      }
      if (!c) {
        if (fail) await this.store.updateEvent(id, fail);
        this.log(`no Ring recording of ${id}`);
        return;
      }
      let link: typeof c | null = c;   // each retry asks Ring for a fresh link
      await retry(async () => {
        link ??= await cam.cloudClip!(kind, at).catch(() => null) ?? c!;
        const { url } = link;
        link = null;
        await this.download(url, raw);
      }, { delays: this.o.retryDelays ?? [5000, 30_000, 120_000] });
      await this.saveClip(cam, id, () => kind, raw, dir, { durationS: c.durationS, source: 'ring', snapshot: null, bytes: 0, at, live: false });
    } catch (err) {
      if (fail) await this.store.updateEvent(id, fail).catch(() => {});
      this.log(`Ring's recording of ${id} failed: ${(err as Error).message}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Creates the event doc, retrying a passing failure. False when it already exists (the same visit, reported twice). */
  private async create(id: string, doc: EventDoc): Promise<boolean> {
    let tries = 0;
    try {
      await retry(() => { tries++; return this.store.createEvent(id, doc); }, { delays: this.o.retryDelays ?? [1000, 4000], stop: isAlreadyExists });
      return true;
    } catch (err) {
      if (isAlreadyExists(err)) return tries > 1;   // a retry found it: the first attempt landed after all
      throw err;
    }
  }

  /** Copies the camera service's analysis (labels, names, description) onto the event once it's ready. A failed
   * Firestore read or write is logged and the next attempt still runs. */
  enrich(cam: CameraSource, id: string, kind: EventKind, at: number) {
    if (!cam.describe) return;
    const delays = this.o.describeAt ?? [45_000, 90_000, 180_000, 360_000];
    let i = 0;
    /** True when there's nothing more to wait for. */
    const step = async (): Promise<boolean> => {
      const d = await cam.describe!(kind, at).catch(() => null);
      if (!d || !(d.description || d.names.length || d.tags.length)) return false;
      const ev = await this.store.getEvent(id);
      if (!ev) return true;
      const tags = [...new Set([...(ev.tags ?? []), ...d.tags])];
      await this.store.addTags(id, d.tags, { names: d.names, description: d.description });
      if (kind === 'motion' && tags.includes('person') && !(ev.tags ?? []).includes('person') && ev.status !== 'missed' && this.now() - at < 15 * 60_000)
        this.pushPerson(id, cam.name, at, d.names.length ? `${d.names.join(' & ')} at the door` : d.description);
      if (tags.includes('package') && !(ev.tags ?? []).includes('package') && ev.status !== 'missed') void this.packageArrived(cam, id, at, d.description);
      return !!d.description || i >= delays.length - 1;   // labels can come before the sentence: keep trying for it
    };
    const attempt = async () => {
      try { if (await step()) return; }
      catch (err) { this.log(`labels for ${id} failed: ${(err as Error).message}`); }
      if (++i < delays.length) setTimeout(attempt, Math.max(0, at + delays[i] - this.now())).unref?.();
    };
    setTimeout(attempt, Math.max(0, at + delays[0] - this.now())).unref?.();
  }

  /** Per camera, the visit whose parcel nobody has come for yet. */
  private outThere = new Map<string, string>();
  /** "Package delivered", then "still at the door" after `packageCheckMs` unless the door opened or a person was there since. */
  private async packageArrived(cam: CameraSource, id: string, at: number, description: string | null) {
    const url = `${this.o.appUrl ?? ''}?e=${id}`;
    this.outThere.set(cam.id, id);
    await this.pusher.notify({ kind: 'package', title: 'Package delivered', body: description ?? `At ${cam.name}, ${clockOf(at)}`, url, tag: `pkg-${id}` })
      .catch((e) => this.log(`package push failed: ${e.message}`));
    setTimeout(async () => {
      if (this.outThere.get(cam.id) !== id) return;
      this.outThere.delete(cam.id);
      // The clips say when the door opened. Without them, anyone seen since may have taken it in.
      const since = this.o.nearDoor ? [] : await this.store.eventsBetween(at + 60_000, this.now()).catch(() => null);
      if (!since || since.some((e) => e.cameraId === cam.id && (e.tags ?? []).includes('person'))) return;
      await this.pusher.notify({ kind: 'package', title: 'Package still at the door?', body: `Delivered ${clockOf(at)} and the door hasn't opened since.`, url, tag: `pkg-${id}` })
        .catch(() => {});
    }, this.o.packageCheckMs ?? 2 * 3600_000).unref?.();
  }

  attach(cam: CameraSource) {
    cam.onEvent((e) => { this.handle(cam, e).catch((err) => this.log(`event on ${cam.name} failed: ${(err as Error).stack}`)); });
  }

  /** A visit is being recorded or a clip fetched. */
  get busy() { return this.active.size > 0 || this.fetching > 0; }
  private fetching = 0;

  /** Resolves when every running clip and past-clip fetch has finished (tests, shutdown). */
  async idle() { await Promise.all([...this.active.values()].map((a) => a.done)); await this.past; }

  async handle(cam: CameraSource, e: CameraEvent): Promise<void> {
    const late = this.now() - e.at > LATE_MS;
    const cur = this.active.get(cam.id);
    if (!late && cur && this.now() < cur.endsAt) return this.merge(cam, cur, e);

    const mode = this.o.mode?.() ?? 'away';
    if (e.kind === 'motion' && mode === 'disarmed') { this.log(`motion on ${cam.name} ignored (mode: off)`); return; }
    if (e.via === 'history' || late) {
      // Ring's event list repeats what a faster route, a backfill or an earlier run of the recorder already saved.
      const have = await this.store.eventsBetween(e.at - 120_000, e.at + 120_000).catch(() => null);
      if (have?.some((h) => h.cameraId === cam.id && savedAs(h, e))) { this.log(`${e.kind} on ${cam.name} via ${e.via}: already saved`); return; }
    }
    if (late) {
      const doc = await this.addPast(cam, e.kind, e.at, e.ringId);
      this.log(`${e.kind} on ${cam.name} heard ${Math.round((this.now() - e.at) / 60_000)} min late${e.via ? ` via ${e.via}` : ''}: ${doc ? 'saved without an alert' : 'already saved'}`);
      return;
    }
    const id = eventId(e.at, cam.id);
    const tags = new Set<string>(e.person ? ['person'] : []);
    const doc: EventDoc = { kind: e.kind, at: e.at, camera: cam.name, cameraId: cam.id, status: 'recording', tags: [...tags], ...(e.ringId ? { ringId: e.ringId } : {}) };
    if (!(await this.create(id, doc))) { this.log(`${e.kind} on ${cam.name}: event ${id} already exists`); return; }
    this.enrich(cam, id, e.kind, e.at);
    this.log(`${e.kind} on ${cam.name}: event ${id}${e.via ? ` via ${e.via}, ${((Date.now() - e.at) / 1000).toFixed(0)} s after it started` : ""}`);
    const a: Active = { id, kind: e.kind, endsAt: this.now() + this.clipSeconds * 1000, tags, done: Promise.resolve() };
    this.active.set(cam.id, a);
    this.expectNear(id, e.at);
    a.done = this.capture(cam, e, a).finally(() => { this.near.get(id)?.end(null); if (this.active.get(cam.id) === a) this.active.delete(cam.id); });
    await this.push(e.kind, id, cam.name, e.at, !!e.person);
  }

  private async merge(cam: CameraSource, a: Active, e: CameraEvent) {
    const patch: Record<string, unknown> = {};
    if (e.kind === 'ring' && a.kind === 'motion') { a.kind = 'ring'; patch.kind = 'ring'; patch.ringAt = e.at; }
    if (e.person && !a.tags.has('person')) { a.tags.add('person'); patch.tags = [...a.tags]; }
    if (Object.keys(patch).length) await this.store.updateEvent(a.id, patch);
    this.log(`${e.kind} on ${cam.name} joined event ${a.id}`);
    if (patch.kind === 'ring') await this.push('ring', a.id, cam.name, e.at);
  }

  /** Per visit: how close anyone came, first from the live video while it lasts, then from the clip. When nothing can
   * tell (no clip, or it took too long) every phone is alerted, so a problem costs an extra alert, never a missed one. */
  private near = new Map<string, NearVisit>();
  private live: LiveNear[] = [];
  private expectNear(id: string, at: number) {
    const v = new NearVisit(at);
    for (const [k, old] of this.near) if (this.now() - old.at > 30 * 60_000) this.near.delete(k);
    setTimeout(() => v.end(null), this.o.nearWaitMs ?? 180_000).unref?.();
    this.near.set(id, v);
    // The door watcher can hear of a visit first.
    for (const l of this.live) if (this.visitAt(l.seen) === v) v.saw(l);
    if (this.unlockNear(at)) v.unlock();
  }
  private visitAt(seen: number) {
    let best: NearVisit | null = null;
    for (const v of this.near.values()) if (seen >= v.at && seen - v.at < 3 * 60_000 && (!best || v.at > best.at)) best = v;
    return best;
  }
  /** The door watcher's live video shows someone this close, now. */
  sawNear(l: LiveNear) {
    this.live = [...this.live.filter((x) => l.seen - x.seen < 60_000), l];
    this.visitAt(l.seen)?.saw(l);
  }
  /** The door was unlocked from Porch, by face or with the button: that alert is the only one this arrival needs. */
  private unlockedAt = 0;
  unlocked(at: number) { this.unlockedAt = at; for (const v of this.near.values()) if (this.unlockNear(v.at)) v.unlock(); }
  private unlockNear(at: number) { return this.unlockedAt > at - 60_000 && this.unlockedAt - at < 3 * 60_000; }
  private async judgeNear(cam: CameraSource, id: string, at: number, clip: string) {
    if (!this.o.nearDoor) return;
    try {
      const n = await this.o.nearDoor(clip);
      this.log(`near the door ${id}: reach ${n.reach.toFixed(2)}${n.left ? `, left behind ${n.left}` : ''}${this.near.get(id)?.reach ? `; live said ${this.near.get(id)!.reach.toFixed(2)}` : ''}`);
      this.near.get(id)?.end(n);
      // Only one that was announced can be missed.
      const waited = (n.opened || n.parcel === 'taken') && this.outThere.delete(cam.id);
      // Without Ring's plan nothing else says it was a person: someone standing up and moving is one.
      if (n.reach > 0 && cam.cloudRecording?.() === false) {
        const ev = await this.store.getEvent(id);
        if (ev && !(ev.tags ?? []).includes('person')) { await this.store.addTags(id, ['person']); if (ev.kind === 'motion') this.pushPerson(id, cam.name, at, null); }
      }
      if (n.parcel) this.log(`parcel ${n.parcel} ${id}`);
      if (n.parcel === 'left' || (n.parcel && waited)) { await this.parcel(cam, id, at, n.parcel); }
    } catch (err) { this.log(`near the door ${id}: can't tell: ${(err as Error).message}`); this.near.get(id)?.end(null); }
  }
  /** Seen on the floor by the mat. Ring's own label for the same visit then adds nothing. */
  private async parcel(cam: CameraSource, id: string, at: number, what: 'left' | 'taken') {
    try {
      if (what === 'taken') {
        await this.pusher.notify({ kind: 'package', title: 'Package picked up', body: `${cam.name} · ${timeLabel(at)} · the door stayed shut`, url: `${this.o.appUrl ?? ''}?e=${id}`, tag: `pkg-${id}` });
        return;
      }
      const ev = await this.store.getEvent(id);
      if ((ev?.tags ?? []).includes('package')) return;
      await this.store.addTags(id, ['package']);
      await this.packageArrived(cam, id, at, ev?.description ?? null);
    } catch (err) { this.log(`parcel alert for ${id} failed: ${(err as Error).message}`); }
  }
  /** Each phone has its own line and people it is quiet for, so phones that agree on both are alerted together, each as
   * soon as the line is crossed by someone else. */
  private async eachLine(audience: 'near' | 'nearPerson', id: string, send: (only: (d: Device) => boolean, group: string) => Promise<unknown>) {
    const keyOf = (d: Device) => `${lineOf(d)} ${quietList(d).join()}`, v = this.near.get(id);
    const groups = new Map((await this.store.devices()).filter((d) => wants(d, audience)).map((d) => [keyOf(d), { line: lineOf(d), quiet: quietList(d) }]));
    await Promise.all([...groups].map(async ([key, g]) => {
      if (!await (v?.crossed(g.line) ?? true)) return;
      if (await (v?.worth(g.quiet, this.o.holdMs ?? HOLD_MS) ?? true)) await send((d) => keyOf(d) === key, key);
      else this.log(`near ${id}: no alert, ${this.unlockNear(v!.at) ? 'the door unlocked for them' : 'only people this phone is quiet for'}`);
    }));
  }
  /** The motion alert for "Near the door" phones. They hear nothing of passers-by, so only a ring or an alert they
   * did get within 2 min counts as the same visit. */
  private nearStays: Stays;
  private alertNear(id: string, camera: string, at: number, unusual: boolean) {
    this.eachLine('near', id, async (only, group) => {
      if (this.rung.has(id)) return;
      if (this.nearStays.same(at, `${camera} ${group}`, camera)) { this.log(`push near ${id}: merged with an earlier alert`); return; }
      const n = await this.pusher.notify({ kind: 'motion', title: unusual ? 'Unusual activity at the door' : 'Someone at the door', body: `${camera} · ${timeLabel(at)}${unusual ? ' · rare at this hour' : ''}`, tag: id,
        url: `${this.o.appUrl ?? '/porch/'}?e=${id}` }, 'near', () => this.rung.has(id), only);
      if (n) this.log(`push near ${id}: ${n} device(s), ${Math.round((this.now() - at) / 1000)} s after it started`);
    }).catch((err) => this.log(`near push failed: ${(err as Error).message}`));
  }

  private stays: Stays;
  /** Visit start times for the last 28 days: loaded once, then appended (one query, not one per visit). */
  private history: Promise<number[]> | null = null;
  private seen(at: number) {
    this.history ??= this.store.eventsBetween(this.now() - LEARN_DAYS * DAY, this.now()).then((es) => es.map((e) => e.at), () => []);
    return this.history.then((h) => { const u = unusualness(at, h, this.now()); if (!h.includes(at)) h.push(at); return u; });
  }
  private personPushed = new Set<string>();
  /** Single-event alerts: a motion within 2 min of the last one at this door is the same visit, so it stays quiet.
   * "People only" phones get motion only once a person is seen (now, or later from the camera service's labels).
   * A visit that's rare for this time of day says so, but goes to the same phones: Home mode and "Only people" still
   * hold for unusual motion, and an unusual ring alerts like any ring. */
  private async push(kind: EventKind, id: string, camera: string, at: number, person = false) {
    // One visit's alerts share a slot on the phone, so a motion alert landing after its ring would replace "Someone
    // rang". They go in order; a ring waits 2 s at most for a slow motion alert, which is then dropped.
    const before = this.alerting;
    const mine = Promise.race([before, sleep(2000)]).then(() => { if (kind === 'ring') this.rung.add(id); return this.alert(kind, id, camera, at, person); });
    this.alerting = mine.catch(() => {});
    return mine;
  }
  private alerting: Promise<unknown> = Promise.resolve();
  private rung = new Set<string>();
  private async alert(kind: EventKind, id: string, camera: string, at: number, person: boolean) {
    const u = await this.seen(at);
    if (u.unusual) await this.store.updateEvent(id, { unusual: true }).catch(() => {});
    const odd = u.unusual ? `, unusual: ${(u.rate * 14).toFixed(2)} visits per 2 weeks at this hour` : '';
    if (kind === 'motion' && (this.o.mode?.() ?? 'away') === 'home') { this.log(`push motion ${id}: quiet (mode: home${odd})`); return; }
    if (kind === 'ring') this.nearStays.told(camera, at);
    else this.alertNear(id, camera, at, u.unusual);
    if (kind === 'motion' && this.unlockNear(at)) { this.log(`push motion ${id}: quiet, the door unlocked for them`); return; }
    if (kind === 'ring') this.stays.told(camera, this.now());
    else if (this.stays.same(this.now(), camera)) { this.log(`push motion ${id}: merged with an earlier alert`); return; }
    if (kind === 'motion' && person) this.pushPerson(id, camera, at, null);
    const title = kind === 'ring' ? (u.unusual ? 'Someone rang — unusual for this time' : 'Someone rang') : (u.unusual ? 'Unusual activity at the door' : 'Motion at the door');
    // A ring alert opens Live, already connecting, so you can answer with Talk.
    const n = await this.pusher.notify({ kind: u.unusual ? 'unusual' : kind, title, body: `${camera} · ${timeLabel(at)}${u.unusual ? ' · rare at this hour' : ''}`, tag: id,
      url: `${this.o.appUrl ?? '/porch/'}?e=${id}${kind === 'ring' ? '&live=1' : ''}` }, kind, () => kind === 'motion' && this.rung.has(id))
      .catch((err) => { this.log(`push failed: ${(err as Error).message}`); return 0; });
    this.log(`push ${kind} ${id}: ${n} device(s)${odd}`);
  }

  private pushPerson(id: string, camera: string, at: number, text: string | null) {
    if (this.personPushed.has(id) || this.unlockNear(at) || (this.o.mode?.() ?? 'away') !== 'away') return;
    this.personPushed.add(id);
    const p = { kind: 'person' as const, title: 'Person at the door', body: text ?? `${camera} · ${timeLabel(at)}`, tag: id, url: `${this.o.appUrl ?? '/porch/'}?e=${id}` };
    const failed = (err: Error) => this.log(`person push failed: ${err.message}`);
    this.pusher.notify(p).catch(failed);
    this.eachLine('nearPerson', id, (only) => this.pusher.notify(p, 'nearPerson', () => this.rung.has(id), only)).catch(failed);
  }

  /** Sound labels for the visit; a transcript if it was a ring; "Someone knocked" if a live motion turns out to be a knock. */
  private async hear(cam: CameraSource, id: string, kind: EventKind, clip: string, at: number, live: boolean) {
    if (!this.o.listen) return;
    const t = this.now();
    const h = await this.o.listen(clip, kind === 'ring').catch((err) => { this.log(`listening to ${id} failed: ${(err as Error).message}`); return null; });
    if (!h) return;
    await this.store.addTags(id, h.tags, h.transcript ? { transcript: h.transcript } : {});
    this.log(`heard ${id}: ${h.tags.join(', ') || 'nothing notable'}${h.transcript ? `, ${h.transcript.split(' ').length} words` : ''} (${((this.now() - t) / 1000).toFixed(1)} s)`);
    if (live && h.tags.includes('knock') && kind === 'motion')
      await this.pusher.notify({ kind: 'knock', title: 'Someone knocked', body: `${cam.name} · ${timeLabel(at)}`, tag: id, url: `${this.o.appUrl ?? '/porch/'}?e=${id}&live=1` })
        .then((n) => this.log(`push knock ${id}: ${n} device(s)`), (err) => this.log(`knock push failed: ${(err as Error).message}`));
  }

  /** Downloads Ring's clip; a failure is logged with its cause ("fetch failed" alone says nothing). */
  private async download(url: string, file: string) {
    try { await (this.o.fetchFile ?? downloadTo)(url, file); }
    catch (err) {
      const cause = (err as Error).cause as Error | undefined;
      this.log(`downloading Ring's clip failed: ${(err as Error).message}${cause ? ` (${cause.message})` : ''}`);
      throw err;
    }
  }

  /** Polls for the camera service's own clip of this visit and downloads it. Returns its length in seconds. */
  private async waitCloud(cam: CameraSource, e: CameraEvent, kind: EventKind, file: string): Promise<number> {
    const from = this.now(), until = from + (this.o.cloudWaitMs ?? 10 * 60_000);
    // Often at first: an alert may be waiting for it.
    const pause = () => sleep(this.o.cloudPollMs ?? (this.now() - from < 2 * 60_000 ? 4_000 : 15_000));
    for (;;) {
      const c = await cam.cloudClip!(kind, e.at).catch(() => null);
      if (c) {
        // The clip exists, so a failed download is worth another go, with a fresh link, until time is up.
        try { await this.download(c.url, file); return c.durationS; }
        catch (err) { if (this.now() > until) throw err; }
        await pause();
        continue;
      }
      if (!cam.cloudRecording!()) throw new Error("Ring's plan has ended, so Ring didn't record this one");
      if (this.now() > until) throw new Error("Ring didn't save this one");
      await pause();
    }
  }

  /** Records through Porch without ever holding up the door unlock. Says how that went. */
  private async ownRecording(cam: CameraSource, at: number, file: string): Promise<string> {
    const busy = this.o.doorBusy ?? (() => false), from = this.now();
    if (this.o.doorBusy) await sleep(this.o.doorFirstMs ?? 1500);
    let hungUp = busy();
    const late = (began: number) => `called ${((began - at) / 1000).toFixed(1)} s after the start`;
    let note = 'never started';
    const record = async () => { const began = this.now(); await cam.record(file, this.clipSeconds, () => (hungUp ||= busy())); note = late(began); };
    if (!hungUp) await record();
    if (!hungUp) return note;
    // The door watcher saves what it sees, which has the person coming in; its file appears when that call ends or is full.
    const take = () => { const f = this.o.doorClips ? doorClip(this.o.doorClips, at) : null; if (f) { copyFileSync(f, file); rmSync(f, { force: true }); } return !!f; };
    while (busy() && this.now() - from < 3 * 60_000) await sleep(200);
    for (const end = this.now() + (this.o.doorClipMs ?? 6000); ;) {
      if (take()) return 'saved by the door unlock';
      if (this.now() >= end) break;
      await sleep(200);
    }
    if (note !== 'never started') return `${note}, gave way to the door unlock`;
    if (busy()) return 'never started, the door unlock had the video';
    hungUp = false;
    await record();
    return hungUp ? `${note}, gave way to the door unlock` : note;
  }
  /** Beside Ring's recording of the same visit, which stays the one people see. */
  private rehearse(cam: CameraSource, id: string, at: number, ring: Promise<string | null>) {
    const dir = join(this.o.tmpDir, 'rehearsal', id), file = join(dir, 'porch.mp4');
    mkdirSync(dir, { recursive: true });
    this.fetching++;
    const own = this.ownRecording(cam, at, file).then((note) => ({ file, note }), (err: Error) => ({ file, note: `failed: ${err.message}` }));
    void compare(dir, ring, own).then((r) => this.log(`rehearsal ${id}: ${r}`), (err) => this.log(`rehearsal ${id} failed: ${(err as Error).message}`))
      .finally(() => { this.fetching--; });
  }

  private async capture(cam: CameraSource, e: CameraEvent, a: Active) {
    const dir = join(this.o.tmpDir, a.id);
    mkdirSync(dir, { recursive: true });
    const raw = join(dir, 'raw.mp4');
    try {
      // With Ring's plan/trial active, Ring records the whole visit with pre-roll: fetch that instead of streaming
      // our own (no extra battery, no late start). Otherwise the stream starts first: every second it waits is lost.
      const cloud = !!cam.cloudRecording?.() && !!cam.cloudClip;
      let cloudDur: number | null = null;   // when it isn't the usual length
      const rec = cloud
        ? this.waitCloud(cam, e, a.kind, raw).then((d) => { cloudDur = d; return null; }, (err: Error) => err)
        : this.ownRecording(cam, e.at, raw).then(async (note) => {
            this.log(`recording ${a.id}: ${note}`);
            if (/door unlock/.test(note) && existsSync(raw)) cloudDur = Math.round((await inspect(raw)).seconds);
            return existsSync(raw) ? null : new Error(note);
          }, (err: Error) => err);
      if (cloud && this.o.rehearse?.()) this.rehearse(cam, a.id, e.at, rec.then((err) => (err || !existsSync(raw) ? null : keep(raw, join(this.o.tmpDir, 'rehearsal', a.id)))));
      const snap = await cam.snapshot(e).catch(() => null);
      let snapshot: string | null = null, bytes = 0;
      if (snap && snap.length) bytes += snap.length;
      if (snap && snap.length) snapshot = await this.store.upload(`events/${a.id}/snapshot.jpg`, snap, 'image/jpeg');
      if (snapshot) await this.store.updateEvent(a.id, { snapshot });
      const recErr = await rec;
      if (recErr || !existsSync(raw) || statSync(raw).size === 0) {
        await this.write(a.id, { status: 'failed', error: recErr?.message ?? 'no video came back', endedAt: this.now(), bytes });
        this.o.onSaved?.(bytes);
        this.log(`clip ${a.id} failed: ${recErr?.message ?? 'empty file'}`);
        return;
      }
      await this.saveClip(cam, a.id, () => a.kind, raw, dir, { durationS: cloudDur ?? this.clipSeconds, source: cloud ? 'ring' : 'porch', snapshot, bytes, at: e.at, live: true });
    } catch (err) {
      await this.store.updateEvent(a.id, { status: 'failed', error: (err as Error).message, endedAt: this.now() }).catch(() => {});
      this.log(`clip ${a.id} failed: ${(err as Error).message}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** A finished event's last write, retried through a network blip so the row doesn't stay 'recording'. */
  private write(id: string, patch: Record<string, unknown>) {
    return retry(() => this.store.updateEvent(id, patch), { delays: this.o.retryDelays ?? [2000, 10_000, 30_000] });
  }

  /** raw.mp4 → a phone-friendly clip in Storage, a snapshot from it if there's none yet, the row marked ready, then heard. */
  private async saveClip(cam: CameraSource, id: string, kind: () => EventKind, raw: string, dir: string,
    o: { durationS: number; source: 'ring' | 'porch'; snapshot: string | null; bytes: number; at: number; live: boolean }) {
    const clip = join(dir, 'clip.mp4'), frame = join(dir, 'frame.jpg');
    await Promise.all([faststart(raw, clip), o.live ? this.judgeNear(cam, id, o.at, raw) : null]);
    const patch: Record<string, unknown> = { status: 'ready', durationS: o.durationS, endedAt: this.now(), source: o.source };
    patch.clip = await this.store.upload(`events/${id}/clip.mp4`, clip, 'video/mp4');
    let bytes = o.bytes + statSync(clip).size;
    if (!o.snapshot) {   // battery doorbells often refuse a snapshot mid-stream: take one from the clip instead
      await runFfmpeg(['-ss', '1', '-i', clip, '-frames:v', '1', '-q:v', '4', frame]).catch(() => {});
      if (existsSync(frame)) { patch.snapshot = await this.store.upload(`events/${id}/snapshot.jpg`, frame, 'image/jpeg'); bytes += statSync(frame).size; }
    }
    patch.bytes = bytes;
    await this.write(id, patch);
    this.o.onSaved?.(bytes);
    this.log(`clip ${id} saved (${(bytes / 1e6).toFixed(1)} MB${o.live ? '' : ", Ring's recording"})`);
    // Listening is extra: a failure here never turns a saved clip into a failed one.
    await this.hear(cam, id, kind(), clip, o.at, o.live).catch((err) => this.log(`saving what was heard on ${id} failed: ${(err as Error).message}`));
  }
}

export const clockOf = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

async function downloadTo(url: string, file: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download ${r.status}`);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}
