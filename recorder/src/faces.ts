// Finds faces in a video frame and turns each into numbers that can be compared (OpenCV Zoo's YuNet and SFace). All on
// this PC. Nothing here saves a face: what's kept is up to the caller, and only residents who opted in are ever kept.
import type { InferenceSession } from 'onnxruntime-node';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** RGB, 8 bits a channel, no padding. */
export interface Frame { data: Uint8Array; width: number; height: number }
export type Point = [number, number];
export interface Face { x: number; y: number; w: number; h: number; score: number; /** eyes, nose, mouth corners */ marks: Point[] }
export interface FaceEngine { detect(f: Frame): Promise<Face[]>; embed(f: Frame, face: Face): Promise<Float32Array> }

/** The detector takes exactly this size; frames are shrunk to fit, keeping their shape. */
export const DETECT = 640;
const STRIDES = [8, 16, 32];
/** Where SFace expects the eyes, nose and mouth corners in its 112 px picture. */
export const TEMPLATE: Point[] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const CROP = 112;

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / (Math.sqrt(x * y) || 1);
}

/** The average direction of several faces of one person: steadier than any single picture. */
export function average(vs: ArrayLike<number>[]): Float32Array {
  const out = new Float32Array(vs[0]?.length ?? 0);
  for (const v of vs) { const n = Math.sqrt(cosineNorm(v)) || 1; for (let i = 0; i < out.length; i++) out[i] += v[i] / n / vs.length; }
  return out;
}
const cosineNorm = (v: ArrayLike<number>) => { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i]; return s; };

/** Rotation + scale + shift (no mirroring) that best maps `from` onto `to`: [a, b, tx, ty], x' = ax - by + tx, y' = bx + ay + ty. */
export function similarity(from: Point[], to: Point[]): [number, number, number, number] {
  const n = from.length;
  const mean = (p: Point[], k: 0 | 1) => p.reduce((s, q) => s + q[k], 0) / n;
  const fx = mean(from, 0), fy = mean(from, 1), tx = mean(to, 0), ty = mean(to, 1);
  let re = 0, im = 0, v = 0;
  for (let i = 0; i < n; i++) {
    const x = from[i][0] - fx, y = from[i][1] - fy, u = to[i][0] - tx, w = to[i][1] - ty;
    re += x * u + y * w; im += x * w - y * u; v += x * x + y * y;
  }
  const a = re / v, b = im / v;
  return [a, b, tx - (a * fx - b * fy), ty - (b * fx + a * fy)];
}

/** Reads `size` x `size` pixels through the inverse of a similarity transform, blending neighbours; outside is black. */
export function warp(f: Frame, [a, b, tx, ty]: [number, number, number, number], size: number): Uint8Array {
  const out = new Uint8Array(size * size * 3), s = a * a + b * b;
  const at = (x: number, y: number, c: number) => (x < 0 || y < 0 || x >= f.width || y >= f.height ? 0 : f.data[(y * f.width + x) * 3 + c]);
  for (let v = 0; v < size; v++) for (let u = 0; u < size; u++) {
    const x = (a * (u - tx) + b * (v - ty)) / s, y = (-b * (u - tx) + a * (v - ty)) / s;
    const x0 = Math.floor(x), y0 = Math.floor(y), dx = x - x0, dy = y - y0;
    for (let c = 0; c < 3; c++) out[(v * size + u) * 3 + c] = Math.round(
      (at(x0, y0, c) * (1 - dx) + at(x0 + 1, y0, c) * dx) * (1 - dy) + (at(x0, y0 + 1, c) * (1 - dx) + at(x0 + 1, y0 + 1, c) * dx) * dy);
  }
  return out;
}

/** The detector's raw grids → faces in its own 640 px picture, best first, overlapping ones dropped. */
export function decodeFaces(out: Record<string, { data: ArrayLike<number> }>, minScore = 0.7, size = DETECT): Face[] {
  const found: Face[] = [];
  for (const s of STRIDES) {
    const [cls, obj, box, kps] = ['cls', 'obj', 'bbox', 'kps'].map((k) => out[`${k}_${s}`].data);
    const cols = size / s;
    for (let i = 0; i < cols * cols; i++) {
      const clamp = (v: number) => Math.min(1, Math.max(0, v));
      const score = Math.sqrt(clamp(cls[i]) * clamp(obj[i]));
      if (score < minScore) continue;
      const c = i % cols, r = Math.floor(i / cols);
      const w = Math.exp(box[i * 4 + 2]) * s, h = Math.exp(box[i * 4 + 3]) * s;
      const marks = [0, 1, 2, 3, 4].map((k): Point => [(kps[i * 10 + k * 2] + c) * s, (kps[i * 10 + k * 2 + 1] + r) * s]);
      found.push({ x: (c + box[i * 4]) * s - w / 2, y: (r + box[i * 4 + 1]) * s - h / 2, w, h, score, marks });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const overlap = (a: Face, b: Face) => {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    const both = Math.max(0, w) * Math.max(0, h);
    return both / (a.w * a.h + b.w * b.h - both);
  };
  const keep: Face[] = [];
  for (const f of found) if (keep.every((k) => overlap(k, f) < 0.3)) keep.push(f);
  return keep;
}

const chw = (rgb: Uint8Array, size: number, bgr: boolean, unit = false) => {
  const n = size * size, t = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[(bgr ? 2 - c : c) * n + i] = unit ? (rgb[i * 3 + c] - 127.5) / 127.5 : rgb[i * 3 + c];
  return t;
};

/** SFace is small and quick; AuraFace is much larger and tells people apart better. */
export const MODELS = { sface: { file: 'rec.onnx', unit: false }, aura: { file: 'aura.onnx', unit: true } };
export type ModelName = keyof typeof MODELS;

/** Null when the models aren't installed. */
export async function faceEngine(dir: string, model: ModelName = 'aura'): Promise<FaceEngine | null> {
  const files = [join(dir, 'det.onnx'), join(dir, MODELS[model].file)];
  if (!files.every((f) => existsSync(f))) return null;
  const ort = createRequire(import.meta.url)('onnxruntime-node') as typeof import('onnxruntime-node');
  const opts: InferenceSession.SessionOptions = { logSeverityLevel: 3, intraOpNumThreads: 4 };
  const [det, rec] = await Promise.all(files.map((f) => ort.InferenceSession.create(f, opts)));
  const run = async (s: InferenceSession, t: Float32Array, size: number) => s.run({ [s.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, size, size]) });
  return {
    async detect(f) {
      const k = DETECT / Math.max(f.width, f.height);
      const small = k === 1 && f.width === f.height ? f.data : warp(f, [k, 0, 0, 0], DETECT);
      const out = await run(det, chw(small, DETECT, true), DETECT);
      return decodeFaces(out as any).map((q) => ({ x: q.x / k, y: q.y / k, w: q.w / k, h: q.h / k, score: q.score, marks: q.marks.map(([x, y]): Point => [x / k, y / k]) }));
    },
    async embed(f, face) {
      const crop = warp(f, similarity(face.marks, TEMPLATE), CROP);
      const out = await run(rec, chw(crop, CROP, false, MODELS[model].unit), CROP);
      return Float32Array.from(out[rec.outputNames[0]].data as Float32Array);
    },
  };
}
