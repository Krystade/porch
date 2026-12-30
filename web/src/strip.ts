// Which part of the day the strip shows, in % of that day. Pure, so it is unit-tested.
import { dayPct } from './time';

export interface Span { from: number; to: number }
/** Hours in view; the rest of the day is a drag away. */
export const VIEW_H = 6;
export const VIEW = (VIEW_H / 24) * 100;
/** Room kept between the edge and what the view opens on. */
const LEAD = (0.75 / 24) * 100;

const at = (from: number): Span => { const f = Math.max(0, Math.min(100 - VIEW, from)); return { from: f, to: f + VIEW }; };
/** A mark the edge would cut in half counts as out, except where the day itself ends. */
const RIM = 0.5;
export const inView = (pct: number, v: Span) => (pct >= v.from + RIM || v.from < RIM) && (pct <= v.to - RIM || v.to > 100 - RIM);
export const centered = (pct: number) => at(pct - VIEW / 2);
/** Opens on now with the hours before it, or on the day's newest visit when nobody came in those hours. `now` is null on
 * other days. The picked visit is always in view. */
export function openOn(visits: number[], now: number | null, picked: number | null): Span {
  const pcts = visits.map(dayPct), last = pcts.length ? Math.max(...pcts) : null, end = (p: number) => at(p + LEAD - VIEW);
  const live = now == null ? null : end(dayPct(now));
  const v = live && (last == null || inView(last, live)) ? live : last != null ? end(last) : centered(50);
  return picked == null || inView(dayPct(picked), v) ? v : centered(dayPct(picked));
}
/** Visits before and after the hours in view, nearest first. */
export function outside<T extends { at: number }>(visits: T[], v: Span): { before: T[]; after: T[] } {
  const by = [...visits].sort((a, b) => a.at - b.at);
  return { before: by.filter((e) => dayPct(e.at) < v.from + VIEW / 2 && !inView(dayPct(e.at), v)).reverse(), after: by.filter((e) => dayPct(e.at) > v.from + VIEW / 2 && !inView(dayPct(e.at), v)) };
}
/** The visit closest to a spot, if any is within reach. */
export function nearest<T extends { at: number }>(visits: T[], pct: number, reach: number): T | null {
  let best: T | null = null, d = reach;
  for (const e of visits) { const x = Math.abs(dayPct(e.at) - pct); if (x <= d) { best = e; d = x; } }
  return best;
}
