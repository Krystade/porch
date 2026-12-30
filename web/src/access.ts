// Access times and the people in them. Pure, so it is unit-tested. The PC decides (recorder/src/access.ts, people.ts).
export interface AccessTime { days: number[]; from: number; to: number; people: string[]; on: boolean }
export interface PersonInfo { name: string | null; visits: number; lastAt: number; pic: string | null; ready: boolean; more: number; mixed: boolean; gone?: boolean; color?: string }

const LONG = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function daysText(days: number[]): string {
  const d = [...new Set(days)].sort((a, b) => (a || 7) - (b || 7)), key = [...d].sort().join('');
  if (!d.length) return 'No days';
  if (d.length === 7) return 'Every day';
  if (key === '12345') return 'Weekdays';
  if (d.length === 1) return LONG[d[0]];
  return `${d.slice(0, -1).map((x) => SHORT[x]).join(', ')} and ${SHORT[d[d.length - 1]]}`;
}
const h12 = (m: number) => `${Math.floor(m / 60) % 12 || 12}${m % 60 ? `:${String(m % 60).padStart(2, '0')}` : ''}`;
const half = (m: number) => (m < 720 ? 'AM' : 'PM');
export const spanText = (from: number, to: number) => `${h12(from)}${half(from) === half(to) && from < to ? '' : ` ${half(from)}`}–${h12(to)} ${half(to)}`;
export const timeText = (a: AccessTime) => `${daysText(a.days)}, ${spanText(a.from, a.to)}`;

/** Minutes since midnight to and from an <input type="time">. */
export const toInput = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export function fromInput(s: string): number | null { const m = s.match(/^(\d\d):(\d\d)/); return m ? +m[1] * 60 + +m[2] : null; }

/** Why it can't be saved, or null. */
export function accessProblem(a: AccessTime): string | null {
  if (!a.days.length) return 'Pick at least one day.';
  if (a.from === a.to) return 'Start and end are the same.';
  if (!a.people.length) return 'Pick at least one person.';
  return null;
}
/** What still keeps someone out; null when their face can open the door. */
export function waitingFor(p: PersonInfo): string | null {
  if (p.ready) return null;
  if (p.mixed) return "Pictures don't agree. Check them.";
  return p.more === 1 ? 'Needs a clear visit first' : `Needs ${p.more} more visits first`;
}
