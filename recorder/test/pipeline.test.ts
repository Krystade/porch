// Pipeline against the Firebase emulators with a fake camera (synthetic ffmpeg footage). No real Ring, no real push.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/store.ts';
import { Pusher, type SendFn } from '../src/push.ts';
import { runFfmpeg } from '../src/ffmpeg.ts';
import { Recorder, eventId } from '../src/pipeline.ts';
import { FakeCamera } from '../src/fake.ts';
import { captureSnaps, snapId } from '../src/snaps.ts';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('run through `npm run test:recorder` (needs the emulators)');
const store = new Store({ projectId: 'demo-porch', bucket: 'demo-porch.appspot.com' });
const sub = (n: string) => ({ endpoint: `https://web.push.apple.com/${n}`, keys: { p256dh: 'p', auth: 'a' } });

let sent: { endpoint: string; body: any }[];
let saved: number[];
let dead: Set<string>;
const send: SendFn = async (s, body) => {
  if (dead.has(s.endpoint)) throw Object.assign(new Error('gone'), { statusCode: 410 });
  sent.push({ endpoint: s.endpoint, body: JSON.parse(body) });
  return { statusCode: 201 };
};

async function wipe() {
  for (const c of ['events', 'status', 'snaps']) for (const d of (await store.db.collection(c).get()).docs) await d.ref.delete();
  for (const d of (await store.db.collectionGroup('devices').get()).docs) await d.ref.delete();
}

function setup(clipSeconds = 2) {
  const cam = new FakeCamera();
  const logs: string[] = [];
  const rec = new Recorder(store, new Pusher(store, send, (m) => logs.push(m)), { tmpDir: join(tmpdir(), 'porch-test'), clipSeconds, log: (m) => logs.push(m), onSaved: (b) => saved.push(b) });
  rec.attach(cam);
  return { cam, rec, logs };
}
const events = async () => (await store.db.collection('events').get()).docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
const until = async (f: () => Promise<boolean>, ms = 20_000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };

beforeEach(async () => {
  sent = []; dead = new Set(); saved = [];
  await wipe();
  await store.db.doc('members/alice/devices/phone').set({ subscription: sub('alice'), rings: true, motion: false });
  await store.db.doc('members/bob/devices/phone').set({ subscription: sub('bob'), rings: true, motion: true });
});

