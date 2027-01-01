// Firestore + Storage through the Admin SDK (rules don't apply to the PC). Emulators when the *_EMULATOR_HOST vars are set.
import { existsSync, readFileSync } from 'node:fs';
import { initializeApp, cert, getApps, type App } from 'firebase-admin/app';
import { getFirestore, FieldValue, AggregateField, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import type { CameraHealth } from './camera.ts';

export interface StoreConfig { projectId: string; bucket: string; serviceAccountFile?: string }
export interface EventDoc {
  kind: 'ring' | 'motion'; at: number; camera: string; cameraId: string;
  status: 'recording' | 'ready' | 'failed' | 'missed'; tags: string[];
  snapshot?: string | null; clip?: string | null; durationS?: number; error?: string; endedAt?: number;
  names?: string[]; /** Who our own face groups found, by people/{id} (people-book.ts). */ people?: string[]; description?: string | null; source?: 'ring' | 'porch'; unusual?: boolean; transcript?: string | null;
  bytes?: number; kept?: boolean; keptBy?: string; keptAt?: number;
  /** Ring's own id for the visit (push ding id, active ding id or history event_id), used to spot the same visit twice. */
  ringId?: string;
  /** When a ring joined a motion event that was already recording. */
  ringAt?: number;
}
/** status/recorder: written by the recorder every minute. Recorders before Dec 2026 write only at, pid, startedAt and
 * cameras, so treat a missing ringOk/liveOk as true and a missing lastError as null. */
export interface RecorderStatus {
  /** Last full heartbeat (ms). Older than ~3 min: the recorder is off, asleep or stuck. */
  at: number;
  pid: number;
  startedAt: number;
  cameras: ({ id: string; name: string } & CameraHealth)[];
  /** Ring's event list (the route that finds visits) was read for every doorbell in the last 2 min. Other Ring calls
   * answering doesn't count. False while the recorder runs: it can't hear the doorbell ("Can't reach Ring"). */
  ringOk: boolean;
  /** When Ring's event list was last read for every doorbell (ms), null before the first read. Visits are found from it. */
  lastRingPollAt: number | null;
  /** The live-view listener is running. False once it fails: Live can't connect until the recorder restarts. */
  liveOk: boolean;
  /** Why ringOk or liveOk is false ("Ring sign-in needed", "Can't reach Ring", …); null when both are true. While the
   * recorder can't start at all it writes ringOk false and lastError without advancing `at`. */
  lastError: string | null;
  lastErrorAt: number | null;
}
export type EventWithId = EventDoc & { id: string };
/** Trimming goes down to this share of the cap, so the next clip doesn't set off another full scan of every event. */
export const TRIM_TO = 0.9;
const DAY = 86_400_000;

/** A create() that found the document already there. */
export const isAlreadyExists = (e: unknown) => (e as { code?: unknown })?.code === 6 || /ALREADY_EXISTS/i.test(String((e as Error)?.message));

/** What a budget check removes. Unkept clips and the hourly snaps count against `maxBytes`; once over, unkept events go
 * oldest first until the total is back under TRIM_TO of the cap. Any unkept event older than `maxDays` goes too. Kept
 * ones never do. */
export function planTrim(events: { id: string; at: number; bytes?: number; kept?: boolean }[], o: { maxBytes: number; maxDays?: number; snapBytes?: number }, now: number) {
  let rolling = o.snapBytes ?? 0, kept = 0;
  for (const e of events) if (e.kept) kept += e.bytes ?? 0; else rolling += e.bytes ?? 0;
  const target = rolling > o.maxBytes ? o.maxBytes * TRIM_TO : Infinity;
  const remove: string[] = [];
  let oldestAt: number | null = null;
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    if (e.kept) continue;
    const tooOld = o.maxDays != null && e.at < now - o.maxDays * DAY;
    if (rolling > target || tooOld) { remove.push(e.id); rolling -= e.bytes ?? 0; }
    else if (oldestAt == null) oldestAt = e.at;
  }
  return { remove, rollingBytes: rolling, keptBytes: kept, oldestAt };
}

