// Run under tsx (as the recorder is): encrypts a made-up push the way Ring does and prints what the push library reads.
import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const need = createRequire(import.meta.url);
const entry = createRequire(need.resolve('ring-client-api')).resolve('@eneris/push-receiver');
const push = createRequire(entry);
const decrypt = push(join(dirname(entry), 'utils/decrypt.js')).default, ece = push('http_ece');
const ours = createECDH('prime256v1'), theirs = createECDH('prime256v1');
ours.generateKeys(); theirs.generateKeys();
const authSecret = randomBytes(16).toString('base64'), salt = randomBytes(16).toString('base64url');
const rawData = (ece.encrypt ?? ece.default.encrypt)(Buffer.from(JSON.stringify({ data: { hello: 'porch' } })),
  { version: 'aesgcm', authSecret, dh: ours.getPublicKey('base64url'), privateKey: theirs, salt });
const out = decrypt({ rawData, appData: [
  { key: 'crypto-key', value: `dh=${theirs.getPublicKey('base64url')}; p256ecdsa=unused` },
  { key: 'encryption', value: `salt=${salt}` },
] }, { privateKey: ours.getPrivateKey('base64'), authSecret });
console.log(JSON.stringify(out));
