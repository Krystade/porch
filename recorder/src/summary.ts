// The 9 PM "today at the door" push for phones that switched on Daily summary.
import type { EventDoc, Store } from './store.ts';
import type { Pusher } from './push.ts';

export function summaryText(events: EventDoc[]): string | null {
  if (!events.length) return null;
  const rings = events.filter((e) => e.kind === 'ring').length;
  const motion = events.length - rings;
  const pk = events.filter((e) => (e.tags ?? []).includes('package')).length;
  const names = [...new Set(events.flatMap((e) => e.names ?? []))];
  const parts = [rings && `${rings} ring${rings > 1 ? 's' : ''}`, motion && `${motion} motion`, pk && `${pk} package${pk > 1 ? 's' : ''}`].filter(Boolean);
  return parts.join(' · ') + (names.length ? ` — ${names.join(', ')}` : '');
}

/** Fires every day at `hour` local time. */
export function scheduleSummary(store: Store, pusher: Pusher, appUrl: string, log: (m: string) => void, hour = 21) {
  const next = () => { const d = new Date(); d.setHours(hour, 0, 0, 0); if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1); return d.getTime() - Date.now(); };
  const run = async () => {
    try {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const body = summaryText(await store.eventsBetween(start.getTime(), Date.now()));
      if (body) await pusher.notify({ kind: 'summary', title: 'Today at the door', body, url: appUrl, tag: 'summary' });
    } catch (e) { log(`summary failed: ${(e as Error).message}`); }
    setTimeout(run, next());
  };
  setTimeout(run, next());
}
