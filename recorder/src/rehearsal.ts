// The rehearsal: while Ring still saves its own recordings, the next few visits are recorded through Porch too, and the
// two are compared. What people see stays Ring's. Both files stay on this PC, in clips/rehearsal.
//   echo 5 > .secrets/rehearse-recording   rehearse the next 5 visits
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ffmpegPath } from './ffmpeg.ts';

/** Takes one visit off the count; false when there are none left. */
export function takeRehearsal(file: string): boolean {
  if (!existsSync(file)) return false;
  const left = parseInt(readFileSync(file, 'utf8'), 10) || 0;
  if (left > 1) writeFileSync(file, String(left - 1)); else rmSync(file, { force: true });
  return left > 0;
}

export interface Look { seconds: number; /** Longest stretch without a new picture. */ gap: number; /** Damaged pictures. */ bad: number; /** Average loudness in dB; null without sound. */ sound: number | null }
/** Reads ffmpeg's report of a whole file played through showinfo and volumedetect. */
export function readLook(report: string): Look {
  const times = [...report.matchAll(/showinfo.* pts_time:\s*([\d.]+)/g)].map((m) => +m[1]);
  let gap = 0;
  times.forEach((t, i) => { if (i) gap = Math.max(gap, t - times[i - 1]); });
  const loud = report.match(/mean_volume:\s*(-?[\d.]+) dB/)?.[1];
  return { seconds: times.length ? times[times.length - 1] - times[0] : 0, gap, bad: (report.match(/error while decoding|concealing/g) ?? []).length, sound: loud == null ? null : +loud };
}
export function inspect(file: string): Promise<Look> {
  return new Promise((yes, no) => {
    const p = spawn(ffmpegPath(), ['-hide_banner', '-nostats', '-threads', '2', '-i', file, '-vf', 'scale=160:-2,showinfo', '-af', 'volumedetect', '-f', 'null', '-'], { windowsHide: true });
    let all = '';
    p.stderr.on('data', (d) => { all += d; });
    p.on('error', no);
    p.on('close', () => yes(readLook(all)));
  });
}
const said = (l: Look) => `${l.seconds.toFixed(1)} s, longest freeze ${l.gap.toFixed(1)} s, ${l.bad} damaged, ${l.sound == null ? 'NO SOUND' : `sound ${l.sound.toFixed(0)} dB`}`;

/** Keeps Ring's file beside Porch's and says how they differ. */
export async function compare(dir: string, ring: Promise<string | null>, own: Promise<{ file: string; note: string }>): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const [r, o] = await Promise.all([ring, own]);
  const mine = existsSync(o.file) ? said(await inspect(o.file)) : 'NO VIDEO';
  return `Porch: ${o.note}, ${mine} | Ring: ${r && existsSync(r) ? said(await inspect(r)) : 'no recording'}`;
}
export const keep = (from: string, dir: string) => { mkdirSync(dir, { recursive: true }); const to = join(dir, 'ring.mp4'); copyFileSync(from, to); return to; };
