import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { addDoc, collection, doc, getDoc, limit, onSnapshot, orderBy, query, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { afterPress, eventAt, ringAgo } from './talk';
import { stillMs } from './testflags';
import { useFileUrl, useNet, useNow } from './data';
import { recorderState } from './Activity';
import { clock, weekday } from './time';
import { LiveController, pickIce, type Signal } from './liveSession';
import { DoorRow, type DoorCtl } from './DoorControls';
import type { RecorderStatus } from './types';

// ?still=<ms> shortens the 'still watching?' timer for tests; dev builds only, so a link can't break live view.
const STILL_MS = stillMs(import.meta.env.DEV, location.search);
const standalone = () => !!(navigator as { standalone?: boolean }).standalone || matchMedia('(display-mode: standalone)').matches;

/** The shell keeps one session for the whole app, so switching tabs doesn't hang up. It ends when the page goes away
 *  or stays in the background for 30 s (the doorbell battery would otherwise keep streaming to nobody). */
export function useLiveController() {
  const ctl = useMemo(() => new LiveController({
    makePc: (cfg) => new RTCPeerConnection(cfg),
    iceServers: async () => pickIce((await getDoc(doc(db, 'status', 'ice'))).data() as never),
    writeOffer: async (sdp) => (await addDoc(collection(db, 'live'), { by: auth.currentUser!.uid, offer: sdp, at: Date.now(), state: 'offer', ...(camRef.id ? { cameraId: camRef.id } : {}) })).id,
    watch: (id, cb) => onSnapshot(doc(db, 'live', id), (s) => cb(s.data() as Signal | undefined), () => {}),
    endDoc: (id) => updateDoc(doc(db, 'live', id), { state: 'end' }),
    writeLog: (id, log) => setDoc(id ? doc(db, 'livelog', id) : doc(collection(db, 'livelog')), { by: auth.currentUser!.uid, ...log }),
    standalone: standalone(),
  }, STILL_MS), []);
  const bye = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(bye.current);   // React StrictMode remounts at once: that is not a sign-out, keep the call
    const vis = () => ctl.visibility(document.visibilityState === 'hidden');
    const hide = () => ctl.pause('pagehide');
    document.addEventListener('visibilitychange', vis);
    addEventListener('pagehide', hide);
    return () => { ctl.visibility(false); document.removeEventListener('visibilitychange', vis); removeEventListener('pagehide', hide); bye.current = setTimeout(() => ctl.stop('signout'), 0); };
  }, [ctl]);
  return ctl;
}
const camRef: { id?: string } = {};

function useLive(ctl: LiveController) {
  return useSyncExternalStore((f) => ctl.subscribe(f), () => `${ctl.phase.s}|${'why' in ctl.phase ? ctl.phase.why : ''}|${ctl.stillUntil}|${ctl.stream?.getTracks().length ?? -1}`);
}

interface Pic { at: number; path: string }
/** Newest hourly still or visit snapshot, whichever is newer. */
export function useLatestPicture(): Pic | null {
  const [snap, setSnap] = useState<Pic | null>(null);
  const [ev, setEv] = useState<Pic | null>(null);
  useEffect(() => onSnapshot(query(collection(db, 'snaps'), orderBy('at', 'desc'), limit(1)),
    (s) => { const d = s.docs[0]?.data(); setSnap(d?.path ? { at: d.at, path: d.path } : null); }, () => setSnap(null)), []);
  useEffect(() => onSnapshot(query(collection(db, 'events'), orderBy('at', 'desc'), limit(5)),
    (s) => { const d = s.docs.map((x) => x.data()).find((x) => x.snapshot); setEv(d ? { at: d.at, path: d.snapshot } : null); }, () => setEv(null)), []);
  return !snap ? ev : !ev ? snap : snap.at >= ev.at ? snap : ev;
}
function useEventPicture(id: string | null): Pic | null {
  const [p, setP] = useState<Pic | null>(null);
  useEffect(() => {
    if (!id) return;
    return onSnapshot(doc(db, 'events', id), (s) => { const d = s.data(); setP(d?.snapshot ? { at: d.at, path: d.snapshot } : null); }, () => setP(null));
  }, [id]);
  return p;
}
function useLiveReady() {
  const [r, setR] = useState(true);   // no status/live doc (older recorder) = assume ready
  useEffect(() => onSnapshot(doc(db, 'status', 'live'), (s) => setR(s.get('ready') !== false), () => setR(true)), []);
  return r;
}

