// Shows the front door lock's status once. It can't lock or unlock, and keeps neither the password nor the sign-in.
//   npm -w recorder run lock-status     (in your own terminal: it asks for the SmartRent email, password and code)
import { paths } from './config.ts';
import { writeAtomic } from './ops.ts';
import { askSignIn } from './lock-ask.ts';
import { lockStatus } from './smartrent.ts';

try {
  const { access: token } = await askSignIn();
  const locks = await lockStatus(token);
  const say = (v: boolean | null, yes: string, no: string) => (v === null ? 'unknown' : v ? yes : no);
  const text = locks.length ? locks.map((l) => `${l.name}: ${say(l.locked, 'locked', 'unlocked')}, ${say(l.online, 'online', 'offline')}, battery ${l.battery === null ? 'unknown' : `${l.battery}%`}\n  fields: ${l.fields.join(', ')}`).join('\n') : 'Signed in, but this account has no door lock.';
  console.log(`\n${text}`);
  writeAtomic(paths.lockStatus, `${new Date().toISOString()}\n${text}\n`);
} catch (e) { console.error(`\n${(e as Error).message}`); process.exitCode = 1; }
