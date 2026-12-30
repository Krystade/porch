// Trial of the face + phone unlock: decides, writes down what it would have done, and has no way to touch the lock.
// Its own Ring sign-in (ring-login -- probe), so the live recorder is left alone. Log: .secrets/door-trial.log
//   npm -w recorder run door-trial            run it
//   npm -w recorder run door-trial -- look    open the doorbell once for 8 s and time each step (no phone needed)
import { join } from 'node:path';
import { RingApi } from 'ring-client-api';
import { ROOT, paths } from './config.ts';
import { faceEngine } from './faces.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { FrameCutter, rawVideo } from './frames.ts';
import { fileLog, guardProcess, readSaved, singleInstance, writeAtomic } from './ops.ts';
import { watchPhone } from './phone-watch.ts';
import { DoorDecision, loadResidents } from './residents.ts';
import { RingLink, findDoorbells, routeRingLogs, startPush } from './ring.ts';

/** The doorbell runs on a battery: this long per arrival at most. */
const LOOK_MS = 2 * 60_000;
const TRIES = 3;
/** Faces narrower than this many pixels are skipped. Measured 2026-12-29 at 40 to 60 px: other people reached 0.29 (MATCH is 0.45). */
const MIN_FACE = 40;
const log = fileLog(paths.doorLog);
guardProcess(log);
if (!(await singleInstance('porch-door-trial'))) { log('already running'); process.exit(0); }
const engine = await faceEngine(join(ROOT, '.models', 'faces'));
if (!engine) { log('no face models'); process.exit(1); }
const once = process.argv.includes('look');
const residents = loadResidents();
if (!once && !residents.some((r) => r.confirmed)) { log('nobody has confirmed their pictures: run face-enroll -- <name> confirm'); process.exit(1); }
const door = new DoorDecision(residents);

await routeRingLogs(log);
const saved = readSaved(paths.probeToken);
if (!saved) { log('no sign-in: run npm -w recorder run ring-login -- probe'); process.exit(1); }
const api = new RingApi({ refreshToken: saved.value, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, controlCenterDisplayName: 'Porch door trial' });
api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { if (newRefreshToken) writeAtomic(paths.probeToken, newRefreshToken); });
const { raw, cams } = await findDoorbells(api, log, new RingLink(log));
const cam = cams[0];

let looking = false;
/** Watches the doorbell's video until someone may come in or time is up. `why` starts the clock in the log. */
async function look(why: string, since: number, ms = LOOK_MS) {
  if (looking) return;
  looking = true;
  const until = Date.now() + ms;
  // Ring sometimes ends a call before its first picture: ask again rather than miss the visit.
  try { for (let n = 0; n < TRIES && Date.now() < until; n++) if (await watch(why, since, until - Date.now())) break; } finally { looking = false; }
}

/** One video call. False when it ended without a single picture. */
async function watch(why: string, since: number, ms: number): Promise<boolean> {
  const took = () => `${((Date.now() - since) / 1000).toFixed(1)} s`;
  log(`looking (${why})`);
  let call: any = null, timer: NodeJS.Timeout | undefined, ask: NodeJS.Timeout | undefined, seen = 0;
  try {
    call = await cam.liveCall();
    const ended = new Promise<void>((r) => call.onCallEnded.subscribe(() => r()));
    timer = setTimeout(() => call.stop(), ms);
    const cut = new FrameCutter();
    let newest: ReturnType<FrameCutter['push']>[number] | null = null, busy = false, checked = 0, faces = 0, best = -1, done = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        while (newest && !done) {   // always the newest frame: falling behind would mean judging the past
          const f = newest, at = Date.now();
          newest = null; checked++;
          for (const face of await engine!.detect(f)) {
            if (face.w < MIN_FACE) continue;
            const r = door.face(await engine!.embed(f, face), at);
            if (!faces++) log(`first face after ${took()}`);
            best = Math.max(best, r.score);
            if (r.name) log(`${r.name} matches (${r.score.toFixed(2)}) after ${took()}`);
            if (r.open) { log(`WOULD HAVE UNLOCKED for ${r.name}, ${took()} after ${why}`); done = true; call.stop(); break; }
          }
        }
      } catch (e) { log(`looking failed: ${(e as Error).message}`); } finally { busy = false; }
    };
    // ffmpeg stops probing once it knows the picture size; too short a limit makes it quit when sound arrives before the picture.
    await call.startTranscoding({ input: ['-fflags', 'nobuffer', '-flags', 'low_delay', '-fpsprobesize', '0', '-analyzeduration', '5000000', '-probesize', '5000000'], audio: [], video: rawVideo(4), output: ['pipe:1'],
      stdoutCallback: (b: Buffer) => {
        const got = cut.push(b);
        if (!got.length) return;
        if (!seen) { clearInterval(ask); log(`first picture after ${took()}`); }
        seen += got.length; newest = got[got.length - 1];
        void check();
      } });
    // Nothing shows until a full picture arrives; if the opening one is lost, the library only asks again every 4 s.
    if (!seen) ask = setInterval(() => call.requestKeyFrame(), 500);
    await ended;
    log(`stopped after ${took()}: ${seen} pictures, ${checked} checked, ${faces} faces${faces ? `, best match ${best.toFixed(2)}` : ''}${done ? '' : ', would NOT have unlocked'}`);
  } catch (e) { log(`doorbell video failed: ${(e as Error).message}`); }
  finally { clearTimeout(timer); clearInterval(ask); try { call?.stop(); } catch { /* already over */ } }
  return seen > 0;
}

if (once) { await look('a test', Date.now(), 8_000); process.exit(0); }

const phones = residents.filter((r) => r.confirmed).map((r) => watchPhone(r.phone, (m) => log(`${r.name}: ${m}`), (at) => {
  door.phone(r.name, at);
  void look(`${r.name}'s phone arrived`, at);
}));
cam.onEvent((e) => {
  // Video is worth the battery only if it could end in an unlock: someone's phone just came back, or is still out.
  if (door.waiting(Date.now()) || phones.some((p) => p.away())) void look(`the doorbell saw ${e.kind}`, e.at, 60_000);
  else log(`${e.kind}: nobody just arrived, not looking`);
});
if (raw) startPush(api, raw, log);
log(`trial running for ${residents.filter((r) => r.confirmed).map((r) => r.name).join(', ')}; the lock is not connected`);
