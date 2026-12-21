// Each ring/motion → event doc → push → 30 s clip (+ snapshot) → Storage. Events on a camera while its clip is
// still recording join that clip: motion then a ring becomes one "ring" event (and the ring still pushes).
import { mkdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CameraEvent, CameraSource } from './camera.ts';
import type { Store, EventDoc } from './store.ts';
import type { Pusher } from './push.ts';
import type { Listen } from './listen.ts';
import { unusualness, LEARN_DAYS, DAY } from './unusual.ts';
import { faststart, runFfmpeg } from './ffmpeg.ts';

export type Mode = 'home' | 'away' | 'disarmed';
export interface RecorderOptions {
  /** Hears a saved clip (sound labels; a transcript for rings). */
  listen?: Listen | null;
  /** Household mode (Ring's Modes): home = motion saved but silent; away = every alert; disarmed = motion ignored. */
  mode?: () => Mode;
  mergeAlertsMs?: number;
  /** How long to wait for the camera service's own clip, and how often to look (ms). */
  cloudWaitMs?: number; cloudPollMs?: number;
  /** Downloads a URL to a file (tests swap it). */
  fetchFile?: (url: string, file: string) => Promise<void>;
  packageCheckMs?: number;
  /** Delays (ms after the visit started) at which to fetch the camera service's analysis. */
  describeAt?: number[]; clipSeconds?: number; tmpDir: string; appUrl?: string; log?: (m: string) => void; now?: () => number;
  /** Called with the bytes each finished event added to Storage (the budget check runs off it). */
  onSaved?: (bytes: number) => void }

interface Active { id: string; kind: 'ring' | 'motion'; endsAt: number; tags: Set<string>; done: Promise<void> }

