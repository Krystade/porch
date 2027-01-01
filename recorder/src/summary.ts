// The 9 PM "today at the door" push for phones that switched on Daily summary.
import type { EventDoc, Store } from './store.ts';
import type { Pusher } from './push.ts';

/** `named`: our own people by id, for visits Ring put no name on. */
export function summaryText(events: EventDoc[], named: Map<string, string> = new Map()): string | null {
  if (!events.length) return null;
  const rings = events.filter((e) => e.kind === 'ring').length;
  const motion = events.length - rings;
  const pk = events.filter((e) => (e.tags ?? []).includes('package')).length;
  const names = [...new Set(events.flatMap((e) => [...(e.names ?? []), ...(e.people ?? []).map((p) => named.get(p) ?? '').filter(Boolean)]))];
  const parts = [rings && `${rings} ring${rings > 1 ? 's' : ''}`, motion && `${motion} motion`, pk && `${pk} package${pk > 1 ? 's' : ''}`].filter(Boolean);
  return parts.join(' · ') + (names.length ? ` — ${names.join(', ')}` : '');
}

/** Fires every day at `hour` local time. */
export function scheduleSummary(store: Store, pusher: Pusher, appUrl: string, log: (m: string) => void, hour = 21) {
  const next = () => { const d = new Date(); d.setHours(hour, 0, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); return d.getTime() - Date.now(); };
  const run = async () => {
    try {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const people = await store.db.collection('people').get().catch(() => null);
      const body = summaryText(await store.eventsBetween(start.getTime(), Date.now()), new Map(people?.docs.filter((d) => d.get('name') && !d.get('gone')).map((d) => [d.id, String(d.get('name'))])));
      if (body) await pusher.notify({ kind: 'summary', title: 'Today at the door', body, url: appUrl, tag: 'summary' });
    } catch (e) { log(`summary failed: ${(e as Error).message}`); }
    setTimeout(run, next());
  };
  setTimeout(run, next());
}
