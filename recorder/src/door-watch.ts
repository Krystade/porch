// The face + phone unlock. While its switch is off (door-unlock -- on|off) it only writes down what it would have done.
// Its own Ring sign-in (ring-login -- probe), so the live recorder is left alone. Log: .secrets/door-trial.log
// door-trial.ts keeps this running, and starts it again for an update.
//   npm -w recorder run door-trial    run it
//   npm -w recorder run door-look     open the doorbell once for 8 s and time each step (no phone needed)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RingApi } from 'ring-client-api';
import { ROOT, loadConfig, paths } from './config.ts';
import { type AccessTime, allowedNow, readAccess } from './access.ts';
import { type DoorAnswer, serveDoorAsks } from './door-asks.ts';
import { DoorLock } from './door-lock.ts';
import { heedKeeper } from './keep-running.ts';
import { ClearWatch, viewOf } from './door-view.ts';
import { accessToken, doorSwitch, setSwitch } from './door-switch.ts';
import { type Frame, faceEngine } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { LiveVideo } from './live-video.ts';
import { fileLog, guardProcess, readSaved, singleInstance, writeAtomic } from './ops.ts';
import { servePeople } from './people-book.ts';
import { watchJoins, watchPhone } from './phone-watch.ts';
import { Pusher, vapidSender } from './push.ts';
import { DoorDecision, loadResidents } from './residents.ts';
import { RingLink, findDoorbells, routeRingLogs, startPush } from './ring.ts';
import { LockLine, lockStatus } from './smartrent.ts';
import { Store } from './store.ts';

/** The doorbell runs on a battery: this long per arrival at most. */
const LOOK_MS = 2 * 60_000;
const TRIES = 3;
/** After an unlock the video stays on until the door is locked again, this long at most. */
const AFTER_MS = 3 * 60_000;
/** Faces narrower than this many pixels are skipped. Measured 2026-12-29 at 40 to 60 px: other people reached 0.29 (MATCH is 0.45). */
const MIN_FACE = 40;
/** Whether the door has moved is judged on pictures at least this far apart, whatever the video's own pace. */
const VIEW_MS = 230;
const log = fileLog(paths.doorLog);
guardProcess(log);
if (!(await singleInstance('porch-door-trial'))) { log('already running'); process.exit(0); }
const engine = await faceEngine(join(ROOT, '.models', 'faces'));
if (!engine) { log('no face models'); process.exit(1); }
const once = process.argv.includes('look');
const residents = loadResidents();
if (!once && !residents.some((r) => r.confirmed)) { log('nobody has confirmed their pictures: run face-enroll -- <name> confirm'); process.exit(1); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const pusher = new Pusher(store, vapidSender(cfg.vapid!), log);
const alert = (title: string, body: string) => pusher.notify({ kind: 'unlock', title, body, url: cfg.appUrl, tag: 'door' });
let looking = false;
// Never with a door waiting to be locked again or a command on its way.
heedKeeper(() => !looking && !lock.busy);
/** Access times and the people in them, kept current from the app. */
let times: AccessTime[] = [];
const book = once ? null : servePeople(store, engine, { dir: paths.people, anchors: residents, busy: () => looking, log });
const named = () => book?.faces(allowedNow(times, new Date())) ?? [];
const timed = () => named().some((p) => p.allowed);
if (!once) store.db.collection('access').onSnapshot((s) => { times = s.docs.map((d) => readAccess(d.data())).filter((t) => t !== null); }, (e) => { times = []; log(`access times can't be read: ${e.message}`); });
const door = new DoorDecision(residents, named, (r) => book?.grown(r.name, r.face) ?? []);
const isLocked = async () => (await lockStatus(await accessToken())).find((l) => l.id === doorSwitch().lockId)?.locked ?? null;
/** What the app shows, in status/door. Written one at a time, so an older picture never lands on a newer one. */
const shown: { locked: boolean | null; lockedAt: number; last?: { who: string; at: number }; answer?: { id: string; result: DoorAnswer } } = { locked: null, lockedAt: 0 };
let writing: Promise<unknown> = Promise.resolve();
function publish() {
  if (once || !doorSwitch().lockId) return writing;
  return writing = writing.then(() => store.db.doc('status/door').set({ ...shown, at: Date.now(), auto: doorSwitch().on, relocks: !!after && after.opened && !after.done }, { merge: true })).catch((e) => log(`door status not written: ${(e as Error).message}`));
}
function knows(locked: boolean | null, who?: string) {
  shown.locked = locked; shown.lockedAt = Date.now();
  if (who) shown.last = { who, at: Date.now() };
  void publish();
}
const lock = new DoorLock({
  enabled: () => !once && doorSwitch().on, timed: () => !once && !!doorSwitch().lockId && timed(), alert, log, state: knows,
  connect: async () => LockLine.open(await accessToken(), doorSwitch().lockId!),
  locked: isLocked,
});

await routeRingLogs(log);
const saved = readSaved(paths.probeToken);
if (!saved) { log('no sign-in: run npm -w recorder run ring-login -- probe'); process.exit(1); }
const api = new RingApi({ refreshToken: saved.value, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, controlCenterDisplayName: 'Porch door trial' });
api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { if (newRefreshToken) writeAtomic(paths.probeToken, newRefreshToken); });
// No network yet after a restart, say: exit, so the task's 5-minute trigger starts afresh instead of this one hanging on.
const { raw, cams } = await findDoorbells(api, log, new RingLink(log)).catch((e): never => { log(`Ring can't be reached, exiting so the task starts again: ${(e as Error).message}`); process.exit(1); });
if (!cams.length) { log('no doorbell found, exiting so the task starts again'); process.exit(1); }
const cam = cams[0];

