import { afterEach, describe, expect, it, vi } from 'vitest';
import { runTestAlert, testAlertMessage, type TestAlertEnv, type TestDoc } from './testalert';

afterEach(() => { vi.useRealTimers(); });

/** A fake Firestore doc: write() resolves when told to; push() delivers a snapshot to the watcher. */
function fake(o: { online?: boolean; writeHangs?: boolean } = {}) {
  let cb: (d: TestDoc) => void = () => {};
  let stopped = false;
  const env: TestAlertEnv = {
    online: () => o.online ?? true,
    now: () => 5_000,
    write: () => (o.writeHangs ? new Promise(() => {}) : Promise.resolve()),
    watch: (on) => { cb = on; return () => { stopped = true; }; },
  };
  const push = (d: Partial<TestDoc>) => cb({ exists: true, pending: false, fromCache: false, ...d });
  return { env, push, stopped: () => stopped };
}

describe('send test alert', () => {
  it('offline: answers at once instead of writing and spinning', async () => {
    const f = fake({ online: false });
    expect(await runTestAlert(f.env)).toEqual({ s: 'offline' });
  });
  it('a write that never leaves the phone ends in "no connection" when the wait runs out (the clock starts before the write)', async () => {
    vi.useFakeTimers();
    const f = fake({ writeHangs: true });
    const p = runTestAlert(f.env, 20_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await p).toEqual({ s: 'offline' });
    expect(f.stopped()).toBe(true);
  });
  it('"Sent" only when the PC wrote back that it was sent to this phone', async () => {
    const f = fake();
    const p = runTestAlert(f.env);
    f.push({ pending: true, data: { at: 5_000 } });
    f.push({ data: { at: 5_000 } });
    f.push({ data: { at: 5_000, reason: 'sent', sent: 1, status: 201, mine: true } });
    expect(await p).toEqual({ s: 'sent' });
  });
  it('a failed push says it failed, with the code, even though the request is then deleted', async () => {
    const f = fake();
    const p = runTestAlert(f.env);
    f.push({ data: { at: 5_000 } });
    f.push({ data: { at: 5_000, reason: 'gone', sent: 0, status: 410, mine: true } });
    f.push({ exists: false });
    const o = await p;
    expect(o.s).toBe('failed');
    expect(testAlertMessage(o)).toMatch(/expired \(410\)/);
  });
  it('a request deleted with nothing written back is not called "sent"', async () => {
    const f = fake();
    const p = runTestAlert(f.env);
    f.push({ data: { at: 5_000 } });
    f.push({ exists: false });
    expect(await p).toEqual({ s: 'taken' });
  });
  it("an older request's answer is ignored; sent to other phones (this one not on file) is not \"sent to this phone\"", async () => {
    const f = fake();
    const p = runTestAlert(f.env);
    f.push({ data: { at: 1_000, reason: 'sent', sent: 1, status: 201, mine: true } });
    f.push({ data: { at: 5_000, reason: 'sent', sent: 2, status: 201, mine: false } });
    const o = await p;
    expect(o.s).toBe('failed');
    expect(testAlertMessage(o)).toBe("The home PC doesn't have this phone. Turn alerts off and back on.");
  });
  it('the PC never answered: no-answer', async () => {
    vi.useFakeTimers();
    const f = fake();
    const p = runTestAlert(f.env, 20_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await p).toEqual({ s: 'no-answer' });
  });
});
