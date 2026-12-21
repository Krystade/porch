// serveLive / answer / sweepLive against an in-memory Firestore (fakeFirestore.ts) and a fake Ring call. No emulator:
// the werift test below runs a real phone-side werift peer over loopback, with no STUN or TURN.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { RTCPeerConnection, RTCRtpCodecParameters, RtpHeader, RtpPacket, type RTCRtpTransceiver } from 'werift';
import { LIVELOG_KEEP_MS, serveLive, sweepLive, type LiveSession } from '../src/live.ts';
import { scheduleTurn } from '../src/turn.ts';
import { FakeDb } from './fakeFirestore.ts';

const NO_TURN = join(tmpdir(), 'porch-test-no-turn.json');   // never created: STUN only, no network

/** A Ring live call stand-in. `hold` keeps liveCall() pending until dial() (Ring still ringing the doorbell). */
function fakeRing(o: { hold?: boolean } = {}) {
  const video = new Set<(p: RtpPacket) => void>();
  const session = {
    activateCameraSpeaker: vi.fn(), sendAudioPacket: vi.fn(),
    onVideoRtp: { subscribe(cb: (p: RtpPacket) => void) { video.add(cb); return { unsubscribe: () => { video.delete(cb); } }; } },
    onAudioRtp: { subscribe() { return { unsubscribe() {} }; } },
    onCallEnded: { subscribe() { return {}; } },
    isUsingOpus: Promise.resolve(true),
    requestKeyFrame: vi.fn(), stop: vi.fn(),
  } satisfies LiveSession;
  let dial = () => {};
  const cam = { id: 'cam1', name: 'Front Door',
    liveCall: vi.fn(() => (o.hold ? new Promise<LiveSession>((res) => { dial = () => res(session); }) : Promise.resolve(session))) };
  return { cam, session, dial: () => dial(), emit: (p: RtpPacket) => video.forEach((f) => f(p)) };
}

afterEach(() => { vi.useRealTimers(); });

describe('the offer listener', () => {
  it('a failed listener says not ready, retries with backoff (doubling), and says ready again', async () => {
    vi.useFakeTimers();
    const db = new FakeDb(), { cam } = fakeRing(), log: string[] = [];
    const stop = serveLive(db.firestore, [cam], (m) => log.push(m), { turnFile: NO_TURN, retryMs: 1_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(db.get('status/live')?.ready).toBe(true);
    expect(db.listening('live')).toHaveLength(1);

    db.fail('live');
    await vi.advanceTimersByTimeAsync(0);
    expect(db.get('status/live')?.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(999);
    expect(db.listening('live')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(db.listening('live')).toHaveLength(1);
    expect(db.get('status/live')?.ready).toBe(true);

    db.fail('live');                                // second failure in a row: twice the wait
    await vi.advanceTimersByTimeAsync(1_999);
    expect(db.listening('live')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(db.listening('live')).toHaveLength(1);

    db.quiet('live');                               // a healthy snapshot resets the wait
    db.fail('live');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(db.listening('live')).toHaveLength(1);
    expect(log.filter((l) => l.startsWith('live listener failed'))).toHaveLength(3);
    stop();
  });

  it("an offer older than a minute by the server's clock is dropped and logged; a wrong phone clock is not", async () => {
    vi.useFakeTimers();
    const db = new FakeDb(), { cam } = fakeRing({ hold: true }), log: string[] = [];
    const stop = serveLive(db.firestore, [cam], (m) => log.push(m), { turnFile: NO_TURN, iceServers: [] });
    const now = Date.now();
    db.add('live', 'old', { state: 'offer', offer: 'v=0', at: now }, now - 120_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(db.get('live/old')).toBeUndefined();
    expect(log).toContain('live old ignored: offer is 120 s old');
    expect(cam.liveCall).not.toHaveBeenCalled();

    db.add('live', 'skewed', { state: 'offer', offer: 'v=0', at: now - 120_000 }, now);   // phone clock 2 min slow
    await vi.advanceTimersByTimeAsync(0);
    expect(db.get('live/skewed')).toBeDefined();
    expect(cam.liveCall).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a phone that hangs up while Ring is still ringing the doorbell gets no answer, and Ring is hung up', async () => {
    vi.useFakeTimers();
    const db = new FakeDb(), ring = fakeRing({ hold: true }), log: string[] = [];
    const stop = serveLive(db.firestore, [ring.cam], (m) => log.push(m), { turnFile: NO_TURN, iceServers: [] });
    db.add('live', 'L1', { state: 'offer', offer: 'v=0', at: Date.now() });
    await vi.advanceTimersByTimeAsync(0);
    expect(ring.cam.liveCall).toHaveBeenCalledTimes(1);
    await db.doc('live/L1').update({ state: 'end' });          // the phone's Stop
    ring.dial();                                              // Ring picks up afterwards
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toContain('live L1 ended before it connected: closed on the phone');
    expect(db.writes.filter((w) => w.path === 'live/L1' && w.data?.state !== 'end')).toEqual([]);   // no answer, no error
    expect(ring.session.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ring.session.stop).toHaveBeenCalledTimes(1);
    stop();
  });
});

describe('sweep', () => {
  it('deletes session docs over an hour old and diagnostics over a week old, nothing newer', async () => {
    const db = new FakeDb(), now = 10_000_000_000;
    db.add('live', 'old', { at: now - 3600_001 });
    db.add('live', 'new', { at: now - 60_000 });
    db.add('livelog', 'old', { at: now - LIVELOG_KEEP_MS - 1 });
    db.add('livelog', 'new', { at: now - 3600_000 * 24 });
    expect(await sweepLive(db.firestore, now)).toEqual({ live: 1, livelog: 1 });
    expect([...db.docs.keys()].sort()).toEqual(['live/new', 'livelog/new']);
  });
});

describe('turn.json', () => {
  it('a malformed file is logged (without its contents) and the recorder carries on with STUN', () => {
    const dir = mkdtempSync(join(tmpdir(), 'porch-turn-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'turn.json');
    writeFileSync(file, '{ keyId: "k", apiToken: "SECRET-TOKEN-123" ');
    const log: string[] = [];
    const t = scheduleTurn(new FakeDb().firestore, (m) => log.push(m), file);
    expect(t.current()).toBeNull();
    expect(log).toEqual(['live: turn.json unusable (not valid JSON), STUN only']);
    writeFileSync(file, JSON.stringify({ keyId: 'k' }));
    const log2: string[] = [];
    scheduleTurn(new FakeDb().firestore, (m) => log2.push(m), file);
    expect(log2).toEqual(['live: turn.json unusable (needs keyId and apiToken), STUN only']);
    // serveLive starts with it too.
    const stop = serveLive(new FakeDb().firestore, [fakeRing().cam], () => {}, { turnFile: file });
    stop();
  });
});

// A werift "phone" offering what the app offers: video recvonly, audio sendrecv (Talk), H.264 with PLI/FIR feedback.
async function phoneOffer() {
  const pc = new RTCPeerConnection({
    iceServers: [],
    codecs: {
      video: [new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000,
        rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }, { type: 'ccm', parameter: 'fir' }],
        parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' })],
      audio: [new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })],
    },
  });
  const video = pc.addTransceiver('video', { direction: 'recvonly' });
  pc.addTransceiver('audio', { direction: 'sendrecv' });
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== 'complete') await new Promise<void>((res) => pc.iceGatheringStateChange.subscribe((s) => { if (s === 'complete') res(); }));
  return { pc, video: video as RTCRtpTransceiver, sdp: pc.localDescription!.sdp };
}
const until = async (f: () => boolean, ms: number, what: string) => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 25)); }
};

