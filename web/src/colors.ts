// A color for each person, and one in-between color for a visit with several of them. Pure, so it is unit-tested.
export const PALETTE = ['#4DA3FF', '#FF9F43', '#3DD68C', '#FF6FAE', '#B18CFF', '#F5CF45', '#39D0D8', '#D9A47A'];
export const COLOR_NAMES = ['Blue', 'Orange', 'Green', 'Pink', 'Purple', 'Yellow', 'Teal', 'Tan'];
/** Nobody the PC knows. */
export const NOBODY = '#8E8E93';

type Lch = [l: number, c: number, h: number];
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
function toLch(hex: string): Lch {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), (Math.atan2(B, A) * 180 / Math.PI + 360) % 360];
}
function toRgb([L, C, H]: Lch): number[] {
  const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
/** The nearest color a screen can show: less vivid until it fits. */
function toHex([l, c, h]: Lch): string {
  let rgb = toRgb([l, c, h]);
  while (c > 0 && rgb.some((v) => v < -0.001 || v > 1.001)) rgb = toRgb([l, c = Math.max(0, c - 0.005), h]);
  return `#${rgb.map((v) => Math.round(255 * gam(Math.min(1, Math.max(0, v)))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}
const apart = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** One color between several. Mixing them as paint turns opposite colors gray, so the hue is mixed on its own: opposite
 * colors have a middle on either side of the wheel, and the one least like anybody else's color (`taken`) wins. */
export function blend(colors: string[], taken: string[] = []): string {
  const all = [...new Set(colors)];
  if (all.length < 2) return all[0] ?? NOBODY;
  const parts = all.map(toLch), n = parts.length, avg = (i: 0 | 1 | 2) => parts.reduce((s, p) => s + p[i], 0) / n;
  const far = (h: number) => Math.max(...parts.map((p) => apart(p[2], h)));
  const hues = Array.from({ length: n }, (_, k) => (avg(2) + k * 360 / n) % 360), near = Math.min(...hues.map(far));
  const others = taken.filter((c) => !all.includes(c)).map((c) => toLch(c)[2]);
  const room = (h: number) => Math.min(180, ...others.map((o) => apart(o, h)));
  const h = hues.filter((x) => far(x) <= near + 30).sort((a, b) => room(b) - room(a) || far(a) - far(b))[0];
  return toHex([avg(0), avg(1), h]);
}

export interface Known { id: string; name: string | null; color?: string }
/** Everyone's color: the one saved (picked in the app, else given by the PC), else the first nobody has. */
export function colorsOf(people: Known[]): Map<string, string> {
  const out = new Map<string, string>(), named = people.filter((p) => p.name);
  for (const p of named) if (p.color && PALETTE.includes(p.color)) out.set(p.id, p.color);
  for (const p of named.filter((x) => !out.has(x.id)).sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const used = [...out.values()];
    out.set(p.id, PALETTE.find((c) => !used.includes(c)) ?? PALETTE[[...p.id].reduce((s, ch) => s + ch.charCodeAt(0), 0) % PALETTE.length]);
  }
  return out;
}

/** Who was in a visit: Ring's names, and the people our own face groups found (`people`, by id, so a rename or a name
 * given later shows on old visits too). */
export function whoIn(e: { names?: string[]; people?: string[] }, known: Known[]): { id: string | null; name: string }[] {
  const out: { id: string | null; name: string }[] = [];
  const add = (id: string | null, name: string) => { if (!out.some((x) => x.name.toLowerCase() === name.toLowerCase())) out.push({ id, name }); };
  for (const n of e.names ?? []) { const p = known.find((k) => k.name?.toLowerCase() === n.toLowerCase()); add(p?.id ?? null, p?.name ?? n); }
  for (const id of e.people ?? []) { const p = known.find((k) => k.id === id); if (p?.name) add(id, p.name); }
  return out;
}
/** The color of a visit; gray when nobody in it is known. */
export function visitColor(who: { id: string | null }[], colors: Map<string, string>): string {
  const mine = who.map((w) => (w.id ? colors.get(w.id) : undefined)).filter((c): c is string => !!c);
  return mine.length ? blend(mine, [...colors.values()]) : NOBODY;
}
