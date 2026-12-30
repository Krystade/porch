// Which part of the day the strip shows, in % of that day. Pure, so it is unit-tested.
import { dayPct } from './time';

export interface Span { from: number; to: number }
/** Hours in view to begin with; the rest of the day is a drag away, and a pinch changes how many. */
export const VIEW_H = 6;
export const MIN_H = 1, MAX_H = 24;
export const VIEW = (VIEW_H / 24) * 100;
export const clampHours = (h: number) => Math.max(MIN_H, Math.min(MAX_H, h));

const at = (from: number, view: number): Span => { const f = Math.max(0, Math.min(100 - view, from)); return { from: f, to: f + view }; };
/** A mark the edge would cut in half counts as out, except where the day itself ends. */
export const inView = (pct: number, v: Span) => { const rim = (v.to - v.from) / 50; return (pct >= v.from + rim || v.from < rim) && (pct <= v.to - rim || v.to > 100 - rim); };
export const centered = (pct: number, view = VIEW) => at(pct - view / 2, view);
/** Opens on now with the hours before it, or on the day's newest visit when nobody came in those hours. `now` is null on
 * other days. The picked visit is always in view. */
export function openOn(visits: number[], now: number | null, picked: number | null, view = VIEW): Span {
  const pcts = visits.map(dayPct), last = pcts.length ? Math.max(...pcts) : null, end = (p: number) => at(p - view * 0.875, view);   // an eighth of it stays free ahead
  const live = now == null ? null : end(dayPct(now));
  const v = live && (last == null || inView(last, live)) ? live : last != null ? end(last) : centered(50, view);
  return picked == null || inView(dayPct(picked), v) ? v : centered(dayPct(picked), view);
}
/** Visits before and after the hours in view, nearest first. */
export function outside<T extends { at: number }>(visits: T[], v: Span): { before: T[]; after: T[] } {
  const mid = (v.from + v.to) / 2, by = [...visits].sort((a, b) => a.at - b.at);
  return { before: by.filter((e) => dayPct(e.at) < mid && !inView(dayPct(e.at), v)).reverse(), after: by.filter((e) => dayPct(e.at) > mid && !inView(dayPct(e.at), v)) };
}
/** Minutes between labels, so they fit however far it is zoomed: `perHour` is how wide an hour is on screen. */
export const labelStep = (perHour: number) => [15, 30, 60, 120, 180, 360].find((m) => (m / 60) * perHour >= (m < 60 ? 46 : 32)) ?? 360;
/** Where to scroll, in % of the day, so the moment under the fingers stays under them. `x` is where they are, 0 to 1. */
export const under = (pct: number, x: number, hours: number) => at(pct - x * (hours / 24) * 100, (hours / 24) * 100);
/** The visit closest to a spot, if any is within reach. */
export function nearest<T extends { at: number }>(visits: T[], pct: number, reach: number): T | null {
  let best: T | null = null, d = reach;
  for (const e of visits) { const x = Math.abs(dayPct(e.at) - pct); if (x <= d) { best = e; d = x; } }
  return best;
}
