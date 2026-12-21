// Keeping the recorder alive: log, single instance, crash handlers, startup retry, atomic token save. No emulators.
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { fileLog, guardProcess, optional, rateLimited, readSaved, retry, setupOrExit, singleInstance, startWithRetry, writeAtomic } from '../src/ops.ts';

const dir = mkdtempSync(join(tmpdir(), 'porch-ops-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const uniq = () => `porch-test-${process.pid}-${Math.random().toString(36).slice(2)}`;

describe('recorder.log', () => {
  it('keeps ffmpeg progress, RTP chatter and carriage returns out', () => {
    const f = join(dir, 'a.log');
    const log = fileLog(f, { echo: false, now: () => new Date(0) });
    log('ring: frame=  120 fps= 30 q=-1.0 size=    1024kB time=00:00:04.10 bitrate=2046.0kbits/s speed=1.01x\r');
    log('[rtp @ 000001] RTP: missed 3 packets');
    log('[rtp @ 000001] max delay reached. need to consume packet');
    log('    Last message repeated 4 times');
    log('ring on Front Door: event 1 via history\r\nframe=   12 fps=10\r');
    expect(readFileSync(f, 'utf8')).toBe('1970-01-01T00:00:00.000Z ring on Front Door: event 1 via history\n');
  });
  it('rotates past the size limit, keeping 3 old files', () => {
    const f = join(dir, 'r.log');
    const log = fileLog(f, { echo: false, maxBytes: 200 });
    for (let i = 0; i < 40; i++) log(`line ${i} ${'x'.repeat(40)}`);
    const files = readdirSync(dir).filter((n) => n.startsWith('r.log')).sort();
    expect(files).toEqual(['r.log', 'r.log.1', 'r.log.2', 'r.log.3']);
    expect(readFileSync(f, 'utf8').length).toBeLessThanOrEqual(200);
    expect(readFileSync(f, 'utf8')).toContain('line 39');
  });
  it('a repeating error logs once, then once per window with a count', () => {
    const got: string[] = [];
    let t = 0;
    const say = rateLimited((m) => got.push(m), 60_000, () => t);
    for (let i = 0; i < 5; i++) { say('k', 'Ring event history failed'); t += 10_000; }
    t = 61_000;
    say('k', 'Ring event history failed');
    say('other', 'something else');
    expect(got).toEqual(['Ring event history failed', 'Ring event history failed (and 4 more like it in the last 1 min)', 'something else']);
  });
});

describe('single instance', () => {
  it('a second recorder cannot take the lock until the first lets go', async () => {
    const name = uniq();
    const a = await singleInstance(name);
    expect(a).not.toBeNull();
    expect(await singleInstance(name)).toBeNull();
    await a!.release();
    const c = await singleInstance(name);
    expect(c).not.toBeNull();
    await c!.release();
  });
  it('holds across processes, and frees itself when the holder exits', async () => {
    const name = uniq();
    const script = join(dir, 'lock-child.mts');
    writeFileSync(script, `import { singleInstance } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', 'src', 'ops.ts')).href)};
      const l = await singleInstance(${JSON.stringify(name)}); console.log(l ? 'got' : 'held'); process.exit(0);`);
    const child = () => spawnSync(process.execPath, ['--import', 'tsx', script], { encoding: 'utf8', cwd: join(import.meta.dirname, '..'), timeout: 30_000 }).stdout.trim();
    const mine = await singleInstance(name);
    expect(child()).toBe('held');
    await mine!.release();
    expect(child()).toBe('got');
    expect(child()).toBe('got');   // the child exited holding it: nothing stale left behind
  }, 60_000);
  it('the recorder itself exits at once, saying why, while another one runs (before any config, Firestore or Ring)', async () => {
    const name = uniq(), secrets = mkdtempSync(join(dir, 'secrets-'));
    const other = await singleInstance(name);
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], { encoding: 'utf8', cwd: join(import.meta.dirname, '..'), timeout: 30_000,
      env: { ...process.env, PORCH_LOCK: name, PORCH_SECRETS: secrets } });
    await other!.release();
    expect(r.status).toBe(0);
    expect(readFileSync(join(secrets, 'recorder.log'), 'utf8')).toMatch(/another Porch recorder is already running on this PC; this one is exiting\n$/);
  }, 60_000);
});

