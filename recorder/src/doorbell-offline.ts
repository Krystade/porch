// Says once when Ring has lost the doorbell, and once when it's back. Ring's own app shows it only if you go looking.
// Ring can go on saying "offline" long after the doorbell works again (Jan 1, 2027: over two hours, with visits and video
// coming in), so a visit it reports since then counts for more than what Ring says.
import { existsSync, readFileSync } from 'node:fs';
import { writeAtomic } from './ops.ts';

/** A doorbell that changes access point is gone for a minute or two. */
export const OFFLINE_MS = 10 * 60_000;
/** How long a visit proves Ring's "offline" wrong. After a day without one, Ring is believed again. */
export const SEEN_MS = 24 * 60 * 60_000;
/** `seen`: the last visit since Ring began saying "offline". */
interface State { since: number | null; told: boolean; seen: number | null }
/** Remembers across restarts. `tell` returns how many phones it reached; none means it tries again next time. */
export class OfflineWatch {
  private busy = false;
  constructor(private file: string, private tell: (offline: boolean, since: number) => Promise<number>, private now = () => Date.now()) {}
  private read(): State {
    const num = (x: unknown) => typeof x === 'number' ? x : null;
    try { if (existsSync(this.file)) { const r = JSON.parse(readFileSync(this.file, 'utf8')); return { since: num(r.since), told: r.told === true, seen: num(r.seen) }; } } catch { /* as if it was online */ }
    return { since: null, told: false, seen: null };
  }
  /** The last visit that proves Ring wrong, if any. */
  private proof(s: State, lastVisit: number): number | null {
    const seen = s.seen !== null ? Math.max(s.seen, lastVisit) : s.since !== null && lastVisit > s.since ? lastVisit : null;
    return seen !== null && this.now() - seen < SEEN_MS ? seen : null;
  }
  /** Whether it really is offline, given what Ring says and when the last visit began. */
  really(says: boolean | undefined, lastVisit = 0) { return says && this.proof(this.read(), lastVisit) !== null ? false : says; }
  /** undefined: Ring didn't say. */
  async see(says: boolean | undefined, lastVisit = 0) {
    if (this.busy || says === undefined) return;
    this.busy = true;
    try {
      const s = this.read(), seen = says ? this.proof(s, lastVisit) : null, offline = says && seen === null;
      const next: State = offline ? { since: s.since ?? this.now(), told: s.told, seen } : { since: null, told: false, seen };
      if (offline && !s.told && this.now() - next.since! >= OFFLINE_MS) next.told = await this.tell(true, next.since!) > 0;
      if (!offline && s.told && !await this.tell(false, s.since!)) return;
      if (next.since !== s.since || next.told !== s.told || next.seen !== s.seen) writeAtomic(this.file, JSON.stringify(next));
    } finally { this.busy = false; }
  }
}
