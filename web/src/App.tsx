import { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from './firebase';
import { Login } from './Login';
import { Activity } from './Activity';
import { Live } from './Live';
import { Settings } from './Settings';
import { useRecorderStatus } from './data';
import { Tabbar, type Tab } from './Tabbar';

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [member, setMember] = useState<{ name: string; email: string } | null | undefined>(undefined);
  const [tab, setTab] = useState<Tab>('activity');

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
  return <Shell uid={user.uid} member={member} tab={tab} setTab={setTab} />;
}

function Shell({ uid, member, tab, setTab }: { uid: string; member: { name: string; email: string }; tab: Tab; setTab: (t: Tab) => void }) {
  const status = useRecorderStatus();
  return (
    <>
      {tab === 'activity' && <Activity status={status} onLive={() => setTab('live')} />}
      {tab === 'live' && <Live cameraId={status?.cameras?.[0]?.id} cameraName={status?.cameras?.[0]?.name} />}
      {tab === 'settings' && <Settings uid={uid} member={member} status={status} />}
      <Tabbar tab={tab} setTab={setTab} />
    </>
  );
}
