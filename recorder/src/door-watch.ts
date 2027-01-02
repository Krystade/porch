// The face + phone unlock. While its switch is off (door-unlock -- on|off) it only writes down what it would have done.
// Its own Ring sign-in (ring-login -- probe), so the live recorder is left alone. Log: .secrets/door-trial.log
// door-trial.ts keeps this running, and starts it again for an update.
//   npm -w recorder run door-trial    run it
//   npm -w recorder run door-look     open the doorbell once for 8 s and time each step (no phone needed)
import './udp-room.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RingApi } from 'ring-client-api';
import { ROOT, loadConfig, paths } from './config.ts';
import { type AccessTime, accessLabel, allowedNow, opened, readAccess } from './access.ts';
import { BatteryWatch } from './battery.ts';
import { type DoorAnswer, serveDoorAsks } from './door-asks.ts';
import { DoorLock } from './door-lock.ts';
import { heedKeeper } from './keep-running.ts';
import { ClearWatch, isShut, viewOf } from './door-view.ts';
import { accessToken, doorSwitch, setSwitch } from './door-switch.ts';
import { faceEngine } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { type View, facesIn } from './hall.ts';
import { keepListening } from './listening.ts';
import { LiveVideo } from './live-video.ts';
import { DOOR_CLIP_S, type Saving, dropOldDoorClips, saveCall } from './own-clip.ts';
import { LINES, NearWatch, lineOf, small } from './near-door.ts';
import { fileLog, guardProcess, readSaved, singleInstance, startOrExit, writeAtomic } from './ops.ts';
import { servePeople } from './people-book.ts';
import { watchJoins, watchPhone } from './phone-watch.ts';
import { Pusher, vapidSender, wants } from './push.ts';
import { noteRelock, relockDone, relockLeft } from './relock-note.ts';
import { HOLD_MS, WhoWatch, quietList } from './quiet.ts';
import { DoorDecision, MATCH, loadResidents } from './residents.ts';
import { RingLink, findDoorbells, routeRingLogs, startPush } from './ring.ts';
import { LockLine, lockStatus } from './smartrent.ts';
import { Store } from './store.ts';

/** The doorbell runs on a battery: this long per arrival at most. */
const LOOK_MS = 2 * 60_000;
const TRIES = 3;
/** A motion is worth this much video for the unlock, and this much for a "Near the door" alert. */
const MOTION_MS = 60_000, NEAR_MS = 30_000;
/** With nobody moving for this long, a call nobody's phone asked for ends: it costs battery, and Ring saves its own clip
 * of the visit only once the call is over (measured: 103 s after the start with a 60 s call, 28 s without). */
