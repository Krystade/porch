// The front door as the app shows it. Pure, so it is unit-tested. The PC writes status/door (recorder/src/door-trial.ts).
import type { Net } from './data';
import { clock, startOfDay, weekday } from './time';

export type DoorAsk = 'unlock' | 'lock' | 'auto-on' | 'auto-off';
export interface DoorStatus {
  at: number; locked: boolean | null; lockedAt: number; auto: boolean; relocks: boolean;
  /** False while requests from the app don't get to the PC's door program. */ hears?: boolean;
  /** False when the doorbell's last video call showed nothing, so no face can be seen. */ video?: boolean;
  doing?: 'looking' | 'unlocking' | null; /** Who it unlocks for when they get home. */ who?: string[];
  last?: { who: string; at: number }; answer?: { id: string; result: string };
}
/** The PC writes every minute. */
export const DOOR_STALE_MS = 150_000;
export interface DoorView { online: boolean; open: boolean; can: 'unlock' | 'lock' | null; title: string; sub: string; auto: boolean; last: string | null }

export const whoFor = (who: string[] = []) => (who.length < 2 ? who[0] ?? '' : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`);

/** Null when no door is set up, so homes without a lock see nothing. */
export function doorView(d: DoorStatus | null, now: number, net: Net = 'ok'): DoorView | null {
  if (!d) return null;
  const fresh = now - d.at < DOOR_STALE_MS, online = fresh && d.hears !== false && net !== 'offline', known = online && d.locked != null;
  const last = d.last ? `${d.last.who}, ${d.last.at < startOfDay(now) ? `${weekday(d.last.at)} ` : ''}${clock(d.last.at)}` : null;
  const not = (title: string, sub: string): DoorView => ({ online: false, auto: d.auto, open: false, can: null, title, sub, last });
  // This phone's own trouble is not the lock's.
  if (net === 'offline') return not('No connection', 'Use your code at the door');
  if (!fresh && net === 'checking') return not('Checking the lock…', 'One moment');
  if (fresh && d.hears !== false && d.doing === 'unlocking') return { ...not('Unlocking…', 'This takes about 5 seconds'), online: true };
  return {
    online, auto: d.auto, open: known && !d.locked, can: !known ? null : d.locked ? 'unlock' : 'lock',
    title: !known ? 'Lock not answering' : d.locked ? 'Locked' : 'Unlocked',
    sub: !known ? 'Use your code at the door' : d.locked ? (d.doing === 'looking' ? 'Looking for a face…' : !d.auto ? 'Unlocking for arrivals is off'
      : d.video === false ? 'No doorbell video: use your code' : d.who?.length ? `Unlocks for ${whoFor(d.who)} on arrival` : 'Unlocks when you get home')
      : d.relocks ? 'Locks 15 s after nobody is in view' : "Won't lock by itself",
    last,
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
