// A small in-memory stand-in for the firebase-admin Firestore calls serveLive / answer / sweepLive make: doc refs
// (set, update, delete, onSnapshot) and where() queries (onSnapshot, get). No emulator and no real project.
import type { Firestore } from 'firebase-admin/firestore';

type Data = Record<string, any>;
type Snap = { id: string; ref: FakeRef; exists: boolean; data(): Data | undefined; createTime?: { toMillis(): number } };
interface Query { coll: string; field: string; op: string; val: any; next(s: { docChanges(): { type: string; doc: Snap }[] }): void; err(e: Error): void; live: boolean }

const match = (v: any, op: string, val: any) => (op === '==' ? v === val : op === '<' ? v < val : op === '>' ? v > val : false);

export class FakeRef {
  constructor(private db: FakeDb, public path: string) {}
  get id() { return this.path.split('/').pop()!; }
  async set(data: Data) {
    this.db.docs.set(this.path, { data: { ...data }, created: this.db.docs.get(this.path)?.created ?? Date.now() });
    this.db.writes.push({ op: 'set', path: this.path, data });
    this.db.notify(this.path);
  }
  async update(patch: Data) {
    const d = this.db.docs.get(this.path);
    if (!d) throw new Error(`NOT_FOUND ${this.path}`);
    Object.assign(d.data, patch);
    this.db.writes.push({ op: 'update', path: this.path, data: patch });
    this.db.notify(this.path);
  }
  async delete() {
    this.db.docs.delete(this.path);
    this.db.writes.push({ op: 'delete', path: this.path });
    this.db.notify(this.path);
  }
  onSnapshot(next: (s: Snap) => void, _err?: (e: Error) => void) {
    const set = this.db.refListeners.get(this.path) ?? new Set();
    this.db.refListeners.set(this.path, set);
    set.add(next);
    queueMicrotask(() => { if (set.has(next)) next(this.db.snap(this.path)); });   // Firestore sends the current state first
    return () => { set.delete(next); };
  }
}

export class FakeDb {
  docs = new Map<string, { data: Data; created: number }>();
  writes: { op: string; path: string; data?: Data }[] = [];
  queries: Query[] = [];
  refListeners = new Map<string, Set<(s: Snap) => void>>();

  get firestore() { return this as unknown as Firestore; }
  doc(path: string) { return new FakeRef(this, path); }
  collection(coll: string) {
    return {
      where: (field: string, op: string, val: any) => ({
        onSnapshot: (next: Query['next'], err: Query['err']) => {
          const q: Query = { coll, field, op, val, next, err, live: true };
          this.queries.push(q);
          return () => { q.live = false; };
        },
        get: async () => {
          const docs = [...this.docs.entries()]
            .filter(([p, d]) => p.split('/').length === 2 && p.startsWith(`${coll}/`) && match(d.data[field], op, val))
            .map(([p]) => ({ ref: this.doc(p) }));
          return { docs, size: docs.length };
        },
      }),
    };
  }
  snap(path: string): Snap {
    const d = this.docs.get(path);
    return { id: path.split('/').pop()!, ref: this.doc(path), exists: !!d, data: () => (d ? { ...d.data } : undefined),
      createTime: d ? { toMillis: () => d.created } : undefined };
  }
  notify(path: string) { for (const f of [...(this.refListeners.get(path) ?? [])]) f(this.snap(path)); }
  /** Live query listeners on a collection (the ones that haven't failed or been unsubscribed). */
  listening(coll: string) { return this.queries.filter((q) => q.live && q.coll === coll); }
  /** A client writes a new doc: live queries that match get an 'added' change. `created` is the server's createTime. */
  add(coll: string, id: string, data: Data, created = Date.now()) {
    const path = `${coll}/${id}`;
    this.docs.set(path, { data: { ...data }, created });
    for (const q of this.listening(coll)) if (match(data[q.field], q.op, q.val)) q.next({ docChanges: () => [{ type: 'added', doc: this.snap(path) }] });
  }
  /** An empty snapshot (a healthy listener with nothing new). */
  quiet(coll: string) { for (const q of this.listening(coll)) q.next({ docChanges: () => [] }); }
  /** The listener dies, as Firestore listeners do on an error. */
  fail(coll: string, e = new Error('UNAVAILABLE')) { for (const q of this.listening(coll)) { q.live = false; q.err(e); } }
  get(path: string) { return this.docs.get(path)?.data; }
}
