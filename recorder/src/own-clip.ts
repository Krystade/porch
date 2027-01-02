// Saves a live doorbell call as a clip, without smears. The Ring library hands packets to ffmpeg as they come, so each one
// the Wi-Fi delivered late spoiled the picture. Here they are put in order first (live-video.ts), and what arrives while
// ffmpeg starts is held for it, so the opening picture isn't lost either. It never ends the call, so the door watcher can
// save the video it is checking for faces without risking the unlock.
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ffmpegPath } from './ffmpeg.ts';
import { type Packet, Reorder } from './live-video.ts';

interface Rtp extends Packet { serialize(): Buffer }
interface Feed { subscribe(f: (p: any) => void): { unsubscribe(): void } }
/** What is used of ring-client-api's live call. */
export interface ClipCall {
  onVideoRtp: Feed; onAudioRtp: Feed;
  onCallEnded: { subscribe(f: () => void): unknown };
  connection: { onCallAnswered: { subscribe(f: (sdp: string) => void): unknown } };
  requestKeyFrame(): void;
}
/** The same sound packet again as the next one (20 ms at 48 kHz). */
export function nextOf(p: Buffer): Buffer {
  const b = Buffer.from(p);
  b.writeUInt16BE((b.readUInt16BE(2) + 1) & 0xffff, 2); b.writeUInt32BE((b.readUInt32BE(4) + 960) >>> 0, 4);
  return b;
}
/** A clip can wait far longer for a missing packet than the unlock can. It matters: a full picture comes only every 2 s
 * (measured 2027-01-02), asked for or not, so a hole in one smears everything until the next. */
const LATE_MS = 1500;
/** ffmpeg needs this long to open its ports. Packets wait meanwhile. */
const OPEN_MS = 500;
const canBind = (port: number) => new Promise<boolean>((yes) => {
  const s = createSocket('udp4');
  s.once('error', () => yes(false));
  s.bind(port, '127.0.0.1', () => s.close(() => yes(true)));
});
/** Each stream also uses the port after its own. Picked at random: Windows hands out the next one in line, which another
 * clip starting at the same moment would get too. */
export async function freePort(): Promise<number> {
  for (let n = 0; n < 50; n++) {
    const p = 20_000 + 2 * randomInt(12_000);
    if (await canBind(p) && await canBind(p + 1)) return p;
  }
  throw new Error('no free port');
}
/** The answer's audio and video parts, pointed at our own ports. */
export function localSdp(sdp: string, audio: number, video: number): string {
  const parts = sdp.split('\nm=').slice(1).map((s) => `m=${s}`).join('\n');
  return parts.replace(/m=audio \d+/, `m=audio ${audio}`).replace(/m=video \d+/, `m=video ${video}`).replace(/^c=IN .*$/gm, 'c=IN IP4 127.0.0.1');
}

