# Porch

A subscription-free history for a Ring doorbell. A PC at home records every ring and motion event (30 s clip +
snapshot) through [ring-client-api](https://github.com/dgreif/ring) and uploads it to Firebase; everyone in the
household opens **https://krystade.github.io/porch/** as a home-screen app to watch visits and get their own alerts.

- `recorder/` — the always-on Node service (Ring → ffmpeg → Firebase Storage/Firestore → Web Push).
- `web/` — the PWA (Vite + React + TS).
- `firestore.rules`, `storage.rules` — only invited members read; only the PC writes.

## Setup (once)
1. Firebase project on the Blaze plan (Storage needs it; usage stays inside the no-cost tier), Email/Password sign-in on,
   Firestore + Storage created, rules deployed: `npx firebase deploy --only firestore:rules,storage`.
2. Service account key → `recorder/.secrets/service-account.json`. `recorder/.secrets/config.json` holds the project,
   bucket and app URL; `npm -w recorder run vapid` adds the push keys.
3. The doorbell's owner adds the PC's Ring login as a Shared User; then `npm -w recorder run ring-login` (email,
   password, 2FA code).
4. `npm -w recorder run invite -- person@example.com "Name"` for each person; send them the printed link.
5. `npm -w recorder start` (or the Scheduled Task) keeps it running.

## Tests
`npm run test:rules` · `npm run test:recorder` · `npm -w web test` · `npm run e2e` · `npm run build && npm -w web run e2e:build`
(the built app under its CSP, no network) · `npm run shots` (phone renders).
All run on the Firebase emulators with synthetic data and a fake camera. CI (`.github/workflows/deploy.yml`) runs all of
them plus `tsc` on web, the service worker and the recorder; GitHub Pages and the rules deploy only after they pass.

## CI secret for rule deploys
CI deploys `firestore.rules` and `storage.rules` from `main` when the repo secret `FIREBASE_SERVICE_ACCOUNT` holds a
service-account JSON key for a deploy-only account (Firebase Rules Admin; add Firebase Viewer if the deploy reports a permission error). Without it the
job warns and skips, and rules must be deployed by hand as in Setup step 1. (`FIREBASE_TOKEN` from
`firebase login:ci` also works but is deprecated.)

## Hardening (console, once)
- Authentication → Settings: turn off **create (sign-up)**, so nobody but the PC can make an account.
- Identity Platform → reCAPTCHA: turn on email/password protection (enforce). It is invisible and the web app's CSP
  already allows it; it slows down anyone guessing the household code.
- Use a household code of 12+ random characters (`npm -w recorder run code -- <code>`).

## Listening (optional, local)
Sound labels (knock, dog, voices, shouting, glass breaking) and transcripts of rings run on the PC's CPU with
[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx); audio never leaves the PC. Put the models in `recorder/.models/`:
`sherpa-onnx-ced-small-audio-tagging-2024-04-19` (release `audio-tagging-models`) and
`sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming` (release `asr-models`). Without them the recorder skips listening.
