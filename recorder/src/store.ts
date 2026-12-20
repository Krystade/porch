// Firestore + Storage through the Admin SDK (rules don't apply to the PC). Emulators when the *_EMULATOR_HOST vars are set.
import { existsSync, readFileSync } from 'node:fs';
import { initializeApp, cert, getApps, type App } from 'firebase-admin/app';
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

export interface StoreConfig { projectId: string; bucket: string; serviceAccountFile?: string }
export interface EventDoc {
  kind: 'ring' | 'motion'; at: number; camera: string; cameraId: string;
  status: 'recording' | 'ready' | 'failed'; tags: string[];
  snapshot?: string | null; clip?: string | null; durationS?: number; error?: string; endedAt?: number;
}
export interface Device { path: string; uid: string; subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; rings: boolean; motion: boolean }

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
  private bucket() { return getStorage(this.app).bucket(); }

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

  heartbeat(data: Record<string, unknown>) { return this.db.doc('status/recorder').set({ ...data, at: Date.now() }); }

  /** Deletes events (and their files) older than `days`. Returns how many went. */
  async cleanup(days: number, now = Date.now()): Promise<number> {
    const old = await this.db.collection('events').where('at', '<', now - days * 86_400_000).get();
    for (const d of old.docs) {
      await this.bucket().deleteFiles({ prefix: `events/${d.id}/` }).catch(() => {});
      await d.ref.delete();
    }
    return old.size;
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