describe('pipeline', () => {
  it('a ring becomes a saved event with a clip and a snapshot, and pushes to everyone who wants rings', async () => {
    const { cam, rec } = setup();
    cam.emit({ kind: 'ring' });
    await until(async () => (await events()).length === 1);
    const [first] = await events();
    expect(first.status).toBe('recording');
    await rec.idle();
    const [e] = await events();
    expect(e).toMatchObject({ kind: 'ring', status: 'ready', camera: 'Front Door', durationS: 2 });
    const clipBytes = (await store.download(e.clip)).length, snapBytes = (await store.download(e.snapshot)).length;
    expect(e.bytes).toBe(clipBytes + snapBytes);   // the budget counts exactly what is stored
    expect(saved).toEqual([e.bytes]);
    expect(e.clip).toBe(`events/${e.id}/clip.mp4`);
    expect(e.snapshot).toBe(`events/${e.id}/snapshot.jpg`);
    const clip = await store.download(e.clip);
    expect(clip.subarray(4, 8).toString()).toBe('ftyp');
    expect(clip.indexOf('moov')).toBeLessThan(clip.indexOf('mdat'));   // faststart: playable before it fully loads
    expect((await store.download(e.snapshot)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(sent.map((s) => s.endpoint).sort()).toEqual([sub('alice').endpoint, sub('bob').endpoint]);
    expect(sent[0].body).toMatchObject({ kind: 'ring', title: 'Someone rang', tag: e.id, url: `/porch/?e=${e.id}&live=1` });
  });

  it('motion only pushes to people who turned motion on', async () => {
    const { cam, rec } = setup();
    cam.emit({ kind: 'motion' });
    await until(async () => sent.length > 0);
    await rec.idle();
    expect(sent.map((s) => s.endpoint)).toEqual([sub('bob').endpoint]);
  });

  it('a ring during a motion clip joins it: one event, now a ring, and the ring still pushes', async () => {
    const { cam, rec } = setup(3);
    cam.emit({ kind: 'motion' });
    await until(async () => (await events()).length === 1);
    cam.emit({ kind: 'ring', person: true });
    await until(async () => sent.length === 3);
    await rec.idle();
    const all = await events();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ kind: 'ring', status: 'ready', tags: ['person'] });
    expect(sent.map((s) => s.body.kind)).toEqual(['motion', 'ring', 'ring']);
  });

  it('a ring after the clip ended is a new event', async () => {
    const { cam, rec } = setup(1);
    cam.emit({ kind: 'ring', at: Date.now() });
    await until(async () => (await events()).length === 1);
    await rec.idle();
    cam.emit({ kind: 'ring', at: Date.now() + 5 });
    await until(async () => (await events()).length === 2);
    await rec.idle();
  });

  it('a stream that never starts marks the event failed with the reason', async () => {
    const { cam, rec } = setup();
    cam.failRecord = true;
    cam.emit({ kind: 'ring' });
    await until(async () => (await events()).length === 1);
    await rec.idle();
    const [e] = await events();
    expect(e).toMatchObject({ status: 'failed', error: 'fake: stream did not start' });
    expect(e.snapshot).toBeTruthy();   // the picture still saved
  });

  it('no snapshot from Ring → one is taken from the clip', async () => {
    const { cam, rec } = setup();
    cam.snapshot = async () => null as any;
    cam.emit({ kind: 'motion' });
    await until(async () => (await events()).length === 1);
    await rec.idle();
    const [e] = await events();
    expect(e.status).toBe('ready');
    expect((await store.download(e.snapshot)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('a dead subscription (410) is removed; the others still get it', async () => {
    dead.add(sub('alice').endpoint);
    const { cam, rec } = setup();
    cam.emit({ kind: 'ring' });
    await until(async () => sent.length === 1);
    await rec.idle();
    expect((await store.db.doc('members/alice/devices/phone').get()).exists).toBe(false);
    expect((await store.db.doc('members/bob/devices/phone').get()).exists).toBe(true);
  });
});

describe("Ring's own clip (plan/trial active)", () => {
  it('skips our stream, waits for Ring to finish saving, downloads and keeps its real length', async () => {
    const src = (await import('node:path')).join(tmpdir(), 'porch-test-src.mp4');
    await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=320x320:rate=10', '-t', '3', '-pix_fmt', 'yuv420p', src]);
    let polls = 0, streamed = false;
    const cam: any = {
      id: 'c9', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}),
      record: async () => { streamed = true; },
      cloudRecording: () => true,
      cloudClip: async () => (++polls < 3 ? null : { url: 'https://ring/x.mp4', durationS: 63 }),
    };
    const fetched: string[] = [];
    const rec = new Recorder(store, new Pusher(store, async () => ({ statusCode: 201 }), () => {}), {
      tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, cloudPollMs: 20, describeAt: [1e9],
      fetchFile: async (url, file) => { fetched.push(url); (await import('node:fs')).copyFileSync(src, file); },
    });
    rec.attach(cam);
    await (rec as any).handle(cam, { kind: 'ring', at: Date.now() });
    await rec.idle();
    const e = (await events())[0];
    expect(streamed).toBe(false);
    expect(fetched).toEqual(['https://ring/x.mp4']);
    expect(polls).toBe(3);
    expect(e).toMatchObject({ status: 'ready', durationS: 63, source: 'ring' });
    expect((await store.download(e.clip)).length).toBeGreaterThan(0);
  });
  it('a plan that ends mid-wait fails the event with a reason instead of waiting 10 min', async () => {
    let plan = true;
    const cam: any = { id: 'c8', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}),
      record: async () => {}, cloudRecording: () => plan, cloudClip: async () => { plan = false; return null; } };
    const rec = new Recorder(store, new Pusher(store, async () => ({ statusCode: 201 }), () => {}),
      { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, cloudPollMs: 10, describeAt: [1e9] });
    await (rec as any).handle(cam, { kind: 'motion', at: Date.now() });
    await rec.idle();
    expect((await events())[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('plan has ended') });
  });
});

