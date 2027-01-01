import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { afterAll, expect, test, vi } from 'vitest';
import { noteRelock, RELOCK_FRESH_MS, relockDone, relockLeft } from '../src/relock-note.ts';
import { DoorLock } from '../src/door-lock.ts';
import { startOrExit } from '../src/ops.ts';

const dir = mkdtempSync(join(tmpdir(), 'porch-relock-')), f = join(dir, 'relock.json');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test('an unlock nobody followed by locking is picked up after a restart; an old or unreadable note only leads to a question', () => {
  expect(relockLeft(0, f)).toBeNull();
  noteRelock(1000, f);
  expect([relockLeft(1000, f), relockLeft(1000 + RELOCK_FRESH_MS - 1, f), relockLeft(1000 + RELOCK_FRESH_MS, f), relockLeft(0, f)]).toEqual(['lock', 'lock', 'tell', 'tell']);
  writeFileSync(f, '{"at":');
  expect(relockLeft(1000, f)).toBe('tell');
  noteRelock(5, f); noteRelock(6, f); relockDone(f);
  expect([relockLeft(6, f), existsSync(`${f}.bak`)]).toEqual([null, false]);
});
test('an alert that the door is not locked is tried again until a phone gets it, and not once it is locked', async () => {
  for (const [lockedLater, want] of [[false, 3], [true, 1]] as const) {
    let asked = 0; const tries: string[] = [];
    const lock = new DoorLock({ enabled: () => true, log: () => {}, againMs: 1, connect: async () => { throw new Error('no internet'); },
      locked: async () => (asked++ ? lockedLater : false), alert: async (t) => { tries.push(t); if (tries.length < 3) throw new Error('no internet'); return 1; } });
    await lock.notLocking();
    await new Promise((r) => setTimeout(r, 60));
    expect(tries).toEqual(Array(want).fill('Front door is still unlocked'));
  }
});
/** What is written down while a door this unlocked isn't surely locked. */
const owing = (o: { locks?: boolean; locked?: () => boolean | null; reached?: () => number } = {}) => {
  const seen: string[] = [];
  const lock = new DoorLock({ enabled: () => true, log: () => {}, againMs: 5, remindMs: 1e9, owed: (y) => seen.push(y ? 'note' : 'cleared'),
    connect: async () => ({ set: async (to: boolean) => { seen.push(to ? 'lock' : 'unlock'); return to ? o.locks ?? true : true; }, close: () => {} }) as never,
    locked: async () => o.locked?.() ?? null, alert: async (t) => { seen.push(t); return o.reached?.() ?? 1; } });
  return { seen, lock };
};
test('the note is there before anyone is told the door is open, and goes only once it is locked', async () => {
  const { seen, lock } = owing();
  await lock.unlock('Sam');
  expect(seen).toEqual(['unlock', 'note', 'Front door unlocked']);
  seen.length = 0; await lock.lockAgain();
  expect(seen.slice(0, 2)).toEqual(['lock', 'cleared']);
});
test('a door that could not be locked stays written down until a phone is told', async () => {
  let net = 0;
  const { seen, lock } = owing({ locks: false, locked: () => null, reached: () => net });
  await lock.lockAgain();
  expect(seen).toContain("Couldn't lock the front door");
  expect(seen).not.toContain('cleared');
  net = 1; await new Promise((r) => setTimeout(r, 50));
  expect(seen.at(-1)).toBe('cleared');
});
test('the reminder of one unlock is gone once the door was locked', async () => {
  const seen: string[] = [];
  const lock = new DoorLock({ enabled: () => true, log: () => {}, remindMs: 40, connect: async () => ({ set: async () => true, close: () => {} }) as never, locked: async () => false, alert: async (t) => { seen.push(t); return 1; } });
  await lock.unlock('Sam'); await lock.lockAgain();
  await new Promise((r) => setTimeout(r, 90));
  expect(seen).toEqual(['Front door unlocked', 'Front door locked again']);
  await lock.unlock('Sam'); await new Promise((r) => setTimeout(r, 90));
  expect(seen.at(-1)).toBe('Front door still unlocked');
});
test('a door found locked needs no note', async () => {
  const { seen, lock } = owing({ locked: () => true });
  await lock.notLocking();
  expect(seen).toEqual(['cleared']);
});
test('a start-up that fails or hangs ends the process; one that finished does not', () => {
  vi.useFakeTimers();
  const go = () => { const proc = new EventEmitter(), codes: number[] = []; return { proc, codes, done: startOrExit(() => {}, { proc, exit: (c) => codes.push(c), ms: 1000 }) }; };
  const failed = go(); failed.proc.emit('uncaughtException', new Error('no'));
  expect(failed.codes).toEqual([1]);
  const hung = go(); vi.advanceTimersByTime(1000);
  expect(hung.codes).toEqual([1]);
  const fine = go(); fine.done(); vi.advanceTimersByTime(5000); fine.proc.emit('uncaughtException', new Error('later'));
  expect(fine.codes).toEqual([]);
  vi.useRealTimers();
});
