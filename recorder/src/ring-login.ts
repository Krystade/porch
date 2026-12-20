// One-time: sign in to Ring (email, password, 2FA code) and save the refresh token for the recorder.
// The package doesn't export its login helper, so load it by file path.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { paths } from './config.ts';

const libDir = dirname(createRequire(import.meta.url).resolve('ring-client-api'));   // .../lib/index.js
const { acquireRefreshToken } = await import(pathToFileURL(join(libDir, 'refresh-token.js')).href);
const token: string = await acquireRefreshToken();
mkdirSync(dirname(paths.ringToken), { recursive: true });
writeFileSync(paths.ringToken, token);
console.log(`Saved. The recorder can sign in to Ring now (${paths.ringToken}).`);
