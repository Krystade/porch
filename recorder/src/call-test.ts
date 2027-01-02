// Does recording slow the door unlock? Both need a video call to the same doorbell at the same moment. This times the
// unlock's kind of call alone, then with a recording starting with it, then with one already running.
//   create .secrets/call-test   the running recorder does it once (its own Ring sign-in) and writes the results to its log
import { existsSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LiveVideo } from './live-video.ts';
import type { Log } from './ops.ts';

export interface TestCamera { liveCall(): Promise<any>; onEvent(cb: () => void): void }
export interface Look { /** ms until the first picture; null when none came. */ first: number | null; pictures: number; lost: number }
export interface CallTest { ms?: number; gapMs?: number; rounds?: number; leadMs?: number; dir: string; log: Log;
  /** True once someone may be at the door: everything is hung up at once. */
  stop: () => boolean;
  video?: (onFrames: (f: unknown[]) => void, log: Log) => { attach(call: any): void; stop(): void; order: { lost: number } } }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const until = async (ms: number, over: () => boolean) => { const end = Date.now() + ms; while (Date.now() < end && !over()) await sleep(Math.min(100, ms)); };

/** One call the way the door watcher makes it. */
export async function look(cam: TestCamera, o: CallTest): Promise<Look> {
  const began = Date.now();
  let first: number | null = null, pictures = 0, call: any, ask: NodeJS.Timeout | undefined, ended = false;
  const video = (o.video ?? ((f, l) => new LiveVideo(f, l)))((f) => { first ??= Date.now() - began; clearInterval(ask); pictures += f.length; }, o.log);
  try {
    call = await cam.liveCall();
    call.onCallEnded.subscribe(() => { ended = true; });
    video.attach(call);
    if (first === null) ask = setInterval(() => call.requestKeyFrame(), 500);
    await until((o.ms ?? 10_000) - (Date.now() - began), () => ended || o.stop());
    return { first, pictures, lost: video.order.lost };
  } finally { clearInterval(ask); try { call?.stop(); } catch { /* already over */ } video.stop(); }
}

/** One recording the way the recorder makes it, but one that can be hung up. Returns the file's size. */
async function record(cam: TestCamera, file: string, seconds: number, o: CallTest): Promise<number> {
  const call = await cam.liveCall();
  let ended = false;
  call.onCallEnded.subscribe(() => { ended = true; });
  try {
    await call.startTranscoding({ output: ['-t', String(seconds), file] });
    await until((seconds + 10) * 1000, () => ended || o.stop());
  } finally { call.stop(); }
  await sleep(500);   // ffmpeg finishes the file after the call
  return existsSync(file) ? statSync(file).size : 0;
}

const said = (l: Look) => `first picture ${l.first === null ? 'never' : `${(l.first / 1000).toFixed(1)} s`}, ${l.pictures} pictures, ${l.lost} lost`;
export async function callTest(cam: TestCamera, o: CallTest) {
  const out: Record<'alone' | 'together' | 'during', Look[]> = { alone: [], together: [], during: [] };
  const ms = o.ms ?? 10_000, lead = o.leadMs ?? 4_000;
  for (let n = 0; n < (o.rounds ?? 3); n++) for (const how of ['alone', 'together', 'during'] as const) {
    if (o.stop()) { o.log('call test: stopped, someone may be at the door'); return out; }
    const file = join(o.dir, `call-test-${n}-${how}.mp4`);
    rmSync(file, { force: true });
    const before = how === 'during' ? lead : 0;
    const rec = how === 'alone' ? null : record(cam, file, Math.ceil((ms + before) / 1000), o).catch((e) => `failed: ${(e as Error).message}`);
    if (before) await until(before, o.stop);
    const l = await look(cam, o).catch((e) => { o.log(`call test: ${(e as Error).message}`); return { first: null, pictures: 0, lost: 0 }; });
    const size = await rec;
    if (!o.stop()) { out[how].push(l); o.log(`call test ${how}: ${said(l)}${size === null ? '' : `; recording ${typeof size === 'number' ? `${(size / 1e6).toFixed(1)} MB` : size}`}`); }
    await until(o.gapMs ?? 8_000, o.stop);
  }
  o.log('call test: done');
  return out;
}

/** Runs the test when its file appears, never while a visit is being saved. */
export function serveCallTest(cam: TestCamera, o: { request: string; dir: string; log: Log; busy: () => boolean; atDoor: () => boolean }) {
  let running = false, seen = false;
  cam.onEvent(() => { seen = true; });
  const t = setInterval(() => {
    if (running || !existsSync(o.request) || o.busy() || o.atDoor()) return;
    rmSync(o.request, { force: true });
    running = true; seen = false;
    o.log('call test: starting');
    void callTest(cam, { dir: o.dir, log: o.log, stop: () => seen || o.atDoor() }).catch((e) => o.log(`call test failed: ${(e as Error).message}`)).finally(() => { running = false; });
  }, 2000);
  return { stop: () => clearInterval(t), get running() { return running; } };
}