describe('enrich', () => {
  it('keeps asking until the description arrives, merges tags, stops after', async () => {
    const rec = new Recorder(store, new Pusher(store, async () => ({ statusCode: 201 }), () => {}), { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, describeAt: [10, 60, 120, 400] });
    const at = Date.now();
    await store.createEvent('v1', { kind: 'motion', at, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: ['person'] });
    const answers: any[] = [null, { tags: ['package'], names: [], description: null }, { tags: ['package'], names: ['Alex'], description: 'Alex leaves a box.' }, 'never'];
    let calls = 0;
    const cam: any = { id: 'c1', name: 'Front Door', describe: async () => answers[calls++] };
    rec.enrich(cam, 'v1', 'motion', at);
    await new Promise((r) => setTimeout(r, 700));
    expect(calls).toBe(3);
    const e = await store.getEvent('v1');
    expect(e).toMatchObject({ tags: ['person', 'package'], names: ['Alex'], description: 'Alex leaves a box.' });
  });
});

describe('smart alerts', () => {
  const dev = (id: string, extra: object) => store.db.doc(`members/u1/devices/${id}`).set({ subscription: { endpoint: `https://push/${id}`, keys: { p256dh: 'x', auth: 'y' } }, rings: true, motion: true, ...extra });
  it('people-only phones skip plain motion, get it when a person is seen (now or from later labels), once; repeat motion within 2 min is merged', async () => {
    await dev('all', {}); await dev('ppl', { peopleOnly: true });
    const got: string[] = [];
    const cam: any = { id: 'c5', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}), record: async () => {},
      describe: async () => ({ tags: ['person'], names: ['Sam'], description: null }) };
    const rec = new Recorder(store, new Pusher(store, async (sub, body) => { if (sub.endpoint.startsWith('https://push/')) got.push(`${sub.endpoint.slice(13)}:${JSON.parse(body).title}`); return { statusCode: 201 }; }, () => {}),
      { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, describeAt: [30], clipSeconds: 0 });
    const t = Date.now();
    await (rec as any).handle(cam, { kind: 'motion', at: t });                  // plain motion
    await (rec as any).handle(cam, { kind: 'motion', at: t + 1000, person: true });   // same visit, a moment later
    await rec.idle();
    await new Promise((r) => setTimeout(r, 200));
    expect(got.sort()).toEqual(['all:Motion at the door', 'ppl:Person at the door']);
  });
});

describe('modes', () => {
  it('home: motion saved but no motion push, rings still push; off: motion not saved at all', async () => {
    await store.db.doc('members/u1/devices/m').set({ subscription: { endpoint: 'https://push/m', keys: { p256dh: 'x', auth: 'y' } }, rings: true, motion: true });
    const got: string[] = [];
    let mode: 'home' | 'away' | 'disarmed' = 'home';
    const cam: any = { id: 'c6', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}), record: async () => {} };
    const rec = new Recorder(store, new Pusher(store, async (sub, body) => { if (sub.endpoint === 'https://push/m') got.push(JSON.parse(body).title); return { statusCode: 201 }; }, () => {}),
      { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, describeAt: [1e9], clipSeconds: 0, mode: () => mode });
    const t = Date.now();
    await (rec as any).handle(cam, { kind: 'motion', at: t });
    await rec.idle();
    await (rec as any).handle(cam, { kind: 'ring', at: t + 5000 });
    await rec.idle();
    mode = 'disarmed';
    await (rec as any).handle(cam, { kind: 'motion', at: t + 9000 });
    await rec.idle();
    expect(got).toEqual(['Someone rang']);
    expect((await events()).map((e) => e.kind).sort()).toEqual(['motion', 'ring']);
  });
});