/** Which keeps to undo so kept clips fit `cap` (the rules can't add sizes up): the most recently kept go first. */
export function overKept(kept: { id: string; bytes?: number; keptAt?: number }[], cap: number) {
  let total = kept.reduce((s, e) => s + (e.bytes ?? 0), 0);
  const undo: string[] = [];
  for (const e of [...kept].sort((a, b) => (b.keptAt ?? 0) - (a.keptAt ?? 0))) {
    if (total <= cap) break;
    undo.push(e.id);
    total -= e.bytes ?? 0;
  }
  return { undo, keptBytes: total };
}
export interface Device { path: string; uid: string; subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; rings: boolean; motion: boolean; packages?: boolean; summary?: boolean; peopleOnly?: boolean; nearOnly?: boolean;
  /** How close counts as near for this phone (see near-door.ts). */
  nearLine?: number;
  /** People (people/{id}) it wants no "Near the door" alert about. */
  quietFor?: string[] }

export class Store {
  readonly db: Firestore;
  private app: App;
  constructor(cfg: StoreConfig) {
    const emu = !!process.env.FIRESTORE_EMULATOR_HOST;
    const name = `porch-${cfg.projectId}`;
    this.app = getApps().find((a) => a.name === name) ?? initializeApp({
      projectId: cfg.projectId, storageBucket: cfg.bucket,
      ...(!emu && cfg.serviceAccountFile && existsSync(cfg.serviceAccountFile)
        ? { credential: cert(JSON.parse(readFileSync(cfg.serviceAccountFile, 'utf8'))) } : {}),
    }, name);
    this.db = getFirestore(this.app);
  }
  bucket() { return getStorage(this.app).bucket(); }

  /** Fails (isAlreadyExists) rather than overwrite: a second report of one visit must not reset a saved clip. */
  createEvent(id: string, e: EventDoc) { return this.db.doc(`events/${id}`).create(e); }
  updateEvent(id: string, patch: Partial<EventDoc> | Record<string, unknown>) { return this.db.doc(`events/${id}`).update(patch); }
  addTag(id: string, tag: string) { return this.db.doc(`events/${id}`).update({ tags: FieldValue.arrayUnion(tag) }); }
  async getEvent(id: string) { return (await this.db.doc(`events/${id}`).get()).data() as EventDoc | undefined; }

  async upload(path: string, data: Buffer | string, contentType: string): Promise<string> {
    const f = this.bucket().file(path);
    if (typeof data === 'string') await this.bucket().upload(data, { destination: path, contentType, resumable: false });
    else await f.save(data, { contentType, resumable: false });
    return path;
  }
  async download(path: string): Promise<Buffer> { return (await this.bucket().file(path).download())[0]; }

  async devices(): Promise<Device[]> {
    const snap = await this.db.collectionGroup('devices').get();
    return snap.docs.map((d) => ({ path: d.ref.path, uid: d.ref.parent.parent!.id, ...(d.data() as Omit<Device, 'path' | 'uid'>) }));
  }
  deleteDoc(path: string) { return this.db.doc(path).delete(); }

