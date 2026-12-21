import { useEffect, useRef, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { auth, db } from './firebase';

type Phase = { s: 'idle' } | { s: 'connecting' } | { s: 'live' } | { s: 'ended'; why: string } | { s: 'error'; why: string };

const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];

/** Live view through the home PC: we send a WebRTC offer via Firestore, the PC answers and forwards Ring's stream. */
export function Live({ cameraId, cameraName }: { cameraId?: string; cameraName?: string }) {
  const [phase, setPhase] = useState<Phase>({ s: 'idle' });
  const [muted, setMuted] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<() => void>(() => {});

  useEffect(() => () => stopRef.current(), []);

  async function start() {
    stopRef.current();
    setPhase({ s: 'connecting' });
    const pc = new RTCPeerConnection({ iceServers: STUN });
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.addTransceiver('audio', { direction: 'recvonly' });
    const stream = new MediaStream();
    pc.ontrack = (e) => {
      stream.addTrack(e.track);
      const v = videoRef.current;
      if (v && v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); }
    };
    let docId: string | null = null, unsub = () => {}, done = false;
    const finish = (p: Phase, tellPc = true) => {
      if (done) return;
      done = true;
      unsub(); pc.close();
      if (tellPc && docId) updateDoc(doc(db, 'live', docId), { state: 'end' }).catch(() => {});
      if (videoRef.current) videoRef.current.srcObject = null;
      setPhase(p);
    };
    stopRef.current = () => finish({ s: 'idle' });
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') setPhase({ s: 'live' });
      if (pc.connectionState === 'failed') finish({ s: 'error', why: "Couldn't connect to the home PC from this network." });
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise<void>((res) => {
        if (pc.iceGatheringState === 'complete') return res();
        const t = setTimeout(res, 2500);
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } };
      });
      const ref = await addDoc(collection(db, 'live'), {
        by: auth.currentUser!.uid, offer: pc.localDescription!.sdp, at: Date.now(), state: 'offer', ...(cameraId ? { cameraId } : {}),
      });
      docId = ref.id;
      const timeout = setTimeout(() => finish({ s: 'error', why: "The home PC didn't answer. Is the recorder on?" }), 25_000);
      unsub = onSnapshot(ref, async (s) => {
        const d = s.data() as { state: string; answer?: string; error?: string; reason?: string } | undefined;
        if (!d) return;
        if (d.state === 'answer' && d.answer && !pc.remoteDescription) {
          clearTimeout(timeout);
          await pc.setRemoteDescription({ type: 'answer', sdp: d.answer });
        }
        if (d.state === 'error') { clearTimeout(timeout); finish({ s: 'error', why: d.error ?? 'Live view failed.' }, false); }
        if (d.state === 'ended') finish({ s: 'ended', why: d.reason === '5 minute limit' ? 'Live view stops after 5 minutes.' : 'Live view ended.' }, false);
      });
    } catch (e) {
      finish({ s: 'error', why: (e as Error).message });
    }
  }

  const on = phase.s === 'connecting' || phase.s === 'live';
  return (
    <div className="page live-page">
      <h1 className="big">Live</h1>
      <div className="live-frame" data-testid="live-frame">
        <video ref={videoRef} playsInline autoPlay muted={muted} data-testid="live-video" className={phase.s === 'live' ? 'on' : ''} />
        {phase.s === 'connecting' && <div className="live-over"><span className="spin" /> Connecting to {cameraName ?? 'the door'}…</div>}
        {phase.s === 'live' && <span className="live-badge"><i />LIVE</span>}
        {phase.s === 'live' && (
          <button className="live-sound" onClick={() => setMuted(!muted)} aria-label={muted ? 'Turn sound on' : 'Turn sound off'}>
            {muted ? 'Sound off' : 'Sound on'}
          </button>
        )}
        {!on && (
          <div className="live-over">
            {phase.s === 'ended' && <p className="muted">{phase.why}</p>}
            {phase.s === 'error' && <p className="err" role="status">{phase.why}</p>}
            <button className="btn primary" onClick={start} data-testid="live-start">{phase.s === 'idle' ? 'Watch live' : 'Watch again'}</button>
          </div>
        )}
      </div>
      {on && <button className="btn" onClick={() => stopRef.current()} data-testid="live-stop">Stop</button>}
      <p className="note">Live view runs through the home PC, so it only works while the recorder is on. Talking at the door: use the Ring app for now.</p>
    </div>
  );
}
