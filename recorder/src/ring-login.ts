// One-time: sign in to Ring (email, password, 2FA code) and save the refresh token for the recorder.
//   npm -w recorder run ring-login            the recorder's own token (restart the recorder afterwards)
//   npm -w recorder run ring-login -- probe   a separate token for push-probe; the running recorder isn't touched
import { paths } from './config.ts';
import { ringLogin } from './ring-auth.ts';

const probe = process.argv.includes('probe');
const file = probe ? paths.probeToken : paths.ringToken;
try { await ringLogin(file, probe ? 'Porch push test' : undefined); }
catch (e) { console.error(`Ring refused the sign-in: ${(e as Error).message}`); process.exit(1); }
console.log(`Saved (${file}).`);
process.exit(0);
