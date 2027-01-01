// The button and switch in the app: the phone writes door/do = {do, by, id}, and door/check while the app is open.
// The PC acts on it and answers with the request's id in status/door.
import type { Firestore } from 'firebase-admin/firestore';
import { keepListening } from './listening.ts';

export type DoorAnswer = 'ok' | 'failed' | 'busy' | 'late' | 'no-phones';
export interface DoorAskDeps {
  /** True once the door is unlocked. */
  unlock: () => Promise<boolean>;
  lock: () => Promise<boolean>;
  auto: (on: boolean) => Promise<DoorAnswer>;
  check: () => Promise<void>;
  busy: () => boolean;
  answer: (id: string, r: DoorAnswer) => Promise<unknown>;
  log: (m: string) => void;
  /** Whether requests from the app get here at all. */
  hears?: (ok: boolean) => void;
}
/** Older than this, nobody is standing there waiting any more. */
export const ASK_MAX_AGE_MS = 20_000;

export async function handleDoorAsk(what: unknown, ageMs: number, d: DoorAskDeps): Promise<DoorAnswer | null> {
  const late = ageMs > ASK_MAX_AGE_MS;
  if (what === 'check') { if (!late && !d.busy()) await d.check(); return null; }
  if (late) { d.log(`${String(what)} from Porch came ${Math.round(ageMs / 1000)} s late: ignored`); return 'late'; }
  if (what === 'auto-on' || what === 'auto-off') return d.auto(what === 'auto-on');
  if (what !== 'unlock' && what !== 'lock') return 'failed';
  if (d.busy()) return 'busy';
  return (await d[what]()) ? 'ok' : 'failed';
}

/** Answers each request once. Its age is by Firestore's clock alone, so a wrong clock on the phone or PC doesn't matter. */
export function serveDoorAsks(db: Firestore, d: DoorAskDeps) {
  const seen = new Map<string, unknown>();
  return keepListening(db.collection('door'), (snap) => {
    for (const ch of snap.docChanges()) {
      const { do: what, id } = ch.doc.data();
      if (ch.type === 'removed' || typeof id !== 'string' || seen.get(ch.doc.id) === id) continue;
      seen.set(ch.doc.id, id);
      handleDoorAsk(what, snap.readTime.toMillis() - ch.doc.updateTime.toMillis(), d)
        .catch((e): DoorAnswer => { d.log(`${String(what)} from Porch failed: ${(e as Error).message}`); return 'failed'; })
        .then((r) => (r && what !== 'check' ? d.answer(id, r) : undefined));
    }
  }, { log: d.log, what: 'door requests', changed: d.hears });
}
