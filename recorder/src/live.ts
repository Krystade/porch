// Live view: a phone writes a WebRTC offer to Firestore live/{id}; the PC opens one Ring live call per doorbell and
// forwards its RTP (H.264 + Opus/PCMU, no re-encoding) to every watching phone. Firestore is only the signalling
// channel (non-trickle: each side sends one complete SDP). Phones write a livelog/{id} record when a session ends;
// the PC logs one line per record and keeps them 7 days.
import { keepListening } from './listening.ts';
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, type RtpPacket } from 'werift';
import type { Firestore } from 'firebase-admin/firestore';
import { pcIceServers, scheduleTurn, type IceServer } from './turn.ts';

export interface LiveSession {
  activateCameraSpeaker(): void;
  sendAudioPacket(p: RtpPacket): void;
  onVideoRtp: { subscribe(cb: (p: RtpPacket) => void): { unsubscribe(): void } };
  onAudioRtp: { subscribe(cb: (p: RtpPacket) => void): { unsubscribe(): void } };
  onCallEnded: { subscribe(cb: () => void): unknown };
  isUsingOpus: Promise<boolean>;
  requestKeyFrame(): void;
  stop(): void;
}
export interface LiveCamera { id: string; name: string; liveCall(): Promise<LiveSession> }

const MAX_MS = 30 * 60_000;         // Ring Pro's Extended Live View is 30 min; the phone asks "still watching?" every 5
const IDLE_STOP_MS = 5_000;          // hang up Ring this long after the last viewer leaves
const STALE_OFFER_MS = 60_000;
export const LIVELOG_KEEP_MS = 7 * 86_400_000;
const KEYFRAME_GAP_MS = 1_000;       // at most one keyframe request to Ring per second per doorbell

/**
 * The H.264 format the answer declares. Ring's stream is High profile: ring-client-api offers Ring only
 * profile-level-id=640029 (High, level 4.1; node_modules/ring-client-api/lib/streaming/peer-connection.js) and ffmpeg
 * reads it as "h264 (High) 1920x1920". The PC forwards it unchanged, so the answer must name a High payload type the
 * phone offered (Safari: 640c1f, Chrome: 64001f), not Constrained Baseline 42e01f. werift pairs a configured codec
 * with the remote one of exactly the same fmtp first, so we copy the phone's own fmtp. 42e01f stays as the fallback
 * for a phone that offers no High (decoders follow the in-band SPS, which is what Chromium did before this fix).
 */
