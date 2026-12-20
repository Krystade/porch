# Porch MVP — design (2026-12-20)

## Intent
The apartment's Ring doorbell (a roommate's device) has no subscription, so Ring keeps no video history and sends no
person/package alerts. Porch records every ring and motion event itself and gives all three roommates a
home-screen app with the history and their own alerts. Ring's free features (live view, ring alerts, talk) stay in
the Ring app until Porch does live view itself (N2).

## Goals (MVP)
- Every ring and motion event → a snapshot right away and a 30 s clip with audio, kept 30 days.
- All three roommates: own login, own alert switches (rings, motion), push to their iPhone home-screen app.
- Works away from home. Old clips stay viewable when the PC is off.
- Shows when the recorder is off, so a missing visit is explained ("Not saved").

## Non-goals (MVP)
Live view, talk, detection, descriptions, Quick Replies, device controls: listed in TODO.md "Next".
Anti-goals: no strangers' faces stored, no open sign-up, no clips/keys/tokens in the public repo, no GPU use.

## Approaches considered
- **A. Firebase + GitHub Pages PWA (picked).** PC uploads; app reads Firebase; push from the PC.
- B. PC serves everything through a Cloudflare Tunnel + Access: needs a domain; history dark when the PC is off.
- C. Roommates join Tailscale: an extra app for them; fails "easy for roommates".

## Design
- **Recorder** (`recorder/`, Node 24, TypeScript run by tsx): ring-client-api 15 with a refresh token in
  `recorder/.secrets/` (gitignored; Ring rotates it, saved on every update). Subscribes to every doorbell camera's
  `onNewNotification`. Per event: Firestore `events/{id}` (status `recording`) → snapshot → Storage → push to members
  whose prefs allow that kind → `recordToFile` 30 s (ffmpeg, `-movflags faststart`) → Storage → status `ready`
  (or `failed` + reason). Overlapping events on one camera within a clip are merged into the running one.
  Heartbeat `status/recorder` every 60 s with camera model, battery, wifi. Daily cleanup deletes events > 30 days.
  The Ring side sits behind a `CameraSource` interface; tests use a fake that makes clips with ffmpeg `testsrc`.
  Runs as a hidden Scheduled Task at logon.
- **Data**: `members/{uid}` {name, email}; `members/{uid}/devices/{id}` {subscription, rings, motion};
  `events/{id}` {kind, at, camera, status, snapshot, clip, durationS, endedAt}; `status/recorder` {at, ...}.
  Storage `events/{id}/snapshot.jpg|clip.mp4`.
- **Rules**: signed-in member (members/{uid} exists) reads events, status and storage files; writes only their own
  devices. Nobody writes events/status/members/storage from a client (the PC uses the Admin SDK).
  Emulator-tested (Firestore + Storage).
- **Accounts**: `npm run invite -- <email> <name>` (Admin SDK) makes the Auth user + member doc and prints a
  password-set link to text them. The app has no sign-up.
- **Push**: Web Push (VAPID) sent by the recorder with `web-push`; keys in `.secrets`. A dead subscription (404/410)
  is deleted. iOS needs the home-screen app; the app asks only on a tap.
- **App** (`web/`, Vite + React + TS PWA at krystade.github.io/porch): mockup **B** (player + day strip) as my pick,
  pending the A/B/C pick. Tabs: Activity, Live (opens the Ring app until N2), Settings (alert switches, recorder
  status, sign out). Live updates through Firestore snapshots.

## Left to the builder
Exact merge window, heartbeat staleness threshold (3 min), thumbnail sizes, retry/backoff on upload.
