// One live view session, kept by the app shell so it survives tab switches. No React or Firebase in here (they come in
// through `LiveDeps`), so the state machine is unit-tested with fakes (live.test.ts).
//   connecting (ICE gather, offer write ≤ 8 s, answer ≤ 20 s) → waiting (first frame ≤ 15 s) → live
//   'disconnected' → reconnecting: one automatic redial, then an error.
export type LivePhase =
  | { s: 'idle' } | { s: 'connecting' } | { s: 'waiting' } | { s: 'reconnecting' } | { s: 'live' }
  | { s: 'ended'; why: string } | { s: 'error'; why: string };
export interface IceServer { urls: string | string[]; username?: string; credential?: string }
export interface Signal { state: string; answer?: string; error?: string; reason?: string }
export interface LiveDeps {
  makePc(cfg: RTCConfiguration): RTCPeerConnection;
  iceServers(): Promise<IceServer[]>;
  writeOffer(sdp: string): Promise<string>;
  watch(id: string, cb: (d: Signal | undefined) => void): () => void;
  endDoc(id: string): Promise<unknown>;
  writeLog(id: string | null, log: Record<string, unknown>): Promise<unknown>;
  standalone?: boolean;
}

export const STUN: IceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];
export const OFFER_MS = 8_000, ANSWER_MS = 20_000, FRAME_MS = 15_000, GATHER_MS = 5_000, RECONNECT_GRACE_MS = 3_000;
export const STILL_GRACE_MS = 30_000, HIDDEN_END_MS = 30_000;
export const MSG = {
  noRtc: "This browser can't do live view.",
  offer: "Couldn't reach Porch's server. Check your connection and try again.",
  answer: "The home PC didn't answer. Is the recorder on?",
  ice: "Couldn't connect to the home PC from this network.",
  frame: 'Connected, but no picture came through.',
  lost: 'Lost the connection to the home PC.',
  still: 'Stopped to save the doorbell battery.',
  cap: 'Live view stops after 30 minutes.',
  ended: 'Live view ended.',
  hidden: 'Live view paused while Porch was in the background.',
};

/** Picks the relay set from status/ice: used only while it has at least 35 min left (a session is at most 30). */
export function pickIce(doc: { iceServers?: IceServer[]; expires?: number } | null | undefined, now = Date.now()): IceServer[] {
  if (!doc?.iceServers?.length || !doc.expires || doc.expires < now + 35 * 60_000) return STUN;
  return doc.iceServers;
}

/** Counts candidate types in an SDP (host / srflx / relay). */
export function candTypes(sdp: string | null | undefined) {
  const c: Record<string, number> = { host: 0, srflx: 0, relay: 0 };
  for (const m of (sdp ?? '').matchAll(/a=candidate:.* typ (host|srflx|prflx|relay)/g)) c[m[1] === 'prflx' ? 'srflx' : m[1]]++;
  return c;
}

type Timer = ReturnType<typeof setTimeout>;

export class LiveController {
  phase: LivePhase = { s: 'idle' };
  /** Deadline (ms) of the "still watching?" question, or null. */
  stillUntil: number | null = null;
  stream: MediaStream | null = null;
  audioTx: RTCRtpTransceiver | null = null;
  private subs = new Set<() => void>();
  private run = 0;                       // bumps on every start/stop: an older run's awaits see they are stale and bail out
  private pc: RTCPeerConnection | null = null;
  private docId: string | null = null;
  private unwatch = () => {};
  private timers: Timer[] = [];
  private stillT: Timer | undefined;
  private giveT: Timer | undefined;
  private reconnects = 0;
  private t0 = 0;
  private marks: Record<string, number> = {};
  private turn = false;
  onEnd: (() => void) | null = null;     // Talk closes its mic here

  constructor(private deps: LiveDeps, private stillMs = 5 * 60_000, private now = () => Date.now()) {}

  subscribe(cb: () => void) { this.subs.add(cb); return () => { this.subs.delete(cb); }; }
  private emit() { this.subs.forEach((f) => f()); }
  private set(p: LivePhase) { this.phase = p; this.emit(); }
  get active() { return ['connecting', 'waiting', 'reconnecting', 'live'].includes(this.phase.s); }
  private mark(k: string) { if (this.marks[k] == null) this.marks[k] = this.now() - this.t0; }
  private after(ms: number, f: () => void) { const t = setTimeout(f, ms); this.timers.push(t); return t; }

