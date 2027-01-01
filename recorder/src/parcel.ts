// Was a parcel left at the door, or taken? Ring's own "package" label never came (0 of 193 saved clips), so this looks
// at the strip in front of the doormat: something that wasn't there before, and that lies on the floor.
import { isShut, viewOf } from './door-view.ts';

const N = 160;
const X0 = 12, X1 = 112, Y0 = 128, W = X1 - X0, H = N - Y0;
/** In cells of the 160 x 160 picture. Smallest real one so far: 20. */
const PARCEL_CELLS = 18;
/** The middle value of three pictures, cell by cell: drops one picture's noise. */
export const steady = (f: Uint8Array[]) => f[0].map((v, i) => [v, f[1][i], f[2][i]].sort((p, q) => p - q)[1]);

/** Cells that changed and hang together, for each such patch. */
function patches(a: Uint8Array, z: Uint8Array): number[][] {
  const d: number[] = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y + Y0) * N + x + X0; d.push(z[i] - a[i]); }
  const mid = Int16Array.from(d).sort()[d.length >> 1], on = d.map((v) => Math.abs(v - mid) > 25), out: number[][] = [];
  for (let s = 0; s < on.length; s++) {
    if (!on[s]) continue;
    const got = [s];
    on[s] = false;
    for (let n = 0; n < got.length; n++) {
      const k = got[n], x = k % W;
      for (const t of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, k - W, k + W]) if (t >= 0 && t < on.length && on[t]) { on[t] = false; got.push(t); }
    }
    out.push(got);
  }
  return out;
}
/** How sharply the patch stands out from the floor around it. */
function outline(p: Uint8Array, patch: number[]): number {
  const mine = new Set(patch);
  let s = 0, n = 0;
  for (const k of patch) {
    const x = k % W, i = (Math.floor(k / W) + Y0) * N + x + X0;
    for (const [t, j] of [[x > 0 ? k - 1 : k, i - 1], [x < W - 1 ? k + 1 : k, i + 1], [k - W, i - N]]) if (!mine.has(t)) { s += Math.abs(p[i] - p[j]); n++; }
  }
  return n ? s / n : 0;
}

/** The doorbell hangs on the door, so a clip in which it opens says nothing about the floor: more than one picture that
 * shows none of the `shut` views. */
export function opened(pictures: Uint8Array[], shut: Float32Array[]): boolean {
  let open = 0;
  return pictures.some((p) => { const v = viewOf(colour(p)); return !shut.some((s) => isShut(v, s)) && ++open > 1; });
}
/** For a clip in which the door stayed shut. The pictures are small gray ones, 4 a second. Checked on the same 193 clips it
 * was set up on (Dec 21-30, 2026): all 7 parcels, nothing else, and "taken" for those 7 played backwards. */
export function parcel(pictures: Uint8Array[]): 'left' | 'taken' | null {
  if (pictures.length < 8) return null;
  const a = steady(pictures.slice(0, 3)), z = steady(pictures.slice(-3));
  // On the floor by the mat: it runs off the bottom of the picture, and isn't as tall as a leg. Sunlight comes in from the side.
  const found = patches(a, z).filter((p) => p.length >= PARCEL_CELLS && p.some((k) => k >= (H - 3) * W) && !p.some((k) => k < 2 * W || k % W === 0));
  if (!found.length) return null;
  const big = found.sort((p, q) => q.length - p.length)[0];
  return outline(z, big) > outline(a, big) ? 'left' : 'taken';
}
/** viewOf reads colour pictures, every fourth dot: each cell twice as wide and high keeps all of them in play. */
function colour(g: Uint8Array) {
  const S = 2 * N, data = new Uint8Array(S * S * 3);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = (y * S + x) * 3; data[i] = data[i + 1] = data[i + 2] = g[(y >> 1) * N + (x >> 1)]; }
  return { width: S, height: S, data } as Parameters<typeof viewOf>[0];
}
