// Unusual activity (Ring Pro's "Unusual Event Alert"), learned from this door's own history, no fixed quiet hours:
// a visit is unusual when, over the last 28 days, this door averaged less than one visit every two weeks in the
// two-hour window around that time of day. Needs 14 days of history before it says anything.
export const LEARN_DAYS = 28, MIN_DAYS = 14, DAY = 86_400_000;

const hourOf = (t: number) => new Date(t).getHours();   // the PC's local time, which is the door's
const near = (a: number, b: number) => { const d = Math.abs(a - b); return Math.min(d, 24 - d) <= 1; };

export function unusualness(at: number, history: number[], now = at): { ready: boolean; unusual: boolean; rate: number } {
  const past = history.filter((t) => t < at - 60_000 && t >= now - LEARN_DAYS * DAY);
  const days = past.length ? (now - Math.min(...past)) / DAY : 0;
  if (days < MIN_DAYS) return { ready: false, unusual: false, rate: 0 };
  const h = hourOf(at);
  const rate = past.filter((t) => near(hourOf(t), h)).length / days;
  return { ready: true, unusual: rate < 1 / 14, rate };
}
