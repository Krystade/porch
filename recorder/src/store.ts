// Firestore + Storage through the Admin SDK (rules don't apply to the PC). Emulators when the *_EMULATOR_HOST vars are set.
import { existsSync, readFileSync } from 'node:fs';
import { initializeApp, cert, getApps, type App } from 'firebase-admin/app';
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

export interface StoreConfig { projectId: string; bucket: string; serviceAccountFile?: string }
export interface EventDoc {
  kind: 'ring' | 'motion'; at: number; camera: string; cameraId: string;
  status: 'recording' | 'ready' | 'failed' | 'missed'; tags: string[];
  snapshot?: string | null; clip?: string | null; durationS?: number; error?: string; endedAt?: number;
  names?: string[]; description?: string | null; source?: 'ring' | 'porch'; unusual?: boolean; transcript?: string | null;
  bytes?: number; kept?: boolean; keptBy?: string; keptAt?: number;
}
export interface Device { path: string; uid: string; subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; rings: boolean; motion: boolean; packages?: boolean; summary?: boolean; peopleOnly?: boolean }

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

  createEvent(id: string, e: EventDoc) { return this.db.doc(`events/${id}`).set(e); }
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
  /** Adds labels without overwriting ones another step added meanwhile. */
  addTags(id: string, tags: string[], extra: Record<string, unknown> = {}) {
    return this.db.doc(`events/${id}`).update({ ...(tags.length ? { tags: FieldValue.arrayUnion(...tags) } : {}), ...extra });
  }
  async lastHeartbeat(): Promise<number | null> { return ((await this.db.doc('status/recorder').get()).data()?.at as number) ?? null; }
  heartbeat(data: Record<string, unknown>) { return this.db.doc('status/recorder').set({ ...data, at: Date.now() }); }

  /** Deletes events and their files: oldest unkept first while unkept clips use more than `maxBytes`, plus any unkept
   * event older than `maxDays` (when set). Kept clips are never deleted. Writes the totals to status/storage. */
  async enforceBudget(o: { maxBytes: number; keptMaxBytes: number; maxDays?: number }, now = Date.now()) {
    const docs = (await this.db.collection('events').orderBy('at', 'asc').get()).docs;
    let rolling = 0, kept = 0;
    for (const d of docs) { const e = d.data() as EventDoc; if (e.kept) kept += e.bytes ?? 0; else rolling += e.bytes ?? 0; }
    let deleted = 0, oldestAt: number | null = null;
    for (const d of docs) {
      const e = d.data() as EventDoc;
      if (e.kept) continue;
      const tooOld = o.maxDays != null && e.at < now - o.maxDays * 86_400_000;
      if (rolling > o.maxBytes || tooOld) {
        await this.bucket().deleteFiles({ prefix: `events/${d.id}/` }).catch(() => {});
        await d.ref.delete();
        rolling -= e.bytes ?? 0; deleted++;
      } else if (oldestAt == null) oldestAt = e.at;
    }
    await this.db.doc('status/storage').set({ at: now, rollingBytes: rolling, keptBytes: kept, limitBytes: o.maxBytes, keptLimitBytes: o.keptMaxBytes, oldestAt });
    return { deleted, rollingBytes: rolling, keptBytes: kept };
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
