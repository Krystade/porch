// Keeping the always-on recorder alive and diagnosable: one instance per PC, a log that rotates and stays readable,
// crash handlers that log instead of dying, startup retries with backoff, and an atomic save for the Ring token.
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync,
  writeSync, appendFileSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import type { EventEmitter } from 'node:events';
import { isFfmpegNoise } from './ffmpeg.ts';

export type Log = (m: string) => void;

/** Appends timestamped lines to `file`. Drops ffmpeg progress chatter and stray carriage returns; past `maxBytes` the
 * file rotates to .1, .2 … keeping `keep` old copies. Never throws (a full disk must not take the recorder down). */
export function fileLog(file: string, o: { maxBytes?: number; keep?: number; echo?: boolean; now?: () => Date } = {}): Log {
  const maxBytes = o.maxBytes ?? 10e6, keep = o.keep ?? 3;
  let size = -1;
  return (m) => {
    const lines = String(m).split(/\r\n|\r|\n/).filter((l) => l.trim() && !isFfmpegNoise(l));
    if (!lines.length) return;
    const out = `${(o.now?.() ?? new Date()).toISOString()} ${lines.join('\n')}\n`;
    if (o.echo ?? true) process.stdout.write(out);
    try {
      if (size < 0) size = existsSync(file) ? statSync(file).size : 0;
      if (size > 0 && size + out.length > maxBytes) { rotate(file, keep); size = 0; }
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, out);
      size += Buffer.byteLength(out);
    } catch { /* nowhere left to report it */ }
  };
}

export function rotate(file: string, keep: number) {
  rmSync(`${file}.${keep}`, { force: true });
  for (let i = keep - 1; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
  if (existsSync(file)) renameSync(file, `${file}.1`);
}

/** For errors that repeat every few seconds while something is down: the first one logs at once, then at most one line
 * per `everyMs` per key, saying how many were held back. Returns whether it logged. */
export function rateLimited(log: Log, everyMs = 10 * 60_000, now = Date.now) {
  const seen = new Map<string, { at: number; held: number }>();
  return (key: string, m: string): boolean => {
    const t = now(), s = seen.get(key);
    if (s && t - s.at < everyMs) { s.held++; return false; }
    log(s?.held ? `${m} (and ${s.held} more like it in the last ${Math.max(1, Math.round((t - s.at) / 60_000))} min)` : m);
    seen.set(key, { at: t, held: 0 });
    return true;
  };
}

/** Holds a named pipe (a socket off Windows) for the life of this process, so a second recorder can't start alongside it
 * and rotate the same Ring token or answer the same live request. The OS frees it when the process dies, so a crash or a
 * power cut never leaves a stale lock. Resolves null when another process holds it. */
export function singleInstance(name = 'porch-recorder'): Promise<{ release(): Promise<void> } | null> {
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`);
  const listen = () => new Promise<net.Server | null>((resolve, reject) => {
    const server = net.createServer((s) => s.end());
    server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' ? resolve(null) : reject(e)));
    server.listen(path, () => resolve(server));
  });
  const held = (s: net.Server) => { s.unref(); return { release: () => new Promise<void>((r) => s.close(() => r())) }; };
  return listen().then(async (s) => {
    if (s) return held(s);
    if (process.platform === 'win32') return null;
    // A Unix socket file outlives a crashed owner: if nothing answers on it, it's stale.
    const alive = await new Promise<boolean>((r) => { const c = net.connect(path, () => { c.end(); r(true); }); c.once('error', () => r(false)); });
    if (alive) return null;
    try { unlinkSync(path); } catch { /* raced */ }
    const again = await listen();
    return again ? held(again) : null;
  });
}

/** Logs uncaught errors and unhandled rejections instead of dying: one failed Firestore write or Ring call must not stop
 * the door from being watched. Only a burst of uncaught errors (a crash loop, `burst` within `windowMs`) exits, non-zero,
 * so the task's every-5-minute trigger starts a fresh process. */
export function guardProcess(log: Log, o: { proc?: EventEmitter; exit?: (code: number) => void; burst?: number; windowMs?: number; now?: () => number } = {}) {
  const proc = o.proc ?? process, exit = o.exit ?? ((c: number) => process.exit(c)), now = o.now ?? Date.now;
  const burst = o.burst ?? 10, windowMs = o.windowMs ?? 10 * 60_000;
  const limited = rateLimited(log, 10 * 60_000, now);
  const text = (e: unknown) => (e instanceof Error ? e.stack ?? e.message : String(e));
  const recent: number[] = [];
  proc.on('unhandledRejection', (e: unknown) => { limited(`rej:${String((e as Error)?.message ?? e).slice(0, 120)}`, `unhandled rejection (still running): ${text(e)}`); });
  proc.on('uncaughtException', (e: unknown) => {
    const t = now();
    recent.push(t);
    while (recent.length && t - recent[0] > windowMs) recent.shift();
    if (recent.length >= burst) {
      log(`uncaught error, ${recent.length} in ${Math.round(windowMs / 60_000)} min: exiting so the task starts a fresh recorder: ${text(e)}`);
      exit(1);
      return;
    }
    limited(`exc:${String((e as Error)?.message ?? e).slice(0, 120)}`, `uncaught error (still running): ${text(e)}`);
  });
}

export const minutes = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Runs `start` until it succeeds, waiting `first` ms then doubling up to `max`. `start` must leave nothing running when
 * it throws, so a retry can't attach anything twice. The same error again logs one line instead of the whole stack. */
export async function startWithRetry(start: () => Promise<void>, log: Log, o: { first?: number; max?: number; wait?: (ms: number) => Promise<void>; onFail?: (e: unknown) => void } = {}) {
  let delay = o.first ?? 60_000, last = '';
  for (;;) {
    try { await start(); return; }
    catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      log(msg === last ? `recorder still can't start: ${msg}; retrying in ${minutes(delay)}`
        : `recorder could not start: ${(e as Error)?.stack ?? msg}; retrying in ${minutes(delay)}`);
      last = msg;
      try { o.onFail?.(e); } catch { /* reporting is best-effort */ }
      await (o.wait ?? sleep)(delay);
      delay = Math.min(delay * 2, o.max ?? 10 * 60_000);
    }
  }
}

