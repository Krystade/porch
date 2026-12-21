import { useState, type FormEvent } from 'react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from './firebase';
import { HOUSEHOLD_EMAIL } from './config';

export function Login() {
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try { await signInWithEmailAndPassword(auth, HOUSEHOLD_EMAIL, code.trim()); }
    catch { setMsg("That code isn't right."); }
    finally { setBusy(false); }
  }

  return (
    <form className="login" onSubmit={submit}>
      <div className="capbar" aria-hidden />
      <div className="logo" aria-hidden><svg viewBox="0 0 64 64"><rect x="14" y="8" width="36" height="48" rx="10" fill="#1C1C1E" stroke="#1C9BE6" strokeWidth="3" /><circle cx="32" cy="24" r="6" fill="#1C9BE6" /><circle cx="32" cy="42" r="4" fill="none" stroke="#8E8E93" strokeWidth="2.5" /></svg></div>
      <h1>Porch</h1>
      <p className="sub">The front door, for the three of you.</p>
      <label><span>Household code</span><input type="password" autoComplete="current-password" autoCapitalize="none" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
      <input type="hidden" autoComplete="username" value={HOUSEHOLD_EMAIL} readOnly />
      {msg && <p className="msg" role="status">{msg}</p>}
      <button className="btn primary" disabled={busy}>{busy ? 'Opening…' : 'Open Porch'}</button>
      <p className="hint">Ask whoever set up Porch for the code. You only type it once.</p>
    </form>
  );
}
