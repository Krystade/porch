import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { keepRunning } from '../src/keep-running.ts';

const dir = mkdtempSync(join(tmpdir(), 'porch-keep-')), request = join(dir, 'update');
let k: { stop: () => void } | null = null;
afterEach(() => { k?.stop(); k = null; rmSync(request, { force: true }); });
const keep = (code: string, more = {}) => {
  const said: string[] = [], started: number[] = [];
  k = keepRunning({ log: (m) => said.push(m), request, pollMs: 20, first: 50, max: 100, ...more,
    start: () => { started.push(Date.now()); return spawn(process.execPath, ['-e', code], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }); } });
  return { said, started };
};
it('starts the program again when asked, once it has stopped itself', async () => {
  const { said, started } = keep(`process.on('message', (m) => { if (m === 'update') setTimeout(() => process.exit(0), 200); }); setInterval(() => {}, 1000)`);
  await new Promise((r) => setTimeout(r, 400));
  const at = Date.now(); writeFileSync(request, '');
  await vi.waitFor(() => expect(started.length).toBe(2), 5000);
  expect(started[1] - at).toBeGreaterThan(180);
  expect(existsSync(request)).toBe(false);
  expect(said.join()).toContain('starting again with the new code');
}, 10_000);
it('starts a crashed program again after a pause, and says why it crashed', async () => {
  const { said, started } = keep(`throw new Error('broken on purpose')`);
  await vi.waitFor(() => expect(started.length).toBeGreaterThan(2), 5000);
  expect(said[0]).toMatch(/^stopped \(code 1\)[^]*broken on purpose/);
}, 10_000);
it('stops a program that ignores the request', async () => {
  const { started } = keep(`setInterval(() => {}, 1000)`, { patienceMs: 100 });
  await new Promise((r) => setTimeout(r, 300)); writeFileSync(request, '');
  await vi.waitFor(() => expect(started.length).toBe(2), 5000);
}, 10_000);
