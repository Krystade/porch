import { useEffect, useState } from 'react';
import { signOut } from 'firebase/auth';
import { auth } from './firebase';
import { loadPrefs, pushSupport, savePrefs, NO_PREFS, type Prefs } from './push';
import { recorderState } from './Activity';
import { useNow, useStorageStatus, fmtBytes, useMode, MODES } from './data';
import { ago } from './time';
import type { RecorderStatus } from './types';

export function Settings({ uid, status }: { uid: string; member: { name: string; email: string }; status: RecorderStatus | null }) {
  const now = useNow();
  const support = pushSupport();
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { loadPrefs(uid).then(setPrefs).catch(() => setPrefs(NO_PREFS)); }, [uid]);

  async function toggle(k: keyof Prefs) {
    if (!prefs || busy) return;
    const next = { ...prefs, [k]: !prefs[k] };
    setBusy(true); setErr(null);
    try { setPrefs(await savePrefs(uid, next)); } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }
  const rec = recorderState(status, now);
  const cam = status?.cameras?.[0];
  const st = useStorageStatus();
  const [mode, setMode] = useMode();

  return (
    <div className="page">
      <h1 className="big">Settings</h1>
      <div className="glabel">Mode · everyone</div>
      <div className="modes" role="radiogroup" aria-label="Mode">
        {MODES.map((m) => (
          <button key={m.k} role="radio" aria-checked={mode === m.k} className={mode === m.k ? 'on' : ''} disabled={!mode} onClick={() => setMode(m.k).catch((e) => setErr(e.message))}>{m.label}</button>
        ))}
      </div>
      <p className="modenote" data-testid="mode-note">{MODES.find((m) => m.k === mode)?.note ?? ' '}</p>
      <div className="glabel">Alerts on this phone</div>
      <div className="group">
        {support === 'home-screen' && <div className="note">Add Porch to your Home Screen first: Share button → Add to Home Screen, then open it from there.</div>}
        {support === 'unsupported' && <div className="note">This browser can't get alerts.</div>}
        <Switch label="Rings" sub="Someone pressed the doorbell" on={!!prefs?.rings} disabled={support !== 'ok' || !prefs || busy} onClick={() => toggle('rings')} />
        <Switch label="Motion" sub="Anything moving at the door" on={!!prefs?.motion} disabled={support !== 'ok' || !prefs || busy} onClick={() => toggle('motion')} />
        {prefs?.motion && <Switch label="Only people" sub="Skip motion with nobody in it (Ring's labels, during its plan)" on={!!prefs?.peopleOnly} disabled={support !== 'ok' || busy} onClick={() => toggle('peopleOnly')} />}
        <Switch label="Packages" sub="Delivered, and still out there 2 h later" on={!!prefs?.packages} disabled={support !== 'ok' || !prefs || busy} onClick={() => toggle('packages')} />
        <Switch label="Daily summary" sub="Today at the door, at 9 PM" on={!!prefs?.summary} disabled={support !== 'ok' || !prefs || busy} onClick={() => toggle('summary')} />
      </div>
      {err && <p className="msg">{err}</p>}
      <div className="glabel">Recorder (the home PC)</div>
      <div className="group">
        <Line k="Status" v={rec.online ? 'On' : 'Offline'} tone={rec.online ? 'ok' : 'bad'} />
        <Line k="Last check-in" v={status ? ago(status.at, now) : 'never'} />
        {cam?.model && <Line k="Doorbell" v={cam.model} />}
        {cam && <Line k="Power" v={cam.wired ? 'Wired' : cam.battery != null ? `Battery ${cam.battery}%` : 'Unknown'} />}
        {cam?.wifi != null && <Line k="Wi-Fi signal" v={`${cam.wifi >= -60 ? "Good" : cam.wifi >= -70 ? "OK" : "Weak"} · ${cam.wifi} dBm`} />}
      </div>
      {st && (<>
        <div className="glabel">Clip storage</div>
        <div className="group">
          <Bar label="Clips" used={st.rollingBytes} limit={st.limitBytes} />
          <Bar label="Kept" used={st.keptBytes} limit={st.keptLimitBytes} />
          {st.oldestAt && <Line k="Oldest clip" v={new Date(st.oldestAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} />}
        </div>
        <p className="note">When clips fill up, the oldest go first. Kept clips stay until someone un-keeps them.</p>
      </>)}
      <div className="glabel">Account</div>
      <div className="group">
        <Line k="Signed in" v="Household code" />
        <button className="row-btn danger" onClick={() => signOut(auth)}>Sign out</button>
      </div>
    </div>
  );
}

function Switch({ label, sub, on, disabled, onClick }: { label: string; sub: string; on: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button className="line switch" role="switch" aria-checked={on} disabled={disabled} onClick={onClick}>
      <span><span className="k">{label}</span><span className="ks">{sub}</span></span>
      <span className={`sw ${on ? 'on' : ''}`}><i /></span>
    </button>
  );
}
function Line({ k, v, tone }: { k: string; v: string; tone?: 'ok' | 'bad' }) {
  return <div className="line"><span className="k">{k}</span><span className={`v ${tone ?? ''}`}>{v}</span></div>;
}

function Bar({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = Math.min(100, (used / limit) * 100);
  return (
    <div className="line bar-line">
      <span className="k">{label}</span>
      <span className="meter"><i style={{ width: `${pct}%` }} className={pct > 90 ? 'hot' : ''} /></span>
      <span className="v">{fmtBytes(used)} of {fmtBytes(limit)}</span>
    </div>
  );
}
