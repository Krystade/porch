import { describe, expect, it } from 'vitest';
import { TEMPLATE, average, cosine, decodeFaces, similarity, warp, type Point } from '../src/faces.ts';
import { FrameCutter } from '../src/frames.ts';
import { ARRIVED_MS, DoorDecision, WITHIN_MS, type Resident } from '../src/residents.ts';

it('finds the turn, size and shift between two sets of points', () => {
  const moved = TEMPLATE.map(([x, y]): Point => [2 * -y + 5, 2 * x - 3]);   // turned 90°, doubled, shifted
  const [a, b, tx, ty] = similarity(TEMPLATE, moved);
  [a, b, tx, ty].forEach((v, i) => expect(v).toBeCloseTo([0, 2, 5, -3][i], 3));
});

it('warp reads the right pixel, and black outside the picture', () => {
  const f = { width: 4, height: 4, data: Uint8Array.from({ length: 48 }, (_, i) => i) };
  const out = warp(f, [1, 0, -2, -1], 4);          // shows the picture from (2, 1)
  expect([...out.subarray(0, 3)]).toEqual([18, 19, 20]);
  expect([...out.subarray(9, 12)]).toEqual([0, 0, 0]);
});

it('reads a face out of the detector grids and drops its overlapping twin', () => {
  const out: Record<string, { data: Float32Array }> = {};
  for (const s of [8, 16, 32]) { const n = (640 / s) ** 2; for (const [k, w] of [['cls', 1], ['obj', 1], ['bbox', 4], ['kps', 10]] as const) out[`${k}_${s}`] = { data: new Float32Array(n * w) }; }
  const i = 3 * 20 + 2;   // stride 32: column 2, row 3
  for (const [j, p] of [[i, 1], [i + 1, 0.8]]) { out.cls_32.data[j] = p; out.obj_32.data[j] = p; out.bbox_32.data.set([0, 0, Math.log(4), Math.log(4)], j * 4); }
  const faces = decodeFaces(out);
  expect(faces).toHaveLength(1);
  expect(faces[0].score).toBe(1);
  expect(faces[0].x).toBeCloseTo(0, 3);
  expect(faces[0].y).toBeCloseTo(32, 3);
  expect(faces[0].w).toBeCloseTo(128, 3);
  expect(faces[0].marks[0]).toEqual([64, 96]);
});

it('average ignores how long each vector is', () => {
  expect(cosine(average([[10, 0], [0, 1]]), [1, 1])).toBeCloseTo(1, 5);
});

it('cuts a byte stream back into frames wherever the chunks split', () => {
  const c = new FrameCutter(2), all = Buffer.from(Array.from({ length: 24 }, (_, i) => i));
  const got = [all.subarray(0, 5), all.subarray(5, 20), all.subarray(20)].flatMap((b) => c.push(b));
  expect(got.map((f) => [...f.data])).toEqual([[...all.subarray(0, 12)], [...all.subarray(12)]]);
});

describe('DoorDecision', () => {
  const who = (name: string, face: number[], confirmed = true): Resident => ({ name, face, confirmed, phone: { ip: '192.0.2.1', mac: '02' } });
  const A = [1, 0, 0], B = [0, 1, 0], stranger = [0, 0, 1];
  const see = (d: DoorDecision, v: number[], from: number, n = 3, gap = 300) => Array.from({ length: n }, (_, i) => d.face(v, from + i * gap).open);

  it('opens on the third matching frame after that phone arrives', () => {
    const d = new DoorDecision([who('a', A)]);
    d.phone('a', 1000);
    expect(see(d, A, 2000)).toEqual([false, false, true]);
  });
  it('a face alone, or a phone alone with a stranger, never opens', () => {
    const d = new DoorDecision([who('a', A)]);
    expect(see(d, A, 0, 10)).not.toContain(true);
    const e = new DoorDecision([who('a', A)]);
    e.phone('a', 0);
    expect(see(e, stranger, 100, 10)).not.toContain(true);
  });
  it("one resident's phone doesn't open for another's face", () => {
    const d = new DoorDecision([who('a', A), who('b', B)]);
    d.phone('a', 0);
    expect(see(d, B, 100, 10)).not.toContain(true);
  });
  it('the phone may come after the face, as it does here', () => {
    const d = new DoorDecision([who('a', A)]);
    see(d, A, 0);
    d.phone('a', 1000);
    expect(d.face(A, 1100).open).toBe(true);
  });
  it('opens once per arrival, not after it goes stale, not for spread-out frames', () => {
    const d = new DoorDecision([who('a', A)]);
    d.phone('a', 0);
    expect(see(d, A, 100, 9).filter(Boolean)).toHaveLength(1);
    d.phone('a', 10_000);
    expect(see(d, A, 10_001 + ARRIVED_MS)).not.toContain(true);
    d.phone('a', 1e6);
    expect(see(d, A, 1e6, 6, WITHIN_MS)).not.toContain(true);
  });
  it('two faces in one frame count as one frame', () => {
    const d = new DoorDecision([who('a', A)]);
    d.phone('a', 0);
    expect([1, 1, 1, 1].map((t) => d.face(A, t).open)).not.toContain(true);
  });
  it('ignores someone who has not confirmed their pictures, and broken numbers', () => {
    const d = new DoorDecision([who('a', A, false)]);
    d.phone('a', 0);
    expect(see(d, A, 1)).not.toContain(true);
    const e = new DoorDecision([who('a', A)]);
    e.phone('a', 0);
    expect(see(e, [NaN, 0, 0], 1)).not.toContain(true);
  });
});
