// Made-up pictures: a floor with tiles, a bench and a plant, and a box drawn on it.
import { describe, expect, it } from 'vitest';
import { viewOf } from '../src/door-view.ts';
import { judge, small } from '../src/near-door.ts';

const N = 160;
type Box = [x: number, y: number, w: number, h: number, shade: number];
const scene = (light: number, ...boxes: Box[]) => {
  const p = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) p[y * N + x] = light + 12 * Math.sin(x / 5) * Math.cos(y / 7) + (x < 20 && y > 60 && y < 110 ? -50 : 0) + (x > 120 && y > 30 ? -45 + 20 * Math.sin(x) : 0);
  for (const [x, y, w, h, shade] of boxes) for (let j = y; j < Math.min(N, y + h); j++) p.fill(shade, j * N + x, j * N + Math.min(N, x + w));
  return p;
};
const wide = (g: Uint8Array) => { const S = 320, data = new Uint8Array(S * S * 3); for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) data.fill(g[(y >> 1) * N + (x >> 1)], (y * S + x) * 3, (y * S + x) * 3 + 3); return { width: S, height: S, data } as any; };
const SHUT = [viewOf(wide(scene(120)))];
/** The door swung open: a room instead of the porch. */
const room = () => { const p = new Uint8Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) p[y * N + x] = 90 + 60 * Math.sin(y / 9) * Math.sin(x / 11 + 2); return p; };
const BOX: Box = [60, 148, 20, 12, 230], COURIER: Box = [55, 50, 30, 105, 30];
const clip = (before: Box[], during: Uint8Array[], after: Box[], light = 120) => judge([...Array.from({ length: 4 }, () => scene(120, ...before)), ...during, ...Array.from({ length: 4 }, () => scene(light, ...after))], SHUT);
const visit = [scene(120, COURIER), scene(120, COURIER)];

describe('parcels by the mat', () => {
  it('one that is new on the floor was left', () => expect(clip([], visit, [BOX])).toMatchObject({ opened: false, parcel: 'left' }));
  it('one that is gone while the door stayed shut was taken', () => expect(clip([BOX], visit, [])).toMatchObject({ opened: false, parcel: 'taken' }));
  it('one that was there all along is neither, and nor is a second look at an empty floor', () => {
    expect(clip([BOX], visit, [BOX]).parcel).toBeNull();
    expect(clip([], visit, []).parcel).toBeNull();
  });
  it('a clip in which the door opens says nothing', () => expect(clip([], [room(), room(), room()], [BOX])).toMatchObject({ opened: true, parcel: null }));
  it('someone standing there as the clip starts or ends is not a parcel, and hides one', () => {
    const LEG: Box = [55, 60, 24, 75, 30], FOOT: Box = [60, 136, 14, 24, 30];   // the foot alone would pass for a box
    for (const [b, a] of [[[], [COURIER]], [[], [LEG, FOOT]], [[LEG, FOOT], []], [[COURIER], [BOX]]] as [Box[], Box[]][]) expect(clip(b, visit, a).parcel).toBeNull();
  });
  it('sunlight from the side, and something further back, are not parcels', () => {
    expect(clip([], visit, [[12, 140, 15, 20, 200]]).parcel).toBeNull();
    expect(clip([], visit, [[60, 132, 20, 12, 230]]).parcel).toBeNull();
  });
  it('a light coming on changes nothing', () => expect(clip([], visit, [], 150).parcel).toBeNull());
  it('without pictures of the shut door it does not guess', () => expect(judge([...Array(4).fill(scene(120)), ...visit, ...Array(4).fill(scene(120, BOX))])).toMatchObject({ opened: null, parcel: null }));
  it('reads the same picture as the live view does', () => expect(small(wide(scene(120)))[80 * N + 80]).toBeCloseTo(scene(120)[80 * N + 80], -1));
});
