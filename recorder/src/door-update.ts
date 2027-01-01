// Has the running door watcher or recorder start again with the code as it is now, and waits until it has. No admin
// rights needed.
//   npm -w recorder run door-update         (runs the type check and the door's tests first)
//   npm -w recorder run recorder-update     (the same for the recorder)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { paths } from './config.ts';

const recorder = process.argv[2] === 'recorder';
const it = recorder ? { request: paths.recorderUpdate, log: paths.log, up: ' watching ', who: 'recorder', when: 'no clip is being saved', task: 'PorchRecorder' }
  : { request: paths.doorUpdate, log: paths.doorLog, up: ' trial running for ', who: 'door watcher', when: 'nobody is at the door', task: 'PorchDoor' };
const at = Date.now();
writeFileSync(it.request, new Date().toISOString());
let taken = false;
while (Date.now() - at < 5 * 60_000) {
  await sleep(1000);
  if (!taken && !existsSync(it.request)) { taken = true; console.log(`The ${it.who} has the message; it restarts when ${it.when}.`); }
  if (!taken && Date.now() - at > 15_000) { console.error(`No ${it.who} answered. Is the ${it.task} task running?`); process.exit(1); }
  const up = readFileSync(it.log, 'utf8').split('\n').find((l) => l.includes(it.up) && Date.parse(l.slice(0, 24)) > at);
  if (up) { console.log(`Running the new code: ${up.trim()}`); process.exit(0); }
}
console.error(`It has not come back yet: see ${it.log}`); process.exit(1);
