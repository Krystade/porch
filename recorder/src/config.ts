// Everything secret lives in recorder/.secrets (gitignored): config.json, service-account.json, ring-token.txt (+ .bak, the
// copy before the last rotation), recorder.log (+ .1-.3, rotated at 10 MB).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SECRETS = process.env.PORCH_SECRETS ?? join(ROOT, '.secrets');
export const paths = {
  config: join(SECRETS, 'config.json'),
  serviceAccount: join(SECRETS, 'service-account.json'),
  ringToken: join(SECRETS, 'ring-token.txt'),
  probeToken: join(SECRETS, 'ring-probe-token.txt'),
  probeLog: join(SECRETS, 'push-probe.log'),
  phoneLog: join(SECRETS, 'phone-probe.log'),
  residents: join(SECRETS, 'residents.json'),
  shutViews: join(SECRETS, 'shut-views.json'),
  people: join(SECRETS, 'people'),
  joins: join(SECRETS, 'wifi-joins.log'),
  doorLog: join(SECRETS, 'door-trial.log'),
  doorUpdate: join(SECRETS, 'door-update'),
  recorderUpdate: join(SECRETS, 'recorder-update'),
  callTest: join(SECRETS, 'call-test'),
  rehearse: join(SECRETS, 'rehearse-recording'),
  lockStatus: join(SECRETS, 'lock-status.txt'),
  lockTest: join(SECRETS, 'lock-test.log'),
  doorSwitch: join(SECRETS, 'door-unlock.json'),
  smartrent: join(SECRETS, 'smartrent-session.json'),
  /** There while a door unlocked by Porch waits to be locked again. */
  relock: join(SECRETS, 'relock.json'),
  lockBattery: join(SECRETS, 'lock-battery.json'),
  doorbellBattery: join(SECRETS, 'doorbell-battery.json'),
  doorbellOffline: join(SECRETS, 'doorbell-offline.json'),
  log: join(SECRETS, 'recorder.log'),
  tmp: join(ROOT, 'clips'),
  /** The door watcher's own video of visits that may unlock, for the recorder to pick up. */
  doorClips: join(ROOT, 'clips', 'door'),
};
export interface Config {
  projectId: string; bucket: string; appUrl: string;
  vapid?: { publicKey: string; privateKey: string; subject: string };
  clipSeconds?: number;
  /** Unkept clips are deleted oldest-first past this (default 3 GB); kept clips may use keptGB more (default 1 GB).
   * Together 4 GB: 1 GB under Firebase's 5 GB no-cost storage. */
  rollingGB?: number; keptGB?: number; maxDays?: number;
  /** Full path to ffmpeg.exe, saved by install-task.ps1 (see ffmpegPath). */
  ffmpeg?: string;
}
export function loadConfig(): Config {
  if (!existsSync(paths.config)) throw new Error(`missing ${paths.config}`);
  return JSON.parse(readFileSync(paths.config, 'utf8'));
}
export function saveConfig(c: Config) {
  mkdirSync(SECRETS, { recursive: true });
  writeFileSync(paths.config, JSON.stringify(c, null, 2));
}
