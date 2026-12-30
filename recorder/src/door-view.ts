// Tells from the doorbell's own picture whether the door is shut with nobody in front of it. The doorbell is mounted on
// the door, so opening the door swings the whole view away from the hallway.
import type { Frame } from './faces.ts';

const N = 48, R = 3;
/** The view as a small grid of local contrast: brightness and exposure changes mostly drop out. */
export function viewOf(f: Frame): Float32Array {
  const g = new Float32Array(N * N), cw = f.width / N, ch = f.height / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0, n = 0;
    for (let v = Math.floor(y * ch); v < (y + 1) * ch; v += 4) for (let u = Math.floor(x * cw); u < (x + 1) * cw; u += 4) { const i = (v * f.width + u) * 3; s += f.data[i] + f.data[i + 1] + f.data[i + 2]; n++; }
    g[y * N + x] = s / n / 3;
  }
  const out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0, q = 0, n = 0;
    for (let v = Math.max(0, y - R); v <= Math.min(N - 1, y + R); v++) for (let u = Math.max(0, x - R); u <= Math.min(N - 1, x + R); u++) { const k = g[v * N + u]; s += k; q += k * k; n++; }
    const m = s / n;
    out[y * N + x] = (g[y * N + x] - m) / (Math.sqrt(Math.max(0, q / n - m * m)) + 4);
  }
  return out;
}
/** How well each of 16 parts of the view agrees, best first. 1 is identical. */
function parts(a: Float32Array, b: Float32Array): number[] {
  const G = 4, S = N / G, out: number[] = [];
  for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) {
    let ab = 0, aa = 0, bb = 0;
    for (let y = r * S; y < (r + 1) * S; y++) for (let x = c * S; x < (c + 1) * S; x++) { const i = y * N + x; ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
    out.push(ab / (Math.sqrt(aa * bb) || 1));
  }
  return out.sort((p, q) => q - p);
}
/** Shut: at least 5 of 16 parts still show what they showed before the door was opened. Someone close up, a parcel or
 * sunlight covers some parts, never that many. Measured 2026-12-30 on 9 clips, day and night: shut 0.80+, open up to 0.59. */
export const isShut = (now: Float32Array, before: Float32Array) => parts(now, before)[4] >= 0.75;
/** Nothing moving: even the four worst parts agree with the picture before. */
export const isStill = (now: Float32Array, last: Float32Array) => parts(now, last).slice(12).reduce((s, v) => s + v, 0) / 4 >= 0.85;

export const CLEAR_MS = 15_000;
/** Pictures further apart than this don't show what happened in between. */
const GAP_MS = 3_000;
/** After an unlock: says when the door has been shut with nobody in view for CLEAR_MS without a break. */
export class ClearWatch {
  private since: number | null = null;
  private last: { view: Float32Array; at: number } | null = null;
  /** `before`: views from before the unlock, when the door was locked and so surely shut. */
  constructor(private before: Float32Array[]) {}
  see(view: Float32Array, faces: number, at: number): { state: 'open' | 'someone' | 'clear'; lock: boolean } {
    const last = this.last; this.last = { view, at };
    const shut = this.before.some((b) => isShut(view, b));
    const clear = shut && !faces && !!last && at - last.at <= GAP_MS && isStill(view, last.view);
    if (!clear) this.since = null; else this.since ??= at;
    return { state: !shut ? 'open' : clear ? 'clear' : 'someone', lock: this.since != null && at - this.since >= CLEAR_MS };
  }
}
