import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterPress, alertDials, eventAt, HOLD_MS, ringAgo } from './talk';
import { ANSWER_MS, FRAME_MS, FRAME_POLL_MS, GATHER_MAX_MS, GATHER_MS, HIDDEN_END_MS, ICE_MS, LiveController, MSG, OFFER_MS, RECONNECT_GRACE_MS, STILL_GRACE_MS, STUN, candTypes, pickIce, type IceServer, type LiveDeps, type Signal } from './liveSession';

describe('Talk button', () => {
  it('a tap turns talk on, a second tap turns it off', () => {
    expect(afterPress(false, 120)).toBe('on');
    expect(afterPress(true, 120)).toBe('off');
  });
  it('holding talks only while held', () => {
    expect(afterPress(false, HOLD_MS)).toBe('off');
    expect(afterPress(false, 3000)).toBe('off');
  });
});

describe('ring alerts', () => {
  const at = Date.UTC(2026, 11, 21, 10, 36, 2);
  it('reads the ring time from the event id and counts up m:ss', () => {
    expect(eventAt('20261221-103602-fake-1')).toBe(at);
    expect(eventAt('x')).toBeNull();
    expect(ringAgo(at, at + 42_000)).toBe('0:42');
    expect(ringAgo(at, at + 3_725_000)).toBe('1:02:05');
  });
  it('dials by itself only for a fresh ring (or one whose time is unknown)', () => {
    expect(alertDials('20261221-103602-fake-1', at + 60_000)).toBe(true);
    expect(alertDials('20261221-103602-fake-1', at + 10 * 60_000)).toBe(false);
    expect(alertDials('x', at)).toBe(true);
  });
});

describe('relay credentials', () => {
  it('uses status/ice only while it outlives a 30 min session', () => {
    const turn = [{ urls: 'turn:t.example:3478?transport=udp', username: 'u', credential: 'c' }];
    expect(pickIce({ iceServers: turn, expires: 10 + 3600_000 }, 10)).toBe(turn);
    expect(pickIce({ iceServers: turn, expires: 10 + 20 * 60_000 }, 10)).toBe(STUN);
    expect(pickIce(undefined, 10)).toBe(STUN);
  });
  it('counts candidate types in an SDP', () => {
    expect(candTypes('a=candidate:1 1 udp 1 a.local 5 typ host\r\na=candidate:2 1 udp 1 1.2.3.4 6 typ srflx raddr 0.0.0.0\r\na=candidate:3 1 udp 1 5.6.7.8 7 typ relay'))
      .toEqual({ host: 1, srflx: 1, relay: 1 });
  });
});

// A fake browser peer connection: tests drive gathering and connection state by hand.
const HOST = 'v=0\r\na=candidate:1 1 udp 1 a.local 5 typ host';
class FakePc {
  static all: FakePc[] = [];
  static sdp = HOST + '\r\na=candidate:2 1 udp 1 1.2.3.4 6 typ srflx';
  connectionState = 'new'; iceGatheringState = 'gathering'; closed = false;
  stats: Record<string, unknown>[] = [];
  localDescription: { sdp: string } | null = null; remoteDescription: { sdp: string } | null = null;
  onconnectionstatechange: (() => void) | null = null; onicegatheringstatechange: (() => void) | null = null;
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null; ontrack: unknown = null;
  constructor(public cfg: RTCConfiguration) { FakePc.all.push(this); }
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
  async setLocalDescription() { this.localDescription = { sdp: FakePc.sdp }; }
  async setRemoteDescription(d: { sdp: string }) { this.remoteDescription = d; }
  async getStats() { return new Map(this.stats.map((s, i) => [`s${i}`, s])); }
  decoded(n: number) { this.stats = [{ type: 'inbound-rtp', kind: 'video', framesDecoded: n }]; }
  cand(type: string) { this.localDescription!.sdp += `\r\na=candidate:9 1 udp 1 9.9.9.9 9 typ ${type}`; this.onicecandidate?.({ candidate: { type } }); }
  close() { this.closed = true; }
  gathered() { this.iceGatheringState = 'complete'; this.onicegatheringstatechange?.(); }
  state(s: string) { this.connectionState = s; this.onconnectionstatechange?.(); }
}

