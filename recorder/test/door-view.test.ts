import { expect, test } from 'vitest';
import { ClearWatch, viewOf } from '../src/door-view.ts';
import type { Frame } from '../src/faces.ts';

/** A made-up scene: a fixed random pattern, optionally with a block covering part of it. */
function scene(seed: number, cover = 0, shade = 1): Frame {
  const S = 192, data = new Uint8Array(S * S * 3);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const n = Math.sin((Math.floor(x / 8) * 12.9898 + Math.floor(y / 8) * 78.233 + seed) * 43758.5453), v = x < S * cover ? 20 : (Math.abs(n * 1000) % 200) * shade + 20;
    data.fill(v, (y * S + x) * 3, (y * S + x) * 3 + 3);
  }
  return { data, width: S, height: S };
}
const hall = viewOf(scene(1)), inside = viewOf(scene(2));
/** Runs steps of [view, faces, seconds] at 4 pictures a second; returns when it says lock. */
function run(steps: [Float32Array, number, number][]) {
  const w = new ClearWatch([hall]); let t = 0;
  for (const [v, faces, s] of steps) for (let i = 0; i < s * 4; i++, t += 250) if (w.see(v, faces, t).lock) return t / 1000;
  return null;
}
test('locks 15 s after the door shuts with nobody there, and not before', () => {
  const at = run([[hall, 1, 5], [inside, 0, 5], [hall, 0, 30]])!;
  expect(at).toBeGreaterThanOrEqual(25); expect(at).toBeLessThan(26);
});
test('never locks while the door is open, however long and still', () => { expect(run([[inside, 0, 120]])).toBeNull(); });
test('never locks with a face in view, and coming back starts the 15 s again', () => {
  expect(run([[hall, 1, 60]])).toBeNull();
  expect(run([[hall, 0, 10], [hall, 1, 1], [hall, 0, 30]])).toBeGreaterThanOrEqual(26);
});
test('a parcel left behind or dimmer light still counts as shut', () => {
  expect(run([[viewOf(scene(1, 0.25)), 0, 20]])).not.toBeNull();
  expect(run([[viewOf(scene(1, 0, 0.5)), 0, 20]])).not.toBeNull();
});
test('a break in the video starts the 15 s again', () => {
  const w = new ClearWatch([hall]);
  for (let t = 0; t <= 14_000; t += 250) expect(w.see(hall, 0, t).lock).toBe(false);
  expect(w.see(hall, 0, 20_000).lock).toBe(false);
  expect(w.see(hall, 0, 20_250).lock).toBe(false);
});
