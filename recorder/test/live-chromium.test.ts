// End to end without the emulator or Ring: headless Chromium runs the app's own LiveController (web/src/liveSession.ts),
// the PC side is the real serveLive/answer (werift) on an in-memory Firestore, and "Ring" is ffmpeg sending a High
// profile H.264 test pattern as RTP. Passes only when the phone side decodes frames and says LIVE from getStats alone
// (no <video> element on the page). Silent: video only, and Chromium is muted. Skips if Playwright's Chromium or
// ffmpeg is missing (in a git worktree, point NODE_PATH at the main checkout's web/node_modules).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { RtpPacket } from 'werift';
import { ffmpegPath } from '../src/ffmpeg.ts';
import { serveLive, type LiveSession } from '../src/live.ts';
import { FakeDb } from './fakeFirestore.ts';

const root = join(import.meta.dirname, '..', '..');
let chromium: any = null;
try { chromium = createRequire(join(root, 'web', 'package.json'))('playwright').chromium; } catch { /* skipped below */ }
const hasFfmpeg = spawnSync(ffmpegPath(), ['-version'], { windowsHide: true, stdio: 'ignore' }).status === 0;

/** A Ring call whose video is ffmpeg's RTP output. */
async function ffmpegRing() {
  const sock = createSocket('udp4');
  await new Promise<void>((res) => sock.bind(0, '127.0.0.1', res));
  const port = sock.address().port;
  const subs = new Set<(p: RtpPacket) => void>();
  let ff: ChildProcess | null = null, keyframes = 0;
  sock.on('message', (m) => { const p = RtpPacket.deSerialize(m); subs.forEach((f) => f(p)); });
  const session: LiveSession = {
    activateCameraSpeaker() {}, sendAudioPacket() {},
    onVideoRtp: { subscribe(cb) { subs.add(cb); return { unsubscribe: () => { subs.delete(cb); } }; } },
    onAudioRtp: { subscribe() { return { unsubscribe() {} }; } },
    onCallEnded: { subscribe() { return {}; } },
    isUsingOpus: Promise.resolve(true),
    requestKeyFrame() { keyframes++; },
    stop() { ff?.kill(); },
  };
  const cam = { id: 'cam1', name: 'Front Door', liveCall: async () => {
    // Ring's stream: H.264 High, no B-frames, SPS/PPS in band; a keyframe every second.
    ff = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=640x480:rate=15',
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-tune', 'zerolatency', '-bf', '0', '-g', '15',
      '-bsf:v', 'dump_extra', '-an', '-f', 'rtp', '-payload_type', '96', `rtp://127.0.0.1:${port}?pkt_size=1200`], { windowsHide: true, stdio: 'ignore' });
    return session;
  } };
  return { cam, keyframes: () => keyframes, close: () => { ff?.kill(); sock.close(); } };
}

describe.skipIf(!chromium || !hasFfmpeg)('Chromium phone ↔ werift PC ↔ ffmpeg "Ring"', () => {
  it('the app\'s LiveController reaches LIVE from decoded frames, then Stop ends it on the PC', async () => {
    const js = transformSync(readFileSync(join(root, 'web', 'src', 'liveSession.ts'), 'utf8'), { loader: 'ts', format: 'iife', globalName: 'Porch' }).code;
    const db = new FakeDb(), ring = await ffmpegRing(), log: string[] = [];
    const stop = serveLive(db.firestore, [ring.cam], (m) => log.push(m), { turnFile: join(root, 'no-such-turn.json'), iceServers: [] });
    const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--disable-features=WebRtcHideLocalIpsWithMdns'] });
    try {
      const page = await browser.newPage();
      await page.setContent('<!doctype html><title>live</title>');
      let n = 0;
      await page.exposeFunction('porchOffer', (sdp: string) => {
        const id = `C${++n}`;
        db.add('live', id, { state: 'offer', offer: sdp, at: Date.now(), by: 'u1' });
        db.doc(`live/${id}`).onSnapshot((s) => { page.evaluate(([i, d]: [string, unknown]) => (window as any).__sig[i]?.(d), [id, s.data()]).catch(() => {}); });
        return id;
      });
      await page.exposeFunction('porchEnd', (id: string) => db.doc(`live/${id}`).update({ state: 'end' }));
      await page.addScriptTag({ content: js });
      await page.evaluate(() => {
        const w = window as any;
        w.__sig = {}; w.__logs = [];
        w.ctl = new w.Porch.LiveController({
          makePc: (cfg: RTCConfiguration) => new RTCPeerConnection(cfg),
          iceServers: async () => [],
          writeOffer: (sdp: string) => w.porchOffer(sdp),
          watch: (id: string, cb: (d: unknown) => void) => { w.__sig[id] = cb; return () => { delete w.__sig[id]; }; },
          endDoc: (id: string) => w.porchEnd(id),
          writeLog: async (_id: string, l: unknown) => { w.__logs.push(l); },
        });
        w.ctl.start();
      });
      await page.waitForFunction(() => ['live', 'error'].includes((window as any).ctl.phase.s), null, { timeout: 25_000 });
      const st = await page.evaluate(async () => {
        const w = window as any;
        let frames = 0;
        (await w.ctl['pc']?.getStats() ?? new Map()).forEach((s: any) => { if (s.type === 'inbound-rtp' && s.kind === 'video') frames = s.framesDecoded; });
        return { phase: w.ctl.phase, frames };
      });
      expect(st.phase).toEqual({ s: 'live' });
      expect(st.frames).toBeGreaterThan(0);
      expect(log.some((l) => /^live C1 connected/.test(l))).toBe(true);
      expect(ring.keyframes()).toBeGreaterThan(0);

      await page.evaluate(() => (window as any).ctl.stop());
      const until = Date.now() + 5_000;
      while (!log.includes('live C1 ended: closed on the phone') && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      expect(log).toContain('live C1 ended: closed on the phone');
      const logs = await page.evaluate(() => (window as any).__logs);
      expect(logs[0]).toMatchObject({ result: 'watched', reason: 'stop' });
    } finally {
      await browser.close();
      stop();
      ring.close();
    }
  }, 60_000);
});
