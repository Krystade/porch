// The front door as the app shows it. Pure, so it is unit-tested. The PC writes status/door (recorder/src/door-trial.ts).
import { clock, startOfDay, weekday } from './time';

export type DoorAsk = 'unlock' | 'lock' | 'auto-on' | 'auto-off';
export interface DoorStatus {
  at: number; locked: boolean | null; lockedAt: number; auto: boolean; relocks: boolean;
  last?: { who: string; at: number }; answer?: { id: string; result: string };
}
/** The PC writes every minute. */
export const DOOR_STALE_MS = 150_000;
export interface DoorView { online: boolean; open: boolean; can: 'unlock' | 'lock' | null; title: string; sub: string; auto: boolean; last: string | null }

/** Null when no door is set up, so homes without a lock see nothing. */
export function doorView(d: DoorStatus | null, now: number): DoorView | null {
  if (!d) return null;
  const online = now - d.at < DOOR_STALE_MS, known = online && d.locked != null;
  return {
    online, auto: d.auto, open: known && !d.locked, can: !known ? null : d.locked ? 'unlock' : 'lock',
    title: !known ? 'Lock not answering' : d.locked ? 'Locked' : 'Unlocked',
    sub: !known ? 'Use your code at the door' : d.locked ? (d.auto ? 'Unlocks when you get home' : 'Unlocking for arrivals is off')
      : d.relocks ? 'Locks 15 s after nobody is in view' : "Won't lock by itself",
    last: d.last ? `${d.last.who}, ${d.last.at < startOfDay(now) ? `${weekday(d.last.at)} ` : ''}${clock(d.last.at)}` : null,
  };
}

export function doorError(what: DoorAsk, result: string): string | null {
  if (result === 'ok') return null;
  if (result === 'offline') return 'No connection. Nothing was sent.';
  if (result === 'no-answer') return "The home PC didn't answer. Check the door.";
  if (result === 'late') return 'That took too long to arrive. Try again.';
  if (result === 'busy') return 'The lock is busy. Try again in a few seconds.';
  if (result === 'no-phones') return 'Stays off: no phone has Porch alerts on.';
  return what === 'unlock' ? "The lock didn't confirm. Use your code." : what === 'lock' ? "The lock didn't confirm. Lock it by hand." : "That didn't work. Try again.";
}
