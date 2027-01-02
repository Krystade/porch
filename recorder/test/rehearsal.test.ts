import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { CameraSource } from '../src/camera.ts';
import { Recorder } from '../src/pipeline.ts';
import { readLook, takeRehearsal } from '../src/rehearsal.ts';

test('the count runs out by itself', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'porch-reh-')), 'n');
  expect(takeRehearsal(f)).toBe(false);
  writeFileSync(f, '2\n');
  expect([takeRehearsal(f), takeRehearsal(f), takeRehearsal(f)]).toEqual([true, true, false]);
  expect(existsSync(f)).toBe(false);
});

test('reads length, freezes, damage and sound from what ffmpeg says', () => {
  const r = readLook('[Parsed_showinfo_1 @ 1] n: 0 pts: 0 pts_time:0 x\n[h264 @ 1] error while decoding MB 0 7\n[Parsed_showinfo_1 @ 1] n: 1 pts: 1 pts_time:0.5 x\n[Parsed_showinfo_1 @ 1] n: 2 pts: 2 pts_time:3 x\n[Parsed_volumedetect_0 @ 1] mean_volume: -31.2 dB');
  expect(r).toEqual({ seconds: 3, gap: 2.5, bad: 1, sound: -31.2 });
  expect(readLook('').sound).toBe(null);
});

const own = (busy: () => boolean, doorClips?: string) => {
  const calls: number[] = []; let hungUp = 0;
  const cam = { record: async (_f: string, _s: number, stop: () => boolean) => { calls.push(Date.now()); for (let i = 0; i < 20; i++) { if (stop()) { hungUp++; return; } await new Promise((r) => setTimeout(r, 10)); } } } as unknown as CameraSource;
  const rec = new Recorder({} as never, {} as never, { tmpDir: mkdtempSync(join(tmpdir(), 'porch-reh-')), doorBusy: busy, doorFirstMs: 20, doorClips, doorClipMs: 100 });
  const at = Date.now(), file = join(mkdtempSync(join(tmpdir(), 'porch-reh-')), 'x.mp4');
  return { at, calls, file, hung: () => hungUp, done: (rec as unknown as { ownRecording(c: CameraSource, at: number, f: string): Promise<string> }).ownRecording(cam, at, file) };
};
test('a recording waits while the door unlock has the video', async () => {
  let busy = false;
  setTimeout(() => { busy = true; }, 5); setTimeout(() => { busy = false; }, 120);
  const o = own(() => busy);
  expect(await o.done).not.toMatch(/gave way/);
  expect(o.calls).toHaveLength(1);
  expect(o.calls[0] - o.at).toBeGreaterThanOrEqual(110);
});
test('a recording hangs up when the door unlock starts', async () => {
  let busy = false; setTimeout(() => { busy = true; }, 60); setTimeout(() => { busy = false; }, 150);
  const o = own(() => busy);
  expect(await o.done).toMatch(/gave way to the door unlock/);
  expect(o.hung()).toBe(1);
});
test("an unlock visit gets the door watcher's own video, and it is taken only once", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'porch-door-'));
  let busy = true;
  setTimeout(() => { writeFileSync(join(dir, `${Date.now()}.mp4`), 'the arrival'); busy = false; }, 100);
  const o = own(() => busy, dir);
  expect(await o.done).toBe('saved by the door unlock');
  expect(o.calls).toHaveLength(0);
  expect(readFileSync(o.file, 'utf8')).toBe('the arrival');
  expect(readdirSync(dir)).toEqual([]);
});
