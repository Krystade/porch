import { useEffect, useState } from 'react';
import { countPhones, savePrefs, sendTestAlert, syncPush, NO_PREFS, type Prefs, type Synced } from './push';
import { justTurnedOn, type AlertsWriter } from './pushsync';
import { testAlertMessage, type TestOutcome } from './testalert';
import { recorderState } from './Activity';
import { useNow, useNet, useStorageStatus, fmtBytes, useMode, MODES, signOutHere, type Live } from './data';
import { ago } from './time';
import { phonesLabel } from './states';
import { AccessSettings } from './AccessSettings';
import { MotionAlerts } from './MotionAlerts';
import type { DoorCtl } from './DoorControls';
import { whoFor } from './door';
import type { RecorderStatus } from './types';

export function Settings({ door, uid, status: st, alerts, push, onHowToInstall }: {
  door: DoorCtl; uid: string; member: { name: string; email: string }; status: Live<RecorderStatus>;
  alerts: Synced | null; push: AlertsWriter<Synced>; onHowToInstall: () => void;
}) {
  const now = useNow();
  const status = st.data;
  const [err, setErr] = useState<string | null>(null);
  const [modeErr, setModeErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [phones, setPhones] = useState<number | null>(null);
  const [test, setTest] = useState<{ s: 'sending' } | TestOutcome | { s: 'error'; why?: string } | null>(null);
  const support = alerts?.state === 'install' ? 'home-screen' : alerts?.state === 'unsupported' ? 'unsupported' : 'ok';
  const prefs: Prefs | null = alerts && alerts.state !== 'unknown' ? alerts.prefs : null;
  const on = alerts?.state === 'on' && !!alerts.deviceId;

  const reload = () => {
    setLoadErr(false);
    push.sync(syncPush(uid)).then((s) => setLoadErr(s.state === 'unknown')).catch(() => setLoadErr(true));
  };
  useEffect(() => { if (alerts?.state === 'unknown') setLoadErr(true); }, [alerts?.state]);
  useEffect(() => { countPhones(uid).then(setPhones).catch(() => setPhones(null)); }, [uid, alerts?.state, alerts?.deviceId]);

  const toggle = (k: Exclude<keyof Prefs, 'nearLine'>) => change({ [k]: !p[k] });
  async function change(to: Partial<Prefs>) {
    if (!prefs || busy) return;
    const next = { ...prefs, ...to };
    setBusy(true); setErr(null);
    const before = alerts;
    try {
      const s = await push.tap(savePrefs(uid, next));
      if (justTurnedOn(before, s)) sendTest(s.deviceId);   // first alert right away, result shown under the button
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }
  async function sendTest(id = alerts?.deviceId) {
    if (!id) return;
    setTest({ s: 'sending' });
    try { setTest(await sendTestAlert(uid, id)); }
    catch (e) { setTest({ s: 'error', why: (e as { code?: string }).code }); }
  }
  const rec = recorderState(status, now), net = useNet(st.fromCache);
  const cam = status?.cameras?.[0];
  const stor = useStorageStatus();
  const [mode, setMode] = useMode();
  const off = support !== 'ok' || !prefs || busy || alerts?.state === 'denied';
  const p = prefs ?? NO_PREFS;

  return (
    <div className="page">
      <h1 className="big">Settings</h1>
      <div className="glabel">Mode · everyone</div>
      <div className="modes" role="radiogroup" aria-label="Mode">
        {MODES.map((m) => (
          <button key={m.k} role="radio" aria-checked={mode === m.k} className={mode === m.k ? 'on' : ''} disabled={!mode} onClick={() => { setModeErr(null); setMode(m.k).catch((e) => setModeErr(e.message)); }}>{m.label}</button>
        ))}
      </div>
      <p className="modenote" data-testid="mode-note">{MODES.find((m) => m.k === mode)?.note ?? ' '}</p>
      {modeErr && <p className="modenote err" role="status">{modeErr}</p>}
      {door.view && (<>
        <div className="glabel">Front door</div>
        <div className="group" data-testid="door-settings">
          <Switch label="Unlock on arrival" sub={`${door.who?.length ? `For ${whoFor(door.who)}: their phone` : 'Needs your phone'} arrives, then ${door.who?.length ? 'their' : 'your'} face at the door`} on={door.view.auto} disabled={!door.view.online || !!door.busy}
            onClick={() => door.ask(door.view!.auto ? 'auto-off' : 'auto-on')} />
          {door.view.last && <Line k="Last unlocked" v={door.view.last} />}
        </div>
        {(door.err || (!door.view.online && !door.view.title.startsWith('Checking'))) && <p className={`note ${door.err ? 'err' : ''}`} role="status">{door.err ?? (door.view.title === 'No connection' ? 'No connection.' : "The home PC isn't answering for the door.")}</p>}
        <AccessSettings now={now} />
      </>)}
      <div className="glabel">Alerts on this phone</div>
      <div className="group" data-testid="alerts-group">
        {support === 'home-screen' && (
          <div className="note">Alerts only work when Porch is on your Home Screen. <button className="inline-link" onClick={onHowToInstall}>Show me how</button></div>
        )}
        {support === 'unsupported' && <div className="note">This browser can't get alerts.</div>}
        {alerts?.state === 'denied' && <div className="note err" role="status">Notifications are off for Porch. Turn them on in iPhone Settings &gt; Notifications &gt; Porch.</div>}
        {loadErr && <div className="note err" role="status">Couldn't load this phone's alert settings. <button className="inline-link" onClick={reload}>Retry</button></div>}
        <Switch label="Rings" sub="Someone pressed the doorbell" on={p.rings} disabled={off} onClick={() => toggle('rings')} />
        <MotionAlerts p={p} disabled={off} onChange={change} />
        {p.motion && <Switch label="Only people" sub="Skip motion with nobody in it (Ring's labels, during its plan)" on={p.peopleOnly} disabled={off} onClick={() => toggle('peopleOnly')} />}
        <Switch label="Packages" sub="Delivered, and still out there 2 h later" on={p.packages} disabled={off} onClick={() => toggle('packages')} />
        <Switch label="Daily summary" sub="Today at the door, at 9 PM" on={p.summary} disabled={off} onClick={() => toggle('summary')} />
        <Switch label="Porch offline" sub="The home PC stopped checking in for 10 min, and when it's back" on={p.offlineAlerts} disabled={off} onClick={() => toggle('offlineAlerts')} />
        {err && <div className="note err" role="status">{err}</div>}
        <button className="row-btn tint" onClick={() => sendTest()} disabled={!on || test?.s === 'sending'} data-testid="test-alert">
          {test?.s === 'sending' ? 'Sending test alert…' : 'Send test alert'}
        </button>
        {test && test.s !== 'sending' && (
          <div className={`note ${test.s === 'sent' || test.s === 'taken' ? '' : 'err'}`} role="status" data-testid="test-result">
            {testAlertMessage(test)}
          </div>
        )}
      </div>
      <p className="note" data-testid="phones">{phonesLabel(phones)}{!on && support === 'ok' && phones != null ? ' This one is off.' : ''}</p>
      <div className="glabel">Recorder (the home PC)</div>
      <div className="group">
        <Line k="Status" v={rec.online ? (rec.trouble ?? 'On') : net === 'checking' ? 'Checking…' : net === 'offline' ? 'No connection' : 'Offline'} tone={rec.online ? (rec.trouble ? 'bad' : 'ok') : net === 'ok' ? 'bad' : undefined} />
        <Line k="Last check-in" v={status ? ago(status.at, now) : st.error || st.fromCache ? 'unknown' : 'never'} />
        {cam?.model && <Line k="Doorbell" v={cam.model} />}
        {cam && <Line k="Power" v={cam.wired ? 'Wired' : cam.battery != null ? `Battery ${cam.battery}%` : 'Unknown'} />}
        {cam?.wifi != null && <Line k="Wi-Fi signal" v={`${cam.wifi >= -60 ? "Good" : cam.wifi >= -70 ? "OK" : "Weak"} · ${cam.wifi} dBm`} />}
      </div>
      {stor && (<>
        <div className="glabel">Clip storage</div>
        <div className="group">
          <Bar label="Clips" used={stor.rollingBytes} limit={stor.limitBytes} />
          <Bar label="Kept" used={stor.keptBytes} limit={stor.keptLimitBytes} />
          {stor.oldestAt && <Line k="Oldest clip" v={new Date(stor.oldestAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} />}
        </div>
        <p className="note">When clips fill up, the oldest go first. Kept clips stay until someone un-keeps them.</p>
      </>)}
      <div className="glabel">Account</div>
      <div className="group">
        <Line k="Signed in" v="Household code" />
        <button className="row-btn danger" onClick={() => { void signOutHere(); }}>Sign out</button>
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
