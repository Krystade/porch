// Pipeline behaviour that needs no emulator: an in-memory stand-in for the Firestore/Storage store, synthetic ffmpeg
// footage, no real Ring and no real push.
import { copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pusher } from '../src/push.ts';
import { runFfmpeg } from '../src/ffmpeg.ts';
import { Recorder, eventId } from '../src/pipeline.ts';
import { overKept, planTrim, type EventDoc } from '../src/store.ts';

const err = (msg: string, code: number) => Object.assign(new Error(msg), { code });

class MemStore {
  docs = new Map<string, any>();
  devs: any[] = [];
  /** Failures to inject, counted down per call. `createLands` writes the doc and then fails (a lost response). */
  fail: { create?: number; createLands?: number; getEvent?: number; addTags?: number } = {};
  db = {} as any;
  private take(k: keyof MemStore['fail']) { if (this.fail[k]) { this.fail[k]!--; return true; } return false; }
  async createEvent(id: string, e: EventDoc) {
    if (this.take('create')) throw err('14 UNAVAILABLE: no connection', 14);
    if (this.docs.has(id)) throw err('6 ALREADY_EXISTS: Document already exists', 6);
    this.docs.set(id, structuredClone(e));
    if (this.take('createLands')) throw err('4 DEADLINE_EXCEEDED', 4);
  }
  async updateEvent(id: string, patch: Record<string, unknown>) {
    const d = this.docs.get(id);
    if (!d) throw err('5 NOT_FOUND', 5);
    Object.assign(d, patch);
  }
  async addTags(id: string, tags: string[], extra: Record<string, unknown> = {}) {
    if (this.take('addTags')) throw err('14 UNAVAILABLE', 14);
    const d = this.docs.get(id);
    if (!d) throw err('5 NOT_FOUND', 5);
    d.tags = [...new Set([...(d.tags ?? []), ...tags])];
    Object.assign(d, extra);
  }
  async getEvent(id: string) {
    if (this.take('getEvent')) throw err('14 UNAVAILABLE: read failed', 14);
    return this.docs.has(id) ? structuredClone(this.docs.get(id)) : undefined;
  }
  async eventsBetween(from: number, to: number) { return [...this.docs.values()].filter((e) => e.at >= from && e.at <= to).map((e) => structuredClone(e)); }
  async eventsWithStatus(s: string) { return [...this.docs].filter(([, e]) => e.status === s).map(([id, e]) => ({ id, ...structuredClone(e) })); }
  async upload(path: string) { return path; }
  async devices() { return this.devs; }
  async deleteDoc() {}
  byKind() { return [...this.docs.values()].map((e) => `${e.kind}/${e.status}`).sort(); }
}

