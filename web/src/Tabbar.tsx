import type { ReactElement } from 'react';
export type Tab = 'activity' | 'live' | 'settings';

const icons: Record<Tab, ReactElement> = {
  activity: <svg viewBox="0 0 26 24"><rect x="3" y="4" width="20" height="16" rx="3" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M8 10h10M8 14h6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
  live: <svg viewBox="0 0 26 24"><circle cx="13" cy="12" r="8" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="13" cy="12" r="3" fill="currentColor" /></svg>,
  settings: <svg viewBox="0 0 26 24"><circle cx="13" cy="12" r="3.2" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M13 3v3M13 18v3M4 12h3M19 12h3M6.6 5.6l2 2M17.4 16.4l2 2M6.6 18.4l2-2M17.4 7.6l2-2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>,
};
const labels: Record<Tab, string> = { activity: 'Activity', live: 'Live', settings: 'Settings' };

export function Tabbar({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  return (
    <nav className="tabbar">
      {(Object.keys(labels) as Tab[]).map((t) => (
        <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)} aria-current={t === tab}>
          {icons[t]}{labels[t]}
        </button>
      ))}
    </nav>
  );
}
