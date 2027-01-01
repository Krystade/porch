import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import type { Face, Frame } from '../src/faces.ts';
import { ffmpegPath } from '../src/ffmpeg.ts';
import { FRAME, FrameCutter } from '../src/frames.ts';
import { FULL, LEFT, TOP, TWO_VIEWS, facesIn, split } from '../src/hall.ts';

const face = (x: number, y: number, w: number): Face => ({ x, y, w, h: w, score: 0.9, marks: [] });
const view = split({ data: new Uint8Array(FRAME * FRAME * 6), width: FRAME, height: 2 * FRAME });
const engine = (whole: Face[], hall: Face[]) => ({ detect: async (f: Frame) => f === view.hall ? hall : whole });
const names = async (whole: Face[], hall: Face[]) => (await facesIn(engine(whole, hall), view, 40)).map((q) => [q.from === view.hall ? 'hall' : 'whole', q.face.w]);

describe('facesIn', () => {
  it('reads a far face at full size, where it is big enough', async () => {
    expect(await names([face(300, 400, 22)], [face(200, 280, 44)])).toEqual([['hall', 44]]);
    expect(await names([face(300, 400, 18)], [face(200, 280, 36)])).toEqual([]);
  });
  it('counts someone seen in both pictures once, and keeps everyone else', async () => {
    // (300,400) 50 px in the whole picture is (200,280) 100 px in the full-size part.
    expect(await names([face(300, 400, 50), face(700, 100, 60)], [face(200, 280, 100)])).toEqual([['hall', 100], ['whole', 60]]);
  });
  it('uses the whole picture for a face the full-size part may cut off', async () => {
    expect(await names([face(300, 265, 50)], [face(200, 10, 100)])).toEqual([['whole', 50]]);
  });
});
it('gets both views out of ffmpeg, the full-size one from the right place', () => {
  // One white 40 px square on black, in the doorbell's own size.
  const x = LEFT + 100, y = TOP + 200;
  const r = spawnSync(ffmpegPath(), ['-v', 'error', '-f', 'lavfi', '-i', `color=black:s=${FULL}x${FULL}:d=0.04:r=25`, '-vf', `drawbox=${x}:${y}:40:40:white:fill,${TWO_VIEWS}`, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26, windowsHide: true });
  const [f] = new FrameCutter(FRAME, 2 * FRAME).push(r.stdout), v = split(f);
  const at = (q: Frame, px: number, py: number) => q.data[(py * q.width + px) * 3];
  expect(at(v.hall, 120, 220)).toBeGreaterThan(200); expect(at(v.hall, 90, 220)).toBeLessThan(30); expect(at(v.hall, 150, 220)).toBeLessThan(30);
  expect(at(v, (x + 20) / 2, (y + 20) / 2)).toBeGreaterThan(200); expect(at(v, (x + 60) / 2, (y + 20) / 2)).toBeLessThan(30);
});
