// Says once when a battery runs low, and once more when it's nearly empty.
import { existsSync, readFileSync } from 'node:fs';
import { writeAtomic } from './ops.ts';

const STEPS = [20, 10];
/** Charged past this, it may warn again. */
const FULL = 35;
/** `told`: the lowest step already told about. */
export function lowBattery(level: number | null | undefined, told: number | null): { told: number | null; tell: boolean } {
  if (typeof level !== 'number') return { told, tell: false };
  if (level >= FULL) return { told: null, tell: false };
  const step = STEPS.filter((s) => level <= s).at(-1) ?? null;
  return step != null && (told == null || step < told) ? { told: step, tell: true } : { told, tell: false };
}
/** Remembers across restarts what it has told. `tell` returns how many phones it reached; none means it tries again next time. */
export class BatteryWatch {
  private busy = false;
  constructor(private file: string, private tell: (level: number) => Promise<number>) {}
  async see(level: number | null | undefined) {
    if (this.busy) return;
    this.busy = true;
    try {
      let told: number | null = null;
      try { if (existsSync(this.file)) { const t = JSON.parse(readFileSync(this.file, 'utf8')).told; if (typeof t === 'number') told = t; } } catch { /* as if nothing was told */ }
      const r = lowBattery(level, told);
      if (r.tell && !await this.tell(level!)) return;
      if (r.told !== told) writeAtomic(this.file, JSON.stringify({ told: r.told }));
    } finally { this.busy = false; }
  }
}
