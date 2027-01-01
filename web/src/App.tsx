import { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, onSnapshot, type FirestoreError } from 'firebase/firestore';
import { auth, db } from './firebase';
import { Login, Logo } from './Login';
import { Activity } from './Activity';
import { Live, useLiveController } from './Live';
import { alertDials } from './talk';
import { Settings } from './Settings';
import { useDoor } from './DoorControls';
import { reconnect, signOutHere, useRecorderStatus } from './data';
import { Tabbar, type Tab } from './Tabbar';
import { memberGate, type Gate } from './states';
import { pushSupport, syncPush, type Synced } from './push';
import { alertsWriter } from './pushsync';
import { InstallSheet, installSheetSeen, markInstallSheetSeen } from './Install';
import { OPEN_MSG } from './swclick';

type Member = { name: string; email: string };

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [gate, setGate] = useState<{ g: Gate; member?: Member } | undefined>(undefined);
  const [tries, setTries] = useState(0);
  // A ring alert opens ?live=1: go straight to Live and start watching (then drop the flag so a reload doesn't redial).
  const [autoLive] = useState(() => new URLSearchParams(location.search).has('live'));
  // ?event=<id> (or the older ?e=<id>) names the ring that sent the alert: Live shows its picture and how long ago it rang.
  const [liveEvent] = useState(() => { const q = new URLSearchParams(location.search); return q.has('live') ? q.get('event') ?? q.get('e') : null; });
  const [tab, setTab] = useState<Tab>(autoLive ? 'live' : 'activity');
  const [sheet, setSheet] = useState(() => pushSupport() === 'home-screen' && !installSheetSeen());
  const closeSheet = () => { markInstallSheetSeen(); setSheet(false); };
  useEffect(() => {
    if (!autoLive) return;
    const u = new URL(location.href); u.searchParams.delete('live'); history.replaceState(null, '', u);
  }, [autoLive]);
  // A notification tap that landed on a window the service worker couldn't navigate.
  useEffect(() => {
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const on = (e: MessageEvent) => { if (e.data?.type === OPEN_MSG && typeof e.data.url === 'string') location.assign(e.data.url); };
    sw.addEventListener('message', on);
    sw.startMessages?.();
    return () => sw.removeEventListener('message', on);
  }, []);

  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    setGate(undefined);
    if (!user) return;
    // includeMetadataChanges: the server confirming "no such member" only flips fromCache, which otherwise fires nothing.
    return onSnapshot(doc(db, 'members', user.uid), { includeMetadataChanges: true },
      (s) => setGate({ g: memberGate({ exists: s.exists(), fromCache: s.metadata.fromCache }), member: s.exists() ? (s.data() as Member) : undefined }),
      (e) => setGate({ g: memberGate({ error: (e as FirestoreError).code }) }));
  }, [user, tries]);

  const install = sheet && <InstallSheet signedIn={!!user} onClose={closeSheet} />;
  if (user === undefined) return <Splash />;
  if (!user) return <>{<Login onHowToInstall={() => setSheet(true)} />}{install}</>;
  if (!gate || gate.g === 'unknown') return <Splash slow={gate?.g === 'unknown'} onRetry={() => { reconnect().finally(() => setTries((n) => n + 1)); }} />;
  if (gate.g === 'denied' || !gate.member) return (
    <div className="center-card">
      <h1>Not in the household</h1>
      <p>Porch doesn't know this sign-in. Sign out and enter the household code again.</p>
      <button className="btn" onClick={() => { void signOutHere(); }}>Sign out</button>
    </div>
  );
  return <><Shell uid={user.uid} member={gate.member} tab={tab} setTab={setTab} autoLive={autoLive} liveEvent={liveEvent} onHowToInstall={() => setSheet(true)} />{install}</>;
}

/** Starting up. Firestore answering only from the phone (no signal) is "can't reach", never "not in the household". */
function Splash({ slow, onRetry }: { slow?: boolean; onRetry?: () => void }) {
  const [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 5000); return () => clearTimeout(t); }, []);
  const stuck = slow && late;
  return (
    <div className="splash" data-testid="splash">
      <div className="logo" aria-hidden><Logo /></div>
      {!stuck && <span className="spin big" aria-label="Loading" />}
      {stuck && (
        <div className="stuck" role="status">
          <h1>Can't reach Porch</h1>
          <p>No connection right now. Porch keeps trying and opens as soon as it's back.</p>
          <button className="btn" onClick={onRetry}>Retry</button>
        </div>
      )}
    </div>
  );
}

function Shell({ uid, member, tab, setTab, autoLive, liveEvent, onHowToInstall }: { uid: string; member: Member; tab: Tab; setTab: (t: Tab) => void; autoLive: boolean; liveEvent: string | null; onHowToInstall: () => void }) {
  const status = useRecorderStatus();
  const door = useDoor();
  const live = useLiveController();   // one session for the app: switching tabs doesn't hang up
  const [dial] = useState(() => autoLive && alertDials(liveEvent, Date.now()));
  const seeRing = (id: string) => { const u = new URL(location.href); u.searchParams.delete('event'); u.searchParams.set('e', id); history.replaceState(null, '', u); setTab('activity'); };
  // Re-sync this phone's push subscription on every open (re-subscribe if dropped, store a rotated endpoint).
  // Taps (savePrefs) and re-syncs both set it; a re-sync that overlapped a tap is dropped, so a tap always wins.
  const [alerts, setAlerts] = useState<Synced | null>(null);
  const push = useMemo(() => alertsWriter<Synced>(setAlerts), []);
  useEffect(() => { push.sync(syncPush(uid)).catch(() => {}); }, [uid, push]);
  return (
    <>
      {tab === 'activity' && <Activity door={door} status={status} onLive={() => setTab('live')} uid={uid} alerts={alerts} push={push} onHowToInstall={onHowToInstall} />}
      {tab === 'live' && <Live door={door} ctl={live} status={status.data} loaded={!!status.loaded} fromCache={status.fromCache} eventId={liveEvent} autoStart={dial} onSeeRing={seeRing} />}
      {tab === 'settings' && <Settings door={door} uid={uid} member={member} status={status} alerts={alerts} push={push} onHowToInstall={onHowToInstall} />}
      <Tabbar tab={tab} setTab={setTab} />
    </>
  );
}
