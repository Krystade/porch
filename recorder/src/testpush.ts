// "Send test alert" in the app's Settings: the phone writes pushtest/{its device id} = {by, at}. The PC pushes a test
// alert to that phone (to all of that member's phones if the id isn't one of them), logs each status, then deletes the request.
import type { Firestore } from 'firebase-admin/firestore';
import type { SendFn } from './push.ts';

export interface TestDevice { id: string; path: string; subscription: { endpoint: string; keys: { p256dh: string; auth: string } } }
export interface TestPushDeps {
  devices: (uid: string) => Promise<TestDevice[]>;
  send: SendFn;
  dropDevice: (path: string) => Promise<unknown>;
  log: (m: string) => void;
  now?: () => number;
  url?: string;
}
/** A request older than this is from before a restart: dropped, not sent hours late. */
export const TEST_MAX_AGE_MS = 2 * 60_000;
export const testPayload = (url: string) => ({ kind: 'test', title: 'Porch test alert', body: 'Alerts work on this phone. Rings will look like this.', url, tag: 'porch-test' });

/** Sends one test request. Returns how many phones it reached. */
export async function handleTestPush(req: { id: string; by?: unknown; at?: unknown }, d: TestPushDeps): Promise<number> {
  const now = (d.now ?? Date.now)();
  if (typeof req.by !== 'string' || typeof req.at !== 'number') { d.log(`test alert ${req.id}: malformed, dropped`); return 0; }
  if (now - req.at > TEST_MAX_AGE_MS) { d.log(`test alert ${req.id}: stale, dropped`); return 0; }
  const all = await d.devices(req.by);
  const mine = all.filter((x) => x.id === req.id);
  const targets = mine.length ? mine : all;
  const body = JSON.stringify(testPayload(d.url ?? '/porch/'));
  let sent = 0;
  await Promise.all(targets.map(async (x) => {
    try {
      const r = await d.send(x.subscription, body);
      sent++;
      d.log(`test alert to ${x.path}: ${r.statusCode}`);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { await d.dropDevice(x.path).catch(() => {}); d.log(`test alert: removed dead device ${x.path} (${code})`); }
      else d.log(`test alert to ${x.path} failed: ${code ?? ''} ${(e as Error).message}`);
    }
  }));
  if (!targets.length) d.log(`test alert ${req.id}: no phones for ${req.by}`);
  return sent;
}

/** Watches pushtest/ and answers each request once. Returns a stop function. */
export function serveTestPush(db: Firestore, send: SendFn, log: (m: string) => void, url = '/porch/') {
  const handled = new Set<string>();
  const deps: TestPushDeps = {
    send, log, url,
    devices: async (uid) => (await db.collection('members').doc(uid).collection('devices').get()).docs
      .map((x) => ({ id: x.id, path: x.ref.path, subscription: x.get('subscription') })),
    dropDevice: (path) => db.doc(path).delete(),
  };
  return db.collection('pushtest').onSnapshot((snap) => {
    for (const ch of snap.docChanges()) {
      if (ch.type === 'removed') continue;
      const data = ch.doc.data();
      const key = `${ch.doc.id}@${data.at}`;
      if (handled.has(key)) continue;
      handled.add(key);
      handleTestPush({ id: ch.doc.id, by: data.by, at: data.at }, deps)
        .catch((e) => log(`test alert ${ch.doc.id} failed: ${(e as Error).message}`))
        .finally(() => ch.doc.ref.delete().catch(() => {}));
    }
  }, (e) => log(`test alert listener failed: ${e.message}`));
}
