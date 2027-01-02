// Firestore + Storage rules against the emulators (npm run test:rules). Synthetic data only.
// Models production: every phone signs in to ONE shared household account (members/household), so there are no
// per-person boundaries to test. The boundaries that matter are household vs a signed-up stranger vs a visitor.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';
import { ref, getBytes, uploadBytes } from 'firebase/storage';

let env: RulesTestEnvironment;
const sub = { endpoint: 'https://web.push.apple.com/QGx2b3dfX1', keys: { p256dh: 'BPa1b2c3-_', auth: 'a1b2c3d4' } };
const H = 'household';   // the shared account every phone uses

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-porch',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8180 },
    storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9219 },
  });
});
afterAll(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, `members/${H}`), { name: 'Household', email: 'household@example.com' });
    await setDoc(doc(db, `members/${H}/devices/d1`), { subscription: sub, rings: true, motion: false });
    await setDoc(doc(db, 'events/e1'), { kind: 'ring', at: 1, status: 'ready', bytes: 6_000_000 });
    await setDoc(doc(db, 'events/big'), { kind: 'ring', at: 2, status: 'ready', bytes: 900_000_000 });
    await setDoc(doc(db, 'status/recorder'), { at: 1 });
    await setDoc(doc(db, 'status/storage'), { at: 1, keptBytes: 200_000_000, keptLimitBytes: 1_000_000_000 });
    await uploadBytes(ref(ctx.storage(), 'events/e1/snapshot.jpg'), new Uint8Array([1, 2, 3]));
  });
});

// Real-shaped tokens: the household and a stranger who managed to sign up with email/password.
const household = () => env.authenticatedContext(H, { email: 'household@example.com', firebase: { sign_in_provider: 'password' } });
const stranger = () => env.authenticatedContext('stranger', { email: 'stranger@example.com', firebase: { sign_in_provider: 'password' } });
const visitor = () => env.unauthenticatedContext();
const outsiders = () => [stranger(), visitor()];