describe('packages and summary', () => {
  it('a package label pushes "delivered" to package phones only, then "still there?" when nobody came by', async () => {
    await store.db.doc('members/u1/devices/p').set({ subscription: { endpoint: 'https://push/pk', keys: { p256dh: 'x', auth: 'y' } }, rings: true, motion: false, packages: true });
    await store.db.doc('members/u1/devices/r').set({ subscription: { endpoint: 'https://push/r', keys: { p256dh: 'x', auth: 'y' } }, rings: true, motion: true });
    const got: string[] = [];
    const rec = new Recorder(store, new Pusher(store, async (sub, body) => { got.push(`${sub.endpoint} ${JSON.parse(body).title}`); return { statusCode: 201 }; }, () => {}),
      { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, describeAt: [0], packageCheckMs: 300 });
    const at = Date.now() - 120_000;
    await store.createEvent('pk1', { kind: 'motion', at, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [] });
    rec.enrich({ id: 'c1', name: 'Front Door', describe: async () => ({ tags: ['person', 'package'], names: [], description: 'A courier leaves a box.' }) } as any, 'pk1', 'motion', at);
    await new Promise((r) => setTimeout(r, 600));
    expect(got).toEqual(['https://push/pk Package delivered', 'https://push/pk Package still at the door?']);
  });
  const parcels = async (judged: object[], tags: string[] = [], device = {}, cam = {}) => {
    await store.db.doc('members/u1/devices/p').set({ subscription: { endpoint: 'https://push/pk', keys: { p256dh: 'x', auth: 'y' } }, rings: false, motion: false, packages: true, ...device });
    const got: string[] = [];
    const rec = new Recorder(store, new Pusher(store, async (_s, body) => { got.push(JSON.parse(body).title); return { statusCode: 201 }; }, () => {}),
      { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, packageCheckMs: 400, nearDoor: async () => judged.shift() as any });
    const at = Date.now() - 120_000, n = judged.length;
    await store.createEvent('pl1', { kind: 'motion', at, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags });
    for (let i = 0; i < n; i++) await (rec as any).judgeNear({ id: 'c1', name: 'Front Door', ...cam }, 'pl1', at, 'x.mp4');
    await new Promise((r) => setTimeout(r, 800));
    return { got, tags: (await store.getEvent('pl1'))!.tags };
  };
  it('a parcel seen on the floor alerts and is labelled, without waiting for Ring', async () => {
    expect(await parcels([{ reach: 1, left: 90, opened: false, parcel: 'left' }])).toEqual({ got: ['Package delivered', 'Package still at the door?'], tags: ['package'] });
  });
  it('once the door opened, nobody is asked whether it is still there', async () => {
    expect((await parcels([{ reach: 1, left: 90, opened: false, parcel: 'left' }, { reach: 1, left: 0, opened: true, parcel: null }])).got).toEqual(['Package delivered']);
  });
  it('a parcel Ring already told about is not announced twice', async () => {
    expect((await parcels([{ reach: 1, left: 90, opened: false, parcel: 'left' }], ['package'])).got).toEqual([]);
  });
  it('says so when one is taken while the door stayed shut', async () => {
    expect((await parcels([{ reach: 1, left: 90, opened: false, parcel: 'left' }, { reach: 1, left: 90, opened: false, parcel: 'taken' }])).got).toEqual(['Package delivered', 'Package picked up']);
  });
  it('one nobody was told about is not reported as picked up', async () => {
    expect((await parcels([{ reach: 1, left: 90, opened: false, parcel: 'taken' }])).got).toEqual([]);
  });
  it('without the plan, "Only people" phones hear of whoever walks by the camera, and not of an empty porch', async () => {
    const only = { packages: false, motion: true, peopleOnly: true }, over = { cloudRecording: () => false };
    expect(await parcels([{ reach: 0.7, left: 0 }], [], only, over)).toEqual({ got: ['Person at the door'], tags: ['person'] });
  });
  it('without the plan, a clip nobody walks through stays quiet', async () => {
    expect(await parcels([{ reach: 0, left: 0 }], [], { packages: false, motion: true, peopleOnly: true }, { cloudRecording: () => false })).toEqual({ got: [], tags: [] });
  });
  it('with the plan, Ring says who is a person', async () => {
    expect(await parcels([{ reach: 0.7, left: 0 }], [], { packages: false, motion: true, peopleOnly: true }, { cloudRecording: () => true })).toEqual({ got: [], tags: [] });
  });
  it('summary text', async () => {
    const { summaryText } = await import('../src/summary.ts');
    const e = (kind: 'ring' | 'motion', tags: string[] = [], names: string[] = []) => ({ kind, at: 0, camera: '', cameraId: '', status: 'ready' as const, tags, names });
    expect(summaryText([])).toBeNull();
    expect(summaryText([e('ring'), e('ring', ['package']), e('motion', [], ['Sam'])])).toBe('2 rings · 1 motion · 1 package — Sam');
    expect(summaryText([{ ...e('motion', [], ['Sam']), people: ['p1', 'p2', 'p9'] }], new Map([['p1', 'Sam'], ['p2', 'Alex']]))).toBe('1 motion — Sam, Alex');
  });
});

