import { spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, test } from 'vitest';
import { ffmpegPath } from '../src/ffmpeg.ts';
import { doorClip, dropOldDoorClips, freePort, localSdp, saveCall } from '../src/own-clip.ts';
import { inspect } from '../src/rehearsal.ts';

interface P { header: { sequenceNumber: number; marker: boolean }; payload: Buffer; serialize(): Buffer; at: number }
let video: P[] = [], audio: P[] = [], sdp = '';
const listen = async () => { const port = await freePort(), s = createSocket('udp4'); await new Promise<void>((r) => s.bind(port, '127.0.0.1', r)); return s; };
const packet = (b: Buffer, at: number): P => ({ header: { sequenceNumber: b.readUInt16BE(2), marker: !!(b[1] & 0x80) }, payload: b.subarray(12), serialize: () => b, at });
/** Four seconds of moving picture and a tone, as the packets a call would bring. */
beforeAll(async () => {
  const v = await listen(), a = await listen(), from = [await freePort(), await freePort()], began = Date.now();
  // Its own ports too are ours to pick: left to itself ffmpeg gives up when the next one in line is taken.
  const to = (s: typeof v, n: number) => `rtp://127.0.0.1:${s.address().port}?pkt_size=1200&localrtpport=${from[n]}&localrtcpport=${from[n] + 1}`;
  v.on('message', (b) => { if (b[1] !== 200) video.push(packet(Buffer.from(b), Date.now() - began)); });
  a.on('message', (b) => { if (b[1] !== 200) audio.push(packet(Buffer.from(b), Date.now() - began)); });
  const ff = spawn(ffmpegPath(), ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc2=s=640x640:r=30:d=4', '-re', '-f', 'lavfi', '-i', 'sine=440:d=4',
    '-map', '0:v', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '120', '-bsf:v', 'dump_extra', '-f', 'rtp', to(v, 0),
    '-map', '1:a', '-c:a', 'libopus', '-ac', '2', '-f', 'rtp', to(a, 1)], { windowsHide: true });
  ff.stdout.on('data', (d) => { sdp += d; });
  await new Promise((r) => ff.on('close', r));
  await new Promise((r) => setTimeout(r, 200));
  v.close(); a.close();
  expect(video.length).toBeGreaterThan(100);
}, 30_000);

const feed = () => { const fs = new Set<(p: any) => void>(); return { subscribe: (f: (p: any) => void) => { fs.add(f); return { unsubscribe: () => fs.delete(f) }; }, send: (p: unknown) => fs.forEach((f) => f(p)) }; };
/** Plays the call back at its own pace, with each packet late by `delay` ms. */
async function play(file: string, seconds: number, delay: (n: number) => number | null, until = Infinity) {
  const v = feed(), a = feed(), end = feed();
  let asks = 0, hungUp = false;
  const call = { onVideoRtp: v, onAudioRtp: a, onCallEnded: end, connection: { onCallAnswered: { subscribe: (f: (s: string) => void) => f(sdp) } }, requestKeyFrame: () => { asks++; }, stop: () => { hungUp = true; } };
  const s = saveCall(call, file, seconds);
  video.forEach((p, n) => { const d = delay(n); if (d !== null && p.at < until) setTimeout(() => v.send(p), p.at + d); });
  audio.forEach((p) => { if (p.at < until) setTimeout(() => a.send(p), p.at); });
  await Promise.race([s.done, new Promise((r) => setTimeout(r, Math.min(until, 5500)))]);
  const t = Date.now(), ok = await s.stop();
  return { ok, asks, hungUp, took: Date.now() - t };
}
const at = () => join(mkdtempSync(join(tmpdir(), 'porch-own-')), 'x.mp4');

test.concurrent('packets that come late leave no damage, and nothing of the opening is lost', async () => {
  const file = at(), r = await play(file, 30, (n) => (n % 7 === 3 ? 120 : n % 50 === 20 ? 900 : 0));
  expect(r.ok).toBe(true);
  const l = await inspect(file);
  expect(l.bad).toBe(0);
  expect(l.seconds).toBeGreaterThan(3.7);
  expect(l.gap).toBeLessThan(0.2);
  expect(l.sound).toBeGreaterThan(-40);
  expect(readdirSync(join(file, '..'))).toEqual(['x.mp4']);
}, 20_000);
test.concurrent('a call cut short still leaves a whole file', async () => {
  const file = at();
  expect(await play(file, 30, () => 0, 2500)).toMatchObject({ ok: true, took: expect.toSatisfy((ms: number) => ms < 2000) });
  const l = await inspect(file);
  expect(l.seconds).toBeGreaterThan(1.7);
  expect(l.sound).not.toBe(null);
}, 20_000);
test.concurrent('a full file ends by itself and never hangs up the call', async () => {
  const file = at(), r = await play(file, 2, () => 0);
  expect(r).toMatchObject({ ok: true, hungUp: false });
  expect((await inspect(file)).seconds).toBeLessThan(2.3);
  await new Promise((r) => setTimeout(r, 200));   // stopped again after it ended: nothing may go wrong later
}, 20_000);
test.concurrent('asks for a full picture when one is lost for good, and a call without video leaves no file', async () => {
  const lossy = await play(at(), 30, (n) => (n === 60 ? null : 0));
  expect(lossy.asks).toBe(2);   // the opening one, and the lost one
  const file = at();
  expect((await play(file, 30, () => null, 1500)).ok).toBe(false);
  expect(existsSync(file)).toBe(false);
}, 30_000);

test("finds the visit's clip, the longest when a call was made twice, and drops old ones", () => {
  const dir = mkdtempSync(join(tmpdir(), 'porch-door-')), t = 1_800_000_000_000;
  const put = (ms: number, size: number, ext = '.mp4') => writeFileSync(join(dir, `${ms}${ext}`), 'x'.repeat(size));
  put(t + 7_000, 5); put(t + 12_000, 50); put(t + 9_000, 900, '.mp4.part'); put(t - 90_000, 900); put(t + 4 * 60_000, 900);
  expect(doorClip(dir, t)).toBe(join(dir, `${t + 12_000}.mp4`));
  expect(doorClip(join(dir, 'none'), t)).toBe(null);
  dropOldDoorClips(dir, t + 60 * 60_000 + 8_000);
  expect(readdirSync(dir).sort()).toEqual([`${t + 9_000}.mp4.part`, `${t + 12_000}.mp4`, `${t + 4 * 60_000}.mp4`].sort());
});
test('points the answer at our own ports', () => {
  const s = localSdp('v=0\r\no=x\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=rtpmap:111 opus/48000/2\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nc=IN IP4 0.0.0.0\r\n', 5000, 5002);
  expect(s).toMatch(/^m=audio 5000 UDP/); expect(s).toMatch(/\nm=video 5002 UDP/); expect(s).not.toContain('0.0.0.0'); expect(s).not.toContain('v=0');
});
