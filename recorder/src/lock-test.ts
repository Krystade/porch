// Unlocks the front door, waits 10 seconds and locks it again. Run by hand by the resident; the sign-in isn't saved.
//   npm -w recorder run lock-test
import { setTimeout as sleep } from 'node:timers/promises';
import { askSignIn } from './lock-ask.ts';
import { paths } from './config.ts';
import { fileLog } from './ops.ts';
import { LockLine, lockStatus, relock } from './smartrent.ts';

const OPEN_MS = 10_000;
const save = fileLog(paths.lockTest);
const log = (m: string) => { console.log(m); save(m); };
const secs = (t: number) => `${((Date.now() - t) / 1000).toFixed(1)} s`;
const stop = new AbortController();
// Ctrl+C or closing the window never leaves the door open: it cuts the wait short and goes straight to locking.
for (const s of ['SIGINT', 'SIGBREAK', 'SIGHUP', 'SIGTERM'] as const) process.on(s, () => stop.abort());
try {
  const { access: token } = await askSignIn();
  const locks = await lockStatus(token);
  if (locks.length !== 1) throw new Error(`expected one lock, found ${locks.length}: nothing was sent`);
  const [lock] = locks;
  if (lock.online !== true || lock.locked !== true) throw new Error('the lock is offline or not locked to begin with: nothing was sent');
  const line = await LockLine.open(token, lock.id);
  if (stop.signal.aborted) throw new Error('stopped: nothing was sent');
  try {
    log('unlocking');
    const t = Date.now();
    log(await line.set(false) ? `UNLOCKED: the lock confirmed after ${secs(t)}` : 'no confirmation that it unlocked');
    log('locking again in 10 s');
    await sleep(OPEN_MS, undefined, { signal: stop.signal }).catch(() => {});
  } finally {
    line.close();
    const t = Date.now();
    log('locking');
    if (await relock(() => LockLine.open(token, lock.id), log)) log(`LOCKED: the lock confirmed after ${secs(t)}`);
    else { log('COULD NOT CONFIRM THE DOOR IS LOCKED. Lock it by hand now.'); process.exitCode = 1; }
  }
  const after = (await lockStatus(token).catch(() => [])).find((l) => l.id === lock.id)?.locked;
  log(`SmartRent now says: ${after === true ? 'locked' : after === false ? 'UNLOCKED' : 'unknown'}`);
} catch (e) { log((e as Error).message); process.exitCode = 1; }
