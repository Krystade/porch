import { expect, test, vi } from 'vitest';
import { keepListening } from '../src/listening.ts';

function rig() {
  const tries: { next: (s: string) => void; failed: (e: Error) => void; stopped: boolean }[] = [], got: string[] = [], log: string[] = [], changed: boolean[] = [];
  const q = { onSnapshot: (next: any, failed: any) => { const t = { next, failed, stopped: false }; tries.push(t); return () => { t.stopped = true; }; } };
  const stop = keepListening<string>(q, (s) => got.push(s), { log: (m) => log.push(m), what: 'the button', firstMs: 1000, maxMs: 4000, changed: (ok) => changed.push(ok) });
  return { tries, got, log, changed, stop };
}
test('starts again after each failure, waiting longer, and says once that it is deaf and once that it hears', () => {
  vi.useFakeTimers();
  const r = rig();
  r.tries[0].next('a');
  for (const [i, wait] of [[0, 1000], [1, 2000], [2, 4000], [3, 4000]]) {
    r.tries[i].failed(new Error('gone'));
    vi.advanceTimersByTime(wait - 1); expect(r.tries).toHaveLength(i + 1);
    vi.advanceTimersByTime(1); expect(r.tries).toHaveLength(i + 2);
  }
  expect(r.changed).toEqual([false]);
  r.tries[4].next('b');
  expect([r.got, r.changed, r.log.length]).toEqual([['a', 'b'], [false, true], 2]);
  r.tries[4].failed(new Error('gone')); vi.advanceTimersByTime(1000);
  expect(r.tries).toHaveLength(6);   // the wait is short again
  vi.useRealTimers();
});
test('stopped, it stays stopped', () => {
  vi.useFakeTimers();
  const r = rig();
  r.stop(); r.tries[0].failed(new Error('late')); vi.advanceTimersByTime(60_000);
  expect([r.tries.length, r.tries[0].stopped]).toEqual([1, true]);
  const w = rig(); w.tries[0].failed(new Error('gone')); w.stop(); vi.advanceTimersByTime(60_000);
  expect(w.tries).toHaveLength(1);
  vi.useRealTimers();
});