describe('firestore', () => {
  it('the household reads events and status', async () => {
    const db = household().firestore();
    await assertSucceeds(getDoc(doc(db, 'events/e1')));
    await assertSucceeds(getDocs(collection(db, 'events')));
    await assertSucceeds(getDoc(doc(db, 'status/recorder')));
  });
  it('a signed-up stranger and a signed-out visitor read nothing', async () => {
    for (const ctx of outsiders()) {
      const db = ctx.firestore();
      await assertFails(getDoc(doc(db, 'events/e1')));
      await assertFails(getDocs(collection(db, 'events')));
      await assertFails(getDoc(doc(db, 'status/recorder')));
      await assertFails(getDoc(doc(db, `members/${H}`)));
      await assertFails(getDocs(collection(db, `members/${H}/devices`)));
      await assertFails(getDocs(collection(db, 'live')));
      await assertFails(getDocs(collection(db, 'snaps')));
    }
  });
  it('nobody writes events, status or members from a client', async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'events/e2'), { kind: 'ring' }));
    await assertFails(setDoc(doc(db, 'events/e1'), { kind: 'motion' }, { merge: true }));
    await assertFails(deleteDoc(doc(db, 'events/e1')));
    await assertFails(setDoc(doc(db, 'status/recorder'), { at: 2 }));
    await assertFails(setDoc(doc(db, 'status/storage'), { keptBytes: 0, keptLimitBytes: 1e12 }));
    await assertFails(setDoc(doc(db, `members/${H}`), { name: 'X' }));
    await assertFails(setDoc(doc(stranger().firestore(), 'members/stranger'), { name: 'M' }));
  });
  it('the household manages its devices; nobody plants one under another uid (the PC pushes to every devices doc)', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, `members/${H}/devices/p`), { subscription: sub, rings: true, motion: true, ua: 'iPhone', updatedAt: 1 }));
    await assertSucceeds(getDoc(doc(db, `members/${H}/devices/p`)));
    // The 'Porch offline' opt-in (read by the Cloudflare watchdog): a switch, nothing else.
    await assertSucceeds(setDoc(doc(db, `members/${H}/devices/p`), { subscription: sub, rings: true, motion: false, offlineAlerts: true }));
    await assertFails(setDoc(doc(db, `members/${H}/devices/p`), { subscription: sub, rings: true, motion: false, offlineAlerts: 'yes' }));
    await assertSucceeds(deleteDoc(doc(db, `members/${H}/devices/p`)));
    await assertFails(setDoc(doc(db, 'members/stranger/devices/p'), { subscription: sub, rings: true, motion: true }));
    await assertFails(setDoc(doc(stranger().firestore(), 'members/stranger/devices/p'), { subscription: sub, rings: true, motion: true }));
    await assertFails(setDoc(doc(stranger().firestore(), `members/${H}/devices/p`), { subscription: sub, rings: true, motion: true }));
    await assertFails(deleteDoc(doc(stranger().firestore(), `members/${H}/devices/d1`)));
  });
  it('a device must look like a push subscription', async () => {
    const db = household().firestore();
    const dev = (subscription: unknown, extra: object = {}) => setDoc(doc(db, `members/${H}/devices/p`), { subscription, rings: true, motion: true, ...extra });
    await assertFails(setDoc(doc(db, `members/${H}/devices/p`), { subscription: sub, rings: 'yes', motion: true }));
    await assertFails(dev(sub, { admin: true }));
    await assertFails(dev({ endpoint: 'http://evil' }));
    await assertFails(dev(sub, { ua: 'x'.repeat(201) }));
    await assertFails(dev(sub, { updatedAt: 'now' }));
    await assertFails(dev({ ...sub, extra: 'x' }));
    await assertFails(dev({ ...sub, keys: { p256dh: 'x'.repeat(129), auth: 'y' } }));
    await assertFails(dev({ ...sub, keys: { p256dh: 'not base64!', auth: 'y' } }));
    await assertFails(dev({ ...sub, keys: { p256dh: 'x', auth: 'y', more: 'z' } }));
    await assertFails(dev({ endpoint: 'https://web.push.apple.com/' + 'a'.repeat(1100), keys: sub.keys }));
  });
  it('the PC only ever POSTs to real push services, never an address a member picks', async () => {
    const db = household().firestore();
    const dev = (endpoint: string) => setDoc(doc(db, `members/${H}/devices/p`), { subscription: { endpoint, keys: sub.keys }, rings: true, motion: true });
    for (const ok of ['https://web.push.apple.com/QGx2b3', 'https://api.push.apple.com/x', 'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://fcm.googleapis.com/wp/abc', 'https://updates.push.services.mozilla.com/wpush/v2/gAAA', 'https://wns2-par02p.notify.windows.com/w/?token=AAA'])
      await assertSucceeds(dev(ok));
    for (const bad of ['https://192.168.1.1/admin', 'https://router.local/', 'https://evil.example/web.push.apple.com/',
      'https://push.apple.com.evil.example/x', 'https://web.push.apple.com@evil.example/x', 'https://evilpush.apple.com.example/x',
      'https://web.push.apple.com:8443/x', 'http://web.push.apple.com/x', 'https://fcm.googleapis.com.evil.example/x', 'https://notify.windows.com/x'])
      await assertFails(dev(bad));
  });
});

describe('alert switches', () => {
  it('packages/summary are optional booleans on a device, nothing else new', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, `members/${H}/devices/d9`), { subscription: sub, rings: true, motion: false, packages: true, summary: false, peopleOnly: true, nearOnly: true, nearLine: 0.7, quietFor: ['p1'] }));
    for (const quietFor of ['p1', Array(21).fill('p')]) await assertFails(setDoc(doc(db, `members/${H}/devices/d7`), { subscription: sub, rings: true, motion: true, quietFor }));
    await assertSucceeds(setDoc(doc(db, `members/${H}/devices/d8`), { subscription: sub, rings: true, motion: false }));
    await assertFails(setDoc(doc(db, `members/${H}/devices/d7`), { subscription: sub, rings: true, motion: false, packages: 'yes' }));
    await assertFails(setDoc(doc(db, `members/${H}/devices/d7`), { subscription: sub, rings: true, motion: true, nearOnly: 'yes' }));
    for (const nearLine of [0.2, 1.5, '0.7']) await assertFails(setDoc(doc(db, `members/${H}/devices/d7`), { subscription: sub, rings: true, motion: true, nearOnly: true, nearLine }));
    await assertFails(setDoc(doc(db, `members/${H}/devices/d6`), { subscription: sub, rings: true, motion: false, everything: true }));
  });
});

