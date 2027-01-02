// Which saved picture of someone to show: clear, facing the camera, lit, and all of the face in view.
import { type FaceEngine, type Frame, type Point, TEMPLATE, similarity, warp } from './faces.ts';

export const TILE = 160;
const K = TILE / 112;
/** Where the eyes, nose and mouth corners are in a saved picture: smaller than for comparing, so the whole head shows. */
const MARKS: Point[] = TEMPLATE.map(([x, y]) => [(x * 0.7 + 17) * K, (y * 0.7 + 17) * K]);
export const tileOf = (f: Frame, marks: Point[]) => warp(f, similarity(marks, MARKS), TILE);

const part = (v: number, from: number, to: number) => Math.min(1, Math.max(0, (v - from) / (to - from)));
/** How sharp and how light the middle is, and how much of the picture is missing. */
export function looksOfTile(t: Uint8Array) {
  const grey = new Float32Array(TILE * TILE);
  let missing = 0;
  for (let i = 0; i < grey.length; i++) { const [r, g, b] = [t[i * 3], t[i * 3 + 1], t[i * 3 + 2]]; grey[i] = 0.3 * r + 0.59 * g + 0.11 * b; if (r + g + b < 6) missing++; }
  let sum = 0, squares = 0, light = 0, n = 0;
  for (let y = TILE / 4; y < TILE * 0.78; y++) for (let x = TILE / 4; x < TILE * 0.75; x++) {
    const i = y * TILE + x, edge = 4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - TILE] - grey[i + TILE];
    sum += edge; squares += edge * edge; light += grey[i]; n++;
  }
  return { sharp: squares / n - (sum / n) ** 2, light: light / n, missing: missing / grey.length };
}
/** Higher is better, about -1 to 1.5. The weights were set by eye on 226 saved pictures of 10 people, Jan 1, 2027: the best
 * match alone often picked a dim one, and the clearest alone one from the side. */
export async function portrait(engine: FaceEngine, tile: Uint8Array): Promise<number> {
  const f: Frame = { data: tile, width: TILE, height: TILE }, v = await engine.embed(f, { marks: MARKS } as never);
  const face = (await engine.detect(f)).sort((a, b) => b.w - a.w)[0], m = face?.marks, l = looksOfTile(tile);
  const sideways = m ? Math.abs((m[2][0] - (m[0][0] + m[1][0]) / 2) / ((m[1][0] - m[0][0]) || 1)) : 1;   // the nose, off the middle of the eyes
  return 0.5 * part(Math.hypot(...v), 12, 24)   // a face the model can make little of gives short numbers
    + (face ? 0.3 * part(face.score, 0.7, 0.9) : -0.3) - 0.6 * part(sideways, 0, 0.5)
    + 0.4 * part(Math.log10(l.sharp || 1), 1.2, 2.9) + 0.3 * part(l.light, 40, 90) - 0.3 * part(l.missing, 0, 0.1);
}