function rig(o: { writeOffer?: () => Promise<string>; stillMs?: number; iceServers?: () => Promise<IceServer[]> } = {}) {
  const offers: string[] = [], ended: string[] = [], logs: Record<string, any>[] = [];
  const watchers = new Map<string, (d: Signal | undefined) => void>();
  let n = 0;
  const deps: LiveDeps = {
    makePc: (cfg) => new FakePc(cfg) as unknown as RTCPeerConnection,
    iceServers: o.iceServers ?? (async () => STUN),
    writeOffer: o.writeOffer ?? (async (sdp) => { offers.push(sdp); return `s${++n}`; }),
    watch: (id, cb) => { watchers.set(id, cb); return () => watchers.delete(id); },
    endDoc: async (id) => { ended.push(id); },
    writeLog: async (_id, l) => { logs.push(l); },
  };
  const ctl = new LiveController(deps, o.stillMs ?? 60_000);
  const pc = () => FakePc.all[FakePc.all.length - 1];
  const answer = async (id = `s${n}`) => { watchers.get(id)?.({ state: 'answer', answer: 'v=0' }); await vi.advanceTimersByTimeAsync(0); };
  return { ctl, offers, ended, logs, watchers, pc, answer };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe('live session', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakePc.all = [];
    FakePc.sdp = HOST + '\r\na=candidate:2 1 udp 1 1.2.3.4 6 typ srflx';
    vi.stubGlobal('RTCPeerConnection', FakePc);
    vi.stubGlobal('MediaStream', class { tracks: unknown[] = []; addTrack(t: unknown) { this.tracks.push(t); } getTracks() { return this.tracks; } });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('Stop during ICE gathering posts no offer (no Ring call for nobody)', async () => {
    const r = rig();
    r.ctl.start();
    await tick();
    expect(r.ctl.phase.s).toBe('connecting');
    r.ctl.stop();
    await tick(GATHER_MS);
    expect(r.offers).toHaveLength(0);
    expect(r.ctl.phase.s).toBe('idle');
  });

  it('Stop while the offer is being written ends that offer as soon as it lands', async () => {
    let land: (id: string) => void = () => {};
    const r = rig({ writeOffer: () => new Promise((res) => { land = res; }) });
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick();
    r.ctl.stop();
    land('late');
    await tick();
    expect(r.ended).toEqual(['late']);
    expect(r.watchers.size).toBe(0);
  });

  it('an offer the rules refuse (phone clock off by over a minute) says to check the clock', async () => {
    const r = rig({ writeOffer: () => Promise.reject(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })) });
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick();
    expect(r.ctl.phase).toEqual({ s: 'error', why: MSG.clock });
  });

  it('an offer write that never lands fails at 8 s with its own message', async () => {
    const r = rig({ writeOffer: () => new Promise(() => {}) });
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(OFFER_MS - 1);
    expect(r.ctl.phase.s).toBe('connecting');
    await tick(1);
    expect(r.ctl.phase).toEqual({ s: 'error', why: MSG.offer });
  });

  it('no answer within 20 s of the write: "didn\'t answer", and the offer is ended', async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(ANSWER_MS);
    expect(r.ctl.phase).toEqual({ s: 'error', why: MSG.answer });
    expect(r.ended).toEqual(['s1']);
    expect(r.logs[0]).toMatchObject({ result: 'error', reason: 'answer-timeout', live: 's1', local: { host: 1, srflx: 1, relay: 0 } });
  });

  it('connected is not LIVE: it waits for a rendered frame, and gives up at 15 s without one', async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick();
    await r.answer();
    r.pc().state('connected');
    expect(r.ctl.phase.s).toBe('waiting');
    await tick(FRAME_MS);
    expect(r.ctl.phase).toEqual({ s: 'error', why: MSG.frame });
  });

  it('a rendered frame makes it LIVE and the frame deadline no longer applies', async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick();
    await r.answer();
    r.pc().state('connected');
    r.ctl.frame();
    expect(r.ctl.phase.s).toBe('live');
    await tick(FRAME_MS + 1);
    expect(r.ctl.phase.s).toBe('live');
  });

  it("'disconnected' redials once by itself; a second loss is an error", async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(); await r.answer();
    r.pc().state('connected'); r.ctl.frame();
    const first = r.pc();
    first.state('disconnected');
    await tick(RECONNECT_GRACE_MS);
    expect(first.closed).toBe(true);
    expect(r.ctl.phase.s).toBe('reconnecting');
    r.pc().gathered(); await tick();
    expect(r.offers).toHaveLength(2);
    await r.answer('s2');
    r.pc().state('connected');
    expect(r.ctl.phase.s).toBe('waiting');
    r.ctl.frame();
    r.pc().state('disconnected');
    await tick(RECONNECT_GRACE_MS);
    expect(r.ctl.phase).toEqual({ s: 'error', why: MSG.lost });
  });

  it('a disconnect that recovers by itself does not redial', async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(); await r.answer();
    r.pc().state('connected'); r.ctl.frame();
    r.pc().state('disconnected');
    await tick(1000);
    r.pc().state('connected');
    await tick(RECONNECT_GRACE_MS);
    expect(r.offers).toHaveLength(1);
    expect(r.ctl.phase.s).toBe('live');
  });

  it('"Still watching?" starts only once live, shows a countdown deadline, Keep re-arms, silence ends it', async () => {
    const r = rig({ stillMs: 5_000 });
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(); await r.answer();
    await tick(10_000);                      // stuck before a frame: no battery question
    expect(r.ctl.stillUntil).toBeNull();
    r.ctl.frame();
    await tick(5_000);
    expect(r.ctl.stillUntil).not.toBeNull();
    r.ctl.keep();
    expect(r.ctl.stillUntil).toBeNull();
    await tick(5_000 + STILL_GRACE_MS);
    expect(r.ctl.phase).toEqual({ s: 'ended', why: MSG.still });
  });

  it('backgrounded too long: ends, tells the PC, logs why', async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(); await r.answer();
    r.ctl.frame();
    r.ctl.pause('hidden');
    await tick();
    expect(r.ctl.phase).toEqual({ s: 'ended', why: MSG.hidden });
    expect(r.ended).toEqual(['s1']);
    expect(r.logs[0]).toMatchObject({ result: 'watched', reason: 'hidden' });
    expect(r.logs[0].phases.frame).toBeTypeOf('number');
  });

  it('ending clears Talk (mic and its error) through onEnd', async () => {
    const r = rig();
    const onEnd = vi.fn();
    r.ctl.onEnd = onEnd;
    r.ctl.start();
    await tick(); r.ctl.stop();
    expect(onEnd).toHaveBeenCalled();
  });
  // Reaching LIVE and the battery question must not depend on which tab is open.
  const live = async (r: ReturnType<typeof rig>) => {
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(); await r.answer();
    r.pc().state('connected');
    r.pc().decoded(3);
    await tick(FRAME_POLL_MS);
  };

  it('the first decoded frame (getStats) makes it LIVE with no video element at all', async () => {
    const r = rig();
    r.ctl.start();
    await tick(); r.pc().gathered(); await tick(); await r.answer();
    r.pc().state('connected');
    r.ctl.setViewing(false);                  // "See who rang" took the user to Activity
    await tick(FRAME_POLL_MS * 4);
    expect(r.ctl.phase.s).toBe('waiting');    // 0 frames decoded: not live yet
    r.pc().decoded(1);
    await tick(FRAME_POLL_MS);
    expect(r.ctl.phase.s).toBe('live');
    await tick(FRAME_MS);
    expect(r.ctl.phase.s).toBe('live');
  });

  it('"Still watching?" waits while another tab is open, and asks again with the full grace when Live is back', async () => {
    const r = rig({ stillMs: 5_000 });
    await live(r);
    expect(r.ctl.phase.s).toBe('live');
    await tick(3_000);
    r.ctl.setViewing(false);
    await tick(5_000 + STILL_GRACE_MS + 1_000);
    expect(r.ctl.phase.s).toBe('live');
    expect(r.ctl.stillUntil).toBeNull();
    r.ctl.setViewing(true);
    await tick(1_999);
    expect(r.ctl.stillUntil).toBeNull();      // 2 s were left when the tab changed
    await tick(1);
    expect(r.ctl.stillUntil).not.toBeNull();
    r.ctl.setViewing(false);                  // the question was up: off screen it can't be answered, so it waits
    await tick(STILL_GRACE_MS * 2);
    expect(r.ctl.phase.s).toBe('live');
    r.ctl.setViewing(true);
    expect(r.ctl.stillUntil).toBeNull();
    await tick(0);
    expect(r.ctl.stillUntil).not.toBeNull();
    await tick(STILL_GRACE_MS);
    expect(r.ctl.phase).toEqual({ s: 'ended', why: MSG.still });
  });

  it('a ring alert dials by itself once: coming back to Live after it ended does not call Ring again', async () => {
    const r = rig();
    r.ctl.autoStart();
    await tick();
    expect(FakePc.all).toHaveLength(1);
    r.ctl.stop();
    r.ctl.autoStart();                        // the Live tab mounts again
    await tick(GATHER_MAX_MS);
    expect(FakePc.all).toHaveLength(1);
    expect(r.ctl.phase.s).toBe('idle');
  });

  it('iOS froze the timers in the background: on return after 30 s it pauses instead of waiting for them', async () => {
    const r = rig();
    await live(r);
    r.ctl.visibility(true);
    vi.setSystemTime(Date.now() + HIDDEN_END_MS + 5_000);   // the clock moved, no timer ran
    r.ctl.visibility(false);
    expect(r.ctl.phase).toEqual({ s: 'ended', why: MSG.hidden });
    expect(r.ended).toEqual(['s1']);
  });

  it("back from a frozen background, a 'failed' connection pauses rather than redialling Ring", async () => {
    const r = rig();
    await live(r);
    r.ctl.visibility(true);
    vi.setSystemTime(Date.now() + HIDDEN_END_MS + 5_000);
    r.pc().state('failed');                   // fires before visibilitychange
    await tick();
    expect(r.ctl.phase).toEqual({ s: 'ended', why: MSG.hidden });
    expect(FakePc.all).toHaveLength(1);
    expect(r.offers).toHaveLength(1);
  });

  it('a short trip to the background keeps watching', async () => {
    const r = rig();
    await live(r);
    r.ctl.visibility(true);
    await tick(10_000);
    r.ctl.visibility(false);
    await tick(HIDDEN_END_MS);
    expect(r.ctl.phase.s).toBe('live');
  });

  it('a redial resets Talk (the new connection has no mic)', async () => {
    const r = rig();
    const onEnd = vi.fn();
    r.ctl.onEnd = onEnd;
    await live(r);
    r.pc().state('disconnected');
    await tick(RECONNECT_GRACE_MS);
    expect(r.ctl.phase.s).toBe('reconnecting');
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('a relay config read that hangs falls back to STUN after 2 s', async () => {
    const r = rig({ iceServers: () => new Promise(() => {}) });
    r.ctl.start();
    await tick(ICE_MS - 1);
    expect(FakePc.all).toHaveLength(0);
    await tick(1);
    expect(FakePc.all).toHaveLength(1);
    expect(r.pc().cfg.iceServers).toEqual(STUN);
    r.pc().gathered(); await tick();
    expect(r.offers).toHaveLength(1);
  });

  it('with TURN set up, the offer goes as soon as a relay candidate shows up', async () => {
    const turn = [{ urls: 'turn:t.example:3478?transport=udp', username: 'u', credential: 'c' }];
    const r = rig({ iceServers: async () => turn });
    FakePc.sdp = HOST;
    r.ctl.start();
    await tick(1_000);
    expect(r.offers).toHaveLength(0);
    r.pc().cand('relay');
    await tick();
    expect(r.offers).toHaveLength(1);
    expect(candTypes(r.offers[0]).relay).toBe(1);
  });

  it('with no outside candidate at 5 s it waits for one (up to 8 s), then sends what it has', async () => {
    const r = rig();
    FakePc.sdp = HOST;
    r.ctl.start();
    await tick(GATHER_MS);
    expect(r.offers).toHaveLength(0);
    r.pc().cand('srflx');
    await tick();
    expect(r.offers).toHaveLength(1);
    expect(candTypes(r.offers[0]).srflx).toBe(1);

    const r2 = rig();
    r2.ctl.start();
    await tick(GATHER_MAX_MS - 1);
    expect(r2.offers).toHaveLength(0);
    await tick(1);
    expect(r2.offers).toHaveLength(1);         // host only: still works on the home Wi-Fi
  });

  it('with an outside candidate by 5 s it does not wait for gathering to finish', async () => {
    const r = rig();
    r.ctl.start();
    await tick(GATHER_MS - 1);
    expect(r.offers).toHaveLength(0);
    await tick(1);
    expect(r.offers).toHaveLength(1);
  });
});
