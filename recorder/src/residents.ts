// Who the door may open for when their phone and face agree. Lives in recorder/.secrets (gitignored): a resident's phone and the numbers for their own face,
// added only by them. Everyone else, and access times by face alone: people.ts.
import { existsSync, readFileSync } from 'node:fs';
import { paths } from './config.ts';
import { cosine } from './faces.ts';
import { likeness } from './people.ts';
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
/** Without a phone to back it up. Jack lowered it from 0.5 on 2026-12-30: on 92 clips the closest wrong person held 0.36 over
 * three pictures in 5 s, 0.39 in one. Few real strangers among them. */
export const ALONE = 0.45;
/** Never on one lucky frame: this many matching frames inside this long. */
export const FRAMES = 3, WITHIN_MS = 5_000;
/** A phone counts as "just arrived" this long. */
export const ARRIVED_MS = 5 * 60_000;

/** After opening for someone by face alone, not again for this long: they may still be in the doorway. */
export const AGAIN_MS = 60_000;
/** Someone named in the app; `allowed` while an access time covers them. */
export interface Named { name: string; face: ArrayLike<number>; allowed: boolean }

/** Says yes once per phone arrival, when that same resident's phone and face agree, or during an access time to the
 * people picked for it, by face alone. */
export class DoorDecision {
  private arrived = new Map<string, number>();
  private hits = new Map<string, number[]>();
  private opened = new Map<string, number>();
  constructor(private residents: Resident[], private named: () => Named[] = () => [],
    /** What has been learned about a resident since they enrolled. Used with their phone only. */
    private grown: (r: Resident) => ArrayLike<number>[] = () => []) {}
  phone(name: string, at: number) { this.arrived.set(name, at); }
  /** Whether anyone's phone arrived recently and hasn't been used: otherwise no face could open the door. */
  waiting(at: number) { return [...this.arrived.values()].some((t) => at - t <= ARRIVED_MS); }
  /** One face from one frame. */
  face(v: ArrayLike<number>, at: number): { name: string | null; score: number; open: boolean; alone?: boolean } {
    const r = this.resident(v, at);
    return r.open ? r : this.alone(v, at) ?? r;
  }
  private resident(v: ArrayLike<number>, at: number): { name: string | null; score: number; open: boolean } {
    let best: Resident | null = null, score = -1;
    for (const r of this.residents) if (r.confirmed) { const s = likeness(v, [r.face, ...this.grown(r)]); if (s > score) { best = r; score = s; } }
    if (!best || !(score >= MATCH)) return { name: null, score, open: false };
    const recent = [...(this.hits.get(best.name) ?? []).filter((t) => at - t <= WITHIN_MS && t !== at), at];
    this.hits.set(best.name, recent);
    const t = this.arrived.get(best.name);
    const open = recent.length >= FRAMES && t != null && at - t <= ARRIVED_MS;
    if (open) { this.arrived.delete(best.name); this.hits.delete(best.name); }
    return { name: best.name, score, open };
  }
  /** Null unless this face is, of everyone with a name, most like someone who may come in now. */
  private alone(v: ArrayLike<number>, at: number) {
    const all = this.named();
    if (!all.some((p) => p.allowed)) return null;
    let best: Named | null = null, score = -1;
    for (const p of all) { const s = cosine(v, p.face); if (s > score) { best = p; score = s; } }
    if (!best?.allowed || !(score >= ALONE)) return null;
    const key = `alone ${best.name}`, recent = [...(this.hits.get(key) ?? []).filter((t) => at - t <= WITHIN_MS && t !== at), at];
    this.hits.set(key, recent);
    const open = recent.length >= FRAMES && at - (this.opened.get(best.name) ?? -Infinity) > AGAIN_MS;
    if (open) { this.opened.set(best.name, at); this.hits.delete(key); }
    return { name: best.name, score, open, alone: true };
  }
}