  async eventsBetween(from: number, to: number) {
    return (await this.db.collection('events').where('at', '>=', from).where('at', '<=', to).get()).docs.map((d) => d.data() as EventDoc);
  }
  async eventsWithStatus(status: EventDoc['status']): Promise<EventWithId[]> {
    return (await this.db.collection('events').where('status', '==', status).get()).docs.map((d) => ({ id: d.id, ...(d.data() as EventDoc) }));
  }
  /** Adds labels without overwriting ones another step added meanwhile. */
  addTags(id: string, tags: string[], extra: Record<string, unknown> = {}) {
    // Nothing heard (no labels, no words): Firestore refuses an empty update, and that must not fail the visit.
    const fields = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined));
    if (!tags.length && !Object.keys(fields).length) return Promise.resolve();
    extra = fields;
    return this.db.doc(`events/${id}`).update({ ...(tags.length ? { tags: FieldValue.arrayUnion(...tags) } : {}), ...extra });
  }
  async lastHeartbeat(): Promise<number | null> { return ((await this.db.doc('status/recorder').get()).data()?.at as number) ?? null; }
  heartbeat(data: Omit<RecorderStatus, 'at'>) { return this.db.doc('status/recorder').set({ ...data, at: Date.now() }); }
  /** Records a problem without a heartbeat (`at` is left alone, so the app still sees the recorder as off). */
  reportProblem(fields: Partial<Omit<RecorderStatus, 'at'>>) { return this.db.doc('status/recorder').set(fields, { merge: true }); }

  /** Bytes the hourly snaps use (one aggregate read per 1000 snaps; a plain read where aggregates aren't available). */
  async snapBytes(): Promise<number> {
    const q = this.db.collection('snaps');
    try { return (await q.aggregate({ b: AggregateField.sum('bytes') }).get()).data().b ?? 0; }
    catch { return (await q.select('bytes').get()).docs.reduce((s, d) => s + ((d.get('bytes') as number) ?? 0), 0); }
  }

  /** Deletes events and their files: oldest unkept first while unkept clips use more than `maxBytes`, plus any unkept
   * event older than `maxDays` (when set). Kept clips are never deleted. Writes the totals to status/storage. */
  async enforceBudget(o: { maxBytes: number; keptMaxBytes: number; maxDays?: number }, now = Date.now()) {
    const docs = (await this.db.collection('events').get()).docs;
    const snapBytes = await this.snapBytes();
    const plan = planTrim(docs.map((d) => ({ id: d.id, ...(d.data() as EventDoc) })), { ...o, snapBytes }, now);
    for (const id of plan.remove) {
      await this.bucket().deleteFiles({ prefix: `events/${id}/` }).catch(() => {});
      await this.db.doc(`events/${id}`).delete();
    }
    await this.db.doc('status/storage').set({ at: now, rollingBytes: plan.rollingBytes, keptBytes: plan.keptBytes, snapBytes,
      limitBytes: o.maxBytes, keptLimitBytes: o.keptMaxBytes, oldestAt: plan.oldestAt });
    return { deleted: plan.remove.length, rollingBytes: plan.rollingBytes, keptBytes: plan.keptBytes };
  }

  /** Holds kept clips to `cap` on the PC: watches every keep and unkeep, undoes the newest keeps over the cap, and keeps
   * status/storage.keptBytes current (the app checks it before letting anyone keep another clip). */
  watchKept(cap: number, log: (m: string) => void): () => void {
    let unsub = () => {};
    const start = () => {
      unsub = this.db.collection('events').where('kept', '==', true).onSnapshot(async (snap) => {
        const { undo, keptBytes } = overKept(snap.docs.map((d) => ({ id: d.id, ...(d.data() as EventDoc) })), cap);
        for (const id of undo) {
          await this.db.doc(`events/${id}`).update({ kept: false }).then(() => log(`kept clips are over ${(cap / 1e9).toFixed(1)} GB: unkept ${id}`),
            (e) => log(`unkeeping ${id} failed: ${(e as Error).message}`));
        }
        await this.db.doc('status/storage').set({ keptBytes, keptLimitBytes: cap }, { merge: true })
          .catch((e) => log(`kept total not saved: ${(e as Error).message}`));
      }, (e) => { log(`kept-clip watch failed: ${e.message}; retrying in 1 min`); setTimeout(start, 60_000).unref?.(); });
    };
    start();
    return () => unsub();
  }

  async invite(email: string, name: string): Promise<{ uid: string; link: string }> {
    const { getAuth } = await import('firebase-admin/auth');
    const auth = getAuth(this.app);
    const user = await auth.getUserByEmail(email).catch(() => auth.createUser({ email, displayName: name }));
    await this.db.doc(`members/${user.uid}`).set({ name, email }, { merge: true });
    const link = await auth.generatePasswordResetLink(email);
    return { uid: user.uid, link };
  }
}
