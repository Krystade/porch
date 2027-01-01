// Top of Activity. In the Home Screen app: one tap turns on ring alerts, shown until this phone is subscribed (or its
// owner turned alerts off on purpose in Settings). In a Safari tab, or with notifications refused, it says why there
// are no alerts and can be put away for a while (states.ts alertsCard).
import { useEffect, useState } from 'react';
import { savePrefs, sendTestAlert, RINGS_ONLY, type Synced } from './push';
import { justTurnedOn, type AlertsWriter } from './pushsync';
import { alertsCard, type CardHidden } from './states';
import { testAlertMessage, type TestOutcome } from './testalert';

const HIDDEN_KEY = 'porch.alertsCardHidden';
function loadHidden(): CardHidden | null {
  try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? 'null'); } catch { return null; }
}

export function AlertsCard({ uid, alerts, push, onHowToInstall }: { uid: string; alerts: Synced | null; push: AlertsWriter<Synced>; onHowToInstall: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hidden, setHidden] = useState(loadHidden);
  const kind = alertsCard(alerts, hidden, Date.now());
  // How the first alert went. A failure stays until it's read: this phone would otherwise miss rings without anyone knowing.
  const [first, setFirst] = useState<'sending' | TestOutcome | { s: 'error'; why?: string } | null>(null);
  const went = !!first && first !== 'sending' && (first.s === 'sent' || first.s === 'taken');
  useEffect(() => { if (!went) return; const t = setTimeout(() => setFirst(null), 10_000); return () => clearTimeout(t); }, [went]);
  if (first) return (
    <div className="alertcard" data-testid="alerts-first">
      <div className="ac-body" role="status">
        <b>{first === 'sending' ? 'Alerts are on' : went ? 'Alerts are on' : "The test alert didn't arrive"}</b>
        <p className={first === 'sending' || went ? '' : 'ac-err'}>{first === 'sending' ? 'Sending a test alert…' : testAlertMessage(first)}</p>
        {first !== 'sending' && !went && <div className="ac-acts"><button className="btn small" onClick={() => setFirst(null)}>OK</button></div>}
      </div>
    </div>
  );
  if (!kind || !alerts) return null;

  async function turnOn() {
    const before = alerts;
    setBusy(true); setErr(null);
    try {
      const s = await push.tap(savePrefs(uid, kind === 'gone' ? before!.prefs : RINGS_ONLY));
      // A first alert right away, so this phone shows what a ring will look like.
      if (justTurnedOn(before, s)) {
        setFirst('sending');
        sendTestAlert(uid, s.deviceId!).then(setFirst, (e) => setFirst({ s: 'error', why: (e as { code?: string }).code }));
      }
    } catch (e) { setErr((e as Error).message || "Couldn't turn alerts on. Try again."); }
    finally { setBusy(false); }
  }
  function notNow() {
    const h = { state: kind!, at: Date.now() };
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(h)); } catch { /* private mode */ }
    setHidden(h);
  }

  return (
    <div className="alertcard" data-testid="alerts-card">
      <span className="bell" aria-hidden><svg viewBox="0 0 20 20"><path d="M10 2.5a5 5 0 0 0-5 5v3.2L3.6 13.5h12.8L15 10.7V7.5a5 5 0 0 0-5-5zM8 15.5a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg></span>
      <div className="ac-body">
        {kind === 'install' ? <>
          <b>Alerts are off in Safari</b>
          <p>Ring alerts only reach Porch on your Home Screen.</p>
        </> : kind === 'denied' ? <>
          <b>Notifications are off for Porch</b>
          <p>Turn them on in iPhone Settings &gt; Notifications &gt; Porch.</p>
        </> : kind === 'gone' ? <>
          <b>Alerts stopped on this phone</b>
          <p>The subscription expired. One tap turns them back on.</p>
        </> : <>
          <b>Get ring alerts on this phone</b>
          <p>Know when someone's at the door, even with Porch closed.</p>
        </>}
        {err && <p className="ac-err" role="status">{err}</p>}
        {kind === 'install' && (
          <div className="ac-acts">
            <button className="btn primary small" onClick={onHowToInstall}>Show me how</button>
            <button className="btn small" onClick={notNow}>Not now</button>
          </div>
        )}
        {kind === 'denied' && <div className="ac-acts"><button className="btn small" onClick={notNow}>Not now</button></div>}
        {(kind === 'off' || kind === 'gone') && (
          <button className="btn primary small" onClick={turnOn} disabled={busy}>
            {busy ? <><span className="spin" aria-hidden /> Turning on…</> : kind === 'gone' ? 'Turn alerts back on' : 'Turn on ring alerts'}
          </button>
        )}
      </div>
    </div>
  );
}
