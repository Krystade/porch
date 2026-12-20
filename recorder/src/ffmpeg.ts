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
  await runFfmpeg(['-i', src, '-c', 'copy', '-movflags', '+faststart', dst]);
}
