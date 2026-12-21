// Firestore + Storage rules against the emulators (npm run test:rules). Synthetic data only.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';
import { ref, getBytes, uploadBytes } from 'firebase/storage';

let env: RulesTestEnvironment;
const sub = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'x', auth: 'y' } };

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
    await setDoc(doc(db, 'members/alice'), { name: 'Alice', email: 'a@example.com' });
    await setDoc(doc(db, 'members/bob'), { name: 'Bob', email: 'b@example.com' });
    await setDoc(doc(db, 'members/bob/devices/d1'), { subscription: sub, rings: true, motion: false });
    await setDoc(doc(db, 'events/e1'), { kind: 'ring', at: 1, status: 'ready' });
    await setDoc(doc(db, 'status/recorder'), { at: 1 });
    await uploadBytes(ref(ctx.storage(), 'events/e1/snapshot.jpg'), new Uint8Array([1, 2, 3]));
  });
});

const as = (uid: string | null) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext());

describe('firestore', () => {
  it('members read events and status', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(getDoc(doc(db, 'events/e1')));
    await assertSucceeds(getDocs(collection(db, 'events')));
    await assertSucceeds(getDoc(doc(db, 'status/recorder')));
  });
  it('a signed-in stranger and a signed-out visitor read nothing', async () => {
    for (const ctx of [as('mallory'), as(null)]) {
      const db = ctx.firestore();
      await assertFails(getDoc(doc(db, 'events/e1')));
      await assertFails(getDoc(doc(db, 'status/recorder')));
      await assertFails(getDoc(doc(db, 'members/alice')));
    }
  });
  it('nobody writes events, status or members from a client', async () => {
    const db = as('alice').firestore();
    await assertFails(setDoc(doc(db, 'events/e2'), { kind: 'ring' }));
    await assertFails(setDoc(doc(db, 'events/e1'), { kind: 'motion' }, { merge: true }));
    await assertFails(deleteDoc(doc(db, 'events/e1')));
    await assertFails(setDoc(doc(db, 'status/recorder'), { at: 2 }));
    await assertFails(setDoc(doc(db, 'members/alice'), { name: 'X' }));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'members/mallory'), { name: 'M' }));
  });
  it('a member writes, reads and deletes only their own devices', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'members/alice/devices/p'), { subscription: sub, rings: true, motion: true, ua: 'iPhone', updatedAt: 1 }));
    await assertSucceeds(getDoc(doc(db, 'members/alice/devices/p')));
    await assertSucceeds(deleteDoc(doc(db, 'members/alice/devices/p')));
    await assertFails(getDoc(doc(db, 'members/bob/devices/d1')));
    await assertFails(setDoc(doc(db, 'members/bob/devices/d1'), { subscription: sub, rings: false, motion: false }));
    await assertFails(deleteDoc(doc(db, 'members/bob/devices/d1')));
  });
  it('a device must look like a push subscription', async () => {
    const db = as('alice').firestore();
    await assertFails(setDoc(doc(db, 'members/alice/devices/p'), { subscription: sub, rings: 'yes', motion: true }));
    await assertFails(setDoc(doc(db, 'members/alice/devices/p'), { subscription: sub, rings: true, motion: true, admin: true }));
    await assertFails(setDoc(doc(db, 'members/alice/devices/p'), { subscription: { endpoint: 'http://evil' }, rings: true, motion: true }));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'members/mallory/devices/p'), { subscription: sub, rings: true, motion: true }));
  });
});

describe('alert switches', () => {
  it('packages/summary are optional booleans on a device, nothing else new', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'members/alice/devices/d9'), { subscription: sub, rings: true, motion: false, packages: true, summary: false, peopleOnly: true }));
    await assertSucceeds(setDoc(doc(db, 'members/alice/devices/d8'), { subscription: sub, rings: true, motion: false }));
    await assertFails(setDoc(doc(db, 'members/alice/devices/d7'), { subscription: sub, rings: true, motion: false, packages: 'yes' }));
    await assertFails(setDoc(doc(db, 'members/alice/devices/d6'), { subscription: sub, rings: true, motion: false, everything: true }));
  });
});