describe('live view signalling', () => {
  const offer = () => ({ by: H, offer: 'v=0', at: Date.now(), state: 'offer', cameraId: 'cam-1' });
  it('any household phone posts an offer, reads it back, lists its sessions and ends one (all share one account)', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, 'live/s1'), offer()));
    await assertSucceeds(getDoc(doc(db, 'live/s1')));
    await assertSucceeds(getDocs(query(collection(db, 'live'), where('by', '==', H))));
    await assertSucceeds(setDoc(doc(db, 'live/s1'), { state: 'end' }, { merge: true }));
  });
  it('no unfiltered listing, no forged answers, no extra fields, no deleting, strangers locked out', async () => {
    const db = household().firestore();
    await assertFails(getDocs(collection(db, 'live')));
    await assertFails(setDoc(doc(db, 'live/s1'), { ...offer(), by: 'someone-else' }));
    await assertFails(setDoc(doc(db, 'live/s1'), { ...offer(), state: 'answer' }));
    await assertFails(setDoc(doc(db, 'live/s1'), { ...offer(), extra: 1 }));
    await assertFails(setDoc(doc(stranger().firestore(), 'live/s1'), { ...offer(), by: 'stranger' }));
    await assertSucceeds(setDoc(doc(db, 'live/s1'), offer()));
    await assertFails(setDoc(doc(db, 'live/s1'), { state: 'answer', answer: 'x' }, { merge: true }));
    await assertFails(setDoc(doc(db, 'live/s1'), { state: 'end', at: 0 }, { merge: true }));
    await assertFails(getDoc(doc(stranger().firestore(), 'live/s1')));
    await assertFails(setDoc(doc(stranger().firestore(), 'live/s1'), { state: 'end' }, { merge: true }));
    await assertFails(deleteDoc(doc(db, 'live/s1')));
  });
  it("the offer's time is the server's: no back-dated or future 'at' the PC would trust", async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'live/old'), { ...offer(), at: Date.now() - 10 * 60_000 }));
    await assertFails(setDoc(doc(db, 'live/future'), { ...offer(), at: Date.now() + 365 * 86_400_000 }));
    await assertFails(setDoc(doc(db, 'live/text'), { ...offer(), at: '5' }));
    await assertFails(setDoc(doc(db, 'live/cam'), { ...offer(), cameraId: 'x'.repeat(200) }));
  });
});

describe('keeping clips', () => {
  it('the household keeps and unkeeps a clip, signed with its uid', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: H, keptAt: 5 }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, 'events/e1'), { kept: false }, { merge: true }));
  });
  it('nothing else about an event can change, no keeping under another uid, strangers cannot keep', async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: 'someone-else', keptAt: 5 }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: H, keptAt: 5, status: 'failed' }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/e1'), { kept: 'yes', keptBy: H, keptAt: 5 }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/e1'), { bytes: 0 }, { merge: true }));
    await assertFails(setDoc(doc(stranger().firestore(), 'events/e1'), { kept: true, keptBy: 'stranger', keptAt: 5 }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/new'), { kept: true, keptBy: H, keptAt: 5 }));
  });
  it('a clip that would push kept clips past the kept limit cannot be kept (Storage would start billing)', async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'events/big'), { kept: true, keptBy: H, keptAt: 5 }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: H, keptAt: 5 }, { merge: true }));
  });
});

describe('storage', () => {
  it('the household reads clips and snapshots', async () => {
    await assertSucceeds(getBytes(ref(household().storage(), 'events/e1/snapshot.jpg')));
  });
  it('strangers and visitors cannot read them', async () => {
    for (const ctx of outsiders()) await assertFails(getBytes(ref(ctx.storage(), 'events/e1/snapshot.jpg')));
  });
  it('nobody uploads from a client', async () => {
    await assertFails(uploadBytes(ref(household().storage(), 'events/e1/clip.mp4'), new Uint8Array([1])));
    await assertFails(uploadBytes(ref(household().storage(), 'other/x.bin'), new Uint8Array([1])));
  });
});

