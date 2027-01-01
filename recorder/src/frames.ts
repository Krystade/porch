import { spawn } from 'node:child_process';
import { ffmpegPath } from './ffmpeg.ts';
import type { Frame } from './faces.ts';

export const FRAME = 960;
/** ffmpeg's video output for frames as raw pixels: `fps` a second, fitted into a FRAME px square. */
export const rawVideo = (fps: number) => ['-an', '-vf', `fps=${fps},scale=${FRAME}:${FRAME}:force_original_aspect_ratio=decrease,pad=${FRAME}:${FRAME}:0:0`,
  '-pix_fmt', 'rgb24', '-f', 'rawvideo'];

/** Cuts ffmpeg's raw output back into frames. */
export class FrameCutter {
  private buf: Buffer; private have = 0; private bytes: number;
  constructor(private size = FRAME, private height = size) { this.bytes = size * height * 3; this.buf = Buffer.alloc(this.bytes); }
  push(chunk: Buffer): Frame[] {
    const out: Frame[] = [];
    for (let i = 0; i < chunk.length;) {
      const n = Math.min(this.bytes - this.have, chunk.length - i);
      chunk.copy(this.buf, this.have, i, i + n);
      this.have += n; i += n;
      if (this.have === this.bytes) { out.push({ data: this.buf, width: this.size, height: this.height }); this.buf = Buffer.alloc(this.bytes); this.have = 0; }
    }
    return out;
  }
}

/** A saved video's frames, in memory only. */
export async function* frames(input: string, { fps = 4 } = {}): AsyncGenerator<Frame> {
  const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', input, ...rawVideo(fps), '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const gone = new Promise<void>((r) => { p.once('close', () => r()); p.once('error', () => r()); });
  const failed = new Promise<never>((_, no) => p.once('error', no));
  failed.catch(() => {});
  const cut = new FrameCutter();
  try {
    const it = p.stdout[Symbol.asyncIterator]();
    for (;;) {
      const { value, done } = await Promise.race([it.next(), failed]);
      if (done) return;
      yield* cut.push(value);
    }
  } finally { p.kill(); await gone; }   // Windows keeps the file locked until ffmpeg is really gone
}
