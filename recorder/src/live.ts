// Live view: a phone writes a WebRTC offer to Firestore live/{id}; the PC opens one Ring live call per doorbell and
// forwards its RTP (H.264 + Opus/PCMU, no re-encoding) to every watching phone. Firestore is only the signalling
// channel (non-trickle: each side sends one complete SDP).
import { MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, type RtpPacket } from 'werift';
import type { Firestore } from 'firebase-admin/firestore';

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
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];

interface Viewer { id: string; pc: RTCPeerConnection; video: MediaStreamTrack; audio: MediaStreamTrack; end(why: string): void }

class Hub {
  private session: Promise<LiveSession> | null = null;
  private viewers = new Map<string, Viewer>();
  private idle: NodeJS.Timeout | null = null;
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

/** Watches live/{id} for offers and answers them. Returns a stop function. */
export function serveLive(db: Firestore, cams: LiveCamera[], log: (m: string) => void) {
  const hubs = new Map(cams.map((c) => [c.id, new Hub(c, log)]));
  const handled = new Set<string>();
  const unsub = db.collection('live').where('state', '==', 'offer').onSnapshot((snap) => {
    for (const ch of snap.docChanges()) {
      if (ch.type !== 'added' || handled.has(ch.doc.id)) continue;
      handled.add(ch.doc.id);
      const d = ch.doc.data() as { offer: string; at: number; cameraId?: string };
      const ref = ch.doc.ref;
      if (Date.now() - d.at > 60_000) { ref.delete().catch(() => {}); continue; }   // stale request from before a restart
      const hub = hubs.get(d.cameraId ?? cams[0]?.id) ?? hubs.values().next().value;
      if (!hub) { ref.update({ state: 'error', error: 'no doorbell' }).catch(() => {}); continue; }
      answer(ch.doc.id, ref, d.offer, hub, log).catch((e) => {
        log(`live ${ch.doc.id} failed: ${(e as Error).message}`);
        ref.update({ state: 'error', error: 'Could not reach the doorbell. Try again.' }).catch(() => {});
      });
    }
  }, (e) => log(`live listener failed: ${e.message}`));
  // Old session docs are clutter; sweep them hourly.
  const sweep = setInterval(async () => {
    const old = await db.collection('live').where('at', '<', Date.now() - 3600_000).get().catch(() => null);
    old?.docs.forEach((x) => x.ref.delete().catch(() => {}));
  }, 3600_000);
  return () => { unsub(); clearInterval(sweep); };
}

async function answer(id: string, ref: FirebaseFirestore.DocumentReference, offer: string, hub: Hub, log: (m: string) => void) {
  const session = await hub.ensure();
  const opus = await session.isUsingOpus;
  const pc = new RTCPeerConnection({
    iceServers: STUN,
    codecs: {
      video: [new RTCRtpCodecParameters({ mimeType: 'video/H264', clockRate: 90000,
        rtcpFeedback: [{ type: 'nack' }, { type: 'nack', parameter: 'pli' }],
        parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' })],
      audio: [opus ? new RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: 48000, channels: 2 })
                   : new RTCRtpCodecParameters({ mimeType: 'audio/PCMU', clockRate: 8000, channels: 1 })],
    },
  });
  const video = new MediaStreamTrack({ kind: 'video' });
  const audio = new MediaStreamTrack({ kind: 'audio' });
  let talked = false;
  // Subscribe before setRemoteDescription: werift raises onTrack while applying the offer.
  pc.onTrack.subscribe((remote) => {
    if (remote.kind !== 'audio') return;
    remote.onReceiveRtp.subscribe((rtp) => {
      if (!talked) { talked = true; session.activateCameraSpeaker(); log(`live ${id}: talking at the door`); }
      session.sendAudioPacket(rtp);
    });
  });
  await pc.setRemoteDescription({ type: 'offer', sdp: offer });
  for (const t of pc.getTransceivers()) {
    const track = t.kind === 'video' ? video : t.kind === 'audio' ? audio : null;
    if (!track) continue;
    // Talk: the phone offers its audio as sendrecv; its mic packets (Opus) go straight to the doorbell's speaker.
    const talk = t.kind === 'audio' && /a=sendrecv/.test(audioSection(offer));
    t.setDirection(talk ? 'sendrecv' : 'sendonly');
    await t.sender.replaceTrack(track);
  }
  await pc.setLocalDescription(await pc.createAnswer());
  if (pc.iceGatheringState !== 'complete') {
    await new Promise<void>((res) => {
      const t = setTimeout(res, 3000);
      pc.iceGatheringStateChange.subscribe((s) => { if (s === 'complete') { clearTimeout(t); res(); } });
    });
  }
  let ended = false;
  const viewer: Viewer = {
    id, pc, video, audio,
    end(why) {
      if (ended) return;
      ended = true;
      clearTimeout(cap); stopWatch();
      hub.remove(id);
      pc.close().catch(() => {});
      ref.update({ state: 'ended', reason: why }).catch(() => {});
      log(`live ${id} ended: ${why}`);
    },
  };
  const cap = setTimeout(() => viewer.end('30 minute limit'), MAX_MS);
  const stopWatch = ref.onSnapshot((s) => { if (!s.exists || s.data()?.state === 'end') viewer.end('closed on the phone'); }, () => {});
  pc.connectionStateChange.subscribe((s) => {
    if (s === 'connected') {
      // Ring sends key frames only every few seconds; ask for some so the picture appears at once.
      for (const ms of [0, 1000, 2500, 5000]) setTimeout(() => session.requestKeyFrame(), ms);
      log(`live ${id} connected (${hub.count} watching)`);
    }
    if (s === 'failed' || s === 'closed') viewer.end(`connection ${s}`);
  });
  hub.add(viewer);
  await ref.update({ state: 'answer', answer: pc.localDescription!.sdp });
}

function audioSection(sdp: string) {
  const parts = sdp.split(/\r?\nm=/);
  return parts.find((p) => p.startsWith('audio')) ?? '';
}
