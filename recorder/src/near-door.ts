// How close did anyone come to the door: how far down the picture their feet got, from 0 (top) to 1 (bottom). People in
// the walkway behind the porch stop at about 0.55 to 0.7; whoever comes to the door gets to the bottom. Each phone has
// its own line. A courier who drops a parcel from a distance counts at any line: something new is left on the floor.
// Judged from the live video while the visit is going on (NearWatch), and from the saved clip afterwards (nearDoor).
import { spawn } from 'node:child_process';
import type { Frame } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { opened, parcel, steady } from './parcel.ts';
import type { Device } from './store.ts';

const N = 160, FPS = 4, SECONDS = 90;
const at = (part: number) => Math.floor(part * N);
type Box = readonly [x0: number, x1: number, y0: number, y1: number];
/** Where people are looked for (right of it is a plant), and the strip by the doormat where parcels land. */
const PORCH: Box = [at(0.03), at(0.75), at(0.3), N], MAT: Box = [at(0.08), at(0.68), at(0.72), N];
/** The line for a phone that never moved its own. Checked on 193 saved clips (Dec 21-30, 2026): all 103 visits to the
 * door got past 0.95, passers-by and their shadows up to 0.84. */
export const NEAR_LINE = 0.85;
export const LINES = { min: 0.6, max: 0.95 };
export const lineOf = (d: Pick<Device, 'nearLine'>) => typeof d.nearLine === 'number' ? Math.min(LINES.max, Math.max(LINES.min, d.nearLine)) : NEAR_LINE;
/** A parcel, in cells of the 160 x 160 picture. */
export const LEFT_CELLS = 25;

/** opened: null when there's nothing to compare the door with. */
export interface NearDoor { reach: number; left: number; opened?: boolean | null; parcel?: 'left' | 'taken' | null }

/** How each cell of `box` changed from a to b, less the change most cells share (a light coming on, the camera adjusting). */
function change(a: Uint8Array, b: Uint8Array, [x0, x1, y0, y1]: Box): number[] {
  const d: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d.push(b[y * N + x] - a[y * N + x]);
  const mid = Int16Array.from(d).sort()[d.length >> 1];
  return d.map((v) => Math.abs(v - mid));
}

function biggestPatch(on: boolean[], width: number): number {
  const seen = new Uint8Array(on.length);
  let big = 0;
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || seen[s]) continue;
    const todo = [s];
    let size = 0;
    seen[s] = 1;
    while (todo.length) {
      const k = todo.pop()!, x = k % width;
      size++;
      for (const t of [x > 0 ? k - 1 : -1, x < width - 1 ? k + 1 : -1, k - width, k + width])
        if (t >= 0 && t < on.length && on[t] && !seen[t]) { seen[t] = 1; todo.push(t); }
    }
    big = Math.max(big, size);
  }
  return big;
}

/** How far down the picture whoever moved between these two (half a second apart) stands; 0 when nobody did. */
export function reach(a: Uint8Array, b: Uint8Array): number {
  const [x0, x1, y0, y1] = PORCH, w = x1 - x0, h = y1 - y0;
  const on = change(a, b, PORCH).map((v) => v > 25), seen = new Uint8Array(on.length);
  let far = 0;
  for (let s = 0; s < on.length; s++) {
    if (!on[s] || seen[s]) continue;
    const todo = [s], rows = new Array<number>(h).fill(0);
    let size = 0;
    seen[s] = 1;
    while (todo.length) {   // cells up to 2 apart belong together: legs and body are often split
      const k = todo.pop()!, x = k % w, y = (k - x) / w;
      size++; rows[y]++;
      for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) {
        const t = v * w + u;
        if (on[t] && !seen[t]) { seen[t] = 1; todo.push(t); }
      }
    }
    // Something standing starts above the floor; what only lies on it is a shadow or sunlight.
    if (size < 30 || y0 + rows.findIndex((n) => n > 0) > 0.58 * N) continue;
    const feet = y0 + rows.findLastIndex((n) => n >= 3) + 1;
    // A long shadow also reaches down the picture, but someone really standing there would be wide as well.
    const wide = 0.5 * N + [...rows].sort((p, q) => q - p)[7] / 0.4;
    far = Math.max(far, Math.min(feet, wide) / N);
  }
  return far;
}