export function eventId(at: number, camId: string): string {
  const d = new Date(at);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${p(d.getUTCMilliseconds(), 3)}-${camId}`;
}

const timeLabel = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export class Recorder {
  private active = new Map<string, Active>();
  private clipSeconds: number;
  private log: (m: string) => void;
  private now: () => number;
  constructor(private store: Store, private pusher: Pusher, private o: RecorderOptions) {
    this.clipSeconds = o.clipSeconds ?? 30;
    this.log = o.log ?? (() => {});
    this.now = o.now ?? Date.now;
    mkdirSync(o.tmpDir, { recursive: true });
  }

  /** Adds "Not saved" rows for visits the camera logged between `since` (last heartbeat) and `until` (this start). */
  async backfill(cam: CameraSource, since: number, until: number): Promise<number> {
    if (!cam.pastEvents) return 0;
    let n = 0;
    const have = await this.store.eventsBetween(since - 90_000, until + 90_000);
    for (const e of await cam.pastEvents(since)) {
      if (e.at <= since || e.at >= until) continue;
      // Already recorded (push time and Ring's start time differ by seconds) or already backfilled.
      if (have.some((h) => h.cameraId === cam.id && h.kind === e.kind && Math.abs(h.at - e.at) < 90_000)) continue;
      const id = eventId(e.at, cam.id);
      const doc = { kind: e.kind, at: e.at, camera: cam.name, cameraId: cam.id, status: 'missed' as const, tags: [] };
      await this.store.createEvent(id, doc);
      have.push(doc);
      this.enrich(cam, id, e.kind, e.at);
      n++;
    }
    if (n) this.log(`backfill: ${n} visit(s) on ${cam.name} while the recorder was off`);
    return n;
  }

  /** Copies the camera service's analysis (labels, names, description) onto the event once it's ready. */
  enrich(cam: CameraSource, id: string, kind: 'ring' | 'motion', at: number) {
    if (!cam.describe) return;
    const delays = this.o.describeAt ?? [45_000, 90_000, 180_000, 360_000];
    let i = 0;
    const attempt = async () => {
      const d = await cam.describe!(kind, at).catch(() => null);
      if (d && (d.description || d.names.length || d.tags.length)) {
        const ev = await this.store.getEvent(id);
        if (!ev) return;
        const tags = [...new Set([...(ev.tags ?? []), ...d.tags])];
        await this.store.addTags(id, d.tags, { names: d.names, description: d.description });
        if (kind === 'motion' && tags.includes('person') && !(ev.tags ?? []).includes('person') && ev.status !== 'missed' && this.now() - at < 15 * 60_000)
          this.pushPerson(id, cam.name, at, d.names.length ? `${d.names.join(' & ')} at the door` : d.description);
        if (tags.includes('package') && !(ev.tags ?? []).includes('package') && ev.status !== 'missed') this.packageArrived(cam, id, at, d.description);
        if (d.description || i >= delays.length - 1) return;   // labels can come before the sentence: keep trying for it
      }
      if (++i < delays.length) setTimeout(attempt, Math.max(0, at + delays[i] - this.now())).unref?.();
    };
    setTimeout(attempt, Math.max(0, at + delays[0] - this.now())).unref?.();
  }

  /** "Package delivered", then "still at the door" after `packageCheckMs` unless a person was at the door since. */
  private packageArrived(cam: CameraSource, id: string, at: number, description: string | null) {
    const url = `${this.o.appUrl ?? ''}?e=${id}`;
    this.pusher.notify({ kind: 'package', title: 'Package delivered', body: description ?? `At ${cam.name}, ${clockOf(at)}`, url, tag: `pkg-${id}` })
      .catch((e) => this.log(`package push failed: ${e.message}`));
    setTimeout(async () => {
      const since = await this.store.eventsBetween(at + 60_000, this.now()).catch(() => null);
      if (!since || since.some((e) => e.cameraId === cam.id && (e.tags ?? []).includes('person'))) return;
      await this.pusher.notify({ kind: 'package', title: 'Package still at the door?', body: `Delivered ${clockOf(at)} and nobody's been to the door since.`, url, tag: `pkg-${id}` })
        .catch(() => {});
    }, this.o.packageCheckMs ?? 2 * 3600_000).unref?.();
  }

  attach(cam: CameraSource) {
    cam.onEvent((e) => { this.handle(cam, e).catch((err) => this.log(`event on ${cam.name} failed: ${(err as Error).stack}`)); });
  }

  /** Resolves when every running clip has finished (tests, shutdown). */
  async idle() { await Promise.all([...this.active.values()].map((a) => a.done)); }

  async handle(cam: CameraSource, e: CameraEvent): Promise<void> {
    const cur = this.active.get(cam.id);
    if (cur && this.now() < cur.endsAt) return this.merge(cam, cur, e);

    const mode = this.o.mode?.() ?? 'away';
    if (e.kind === 'motion' && mode === 'disarmed') { this.log(`motion on ${cam.name} ignored (mode: off)`); return; }
    const id = eventId(e.at, cam.id);
    const tags = new Set<string>(e.person ? ['person'] : []);
    const doc: EventDoc = { kind: e.kind, at: e.at, camera: cam.name, cameraId: cam.id, status: 'recording', tags: [...tags] };
    await this.store.createEvent(id, doc);
    this.enrich(cam, id, e.kind, e.at);
    this.log(`${e.kind} on ${cam.name}: event ${id}${e.via ? ` via ${e.via}, ${((Date.now() - e.at) / 1000).toFixed(0)} s after it started` : ""}`);
    const a: Active = { id, kind: e.kind, endsAt: this.now() + this.clipSeconds * 1000, tags, done: Promise.resolve() };
    this.active.set(cam.id, a);
    a.done = this.capture(cam, e, a).finally(() => { if (this.active.get(cam.id) === a) this.active.delete(cam.id); });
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

  private lastPush = new Map<string, number>();
  /** Visit start times for the last 28 days: loaded once, then appended (one query, not one per visit). */
  private history: Promise<number[]> | null = null;
  private seen(at: number) {
    this.history ??= this.store.eventsBetween(this.now() - LEARN_DAYS * DAY, this.now()).then((es) => es.map((e) => e.at), () => []);
    return this.history.then((h) => { const u = unusualness(at, h, this.now()); h.push(at); return u; });
  }
  private personPushed = new Set<string>();
  /** Single-event alerts: a motion within 2 min of the last alert from this door is the same visit, so it stays quiet.
   * "People only" phones get motion only once a person is seen (now, or later from the camera service's labels). */
  private async push(kind: 'ring' | 'motion', id: string, camera: string, at: number, person = false) {
    const u = await this.seen(at);
    if (u.unusual) {
      // Rare for this time of day: everyone with rings or motion on hears it, whatever the mode or "only people".
      this.lastPush.set(camera, this.now());
      const n = await this.pusher.notify({ kind: 'unusual', title: kind === 'ring' ? 'Someone rang — unusual for this time' : 'Unusual activity at the door',
        body: `${camera} · ${timeLabel(at)} · rare at this hour`, tag: id, url: `${this.o.appUrl ?? '/porch/'}?e=${id}` }).catch(() => 0);
      await this.store.updateEvent(id, { unusual: true }).catch(() => {});
      this.log(`push unusual ${kind} ${id}: ${n} device(s) (${(u.rate * 14).toFixed(2)} visits per 2 weeks at this hour)`);
      return;
    }
    if (kind === 'motion' && (this.o.mode?.() ?? 'away') === 'home') { this.log(`push motion ${id}: quiet (mode: home)`); return; }
    const last = this.lastPush.get(camera) ?? 0;
    this.lastPush.set(camera, this.now());
    if (kind === 'motion' && this.now() - last < (this.o.mergeAlertsMs ?? 120_000)) { this.log(`push motion ${id}: merged with the alert ${Math.round((this.now() - last) / 1000)} s ago`); return; }
    if (kind === 'motion' && person) this.pushPerson(id, camera, at, null);
    const title = kind === 'ring' ? 'Someone rang' : 'Motion at the door';
    // A ring alert opens Live, already connecting, so you can answer with Talk.
    const n = await this.pusher.notify({ kind, title, body: `${camera} · ${timeLabel(at)}`, tag: id, url: `${this.o.appUrl ?? '/porch/'}?e=${id}${kind === 'ring' ? '&live=1' : ''}` })
      .catch((err) => { this.log(`push failed: ${(err as Error).message}`); return 0; });
    this.log(`push ${kind} ${id}: ${n} device(s)`);
  }

  private pushPerson(id: string, camera: string, at: number, text: string | null) {
    if (this.personPushed.has(id) || (this.o.mode?.() ?? 'away') !== 'away') return;
    this.personPushed.add(id);
    this.pusher.notify({ kind: 'person', title: 'Person at the door', body: text ?? `${camera} · ${timeLabel(at)}`, tag: id, url: `${this.o.appUrl ?? '/porch/'}?e=${id}` })
      .catch((err) => this.log(`person push failed: ${(err as Error).message}`));
  }

  /** Sound labels for the visit; a transcript if it was a ring; "Someone knocked" if a motion turns out to be a knock. */
  private async hear(cam: CameraSource, a: Active, clip: string, at: number) {
    if (!this.o.listen) return;
    const t = this.now();
    const h = await this.o.listen(clip, a.kind === 'ring').catch((err) => { this.log(`listening to ${a.id} failed: ${(err as Error).message}`); return null; });
    if (!h) return;
    await this.store.addTags(a.id, h.tags, h.transcript ? { transcript: h.transcript } : {});
    this.log(`heard ${a.id}: ${h.tags.join(', ') || 'nothing notable'}${h.transcript ? `, ${h.transcript.split(' ').length} words` : ''} (${((this.now() - t) / 1000).toFixed(1)} s)`);
    if (h.tags.includes('knock') && a.kind === 'motion')
      await this.pusher.notify({ kind: 'knock', title: 'Someone knocked', body: `${cam.name} · ${timeLabel(at)}`, tag: a.id, url: `${this.o.appUrl ?? '/porch/'}?e=${a.id}&live=1` })
        .then((n) => this.log(`push knock ${a.id}: ${n} device(s)`), (err) => this.log(`knock push failed: ${(err as Error).message}`));
  }

  /** Polls for the camera service's own clip of this visit and downloads it. Returns its length in seconds. */
  private async waitCloud(cam: CameraSource, e: CameraEvent, kind: 'ring' | 'motion', file: string): Promise<number> {
    const until = this.now() + (this.o.cloudWaitMs ?? 10 * 60_000);
    for (;;) {
      const c = await cam.cloudClip!(kind, e.at).catch(() => null);
      if (c) {
        await (this.o.fetchFile ?? downloadTo)(c.url, file);
        return c.durationS;
      }
      if (!cam.cloudRecording!()) throw new Error("Ring's plan has ended, so Ring didn't record this one");
      if (this.now() > until) throw new Error("Ring didn't save this one");
      await new Promise((r) => setTimeout(r, this.o.cloudPollMs ?? 15_000));
    }
  }

  private async capture(cam: CameraSource, e: CameraEvent, a: Active) {
    const dir = join(this.o.tmpDir, a.id);
    mkdirSync(dir, { recursive: true });
    const raw = join(dir, 'raw.mp4'), clip = join(dir, 'clip.mp4'), frame = join(dir, 'frame.jpg');
    try {
      // With Ring's plan/trial active, Ring records the whole visit with pre-roll: fetch that instead of streaming
      // our own (no extra battery, no late start). Otherwise the stream starts first: every second it waits is lost.
      const cloud = !!cam.cloudRecording?.() && !!cam.cloudClip;
      let cloudDur: number | null = null;
      const rec = cloud
        ? this.waitCloud(cam, e, a.kind, raw).then((d) => { cloudDur = d; return null; }, (err: Error) => err)
        : cam.record(raw, this.clipSeconds).then(() => null, (err: Error) => err);
      const snap = await cam.snapshot(e).catch(() => null);
      let snapshot: string | null = null, bytes = 0;
      if (snap && snap.length) bytes += snap.length;
      if (snap && snap.length) snapshot = await this.store.upload(`events/${a.id}/snapshot.jpg`, snap, 'image/jpeg');
      if (snapshot) await this.store.updateEvent(a.id, { snapshot });
      const recErr = await rec;
      if (recErr || !existsSync(raw) || statSync(raw).size === 0) {
        await this.store.updateEvent(a.id, { status: 'failed', error: recErr?.message ?? 'no video came back', endedAt: this.now(), bytes });
        this.o.onSaved?.(bytes);
        this.log(`clip ${a.id} failed: ${recErr?.message ?? 'empty file'}`);
        return;
      }
      await faststart(raw, clip);
      const patch: Record<string, unknown> = { status: 'ready', durationS: cloudDur ?? this.clipSeconds, endedAt: this.now(), source: cloud ? 'ring' : 'porch' };
      patch.clip = await this.store.upload(`events/${a.id}/clip.mp4`, clip, 'video/mp4');
      bytes += statSync(clip).size;
      if (!snapshot) {   // battery doorbells often refuse a snapshot mid-stream: take one from the clip instead
        await runFfmpeg(['-ss', '1', '-i', clip, '-frames:v', '1', '-q:v', '4', frame]).catch(() => {});
        if (existsSync(frame)) { patch.snapshot = await this.store.upload(`events/${a.id}/snapshot.jpg`, frame, 'image/jpeg'); bytes += statSync(frame).size; }
      }
      patch.bytes = bytes;
      await this.store.updateEvent(a.id, patch);
      this.o.onSaved?.(bytes);
      this.log(`clip ${a.id} saved (${(bytes / 1e6).toFixed(1)} MB)`);
      await this.hear(cam, a, clip, e.at);
    } catch (err) {
      await this.store.updateEvent(a.id, { status: 'failed', error: (err as Error).message, endedAt: this.now() }).catch(() => {});
      this.log(`clip ${a.id} failed: ${(err as Error).message}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export const clockOf = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

async function downloadTo(url: string, file: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download ${r.status}`);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}
