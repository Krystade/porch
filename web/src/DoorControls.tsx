// The front door's lock: a bar on Activity (two taps to unlock), a quiet row on Live (hold), and the state behind both.
import { useEffect, useRef, useState } from 'react';
import { doc, onSnapshot, runTransaction } from 'firebase/firestore';
import { auth, db } from './firebase';
import { useNet, useNow } from './data';
import { doorError, doorView, type DoorAsk, type DoorStatus, type DoorView } from './door';

const ANSWER_MS = 40_000, CHECK_MS = 30_000, HOLD_MS = 700, CONFIRM_MS = 4_000;
const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** A transaction, because a plain write made offline would be sent whenever the phone reconnects. */
const send = (what: DoorAsk | 'check', id: string) => runTransaction(db, async (t) => { t.set(doc(db, 'door', what === 'check' ? 'check' : 'do'), { do: what, by: auth.currentUser!.uid, id }); }, { maxAttempts: 1 });

export interface DoorCtl { view: DoorView | null; who?: string[]; busy: DoorAsk | null; err: string | null; ask: (what: DoorAsk) => void }
export function useDoor(): DoorCtl {
  const now = useNow(15_000);
  const [st, setSt] = useState<DoorStatus | null>(null);
  const [cached, setCached] = useState(false);
  const net = useNet(cached);
  const [going, setGoing] = useState<{ what: DoorAsk; id: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => onSnapshot(doc(db, 'status', 'door'), { includeMetadataChanges: true }, (s) => { setCached(s.metadata.fromCache); setSt(s.exists() ? (s.data() as DoorStatus) : null); }, () => setSt(null)), []);
  const there = !!st;
  // Someone may have used the keypad: ask the PC to look while the app is in front.
  useEffect(() => {
    if (!there) return;
    const check = () => { if (!document.hidden) send('check', newId()).catch(() => {}); };
    check();
    const t = setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', check); };
  }, [there]);
  const end = (what: DoorAsk, id: string, result: string) => setGoing((g) => { if (g?.id !== id) return g; setErr(doorError(what, result)); return null; });
  useEffect(() => { if (going && st?.answer?.id === going.id) end(going.what, going.id, st.answer.result); }, [st, going]);
  useEffect(() => { if (!going) return; const t = setTimeout(() => end(going.what, going.id, 'no-answer'), ANSWER_MS); return () => clearTimeout(t); }, [going]);
  useEffect(() => { if (!err) return; const t = setTimeout(() => setErr(null), 8_000); return () => clearTimeout(t); }, [err]);
  return {
    view: doorView(st, Math.max(now, Date.now()), net), who: st?.who, busy: going?.what ?? null, err,
    ask: (what) => {
      if (going) return;
      const id = newId();
      setErr(null); setGoing({ what, id });
      send(what, id).catch(() => end(what, id, 'offline'));
    },
  };
}

const Lock = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 24 24" aria-hidden><rect x="5" y="11" width="14" height="9.5" rx="2.2" fill="currentColor" />
    <path d={open ? 'M8 11V7.5a4 4 0 0 1 7.6-1.7' : 'M8 11V8a4 4 0 0 1 8 0v3'} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg>
);
const working = (d: DoorCtl) => (d.busy === 'unlock' ? 'Unlocking…' : d.busy === 'lock' ? 'Locking…' : null);

export function DoorBar({ door }: { door: DoorCtl }) {
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), CONFIRM_MS); return () => clearTimeout(t); }, [sure]);
  const v = door.view;
  if (!v) return null;
  const tap = () => { if (v.can === 'lock') door.ask('lock'); else if (sure) { setSure(false); door.ask('unlock'); } else setSure(true); };
  return (
    <div className={`doorbar ${v.open ? 'open' : ''}`} data-testid="door-bar">
      <Lock open={v.open} />
      <span className="tx" role="status"><b>{working(door) ?? v.title}</b><small className={door.err ? 'bad' : ''}>{door.err ?? v.sub}</small></span>
      <button className={`btn small ${sure || v.open ? 'primary' : ''}`} disabled={!v.can || !!door.busy} onClick={tap}>
        {door.busy ? <span className="spin" /> : v.can === 'lock' ? 'Lock now' : sure ? 'Tap to confirm' : 'Unlock'}
      </button>
    </div>
  );
}

export function DoorRow({ door }: { door: DoorCtl }) {
  const [held, setHeld] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const drop = () => { clearTimeout(timer.current); setHeld(false); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const v = door.view;
  if (!v) return null;
  const open = v.can === 'unlock';
  return (
    <div className={`doorrow ${v.open ? 'open' : ''}`} data-testid="door-row">
      <Lock open={v.open} />
      <span className={`tx ${door.err ? 'bad' : ''}`} role="status">{door.err ?? working(door) ?? v.title}</span>
      {v.can && !door.busy && (
        <button className={held ? 'held' : ''} onContextMenu={(e) => e.preventDefault()}
          onPointerDown={() => { if (!open) return; setHeld(true); timer.current = setTimeout(() => { setHeld(false); door.ask('unlock'); }, HOLD_MS); }}
          onPointerUp={drop} onPointerCancel={drop} onPointerLeave={drop}
          onClick={(e) => { if (!open) door.ask('lock'); else if (e.detail === 0 && confirm('Unlock the front door?')) door.ask('unlock'); }}>
          <i /><span>{open ? 'Hold to unlock' : 'Lock now'}</span>
        </button>
      )}
    </div>
  );
}
