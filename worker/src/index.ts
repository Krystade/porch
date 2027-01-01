import type { Env } from './env';
import { accessToken, Firestore, parseServiceAccount } from './firestore';
import { parseVapid, sendOne, vapidAuth } from './send';
import { DOOR, optedIn, RING_STALE_MS, ringWatch, settled, tick, type Beat, type Deps, type Watchdog } from './watchdog';

// Porch watchdog. Cron every 5 minutes (wrangler.jsonc): reads status/recorder, alerts the opted-in devices when the
// heartbeat is over 10 minutes old and again when it returns, and keeps its state in status/watchdog. While the recorder
// is up it does the same for the door unlock (status/door) and for the recorder's contact with Ring.

async function run(env: Env, now: number) {
  const sa = parseServiceAccount(env.SERVICE_ACCOUNT);
  const vapid = parseVapid(env.VAPID_PUBLIC, env.VAPID_PRIVATE);
  if (!sa || !vapid || !env.VAPID_SUBJECT) throw new Error('missing or malformed secrets: SERVICE_ACCOUNT, VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT');
  const subject = env.VAPID_SUBJECT;
  const db = new Firestore(env.FIREBASE_PROJECT, await accessToken(sa, now));
  const rec = await db.get('status/recorder');
  const beat: Beat | null = !rec || typeof rec.at !== 'number' ? null : { at: rec.at, ...(typeof rec.startedAt === 'number' ? { startedAt: rec.startedAt } : {}) };
  const stored = async (path: string): Promise<Watchdog | null> => {
    const f = await db.get(path);
    if (!f || (f.state !== 'up' && f.state !== 'down') || typeof f.since !== 'number') return null;
    return { state: f.state, since: f.since, notifiedAt: typeof f.notifiedAt === 'number' ? f.notifiedAt : null };
  };
  const deps = (path: string, heartbeat: Deps['heartbeat']): Deps => ({
    now, url: env.APP_URL, heartbeat,
    watchdog: () => stored(path),
    save: (w) => db.set(path, { ...w }),
    devices: async () => optedIn(await db.group('devices')),
    push: async (d, body) => sendOne(d, body, await vapidAuth(vapid, d.endpoint, subject, now)),
    remove: (d) => db.remove(d.name),
    log: (m) => console.log(m),
  });
  const r = await tick(deps('status/watchdog', async () => beat));
  if (r.saved) console.log(`watchdog: ${r.saved.state} since ${new Date(r.saved.since).toISOString()}`);
  if (!settled(now, beat, r.saved ?? await stored('status/watchdog'))) return;
  const at = (v: unknown): Beat | null => (typeof v === 'number' ? { at: v } : null);
  // Ring never read since the start counts from the start, once that is long enough ago to mean something: a fresh start
  // is no sign that Ring is back.
  const sinceStart = typeof rec?.startedAt === 'number' && now - rec.startedAt > RING_STALE_MS ? rec.startedAt : null;
  // One failing must not keep the other from being checked.
  const rest = await Promise.allSettled([
    tick(deps('status/watchdogDoor', async () => at((await db.get('status/door'))?.at)), DOOR),
    tick(deps('status/watchdogRing', async () => at(rec?.lastRingPollAt ?? sinceStart)), ringWatch(typeof rec?.lastError === 'string' ? rec.lastError : null)),
  ]);
  for (const x of rest) if (x.status === 'rejected') throw x.reason;
}

export default {
  async fetch(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (req.method === 'GET' && pathname === '/') return new Response('ok');
    return new Response('not found', { status: 404 });
  },
  async scheduled(c: ScheduledController, env: Env): Promise<void> {
    await run(env, c.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
