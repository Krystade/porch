// Keeps one program running, and starts it again when asked to load new code. The Scheduled Task runs the keeper, which
// never needs replacing; the task itself can only be changed or restarted from an elevated PowerShell.
import type { ChildProcess } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { type Log, minutes } from './ops.ts';

export interface Keeping {
  start: () => ChildProcess; log: Log;
  /** Its appearance asks for a restart. Deleted once seen. */
  request: string;
  pollMs?: number; first?: number; max?: number;
  /** Ran at least this long: whatever ended it isn't a crash loop. */
  steadyMs?: number;
  /** An asked program that hasn't stopped by itself in this long is stopped. */
  patienceMs?: number;
}
/** The program is told 'update' and stops itself when it's a good moment. */
export function keepRunning(k: Keeping): { stop: () => void } {
  const first = k.first ?? 10_000, max = k.max ?? 5 * 60_000;
  let child: ChildProcess | null = null, delay = first, asked = false, over = false, wait: NodeJS.Timeout | undefined, late: NodeJS.Timeout | undefined;
  rmSync(k.request, { force: true });   // starting now anyway
  const run = () => {
    const at = Date.now(), c = child = k.start();
    let ended = false, errors = '';
    c.stderr?.on('data', (b) => { errors = (errors + b).slice(-2000); });
    const end = (why: string) => {
      if (ended) return;
      ended = true; child = null; clearTimeout(late);
      if (over) return;
      if (asked) { asked = false; delay = first; k.log('starting again with the new code'); run(); return; }
      if (Date.now() - at >= (k.steadyMs ?? 5 * 60_000)) delay = first;
      k.log(`stopped (${why}), starting again in ${minutes(delay)}${errors.trim() ? `: ${errors.trim()}` : ''}`);
      wait = setTimeout(run, delay);
      delay = Math.min(delay * 2, max);
    };
    c.once('exit', (code, sig) => end(sig ?? `code ${code}`));
    c.once('error', (e) => end(e.message));
  };
  const poll = setInterval(() => {
    if (!existsSync(k.request)) return;
    rmSync(k.request, { force: true });
    if (asked) return;
    if (!child) { clearTimeout(wait); delay = first; k.log('new code: starting now'); run(); return; }
    asked = true; k.log('new code: stopping when nobody is at the door');
    const c = child;
    c.send?.('update', () => { /* already gone: its exit is handled */ });
    late = setTimeout(() => c.kill(), k.patienceMs ?? 10 * 60_000);
  }, k.pollMs ?? 2000);
  run();
  return { stop() { over = true; clearInterval(poll); clearTimeout(wait); clearTimeout(late); child?.kill(); } };
}
/** In the program: stops once `idle` when asked to update, and at once if its keeper is gone, which would start another. */
export function heedKeeper(idle: () => boolean, exit: () => void = () => process.exit(0), everyMs = 500) {
  if (!process.send) return;
  process.on('disconnect', exit);
  process.on('message', (m) => { if (m === 'update') setInterval(() => { if (idle()) exit(); }, everyMs); });
}
