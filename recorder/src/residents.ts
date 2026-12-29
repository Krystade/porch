// Who the door may open for. Lives in recorder/.secrets (gitignored): a resident's phone and the numbers for their own face,
// added only by them. Nobody else's face is ever written anywhere.
import { existsSync, readFileSync } from 'node:fs';
import { paths } from './config.ts';
import { cosine } from './faces.ts';
import { writeAtomic } from './ops.ts';

export interface Resident {
  name: string; phone: { ip: string; mac: string };
  /** The average of their faces (AuraFace). */
  face: number[];
  /** They looked at the pictures used and said yes, all me. Until then the door ignores this entry. */
  confirmed: boolean;
}
export function loadResidents(file = paths.residents): Resident[] { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []; }
export function saveResident(r: Resident, file = paths.residents) {
  writeAtomic(file, JSON.stringify([...loadResidents(file).filter((x) => x.name !== r.name), r]));
}

/** Measured 2026-12-28 on this door's clips: other people reached 0.32, the resident mostly 0.46 to 0.69. */
export const MATCH = 0.45;
/** Never on one lucky frame: this many matching frames inside this long. */
export const FRAMES = 3, WITHIN_MS = 5_000;
/** A phone counts as "just arrived" this long. */
export const ARRIVED_MS = 5 * 60_000;

/** Says yes once per phone arrival, and only when that same resident's phone and face agree. */
export class DoorDecision {
  private arrived = new Map<string, number>();
  private hits = new Map<string, number[]>();
  constructor(private residents: Resident[]) {}
  phone(name: string, at: number) { this.arrived.set(name, at); }
  /** Whether anyone's phone arrived recently and hasn't been used: otherwise no face could open the door. */
  waiting(at: number) { return [...this.arrived.values()].some((t) => at - t <= ARRIVED_MS); }
  /** One face from one frame. */
  face(v: ArrayLike<number>, at: number): { name: string | null; score: number; open: boolean } {
    let best: Resident | null = null, score = -1;
    for (const r of this.residents) if (r.confirmed) { const s = cosine(v, r.face); if (s > score) { best = r; score = s; } }
    if (!best || !(score >= MATCH)) return { name: null, score, open: false };
    const recent = [...(this.hits.get(best.name) ?? []).filter((t) => at - t <= WITHIN_MS && t !== at), at];
    this.hits.set(best.name, recent);
    const t = this.arrived.get(best.name);
    const open = recent.length >= FRAMES && t != null && at - t <= ARRIVED_MS;
    if (open) { this.arrived.delete(best.name); this.hits.delete(best.name); }
    return { name: best.name, score, open };
  }
}
