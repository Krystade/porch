// Made-up pictures: a gray porch, a figure drawn on it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runFfmpeg } from '../src/ffmpeg.ts';
import { judge, nearDoor } from '../src/near-door.ts';

const N = 160;
const picture = (light: number, ...boxes: [x: number, y: number, w: number, h: number, shade: number][]) => {
  const p = new Uint8Array(N * N).fill(light);
  for (const [x, y, w, h, shade] of boxes) for (let j = y; j < Math.min(N, y + h); j++) p.fill(shade, j * N + x, j * N + Math.min(N, x + w));
  return p;
};
const empty = (n = 3, light = 120) => Array.from({ length: n }, () => picture(light));

describe('near the door', () => {
  it('someone walking past at the back is not', () => {
    const walk = [50, 60, 70, 80, 90].map((x) => picture(120, [x, 60, 12, 36, 20], [x, 100, 10, 40, 80]));   // and their shadow
    expect(judge([...empty(), ...walk, ...empty()])).toMatchObject({ near: false, left: 0 });
  });
  it('someone standing close is', () => {
    expect(judge([...empty(), ...[10, 30, 50].map((x) => picture(120, [x, 20, 60, 140, 30])), ...empty()]).near).toBe(true);
  });
  it('a parcel left on the floor is, though nobody came close', () => {
    const after = Array.from({ length: 3 }, () => picture(120, [60, 140, 12, 10, 220]));
    const r = judge([...empty(), picture(120, [60, 60, 12, 40, 20]), ...after]);
    expect(r).toMatchObject({ near: true, left: 120 });
    expect(r.share).toBeLessThan(0.25);
  });
  it('a light coming on is not', () => { expect(judge([...empty(4, 80), ...empty(4, 170)]).near).toBe(false); });
  it('reads a real video file, and says so when it cannot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'porch-near-')), still = join(dir, 'still.mp4');
    try {
      await runFfmpeg(['-f', 'lavfi', '-i', 'color=gray:size=320x320:rate=8', '-t', '3', '-pix_fmt', 'yuv420p', still]);
      expect((await nearDoor(still)).near).toBe(false);
      await expect(nearDoor(join(dir, 'missing.mp4'))).rejects.toThrow('too short');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
