// Turns the real door unlock on or off. On asks for the SmartRent sign-in and keeps it (not the password) in .secrets.
//   npm -w recorder run door-unlock -- on | off
import { askSignIn } from './lock-ask.ts';
import { loadConfig, paths } from './config.ts';
import { doorSwitch, forgetSession, saveSession, setSwitch } from './door-switch.ts';
import { Pusher, vapidSender } from './push.ts';
import { lockStatus } from './smartrent.ts';
import { Store } from './store.ts';

const want = process.argv[2];
try {
  if (want === 'off') {
    setSwitch({ on: false }); forgetSession();
    console.log('Door unlock is OFF, and the SmartRent sign-in is deleted.');
  } else if (want === 'on') {
    const cfg = loadConfig();
    const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
    // First: without a phone to alert, nobody would know the door had opened.
    const n = await new Pusher(store, vapidSender(cfg.vapid!), console.log).notify({ kind: 'unlock', title: 'Door unlock is being turned on', body: "You'll get an alert like this each time the door unlocks.", url: cfg.appUrl, tag: 'door' });
    if (!n) throw new Error('No phone gets Porch alerts, so this stays off. On your iPhone, open Porch, go to Settings and turn alerts on, then run this again.');
    console.log(`Test alert sent to ${n} phone(s).`);
    const s = await askSignIn();
    const locks = await lockStatus(s.access);
    if (locks.length !== 1) throw new Error(`Expected one lock, found ${locks.length}. Still off.`);
    saveSession(s); setSwitch({ on: true, lockId: locks[0].id });
    console.log(`Door unlock is ON for ${locks[0].name}. To turn it off: npm.cmd -w recorder run door-unlock -- off`);
  } else console.log(`Door unlock is ${doorSwitch().on ? 'ON' : 'OFF'}. Use: door-unlock -- on | off`);
} catch (e) { console.error((e as Error).message); process.exitCode = 1; }
process.exit();