describe('live view signalling', () => {
  const offer = { by: 'alice', offer: 'v=0', at: 5, state: 'offer' };
  it('a member posts an offer, reads it back and ends it', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'live/s1'), offer));
    await assertSucceeds(getDoc(doc(db, 'live/s1')));
    await assertSucceeds(setDoc(doc(db, 'live/s1'), { state: 'end' }, { merge: true }));
  });
  it('no offers as someone else, no forged answers, no reading others, strangers locked out', async () => {
    await assertFails(setDoc(doc(as('alice').firestore(), 'live/s1'), { ...offer, by: 'bob' }));
    await assertFails(setDoc(doc(as('alice').firestore(), 'live/s1'), { ...offer, state: 'answer' }));
    await assertFails(setDoc(doc(as('alice').firestore(), 'live/s1'), { ...offer, extra: 1 }));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'live/s1'), { ...offer, by: 'mallory' }));
    await assertSucceeds(setDoc(doc(as('alice').firestore(), 'live/s1'), offer));
    await assertFails(setDoc(doc(as('alice').firestore(), 'live/s1'), { state: 'answer', answer: 'x' }, { merge: true }));
    await assertFails(getDoc(doc(as('bob').firestore(), 'live/s1')));
    await assertFails(setDoc(doc(as('bob').firestore(), 'live/s1'), { state: 'end' }, { merge: true }));
    await assertFails(deleteDoc(doc(as('alice').firestore(), 'live/s1')));
  });
});

describe('keeping clips', () => {
  it('a member keeps and unkeeps a clip, signed with their own uid', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: 'alice', keptAt: 5 }, { merge: true }));
    await assertSucceeds(setDoc(doc(db, 'events/e1'), { kept: false }, { merge: true }));
  });
  it('nothing else about an event can change, nobody can keep as someone else, strangers cannot keep', async () => {
    const db = as('alice').firestore();
    await assertFails(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: 'bob', keptAt: 5 }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/e1'), { kept: true, keptBy: 'alice', keptAt: 5, status: 'failed' }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/e1'), { kept: 'yes', keptBy: 'alice', keptAt: 5 }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/e1'), { bytes: 0 }, { merge: true }));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'events/e1'), { kept: true, keptBy: 'mallory', keptAt: 5 }, { merge: true }));
    await assertFails(setDoc(doc(db, 'events/new'), { kept: true, keptBy: 'alice', keptAt: 5 }));
  });
});

describe('storage', () => {
  it('members read clips and snapshots', async () => {
    await assertSucceeds(getBytes(ref(as('alice').storage(), 'events/e1/snapshot.jpg')));
  });
  it('strangers and visitors cannot read them', async () => {
    await assertFails(getBytes(ref(as('mallory').storage(), 'events/e1/snapshot.jpg')));
    await assertFails(getBytes(ref(as(null).storage(), 'events/e1/snapshot.jpg')));
  });
  it('nobody uploads from a client', async () => {
    await assertFails(uploadBytes(ref(as('alice').storage(), 'events/e1/clip.mp4'), new Uint8Array([1])));
    await assertFails(uploadBytes(ref(as('alice').storage(), 'other/x.bin'), new Uint8Array([1])));
  });
});

describe('household mode', () => {
  it('a member sets home/away/off signed as themselves; nothing else in status is writable; strangers cannot', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'status/mode'), { mode: 'home', by: 'alice', at: 5 }));
    await assertSucceeds(setDoc(doc(db, 'status/mode'), { mode: 'disarmed', by: 'alice', at: 6 }));
    await assertFails(setDoc(doc(db, 'status/mode'), { mode: 'party', by: 'alice', at: 7 }));
    await assertFails(setDoc(doc(db, 'status/mode'), { mode: 'away', by: 'bob', at: 7 }));
    await assertFails(setDoc(doc(db, 'status/mode'), { mode: 'away', by: 'alice', at: 7, x: 1 }));
    await assertFails(setDoc(doc(db, 'status/recorder'), { at: 9 }));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'status/mode'), { mode: 'away', by: 'mallory', at: 7 }));
    await assertSucceeds(getDoc(doc(as('bob').firestore(), 'status/mode')));
  });
});

describe('snapshots', () => {
  it('members read stills (doc and file); nobody writes them; strangers read nothing', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'snaps/s1'), { at: 1, path: 'snaps/s1.jpg' });
      await uploadBytes(ref(ctx.storage(), 'snaps/s1.jpg'), new Uint8Array([1]));
    });
    await assertSucceeds(getDoc(doc(as('alice').firestore(), 'snaps/s1')));
    await assertSucceeds(getBytes(ref(as('alice').storage(), 'snaps/s1.jpg')));
    await assertFails(setDoc(doc(as('alice').firestore(), 'snaps/s2'), { at: 2 }));
    await assertFails(uploadBytes(ref(as('alice').storage(), 'snaps/s2.jpg'), new Uint8Array([1])));
    await assertFails(getDoc(doc(as('mallory').firestore(), 'snaps/s1')));
    await assertFails(getBytes(ref(as('mallory').storage(), 'snaps/s1.jpg')));
  });
});

