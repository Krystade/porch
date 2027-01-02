import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { callTest } from '../src/call-test.ts';

const setup = () => {
  const s = { open: 0, most: 0, calls: 0 };
  const cam = { onEvent: () => {}, liveCall: async () => {
    s.calls++; s.most = Math.max(s.most, ++s.open);
    let on = true; const ends: (() => void)[] = [];
    const stop = () => { if (on) { on = false; s.open--; ends.forEach((f) => f()); } };
    return { onCallEnded: { subscribe: (f: () => void) => ends.push(f) }, requestKeyFrame() {}, stop,
      startTranscoding: async (o: { output: string[] }) => { writeFileSync(o.output.at(-1)!, 'x'); setTimeout(stop, 40); } };
  } };
  const video = (f: (x: unknown[]) => void) => ({ attach: () => { setTimeout(() => f([1]), 5); }, stop() {}, order: { lost: 2 } });
  return { s, cam, video, dir: mkdtempSync(join(tmpdir(), 'porch-call-')) };
};

test('times a call alone and beside a recording, and leaves no call open', async () => {
  const { s, cam, video, dir } = setup(), lines: string[] = [];
  const r = await callTest(cam, { dir, video, log: (m) => lines.push(m), ms: 60, gapMs: 1, leadMs: 10, rounds: 1, stop: () => false });
  expect([r.alone.length, r.together.length, r.during.length]).toEqual([1, 1, 1]);
  expect(r.alone[0]).toMatchObject({ pictures: 1, lost: 2 });
  expect(s).toEqual({ open: 0, most: 2, calls: 5 });
  expect(lines.at(-1)).toBe('call test: done');
});

test('someone at the door ends every call at once', async () => {
  const { s, cam, video, dir } = setup(); let door = false;
  setTimeout(() => { door = true; }, 30);
  const r = await callTest(cam, { dir, video, log: () => {}, ms: 60_000, gapMs: 1, rounds: 3, stop: () => door });
  expect(r.alone).toEqual([]);
  expect(s).toMatchObject({ open: 0, calls: 1 });
});
