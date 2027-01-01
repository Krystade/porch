// Made-up pictures: a gray porch, a figure drawn on it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runFfmpeg } from '../src/ffmpeg.ts';
import { LEFT_CELLS, NEAR_LINE, NearWatch, judge, lineOf, nearDoor, small } from '../src/near-door.ts';

const N = 160;
const picture = (light: number, ...boxes: [x: number, y: number, w: number, h: number, shade: number][]) => {
  const p = new Uint8Array(N * N).fill(light);
  for (const [x, y, w, h, shade] of boxes) for (let j = y; j < Math.min(N, y + h); j++) p.fill(shade, j * N + x, j * N + Math.min(N, x + w));
  return p;
};
const empty = (n = 3, light = 120) => Array.from({ length: n }, () => picture(light));
/** Someone whose feet are at `feet` (0 to 1), as wide as they'd be there, and their shadow. */
const person = (x: number, feet: number, shadow = 0) => picture(120, [x, 50, Math.round((feet * N - 75) * 0.45), Math.round(feet * N) - 50, 20], [x + 3, Math.round(feet * N), 5, shadow, 70]);
const walk = (feet: number, shadow = 0) => [20, 32, 44, 56, 68].map((x) => person(x, feet, shadow));

describe('how close someone came', () => {
  it('is where their feet are in the picture', () => {
    for (const feet of [0.62, 0.7, 0.8, 0.95]) expect(judge([...empty(), ...walk(feet), ...empty()]).reach).toBeCloseTo(feet, 1);
  });
  it('a long shadow of someone walking past at the back does not count', () => {
    const r = judge([...empty(), ...walk(0.6, 50), ...empty()]);
    expect(r.reach).toBeLessThan(0.75);
    expect(r.left).toBe(0);
  });
  it('a shadow or sunlight on the floor alone is nobody', () => {
    expect(judge([...empty(), ...[10, 30, 50].map((x) => picture(120, [x, 100, 30, 50, 60])), ...empty()]).reach).toBe(0);
  });
  it('a parcel left on the floor is noticed, though nobody came close', () => {
    const r = judge([...empty(), person(60, 0.62), ...Array.from({ length: 3 }, () => picture(120, [60, 140, 12, 10, 220]))]);
    expect(r.left).toBeGreaterThanOrEqual(LEFT_CELLS);
    expect(r.reach).toBeLessThan(NEAR_LINE);
  });
  it('a light coming on is nobody', () => { expect(judge([...empty(4, 80), ...empty(4, 170)])).toMatchObject({ reach: 0, left: 0 }); });
  it('reads a real video file, and says so when it cannot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'porch-near-')), still = join(dir, 'still.mp4');
    try {
      await runFfmpeg(['-f', 'lavfi', '-i', 'color=gray:size=320x320:rate=8', '-t', '3', '-pix_fmt', 'yuv420p', still]);
      expect((await nearDoor(still)).reach).toBe(0);
      await expect(nearDoor(join(dir, 'missing.mp4'))).rejects.toThrow('too short');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the live video', () => {
  const play = (w: NearWatch, pictures: Uint8Array[], from = 0, step = 250) => pictures.forEach((p, i) => w.see(p, from + i * step));
  it('tells while it is going on, and how long nobody has moved', () => {
    const w = new NearWatch();
    play(w, empty(4));
    expect(w.reach).toBe(0);
    play(w, walk(0.95), 1000);
    expect(w.reach).toBeGreaterThan(NEAR_LINE);
    play(w, empty(12), 2250);
    expect(w.quiet(5000)).toBeGreaterThan(2000);
    expect(w.reach).toBeGreaterThan(NEAR_LINE);   // they were here
  });
  it('one or two odd pictures are not somebody', () => {
    const w = new NearWatch();
    play(w, [...empty(6), person(40, 0.95), ...empty(6)], 0, 500);
    expect(w.reach).toBe(0);
  });
  it('a picture smeared by lost packets is skipped, and does not count as quiet', () => {
    const w = new NearWatch();
    play(w, empty(4));
    w.damaged(1000);
    play(w, [...walk(0.95)].slice(0, 2), 1000);
    play(w, empty(6), 1600);
    expect(w.reach).toBe(0);
    expect(w.quiet(1500)).toBe(0);
  });
  it('reads the same from the big colour picture', () => {
    const p = person(40, 0.9), size = 960, data = new Uint8Array(size * size * 3);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) data.fill(p[Math.floor(y / 6) * N + Math.floor(x / 6)], (y * size + x) * 3, (y * size + x) * 3 + 3);
    const s = small({ data, width: size, height: size });
    expect(Math.max(...s.map((v, i) => Math.abs(v - p[i])))).toBeLessThanOrEqual(1);
  });
});

it("a phone's line: its own, kept within reach, or the usual one", () => {
  expect([{}, { nearLine: 0.7 }, { nearLine: 0.1 }, { nearLine: 2 }].map(lineOf)).toEqual([NEAR_LINE, 0.7, 0.6, 0.95]);
});
