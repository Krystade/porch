export interface Env {
  /** Firebase project whose Firestore holds status/recorder and the devices. */
  FIREBASE_PROJECT: string;
  /** Where a tap on the alert lands. */
  APP_URL: string;
  /** Secret: the recorder's service-account JSON (recorder/.secrets/service-account.json). */
  SERVICE_ACCOUNT?: string;
  /** Secrets: the recorder's VAPID pair, base64url as web-push stores it (recorder/.secrets/config.json → vapid). */
  VAPID_PUBLIC?: string;
  VAPID_PRIVATE?: string;
  /** Secret: the VAPID `sub` (a URL or mailto:). */
  VAPID_SUBJECT?: string;
  /** Secret: what a phone sends with "I'm home" (recorder/.secrets/home-token.txt). Without it, POST /home is off. */
  HOME_TOKEN?: string;
}