/** Live view through the home PC: we send a WebRTC offer via Firestore, the PC answers and forwards Ring's stream. */
export function Live({ door, ctl, status, loaded = true, fromCache = false, eventId, autoStart, onSeeRing }: {
  door: DoorCtl; ctl: LiveController; status: RecorderStatus | null; loaded?: boolean; fromCache?: boolean; eventId?: string | null; autoStart?: boolean; onSeeRing?: (id: string) => void;
}) {
  useLive(ctl);
  const phase = ctl.phase;
  const cam = status?.cameras?.[0];
  camRef.id = cam?.id;
  const now = useNow(1000);
  const rec = recorderState(status, now);
  const ready = useLiveReady();
  const checking = useNet(fromCache) === 'checking';
  const latest = useLatestPicture();
  const rang = useEventPicture(eventId ?? null);
  const pic = rang ?? latest;
  const poster = useFileUrl(pic?.path).url;
  const ringAt = rang?.at ?? (eventId ? eventAt(eventId) : null);
  const [muted, setMuted] = useState(true);
  const [talking, setTalking] = useState(false);
  const [talkErr, setTalkErr] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const mic = useRef<MediaStream | null>(null);
  const press = useRef<{ at: number; was: boolean } | null>(null);
  const want = useRef(false);   // a release can land while the mic is still opening
  const on = ctl.active;
  const canWatch = loaded && rec.online && ready;

  // Live ending closes the mic and clears its error.
  useEffect(() => {
    ctl.onEnd = () => { mic.current?.getTracks().forEach((t) => t.stop()); mic.current = null; setTalking(false); setTalkErr(null); };
    return () => { ctl.onEnd = () => { mic.current?.getTracks().forEach((t) => t.stop()); mic.current = null; }; };
  }, [ctl]);
  // Once per app launch (the controller remembers), so coming back to this tab after the call ended doesn't ring Ring again.
  useEffect(() => { if (autoStart) ctl.autoStart(); }, [autoStart, ctl]);
  // "Still watching?" is only shown here: its clock runs only while this view is on screen.
  useEffect(() => { ctl.setViewing(true); return () => ctl.setViewing(false); }, [ctl]);

  // Show the stream; tell the session when a frame is on screen (it also finds the first frame from getStats on any tab).
  const stream = ctl.stream;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    // A stream the video element refuses (only seen with stand-ins in tests) must not take the whole app down.
    if (v.srcObject !== stream) { try { v.srcObject = stream; } catch { return; } if (stream) v.play().catch(() => {}); }
    if (!stream) return;
    let off = false;
    const got = () => { if (!off && v.videoWidth > 0) ctl.frame(); };
    const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback;
    if (rvfc) rvfc.call(v, got);
    v.addEventListener('playing', got);
    v.addEventListener('resize', got);
    if (v.videoWidth > 0 && !v.paused) got();
    return () => { off = true; v.removeEventListener('playing', got); v.removeEventListener('resize', got); };
  }, [stream, ctl, phase.s]);

  async function talkOff() {
    want.current = false;
    await ctl.audioTx?.sender.replaceTrack(null).catch(() => {});
    setTalking(false);
  }
  // The mic stays open between talks for the rest of this live view (no re-prompt, no delay); it closes when live ends.
  async function talkOn() {
    setTalkErr(null);
    const tx = ctl.audioTx;
    if (!tx) return;
    want.current = true;
    try {
      mic.current ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (!want.current || ctl.audioTx !== tx) return;
      await tx.sender.replaceTrack(mic.current.getAudioTracks()[0]);
      setMuted(false);   // you'll want to hear the reply
      setTalking(true);
    } catch {
      setTalkErr("Porch couldn't use the microphone. Allow microphone access for Porch, then tap Talk again.");
    }
  }

  const camName = cam?.name ?? 'Front Door';
  const line = !loaded || (checking && !rec.online) ? 'Checking the home PC…' : !rec.online
    ? (rec.since ? `Recorder offline since ${clock(rec.since)}${now - rec.since > 86_400_000 ? ` ${weekday(rec.since)}` : ''}` : "The recorder hasn't checked in yet")
    : !ready ? 'Live view is restarting on the home PC'
    : pic ? `${camName} · picture from ${clock(pic.at)}` : camName;
  const stillLeft = ctl.stillUntil != null ? Math.max(0, Math.ceil((ctl.stillUntil - now) / 1000)) : null;
  const showRing = !!eventId && phase.s !== 'live';

  return (
    <div className="page live-page">
      <h1 className="big">Live</h1>
      <div className={`live-frame ${phase.s}`} data-testid="live-frame">
        {poster && <img className={`live-poster ${on ? '' : 'dim'}`} src={poster} alt="" />}
        <video ref={videoRef} playsInline autoPlay muted={muted} data-testid="live-video" className={phase.s === 'live' ? 'on' : ''} />
        {phase.s === 'live' && <span className="live-badge"><i />LIVE</span>}
        {(phase.s === 'connecting' || phase.s === 'waiting' || phase.s === 'reconnecting') && (
          <div className="live-over busy" role="status">
            <span className="spin" />
            <span>{phase.s === 'connecting' ? `Connecting to ${camName}…` : phase.s === 'waiting' ? 'Waiting for picture…' : 'Reconnecting…'}</span>
          </div>
        )}
        {!on && (
          <div className="live-over">
            {phase.s === 'ended' && <p className="muted">{phase.why}</p>}
            {phase.s === 'error' && <p className="err" role="status">{phase.why}</p>}
            <button className="playbtn" onClick={() => ctl.start()} disabled={!canWatch} data-testid="live-start"
              aria-label={phase.s === 'error' ? 'Try again' : phase.s === 'idle' ? 'Watch live' : 'Watch again'}>
              <svg viewBox="0 0 24 24" aria-hidden><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>
            </button>
            <span className="playlabel">{!loaded ? 'Checking…' : !canWatch ? 'Live unavailable' : phase.s === 'error' ? 'Try again' : phase.s === 'idle' ? 'Watch live' : 'Watch again'}</span>
          </div>
        )}
        {phase.s === 'live' && (
          <button className="live-sound" onClick={() => setMuted(!muted)} aria-label={muted ? 'Turn sound on' : 'Turn sound off'}>
            {muted ? 'Sound off' : 'Sound on'}
          </button>
        )}
        {phase.s === 'live' && stillLeft != null && (
          <div className="still-pill" role="alertdialog" aria-label="Still watching?" data-testid="live-still">
            <span>Still watching? Ends in 0:{String(stillLeft).padStart(2, '0')}</span>
            <button onClick={() => ctl.stop('still-stop')} data-testid="live-still-stop">Stop</button>
            <button className="primary" onClick={() => ctl.keep()} data-testid="live-keep">Keep watching</button>
          </div>
        )}
        <div className={`live-status ${!loaded || (checking && !rec.online) || (rec.online && ready) ? '' : 'bad'}`} data-testid="live-status">
          {showRing && ringAt ? <b>Rang {ringAgo(ringAt, now)} ago · </b> : null}{line}
        </div>
      </div>
      <DoorRow door={door} />
      {showRing && onSeeRing && <button className="link" onClick={() => onSeeRing(eventId!)} data-testid="live-see-ring">See who rang</button>}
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
      {phase.s === 'live' && talkErr && <p className="note err" role="status" data-testid="talk-err">{talkErr}</p>}
      {on && <button className="btn" onClick={() => ctl.stop()} data-testid="live-stop">Stop</button>}
      <p className="note">Live view runs through the home PC, so it only works while the recorder is on.</p>
    </div>
  );
}
