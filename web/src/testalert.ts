// "Send test alert", with its Firestore pieces passed in so it is unit-tested without them. The phone writes
// pushtest/{device id} = {by, at}; the PC pushes, then writes {reason, sent, status, mine} back on that request.

/** What the PC wrote back (recorder/src/testpush.ts TestResult). */
export interface TestAnswer { reason: 'sent' | 'gone' | 'failed' | 'no-phones' | 'stale' | 'malformed'; sent: number; status: number | null; mine: boolean }
/** sent: Apple took it for this phone · offline: the request never left the phone · no-answer: the PC never took it ·
 * taken: the PC took it but said nothing back (a recorder from before results were written) · the rest: from the PC. */
export type TestOutcome = { s: 'sent' | 'offline' | 'no-answer' | 'taken' } | { s: 'failed'; answer: TestAnswer };

export interface TestDoc { exists: boolean; pending: boolean; fromCache: boolean; data?: { at?: unknown } & Partial<TestAnswer> }
export interface TestAlertEnv {
  online: () => boolean;
  /** Writes the request. Offline it may never settle (Firestore queues it). */
  write: (at: number) => Promise<unknown>;
  watch: (on: (d: TestDoc) => void, err: (e: unknown) => void) => () => void;
  now: () => number;
}

export function runTestAlert(env: TestAlertEnv, ms = 20_000): Promise<TestOutcome> {
  if (!env.online()) return Promise.resolve({ s: 'offline' });
  const at = env.now();
  return new Promise((resolve, reject) => {
    let done = false, written = false, seen = false;
    let stop = () => {};
    const finish = (o: TestOutcome | Error) => {
      if (done) return;
      done = true; clearTimeout(t); stop();
      if (o instanceof Error) reject(o); else resolve(o);
    };
    // The clock starts before the write: offline, the write never settles and would otherwise spin forever.
    const t = setTimeout(() => finish({ s: written ? 'no-answer' : 'offline' }), ms);
    env.write(at).then(() => { written = true; }, (e) => finish(e instanceof Error ? e : Object.assign(new Error('write failed'), e as object)));
    stop = env.watch((d) => {
      if (d.exists) {
        if (d.data?.at !== at) return;   // an older request still there
        if (!d.pending) seen = true;
        const a = d.data;
        if (typeof a.reason === 'string') finish(a.reason === 'sent' && a.mine !== false ? { s: 'sent' } : { s: 'failed', answer: a as TestAnswer });
        return;
      }
      // Deleted with nothing written back: the PC took it but didn't say how it went.
      if (seen && !d.fromCache) finish({ s: 'taken' });
    }, (e) => finish(e instanceof Error ? e : Object.assign(new Error('watch failed'), e as object)));
    if (done) stop();
  });
}

/** One line under the button. */
export function testAlertMessage(o: TestOutcome | { s: 'error'; why?: string }): string {
  switch (o.s) {
    case 'sent': return 'Sent to this phone. It should show up in a few seconds.';
    case 'offline': return "No connection. Try again when you're back online.";
    case 'no-answer': return "The home PC didn't pick it up. Check that the recorder is on.";
    case 'taken': return "The home PC took it. If nothing shows up in a minute, alerts aren't reaching this phone.";
    case 'error': return `Couldn't send the test${o.why ? ` (${o.why})` : ''}. Try again.`;
    case 'failed': {
      const a = o.answer, code = a.status ? ` (${a.status})` : '';
      if (a.reason === 'sent' || a.reason === 'no-phones') return "The home PC doesn't have this phone. Turn alerts off and back on.";
      if (a.reason === 'gone') return `Apple says this phone's alerts expired${code}. Turn alerts off and back on.`;
      if (a.reason === 'stale') return 'The home PC got it too late. Try again.';
      if (a.reason === 'malformed') return "Couldn't send the test. Try again.";
      return `The home PC couldn't reach Apple${code}. Try again in a minute.`;
    }
  }
}