describe('household mode', () => {
  it('the household sets home/away/off signed as itself; nothing else in status is writable; strangers cannot', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, 'status/mode'), { mode: 'home', by: H, at: 5 }));
    await assertSucceeds(setDoc(doc(db, 'status/mode'), { mode: 'disarmed', by: H, at: 6 }));
    await assertFails(setDoc(doc(db, 'status/mode'), { mode: 'party', by: H, at: 7 }));
    await assertFails(setDoc(doc(db, 'status/mode'), { mode: 'away', by: 'someone-else', at: 7 }));
    await assertFails(setDoc(doc(db, 'status/mode'), { mode: 'away', by: H, at: 7, x: 1 }));
    await assertFails(setDoc(doc(db, 'status/recorder'), { at: 9 }));
    await assertFails(setDoc(doc(stranger().firestore(), 'status/mode'), { mode: 'away', by: 'stranger', at: 7 }));
    await assertSucceeds(getDoc(doc(db, 'status/mode')));
  });
  it('nobody deletes the mode (or any status doc)', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, 'status/mode'), { mode: 'home', by: H, at: 5 }));
    await assertFails(deleteDoc(doc(db, 'status/mode')));
    await assertFails(deleteDoc(doc(db, 'status/recorder')));
    await assertFails(deleteDoc(doc(stranger().firestore(), 'status/mode')));
  });
});

describe('snapshots', () => {
  it('the household reads stills (doc and file); nobody writes them; strangers read nothing', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'snaps/s1'), { at: 1, path: 'snaps/s1.jpg' });
      await uploadBytes(ref(ctx.storage(), 'snaps/s1.jpg'), new Uint8Array([1]));
    });
    await assertSucceeds(getDoc(doc(household().firestore(), 'snaps/s1')));
    await assertSucceeds(getBytes(ref(household().storage(), 'snaps/s1.jpg')));
    await assertFails(setDoc(doc(household().firestore(), 'snaps/s2'), { at: 2 }));
    await assertFails(uploadBytes(ref(household().storage(), 'snaps/s2.jpg'), new Uint8Array([1])));
    for (const ctx of outsiders()) {
      await assertFails(getDoc(doc(ctx.firestore(), 'snaps/s1')));
      await assertFails(getBytes(ref(ctx.storage(), 'snaps/s1.jpg')));
    }
  });
});

describe('test alerts', () => {
  it('a member asks for a test alert signed as themselves, reads it back, and can watch it after the PC deletes it', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, 'pushtest/dev1'), { by: H, at: 5 }));
    await assertSucceeds(getDoc(doc(db, 'pushtest/dev1')));
    await assertSucceeds(setDoc(doc(db, 'pushtest/dev1'), { by: H, at: 6 }));   // asking again
    await assertSucceeds(getDoc(doc(db, 'pushtest/gone')));                             // no such request: nothing to leak
  });
  it('no requests as someone else or with extra fields, no reading or overwriting others, no deletes, strangers locked out', async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: H, at: 5, url: 'https://evil' }));
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: H, at: '5' }));
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: H }));
    await assertFails(setDoc(doc(stranger().firestore(), 'pushtest/m'), { by: 'stranger', at: 5 }));
    await assertFails(setDoc(doc(visitor().firestore(), 'pushtest/x'), { by: 'x', at: 5 }));
    await assertFails(getDoc(doc(stranger().firestore(), 'pushtest/gone')));
  });
});