export interface Saving { /** Throws the file away. */ drop(): void; /** Finishes the file; true when there is something in it. */ stop(): Promise<boolean>; /** Resolves once the file is full or the call is over. */ done: Promise<boolean> }
/** Starts saving at once. The file only gets its name when it is complete. */
export function saveCall(call: ClipCall, file: string, seconds: number, log: (m: string) => void = () => {}): Saving {
  const order = new Reorder(LATE_MS), held: { port: 'a' | 'v'; data: Buffer }[] = [], part = `${file}.part`, sdpFile = `${file}.sdp`;
  const sock = createSocket('udp4');
  sock.on('error', () => { /* ffmpeg stopped first */ });
  let ports: { a: number; v: number } | null = null, open = false, over = false, seenLost = 0, asked = 0, pictures = 0, stopping = false, closed = false, sound: Buffer | null = null, nudge: NodeJS.Timeout | undefined;
  let ff: ReturnType<typeof spawn> | null = null, finish!: (ok: boolean) => void;
  const done = new Promise<boolean>((r) => { finish = r; });
  const send = (port: 'a' | 'v', data: Buffer) => { if (over) return; if (open) sock.send(data, ports![port], '127.0.0.1'); else held.push({ port, data }); };
  const video = (ps: Packet[]) => {
    for (const p of ps) { if (p.header.marker) pictures++; send('v', (p as Rtp).serialize()); }
    if (over || order.lost === seenLost) return;
    seenLost = order.lost;
    if (Date.now() - asked > 500) { asked = Date.now(); call.requestKeyFrame(); }
  };
  const subs = [
    call.onVideoRtp.subscribe((p: Rtp) => video(order.push(p, Date.now()))),
    call.onAudioRtp.subscribe((p: Rtp) => send('a', sound = p.serialize())),
  ];
  const timer = setInterval(() => video(order.take(Date.now())), 20);
  const close = () => {
    clearInterval(timer); subs.forEach((s) => s.unsubscribe());
    if (over) return;
    video(order.take(Infinity));   // what was still waiting for a missing one
    over = true;
    if (pictures) log(`own clip: ${order.recovered} late packets saved, ${order.lost} lost`);
  };
  const ended = () => {
    if (closed) return;
    closed = true;
    close(); clearInterval(nudge);
    try { sock.close(); } catch { /* already */ }
    let ok = false;
    try { rmSync(sdpFile, { force: true }); ok = pictures > 0 && existsSync(part) && statSync(part).size > 0; if (ok) renameSync(part, file); else rmSync(part, { force: true }); }
    catch (e) { ok = false; log(`own clip: ${(e as Error).message}`); }
    finish(ok);
  };
  const stop = () => {
    close();
    if (!ff) { ended(); return done; }
    if (stopping || closed) return done;
    stopping = true;
    // "q" ends the file, but ffmpeg only acts on it when a packet comes, and the call is over: keep a few coming.
    try { ff.stdin!.write('q'); } catch { /* it stopped first */ }
    const p = ff;
    nudge = setInterval(() => { if (sound && open) { sound = nextOf(sound); sock.send(sound, ports!.a, '127.0.0.1'); } }, 20);
    setTimeout(() => p.kill(), 4000).unref();
    return done;
  };
  call.onCallEnded.subscribe(() => { void stop(); });
  let answered = false;
  call.connection.onCallAnswered.subscribe((sdp) => {
    if (answered || over) return;
    answered = true;
    void (async () => {
      const a = await freePort(); let v = await freePort();
      while (v === a) v = await freePort();
      if (over) return;
      ports = { a, v };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(sdpFile, localSdp(sdp, a, v));
      ff = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,udp,rtp', '-buffer_size', '8388608',
        ...(/ opus\//i.test(sdp) ? ['-acodec', 'libopus'] : []), '-f', 'sdp', '-i', sdpFile, '-t', String(seconds), '-c:v', 'copy', '-c:a', 'aac',
        // Readable even if it is cut off.
        '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000', '-f', 'mp4', part], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      ff.stdin!.on('error', () => { /* it stopped first */ });
      let said = 0;
      ff.stderr!.on('data', (d: Buffer) => { if (!over && said++ < 3) log(`own clip: ${String(d).trim().slice(0, 200)}`); });
      ff.on('error', (e) => { log(`own clip: ${e.message}`); ended(); });
      ff.on('close', ended);
      setTimeout(() => {
        if (over) return;
        // A few at a time: all at once would overrun ffmpeg's port.
        const pour = () => {
          if (over) return;
          for (const h of held.splice(0, 40)) sock.send(h.data, ports![h.port], '127.0.0.1');
          if (held.length) setTimeout(pour, 2); else open = true;
        };
        pour();
        call.requestKeyFrame();
      }, OPEN_MS);
    })().catch((e) => { log(`own clip: ${(e as Error).message}`); ended(); });
  });
  return { stop, done, drop: () => { void done.then((ok) => { if (ok) rmSync(file, { force: true }); }); void stop(); } };
}

/** Clips the door watcher leaves for the recorder, named by when their call began. */
export const DOOR_CLIP_S = 60;
const KEEP_MS = 60 * 60_000;
const listed = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []).map((n) => ({ path: join(dir, n), at: parseInt(n, 10), whole: /^\d+\.mp4$/.test(n) })).filter((f) => f.at > 0);
export function dropOldDoorClips(dir: string, now = Date.now()) {
  for (const f of listed(dir)) if (now - f.at > KEEP_MS) rmSync(f.path, { force: true });
}
/** The door watcher's clip of the visit that began at `at`: the longest, as a call that dropped was made again. */
export function doorClip(dir: string, at: number): string | null {
  const near = listed(dir).filter((f) => f.whole && f.at > at - 60_000 && f.at < at + 3 * 60_000);
  return near.map((f) => ({ ...f, size: statSync(f.path).size })).sort((a, b) => b.size - a.size)[0]?.path ?? null;
}
