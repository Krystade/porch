import { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from './firebase';
import { Login } from './Login';
import { Activity } from './Activity';
import { Live, useLiveController } from './Live';
import { alertDials } from './talk';
import { Settings } from './Settings';
import { useRecorderStatus } from './data';
import { Tabbar, type Tab } from './Tabbar';

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [member, setMember] = useState<{ name: string; email: string } | null | undefined>(undefined);
  // A ring alert opens ?live=1: go straight to Live and start watching (then drop the flag so a reload doesn't redial).
  const [autoLive] = useState(() => new URLSearchParams(location.search).has('live'));
  // ?event=<id> (or the older ?e=<id>) names the ring that sent the alert: Live shows its picture and how long ago it rang.
  const [liveEvent] = useState(() => { const q = new URLSearchParams(location.search); return q.has('live') ? q.get('event') ?? q.get('e') : null; });
  const [tab, setTab] = useState<Tab>(autoLive ? 'live' : 'activity');
  useEffect(() => {
    if (!autoLive) return;
    const u = new URL(location.href); u.searchParams.delete('live'); history.replaceState(null, '', u);
  }, [autoLive]);

  useEffect(() => onAuthStateChanged(auth, setUser), []);
  useEffect(() => {
    if (!user) { setMember(user === null ? null : undefined); return; }
    return onSnapshot(doc(db, 'members', user.uid), (s) => setMember(s.exists() ? (s.data() as { name: string; email: string }) : null),
      () => setMember(null));
  }, [user]);

  if (user === undefined || (user && member === undefined)) return <div className="splash" />;
  if (!user) return <Login />;
  if (!member) return (
    <div className="center-card">
      <h1>Not in the household</h1>
      <p>{user.email} isn't on Porch's list.</p>
      <button className="btn" onClick={() => signOut(auth)}>Sign out</button>
    </div>
  );
  return <Shell uid={user.uid} member={member} tab={tab} setTab={setTab} autoLive={autoLive} liveEvent={liveEvent} />;
}

function Shell({ uid, member, tab, setTab, autoLive, liveEvent }: { uid: string; member: { name: string; email: string }; tab: Tab; setTab: (t: Tab) => void; autoLive: boolean; liveEvent: string | null }) {
  const status = useRecorderStatus();
  const live = useLiveController();   // one session for the app: switching tabs doesn't hang up
  const [dial] = useState(() => autoLive && alertDials(liveEvent, Date.now()));
  const seeRing = (id: string) => { const u = new URL(location.href); u.searchParams.delete('event'); u.searchParams.set('e', id); history.replaceState(null, '', u); setTab('activity'); };
  return (
    <>
      {tab === 'activity' && <Activity status={status} onLive={() => setTab('live')} />}
      {tab === 'live' && <Live ctl={live} status={status} eventId={liveEvent} autoStart={dial} onSeeRing={seeRing} />}
      {tab === 'settings' && <Settings uid={uid} member={member} status={status} />}
      <Tabbar tab={tab} setTab={setTab} />
    </>
  );
}