let opening = false;
/** Set while an unlocked door waits to be locked again. */
interface After { clear: ClearWatch; until: number; state: string; opened: boolean; done: boolean }
let after: After | null = null;
/** Ends the running video call. */
let hangUp: (() => void) | null = null;
/** Watches the doorbell's video until someone may come in or time is up. `why` starts the clock in the log. */
async function look(why: string, since: number, ms = LOOK_MS) {
  if (looking) return;
  looking = true;
  if (!after) lock.prepare();
  const until = Date.now() + ms;
  // Ring sometimes ends a call before its first picture: ask again rather than miss the visit.
  try {
    for (let n = 0; n < TRIES && Date.now() < until; n++) if (await watch(why, since, until - Date.now())) break;
    // A call that drops while the door is unlocked is made again.
    // The button in Porch can start another wait at any point, hence the outer loop.
    while (after && !after.done) {
      while (!after.done && Date.now() < after.until) if (!await watch('the door to lock again', Date.now(), after.until - Date.now())) await new Promise((r) => setTimeout(r, 2000));
      if (after.done) continue;
      after.done = true;
      await lock.notLocking().catch((e) => log(`${(e as Error).message}`));
      void publish();
    }
  } finally { after = null; looking = false; if (!opening) lock.release(); opening = false; }
}

/** One video call. False when it ended without a single picture. */
async function watch(why: string, since: number, ms: number): Promise<boolean> {
  const took = () => `${((Date.now() - since) / 1000).toFixed(1)} s`;
  log(`looking (${why})`);
  let first: Float32Array | null = null;   // the door is still locked, so shut
  let call: any = null, video: LiveVideo | null = null, timer: NodeJS.Timeout | undefined, ask: NodeJS.Timeout | undefined, seen = 0;
  try {
    let newest: Frame | null = null, viewed = 0, busy = false, checked = 0, faces = 0, best = -1, done = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        while (newest && !done) {   // always the newest frame: falling behind would mean judging the past
          const f = newest, at = Date.now();
          newest = null;
          if (after && at - viewed < VIEW_MS) continue;
          checked++;
          const found = (await engine!.detect(f)).filter((q) => q.w >= MIN_FACE);
          if (after) {
            viewed = at;
            const r = after.clear.see(viewOf(f), found.length, at);
            if (r.state !== after.state) log(`door: ${after.state = r.state}`);
            if (r.lock && after.opened) { log('nobody in view for 15 s: locking'); after.done = done = true; call.stop(); void lock.lockAgain().catch((e) => log(`locking failed: ${(e as Error).message}`)); }
            continue;
          }
          first ??= viewOf(f);
          for (const face of found) {
            const r = door.face(await engine!.embed(f, face), at);
            if (!faces++) log(`first face after ${took()}`);
            best = Math.max(best, r.score);
            if (r.name) log(`${r.name} matches (${r.score.toFixed(2)}) after ${took()}`);
            if (r.open) {
              const real = !once && (r.alone ? !!doorSwitch().lockId : doorSwitch().on);
              log(`${real ? 'UNLOCKING' : 'WOULD HAVE UNLOCKED'} for ${r.name}, ${took()} after ${why}`);
              if (!real) { done = true; call.stop(); break; }
              opening = true;
              after = { clear: new ClearWatch([first, viewOf(f)]), until: Date.now() + AFTER_MS, state: '', opened: false, done: false };
              clearTimeout(timer); timer = setTimeout(() => call.stop(), AFTER_MS);
              const mine = after;
              // Only a door this unlocked is locked again: one that was already unlocked may have been open all along.
              void lock.unlock(r.name!, r.alone ? 'time' : 'phone').catch((e) => { log(`unlock failed: ${(e as Error).message}`); return null; })
                .then((got) => { if (got === 'opened') { mine.opened = true; void publish(); } else { mine.done = true; done = true; call.stop(); } });
              break;
            }
          }
        }
      } catch (e) { log(`looking failed: ${(e as Error).message}`); } finally { busy = false; }
    };
    // Started before the call, so it is ready for the first picture.
    video = new LiveVideo((got) => {
      if (!seen) { clearInterval(ask); log(`first picture after ${took()}`); }
      seen += got.length; newest = got[got.length - 1];
      void check();
    }, log);
    call = await cam.liveCall();
    hangUp = () => call.stop();
    const ended = new Promise<void>((r) => call.onCallEnded.subscribe(() => r()));
    timer = setTimeout(() => call.stop(), ms);
    video.attach(call);
    // Nothing shows until a full picture arrives; if the opening one is lost, the library only asks again every 4 s.
    if (!seen) ask = setInterval(() => call.requestKeyFrame(), 500);
    await ended;
    log(`stopped after ${took()}: ${seen} pictures, ${checked} checked, ${faces} faces${faces ? `, best match ${best.toFixed(2)}` : ''}, ${video.order.recovered} late packets saved, ${video.order.lost} lost${done || after ? '' : ', would NOT have unlocked'}`);
  } catch (e) { log(`doorbell video failed: ${(e as Error).message}`); }
  finally { hangUp = null; clearTimeout(timer); clearInterval(ask); try { call?.stop(); } catch { /* already over */ } video?.stop(); }
  return seen > 0;
}

