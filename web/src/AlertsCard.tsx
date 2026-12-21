// Top of Activity in the Home Screen app: one tap turns on ring alerts, shown until this phone is subscribed
// (or its owner turned alerts off on purpose in Settings).
import { useState } from 'react';
import { savePrefs, RINGS_ONLY, type Synced } from './push';

export function AlertsCard({ uid, alerts, setAlerts }: { uid: string; alerts: Synced | null; setAlerts: (s: Synced) => void; onHowToInstall?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!alerts || alerts.optOut) return null;
  const st = alerts.state;
  if (st !== 'off' && st !== 'gone' && st !== 'denied') return null;

  async function turnOn() {
    setBusy(true); setErr(null);
    try { setAlerts(await savePrefs(uid, st === 'gone' ? alerts!.prefs : RINGS_ONLY)); }
    catch (e) { setErr((e as Error).message || "Couldn't turn alerts on. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <div className="alertcard" data-testid="alerts-card">
      <span className="bell" aria-hidden><svg viewBox="0 0 20 20"><path d="M10 2.5a5 5 0 0 0-5 5v3.2L3.6 13.5h12.8L15 10.7V7.5a5 5 0 0 0-5-5zM8 15.5a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg></span>
      <div className="ac-body">
        {st === 'denied' ? <>
          <b>Notifications are off for Porch</b>
          <p>Turn them on in iPhone Settings &gt; Notifications &gt; Porch.</p>
        </> : st === 'gone' ? <>
          <b>Alerts stopped on this phone</b>
          <p>The subscription expired. One tap turns them back on.</p>
        </> : <>
          <b>Get ring alerts on this phone</b>
          <p>Know when someone's at the door, even with Porch closed.</p>
        </>}
        {err && <p className="ac-err" role="status">{err}</p>}
        {st !== 'denied' && (
          <button className="btn primary small" onClick={turnOn} disabled={busy}>
            {busy ? <><span className="spin" aria-hidden /> Turning on…</> : st === 'gone' ? 'Turn alerts back on' : 'Turn on ring alerts'}
          </button>
        )}
      </div>
    </div>
  );
}
