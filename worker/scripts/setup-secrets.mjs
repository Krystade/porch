#!/usr/bin/env node
// One-time setup, run by the owner from worker/ after `npx wrangler login` and the first `npx wrangler deploy`:
//
//   npm run setup-secrets            (or: npm run setup-secrets -- --dry-run)
//
// Reads the recorder's own secrets (recorder/.secrets, or $PORCH_SECRETS like the recorder) and pipes each into
// `wrangler secret put` on stdin. No value is printed, logged or written anywhere:
//   SERVICE_ACCOUNT  service-account.json (minified)
//   VAPID_PUBLIC     config.json → vapid.publicKey
//   VAPID_PRIVATE    config.json → vapid.privateKey
//   VAPID_SUBJECT    config.json → vapid.subject
// The worker must push with the recorder's VAPID pair: the phones' subscriptions were made with its public key.
// --dry-run checks everything and stores nothing.
import { spawnSync } from 'node:child_process';
import { createECDH } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dry = process.argv.includes('--dry-run');
const dir = process.env.PORCH_SECRETS ?? fileURLToPath(new URL('../../recorder/.secrets/', import.meta.url));
const fail = (msg) => { console.error(`\n✗ ${msg}`); process.exit(1); };
const read = (name) => {
  const p = join(dir, name);
  if (!existsSync(p)) fail(`missing ${p}`);
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { fail(`${p} is not valid JSON`); }
};

const sa = read('service-account.json');
if (typeof sa.client_email !== 'string' || typeof sa.private_key !== 'string' || !sa.private_key.includes('PRIVATE KEY')) fail('service-account.json has no client_email/private_key.');
if (sa.project_id !== 'krystade-porch') fail(`service-account.json is for project ${sa.project_id}, not krystade-porch.`);

const { vapid } = read('config.json');
if (!vapid?.publicKey || !vapid?.privateKey || !vapid?.subject) fail('config.json has no vapid { publicKey, privateKey, subject } (run `npm -w recorder run vapid`).');
if (!/^(https:|mailto:)/.test(vapid.subject)) fail('vapid.subject must be an https: or mailto: URL.');
let derived;
try {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(vapid.privateKey, 'base64url'));
  derived = ecdh.getPublicKey().toString('base64url');
} catch { fail('vapid.privateKey is not a P-256 private key.'); }
if (derived !== vapid.publicKey) fail("vapid.privateKey doesn't match vapid.publicKey; nothing was stored.");

const secrets = [
  ['SERVICE_ACCOUNT', JSON.stringify(sa)],
  ['VAPID_PUBLIC', vapid.publicKey],
  ['VAPID_PRIVATE', vapid.privateKey],
  ['VAPID_SUBJECT', vapid.subject],
];
for (const [name, value] of secrets) {
  if (dry) { console.log(`Dry run: would store ${name} (not shown).`); continue; }
  console.log(`Storing ${name}…`);
  // stdin carries the value; wrangler's own output never contains it.
  const put = spawnSync(`npx wrangler secret put ${name}`, { shell: true, input: value, stdio: ['pipe', 'inherit', 'inherit'] });
  if (put.status !== 0) fail(`wrangler secret put ${name} failed. Did \`npx wrangler login\` and \`npx wrangler deploy\` run first?`);
}
console.log(dry ? '\nDry run done: all four values are present and the VAPID pair matches.' : '\nAll four secrets stored. The next cron tick (within 5 minutes) uses them.');
