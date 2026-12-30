// Shows the front door lock's status once. It can't lock or unlock, and keeps neither the password nor the sign-in.
//   npm -w recorder run lock-status     (in your own terminal: it asks for the SmartRent email, password and code)
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { paths } from './config.ts';
import { writeAtomic } from './ops.ts';
import { lockStatus, signIn } from './smartrent.ts';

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
  const token = await signIn({ email, password, code: async () => (await rl.question('Code SmartRent sent you: ')).trim() });
  const locks = await lockStatus(token);
  const say = (v: boolean | null, yes: string, no: string) => (v === null ? 'unknown' : v ? yes : no);
  const text = locks.length ? locks.map((l) => `${l.name}: ${say(l.locked, 'locked', 'unlocked')}, ${say(l.online, 'online', 'offline')}, battery ${l.battery === null ? 'unknown' : `${l.battery}%`}\n  fields: ${l.fields.join(', ')}`).join('\n') : 'Signed in, but this account has no door lock.';
  console.log(`\n${text}`);
  writeAtomic(paths.lockStatus, `${new Date().toISOString()}\n${text}\n`);
} catch (e) { console.error(`\n${(e as Error).message}`); process.exitCode = 1; }
finally { rl.close(); }
