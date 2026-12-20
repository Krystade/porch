// Everything secret lives in recorder/.secrets (gitignored): config.json, service-account.json, ring-token.txt.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SECRETS = process.env.PORCH_SECRETS ?? join(ROOT, '.secrets');
export const paths = {
  config: join(SECRETS, 'config.json'),
  serviceAccount: join(SECRETS, 'service-account.json'),
  ringToken: join(SECRETS, 'ring-token.txt'),
  log: join(SECRETS, 'recorder.log'),
  tmp: join(ROOT, 'clips'),
};
export interface Config {
  projectId: string; bucket: string; appUrl: string;
  vapid?: { publicKey: string; privateKey: string; subject: string };
  clipSeconds?: number; retentionDays?: number;
}
export function loadConfig(): Config {
  if (!existsSync(paths.config)) throw new Error(`missing ${paths.config}`);
  return JSON.parse(readFileSync(paths.config, 'utf8'));
}
export function saveConfig(c: Config) {
  mkdirSync(SECRETS, { recursive: true });
  writeFileSync(paths.config, JSON.stringify(c, null, 2));
}