if (once) { await look('a test', Date.now(), 8_000); process.exit(0); }

const phones = residents.filter((r) => r.confirmed).map((r) => watchPhone(r.phone, (m) => log(`${r.name}: ${m}`), (at) => {
  door.phone(r.name, at);
  void look(`${r.name}'s phone arrived`, at);
}));
cam.onEvent((e) => {
  // Video is worth the battery only if it could end in an unlock: someone's phone just came back, or is still out.
  if (timed() || door.waiting(Date.now()) || phones.some((p) => p.away())) void look(`the doorbell saw ${e.kind}`, e.at, 60_000);
  else log(`${e.kind}: nobody just arrived, not looking`);
});
// The button and the switch in Porch.
const shutViews: Float32Array[] = existsSync(paths.shutViews) ? JSON.parse(readFileSync(paths.shutViews, 'utf8')).map((v: number[]) => Float32Array.from(v)) : [];
serveDoorAsks(store.db, {
  log, busy: () => lock.busy,
  unlock: async () => {
    log('UNLOCKING with the button in Porch');
    // Nobody saw the door shut beforehand, so it's compared with saved pictures of it shut.
    const mine: After | null = after && !after.done ? null : { clear: new ClearWatch(shutViews), until: Date.now() + AFTER_MS, state: '', opened: false, done: false };
    if (mine) after = mine;
    const sent = lock.unlock('Porch button', 'button').catch((e) => { log(`unlock failed: ${(e as Error).message}`); return null; });
    if (mine) void look('the button in Porch', Date.now(), AFTER_MS);   // already looking: that call goes on to watch the door
    const got = await sent;
    if (mine) { if (got === 'opened') mine.opened = true; else { mine.done = true; if (after === mine) hangUp?.(); } void publish(); }
    return got !== null;
  },
  lock: async () => {
    log('LOCKING with the button in Porch');
    if (after) { after.done = true; hangUp?.(); }
    return lock.lockAgain(true);
  },
  auto: async (on) => {
    if (on) {
      await accessToken(true);
      // Without a phone to alert, nobody would know the door had opened.
      if (!await alert('Door unlock is on', 'Turned on in Porch. The door unlocks when a resident gets home.')) return 'no-phones';
    }
    setSwitch({ ...doorSwitch(), on });
    log(`the door unlock was turned ${on ? 'ON' : 'off'} in Porch`);
    return 'ok';
  },
  check: async () => knows(await isLocked()),
  answer: async (id, result) => { shown.answer = { id, result }; await publish(); },
});
void isLocked().then((l) => knows(l), () => publish());
setInterval(() => void publish(), 60_000);
// Only while an enrolled resident still has no phone on file.
if (residents.some((r) => !r.phone.mac)) { const save = fileLog(paths.joins); watchJoins((mac, ip) => save(`${mac} ${ip ?? '-'}`), log); }
if (raw) startPush(api, raw, log);
log(`trial running for ${residents.filter((r) => r.confirmed).map((r) => r.name).join(', ')}; the door unlock is ${doorSwitch().on ? 'ON' : 'off'}`);
// New code may just have been loaded: see now, not at the next arrival, whether the video still works.
void look('a check at the start', Date.now(), 6_000);
// Keeps the SmartRent sign-in alive between arrivals, and says so if it dies.
let warned = false;
const keep = async () => {
  if (!doorSwitch().lockId) return;
  try { await accessToken(true); warned = false; }
  catch (e) { log((e as Error).message); if (!warned) { warned = true; await alert('Door unlock needs a new sign-in', 'It could not renew its SmartRent sign-in, so use the code.').catch(() => 0); } }
};
void keep();
setInterval(() => void keep(), 6 * 3600_000);
