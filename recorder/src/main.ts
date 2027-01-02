// The always-on recorder: Ring doorbells → Porch. The Scheduled Task "PorchRecorder" (install-task.ps1) keeps it running,
// hidden, from startup, signed in or not (recorder-keep.ts). New code: npm -w recorder run recorder-update
import { BatteryWatch } from './battery.ts';
import { OfflineWatch } from './doorbell-offline.ts';
import { join } from 'node:path';
import { loadConfig, paths, type Config } from './config.ts';
import { Store } from './store.ts';
import { Pusher, vapidSender } from './push.ts';
import { type Mode, Recorder, eventId } from './pipeline.ts';
import { RingLink, friendlyRingError, ringDoorbells, type RingSetup } from './ring.ts';
import { serveLive } from './live.ts';
import { serveTestPush } from './testpush.ts';
import { scheduleSummary } from './summary.ts';
import { scheduleSnaps } from './snaps.ts';
import { listener } from './listen.ts';
import { existsSync, readFileSync } from 'node:fs';
import { FieldPath } from 'firebase-admin/firestore';
import { keepListening } from './listening.ts';
import { nearDoor } from './near-door.ts';
import { serveCallTest } from './call-test.ts';
import { takeRehearsal } from './rehearsal.ts';
import { heedKeeper } from './keep-running.ts';
import { fileLog, guardProcess, optional, rateLimited, setupOrExit, singleInstance, startWithRetry } from './ops.ts';

const log = fileLog(paths.log);
guardProcess(log);

let stop: (() => Promise<void>) | null = null;
let stopping = false;
let busy = () => false;
// recorder-keep.ts asks for a stop when there is new code; never in the middle of a clip.
heedKeeper(() => !busy());
// Windows never sends SIGTERM; SIGBREAK and SIGHUP (console closed) are best-effort. A power cut or `shutdown /t 0`
// skips them all, which is why each start also closes the clips the last run left unfinished.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    log(`stopping (${sig}): finishing clips`);
    void (stop ?? (async () => {}))().finally(() => process.exit(0));
  });
}

/** Connects to Ring, then starts everything. A failure before Ring connects leaves nothing running, so it can retry. */
async function start(store: Store, cfg: Config) {
  if (!cfg.vapid) throw new Error('no VAPID keys: run npm -w recorder run vapid');
  const ring = await ringDoorbells(paths.ringToken, log, new RingLink(log));
  if (!ring.cams.length) { ring.api.disconnect(); throw new Error('no doorbells on this Ring account (is the Shared User invite accepted?)'); }
  // From here on everything runs once per process (a retry would attach listeners twice), so a failure exits instead and
  // the task starts a fresh process: never a recorder that looks on but never reads Ring's event list.
  await setupOrExit(() => run(store, cfg, ring), log, {
    report: () => store.reportProblem({ ringOk: false, lastError: 'Recorder setup failed; restarting', lastErrorAt: Date.now() }),
    finish: () => (stop ?? (async () => {}))(),
  });
}