describe('backfill', () => {
  it('adds "missed" rows only for visits between the last heartbeat and this start, once', async () => {
    const rec = new Recorder(store, new Pusher(store, async () => ({ statusCode: 201 }), () => {}), { tmpDir: join(tmpdir(), 'porch-test'), log: () => {} });
    const T = 1_000_000_000_000, m = 60_000;
    // Recorded live 10 s after Ring's own start time: must not come back as a "missed" duplicate.
    await store.createEvent('live', { kind: 'motion', at: T + 40 * m + 10_000, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [] });
    const cam: any = { id: 'c1', name: 'Front Door', pastEvents: async () => [
      { kind: 'ring', at: T + 15 * m }, { kind: 'motion', at: T + 25 * m }, { kind: 'motion', at: T - m },
      { kind: 'ring', at: T + 35 * m + 1 }, { kind: 'motion', at: T + 40 * m }] };
    expect(await rec.backfill(cam, T, T + 50 * m)).toBe(3);
    expect(await rec.backfill(cam, T, T + 50 * m)).toBe(0);
    const ev = (await events()).map((e) => `${e.kind}/${e.status}/${(e.at - T) / m | 0}`).sort();
    expect(ev).toEqual(['motion/missed/25', 'motion/ready/40', 'ring/missed/15', 'ring/missed/35']);
  });
});

describe('storage budget', () => {
  const put = async (id: string, at: number, bytes: number, kept = false) => {
    await store.createEvent(id, { kind: 'ring', at, camera: 'Front Door', cameraId: 'x', status: 'ready', tags: [], bytes, ...(kept ? { kept: true } : {}) });
    await store.upload(`events/${id}/snapshot.jpg`, Buffer.from([1]), 'image/jpeg');
  };
  it('deletes the oldest unkept clips until under the cap, never a kept one, and reports the totals', async () => {
    const t = Date.now() - 10 * 86_400_000;
    await put('a-oldest-kept', t, 400, true);
    await put('b-old', t + 1, 300);
    await put('c-mid', t + 2, 300);
    await put('d-new', t + 3, 300);
    const r = await store.enforceBudget({ maxBytes: 700, keptMaxBytes: 1000 });   // 900 unkept: trims to under 630 (90%)
    expect(r).toEqual({ deleted: 1, rollingBytes: 600, keptBytes: 400 });
    expect((await events()).map((e) => e.id)).toEqual(['a-oldest-kept', 'c-mid', 'd-new']);
    await expect(store.download('events/b-old/snapshot.jpg')).rejects.toThrow();
    const st = (await store.db.doc('status/storage').get()).data()!;
    expect(st).toMatchObject({ rollingBytes: 600, keptBytes: 400, snapBytes: 0, limitBytes: 700, keptLimitBytes: 1000, oldestAt: t + 2 });
  });
  it('the hourly snaps count toward the cap', async () => {
    const t = Date.now() - 86_400_000;
    await put('a', t, 300); await put('b', t + 1, 300);
    await store.db.doc('snaps/s1').set({ at: t, cameraId: 'x', path: 'snaps/s1.jpg', bytes: 150 });
    expect(await store.enforceBudget({ maxBytes: 700, keptMaxBytes: 1000 })).toEqual({ deleted: 1, rollingBytes: 450, keptBytes: 0 });
    expect((await store.db.doc('status/storage').get()).data()).toMatchObject({ snapBytes: 150, rollingBytes: 450 });
  });
  it('kept clips over their cap: the newest keep is undone on the PC, and the kept total stays current', async () => {
    const t = Date.now();
    await put('k1', t, 400, true); await put('k2', t + 1, 400, true);
    await store.updateEvent('k1', { keptAt: 1 }); await store.updateEvent('k2', { keptAt: 2 });
    const stop = store.watchKept(1000, () => {});
    await until(async () => (await store.db.doc('status/storage').get()).data()?.keptBytes === 800);
    await store.db.doc('events/b-new').set({ kind: 'ring', at: t + 2, camera: 'Front Door', cameraId: 'x', status: 'ready', tags: [], bytes: 400, kept: true, keptAt: 3 });
    await until(async () => (await store.getEvent('b-new'))?.kept === false);
    await until(async () => (await store.db.doc('status/storage').get()).data()?.keptBytes === 800);
    stop();
    expect((await store.getEvent('k1'))?.kept).toBe(true);
    expect((await store.getEvent('k2'))?.kept).toBe(true);
  });
  it('under the cap nothing goes; an optional day limit still trims unkept clips', async () => {
    const now = Date.now();
    await put('old-kept', now - 40 * 86_400_000, 10, true);
    await put('old', now - 40 * 86_400_000 + 1, 10);
    await put('new', now, 10);
    expect((await store.enforceBudget({ maxBytes: 1e9, keptMaxBytes: 1e9 })).deleted).toBe(0);
    expect((await store.enforceBudget({ maxBytes: 1e9, keptMaxBytes: 1e9, maxDays: 30 }, now)).deleted).toBe(1);
    expect((await events()).map((e) => e.id)).toEqual(['new', 'old-kept'].sort());
  });
});

