import { useState, type FormEvent } from 'react';
import { signInWithEmailAndPassword, sendPasswordResetEmail } from 'firebase/auth';
import { auth } from './firebase';

export function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try { await signInWithEmailAndPassword(auth, email.trim(), password); }
    catch { setMsg("That email and password don't match."); }
    finally { setBusy(false); }
  }
  async function reset() {
    if (!email.trim()) { setMsg('Type your email first.'); return; }
    await sendPasswordResetEmail(auth, email.trim()).catch(() => {});
    setMsg('If that email is on Porch, a reset link is on its way.');
  }

  return (
    <form className="login" onSubmit={submit}>
      <div className="capbar" aria-hidden />
      <div className="logo" aria-hidden><svg viewBox="0 0 64 64"><rect x="14" y="8" width="36" height="48" rx="10" fill="#1C1C1E" stroke="#FFB340" strokeWidth="3" /><circle cx="32" cy="24" r="6" fill="#FFB340" /><circle cx="32" cy="42" r="4" fill="none" stroke="#8E8E93" strokeWidth="2.5" /></svg></div>
      <h1>Porch</h1>
      <p className="sub">The front door, for the three of you.</p>
      <label><span>Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
      <label><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
      {msg && <p className="msg" role="status">{msg}</p>}
      <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <button type="button" className="link" onClick={reset}>Forgot password</button>
    </form>
  );
}