describe('crash handlers', () => {
  it('a rejected promise in a timer (a Firestore blip mid-visit) is logged and the process keeps running', () => {
    const script = join(dir, 'crash-child.mts');
    const logFile = join(dir, 'crash.log');
    writeFileSync(script, `import { fileLog, guardProcess } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', 'src', 'ops.ts')).href)};
      guardProcess(fileLog(${JSON.stringify(logFile)}, { echo: false }));
      setTimeout(async () => { throw new Error('14 UNAVAILABLE: firestore down'); }, 10);
      setTimeout(() => { throw new Error('token save failed'); }, 20);
      setTimeout(() => { console.log('still alive'); }, 200);`);
    const r = spawnSync(process.execPath, ['--import', 'tsx', script], { encoding: 'utf8', cwd: join(import.meta.dirname, '..'), timeout: 30_000 });
    expect(r.stdout).toContain('still alive');
    expect(r.status).toBe(0);
    const logged = readFileSync(logFile, 'utf8');
    expect(logged).toMatch(/unhandled rejection \(still running\): Error: 14 UNAVAILABLE: firestore down/);
    expect(logged).toMatch(/uncaught error \(still running\): Error: token save failed/);
  }, 60_000);
  it('only a burst of uncaught errors exits, non-zero, so the task starts a fresh process', () => {
    const proc = new EventEmitter(), got: string[] = [], exits: number[] = [];
    let t = 0;
    guardProcess((m) => got.push(m), { proc, exit: (c) => exits.push(c), burst: 3, windowMs: 60_000, now: () => t });
    proc.emit('unhandledRejection', new Error('a'));
    proc.emit('uncaughtException', new Error('b'));
    t = 120_000;   // outside the window: the count starts again
    proc.emit('uncaughtException', new Error('c'));
    proc.emit('uncaughtException', new Error('d'));
    expect(exits).toEqual([]);
    proc.emit('uncaughtException', new Error('e'));
    expect(exits).toEqual([1]);
    expect(got.at(-1)).toMatch(/3 in 1 min: exiting/);
  });
});

describe('startup retry', () => {
  it('waits 1 min, doubling to the cap; a repeated error logs one line, not the stack again', async () => {
    const waits: number[] = [], got: string[] = [], failed: unknown[] = [];
    let n = 0;
    await startWithRetry(async () => { if (++n < 5) throw new Error(n === 1 ? 'no internet' : 'Ring sign-in needed'); }, (m) => got.push(m),
      { first: 60_000, max: 180_000, wait: async (ms) => { waits.push(ms); }, onFail: (e) => failed.push(e) });
    expect(n).toBe(5);
    expect(waits).toEqual([60_000, 120_000, 180_000, 180_000]);
    expect(failed).toHaveLength(4);
    expect(got[0]).toMatch(/^recorder could not start: Error: no internet\n\s+at /);
    expect(got[1]).toMatch(/^recorder could not start: Error: Ring sign-in needed/);
    expect(got[2]).toBe("recorder still can't start: Ring sign-in needed; retrying in 3 min");
  });
  it('retry: a passing failure is retried; a final one (stop) is not', async () => {
    let n = 0;
    expect(await retry(async () => { if (++n < 3) throw new Error('UNAVAILABLE'); return 'ok'; }, { wait: async () => {} })).toBe('ok');
    let m = 0;
    await expect(retry(async () => { m++; throw Object.assign(new Error('exists'), { code: 6 }); }, { wait: async () => {}, stop: (e) => (e as { code: number }).code === 6 }))
      .rejects.toThrow('exists');
    expect(m).toBe(1);
  });
});

describe('setup after Ring connects', () => {
  it('a step that throws is not left half-up: it is logged and reported, clips are finished, and the process exits 1', async () => {
    const got: string[] = [], order: string[] = [];
    await setupOrExit(async () => { throw new Error('EPERM: mkdir clips'); }, (m) => got.push(m), {
      report: async (e) => { order.push(`report:${(e as Error).message}`); },
      finish: async () => { order.push('finish'); },
      exit: (c) => order.push(`exit:${c}`),
    });
    expect(got[0]).toMatch(/^setup failed, exiting so the task starts a fresh recorder: Error: EPERM: mkdir clips/);
    expect(order.at(-1)).toBe('exit:1');
    expect(order.slice(0, 2).sort()).toEqual(['finish', 'report:EPERM: mkdir clips']);
  });
  it('still exits when reporting fails too (no network), and never exits after a setup that worked', async () => {
    const exits: number[] = [];
    await setupOrExit(async () => { throw new Error('x'); }, () => {}, { report: async () => { throw new Error('offline'); }, exit: (c) => exits.push(c) });
    await setupOrExit(async () => {}, () => {}, { exit: (c) => exits.push(c) });
    expect(exits).toEqual([1]);
  });
  it('an optional step (Live, summary, snaps) that throws is logged and setup carries on', async () => {
    const got: string[] = [];
    expect(await optional('live view', () => { throw new Error('listener'); }, (m) => got.push(m))).toBe(false);
    expect(await optional('hourly snaps', async () => {}, (m) => got.push(m))).toBe(true);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^live view failed \(the door is still watched\): Error: listener/);
  });
});

describe('Ring token file', () => {
  it('is replaced whole (temp file + rename), with the previous copy kept as .bak', () => {
    const f = join(dir, 'tok', 'ring-token.txt');
    writeAtomic(f, 'first');
    writeAtomic(f, 'second');
    expect(readFileSync(f, 'utf8')).toBe('second');
    expect(readFileSync(`${f}.bak`, 'utf8')).toBe('first');
    expect(existsSync(`${f}.tmp`)).toBe(false);
  });
  it('an empty or missing token file falls back to the backup', () => {
    const f = join(dir, 'tok2', 'ring-token.txt');
    expect(readSaved(f)).toBeNull();
    writeAtomic(f, 'good');
    writeAtomic(f, 'newer');
    writeFileSync(f, '');   // what a power cut mid-write used to leave
    expect(readSaved(f)).toEqual({ value: 'good', from: 'backup' });
    writeFileSync(f, ' newest \n');
    expect(readSaved(f)).toEqual({ value: 'newest', from: 'file' });
  });
});
