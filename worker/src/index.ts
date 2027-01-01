import type { Env } from './env';
import { accessToken, Firestore, parseServiceAccount } from './firestore';
import { home } from './home';
import { parseVapid, sendOne, vapidAuth } from './send';
import { optedIn, tick, type Beat, type Watchdog } from './watchdog';

// Porch watchdog. Cron every 5 minutes (wrangler.jsonc): reads status/recorder, alerts the opted-in devices when the
// heartbeat is over 10 minutes old and again when it returns, and keeps its state in status/watchdog.

async function run(env: Env, now: number) {
  const sa = parseServiceAccount(env.SERVICE_ACCOUNT);
  const vapid = parseVapid(env.VAPID_PUBLIC, env.VAPID_PRIVATE);
  if (!sa || !vapid || !env.VAPID_SUBJECT) throw new Error('missing or malformed secrets: SERVICE_ACCOUNT, VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT');
  const subject = env.VAPID_SUBJECT;
  const db = new Firestore(env.FIREBASE_PROJECT, await accessToken(sa, now));
  const r = await tick({
    now, url: env.APP_URL,
    async heartbeat() {
      const f = await db.get('status/recorder');
      if (!f || typeof f.at !== 'number') return null;
      return { at: f.at, ...(typeof f.startedAt === 'number' ? { startedAt: f.startedAt } : {}) } satisfies Beat;
    },
    async watchdog() {
      const f = await db.get('status/watchdog');
      if (!f || (f.state !== 'up' && f.state !== 'down') || typeof f.since !== 'number') return null;
      return { state: f.state, since: f.since, notifiedAt: typeof f.notifiedAt === 'number' ? f.notifiedAt : null } satisfies Watchdog;
    },
    save: (w) => db.set('status/watchdog', { ...w }),
    devices: async () => optedIn(await db.group('devices')),
    push: async (d, body) => sendOne(d, body, await vapidAuth(vapid, d.endpoint, subject, now)),
    remove: (d) => db.remove(d.name),
    log: (m) => console.log(m),
  });
  if (r.saved) console.log(`watchdog: ${r.saved.state} since ${new Date(r.saved.since).toISOString()}`);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (req.method === 'GET' && pathname === '/') return new Response('ok');
    if (req.method === 'POST' && pathname === '/home') return home(req, env, Date.now());
    return new Response('not found', { status: 404 });
  },
  async scheduled(c: ScheduledController, env: Env): Promise<void> {
    await run(env, c.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