describe('event docs', () => {
  it('a second create of the same event fails instead of resetting it', async () => {
    const doc = { kind: 'ring' as const, at: 1, camera: 'Front Door', cameraId: 'x', status: 'recording' as const, tags: [] };
    await store.createEvent('same', doc);
    await store.updateEvent('same', { status: 'ready', clip: 'events/same/clip.mp4' });
    const { isAlreadyExists } = await import('../src/store.ts');
    const e = await store.createEvent('same', doc).catch((x) => x);
    expect(isAlreadyExists(e)).toBe(true);
    expect(await store.getEvent('same')).toMatchObject({ status: 'ready', clip: 'events/same/clip.mp4' });
    expect((await store.eventsWithStatus('ready')).map((x) => x.id)).toEqual(['same']);
  });
});

describe('ids', () => {
  it('sort by time', () => {
    expect(eventId(Date.UTC(2026, 11, 20, 22, 12, 3, 7), 'cam')).toBe('20261220-221203007-cam');
    expect(eventId(1000, 'c') < eventId(2000, 'c')).toBe(true);
  });
});

describe('snapshot capture', () => {
  it('saves a still per camera, skips a camera that gives none, and drops stills older than 14 days', async () => {
    const old = Date.now() - 15 * 86_400_000;
    await store.upload(`snaps/${snapId('c1', old)}.jpg`, Buffer.from([1]), 'image/jpeg');
    await store.db.doc(`snaps/${snapId('c1', old)}`).set({ at: old, cameraId: 'c1', path: `snaps/${snapId('c1', old)}.jpg` });
    const ok: any = { id: 'c1', name: 'Front Door', snapshot: async () => Buffer.from([0xff, 0xd8, 1, 2]) };
    const asleep: any = { id: 'c2', name: 'Back', snapshot: async () => { throw new Error('busy'); } };
    const logs: string[] = [];
    await captureSnaps(store, [ok, asleep], (m) => logs.push(m));
    const docs = (await store.db.collection('snaps').get()).docs.map((d) => d.data());
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ cameraId: 'c1', bytes: 4 });
    expect((await store.download(docs[0].path)).length).toBe(4);
    await expect(store.download(`snaps/${snapId('c1', old)}.jpg`)).rejects.toThrow();
    expect(logs.join('\n')).toMatch(/Back: none/);
  });
});

