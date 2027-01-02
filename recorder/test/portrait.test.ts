import { expect, test } from 'vitest';
import type { Face, FaceEngine, Point } from '../src/faces.ts';
import { TILE, looksOfTile, portrait } from '../src/portrait.ts';

/** Stripes of two greys. */
const tile = (a: number, b: number) => Uint8Array.from({ length: TILE * TILE * 3 }, (_, i) => (Math.floor((i / 3) % TILE / 4) % 2 ? a : b));
const engine = (nose = 80, strength = 20, found = true): FaceEngine => ({
  embed: async () => new Float32Array([strength]),
  detect: async () => found ? [{ x: 30, y: 30, w: 100, h: 100, score: 0.9, marks: [[60, 70], [100, 70], [nose, 90], [65, 110], [95, 110]] as Point[] } as Face] : [],
});
test('a clear, lit face looking at the camera beats each worse one', async () => {
  const good = await portrait(engine(), tile(90, 130));
  for (const [e, t] of [[engine(100), tile(90, 130)], [engine(80, 13), tile(90, 130)], [engine(80, 20, false), tile(90, 130)], [engine(), tile(30, 70)], [engine(), tile(109, 111)]] as const) expect(await portrait(e, t)).toBeLessThan(good - 0.05);
  const cut = tile(90, 130); cut.fill(0, 0, TILE * 20 * 3);
  expect(looksOfTile(cut).missing).toBeCloseTo(20 / TILE);
  expect(await portrait(engine(), cut)).toBeLessThan(good - 0.2);
});