/** Runs what comes after Ring connects. That runs once per process (a retry would attach listeners twice), so a step that
 * throws can't be retried in place, and carrying on would leave a recorder that the app shows as on but that never reads
 * Ring's event list. Instead it logs why, says so in status/recorder (`report`), finishes any clip (`finish`) and exits
 * non-zero: the OS frees the single-instance lock and the task's 5-minute trigger starts a fresh process. */
export async function setupOrExit(setup: () => Promise<void>, log: Log, o: { report?: (e: unknown) => Promise<unknown>; finish?: () => Promise<unknown>; exit?: (code: number) => void } = {}) {
  try { await setup(); }
  catch (e) {
    log(`setup failed, exiting so the task starts a fresh recorder: ${(e as Error)?.stack ?? e}`);
    await Promise.allSettled([Promise.resolve().then(() => o.report?.(e)), Promise.resolve().then(() => o.finish?.())]);
    (o.exit ?? ((c: number) => process.exit(c)))(1);
  }
}

/** A step the door can be watched without (Live, the evening summary, snaps, storage trimming): a failure is logged and
 * setup carries on, rather than costing visit detection. Says whether the step worked. */
export async function optional(what: string, step: () => unknown, log: Log): Promise<boolean> {
  try { await step(); return true; }
  catch (e) { log(`${what} failed (the door is still watched): ${(e as Error)?.stack ?? e}`); return false; }
}

/** A start-up that fails or hangs half way must end the process, so its keeper starts it again: guardProcess alone would
 * keep it alive doing nothing. Returns what to call once everything is up. */
export function startOrExit(log: Log, o: { ms?: number; proc?: EventEmitter; exit?: (code: number) => void } = {}): () => void {
  const proc = o.proc ?? process, exit = o.exit ?? ((c: number) => process.exit(c));
  const end = (why: string) => { log(`start-up ${why}, exiting to start again`); exit(1); };
  const failed = (e: unknown) => end(`failed (${(e as Error)?.message ?? e})`);
  const timer = setTimeout(() => end('took too long'), o.ms ?? 3 * 60_000);
  proc.on('uncaughtException', failed);
  return () => { clearTimeout(timer); proc.off('uncaughtException', failed); };
}

/** Retries a write that failed for a passing reason (network blip, Firestore busy). `stop` says which errors are final. */
export async function retry<T>(f: () => Promise<T>, o: { delays?: number[]; stop?: (e: unknown) => boolean; wait?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const delays = o.delays ?? [1000, 4000, 15_000];
  for (let i = 0; ; i++) {
    try { return await f(); }
    catch (e) {
      if (i >= delays.length || o.stop?.(e)) throw e;
      await (o.wait ?? sleep)(delays[i]);
    }
  }
}

/** Saves through a temp file and a rename, so a power cut leaves the old file or the new one, never half of one. The
 * copy it replaces is kept as `.bak`. */
export function writeAtomic(file: string, data: string) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, 'w');
  try { writeSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
  if (existsSync(file) && statSync(file).size > 0) copyFileSync(file, `${file}.bak`);
  renameSync(tmp, file);
}

/** The saved value, or the `.bak` copy when the main file is missing or empty. */
export function readSaved(file: string): { value: string; from: 'file' | 'backup' } | null {
  const read = (f: string) => { try { return existsSync(f) ? readFileSync(f, 'utf8').trim() : ''; } catch { return ''; } };
  const main = read(file);
  if (main) return { value: main, from: 'file' };
  const bak = read(`${file}.bak`);
  return bak ? { value: bak, from: 'backup' } : null;
}