describe('unusual activity alert', () => {
  it('a 3 AM motion at a daytime door is marked unusual; Home mode keeps it quiet, and in Away only motion phones (not people-only) hear it', async () => {
    const dev = (id: string, extra: object) => store.db.doc(`members/u1/devices/${id}`).set({ subscription: { endpoint: `https://push/${id}`, keys: { p256dh: 'x', auth: 'y' } }, ...extra });
    await dev('ppl', { rings: false, motion: true, peopleOnly: true }); await dev('rings', { rings: true, motion: false }); await dev('none', { rings: false, motion: false });
    const night = new Date(); night.setHours(3, 0, 0, 0);
    for (let d = 1; d <= 20; d++) for (const h of [9, 13, 17]) {
      const t = new Date(night.getTime() - d * 86_400_000); t.setHours(h);
      await store.db.doc(`events/old-${d}-${h}`).set({ kind: 'motion', at: t.getTime(), camera: 'Front Door', cameraId: 'c7', status: 'ready' });
    }
    const got: string[] = [];
    const cam: any = { id: 'c7', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}), record: async () => {} };
    let mode = 'home';
    const rec = new Recorder(store, new Pusher(store, async (sub, body) => { if (sub.endpoint.startsWith('https://push/')) got.push(`${sub.endpoint.slice(13)}:${JSON.parse(body).title}`); return { statusCode: 201 }; }, () => {}),
      { tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, describeAt: [1e9], clipSeconds: 0, mode: () => mode, now: () => night.getTime() + 60_000 } as any);
    await (rec as any).handle(cam, { kind: 'motion', at: night.getTime() });
    await rec.idle();
    expect(got).toEqual([]);
    expect((await store.db.collection('events').where('unusual', '==', true).get()).size).toBe(1);
    mode = 'away';
    await dev('all', { rings: true, motion: true });
    await (rec as any).handle(cam, { kind: 'motion', at: night.getTime() + 10 * 60_000 });
    await rec.idle();
    expect(got).toEqual(['all:Unusual activity at the door']);
  });
});

describe('hearing clips', () => {
  it('adds sound labels and a ring transcript; a knock on a motion alerts ring phones like a ring; listening never fails the clip', async () => {
    await store.db.doc('members/u1/devices/r').set({ subscription: { endpoint: 'https://push/r', keys: { p256dh: 'x', auth: 'y' } }, rings: true, motion: false });
    const got: string[] = [];
    const heardWith: boolean[] = [];
    const cam: any = { id: 'c3', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}),
      record: async (f: string) => { await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x160:rate=5', '-t', '1', '-pix_fmt', 'yuv420p', f]); } };
    let n = 0;
    const rec = new Recorder(store, new Pusher(store, async (sub, body) => { if (sub.endpoint === 'https://push/r') got.push(JSON.parse(body).title); return { statusCode: 201 }; }, () => {}), {
      tmpDir: join(tmpdir(), 'porch-test'), log: () => {}, describeAt: [1e9], clipSeconds: 1, mergeAlertsMs: 0,
      listen: async (_clip, transcribe) => { heardWith.push(transcribe); if (++n === 3) throw new Error('model gone');
        return transcribe ? { tags: ['voices'], transcript: 'package for 12' } : { tags: ['knock', 'dog'], transcript: null }; },
    });
    const t = Date.now();
    await (rec as any).handle(cam, { kind: 'ring', at: t }); await rec.idle();
    await (rec as any).handle(cam, { kind: 'motion', at: t + 60_000 }); await rec.idle();
    await (rec as any).handle(cam, { kind: 'motion', at: t + 120_000 }); await rec.idle();
    const es = (await events()).sort((a, b) => a.at - b.at);
    expect(heardWith).toEqual([true, false, false]);
    expect(es[0]).toMatchObject({ kind: 'ring', transcript: 'package for 12', status: 'ready' });
    expect(es[0].tags).toContain('voices');
    expect(es[1].tags).toEqual(expect.arrayContaining(['knock', 'dog']));
    expect(es[2]).toMatchObject({ status: 'ready' });
    expect(got).toEqual(['Someone rang', 'Someone knocked']);
  });
  it('nothing notable heard is a no-op, not a failed Firestore update', async () => {
    await store.db.doc('events/quiet').set({ kind: 'motion', at: 1, status: 'ready', tags: ['person'] });
    await expect(store.addTags('quiet', [], {})).resolves.toBeUndefined();
    await expect(store.addTags('quiet', [], { transcript: undefined })).resolves.toBeUndefined();
    expect((await store.db.doc('events/quiet').get()).data()).toMatchObject({ status: 'ready', tags: ['person'] });
  });
});
