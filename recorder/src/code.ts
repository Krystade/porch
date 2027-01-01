// npm -w recorder run code -- <new code>: sets the household code (min 6 characters). Changing it signs every phone out.
import { getAuth } from 'firebase-admin/auth';
import { getApps } from 'firebase-admin/app';
import { loadConfig, paths } from './config.ts';
import { Store } from './store.ts';

export const HOUSEHOLD_EMAIL = 'household@krystade-porch.firebaseapp.com';
const code = process.argv.slice(2).join(' ').trim();
if (code.length < 6) { console.error('usage: code <new household code, 6+ characters>'); process.exit(2); }
const cfg = loadConfig();
const store = new Store({ projectId: cfg.projectId, bucket: cfg.bucket, serviceAccountFile: paths.serviceAccount });
const auth = getAuth(getApps().find((a) => a.name === `porch-${cfg.projectId}`));
const existing = await auth.getUserByEmail(HOUSEHOLD_EMAIL).catch(() => null);
const user = existing ? await auth.updateUser(existing.uid, { password: code }) : await auth.createUser({ email: HOUSEHOLD_EMAIL, password: code, displayName: 'Household' });
if (existing) {
  await auth.revokeRefreshTokens(user.uid);
  // A phone that never types the new code must not go on getting alerts. The others sign up again by themselves on opening.
  await store.db.recursiveDelete(store.db.collection(`members/${user.uid}/devices`));
}
await store.db.doc(`members/${user.uid}`).set({ name: 'Household', email: HOUSEHOLD_EMAIL }, { merge: true });
console.log(existing ? 'Code changed. Every phone has to type the new one. One with Porch open right now can stay in for up to an hour.' : 'Household code set. Open https://krystade.github.io/porch/ and type it.');
process.exit(0);