const QUIET_MS = 5_000;
/** After an unlock the video stays on until the door is locked again, this long at most. */
const AFTER_MS = 3 * 60_000;
/** Faces narrower than this many pixels are skipped. Measured 2026-12-29 at 40 to 60 px: other people reached 0.29 (MATCH is 0.45). */
const MIN_FACE = 40;
/** Whether the door has moved is judged on pictures at least this far apart, whatever the video's own pace. */
const VIEW_MS = 230;
const log = fileLog(paths.doorLog);
guardProcess(log);
const started = startOrExit(log);
if (!(await singleInstance('porch-door-trial'))) { log('already running'); process.exit(0); }
const engine = await faceEngine(join(ROOT, '.models', 'faces'));
if (!engine) { log('no face models'); process.exit(1); }
const once = process.argv.includes('look');
const residents = loadResidents();
if (!once && !residents.some((r) => r.confirmed)) { log('nobody has confirmed their pictures: run face-enroll -- <name> confirm'); process.exit(1); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const pusher = new Pusher(store, vapidSender(cfg.vapid!), log);
const alert = (title: string, body: string, tag = 'door') => pusher.notify({ kind: 'unlock', title, body, url: cfg.appUrl, tag });
let looking = false;
// Never with a door waiting to be locked again or a command on its way.
heedKeeper(() => !looking && !lock.busy);
/** Access times and the people in them, kept current from the app. */
let times: AccessTime[] = [];
const book = once ? null : servePeople(store, engine, { dir: paths.people, anchors: residents, busy: () => looking, log });
const named = () => book?.faces(allowedNow(times, new Date())) ?? [];
const timed = () => named().some((p) => p.allowed);
/** As last told to the phones; null before the first read, which is nobody's change. */
let toldTimes: Map<string, AccessTime> | null = null, latestTimes: Map<string, AccessTime> | null = null, tellTimes: NodeJS.Timeout | undefined;
if (!once) keepListening(store.db.collection('access'), (s) => {
  const all = new Map(s.docs.flatMap((d) => { const t = readAccess(d.data()); return t ? [[d.id, t] as const] : []; }));
  times = [...all.values()];
  if (!toldTimes) { toldTimes = all; return; }
  // A while after the last change, so editing one time is one alert. Told again each minute until a phone gets it.
  let left = 30;
  const tell = async () => {
    const more = opened(toldTimes!, all);
    const n = more.length ? await alert('Access time changed', `${more.map(accessLabel).join('; ')}. The door opens by face then.`, 'access').catch((e) => { log(`access alert failed: ${(e as Error).message}`); return 0; }) : 1;
    if (n || !left--) toldTimes = all; else if (all === latestTimes) tellTimes = setTimeout(() => void tell(), 60_000);
  };
  latestTimes = all;
  clearTimeout(tellTimes);
  tellTimes = setTimeout(() => void tell(), 45_000);
}, { log, what: 'access times', changed: (ok) => { if (!ok) times = []; } });
const door = new DoorDecision(residents, named, (r) => book?.grown(r.name, r.face) ?? []);
const lockBattery = new BatteryWatch(paths.lockBattery, (v) => pusher.notify({ kind: 'battery', title: `Front door lock battery at ${v}%`, body: 'Tell the building, or the door may stop unlocking, by code too.', url: cfg.appUrl, tag: 'lock-battery' }));
const isLocked = async () => {
  const l = (await lockStatus(await accessToken())).find((x) => x.id === doorSwitch().lockId);
  if (!once) void lockBattery.see(l?.battery).catch((e) => log(`lock battery: ${(e as Error).message}`));
  return l?.locked ?? null;
};
/** What the app shows, in status/door. Written one at a time, so an older picture never lands on a newer one. */
const shown: { locked: boolean | null; lockedAt: number; /** Requests from the app get here. */ hears: boolean; /** The doorbell's last video call showed a picture. */ video: boolean; last?: { who: string; at: number }; answer?: { id: string; result: DoorAnswer } } = { locked: null, lockedAt: 0, hears: true, video: true };
/** What is going on at the door right now, for whoever is standing there with the app open. */
const doing = () => (after ? (!after.opened && !after.done ? 'unlocking' : null) : looking && want.unlock && (doorSwitch().on || timed()) ? 'looking' : null);
let writing: Promise<unknown> = Promise.resolve();
function publish() {
  if (once || !doorSwitch().lockId) return writing;
  return writing = writing.then(() => store.db.doc('status/door').set({ ...shown, at: Date.now(), auto: doorSwitch().on, relocks: !!after && after.opened && !after.done, doing: doing(), who: residents.filter((r) => r.confirmed).map((r) => r.name) }, { merge: true })).catch((e) => log(`door status not written: ${(e as Error).message}`));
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
  owed: (yes) => { try { if (yes) noteRelock(); else relockDone(); } catch (e) { log(`relock note: ${(e as Error).message}`); } },
});
/** Ring can't be reached: exit, so the task's 5-minute trigger starts afresh instead of this one hanging on. A door that
 * still has to be locked can't be watched then, so the phones are told. */
async function giveUp(why: string): Promise<never> {
  log(`${why}, exiting so the task starts again`);
  if (relockLeft()) await lock.notLocking("Porch restarted and can't see the door").catch((e) => log((e as Error).message));
  process.exit(1);
}

