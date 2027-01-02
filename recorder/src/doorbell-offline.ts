// Says once when Ring has lost the doorbell, and once when it's back. Ring's own app shows it only if you go looking.
import { existsSync, readFileSync } from 'node:fs';
import { writeAtomic } from './ops.ts';

/** A doorbell that changes access point is gone for a minute or two. */
export const OFFLINE_MS = 10 * 60_000;
interface State { since: number | null; told: boolean }
/** Remembers across restarts. `tell` returns how many phones it reached; none means it tries again next time. */
export class OfflineWatch {
  private busy = false;
  constructor(private file: string, private tell: (offline: boolean, since: number) => Promise<number>, private now = () => Date.now()) {}
  /** undefined: Ring didn't say. */
  async see(offline: boolean | undefined) {
    if (this.busy || offline === undefined) return;
    this.busy = true;
    try {
      let s: State = { since: null, told: false };
      try { if (existsSync(this.file)) { const r = JSON.parse(readFileSync(this.file, 'utf8')); s = { since: typeof r.since === 'number' ? r.since : null, told: r.told === true }; } } catch { /* as if it was online */ }
      const next: State = offline ? { since: s.since ?? this.now(), told: s.told } : { since: null, told: false };
      if (offline && !s.told && this.now() - next.since! >= OFFLINE_MS) next.told = await this.tell(true, next.since!) > 0;
      if (!offline && s.told && !await this.tell(false, s.since!)) return;
      if (next.since !== s.since || next.told !== s.told) writeAtomic(this.file, JSON.stringify(next));
    } finally { this.busy = false; }
  }
}