describe('live view relay and diagnostics', () => {
  it('members read status/ice and status/live; nobody writes them; strangers read neither', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'status/ice'), { iceServers: [{ urls: 'turn:t.example:3478', username: 'u', credential: 'c' }], expires: 9 });
      await setDoc(doc(ctx.firestore(), 'status/live'), { ready: true, at: 1 });
    });
    await assertSucceeds(getDoc(doc(household().firestore(), 'status/ice')));
    await assertSucceeds(getDoc(doc(household().firestore(), 'status/live')));
    await assertFails(setDoc(doc(household().firestore(), 'status/ice'), { iceServers: [], expires: 1 }));
    await assertFails(setDoc(doc(household().firestore(), 'status/live'), { ready: false, at: 2 }));
    await assertFails(getDoc(doc(stranger().firestore(), 'status/ice')));
    await assertFails(getDoc(doc(visitor().firestore(), 'status/ice')));
  });
  const log = { by: H, at: 5, live: 's1', result: 'error', reason: 'answer-timeout', error: 'x', ms: 100, reconnects: 0,
    phases: { written: 1 }, local: { host: 1, srflx: 1, relay: 0 }, remote: {}, pair: 'srflx/host', turn: false, standalone: true };
  it('a member writes one diagnostics record as themselves, and members read it', async () => {
    await assertSucceeds(setDoc(doc(household().firestore(), 'livelog/l1'), log));
    await assertSucceeds(getDoc(doc(household().firestore(), 'livelog/l1')));
  });
  it('no extra keys, no forged author, no huge text, no edits or deletes, strangers locked out', async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, sdp: 'v=0' }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, error: 'x'.repeat(301) }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, phases: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, i])) }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, at: 'now' }));
    await assertSucceeds(setDoc(doc(db, 'livelog/l2'), log));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { result: 'live' }, { merge: true }));
    await assertFails(deleteDoc(doc(db, 'livelog/l2')));
    await assertFails(setDoc(doc(stranger().firestore(), 'livelog/l3'), { ...log, by: 'stranger' }));
    await assertFails(getDoc(doc(stranger().firestore(), 'livelog/l2')));
  });
});

describe('front door', () => {
  const ask = (what: string, extra = {}) => ({ do: what, by: H, id: 'r1', ...extra });
  it('a member can ask for each thing, again and again', async () => {
    const db = household().firestore();
    for (const w of ['unlock', 'lock', 'auto-on', 'auto-off']) await assertSucceeds(setDoc(doc(db, 'door/do'), ask(w)));
    await assertSucceeds(setDoc(doc(db, 'door/check'), ask('check')));
  });
  it('nothing else: other words, fields, places or people, and no faking the state', async () => {
    const db = household().firestore();
    await assertFails(setDoc(doc(db, 'door/do'), ask('open')));
    await assertFails(setDoc(doc(db, 'door/check'), ask('unlock')));
    await assertFails(setDoc(doc(db, 'door/other'), ask('unlock')));
    await assertFails(setDoc(doc(db, 'door/do'), ask('unlock', { x: 1 })));
    await assertFails(setDoc(doc(db, 'door/do'), ask('unlock', { by: 'someone' })));
    await assertFails(setDoc(doc(db, 'door/do'), ask('unlock', { id: 'x'.repeat(41) })));
    await assertFails(setDoc(doc(stranger().firestore(), 'door/do'), ask('unlock', { by: 'stranger' })));
    await assertFails(setDoc(doc(visitor().firestore(), 'door/do'), ask('unlock')));
    await assertFails(setDoc(doc(db, 'status/door'), { locked: true }));
  });
});