  async start() {
    this.teardown(true);
    this.reconnects = 0; this.t0 = this.now(); this.marks = {};
    return this.dial();
  }

  private async dial() {
    const run = ++this.run;
    const stale = () => run !== this.run;
    if (typeof RTCPeerConnection === 'undefined') return this.fail('no-rtc', MSG.noRtc);
    if (this.phase.s !== 'reconnecting') this.set({ s: 'connecting' });
    let ice = STUN;
    try { ice = await this.deps.iceServers(); } catch { /* STUN */ }
    if (stale()) return;
    this.turn = ice.some((s) => [s.urls].flat().some((u) => u.startsWith('turn')));
    const pc = this.deps.makePc({ iceServers: ice });
    this.pc = pc;
    pc.addTransceiver('video', { direction: 'recvonly' });
    // sendrecv with no track yet: Talk swaps the mic in later without renegotiating.
    this.audioTx = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const stream = new MediaStream();
    this.stream = stream;
    pc.ontrack = (e) => { stream.addTrack(e.track); this.emit(); };
    pc.onconnectionstatechange = () => this.onState(pc, run);
    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (stale()) return;
      // No trickle: wait for gathering (srflx / relay need a round trip) up to GATHER_MS, or until a relay shows up.
      await new Promise<void>((res) => {
        if (pc.iceGatheringState === 'complete') return res();
        const t = setTimeout(res, GATHER_MS);
        const done = () => { clearTimeout(t); res(); };
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') done(); };
        pc.onicecandidate = (e) => { if (!e.candidate) done(); };
      });
      if (stale()) return;
      this.mark('gather');
      const offerT = this.after(OFFER_MS, () => { if (!stale()) this.fail('offer-timeout', MSG.offer); });
      const id = await this.deps.writeOffer(pc.localDescription!.sdp);
      clearTimeout(offerT);
      this.docId = id;
      // Stopped (or timed out) while the write was in flight: tell the PC at once so it doesn't dial Ring for nobody.
      if (stale()) { this.deps.endDoc(id).catch(() => {}); return; }
      this.mark('written');
      const answerT = this.after(ANSWER_MS, () => { if (!stale()) this.fail('answer-timeout', MSG.answer); });
      this.unwatch = this.deps.watch(id, (d) => {
        if (stale() || !d) return;
        if (d.state === 'answer' && d.answer && !pc.remoteDescription) {
          clearTimeout(answerT);
          this.mark('answer');
          pc.setRemoteDescription({ type: 'answer', sdp: d.answer }).then(() => {
            if (stale()) return;
            if (this.phase.s === 'connecting') this.set({ s: 'waiting' });
            this.after(FRAME_MS, () => { if (!stale() && this.phase.s !== 'live') this.fail('no-video', MSG.frame); });
          }).catch((e) => { if (!stale()) this.fail('error', (e as Error).message || MSG.ice); });
        }
        if (d.state === 'error') this.fail('pc-error', d.error ?? 'Live view failed.', false);
        if (d.state === 'ended') this.finish({ s: 'ended', why: d.reason === '30 minute limit' ? MSG.cap : MSG.ended }, d.reason ?? 'pc-ended', false);
      });
    } catch (e) {
      if (!stale()) this.fail('error', (e as Error).message || 'Live view failed.');
    }
  }

  private onState(pc: RTCPeerConnection, run: number) {
    if (run !== this.run) return;
    const st = pc.connectionState;
    if (st === 'connected') {
      this.mark('connected');
      if (this.phase.s === 'reconnecting') this.set({ s: 'waiting' });
    }
    if (st === 'failed') {
      if (this.phase.s === 'live' && this.reconnects < 1) return this.redial();
      this.fail('ice-failed', this.phase.s === 'live' || this.phase.s === 'reconnecting' ? MSG.lost : MSG.ice);
    }
    if (st === 'disconnected' && (this.phase.s === 'live' || this.phase.s === 'waiting')) {
      // Often recovers by itself (Wi-Fi to cellular); if not within a few seconds, redial once.
      this.after(RECONNECT_GRACE_MS, () => {
        if (run !== this.run || pc.connectionState === 'connected') return;
        if (this.reconnects < 1) this.redial(); else this.fail('lost', MSG.lost);
      });
    }
  }

  private redial() {
    this.reconnects++;
    this.teardown(true);
    this.set({ s: 'reconnecting' });
    this.dial();
  }

  /** The view calls this once a decoded frame is on screen. Only then does it say LIVE. */
  frame() {
    if (!(this.phase.s === 'waiting' || this.phase.s === 'connecting' || this.phase.s === 'reconnecting')) return;
    this.mark('frame');
    this.set({ s: 'live' });
    if (this.stillUntil == null && !this.stillT) this.arm();
  }

  /** Battery doorbell: every few minutes ask "still watching?", and hang up if nobody answers in 30 s. Armed once live. */
  private arm() {
    clearTimeout(this.stillT); clearTimeout(this.giveT);
    this.stillUntil = null;
    this.stillT = setTimeout(() => {
      this.stillUntil = this.now() + STILL_GRACE_MS;
      this.emit();
      this.giveT = setTimeout(() => this.finish({ s: 'ended', why: MSG.still }, 'still'), STILL_GRACE_MS);
    }, this.stillMs);
  }
  keep() { this.arm(); this.emit(); }

  stop(reason = 'stop') { if (this.active) this.finish({ s: 'idle' }, reason); }
  /** Page went to the background for too long, or is going away. */
  pause(reason: 'hidden' | 'pagehide') { if (this.active) this.finish({ s: 'ended', why: MSG.hidden }, reason); }

  private fail(reason: string, why: string, tellPc = true) { this.finish({ s: 'error', why }, reason, tellPc); }

  private teardown(tellPc: boolean) {
    this.run++;
    this.timers.forEach(clearTimeout); this.timers = [];
    this.unwatch(); this.unwatch = () => {};
    const pc = this.pc;
    this.pc = null;
    if (pc) { pc.onconnectionstatechange = null; pc.close(); }
    if (tellPc && this.docId) this.deps.endDoc(this.docId).catch(() => {});
    this.docId = null;
    this.stream = null;
    this.audioTx = null;
  }

  private finish(p: LivePhase, reason: string, tellPc = true) {
    const pc = this.pc, id = this.docId, wasLive = this.marks.frame != null;
    const stats = pc ? this.stats(pc) : Promise.resolve({});
    const local = candTypes(pc?.localDescription?.sdp), remote = candTypes(pc?.remoteDescription?.sdp);
    clearTimeout(this.stillT); clearTimeout(this.giveT); this.stillT = undefined; this.stillUntil = null;
    this.teardown(tellPc);
    this.onEnd?.();
    this.set(p);
    const result = p.s === 'error' ? 'error' : wasLive ? 'watched' : 'gave-up';
    stats.then((st) => this.deps.writeLog(id, {
      at: Math.round(this.t0), result, reason: reason.slice(0, 40), ...(p.s === 'error' ? { error: p.why.slice(0, 300) } : {}),
      ms: Math.round(this.now() - this.t0), reconnects: this.reconnects, phases: this.marks, local, remote, turn: this.turn,
      standalone: !!this.deps.standalone, ...(id ? { live: id } : {}), ...st,
    })).catch(() => {});
  }

  private async stats(pc: RTCPeerConnection): Promise<Record<string, unknown>> {
    try {
      const r = await Promise.race([pc.getStats(), new Promise<never>((_, j) => setTimeout(() => j(new Error('slow')), 1000))]);
      const out: Record<string, unknown> = {};
      const byId = new Map<string, any>();
      r.forEach((s: any) => byId.set(s.id, s));
      for (const s of byId.values()) {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          out.frames = s.framesDecoded ?? 0;
          out.lost = s.packetsLost ?? 0;
          const secs = (this.now() - this.t0) / 1000;
          if (secs > 0 && s.bytesReceived) out.kbps = Math.round((s.bytesReceived * 8) / 1000 / secs);
        }
        if (s.type === 'candidate-pair' && (s.selected || s.nominated) && s.state === 'succeeded') {
          const l = byId.get(s.localCandidateId), m = byId.get(s.remoteCandidateId);
          if (l && m) out.pair = `${l.candidateType}/${m.candidateType}`;
        }
      }
      return out;
    } catch { return {}; }
  }
}