async function run(store: Store, cfg: Config, { cams, link, watch }: RingSetup) {
  const startedAt = Date.now();
  const pusher = new Pusher(store, vapidSender(cfg.vapid!), log);
  const budget = { maxBytes: (cfg.rollingGB ?? 3) * 1e9, keptMaxBytes: (cfg.keptGB ?? 1) * 1e9, maxDays: cfg.maxDays };
  let rolling = 0, checking = false;
  const enforce = async () => {
    if (checking) return;
    checking = true;
    try { const r = await store.enforceBudget(budget); rolling = r.rollingBytes; if (r.deleted) log(`budget: removed ${r.deleted} oldest clip(s)`); }
    catch (e) { log(`budget check failed: ${(e as Error).message}`); }
    finally { checking = false; }
  };
  // A full scan reads every event doc, so it runs every 6 h, or sooner when new clips push the running total past the
  // cap (it then trims to 90%, so the next clip doesn't set off another).
  const onSaved = (b: number) => { rolling += b; if (rolling > budget.maxBytes) enforce(); };
  let mode: Mode = 'away';
  const watchMode = () => store.db.doc('status/mode').onSnapshot((d) => { const m = d.get('mode'); if (m && m !== mode) { mode = m; log(`mode: ${m}`); } },
    (e) => { log(`mode watch failed: ${e.message}; retrying in 1 min`); setTimeout(watchMode, 60_000); });
  watchMode();
  let atDoor = false;
  const shut: Float32Array[] = existsSync(paths.shutViews) ? JSON.parse(readFileSync(paths.shutViews, 'utf8')).map((v: number[]) => Float32Array.from(v)) : [];
  const rec = new Recorder(store, pusher, { tmpDir: paths.tmp, clipSeconds: cfg.clipSeconds ?? 30, appUrl: cfg.appUrl, log, onSaved, mode: () => mode, nearDoor: (clip) => nearDoor(clip, shut), doorBusy: () => atDoor, doorClips: paths.doorClips, rehearse: () => takeRehearsal(paths.rehearse),
    listen: listener(join(import.meta.dirname, '..', '.models'), log) });
  busy = () => rec.busy;
  // What the door watcher sees on the live video, long before the clip is there.
  const watchNear = () => store.db.doc('status/near').onSnapshot((d) => { if (typeof d.get('reach') === 'number') rec.sawNear({ reach: d.get('reach'), seen: d.get('seen'), who: d.get('who'), arriving: d.get('arriving') === true }); },
    (e) => { log(`near watch failed: ${e.message}; retrying in 1 min`); setTimeout(watchNear, 60_000); });
  watchNear();
  // An unlock is the one alert of that arrival. `doing` and `relocks`: the door watcher needs the video.
  keepListening(store.db.collection('status').where(FieldPath.documentId(), '==', 'door'), (s) => { const at = s.docs[0]?.get('last')?.at; if (typeof at === 'number') rec.unlocked(at); atDoor = s.docs[0]?.get('doing') != null || s.docs[0]?.get('relocks') === true; }, { log, what: 'unlocks' });
  const calls = serveCallTest(cams[0], { request: paths.callTest, dir: paths.tmp, log, busy: () => rec.busy, atDoor: () => atDoor });
  busy = () => rec.busy || calls.running;
  stop = () => Promise.race([rec.idle(), new Promise<void>((r) => setTimeout(r, 20_000))]);

  const lastBeat = await store.lastHeartbeat().catch(() => null);
  await rec.sweepStuck(cams, startedAt).catch((e) => log(`closing unfinished clips failed: ${(e as Error).message}`));
  cams.forEach((c) => { rec.attach(c); log(`watching ${c.name} (${c.id})`); });

  // The heartbeat is the app's "Recorder on". It also says whether Ring answers and Live works (see RecorderStatus).
  const live = { ok: true, failedAt: null as number | null };
  const beatFailed = rateLimited(log);
  const doorbellBattery = new BatteryWatch(paths.doorbellBattery, (v) => pusher.notify({ kind: 'battery', title: `Doorbell battery at ${v}%`, body: 'Charge it, or rings, clips and the door unlock stop.', url: cfg.appUrl ?? '/porch/', tag: 'doorbell-battery' }));
  const noteNetwork = () => { for (const c of cams) void c.network().then((n) => log(`${c.name}: ${n}`), (e) => log(`${c.name}: network not read: ${(e as Error).message}`)); };
  const doorbellOffline = new OfflineWatch(paths.doorbellOffline, (off, since) => {
    noteNetwork();
    const t = new Date(since).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return pusher.notify({ kind: 'battery', title: off ? 'The doorbell is offline' : 'The doorbell is back online', body: off ? `Since about ${t}. No rings, clips or face unlock until it's back on the Wi-Fi.` : `It was gone since about ${t}.`, url: cfg.appUrl ?? '/porch/', tag: 'doorbell-offline' });
  });
  noteNetwork();
  const beat = async () => {
    const cameras = await Promise.all(cams.map(async (c) => ({ id: c.id, name: c.name, ...(await c.health().catch(() => ({}))) })));
    void doorbellBattery.see((cameras[0] as { battery?: number | null } | undefined)?.battery).catch((e) => log(`doorbell battery: ${(e as Error).message}`));
    void doorbellOffline.see((cameras[0] as { offline?: boolean } | undefined)?.offline).catch((e) => log(`doorbell offline: ${(e as Error).message}`));
    await store.heartbeat({ cameras, pid: process.pid, startedAt, ...link.status(live) });
  };
  const heartbeat = () => beat().catch((e) => { beatFailed('beat', `heartbeat failed: ${(e as Error).message}`); });
  await heartbeat();
  setInterval(heartbeat, 60_000);
  // live.ts reports a dead offer listener only through this log line; Live can't connect again until a restart.
  const liveFailed = () => { live.ok = false; live.failedAt = Date.now(); void heartbeat(); };
  if (!await optional('live view', () => serveLive(store.db, cams, (m) => { if (/^live listener failed/.test(m)) liveFailed(); log(m); }), log)) liveFailed();
  await optional('test alerts', () => serveTestPush(store.db, vapidSender(cfg.vapid!), log, cfg.appUrl || '/porch/'), log);
  await optional('evening summary', () => scheduleSummary(store, pusher, cfg.appUrl ?? '', log), log);
  await optional('hourly snaps', () => scheduleSnaps(store, cams, log), log);
  // Visits from the last day that never got Ring's analysis (recorder restarted before it arrived).
  const recent = await store.eventsBetween(startedAt - 86_400_000, startedAt).catch(() => []);
  for (const e of recent) {
    const c = cams.find((x) => x.id === e.cameraId);
    if (c && e.description === undefined) rec.enrich(c, eventId(e.at, c.id), e.kind, e.at);
  }
  if (lastBeat) for (const c of cams) await rec.backfill(c, lastBeat, startedAt).catch((e) => log(`backfill failed: ${(e as Error).message}`));
  // From here Ring's event list is read every few seconds: whatever it lists since this start, or since the last read
  // that worked, is reported, so a Ring or internet outage of any length loses no visits.
  watch(startedAt);
  await enforce();
  setInterval(enforce, 6 * 3600_000);
  await optional('kept-clip cap', () => store.watchKept(budget.keptMaxBytes, log), log);
}

async function boot() {
  const lock = await singleInstance(process.env.PORCH_LOCK ?? 'porch-recorder').catch((e) => { log(`single-instance lock unavailable (${(e as Error).message}); running anyway`); return { release: async () => {} }; });
  if (!lock) { log('another Porch recorder is already running on this PC; this one is exiting'); process.exit(0); }
  let store: Store | null = null;
  // No internet at boot, Ring down, a revoked token: retry 1 min, doubling to 10 min. Each failure is also written to
  // status/recorder (ringOk false, lastError) without a heartbeat, so the app can say why the recorder is off.
  await startWithRetry(async () => {
    const cfg = loadConfig();
    store ??= new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
    await start(store, cfg);
  }, log, { onFail: (e) => { store?.reportProblem({ ringOk: false, lastError: friendlyRingError(e), lastErrorAt: Date.now() }).catch(() => {}); } });
}
void boot();
