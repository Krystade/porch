// Pipeline against the Firebase emulators with a fake camera (synthetic ffmpeg footage). No real Ring, no real push.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/store.ts';
import { Pusher, type SendFn } from '../src/push.ts';
import { Recorder, eventId } from '../src/pipeline.ts';
import { FakeCamera } from '../src/fake.ts';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('run through `npm run test:recorder` (needs the emulators)');
const store = new Store({ projectId: 'demo-porch', bucket: 'demo-porch.appspot.com' });
const sub = (n: string) => ({ endpoint: `https://web.push.apple.com/${n}`, keys: { p256dh: 'p', auth: 'a' } });

let sent: { endpoint: string; body: any }[];
let dead: Set<string>;
const send: SendFn = async (s, body) => {
  if (dead.has(s.endpoint)) throw Object.assign(new Error('gone'), { statusCode: 410 });
  sent.push({ endpoint: s.endpoint, body: JSON.parse(body) });
  return { statusCode: 201 };
};

async function wipe() {
  for (const c of ['events', 'status']) for (const d of (await store.db.collection(c).get()).docs) await d.ref.delete();
  for (const d of (await store.db.collectionGroup('devices').get()).docs) await d.ref.delete();
}

function setup(clipSeconds = 2) {
  const cam = new FakeCamera();
  const logs: string[] = [];
  const rec = new Recorder(store, new Pusher(store, send, (m) => logs.push(m)), { tmpDir: join(tmpdir(), 'porch-test'), clipSeconds, log: (m) => logs.push(m) });
  rec.attach(cam);
  return { cam, rec, logs };
}
const events = async () => (await store.db.collection('events').get()).docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
const until = async (f: () => Promise<boolean>, ms = 20_000) => { const t = Date.now(); while (!(await f())) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 100)); } };

beforeEach(async () => {
  sent = []; dead = new Set();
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
    expect(e.clip).toBe(`events/${e.id}/clip.mp4`);
    expect(e.snapshot).toBe(`events/${e.id}/snapshot.jpg`);
    const clip = await store.download(e.clip);
    expect(clip.subarray(4, 8).toString()).toBe('ftyp');
    expect(clip.indexOf('moov')).toBeLessThan(clip.indexOf('mdat'));   // faststart: playable before it fully loads
    expect((await store.download(e.snapshot)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(sent.map((s) => s.endpoint).sort()).toEqual([sub('alice').endpoint, sub('bob').endpoint]);
    expect(sent[0].body).toMatchObject({ kind: 'ring', title: 'Someone rang', tag: e.id, url: `/porch/?e=${e.id}` });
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

describe('cleanup', () => {
  it('deletes events and files older than the retention, keeps newer ones', async () => {
    const now = Date.now(), old = now - 31 * 86_400_000;
    for (const [id, at] of [['old', old], ['new', now]] as const) {
      await store.createEvent(id, { kind: 'ring', at, camera: 'Front Door', cameraId: 'x', status: 'ready', tags: [] });
      await store.upload(`events/${id}/snapshot.jpg`, Buffer.from([1]), 'image/jpeg');
    }
    expect(await store.cleanup(30, now)).toBe(1);
    expect((await events()).map((e) => e.id)).toEqual(['new']);
    await expect(store.download('events/old/snapshot.jpg')).rejects.toThrow();
    expect(await store.download('events/new/snapshot.jpg')).toHaveLength(1);
  });
});

describe('ids', () => {
  it('sort by time', () => {
    expect(eventId(Date.UTC(2026, 11, 20, 22, 12, 3, 7), 'cam')).toBe('20261220-221203007-cam');
    expect(eventId(1000, 'c') < eventId(2000, 'c')).toBe(true);
  });
});