describe('answer (real werift on both ends, loopback)', () => {
  it('answers, connects, forwards Ring video, asks Ring for a keyframe on connect and on the phone PLI, ends on the phone Stop', async () => {
    const db = new FakeDb(), ring = fakeRing(), log: string[] = [];
    const stop = serveLive(db.firestore, [ring.cam], (m) => log.push(m), { turnFile: NO_TURN, iceServers: [] });
    const phone = await phoneOffer();
    let got = 0, ssrc = 0;
    phone.pc.onTrack.subscribe((t) => { if (t.kind === 'video') t.onReceiveRtp.subscribe((p) => { got++; ssrc = p.header.ssrc; }); });
    db.add('live', 'W1', { state: 'offer', offer: phone.sdp, at: Date.now(), by: 'u1' });
    await until(() => db.get('live/W1')?.state === 'answer', 10_000, 'the answer');
    expect(db.get('live/W1')?.answer).toMatch(/m=video/);
    await phone.pc.setRemoteDescription({ type: 'answer', sdp: db.get('live/W1')!.answer });
    await until(() => phone.pc.connectionState === 'connected' && log.some((l) => l.startsWith('live W1 connected')), 10_000, 'connected');
    expect(ring.session.requestKeyFrame).toHaveBeenCalledTimes(1);          // a new viewer gets a keyframe at once

    let seq = 0;
    const feed = setInterval(() => ring.emit(new RtpPacket(new RtpHeader({ payloadType: 96, sequenceNumber: seq++, timestamp: seq * 3000, ssrc: 1234, marker: true }),
      Buffer.from([0x65, 0x88, 0x84, 0x00]))), 20);
    try {
      await until(() => got > 3, 5_000, 'forwarded video');
      await new Promise((r) => setTimeout(r, 1_100));                     // past the 1 s keyframe throttle
      await phone.video.receiver.sendRtcpPLI(ssrc);
      await until(() => ring.session.requestKeyFrame.mock.calls.length === 2, 3_000, 'the PLI to reach Ring');
    } finally { clearInterval(feed); }

    await db.doc('live/W1').update({ state: 'end' });                        // the phone's Stop
    await until(() => log.includes('live W1 ended: closed on the phone'), 3_000, 'the end');
    expect(db.get('live/W1')?.state).toBe('ended');
    await phone.pc.close();
    stop();
  }, 30_000);
});