await routeRingLogs(log);
const saved = readSaved(paths.probeToken);
if (!saved) { log('no sign-in: run npm -w recorder run ring-login -- probe'); process.exit(1); }
const api = new RingApi({ refreshToken: saved.value, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, controlCenterDisplayName: 'Porch door trial' });
api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { if (newRefreshToken) writeAtomic(paths.probeToken, newRefreshToken); });
const { raw, cams } = await Promise.race([findDoorbells(api, log, new RingLink(log)), new Promise<never>((_, no) => setTimeout(() => no(new Error('no answer in 2 min')), 120_000).unref())]).catch((e) => giveUp(`Ring can't be reached (${(e as Error).message})`));
if (!cams.length) await giveUp('no doorbell found');
const cam = cams[0];

/** The door shut with nobody there. */
const shutViews: Float32Array[] = existsSync(paths.shutViews) ? JSON.parse(readFileSync(paths.shutViews, 'utf8')).map((v: number[]) => Float32Array.from(v)) : [];
let opening = false;
/** Set while an unlocked door waits to be locked again. */
interface After { clear: ClearWatch; until: number; state: string; opened: boolean; done: boolean }
const isOpen = (a: After) => { a.opened = true; void publish(); };
let after: After | null = null;
/** Ends the running video call. */
let hangUp: (() => void) | null = null;
/** What the running call is for. `unlock`: faces are checked. `stay`: it goes on though nobody moves. `line`: for alerts,
 * how close is close enough to stop looking. Anything asked for meanwhile is added to it. */
interface Want { unlock?: boolean; stay?: boolean; line?: number; /** A phone is quiet for some people, so say who it is. */ who?: boolean }
let want = { until: 0, unlock: false, stay: false, line: 0, who: false, asks: 0 };
/** How many of them the last call took in before it ended. */
let heard = 0;
function asked(w: Want, ms: number) {
  want = { until: Math.max(want.until, Date.now() + ms), unlock: want.unlock || !!w.unlock, stay: want.stay || !!w.stay, line: Math.max(want.line, w.line ?? 0), who: want.who || !!w.who, asks: want.asks + 1 };
  if (w.unlock && !after) lock.prepare();
}
/** Tells the recorder how close someone is, who it is, and whether the door may be about to unlock for them. One at a time,
 * so an older word never lands on a newer one. */
let telling: Promise<unknown> = Promise.resolve();
const tellNear = (reach: number, seen: number) => {
  const d = { reach, seen, who: whom.who, arriving: doorSwitch().on && door.waiting(seen) };
  telling = telling.then(() => store.db.doc('status/near').set(d)).catch((e) => log(`near: not passed on: ${(e as Error).message}`));
};
let near = new NearWatch(), whom = new WhoWatch();
/** Watches the doorbell's video until someone may come in or time is up. `why` starts the clock in the log. */
async function look(why: string, since: number, ms = LOOK_MS, w: Want = { unlock: true, stay: true }): Promise<boolean> {
  if (looking) { if (!after) { near = new NearWatch(); whom = new WhoWatch(); asked(w, ms); if (w.unlock) void publish(); } return true; }
  looking = true;
  want = { until: 0, unlock: false, stay: false, line: 0, who: false, asks: 0 };
  asked(w, ms);
  if (want.unlock) void publish();
  // Ring sometimes ends a call before its first picture: ask again rather than miss the visit.
  let saw = false;
  const began = Date.now();
  try {
    // And once more for someone who arrived just as the call was ending.
    for (let n = 0; n < TRIES && Date.now() < want.until; n++) if (await watch(why, since, want.until - Date.now()) && (saw = true) && want.asks === heard) break;
    // A call that drops while the door is unlocked is made again.
    // The button in Porch can start another wait at any point, hence the outer loop.
    while (after && !after.done) {
      while (!after.done && Date.now() < after.until) if (!await watch(RELOCK, Date.now(), after.until - Date.now()) || !(saw = true)) await new Promise((r) => setTimeout(r, 2000));
      if (after.done) continue;
      after.done = true;
      await lock.notLocking().catch((e) => log(`${(e as Error).message}`));
      void publish();
    }
  } finally {
    after = null; looking = false; if (!opening) lock.release(); opening = false;
    // A call cut short says nothing about the camera.
    if (saw) shown.video = true; else if (Date.now() - began > 8_000) shown.video = false;
    void publish();
  }
  return saw;
}