export function h264Formats(offer: string): string[] {
  const video = offer.split(/\r?\nm=/).find((p) => p.startsWith('video')) ?? '';
  const h264 = [...video.matchAll(/a=rtpmap:(\d+) H264\/90000/gi)].map((m) => m[1]);
  const fmtp = (pt: string) => video.match(new RegExp(`a=fmtp:${pt} ([^\\r\\n]+)`))?.[1] ?? '';
  const prof = (f: string) => f.match(/profile-level-id=([0-9a-f]{6})/i)?.[1].toLowerCase() ?? '';
  const mode1 = h264.map(fmtp).filter((f) => /packetization-mode=1/.test(f));
  // High (6400xx) first, then Constrained High (640cxx): a High decoder takes both, and Ring sends no B-frames.
  const rank = (f: string) => (prof(f).startsWith('6400') ? 0 : prof(f).startsWith('640c') ? 1 : 9);
  const high = mode1.filter((f) => rank(f) < 9).sort((a, b) => rank(a) - rank(b));
  const out = high.length ? [high[0]] : [];
  return [...out, 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f'];
}

/** Calls fn at most once per `gap` ms. */
export function throttle(fn: () => void, gap: number, now = () => Date.now()) {
  let last = -Infinity;
  return () => { const t = now(); if (t - last < gap) return false; last = t; fn(); return true; };
}

interface Viewer { id: string; pc: RTCPeerConnection; video: MediaStreamTrack; audio: MediaStreamTrack; end(why: string): void }

class Hub {
  private session: Promise<LiveSession> | null = null;
  private viewers = new Map<string, Viewer>();
  private idle: NodeJS.Timeout | null = null;
  /** The phone's PLI/FIR and every new viewer ask Ring for a keyframe through this. */
  keyFrame = throttle(() => { this.session?.then((s) => s.requestKeyFrame()).catch(() => {}); }, KEYFRAME_GAP_MS);
  constructor(private cam: LiveCamera, private log: (m: string) => void) {}

  get count() { return this.viewers.size; }

  async ensure(): Promise<LiveSession> {
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    if (!this.session) {
      this.session = this.cam.liveCall().then((s) => {
        s.onVideoRtp.subscribe((p) => { for (const v of this.viewers.values()) v.video.writeRtp(p); });
        s.onAudioRtp.subscribe((p) => { for (const v of this.viewers.values()) v.audio.writeRtp(p); });
        s.onCallEnded.subscribe(() => {
          this.session = null;
          for (const v of [...this.viewers.values()]) v.end('the doorbell ended the call');
        });
        this.log(`live: Ring call open on ${this.cam.name}`);
        return s;
      });
      this.session.catch(() => { this.session = null; });
    }
    return this.session;
  }
  add(v: Viewer) { this.viewers.set(v.id, v); }
  /** Hang up Ring IDLE_STOP_MS after the last viewer leaves (also when a phone gave up before it was added). */
  remove(id: string) {
    this.viewers.delete(id);
    if (!this.viewers.size && this.session && !this.idle) {
      this.idle = setTimeout(() => {
        this.idle = null;
        if (this.viewers.size) return;
        this.session?.then((s) => s.stop()).catch(() => {});
        this.session = null;
        this.log(`live: Ring call closed on ${this.cam.name}`);
      }, IDLE_STOP_MS);
    }
  }
}

export interface LiveLog {
  by?: string; at?: number; live?: string; result?: string; reason?: string; error?: string; ms?: number; reconnects?: number;
  phases?: Record<string, number>; local?: Record<string, number>; remote?: Record<string, number>; pair?: string; turn?: boolean;
  frames?: number; kbps?: number; lost?: number; standalone?: boolean;
}
const s1 = (ms?: number) => (ms == null ? '-' : `${(ms / 1000).toFixed(1)}s`);
const cands = (c?: Record<string, number>) => (c ? ['host', 'srflx', 'relay'].map((k) => `${k}${c[k] ?? 0}`).join(' ') : '-');
/** One log line per phone diagnostics record. */
export function liveLogLine(id: string, d: LiveLog) {
  const p = d.phases ?? {};
  return `livelog ${d.live ?? id}: ${d.result ?? '?'}${d.reason ? ` (${d.reason})` : ''}${d.error ? ` "${d.error}"` : ''} after ${s1(d.ms)}`
    + ` · written ${s1(p.written)} answer ${s1(p.answer)} connected ${s1(p.connected)} frame ${s1(p.frame)}`
    + ` · phone ${cands(d.local)} · pc ${cands(d.remote)} · pair ${d.pair ?? '-'}${d.turn ? ' · turn' : ''}`
    + `${d.reconnects ? ` · reconnects ${d.reconnects}` : ''}${d.frames != null ? ` · ${d.frames} frames` : ''}${d.kbps != null ? ` ${d.kbps} kbps` : ''}${d.lost ? ` lost ${d.lost}` : ''}`
    + `${d.standalone ? ' · home-screen app' : ''}`;
}

/** Watches live/{id} for offers and answers them. Returns a stop function. */
export function serveLive(db: Firestore, cams: LiveCamera[], log: (m: string) => void,
  opts: { turnFile?: string; retryMs?: number; iceServers?: IceServer[] } = {}) {
  const hubs = new Map(cams.map((c) => [c.id, new Hub(c, log)]));
  const handled = new Set<string>();
  const turn = scheduleTurn(db, log, opts.turnFile);
  let unsub = () => {}, stopped = false, retry: NodeJS.Timeout | undefined, backoff = opts.retryMs ?? 5_000;
  // status/live tells phones whether the PC can answer (heartbeat alone can't: this listener can die while the process lives).
  const ready = (ok: boolean) => db.doc('status/live').set({ ready: ok, at: Date.now() }).catch(() => {});
  const listen = () => {
    unsub = db.collection('live').where('state', '==', 'offer').onSnapshot((snap) => {
      backoff = opts.retryMs ?? 5_000;
      for (const ch of snap.docChanges()) {
        if (ch.type !== 'added' || handled.has(ch.doc.id)) continue;
        handled.add(ch.doc.id);
        const d = ch.doc.data() as { offer: string; at: number; cameraId?: string };
        const ref = ch.doc.ref;
        // Server time, not the phone's clock: a phone clock that is off by a minute must not lose its offer.
        const age = Date.now() - (ch.doc.createTime?.toMillis() ?? d.at);
        if (age > STALE_OFFER_MS) { log(`live ${ch.doc.id} ignored: offer is ${Math.round(age / 1000)} s old`); ref.delete().catch(() => {}); continue; }
        const hub = hubs.get(d.cameraId ?? cams[0]?.id) ?? hubs.values().next().value;
        if (!hub) { ref.update({ state: 'error', error: 'no doorbell' }).catch(() => {}); continue; }
        answer(ch.doc.id, ref, d.offer, hub, log, opts.iceServers ?? pcIceServers(turn.current())).catch((e) => {
          log(`live ${ch.doc.id} failed: ${(e as Error).message}`);
          ref.update({ state: 'error', error: 'Could not reach the doorbell. Try again.' }).catch(() => {});
        });
      }
    }, (e) => {
      log(`live listener failed: ${e.message}; retrying in ${backoff / 1000} s`);
      ready(false);
      if (stopped) return;
      retry = setTimeout(() => { if (!stopped) { listen(); ready(true); } }, backoff);
      backoff = Math.min(backoff * 2, 5 * 60_000);
    });
  };
  listen();
  ready(true);
  // Phone diagnostics: one line each in recorder.log.
  const logsFrom = Date.now(), logged = new Set<string>();
  const unsubLogs = keepListening(db.collection('livelog').where('at', '>', logsFrom - 60 * 60_000), (snap) => {
    for (const ch of snap.docChanges()) if (ch.type === 'added' && !logged.has(ch.doc.id) && (ch.doc.createTime?.toMillis() ?? 0) >= logsFrom) { logged.add(ch.doc.id); log(liveLogLine(ch.doc.id, ch.doc.data() as LiveLog)); }
  }, { log, what: 'phone diagnostics' });
  // Old session docs are clutter; diagnostics are kept a week.
  const sweep = setInterval(() => sweepLive(db).catch(() => {}), 3600_000);
  return () => { stopped = true; clearTimeout(retry); unsub(); unsubLogs(); clearInterval(sweep); turn.stop(); };
}

export async function sweepLive(db: Firestore, now = Date.now()) {
  const old = await db.collection('live').where('at', '<', now - 3600_000).get();
  const logs = await db.collection('livelog').where('at', '<', now - LIVELOG_KEEP_MS).get();
  await Promise.all([...old.docs, ...logs.docs].map((x) => x.ref.delete().catch(() => {})));
  return { live: old.size, livelog: logs.size };
}

async function answer(id: string, ref: FirebaseFirestore.DocumentReference, offer: string, hub: Hub, log: (m: string) => void, iceServers: IceServer[]) {
  // Watch the doc from the start: a phone that hangs up while Ring is still dialling must not leave a call nobody watches.
  let ended = false, viewer: Viewer | null = null, why = '';
  const stopWatch = ref.onSnapshot((s) => {
    if (s.exists && s.data()?.state !== 'end') return;
    why = 'closed on the phone';
    if (viewer) viewer.end(why); else ended = true;
  }, () => {});
  const gone = () => { if (!ended) return false; stopWatch(); hub.remove(id); log(`live ${id} ended before it connected: ${why}`); return true; };
  let session: LiveSession;
  try { session = await hub.ensure(); } catch (e) { stopWatch(); throw e; }
  if (gone()) return;
  const opus = await session.isUsingOpus;
  if (gone()) return;
  const pc = new RTCPeerConnection({
    iceServers,
    codecs: {
      video: h264Formats(offer).map((parameters) => new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000,
        rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }, { type: 'ccm', parameter: 'fir' }], parameters })),
      audio: [opus ? new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })
                   : new RTCRtpCodecParameters({ mimeType: 'audio/PCMU', clockRate: 8000, channels: 1 })],
    },
  });
  const video = new MediaStreamTrack({ kind: 'video' });
  const audio = new MediaStreamTrack({ kind: 'audio' });
  let talked = false;
  const fail = (e: unknown) => { stopWatch(); hub.remove(id); pc.close().catch(() => {}); throw e; };
  // Subscribe before setRemoteDescription: werift raises onTrack while applying the offer.
  pc.onTrack.subscribe((remote) => {
    if (remote.kind !== 'audio') return;
    remote.onReceiveRtp.subscribe((rtp) => {
      if (!talked) { talked = true; session.activateCameraSpeaker(); log(`live ${id}: talking at the door`); }
      session.sendAudioPacket(rtp);
    });
  });
  try {
    await pc.setRemoteDescription({ type: 'offer', sdp: offer });
    for (const t of pc.getTransceivers()) {
      const track = t.kind === 'video' ? video : t.kind === 'audio' ? audio : null;
      if (!track) continue;
      // Talk: the phone offers its audio as sendrecv; its mic packets (Opus) go straight to the doorbell's speaker.
      const talk = t.kind === 'audio' && /a=sendrecv/.test(audioSection(offer));
      t.setDirection(talk ? 'sendrecv' : 'sendonly');
      await t.sender.replaceTrack(track);
      // The phone's keyframe requests (PLI after loss or a decoder reset, FIR) go on to Ring instead of waiting for its next one.
      if (t.kind === 'video') t.sender.onKeyFrameRequest.subscribe(() => hub.keyFrame());
    }
    await pc.setLocalDescription(await pc.createAnswer());
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((res) => {
        const t = setTimeout(res, 3000);
        pc.iceGatheringStateChange.subscribe((s) => { if (s === 'complete') { clearTimeout(t); res(); } });
      });
    }
  } catch (e) { fail(e); }
  if (ended) { pc.close().catch(() => {}); gone(); return; }
  let done = false;
  const v: Viewer = {
    id, pc, video, audio,
    end(w) {
      if (done) return;
      done = true;
      clearTimeout(cap); stopWatch();
      hub.remove(id);
      pc.close().catch(() => {});
      ref.update({ state: 'ended', reason: w }).catch(() => {});
      log(`live ${id} ended: ${w}`);
    },
  };
  viewer = v;
  const cap = setTimeout(() => v.end('30 minute limit'), MAX_MS);
  pc.connectionStateChange.subscribe((s) => {
    if (s === 'connected') {
      // A new viewer needs a keyframe now, not at Ring's next one; after that the phone asks (PLI) when it needs one.
      hub.keyFrame();
      log(`live ${id} connected (${hub.count} watching)`);
    }
    if (s === 'failed' || s === 'closed') v.end(`connection ${s}`);
  });
  hub.add(v);
  await ref.update({ state: 'answer', answer: pc.localDescription!.sdp });
}

function audioSection(sdp: string) {
  const parts = sdp.split(/\r?\nm=/);
  return parts.find((p) => p.startsWith('audio')) ?? '';
}
