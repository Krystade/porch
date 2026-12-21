import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './config.ts';

/** ffmpeg from FFMPEG, else the path install-task.ps1 saved in config.json, else a winget Gyan.FFmpeg install, else PATH.
 * The saved path is what the Scheduled Task relies on: it runs without a logon (S4U), where LOCALAPPDATA and the user's
 * PATH, through which winget's ffmpeg is found, may not be set. */
export function ffmpegPath(o: { env?: NodeJS.ProcessEnv; configFile?: string } = {}): string {
  const env = o.env ?? process.env;
  if (env.FFMPEG) return env.FFMPEG;
  try {
    const saved = JSON.parse(readFileSync(o.configFile ?? paths.config, 'utf8')).ffmpeg;
    if (typeof saved === 'string' && existsSync(saved)) return saved;
  } catch { /* no config yet */ }
  return findFfmpeg(env, false);   // spawn looks ffmpeg up on PATH itself
}

/** Looks for ffmpeg the way an interactive session can: FFMPEG, winget's per-user packages, then PATH (full path when
 * `where` finds it). */
export function findFfmpeg(env: NodeJS.ProcessEnv = process.env, where = true): string {
  if (env.FFMPEG) return env.FFMPEG;
  const pkgs = join(env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const d of readdirSync(pkgs).filter((n) => n.startsWith('Gyan.FFmpeg'))) {
      for (const b of readdirSync(join(pkgs, d))) {
        const exe = join(pkgs, d, b, 'bin', 'ffmpeg.exe');
        if (existsSync(exe)) return exe;
      }
    }
  } catch { /* not Windows or no winget */ }
  if (where && process.platform === 'win32') {
    const w = spawnSync('where.exe', ['ffmpeg'], { encoding: 'utf8', env, windowsHide: true });
    const hit = w.status === 0 ? w.stdout.split(/\r?\n/).find((l) => l.trim()) : undefined;
    if (hit) return hit.trim();
  }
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
