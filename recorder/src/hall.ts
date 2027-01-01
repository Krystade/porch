// Faces from the doorbell's live video, far ones included. The doorbell sends 1920 px; the whole picture is used at half
// that, and the middle, where people come down the hall, at full size as well: a face counts there from twice as far.
// Measured 2027-01-01 on a saved 1920 px clip with the same rules: the third matching picture came after 2.3 s, not 4.2 s.
import type { Face, FaceEngine, Frame } from './faces.ts';
import { FRAME } from './frames.ts';

/** The doorbell's own size, and where the full-size part starts in it. That part is FRAME px wide, like the whole picture. */
export const FULL = 1920, LEFT = 400, TOP = 520;
/** The whole picture with the full-size part below it, as one picture of FRAME x 2 FRAME. */
export const TWO_VIEWS = `scale=${FULL}:${FULL}:force_original_aspect_ratio=decrease,pad=${FULL}:${FULL}:0:0,split[a][b];[a]scale=${FRAME}:${FRAME}[whole];[b]crop=${FRAME}:${FRAME}:${LEFT}:${TOP}[hall];[whole][hall]vstack`;

export interface View extends Frame { /** The full-size part. */ hall: Frame }
export function split(f: Frame): View {
  const n = FRAME * FRAME * 3;
  return { data: f.data.subarray(0, n), width: FRAME, height: FRAME, hall: { data: f.data.subarray(n, 2 * n), width: FRAME, height: FRAME } };
}

export interface Found { face: Face; /** The picture to read it from: its own pixels are counted there. */ from: Frame }
/** A face this close to the edge of the full-size part, in face widths, may be cut off: the whole picture has all of it. */
const EDGE = 0.3;
/** Every face at least `min` px wide in the picture it is read from, each once. */
export async function facesIn(engine: Pick<FaceEngine, 'detect'>, v: View, min: number): Promise<Found[]> {
  const [whole, hall] = await Promise.all([engine.detect(v), engine.detect(v.hall)]);
  const clear = hall.filter((q) => q.w >= min && q.x >= EDGE * q.w && q.y >= EDGE * q.w && q.x + q.w <= FRAME - EDGE * q.w && q.y + q.h <= FRAME - EDGE * q.w);
  const k = FULL / FRAME;
  /** The same head: its middle in the whole picture lies inside the one in the full-size part. */
  const same = (w: Face, h: Face) => { const x = (w.x + w.w / 2) * k - LEFT, y = (w.y + w.h / 2) * k - TOP; return x > h.x && x < h.x + h.w && y > h.y && y < h.y + h.h; };
  return [...clear.map((face) => ({ face, from: v.hall })), ...whole.filter((w) => w.w >= min && !clear.some((h) => same(w, h))).map((face) => ({ face, from: v as Frame }))];
}