const dir = mkdtempSync(join(tmpdir(), 'porch-unit-'));
const src = join(dir, 'ring.mp4');
beforeAll(async () => { await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x160:rate=5', '-t', '1', '-pix_fmt', 'yuv420p', src]); }, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function setup(o: Record<string, unknown> = {}) {
  const store = new MemStore();
  const sent: { to: string; title: string; url: string }[] = [];
  const logs: string[] = [];
  const pusher = new Pusher(store as any, async (sub, body) => { const p = JSON.parse(body); sent.push({ to: sub.endpoint.split('/').pop()!, title: p.title, url: p.url }); return { statusCode: 201 }; });
  const rec = new Recorder(store as any, pusher, { tmpDir: join(dir, 'tmp'), log: (m) => logs.push(m), describeAt: [1e9], clipSeconds: 0, retryDelays: [5, 5],
    pastTries: [0], cloudPollMs: 5, fetchFile: async (_u, f) => copyFileSync(src, f), ...o });
  const device = (name: string, extra: object) => store.devs.push({ path: `members/u/devices/${name}`, uid: 'u', subscription: { endpoint: `https://push/${name}`, keys: { p256dh: 'x', auth: 'y' } }, ...extra });
  return { store, sent, logs, rec, device };
}
const camera = (o: Record<string, unknown> = {}): any => {
  const c: any = { id: 'c1', name: 'Front Door', onEvent: () => {}, snapshot: async () => null, health: async () => ({}), recorded: 0,
    record: async () => { c.recorded++; }, ...o };
  return c;
};
const ringClip = { url: 'https://ring.example/clip.mp4', durationS: 41 };

describe('unusual activity follows each phone\'s settings', () => {
  it('Home mode silences unusual motion, "Only people" phones skip it, and an unusual ring still alerts ring phones', async () => {
    const night = new Date(); night.setHours(3, 0, 0, 0);
    let mode: 'home' | 'away' = 'home';
    const { store, sent, rec, device } = setup({ mode: () => mode, now: () => night.getTime() + 60_000 });
    for (let d = 1; d <= 20; d++) for (const h of [9, 13, 17]) {
      const t = new Date(night.getTime() - d * 86_400_000); t.setHours(h);
      store.docs.set(`old-${d}-${h}`, { kind: 'motion', at: t.getTime(), camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [] });
    }
    device('all', { rings: true, motion: true }); device('ppl', { rings: false, motion: true, peopleOnly: true }); device('rings', { rings: true, motion: false });
    const cam = camera();
    await rec.handle(cam, { kind: 'motion', at: night.getTime() });
    await rec.idle();
    expect(sent).toEqual([]);
    expect(store.docs.get(eventId(night.getTime(), 'c1'))).toMatchObject({ unusual: true });
    mode = 'away';
    await rec.handle(cam, { kind: 'motion', at: night.getTime() + 10 * 60_000 });
    await rec.idle();
    expect(sent.map((s) => `${s.to}:${s.title}`)).toEqual(['all:Unusual activity at the door']);
    sent.length = 0;
    mode = 'home';
    const ringAt = night.getTime() + 3 * 3600_000;   // 6 AM: no visits near that hour either
    await rec.handle(cam, { kind: 'ring', at: ringAt });
    await rec.idle();
    expect(sent.map((s) => `${s.to}:${s.title}`).sort()).toEqual(['all:Someone rang — unusual for this time', 'rings:Someone rang — unusual for this time']);
    expect(sent[0].url).toBe(`/porch/?e=${eventId(ringAt, 'c1')}&live=1`);
  });
});

describe('"Only near the door" phones', () => {
  const people = (o: Record<string, unknown> = {}) => {
    const s = setup({ clipSeconds: 1, nearDoor: async () => ({ reach: verdict ? 1 : 0.6, left: 0 }), ...o });
    s.device('all', { rings: true, motion: true }); s.device('near', { rings: true, motion: true, nearOnly: true }); s.device('both', { rings: false, motion: true, nearOnly: true, peopleOnly: true });
    s.device('ppl', { rings: false, motion: true, peopleOnly: true });
    return s;
  };
  const cam = () => camera({ record: async (f: string) => { copyFileSync(src, f); } });
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const got = (sent: { to: string; title: string }[]) => sent.map((s) => `${s.to}:${s.title}`).sort();
  let verdict = false;
  it('hear nothing of a passer-by; the others still do', async () => {
    verdict = false;
    const { sent, rec } = people();
    await rec.handle(cam(), { kind: 'motion', at: Date.now(), person: true });
    await rec.idle(); await settle();
    expect(got(sent)).toEqual(['all:Motion at the door', 'ppl:Person at the door']);
  });
  it('are alerted when someone comes up to the door, even right after a passer-by', async () => {
    verdict = false;
    const { sent, rec } = people();
    const t = Date.now();
    await rec.handle(cam(), { kind: 'motion', at: t - 40_000 });
    await rec.idle(); await settle();
    sent.length = 0; verdict = true;
    await rec.handle(cam(), { kind: 'motion', at: t });
    await rec.idle(); await settle();
    expect(got(sent)).toEqual(['near:Someone at the door']);   // 'all' was told 40 s ago
    sent.length = 0;
    await rec.handle(cam(), { kind: 'motion', at: t + 30_000 });
    await rec.idle(); await settle();
    expect(sent).toEqual([]);   // the same visit
  });
  describe('quiet for some people', () => {
    const at = Date.now();
    const run = async (...live: object[]) => {
      verdict = true;
      const s = setup({ clipSeconds: 1, holdMs: 150, nearDoor: () => new Promise((r) => setTimeout(() => r({ reach: 1, left: 0 }), 600)) });
      s.device('jo', { rings: true, motion: true, nearOnly: true, quietFor: ['jo'] }); s.device('other', { rings: true, motion: true, nearOnly: true });
      await s.rec.handle(cam(), { kind: 'motion', at });
      for (const l of live) s.rec.sawNear({ reach: 1, seen: at + 1000, ...l });
      await settle(); const first = got(s.sent).map((x) => x.split(':')[0]);
      return { s, first, end: async () => { await s.rec.idle(); await settle(); return got(s.sent).map((x) => x.split(':')[0]); } };
    };
    it('no alert for them; phones without a list hear at once', async () => {
      const r = await run({ who: { ids: ['jo'], opened: false } });
      expect([r.first, await r.end()]).toEqual([['other'], ['other']]);
    });
    it('a stranger alerts after a short wait', async () => {
      const r = await run({});
      expect(r.first).toEqual(['other']);
      await new Promise((f) => setTimeout(f, 200));
      expect(got(r.s.sent).length).toBe(2);
      await r.end();
    });
    it('someone else with them alerts, also when seen later', async () => {
      const r = await run({ who: { ids: ['jo'], opened: false } });
      await new Promise((f) => setTimeout(f, 200));
      r.s.rec.sawNear({ reach: 1, seen: at + 2000, who: { ids: ['ann'], opened: false } });
      await settle();
      expect(got(r.s.sent).length).toBe(2);
      await r.end();
    });
    it('the door opening from inside is quiet', async () => {
      const r = await run({ who: { ids: [], opened: true } });
      expect(await r.end()).toEqual(['other']);
    });
    it('an unlock is the only alert: one that may be coming is waited for', async () => {
      const r = await run({ arriving: true });
      expect(r.first).toEqual([]);
      r.s.rec.unlocked(Date.now());
      expect(await r.end()).toEqual([]);
      const late = await run({ arriving: true });
      await new Promise((f) => setTimeout(f, 200));
      expect(got(late.s.sent).length).toBe(2);   // no unlock after all
      await late.end();
    });
  });
  it('someone who stays is one alert, for 5 min', async () => {
    verdict = true;
    let t = Date.now() - 600_000; const from = t, at: number[] = [];
    const { sent, rec } = people({ now: () => t });
    for (const s of [0, 90, 180, 270, 360]) {
      t = from + s * 1000; sent.length = 0;
      await rec.handle(cam(), { kind: 'motion', at: t });
      await rec.idle(); await settle();
      if (got(sent).includes('near:Someone at the door')) at.push(s);
      expect(got(sent).includes('all:Motion at the door')).toBe(at.at(-1) === s);
    }
    expect(at).toEqual([0, 360]);
  });
  it('with "Only people" too: a person at the door, once', async () => {
    verdict = true;
    const { sent, rec } = people();
    await rec.handle(cam(), { kind: 'motion', at: Date.now(), person: true });
    await rec.idle(); await settle();
    expect(got(sent)).toEqual(['all:Motion at the door', 'both:Person at the door', 'near:Someone at the door', 'ppl:Person at the door']);
  });
  it('a ring reaches them at once, and nothing about its motion follows', async () => {
    verdict = true;
    let done!: () => void;
    const { sent, rec } = people();
    const c = camera({ record: async (f: string) => { await new Promise<void>((r) => { done = r; }); copyFileSync(src, f); } });
    const t = Date.now();
    await rec.handle(c, { kind: 'motion', at: t });
    await rec.handle(c, { kind: 'ring', at: t + 500 });
    expect(got(sent)).toEqual(['all:Motion at the door', 'all:Someone rang', 'near:Someone rang']);
    done(); await rec.idle(); await settle();
    expect(sent).toHaveLength(3);
  });
  it('are alerted when there is no clip, it cannot be read, or the answer takes too long', async () => {
    const none = people();
    await none.rec.handle(camera(), { kind: 'motion', at: Date.now() });   // records nothing
    await none.rec.idle(); await settle();
    expect(got(none.sent)).toContain('near:Someone at the door');
    const bad = people({ nearDoor: async () => { throw new Error('unreadable'); } });
    await bad.rec.handle(cam(), { kind: 'motion', at: Date.now() });
    await bad.rec.idle(); await settle();
    expect(got(bad.sent)).toContain('near:Someone at the door');
    let done!: () => void;
    const slow = people({ nearWaitMs: 20 });
    await slow.rec.handle(camera({ record: () => new Promise<void>((r) => { done = r; }) }), { kind: 'motion', at: Date.now() });
    await settle();
    expect(got(slow.sent)).toContain('near:Someone at the door');
    done(); await slow.rec.idle();
  });
  it('hear it from the live video, before there is a clip, and only once', async () => {
    verdict = true;
    let done!: () => void;
    const { sent, rec } = people();
    const t = Date.now();
    await rec.handle(camera({ record: async (f: string) => { await new Promise<void>((r) => { done = r; }); copyFileSync(src, f); } }), { kind: 'motion', at: t });
    await settle(); sent.length = 0;
    rec.sawNear({ reach: 0.7, seen: t + 10 });
    await settle(); expect(sent).toEqual([]);   // still in the walkway
    rec.sawNear({ reach: 0.9, seen: t + 20 });
    await settle(); expect(got(sent)).toEqual(['near:Someone at the door']);
    done(); await rec.idle(); await settle();
    expect(sent).toHaveLength(1);
  });
  it('also when the live video was first to hear of the visit, but not from an earlier one', async () => {
    verdict = false;
    const t = Date.now();
    const early = people();
    early.rec.sawNear({ reach: 0.9, seen: t + 20 });
    await early.rec.handle(cam(), { kind: 'motion', at: t });
    await early.rec.idle(); await settle();
    expect(got(early.sent)).toContain('near:Someone at the door');
    const old = people();
    old.rec.sawNear({ reach: 0.9, seen: t - 5_000 });
    await old.rec.handle(cam(), { kind: 'motion', at: t });
    await old.rec.idle(); await settle();
    expect(got(old.sent)).not.toContain('near:Someone at the door');
  });
  it('each has its own line, and a parcel on the mat counts at any', async () => {
    let n = { reach: 0.72, left: 0 };
    const two = () => { const s = people({ nearDoor: async () => n }); s.device('wide', { rings: false, motion: true, nearOnly: true, nearLine: 0.65 }); return s; };
    const a = two();
    await a.rec.handle(cam(), { kind: 'motion', at: Date.now() });
    await a.rec.idle(); await settle();
    expect(got(a.sent)).toEqual(['all:Motion at the door', 'wide:Someone at the door']);
    n = { reach: 0.5, left: 60 };
    const b = two();
    await b.rec.handle(cam(), { kind: 'motion', at: Date.now() });
    await b.rec.idle(); await settle();
    expect(got(b.sent)).toEqual(['all:Motion at the door', 'near:Someone at the door', 'wide:Someone at the door']);
  });
  it('Home mode keeps them quiet', async () => {
    verdict = true;
    const { sent, rec } = people({ mode: () => 'home' });
    await rec.handle(cam(), { kind: 'motion', at: Date.now(), person: true });
    await rec.idle(); await settle();
    expect(sent).toEqual([]);
  });
});

describe('a Firestore error never stops the recorder', () => {
  it('a failed read while adding Ring\'s labels is logged, and the next try still runs', async () => {
    const { store, logs, rec } = setup({ describeAt: [10, 60] });
    const at = Date.now();
    store.docs.set('v1', { kind: 'motion', at, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [] });
    store.fail.getEvent = 1;
    rec.enrich(camera({ describe: async () => ({ tags: ['package'], names: [], description: 'A courier leaves a box.' }) }), 'v1', 'motion', at);
    await new Promise((r) => setTimeout(r, 300));
    expect(logs).toContain('labels for v1 failed: 14 UNAVAILABLE: read failed');
    expect(store.docs.get('v1')).toMatchObject({ description: 'A courier leaves a box.', tags: ['package'] });
  });
  it('a passing failure creating the event is retried: the visit still records and alerts', async () => {
    const { store, sent, rec, device } = setup();
    device('p', { rings: true, motion: true });
    store.fail.create = 1;
    const at = Date.now();
    await rec.handle(camera(), { kind: 'ring', at });
    await rec.idle();
    expect(store.docs.has(eventId(at, 'c1'))).toBe(true);
    expect(sent.map((s) => s.title)).toEqual(['Someone rang']);
  });
  it('a create whose reply was lost (the retry finds it there) still records', async () => {
    const { store, sent, rec, device } = setup();
    device('p', { rings: true, motion: true });
    store.fail.createLands = 1;
    const cam = camera();
    await rec.handle(cam, { kind: 'ring', at: Date.now() });
    await rec.idle();
    expect(cam.recorded).toBe(1);
    expect(sent).toHaveLength(1);
  });
  it('listening failing to save its labels leaves a saved clip ready', async () => {
    const { store, rec } = setup({ clipSeconds: 1, listen: async () => ({ tags: ['dog'], transcript: null }) });
    store.fail.addTags = 1;
    const at = Date.now();
    await rec.handle(camera({ record: async (f: string) => { copyFileSync(src, f); } }), { kind: 'motion', at });
    await rec.idle();
    expect(store.docs.get(eventId(at, 'c1'))).toMatchObject({ status: 'ready', source: 'porch' });
  });
});

describe('Ring\'s event list against what is already saved', () => {
  it('a visit already saved (by time, by Ring id, or as a ring that joined a motion) is not added again', async () => {
    const { store, sent, rec, device } = setup();
    device('p', { rings: true, motion: true });
    const T = Date.now() - 60_000;
    store.docs.set('a', { kind: 'ring', at: T, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [] });
    store.docs.set('b', { kind: 'motion', at: T - 200_000, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [], ringId: 'r-9' });
    store.docs.set('c', { kind: 'ring', at: T - 120_000, ringAt: T - 110_000, camera: 'Front Door', cameraId: 'c1', status: 'ready', tags: [] });
    const cam = camera();
    await rec.handle(cam, { kind: 'ring', at: T + 3_000, via: 'history' });
    await rec.handle(cam, { kind: 'motion', at: T - 160_000, via: 'history', ringId: 'r-9' });
    await rec.handle(cam, { kind: 'ring', at: T - 110_000, via: 'history' });
    await rec.handle(cam, { kind: 'motion', at: T - 120_000, via: 'history' });
    expect(store.docs.size).toBe(3);
    expect(sent).toEqual([]);
    await rec.handle(cam, { kind: 'ring', at: T + 40_000, via: 'history' });   // a second visitor
    await rec.idle();
    expect(store.docs.size).toBe(4);
    expect(sent.map((s) => s.title)).toEqual(['Someone rang']);
  });
});

describe('visits heard about late', () => {
  it('10 min late: a row and Ring\'s own clip (plan on), no alert and no live stream', async () => {
    const { store, sent, rec, device } = setup();
    device('p', { rings: true, motion: true });
    const at = Date.now() - 10 * 60_000;
    const cam = camera({ cloudRecording: () => true, cloudClip: async () => ringClip });
    await rec.handle(cam, { kind: 'ring', at, via: 'history', ringId: 'e1' });
    await rec.idle();
    expect(sent).toEqual([]);
    expect(cam.recorded).toBe(0);
    expect(store.docs.get(eventId(at, 'c1'))).toMatchObject({ kind: 'ring', status: 'ready', source: 'ring', durationS: 41, ringId: 'e1',
      clip: `events/${eventId(at, 'c1')}/clip.mp4` });
  });
  it('10 min late with no Ring plan: "not saved", still no alert', async () => {
    const { store, sent, rec, device } = setup();
    device('p', { rings: true, motion: true });
    const at = Date.now() - 10 * 60_000;
    const cam = camera();
    await rec.handle(cam, { kind: 'motion', at, via: 'history' });
    await rec.idle();
    expect(sent).toEqual([]);
    expect(cam.recorded).toBe(0);
    expect(store.byKind()).toEqual(['motion/missed']);
  });
});

describe('while the recorder was off', () => {
  it('backfill fetches Ring\'s recording when the plan is on; a visit Ring has no clip of stays "not saved"', async () => {
    const { store, rec } = setup();
    const T = Date.now() - 3600_000, m = 60_000;
    const cam = camera({ cloudRecording: () => true, cloudClip: async (_k: string, at: number) => (at === T + 10 * m ? ringClip : null),
      pastEvents: async () => [{ kind: 'ring', at: T + 10 * m }, { kind: 'motion', at: T + 20 * m }] });
    expect(await rec.backfill(cam, T, T + 30 * m)).toBe(2);
    await rec.idle();
    expect(store.docs.get(eventId(T + 10 * m, 'c1'))).toMatchObject({ status: 'ready', source: 'ring', durationS: 41 });
    expect(store.docs.get(eventId(T + 20 * m, 'c1'))).toMatchObject({ status: 'missed' });
  });
  it('clips the last run left at "recording" are closed: Ring\'s copy with the plan, otherwise failed with the reason', async () => {
    const { store, rec } = setup();
    const start = Date.now();
    store.docs.set('x-planless', { kind: 'motion', at: start - 5 * 60_000, camera: 'Back', cameraId: 'c2', status: 'recording', tags: [] });
    store.docs.set('y-plan', { kind: 'ring', at: start - 3 * 60_000, camera: 'Front Door', cameraId: 'c1', status: 'recording', tags: [] });
    store.docs.set('z-now', { kind: 'ring', at: start + 1000, camera: 'Front Door', cameraId: 'c1', status: 'recording', tags: [] });
    const withPlan = camera({ cloudRecording: () => true, cloudClip: async () => ringClip });
    const noPlan = camera({ id: 'c2', name: 'Back' });
    expect(await rec.sweepStuck([withPlan, noPlan], start)).toBe(2);
    await rec.idle();
    expect(store.docs.get('x-planless')).toMatchObject({ status: 'failed', error: 'the recorder stopped before the clip finished' });
    expect(store.docs.get('y-plan')).toMatchObject({ status: 'ready', source: 'ring' });
    expect(store.docs.get('z-now').status).toBe('recording');
  });
});

describe('storage caps', () => {
  const ev = (id: string, at: number, bytes: number, kept = false) => ({ id, at, bytes, kept });
  it('once over the cap, trims to 90% of it, oldest unkept first, never a kept clip', () => {
    const r = planTrim([ev('kept', 1, 400, true), ev('b', 2, 300), ev('c', 3, 300), ev('d', 4, 300)], { maxBytes: 650 }, 10);
    expect(r).toEqual({ remove: ['b', 'c'], rollingBytes: 300, keptBytes: 400, oldestAt: 4 });
    expect(r.rollingBytes + 250).toBeLessThan(650);   // the next clip doesn't set off another full scan
  });
  it('the hourly snaps count toward the cap', () => {
    const evs = [ev('a', 1, 300), ev('b', 2, 300), ev('c', 3, 300)];
    expect(planTrim(evs, { maxBytes: 1000, snapBytes: 100 }, 10).remove).toEqual([]);
    expect(planTrim(evs, { maxBytes: 1000, snapBytes: 150 }, 10)).toMatchObject({ remove: ['a'], rollingBytes: 750 });
  });
  it('kept clips over their cap: the most recently kept are unkept until they fit', () => {
    expect(overKept([{ id: 'x', bytes: 400, keptAt: 1 }, { id: 'y', bytes: 400, keptAt: 3 }, { id: 'z', bytes: 400, keptAt: 2 }], 900))
      .toEqual({ undo: ['y'], keptBytes: 800 });
    expect(overKept([{ id: 'x', bytes: 400, keptAt: 1 }], 900)).toEqual({ undo: [], keptBytes: 400 });
  });
});

it('the test clip is real video (guards the Ring-clip tests above)', () => { expect(statSync(src).size).toBeGreaterThan(1000); });

describe('alert order', () => {
  const run = async (slowMs: number) => {
    const { store, sent, rec, device } = setup({ clipSeconds: 5 });
    device('phone', { rings: true, motion: true });
    const devices = store.devices.bind(store); let reads = 0;
    // Both of the motion's alerts are stuck: the plain one and the one for "Near the door" phones.
    store.devices = async () => { if (reads++ < 2) { await new Promise((r) => setTimeout(r, slowMs)); } return devices(); };
    const cam = camera({ record: () => new Promise((r) => setTimeout(r, 300)) }), at = Date.now();
    const motion = rec.handle(cam, { kind: 'motion', at });
    await new Promise((r) => setTimeout(r, 30));
    const t = Date.now();
    await rec.handle(cam, { kind: 'ring', at: at + 1 });
    const ringTook = Date.now() - t;
    await motion; await rec.idle();
    return { titles: sent.map((x) => x.title), ringTook };
  };
  it('a ring right after motion never gets replaced on the phone by the slower motion alert', async () => {
    expect((await run(150)).titles).toEqual(['Motion at the door', 'Someone rang']);
  });
  it('a stuck motion alert holds the ring back 2 s at most', async () => {
    const r = await run(4000);
    expect(r.titles).toEqual(['Someone rang']);   // and the motion alert, now stale, is dropped
    expect(r.ringTook).toBeLessThan(3000);
  });
});

describe('Ring\'s clip is asked for again when its download fails', () => {
  const flaky = (fails: number) => {
    const urls: string[] = [];
    return { urls, fetchFile: async (u: string, f: string) => { urls.push(u); if (urls.length <= fails) throw new TypeError('fetch failed', { cause: new Error('read ECONNRESET') }); copyFileSync(src, f); } };
  };
  const plan = () => { let n = 0; return camera({ cloudRecording: () => true, cloudClip: async () => ({ url: `https://ring.example/${++n}.mp4`, durationS: 41 }) }); };

  it('a live visit: saved on the third try, with a fresh link each time and the cause logged', async () => {
    const d = flaky(2), { store, logs, rec } = setup({ fetchFile: d.fetchFile });
    const at = Date.now();
    await rec.handle(plan(), { kind: 'motion', at });
    await rec.idle();
    expect(store.docs.get(eventId(at, 'c1'))).toMatchObject({ status: 'ready', source: 'ring', durationS: 41 });
    expect(d.urls).toEqual([1, 2, 3].map((n) => `https://ring.example/${n}.mp4`));
    expect(logs.filter((l) => /ECONNRESET/.test(l))).toHaveLength(2);
  }, 30_000);

  it('a live visit whose download never works fails with the download\'s error once time is up', async () => {
    const d = flaky(Infinity), { store, rec } = setup({ fetchFile: d.fetchFile, cloudWaitMs: 40 });
    const at = Date.now();
    await rec.handle(plan(), { kind: 'motion', at });
    await rec.idle();
    expect(store.docs.get(eventId(at, 'c1'))).toMatchObject({ status: 'failed', error: 'fetch failed' });
    expect(d.urls.length).toBeGreaterThan(1);
  }, 30_000);

  it('a visit fetched afterwards is retried too', async () => {
    const d = flaky(2), { store, rec } = setup({ fetchFile: d.fetchFile });
    const at = Date.now() - 20 * 60_000;
    await rec.handle(plan(), { kind: 'motion', at });
    await rec.idle();
    expect(store.docs.get(eventId(at, 'c1'))).toMatchObject({ status: 'ready', source: 'ring' });
    expect(d.urls).toHaveLength(3);
  }, 30_000);
});
