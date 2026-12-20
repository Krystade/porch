export function startOfDay(t: number): number { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
/** Next local midnight (DST-safe: 23 or 25 h days). */
export function nextDay(start: number): number { const d = new Date(start); d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); return d.getTime(); }
export function prevDay(start: number): number { const d = new Date(start); d.setDate(d.getDate() - 1); d.setHours(0, 0, 0, 0); return d.getTime(); }
export const clock = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const weekday = (t: number) => new Date(t).toLocaleDateString('en-US', { weekday: 'short' });
export function dayTitle(start: number, now: number): string {
  const label = new Date(start).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (start === startOfDay(now)) return `Today, ${label}`;
  if (start === prevDay(startOfDay(now))) return `Yesterday, ${label}`;
  return `${weekday(start)}, ${label}`;
}
/** Position (0–100 %) of a time within its local day, for the day strip. */
export function dayPct(t: number): number { const s = startOfDay(t); return ((t - s) / (nextDay(s) - s)) * 100; }
export function ago(t: number, now: number): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
