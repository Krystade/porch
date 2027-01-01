// Access times: when someone's face alone opens the door. Edited in the app (access/{id}), decided here on the PC's clock.
export interface AccessTime { days: number[]; from: number; to: number; people: string[]; on: boolean }

const minute = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 1440;
export function readAccess(d: any): AccessTime | null {
  if (!d || d.on !== true && d.on !== false || !minute(d.from) || !minute(d.to) || d.from === d.to || !Array.isArray(d.days) || !Array.isArray(d.people)) return null;
  return { on: d.on, from: d.from, to: d.to, days: d.days.filter((x: unknown) => Number.isInteger(x)), people: d.people.filter((x: unknown) => typeof x === 'string') };
}
/** Whether it covers this moment. One that ends before it starts runs past midnight and belongs to the day it began. */
export function covers(a: AccessTime, now: Date): boolean {
  if (!a.on) return false;
  const m = now.getHours() * 60 + now.getMinutes(), day = now.getDay();
  if (a.from < a.to) return a.days.includes(day) && m >= a.from && m < a.to;
  return (a.days.includes(day) && m >= a.from) || (a.days.includes((day + 6) % 7) && m < a.to);
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const clock = (m: number) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'AM' : 'PM'}`;
export const accessLabel = (a: AccessTime) => `${a.days.length === 7 ? 'Every day' : [...a.days].sort().map((d) => DAYS[d]).join(', ')}, ${clock(a.from)} to ${clock(a.to)}`;
/** The times that now let someone in who couldn't before: new, switched on, longer, other days or more people. */
export function opened(before: Map<string, AccessTime>, now: Map<string, AccessTime>): AccessTime[] {
  return [...now].filter(([id, a]) => {
    const b = before.get(id);
    if (!a.on || !a.people.length || !a.days.length) return false;
    const end = (t: AccessTime) => (t.to > t.from ? t.to : t.to + 1440);
    return !b?.on || a.from < b.from || end(a) > end(b) || a.days.some((d) => !b.days.includes(d)) || a.people.some((p) => !b.people.includes(p));
  }).map(([, a]) => a);
}
/** The ids of everyone who may come in by face alone right now. */
export const allowedNow = (list: AccessTime[], now: Date) => new Set(list.filter((a) => covers(a, now)).flatMap((a) => a.people));