describe('test alerts', () => {
  it('a member asks for a test alert signed as themselves, reads it back, and can watch it after the PC deletes it', async () => {
    const db = as('alice').firestore();
    await assertSucceeds(setDoc(doc(db, 'pushtest/dev1'), { by: 'alice', at: 5 }));
    await assertSucceeds(getDoc(doc(db, 'pushtest/dev1')));
    await assertSucceeds(setDoc(doc(db, 'pushtest/dev1'), { by: 'alice', at: 6 }));   // asking again
    await assertSucceeds(getDoc(doc(db, 'pushtest/gone')));                             // no such request: nothing to leak
  });
  it('no requests as someone else or with extra fields, no reading or overwriting others, no deletes, strangers locked out', async () => {
    const db = as('alice').firestore();
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: 'bob', at: 5 }));
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: 'alice', at: 5, url: 'https://evil' }));
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: 'alice', at: '5' }));
    await assertFails(setDoc(doc(db, 'pushtest/dev1'), { by: 'alice' }));
    await assertSucceeds(setDoc(doc(as('bob').firestore(), 'pushtest/bobs'), { by: 'bob', at: 5 }));
    await assertFails(getDoc(doc(db, 'pushtest/bobs')));
    await assertFails(setDoc(doc(db, 'pushtest/bobs'), { by: 'alice', at: 6 }));
    await assertFails(deleteDoc(doc(as('bob').firestore(), 'pushtest/bobs')));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'pushtest/m'), { by: 'mallory', at: 5 }));
    await assertFails(setDoc(doc(as(null).firestore(), 'pushtest/x'), { by: 'x', at: 5 }));
    await assertFails(getDoc(doc(as('mallory').firestore(), 'pushtest/gone')));
  });
});

describe('live view relay and diagnostics', () => {
  it('members read status/ice and status/live; nobody writes them; strangers read neither', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'status/ice'), { iceServers: [{ urls: 'turn:t.example:3478', username: 'u', credential: 'c' }], expires: 9 });
      await setDoc(doc(ctx.firestore(), 'status/live'), { ready: true, at: 1 });
    });
    await assertSucceeds(getDoc(doc(as('alice').firestore(), 'status/ice')));
    await assertSucceeds(getDoc(doc(as('alice').firestore(), 'status/live')));
    await assertFails(setDoc(doc(as('alice').firestore(), 'status/ice'), { iceServers: [], expires: 1 }));
    await assertFails(setDoc(doc(as('alice').firestore(), 'status/live'), { ready: false, at: 2 }));
    await assertFails(getDoc(doc(as('mallory').firestore(), 'status/ice')));
    await assertFails(getDoc(doc(as(null).firestore(), 'status/ice')));
  });
  const log = { by: 'alice', at: 5, live: 's1', result: 'error', reason: 'answer-timeout', error: 'x', ms: 100, reconnects: 0,
    phases: { written: 1 }, local: { host: 1, srflx: 1, relay: 0 }, remote: {}, pair: 'srflx/host', turn: false, standalone: true };
  it('a member writes one diagnostics record as themselves, and members read it', async () => {
    await assertSucceeds(setDoc(doc(as('alice').firestore(), 'livelog/l1'), log));
    await assertSucceeds(getDoc(doc(as('bob').firestore(), 'livelog/l1')));
  });
  it('no extra keys, no forged author, no huge text, no edits or deletes, strangers locked out', async () => {
    const db = as('alice').firestore();
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, sdp: 'v=0' }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, by: 'bob' }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, error: 'x'.repeat(301) }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, phases: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, i])) }));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { ...log, at: 'now' }));
    await assertSucceeds(setDoc(doc(db, 'livelog/l2'), log));
    await assertFails(setDoc(doc(db, 'livelog/l2'), { result: 'live' }, { merge: true }));
    await assertFails(deleteDoc(doc(db, 'livelog/l2')));
    await assertFails(setDoc(doc(as('mallory').firestore(), 'livelog/l3'), { ...log, by: 'mallory' }));
    await assertFails(getDoc(doc(as('mallory').firestore(), 'livelog/l2')));
  });
});
