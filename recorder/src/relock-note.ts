// A note on disk that Porch unlocked the door and still has to lock it, so a crash or restart in between isn't forgotten.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { paths } from './config.ts';
import { writeAtomic } from './ops.ts';

/** Older than this, someone has likely dealt with the door: only worth a look at the lock and an alert. */
export const RELOCK_FRESH_MS = 10 * 60_000;
export const noteRelock = (at = Date.now(), file = paths.relock) => writeAtomic(file, JSON.stringify({ at }));
export function relockDone(file = paths.relock) { for (const f of [file, `${file}.bak`]) rmSync(f, { force: true }); }
/** 'lock': watch the door and lock it as usual. 'tell': say so if it's still unlocked. */
export function relockLeft(now = Date.now(), file = paths.relock): 'lock' | 'tell' | null {
  if (!existsSync(file)) return null;
  try { const at = JSON.parse(readFileSync(file, 'utf8')).at; return typeof at === 'number' && now - at >= 0 && now - at < RELOCK_FRESH_MS ? 'lock' : 'tell'; } catch { return 'tell'; }
}
