// The always-on recorder: Ring doorbells → Porch. Run hidden at logon (Scheduled Task "PorchRecorder").
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, paths } from './config.ts';
import { Store } from './store.ts';
import { Pusher, vapidSender } from './push.ts';
import { type Mode, Recorder, eventId } from './pipeline.ts';
import { ringDoorbells } from './ring.ts';
import { serveLive } from './live.ts';
import { serveTestPush } from './testpush.ts';
import { scheduleSummary } from './summary.ts';
import { scheduleSnaps } from './snaps.ts';
import { listener } from './listen.ts';
import type { CameraSource } from './camera.ts';

const log = (m: string) => { const line = `${new Date().toISOString()} ${m}`; console.log(line); try { appendFileSync(paths.log, line + '\n'); } catch {} };

async function main() {
  const cfg = loadConfig();
  const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
  if (!cfg.vapid) throw new Error('no VAPID keys: run npm -w recorder run vapid');
  const pusher = new Pusher(store, vapidSender(cfg.vapid), log);
  const budget = { maxBytes: (cfg.rollingGB ?? 3) * 1e9, keptMaxBytes: (cfg.keptGB ?? 1) * 1e9, maxDays: cfg.maxDays };
  let rolling = 0, checking = false;
  const enforce = async () => {
    if (checking) return;
    checking = true;
    try { const r = await store.enforceBudget(budget); rolling = r.rollingBytes; if (r.deleted) log(`budget: removed ${r.deleted} oldest clip(s)`); }
    catch (e) { log(`budget check failed: ${(e as Error).message}`); }
    finally { checking = false; }
  };
  // A full scan reads every event doc, so it runs every 6 h, or sooner when new clips push the running total past the cap.
  const onSaved = (b: number) => { rolling += b; if (rolling > budget.maxBytes) enforce(); };
  let mode: Mode = 'away';
  store.db.doc('status/mode').onSnapshot((d) => { const m = d.get('mode'); if (m && m !== mode) { mode = m; log(`mode: ${m}`); } }, (e) => log(`mode watch failed: ${e.message}`));
  const rec = new Recorder(store, pusher, { tmpDir: paths.tmp, clipSeconds: cfg.clipSeconds ?? 30, appUrl: cfg.appUrl, log, onSaved, mode: () => mode,
    listen: listener(join(import.meta.dirname, '..', '.models'), log) });
  const { cams } = await ringDoorbells(paths.ringToken, log);
  if (!cams.length) throw new Error('no doorbells on this Ring account (is the Shared User invite accepted?)');
  cams.forEach((c) => { rec.attach(c); log(`watching ${c.name} (${c.id})`); });

  const beat = async (cs: CameraSource[]) => {
    const cameras = await Promise.all(cs.map(async (c) => ({ id: c.id, name: c.name, ...(await c.health().catch(() => ({}))) })));
    await store.heartbeat({ cameras, pid: process.pid, startedAt });
  };
  const startedAt = Date.now();
  const lastBeat = await store.lastHeartbeat().catch(() => null);
  await beat(cams).catch((e) => log(`heartbeat failed: ${e.message}`));   // past this point nothing may throw: a retry would attach twice
  setInterval(() => beat(cams).catch((e) => log(`heartbeat failed: ${e.message}`)), 60_000);
  serveLive(store.db, cams, log);
  serveTestPush(store.db, vapidSender(cfg.vapid), log, cfg.appUrl || '/porch/');
  scheduleSummary(store, pusher, cfg.appUrl ?? '', log);
  scheduleSnaps(store, cams, log);
  // Visits from the last day that never got Ring's analysis (recorder restarted before it arrived).
  const recent = await store.eventsBetween(startedAt - 86_400_000, startedAt).catch(() => []);
  for (const e of recent) {
    const c = cams.find((x) => x.id === e.cameraId);
    if (c && e.description === undefined) rec.enrich(c, eventId(e.at, c.id), e.kind, e.at);
  }
  if (lastBeat) for (const c of cams) await rec.backfill(c, lastBeat, startedAt).catch((e) => log(`backfill failed: ${e.message}`));
  await enforce();
  setInterval(enforce, 6 * 3600_000);
  const stop = async () => { log('stopping: finishing clips'); await rec.idle(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

// Task Scheduler doesn't restart a process that exits with an error code, so startup failures (no internet at logon,
// Ring briefly down) retry here: 1 min, doubling to 30 min.
async function run(delay = 60_000) {
  try { await main(); }
  catch (e) {
    log(`recorder could not start: ${(e as Error).stack ?? e}; retrying in ${delay / 60_000} min`);
    setTimeout(() => run(Math.min(delay * 2, 30 * 60_000)), delay);
  }
}
run();
