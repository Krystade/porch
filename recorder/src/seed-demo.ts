// Emulator-only demo data for e2e tests and renders: two members, a stranger, synthetic events with real (fake-camera) files.
// Usage: npm -w recorder run seed -- [fresh|stale]
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.ts';
import { FakeCamera } from './fake.ts';
import { eventId } from './pipeline.ts';

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) throw new Error('seed is emulator-only');
const mode = process.argv[2] ?? 'fresh';
const store = new Store({ projectId: 'demo-porch', bucket: 'demo-porch.appspot.com' });
const auth = getAuth(getApps().find((a) => a.name === 'porch-demo-porch'));

for (const c of ['events', 'status', 'members', 'snaps', 'people', 'access', 'faces', 'pictures']) for (const d of (await store.db.collection(c).get()).docs) await store.db.recursiveDelete(d.ref);
for (const [email, name, member] of [['household@krystade-porch.firebaseapp.com', 'Household', true], ['alice@example.com', 'Alice', true], ['bob@example.com', 'Bob', true], ['stranger@example.com', 'Stranger', false]] as const) {
  const u = await auth.getUserByEmail(email).catch(() => auth.createUser({ email, password: 'porch-test-1', displayName: name }));
  await auth.updateUser(u.uid, { password: 'porch-test-1' });
  if (member) await store.db.doc(`members/${u.uid}`).set({ name, email });
}

const cam = new FakeCamera();
const dir = mkdtempSync(join(tmpdir(), 'porch-seed-'));
const clipFile = join(dir, 'c.mp4');
await cam.record(clipFile, 3);
const snap = await cam.snapshot();

const now = Date.now();
const today = new Date(now); today.setHours(0, 0, 0, 0);
// Today's events sit at fixed fractions of the day so far (always today, always in the past); yesterday's at fixed times.
const sofar = (f: number) => today.getTime() + Math.floor((now - 60_000 - today.getTime()) * f);
const yday = (h: number, m: number) => { const d = new Date(today); d.setDate(d.getDate() - 1); d.setHours(h, m); return d.getTime(); };
const evs = [
  { kind: 'ring', at: sofar(0.3), status: 'ready', tags: ['person', 'voices'], transcript: 'Hi, is Alex home? I brought the charger back.' },
  { kind: 'motion', at: sofar(0.7), status: 'ready', tags: ['person', 'package'], names: ['Sam'], people: ['p-sam', 'p-alex'], description: 'Sam leaves a box by the door.' },
  { kind: 'motion', at: now - 20_000, status: 'recording', tags: [] },
  { kind: 'ring', at: yday(18, 15), status: 'ready', tags: ['person'] },
  { kind: 'motion', at: yday(12, 40), status: 'ready', tags: ['knock'] },
  { kind: 'motion', at: yday(20, 52), status: 'failed', tags: [], error: 'stream did not start', unusual: true },
] as const;
for (const e of evs) {
  const id = eventId(e.at, 'fake-1');
  const snapshot = await store.upload(`events/${id}/snapshot.jpg`, snap, 'image/jpeg');
  const clip = e.status === 'ready' ? await store.upload(`events/${id}/clip.mp4`, clipFile, 'video/mp4') : null;
  await store.createEvent(id, { kind: e.kind, at: e.at, camera: 'Front Door', cameraId: 'fake-1', status: e.status, tags: [...e.tags], snapshot, clip,
    ...(e.status === 'ready' ? { durationS: 30, bytes: 6_200_000 } : {}), ...('error' in e ? { error: e.error } : {}), ...('unusual' in e ? { unusual: true } : {}), ...('transcript' in e ? { transcript: e.transcript } : {}),
    ...('names' in e ? { names: [...e.names], people: [...e.people], description: e.description } : {}) });
}
// Hourly snapshots: yesterday 8 AM to 8 PM (13), so the e2e count is fixed.
const snapPath = await store.upload('snaps/demo.jpg', snap, 'image/jpeg');
for (let h = 8; h <= 20; h++) await store.db.doc(`snaps/demo-${h}`).set({ at: yday(h, 0), cameraId: 'fake-1', camera: 'Front Door', path: snapPath, bytes: snap.length });
await store.db.doc('status/recorder').set({ at: mode === 'stale' ? now - 47 * 60_000 : now, cameras: [{ id: 'fake-1', name: 'Front Door', model: 'Battery Doorbell Plus', battery: 82, wifi: -52, wired: false }] });
await store.db.doc('status/door').set({ at: mode === 'stale' ? now - 47 * 60_000 : now, locked: true, lockedAt: now, auto: true, relocks: false, hears: true, video: true, doing: null, who: ['Sam'], last: { who: 'Sam', at: sofar(0.7) } });
const face = await store.upload('people/demo.jpg', snap, 'image/jpeg');
const demo = (name: string | null, visits: number, more: number, days: number) => ({ name, visits, more, ready: !more, mixed: false, lastAt: now - days * 86_400_000, pic: face });
await store.db.doc('people/p-sam').set(demo('Sam', 12, 0, 1));
await store.db.doc('people/p-alex').set(demo('Alex', 7, 0, 3));
await store.db.doc('people/p-robin').set(demo('Robin', 3, 2, 9));
for (const [i, guess] of ['p-sam', 'p-sam', 'p-alex', null, null, null, null, null].entries()) await store.db.doc(`faces/f${i}`).set({ at: now - (i + 1) * 3_600_000, event: 'demo', pic: face, guess, score: guess ? 0.3 + i / 10 : null, no: i > 5 ? 1 : null, n: 2, to: null });
// Learned pictures: 9 of Sam, 5 of Alex, 2 of Robin. Two of Robin's look like others.
for (let i = 0; i < 16; i++) { const person = i < 9 ? 'p-sam' : i < 14 ? 'p-alex' : 'p-robin'; await store.db.doc(`pictures/c${String(i).padStart(2, '0')}`).set({ person, score: 0.1 + (i % 9) / 10, at: now - (i + 1) * 5_000_000, event: 'demo', pic: face, off: i === 14 ? 8 : 0, like: i === 14 ? ['p-sam', 'p-alex'] : i === 15 ? ['p-sam'] : [], to: null }); }
await store.db.doc('access/a1').set({ days: [1], from: 1110, to: 1320, people: ['p-sam', 'p-alex'], on: true });
await store.db.doc('status/storage').set({ at: now, rollingBytes: 1_240_000_000, keptBytes: 41_000_000, limitBytes: 3e9, keptLimitBytes: 1e9, oldestAt: yday(18, 15) - 18 * 86_400_000 });
console.log(`seeded ${evs.length} events (${mode})`);
process.exit(0);
