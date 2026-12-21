import { useEffect, useRef, useState } from 'react';
import { addDoc, collection, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { afterPress } from './talk';
import { stillMs } from './testflags';

type Phase = { s: 'idle' } | { s: 'connecting' } | { s: 'live' } | { s: 'ended'; why: string } | { s: 'error'; why: string };

const STUN = [{ urls: 'stun:stun.l.google.com:19302' }];
// ?still=<ms> shortens the "still watching?" timer for tests; dev builds only, so a link can't break live view.
const STILL_MS = stillMs(import.meta.env.DEV, location.search);

/** Live view through the home PC: we send a WebRTC offer via Firestore, the PC answers and forwards Ring's stream. */
export function Live({ cameraId, cameraName, autoStart }: { cameraId?: string; cameraName?: string; autoStart?: boolean }) {
  const [phase, setPhase] = useState<Phase>({ s: 'idle' });
  const [muted, setMuted] = useState(true);
  const [talking, setTalking] = useState(false);
  const [still, setStill] = useState(false);
  const [talkErr, setTalkErr] = useState<string | null>(null);
  const audioTx = useRef<RTCRtpTransceiver | null>(null);
  const mic = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<() => void>(() => {});
  const keepRef = useRef<() => void>(() => {});

  useEffect(() => () => stopRef.current(), []);
  const started = useRef(false);
  useEffect(() => { if (autoStart && !started.current) { started.current = true; start(); } }, [autoStart]);
  const press = useRef<{ at: number; was: boolean } | null>(null);
  const [holding, setHolding] = useState(false);

  async function start() {
    stopRef.current();
    if (typeof RTCPeerConnection === 'undefined') { setPhase({ s: 'error', why: "This browser can't do live view." }); return; }
    setPhase({ s: 'connecting' });
    const pc = new RTCPeerConnection({ iceServers: STUN });
    pc.addTransceiver('video', { direction: 'recvonly' });
    // sendrecv with no track yet: Talk swaps the mic in later without renegotiating.
    audioTx.current = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const stream = new MediaStream();
    pc.ontrack = (e) => {
      stream.addTrack(e.track);
      const v = videoRef.current;
      if (v && v.srcObject !== stream) { v.srcObject = stream; v.play().catch(() => {}); }
    };
    let docId: string | null = null, unsub = () => {}, done = false;
    let ask: ReturnType<typeof setTimeout> | undefined, give: ReturnType<typeof setTimeout> | undefined;
    const finish = (p: Phase, tellPc = true) => {
      if (done) return;
      done = true;
      clearTimeout(ask); clearTimeout(give); setStill(false);
      unsub(); pc.close();
      mic.current?.getTracks().forEach((t) => t.stop()); mic.current = null; audioTx.current = null; setTalking(false);
      if (tellPc && docId) updateDoc(doc(db, 'live', docId), { state: 'end' }).catch(() => {});
      if (videoRef.current) videoRef.current.srcObject = null;
      setPhase(p);
    };
    stopRef.current = () => finish({ s: 'idle' });
    // Battery doorbell: every 5 min ask "still watching?" and hang up if nobody answers in 30 s.
    const arm = () => { clearTimeout(ask); ask = setTimeout(() => { setStill(true); give = setTimeout(() => finish({ s: 'ended', why: 'Stopped to save the doorbell battery.' }), 30_000); }, STILL_MS); };
    keepRef.current = () => { clearTimeout(give); setStill(false); arm(); };
    arm();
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
        if (d.state === 'ended') finish({ s: 'ended', why: d.reason === '30 minute limit' ? 'Live view stops after 30 minutes.' : 'Live view ended.' }, false);
      });
    } catch (e) {
      finish({ s: 'error', why: (e as Error).message });
    }
  }

  const want = useRef(false);   // a release can land while the mic is still opening
  async function talkOff() {
    want.current = false;
    await audioTx.current?.sender.replaceTrack(null).catch(() => {});
    setTalking(false);
  }
  // The mic stays open between talks for the rest of this live view (no re-prompt, no delay); it closes when live ends.
  async function talkOn() {
    setTalkErr(null);
    const tx = audioTx.current;
    if (!tx) return;
    want.current = true;
    try {
      mic.current ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (!want.current || audioTx.current !== tx) return;
      await tx.sender.replaceTrack(mic.current.getAudioTracks()[0]);
      setMuted(false);   // you'll want to hear the reply
      setTalking(true);
    } catch {
      setTalkErr('Porch needs the microphone to talk. Allow it in Settings › Safari › Microphone.');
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
        {phase.s === 'live' && still && (
          <div className="live-over still"><p>Still watching?</p><button className="btn primary" onClick={() => keepRef.current()} data-testid="live-keep">Keep watching</button></div>
        )}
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
      {phase.s === 'live' && (
        <button className={`btn talk ${talking ? 'on' : ''}`} data-testid="live-talk" aria-pressed={talking}
          onPointerDown={(e) => { e.preventDefault(); press.current = { at: Date.now(), was: talking }; setHolding(true); if (!talking) talkOn(); }}
          onPointerUp={() => { const p = press.current; press.current = null; setHolding(false); if (p && afterPress(p.was, Date.now() - p.at) === 'off') talkOff(); }}
          onPointerCancel={() => { press.current = null; setHolding(false); talkOff(); }}
          onContextMenu={(e) => e.preventDefault()}>
          {talking ? (holding ? 'Talking — let go to stop' : 'Talking — tap to stop') : 'Talk'}
          {!talking && <span className="talkhint">tap, or hold like a walkie-talkie</span>}
        </button>
      )}
      {talkErr && <p className="note err" role="status">{talkErr}</p>}
      {on && <button className="btn" onClick={() => stopRef.current()} data-testid="live-stop">Stop</button>}
      <p className="note">Live view runs through the home PC, so it only works while the recorder is on.</p>
    </div>
  );
}
