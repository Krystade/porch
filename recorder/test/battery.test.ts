import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { BatteryWatch, lowBattery } from '../src/battery.ts';

const dir = mkdtempSync(join(tmpdir(), 'porch-battery-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test('tells at 20 and at 10 percent, once each, and again only after a charge', () => {
  let told: number | null = null; const at: number[] = [];
  for (const v of [60, 21, 20, 19, 22, 20, 10, 9, 3, 34, 15, 80, 18]) { const r = lowBattery(v, told); told = r.told; if (r.tell) at.push(v); }
  expect(at).toEqual([20, 10, 18]);
});
test('an unknown level says nothing and forgets nothing', () => {
  expect([lowBattery(null, 20), lowBattery(undefined, null)]).toEqual([{ told: 20, tell: false }, { told: null, tell: false }]);
});
test('a restart does not repeat it; one that reached no phone is tried again', async () => {
  const f = join(dir, 'b.json'), sent: number[] = []; let phones = 0;
  const w = () => new BatteryWatch(f, async (v) => { sent.push(v); return phones; });
  await w().see(18); await w().see(18);
  phones = 1;
  await w().see(17); await w().see(17);
  expect(sent).toEqual([18, 18, 17]);
});
