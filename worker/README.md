# Porch watchdog (Cloudflare Worker)

Every 5 minutes it reads `status/recorder` in Firestore (`krystade-porch`). The recorder PC rewrites that doc's `at` (ms) every minute.

- If `at` is more than **10 minutes** old and the watchdog doesn't already know it's down, it sends one push: **"Porch is offline"**, with the body "The recorder hasn't checked in since 2:39 AM." The time is in America/Los_Angeles. The weekday is added when the last check-in was on an earlier day.
- When the heartbeat returns it sends **"Porch is back online"**, with the body "Offline 7 h 50 m." This is only sent if the offline alert reached someone.
- Its state is kept in `status/watchdog` as `{ state: 'up' | 'down', since, notifiedAt }`. While down, `since` is the last heartbeat. While up, it is when the recorder came back. If an offline alert reaches no device, `notifiedAt` stays null and the alert is retried on the next tick.
- **Recipients:** only `members/{uid}/devices/{id}` docs with `offlineAlerts == true`. A subscription whose push service answers 404/410 is deleted.
- It pushes with the recorder's own VAPID pair, so existing subscriptions accept it. Both alerts share the tag `porch-recorder`, so "back online" replaces "offline" on the phone.
- HTTP: `GET /` → `ok`, and `POST /home?how=arrive|carplay|bluetooth|wifi|test` with `Authorization: Bearer <HOME_TOKEN>`: a phone saying it is home, over cellular. A trial that only writes `homes/{ms}` = `{ at, how }`. Nothing reads it, and no member can (the rules don't name it). A wrong token gets a 404.

## Secrets

| Secret | From |
|---|---|
| `SERVICE_ACCOUNT` | `recorder/.secrets/service-account.json` (the whole JSON) |
| `VAPID_PUBLIC` | `recorder/.secrets/config.json` → `vapid.publicKey` |
| `VAPID_PRIVATE` | `recorder/.secrets/config.json` → `vapid.privateKey` |
| `VAPID_SUBJECT` | `recorder/.secrets/config.json` → `vapid.subject` |
| `HOME_TOKEN` | `recorder/.secrets/home-token.txt`, put by hand: `npx wrangler secret put HOME_TOKEN < ../recorder/.secrets/home-token.txt` |

`npm run setup-secrets` reads them and pipes each one to `wrangler secret put` on stdin. It never prints a value. Use `-- --dry-run` to check the files without storing anything. It also checks that the VAPID private key matches the public key.

## Deploy

```sh
cd worker
npm install
npx wrangler login
npm run deploy          # wrangler deploy: creates porch-watchdog with the */5 cron
npm run setup-secrets   # then the four secrets
```

Until the secrets are set, each tick logs "missing or malformed secrets" and does nothing. Logs: `npx wrangler tail porch-watchdog`.

## Develop

`npm run typecheck`, `npm test` (vitest, Node). `npm run dev` runs `wrangler dev --test-scheduled`. Then `curl "http://localhost:8787/__scheduled"` fires one tick. That tick uses the real Firestore and real push, so it needs the secrets in `.dev.vars`, which is gitignored.
