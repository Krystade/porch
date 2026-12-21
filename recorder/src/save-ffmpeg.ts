// Run by install-task.ps1, as the user installing the task: finds ffmpeg here (winget puts it under this user's
// LOCALAPPDATA) and saves its full path in config.json, so the task finds it whatever environment it gets (S4U).
import { existsSync } from 'node:fs';
import { loadConfig, paths, saveConfig } from './config.ts';
import { findFfmpeg } from './ffmpeg.ts';

const exe = findFfmpeg();
if (!existsSync(exe)) {
  console.error(`ffmpeg not found (looked at FFMPEG, winget's Gyan.FFmpeg and PATH): install it with "winget install Gyan.FFmpeg" or set FFMPEG`);
  process.exit(1);
}
saveConfig({ ...loadConfig(), ffmpeg: exe });
console.log(`ffmpeg: ${exe} (saved in ${paths.config})`);
