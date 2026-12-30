// Asks for the SmartRent sign-in in the person's own terminal. The password is never shown or saved.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { type Session, signIn } from './smartrent.ts';

/** Signs in and returns the session. The keyboard is let go of afterwards. */
export async function askSignIn(): Promise<Session> {
  if (!process.stdin.isTTY) { console.error('Run this in your own terminal window.'); process.exit(1); }
  let hide = false;
  const out = new Writable({ write(c, _e, done) { if (!hide) process.stdout.write(c); done(); } });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true, historySize: 0 });
  const secret = async (q: string) => {
    process.stdout.write(q); hide = true;
    try { return await rl.question(''); } finally { hide = false; process.stdout.write('\n'); }
  };
  try {
    const email = (await rl.question('SmartRent email: ')).trim();
    const password = await secret('SmartRent password (hidden): ');
    return await signIn({ email, password, code: async () => (await rl.question('Code SmartRent sent you: ')).trim() });
  } finally { rl.close(); }
}