describe('people and access times', () => {
  const p = { name: null, visits: 2, lastAt: 1, pic: 'people/x.jpg', ready: false, more: 3, mixed: false };
  const a = { days: [1], from: 1110, to: 1320, people: ['p1'], on: true };
  const seed = () => env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), 'people/p1'), p); await uploadBytes(ref(c.storage(), 'people/x.jpg'), new Uint8Array([1])); });
  it('a member sees people, names one, renames them and asks to remove them', async () => {
    await seed();
    const db = household().firestore();
    await assertSucceeds(getDoc(doc(db, 'people/p1')));
    await assertSucceeds(getBytes(ref(household().storage(), 'people/x.jpg')));
    for (const x of [{ name: 'Sam' }, { name: 'Alex' }, { color: '#3DD68C' }, { gone: true }]) await assertSucceeds(setDoc(doc(db, 'people/p1'), x, { merge: true }));
  });
  it('nobody can say someone is ready, add people, or give a silly name; strangers see nothing', async () => {
    await seed();
    const db = household().firestore();
    for (const x of [{ ready: true }, { more: 0 }, { name: '' }, { name: 'x'.repeat(41) }, { name: 5 }, { gone: 'yes' }, { color: 'url(x)' }]) await assertFails(setDoc(doc(db, 'people/p1'), x, { merge: true }));
    await assertFails(setDoc(doc(db, 'people/new'), p));
    await assertFails(uploadBytes(ref(household().storage(), 'people/y.jpg'), new Uint8Array([1])));
    for (const c of [stranger(), visitor()]) { await assertFails(getDoc(doc(c.firestore(), 'people/p1'))); await assertFails(getBytes(ref(c.storage(), 'people/x.jpg'))); await assertFails(getDoc(doc(c.firestore(), 'access/a1'))); await assertFails(setDoc(doc(c.firestore(), 'access/a1'), a)); }
  });
  it('a member moves a learned picture, or takes it back; not who it is now or how good, and nobody outside', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'pictures/f1'), { person: 'p1', score: 0.5, at: 1, event: 'e', pic: 'people/pic-f1.jpg', off: 0, like: [], to: null }));
    const db = household().firestore();
    await assertSucceeds(getDoc(doc(db, 'pictures/f1')));
    for (const x of [{ to: 'p2' }, { to: 'new', name: 'Kim' }, { to: null }, { to: 'no' }, { to: 'keep' }]) await assertSucceeds(setDoc(doc(db, 'pictures/f1'), x, { merge: true }));
    for (const x of [{ to: 5 }, { to: 'x'.repeat(41) }, { to: 'new', name: 'x'.repeat(41) }, { person: 'p2' }, { off: 9 }, { pic: 'x' }]) await assertFails(setDoc(doc(db, 'pictures/f1'), x, { merge: true }));
    await assertFails(setDoc(doc(db, 'pictures/f2'), { to: 'p1' }));
    await assertFails(deleteDoc(doc(db, 'pictures/f1')));
    for (const c of [stranger(), visitor()]) { await assertFails(getDoc(doc(c.firestore(), 'pictures/f1'))); await assertFails(setDoc(doc(c.firestore(), 'pictures/f1'), { to: 'p2' }, { merge: true })); }
  });
  it('a member says who a face is, or takes it back; nothing else about it, and nobody outside', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'faces/f1'), { at: 1, event: 'e', pic: 'people/face-f1.jpg', guess: null, n: 2, to: null }));
    const db = household().firestore();
    await assertSucceeds(getDoc(doc(db, 'faces/f1')));
    for (const x of [{ to: 'p1' }, { to: 'new', name: 'Kim' }, { to: null }, { to: 'no' }]) await assertSucceeds(setDoc(doc(db, 'faces/f1'), x, { merge: true }));
    for (const x of [{ to: 5 }, { to: 'x'.repeat(41) }, { to: 'new', name: 'x'.repeat(41) }, { guess: 'p1' }, { pic: 'x' }]) await assertFails(setDoc(doc(db, 'faces/f1'), x, { merge: true }));
    await assertFails(setDoc(doc(db, 'faces/f2'), { to: 'p1' }));
    await assertFails(deleteDoc(doc(db, 'faces/f1')));
    for (const c of [stranger(), visitor()]) { await assertFails(getDoc(doc(c.firestore(), 'faces/f1'))); await assertFails(setDoc(doc(c.firestore(), 'faces/f1'), { to: 'p1' }, { merge: true })); }
  });
  it('a member keeps access times, in the right shape only', async () => {
    const db = household().firestore();
    await assertSucceeds(setDoc(doc(db, 'access/a1'), a));
    await assertSucceeds(setDoc(doc(db, 'access/a1'), { on: false }, { merge: true }));
    for (const x of [{ from: -1 }, { to: 1440 }, { days: 'Mon' }, { people: Array(21).fill('p') }, { on: 1 }, { extra: 1 }]) await assertFails(setDoc(doc(db, 'access/a2'), { ...a, ...x }));
  });
});
