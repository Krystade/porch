import { useState, type FormEvent } from 'react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from './firebase';
import { HOUSEHOLD_EMAIL } from './config';
import { loginMessage } from './states';
import { pushSupport } from './push';

const isOnline = () => navigator.onLine !== false;

export function Login({ onHowToInstall }: { onHowToInstall?: () => void }) {
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inSafari = pushSupport() === 'home-screen';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (!isOnline()) { setMsg(loginMessage(undefined, false)); return; }
    setBusy(true);
    try { await signInWithEmailAndPassword(auth, HOUSEHOLD_EMAIL, code.trim()); }
    catch (err) { setMsg(loginMessage((err as { code?: string }).code, isOnline())); }
    finally { setBusy(false); }
  }

  return (
    <form className="login" onSubmit={submit}>
      <div className="capbar" aria-hidden />
      <div className="logo" aria-hidden><Logo /></div>
      <h1>Porch</h1>
      <p className="sub">The front door, for the three of you.</p>
      <label><span>Household code</span><input type="password" autoComplete="current-password" autoCapitalize="none" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
      <input type="hidden" autoComplete="username" value={HOUSEHOLD_EMAIL} readOnly />
      {msg && <p className="msg" role="status">{msg}</p>}
      <button className="btn primary" disabled={busy}>{busy ? <><span className="spin" aria-hidden /> Opening…</> : 'Open Porch'}</button>
      {inSafari
        ? <p className="hint">Ask whoever set up Porch for the code. You'll type it here and once more after adding Porch to your Home Screen.</p>
        : <p className="hint">Ask whoever set up Porch for the code. You only type it once.</p>}
      {inSafari && onHowToInstall && <button type="button" className="link" onClick={onHowToInstall}>How to add it to your Home Screen</button>}
    </form>
  );
}

export function Logo() {
  return <svg viewBox="0 0 64 64"><rect x="14" y="8" width="36" height="48" rx="10" fill="#1C1C1E" stroke="#1C9BE6" strokeWidth="3" /><circle cx="32" cy="24" r="6" fill="#1C9BE6" /><circle cx="32" cy="42" r="4" fill="none" stroke="#8E8E93" strokeWidth="2.5" /></svg>;
}
