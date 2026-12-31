// Did anyone come up to the door in this clip, or did they only walk past in the walkway behind the porch? Looks at the
// porch floor (the lower part of the picture): someone close by fills a good part of it, a passer-by at most throws a
// shadow on it. A courier who drops a parcel from a distance counts too: something new is left on the floor.
import { spawn } from 'node:child_process';
import { ffmpegPath } from './ffmpeg.ts';

const N = 160, FPS = 4, SECONDS = 90;
const at = (part: number) => Math.floor(part * N);
/** The near floor, and the strip by the doormat where parcels land (x0, x1, y0, y1). */
const FLOOR = [at(0.03), at(0.75), at(0.62), at(0.97)] as const, MAT = [at(0.08), at(0.68), at(0.72), N] as const;
/** Checked on 193 saved clips (Dec 21-30, 2026): passers-by moved up to 24.5% of the floor, people at the door 25% and up. */
export const NEAR_SHARE = 0.25;
/** A parcel, in cells of the 160 x 160 picture. */
export const LEFT_CELLS = 25;

export interface NearDoor { near: boolean; share: number; left: number }

/** How each cell of `box` changed from a to b, less the change most cells share (a light coming on, the camera adjusting). */
function change(a: Uint8Array, b: Uint8Array, [x0, x1, y0, y1]: readonly [number, number, number, number]): number[] {
  const d: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d.push(b[y * N + x] - a[y * N + x]);
  const mid = Int16Array.from(d).sort()[d.length >> 1];
  return d.map((v) => Math.abs(v - mid));
}
/** The middle value of three pictures, cell by cell: drops one picture's noise. */
const steady = (f: Uint8Array[]) => f[0].map((v, i) => [v, f[1][i], f[2][i]].sort((p, q) => p - q)[1]);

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

export function judge(pictures: Uint8Array[]): NearDoor {
  if (pictures.length < 4) throw new Error('clip too short to tell');
  let share = 0;
  for (let i = 2; i < pictures.length; i++) {
    const d = change(pictures[i - 2], pictures[i], FLOOR);
    share = Math.max(share, d.filter((v) => v > 20).length / d.length);
  }
  const mat = change(steady(pictures.slice(0, 3)), steady(pictures.slice(-3)), MAT);
  const left = biggestPatch(mat.map((v) => v > 30), MAT[1] - MAT[0]);
  return { near: share >= NEAR_SHARE || left >= LEFT_CELLS, share, left };
}

export function nearDoor(clip: string): Promise<NearDoor> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', clip, '-an', '-t', String(SECONDS), '-vf', `fps=${FPS},scale=${N}:${N},format=gray`,
      '-f', 'rawvideo', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const got: Buffer[] = [];
    p.stdout.on('data', (b) => got.push(b));
    p.once('error', reject);
    p.once('close', () => {
      const all = Buffer.concat(got), size = N * N;
      try { resolve(judge(Array.from({ length: Math.floor(all.length / size) }, (_, i) => all.subarray(i * size, (i + 1) * size)))); }
      catch (e) { reject(e); }
    });
  });
}
