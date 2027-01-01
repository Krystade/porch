// "Send test alert" in the app's Settings: the phone writes pushtest/{its device id} = {by, at}. The PC pushes a test
// alert to that phone (to all of that member's phones if the id isn't one of them), logs each status, writes the
// result back on the request so the phone can say what happened, then deletes the request a minute later.
import { keepListening } from './listening.ts';
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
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
/** How long the answered request stays, so the phone sees the result before it goes. */
export const TEST_RESULT_KEEP_MS = 60_000;
export const testPayload = (url: string) => ({ kind: 'test', title: 'Porch test alert', body: 'Alerts work on this phone. Rings will look like this.', url, tag: 'porch-test' });

/** What the PC writes back on the request. sent: phones reached · gone: Apple says the subscription is dead (it was
 * removed) · failed: Apple or the network refused · no-phones: no subscription on file · stale/malformed: not sent.
 * status is the push service's HTTP code (null when there was none). mine: the request's phone was on file. */
export type TestReason = 'sent' | 'gone' | 'failed' | 'no-phones' | 'stale' | 'malformed';
export interface TestResult { reason: TestReason; sent: number; status: number | null; mine: boolean }

/** Sends one test request and says how it went. */
export async function handleTestPush(req: { id: string; by?: unknown; at?: unknown }, d: TestPushDeps): Promise<TestResult> {
  const now = (d.now ?? Date.now)();
  if (typeof req.by !== 'string' || typeof req.at !== 'number') { d.log(`test alert ${req.id}: malformed, dropped`); return { reason: 'malformed', sent: 0, status: null, mine: false }; }
  if (now - req.at > TEST_MAX_AGE_MS) { d.log(`test alert ${req.id}: stale, dropped`); return { reason: 'stale', sent: 0, status: null, mine: false }; }
  const all = await d.devices(req.by);
  const mine = all.filter((x) => x.id === req.id);
  const targets = mine.length ? mine : all;
  const body = JSON.stringify(testPayload(d.url ?? '/porch/'));
  let sent = 0, ok: number | null = null, bad: number | null = null, gone = false;
  await Promise.all(targets.map(async (x) => {
    try {
      const r = await d.send(x.subscription, body);
      sent++; ok = r.statusCode;
      d.log(`test alert to ${x.path}: ${r.statusCode}`);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (typeof code === 'number') bad = code;
      if (code === 404 || code === 410) { gone = true; await d.dropDevice(x.path).catch(() => {}); d.log(`test alert: removed dead device ${x.path} (${code})`); }
      else d.log(`test alert to ${x.path} failed: ${code ?? ''} ${(e as Error).message}`);
    }
  }));
  if (!targets.length) { d.log(`test alert ${req.id}: no phones for ${req.by}`); return { reason: 'no-phones', sent: 0, status: null, mine: false }; }
  const reason: TestReason = sent ? 'sent' : gone ? 'gone' : 'failed';
  return { reason, sent, status: sent ? ok : bad, mine: mine.length > 0 };
}

/** Watches pushtest/ and answers each request once. Returns a stop function. */
export function serveTestPush(db: Firestore, send: SendFn, log: (m: string) => void, url = '/porch/', keepMs = TEST_RESULT_KEEP_MS) {
  // Request id -> the `at` already answered. Forgotten when the request is deleted, so it never grows.
  const handled = new Map<string, unknown>();
  const deps: TestPushDeps = {
    send, log, url,
    devices: async (uid) => (await db.collection('members').doc(uid).collection('devices').get()).docs
      .map((x) => ({ id: x.id, path: x.ref.path, subscription: x.get('subscription') })),
    dropDevice: (path) => db.doc(path).delete(),
  };
  return keepListening(db.collection('pushtest'), (snap) => {
    for (const ch of snap.docChanges()) {
      const id = ch.doc.id;
      if (ch.type === 'removed') { handled.delete(id); continue; }
      const data = ch.doc.data();
      if (handled.has(id) && handled.get(id) === data.at) continue;   // our own result write, or seen again
      const ref = ch.doc.ref;
      // Answered before a restart: the phone has had its answer.
      if (typeof data.reason === 'string') { ref.delete().catch(() => {}); continue; }
      handled.set(id, data.at);
      handleTestPush({ id, by: data.by, at: data.at }, deps)
        .catch((e): TestResult => { log(`test alert ${id} failed: ${(e as Error).message}`); return { reason: 'failed', sent: 0, status: null, mine: false }; })
        // Only onto this request: if the phone has sent a new one meanwhile, the write fails and that one gets its own answer.
        .then((r) => ref.update({ ...r, doneAt: Date.now() }, { lastUpdateTime: ch.doc.updateTime as Timestamp }))
        .then((w) => {
          // Delete only if nobody wrote a new request since (a new request is a new write).
          const t = setTimeout(() => ref.delete({ lastUpdateTime: w.writeTime as Timestamp }).catch(() => {}), keepMs);
          (t as { unref?: () => void }).unref?.();
        })
        .catch((e) => log(`test alert ${id}: result not written: ${(e as Error).message}`));
    }
  }, { log, what: 'test alert requests' });
}
