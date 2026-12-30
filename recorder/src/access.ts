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
/** The ids of everyone who may come in by face alone right now. */
export const allowedNow = (list: AccessTime[], now: Date) => new Set(list.filter((a) => covers(a, now)).flatMap((a) => a.people));
