// The doorbell's live video as pictures, sooner and cleaner than the Ring library's own way of handing it to ffmpeg.
// The doorbell's Wi-Fi loses packets; they are sent again, but ffmpeg had already moved on, and every loss smeared the
// picture until the next full one, up to 4 s later. Here packets are put back in order first, waiting a moment for the
// missing ones. ffmpeg is also started before the call instead of after its answer.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { ffmpegPath } from './ffmpeg.ts';
import { FRAME, FrameCutter } from './frames.ts';
import { TWO_VIEWS, type View, split } from './hall.ts';

export interface Packet { header: { sequenceNumber: number; marker: boolean }; payload: Buffer }
/** How long a missing packet holds the picture up. Asking for it again and getting it takes a round trip or two. */
export const WAIT_MS = 250;
/** Until the first picture shows, much longer: without all of it nothing shows until the next full one, 2 s later. */
export const OPEN_WAIT_MS = 1500;
const after = (a: number, b: number) => (a - b + 0x10000 + 0x8000) % 0x10000 - 0x8000;   // sequence numbers wrap at 65536

/** Puts packets back in order. `lost` is how many were given up on just before the ones returned. */
export class Reorder {
  private next: number | null = null;
  private held = new Map<number, { p: Packet; at: number }>();
  recovered = 0; lost = 0;
  constructor(public waitMs = WAIT_MS) {}
  push(p: Packet, now: number): Packet[] {
    const n = p.header.sequenceNumber;
    this.next ??= n;
    if (after(n, this.next) < 0 || this.held.has(n)) return [];   // a copy, or too late
    if ([...this.held.keys()].some((k) => after(k, n) > 0)) this.recovered++;
    this.held.set(n, { p, at: now });
    return this.take(now);
  }
  /** Also called on a timer: a gap must not wait for the next packet to be given up on. */
  take(now: number): Packet[] {
    const out: Packet[] = [];
    while (this.held.size) {
      const h = this.held.get(this.next!);
      if (h) { out.push(h.p); this.held.delete(this.next!); this.next = (this.next! + 1) & 0xffff; continue; }
      let first = -1, oldest = Infinity;
      for (const [k, v] of this.held) { if (first < 0 || after(k, first) < 0) first = k; oldest = Math.min(oldest, v.at); }
      if (now - oldest < this.waitMs) break;
      this.lost += after(first, this.next!);
      this.next = first;
    }
    return out;
  }
}

const START = Buffer.from([0, 0, 0, 1]);
/** Says "this picture is complete", so ffmpeg needn't wait for the next one to find out. */
const END = Buffer.from([0, 0, 0, 1, 9, 0xf0]);
/** Turns H.264 packets into the plain stream ffmpeg reads. A piece whose start or middle is missing is left out. */
export class Unpack {
  private parts: Buffer[] | null = null;
  private last: number | null = null;
  push(p: Packet): Buffer {
    const out: Buffer[] = [], b = p.payload, n = p.header.sequenceNumber;
    if (this.last !== null && n !== ((this.last + 1) & 0xffff)) this.parts = null;
    this.last = n;
    const kind = b.length ? b[0] & 31 : 0;
    if (kind >= 1 && kind <= 23) out.push(START, b);
    else if (kind === 24) for (let i = 1; i + 2 <= b.length;) { const len = b.readUInt16BE(i); if (!len || i + 2 + len > b.length) break; out.push(START, b.subarray(i + 2, i + 2 + len)); i += 2 + len; }
    else if (kind === 28 && b.length > 2) {
      if (b[1] & 0x80) this.parts = [START, Buffer.from([(b[0] & 0xe0) | (b[1] & 31)])];
      this.parts?.push(b.subarray(2));
      if (b[1] & 0x40 && this.parts) { out.push(...this.parts); this.parts = null; }
    }
    if (p.header.marker) out.push(END);
    return Buffer.concat(out);
  }
}

/** The settings some doorbells send only in the call's answer. */
export function settings(sdp: string): Buffer {
  const sets = sdp.match(/sprop-parameter-sets=([^;\s]+)/)?.[1];
  return Buffer.concat((sets?.split(',') ?? []).flatMap((s) => [START, Buffer.from(s, 'base64')]));
}

/** What is used of ring-client-api's live call. */
export interface Call {
  onVideoRtp: { subscribe(f: (p: any) => void): { unsubscribe(): void } };
  onCallEnded: { subscribe(f: () => void): unknown };
  connection: { onCallAnswered: { subscribe(f: (sdp: string) => void): unknown } };
  requestKeyFrame(): void;
}
/** Every third picture: about 8 a second. */
const EVERY = 3;
export class LiveVideo {
  readonly order = new Reorder(OPEN_WAIT_MS);
  private ff; private unpack = new Unpack(); private timer: NodeJS.Timeout | undefined; private asked = 0; private sub: { unsubscribe(): void } | null = null;
  constructor(onFrames: (f: View[]) => void, log: (m: string) => void) {
    const cut = new FrameCutter(FRAME, 2 * FRAME);
    this.ff = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'level+info', '-probesize', '32', '-analyzeduration', '0', '-flags', 'low_delay', '-f', 'h264', '-i', 'pipe:0',
      '-an', '-vf', `select=not(mod(n\\,${EVERY})),${TWO_VIEWS}`,
      '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-flush_packets', '1', 'pipe:1'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.ff.on('error', (e) => log(`ffmpeg: ${e.message}`));
    this.ff.stdin.on('error', () => { /* it stopped first */ });
    this.ff.stdout.on('data', (b: Buffer) => { const got = cut.push(b); if (got.length) { this.order.waitMs = WAIT_MS; onFrames(got.map(split)); } });
    let said = 0, sized = '';
    createInterface({ input: this.ff.stderr }).on('line', (l) => {
      const size = l.match(/\[info\].*Video: h264.*?, (\d{3,4}x\d{3,4})/)?.[1];
      if (size && size !== sized) log(`the doorbell sends ${sized = size}`);
      if (!this.over && /\[(error|fatal|panic)\]/.test(l) && said++ < 5) log(`ffmpeg: ${l.trim().slice(0, 200)}`);
    });
  }
  attach(call: Call) {
    call.connection.onCallAnswered.subscribe((sdp) => { const s = settings(sdp); if (s.length) this.write(s); });
    this.sub = call.onVideoRtp.subscribe((p) => this.feed(this.order.push(p, Date.now()), call));
    this.timer = setInterval(() => this.feed(this.order.take(Date.now()), call), 20);
    call.onCallEnded.subscribe(() => this.stop());
  }
  private seenLost = 0; private over = false;
  private feed(ps: Packet[], call: Call) {
    if (ps.length) this.write(Buffer.concat(ps.map((p) => this.unpack.push(p))));
    if (this.order.lost === this.seenLost) return;
    // Gone for good: the picture stays damaged until a full one comes, so ask for one now.
    this.seenLost = this.order.lost;
    if (Date.now() - this.asked > 500) { this.asked = Date.now(); call.requestKeyFrame(); }
  }
  private write(b: Buffer) { if (b.length && this.ff.stdin.writable) this.ff.stdin.write(b); }
  stop() { this.over = true; clearInterval(this.timer); this.sub?.unsubscribe(); this.ff.stdin.destroy(); this.ff.kill(); }
}