export function judge(pictures: Uint8Array[], shut: Float32Array[] = []): NearDoor {
  if (pictures.length < 4) throw new Error('clip too short to tell');
  // The second furthest: one odd picture doesn't count.
  const all = pictures.slice(2).map((p, i) => reach(pictures[i], p)).sort((p, q) => q - p);
  const a = steady(pictures.slice(0, 3)), z = steady(pictures.slice(-3)), mat = change(a, z, MAT);
  const door = shut.length ? opened(pictures, shut) : null;
  return { reach: all[1], left: biggestPatch(mat.map((v) => v > 30), MAT[1] - MAT[0]), opened: door, 
    // Someone at the door in the first or last pictures hides the floor, or looks like something on it.
    parcel: door === false && reach(a, z) < NEAR_LINE ? parcel(pictures) : null };
}

export function nearDoor(clip: string, shut: Float32Array[] = []): Promise<NearDoor> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', clip, '-an', '-t', String(SECONDS), '-vf', `fps=${FPS},scale=${N}:${N},format=gray`,
      '-f', 'rawvideo', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const got: Buffer[] = [];
    p.stdout.on('data', (b) => got.push(b));
    p.once('error', reject);
    p.once('close', () => {
      const all = Buffer.concat(got), size = N * N;
      try { resolve(judge(Array.from({ length: Math.floor(all.length / size) }, (_, i) => all.subarray(i * size, (i + 1) * size)), shut)); }
      catch (e) { reject(e); }
    });
  });
}

/** A frame of the live video as the small gray picture used here. */
export function small(f: Frame): Uint8Array {
  const out = new Uint8Array(N * N), w = f.width / N, h = f.height / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0, n = 0;
    for (let v = Math.floor(y * h); v < (y + 1) * h; v += 2) for (let u = Math.floor(x * w); u < (x + 1) * w; u += 2) {
      const i = (v * f.width + u) * 3;
      s += f.data[i] * 0.299 + f.data[i + 1] * 0.587 + f.data[i + 2] * 0.114; n++;
    }
    out[y * N + x] = s / n;
  }
  return out;
}

/** Live pictures are compared with the one this long before; damaged ones are skipped for DAMAGED_MS. */
const STEP_MS = 450, DAMAGED_MS = 600;
/** Follows the live video of one visit. */
export class NearWatch {
  private kept: { p: Uint8Array; at: number }[] = [];
  private top = [0, 0, 0];
  private skip = 0;
  /** When something last moved, or the watch began. */
  private moved: number | null = null;
  /** The furthest anyone got, seen in at least three pictures. */
  get reach() { return this.top[2]; }
  /** Packets were lost for good: the picture smears until the next full one, which looks like movement. */
  damaged(at: number) { this.skip = this.moved = at + DAMAGED_MS; this.kept = []; }
  /** Whether the picture can be trusted now. */
  clear(at: number) { return at >= this.skip; }
  see(p: Uint8Array, at: number): number {
    this.moved ??= at;
    if (at < this.skip) return this.reach;
    while (this.kept.length > 1 && at - this.kept[1].at >= STEP_MS) this.kept.shift();
    const before = this.kept[0];
    this.kept.push({ p, at });
    if (!before || at - before.at < STEP_MS) return this.reach;
    const r = reach(before.p, p);
    if (r > 0) { this.moved = at; this.top = [...this.top, r].sort((a, b) => b - a).slice(0, 3); }
    return this.reach;
  }
  /** How long nobody has moved. */
  quiet(at: number) { return this.moved == null ? 0 : Math.max(0, at - this.moved); }
}
