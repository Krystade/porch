// Has the running door watcher start again with the code as it is now, and waits until it has. No admin rights needed.
//   npm -w recorder run door-update     (runs the type check and the door's tests first)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { paths } from './config.ts';

const at = Date.now();
writeFileSync(paths.doorUpdate, new Date().toISOString());
let taken = false;
while (Date.now() - at < 5 * 60_000) {
  await sleep(1000);
  if (!taken && !existsSync(paths.doorUpdate)) { taken = true; console.log('The door watcher has the message; it restarts when nobody is at the door.'); }
  if (!taken && Date.now() - at > 15_000) { console.error('No door watcher answered. Is the PorchDoor task running?'); process.exit(1); }
  const up = readFileSync(paths.doorLog, 'utf8').split('\n').find((l) => l.includes(' trial running for ') && Date.parse(l.slice(0, 24)) > at);
  if (up) { console.log(`Running the new code: ${up.trim()}`); process.exit(0); }
}
console.error('It has not come back yet: see .secrets/door-trial.log'); process.exit(1);
