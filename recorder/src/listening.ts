// Firestore gives up on a listener for good after about two minutes without internet, and never says it's gone beyond one
// error. This starts it again until it works. On 2027-01-01 a five-minute outage left the door button dead until a restart.
import type { Log } from './ops.ts';

export interface Heard<S> { onSnapshot(next: (s: S) => void, failed: (e: Error) => void): () => void }
export interface Listening {
  log: Log;
  /** What can't be heard meanwhile, for the log. */
  what: string;
  firstMs?: number; maxMs?: number;
  /** Told when it goes deaf and when it hears again. */
  changed?: (hears: boolean) => void;
}
/** After an outage `next` gets everything once more, as at the start, so it must not mind seeing something twice. */
export function keepListening<S>(q: Heard<S>, next: (s: S) => void, o: Listening): () => void {
  const first = o.firstMs ?? 5_000;
  let stop = () => {}, over = false, deaf = false, delay = first, timer: NodeJS.Timeout | undefined;
  const start = () => {
    stop = q.onSnapshot((s) => {
      delay = first;
      if (deaf) { deaf = false; o.log(`${o.what}: heard again`); o.changed?.(true); }
      next(s);
    }, (e) => {
      if (over) return;
      if (!deaf) { deaf = true; o.log(`${o.what} can't be heard, trying again until it works: ${e.message}`); o.changed?.(false); }
      timer = setTimeout(start, delay);
      delay = Math.min(delay * 2, o.maxMs ?? 60_000);
    });
  };
  start();
  return () => { over = true; clearTimeout(timer); stop(); };
}
