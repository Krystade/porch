import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** ffmpeg from FFMPEG, else a winget Gyan.FFmpeg install, else PATH. */
export function ffmpegPath(): string {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const pkgs = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const d of readdirSync(pkgs).filter((n) => n.startsWith('Gyan.FFmpeg'))) {
      for (const b of readdirSync(join(pkgs, d))) {
        const exe = join(pkgs, d, b, 'bin', 'ffmpeg.exe');
        if (existsSync(exe)) return exe;
      }
    }
  } catch { /* not Windows or no winget */ }
  return 'ffmpeg';
}

/** ffmpeg's per-second progress and RTP packet-loss chatter (ring-client-api forwards its recorder's stderr): kept out of
 * recorder.log, where one clip used to add ~16 KB of it. */
const NOISE = /(^|\s)frame=\s*\d|^\s*size=\s*\d|RTP: missed|max delay reached|Last message repeated|^\s*video:\d+\S* audio:/;
export const isFfmpegNoise = (line: string) => NOISE.test(line);

export function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${err.trim().slice(-400)}`))));
  });
}

/** Moves the mp4 index to the front so phones start playing before the whole clip downloads. */
export async function faststart(src: string, dst: string): Promise<void> {
  // Ring sends 1920x1920 at ~4 Mbps (~16 MB per 30 s). 960 px at CRF 27 is plenty on a phone and ~1/8 the size.
  await runFfmpeg(['-i', src, '-vf', 'scale=960:-2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', dst]);
}