const RELOCK = 'the door to lock again';
/** One video call. False when it ended without a single picture. Before an unlock `want` says when it ends, not `ms`. */
async function watch(why: string, since: number, ms: number): Promise<boolean> {
  const took = () => `${((Date.now() - since) / 1000).toFixed(1)} s`;
  log(`looking (${why})`);
  let first: Float32Array | null = null;   // the door is still locked, so shut
  let call: any = null, video: LiveVideo | null = null, timer: NodeJS.Timeout | undefined, ask: NodeJS.Timeout | undefined, seen = 0, saving: Saving | null = null;
  near = new NearWatch(); whom = new WhoWatch();
  try {
    let newest: View | null = null, viewed = 0, busy = false, checked = 0, faces = 0, best = -1, done = false, lost = 0, told = 0, faceAt = 0, stopped = false, lineAt = 0;
    const nearby = (got: View[]) => {
      const now = Date.now();
      if (video && video.order.lost !== lost) { lost = video.order.lost; near.damaged(now); }
      const r = near.see(small(got[got.length - 1]), now);
      if (r < want.line) lineAt = 0; else lineAt ||= now;
      // In steps, so a whole visit is a handful of messages. A new visit in the same call starts over.
      if (r < told) told = 0;
      if (r < LINES.min || (r < told + 0.05 && !(r >= want.line && told < want.line))) return;
      if (!told) log(`someone at ${r.toFixed(2)} after ${took()}`);
      told = r; tellNear(r, now);
    };
    /** Whether a call from before any unlock has done its job. */
    const over = () => {
      const now = Date.now();
      if (after) return now >= after.until;
      if (now >= want.until) return true;
      if (want.stay || !seen) return false;
      if (!want.unlock && near.reach >= want.line && (!want.who || whom.who.ids.length || whom.who.opened || (lineAt && now - lineAt >= HOLD_MS))) return true;
      return near.quiet(now) >= QUIET_MS && now - faceAt >= QUIET_MS;
    };
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        while (newest && !done) {   // always the newest frame: falling behind would mean judging the past
          const f = newest, at = Date.now();
          newest = null;
          if (!after) {
            const v = viewOf(f);
            first ??= v;
            // A smeared picture looks like an open door.
            if (shutViews.length && near.clear(at) && whom.door(shutViews.some((s) => isShut(v, s)))) { log(`the door is open after ${took()}`); if (told) tellNear(told, at); }
            if (!want.unlock && !want.who) continue;
          }
          if (after && at - viewed < VIEW_MS) continue;
          checked++;
          if (after) {
            // The whole picture only: someone far down the hall is no reason to leave the door unlocked.
            const found = (await engine!.detect(f)).filter((q) => q.w >= MIN_FACE);
            viewed = at;
            const r = after.clear.see(viewOf(f), found.length, at);
            if (r.state !== after.state) log(`door: ${after.state = r.state}`);
            if (r.lock && after.opened && !lock.busy) { log('nobody in view for 15 s: locking'); after.done = done = true; call.stop(); void lock.lockAgain().catch((e) => log(`locking failed: ${(e as Error).message}`)); }
            continue;
          }
          const found = await facesIn(engine!, f, MIN_FACE);
          if (found.length) faceAt = at;
          for (const { face, from } of found) {
            const v = await engine!.embed(from, face), id = book?.who(v, MATCH);
            if (id && whom.face(id)) { log(`someone with a name is there after ${took()}`); if (told) tellNear(told, at); }
            if (!want.unlock) continue;
            const r = door.face(v, at);
            if (!faces++) log(`first face after ${took()}`);
            best = Math.max(best, r.score);
            if (r.name) log(`${r.name} matches (${r.score.toFixed(2)}, ${Math.round(face.w)} px) after ${took()}`);
            if (r.open) {
              const real = !once && (r.alone ? !!doorSwitch().lockId : doorSwitch().on);
              log(`${real ? 'UNLOCKING' : 'WOULD HAVE UNLOCKED'} for ${r.name}, ${took()} after ${why}`);
              want.until = 0;
              if (!real) { done = true; call.stop(); break; }
              opening = true;
              after = { clear: new ClearWatch([first!, viewOf(f)]), until: Date.now() + AFTER_MS, state: '', opened: false, done: false };
              clearInterval(timer); timer = setTimeout(() => call.stop(), AFTER_MS);
              const mine = after;
              void publish();
              // Only a door this unlocked is locked again: one that was already unlocked may have been open all along.
              void lock.unlock(r.name!, r.alone ? 'time' : 'phone').catch((e) => { log(`unlock failed: ${(e as Error).message}`); return null; })
                .then((got) => { if (got === 'opened') isOpen(mine); else { mine.done = true; done = true; call.stop(); } });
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
      if (!after) nearby(got);
      void check();
    }, log);
    call = await cam.liveCall();
    hangUp = () => call.stop();
    const ended = new Promise<void>((r) => call.onCallEnded.subscribe(() => r()));
    timer = after ? setTimeout(() => call.stop(), ms) : setInterval(() => { if (over()) { clearInterval(timer); heard = want.asks; stopped = true; call.stop(); } }, 250);
    video.attach(call);
    // Also kept as the visit's clip: a second call just to record it would slow this one down.
    try {
      if (why !== RELOCK) { dropOldDoorClips(paths.doorClips); saving = saveCall(call, join(paths.doorClips, `${Date.now()}.mp4`), DOOR_CLIP_S, log); }
    } catch (e) { log(`own clip: ${(e as Error).message}`); }
    // Nothing shows until a full picture arrives; if the opening one is lost, the library only asks again every 4 s.
    if (!seen) ask = setInterval(() => call.requestKeyFrame(), 500);
    await ended;
    // The recorder makes its own of a visit that was never about the door.
    if (!want.unlock && !after) saving?.drop();
    if (!stopped) heard = want.asks;
    log(`stopped after ${took()}: ${seen} pictures, ${checked} checked, ${faces} faces${faces ? `, best match ${best.toFixed(2)}` : ''}, ${video.order.recovered} late packets saved, ${video.order.lost} lost, reach ${near.reach.toFixed(2)}${done || !want.unlock || after ? '' : ', would NOT have unlocked'}`);
  } catch (e) { log(`doorbell video failed: ${(e as Error).message}`); }
  finally { hangUp = null; clearTimeout(timer); clearInterval(ask); try { call?.stop(); } catch { /* already over */ } video?.stop(); }
  return seen > 0;
}

if (once) { await look('a test', Date.now(), 8_000); process.exit(0); }

const phones = residents.filter((r) => r.confirmed).map((r) => watchPhone(r.phone, (m) => log(`${r.name}: ${m}`), (at) => {
  door.phone(r.name, at);
  void look(`${r.name}'s phone arrived`, at);
}));
/** The furthest line of the phones that want to know who comes near (0 when none does, or the mode keeps them quiet), and
 * whether any of them is quiet for some people. */
async function nearLine() {
  const [mode, devices] = await Promise.all([store.db.doc('status/mode').get(), store.devices()]);
  const near = ['home', 'disarmed'].includes(mode.get('mode')) ? [] : devices.filter((d) => wants(d, 'near') || wants(d, 'nearPerson'));
  return { line: Math.max(0, ...near.map(lineOf)), who: near.some((d) => quietList(d).length > 0) };
}
cam.onEvent((e) => {
  // Video is worth the battery only if it could end in an unlock (someone's phone just came back, or is still out), or
  // for a phone that wants to know who comes near.
  const why = `the doorbell saw ${e.kind}`, unlock = timed() || door.waiting(Date.now()) || phones.some((p) => p.away());
  if (unlock) void look(why, e.at, MOTION_MS, { unlock });
  // A ring alerts everyone by itself.
  if (e.kind === 'ring') { if (!unlock) log('ring: nobody just arrived, not looking'); return; }
  void nearLine().then(({ line, who }) => {
    if (line) return look(why, e.at, NEAR_MS, { line, who });
    if (!unlock) log('motion: nobody just arrived, not looking');
  }).catch((err) => log(`who wants near alerts can't be read: ${(err as Error).message}`));
});
// The button and the switch in Porch.
serveDoorAsks(store.db, {
  hears: (ok) => { shown.hears = ok; void publish(); },
  log, busy: () => lock.busy,
  unlock: async () => {
    log('UNLOCKING with the button in Porch');
    // Nobody saw the door shut beforehand, so it's compared with saved pictures of it shut.
    const mine: After | null = after && !after.done ? null : { clear: new ClearWatch(shutViews), until: Date.now() + AFTER_MS, state: '', opened: false, done: false };
    // Pressed again: whoever did gets the full 15 s.
    if (mine) after = mine; else after!.clear = new ClearWatch(shutViews);
    const sent = lock.unlock('Porch button', 'button').catch((e) => { log(`unlock failed: ${(e as Error).message}`); return null; });
    if (mine) void look('the button in Porch', Date.now(), AFTER_MS);   // already looking: that call goes on to watch the door
    const got = await sent;
    if (mine) { if (got === 'opened') isOpen(mine); else { mine.done = true; if (after === mine) hangUp?.(); void publish(); } }
    return got !== null;
  },
  lock: async () => {
    log('LOCKING with the button in Porch');
    if (after) { after.done = true; hangUp?.(); }
    return lock.lockAgain();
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
if (raw) startPush(api, raw, log, { cams });
log(`trial running for ${residents.filter((r) => r.confirmed).map((r) => r.name).join(', ')}; the door unlock is ${doorSwitch().on ? 'ON' : 'off'}`);
started();
/** An unlock from before this start that was never followed by locking. */
async function finishRelock() {
  const left = relockLeft();
  if (!left) return;
  log(`the door was unlocked before this start and not locked again: ${left === 'lock' ? 'watching it' : 'asking the lock'}`);
  if (left === 'tell') return lock.notLocking('Porch stopped before it could');
  after = { clear: new ClearWatch(shutViews), until: Date.now() + AFTER_MS, state: '', opened: true, done: false };
  await look('the door to lock again', Date.now(), AFTER_MS);
}
// New code may just have been loaded: see now, not at the next arrival, whether the video still works. One call without
// a picture happens; several in a row don't.
const checkVideo = async (why: string) => {
  for (let n = 0; n < 4; n++) {
    if (await look(why, Date.now(), 10_000, { unlock: true })) return;
    log('the doorbell sent no picture');
    await new Promise((r) => setTimeout(r, 60_000));
  }
  log('THE DOORBELL SENDS NO VIDEO: nobody can be recognized until it does');
};
void (async () => {
  await finishRelock().catch((e) => log(`locking after the restart failed: ${(e as Error).message}`));
  await checkVideo('a check at the start');
})();
// And again once Ring has the doorbell back, so the app doesn't keep saying there is no video.
let lost = cam.offline;
if (lost) log('Ring says the doorbell is offline');
setInterval(async () => {
  await cam.refresh().catch(() => {});   // no answer: as it was
  const off = cam.offline;
  if (off !== lost) { log(off ? 'Ring says the doorbell is offline' : 'the doorbell is back'); if (!off) void checkVideo('a check now the doorbell is back'); }
  lost = off;
}, 60_000);
// Keeps the SmartRent sign-in alive between arrivals, and says so if it dies.
let warned = false;
const keep = async () => {
  let next = 6 * 3600_000;
  if (doorSwitch().lockId) try { await accessToken(true); warned = false; } catch (e) {
    const why = (e as Error).message;
    log(why); next = 10 * 60_000;
    // Only SmartRent's own no is worth a warning, not a missing internet connection, and one that reached nobody isn't spent.
    if (!warned && /HTTP 4(?!08|29)|not signed in/.test(why)) warned = await alert('Door unlock needs a new sign-in', 'It could not renew its SmartRent sign-in, so use the code.', 'door-sign-in').catch(() => 0) > 0;
  }
  setTimeout(() => void keep(), next);
};
void keep();
