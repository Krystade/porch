import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { OFFLINE_MS, OfflineWatch, SEEN_MS } from '../src/doorbell-offline.ts';

const dir = mkdtempSync(join(tmpdir(), 'porch-offline-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
/** Feeds [minute, offline] pairs, each to a watch made anew, as after a restart. */
const run = async (name: string, seen: [number, boolean | undefined][], phones = () => 1) => {
  const told: string[] = []; let t = 0;
  for (const [min, off] of seen) { t = min * 60_000; await new OfflineWatch(join(dir, name), async (o, since) => { told.push(`${min} ${o ? 'offline' : 'back'} ${since / 60_000}`); return phones(); }, () => t).see(off); }
  return told;
};
test('tells once after ten minutes, and once when it is back', async () => {
  expect(OFFLINE_MS).toBe(600_000);
  expect(await run('a', [[1, false], [5, true], [9, true], [14, true], [15, true], [30, true], [40, false], [41, false], [50, true], [61, true]])).toEqual(['15 offline 5', '40 back 5', '61 offline 50']);
});
test('a short gap, or Ring not saying, is nothing', async () => {
  expect(await run('b', [[1, true], [3, false], [12, true], [20, undefined], [21, true], [21.5, false]])).toEqual([]);
});
test('tries again when it reached no phone', async () => {
  let n = 0;
  expect(await run('c', [[0, true], [10, true], [11, true], [12, true], [20, false], [21, false]], () => (++n === 2 || n === 4 ? 1 : 0))).toEqual(['10 offline 0', '11 offline 0', '20 back 0', '21 back 0']);
});
test('a visit since then means it is back, whatever Ring says, for a day', async () => {
  const told: string[] = []; let t = 0;
  const at = async (min: number, says: boolean, visit = 0) => {
    t = min * 60_000;
    const w = new OfflineWatch(join(dir, 'd'), async (o) => { told.push(`${min} ${o ? 'offline' : 'back'}`); return 1; }, () => t);
    const off = w.really(says, visit * 60_000); await w.see(says, visit * 60_000); return off;
  };
  expect(await at(10, true, 9)).toBe(true);    // the visit was before
  expect(await at(20, true, 9)).toBe(true);
  expect(await at(30, true, 29)).toBe(false);
  expect(await at(31, true)).toBe(false);      // still known after a restart
  expect(told).toEqual(['20 offline', '30 back']);
  const day = SEEN_MS / 60_000;
  expect(await at(29 + day, true, 29)).toBe(true);
  await at(40 + day, true, 29);
  expect(told).toEqual(['20 offline', '30 back', `${40 + day} offline`]);
});
