// The watchdog's decisions, with no I/O: is the recorder down, is that news, and what does the alert say.

/** Past this long without a heartbeat (the recorder writes one a minute), the recorder counts as down. */
export const STALE_MS = 10 * 60_000;
export const TZ = 'America/Los_Angeles';

/** status/recorder as the recorder writes it: `at` every minute; `startedAt` when the process started. */
export interface Beat { at: number; startedAt?: number }

/**
 * status/watchdog. `since`: while down, the last heartbeat before it stopped; while up, when it came back.
 * `notifiedAt`: when the alert for this state reached at least one device; null while it hasn't (retried each tick).
 */
export interface Watchdog { state: 'up' | 'down'; since: number; notifiedAt: number | null }

export interface Alert { title: string; body: string }

export interface Decision {
  /** The state to store. Equal to the previous one when nothing changed. */
  next: Watchdog | null;
  /** The push to send now, if any. On delivery `next.notifiedAt` becomes now; otherwise it stays null. */
  alert: Alert | null;
}

const clean = (s: string) => s.replace(/[\u202f\u00a0]/g, ' ');
const dayKey = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

/** "2:39 AM" in Pacific time; with the weekday ("Sat 11:58 PM") when it isn't the same Pacific day as `now`. */
export function pacificTime(ms: number, now: number): string {
  const time = clean(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(ms));
  if (dayKey(ms) === dayKey(now)) return time;
  return `${new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(ms)} ${time}`;
}

/** "7 h 50 m", "3 h", "12 m" (rounded to the minute, never below 1 m). */
export function duration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(total / 60), m = total % 60;
  if (!h) return `${m} m`;
  return m ? `${h} h ${m} m` : `${h} h`;
}

export const offlineAlert = (lastBeat: number, now: number): Alert =>
  ({ title: 'Porch is offline', body: `The recorder hasn't checked in since ${pacificTime(lastBeat, now)}.` });
export const onlineAlert = (downFor: number): Alert =>
  ({ title: 'Porch is back online', body: `Offline ${duration(downFor)}.` });

/** One thing that is watched: how long without a sign counts as down, and what is said about it. */
export interface Watch { tag: string; staleMs: number; down: (since: number, now: number) => Alert; up: (downFor: number) => Alert }
export const RECORDER: Watch = { tag: 'porch-recorder', staleMs: STALE_MS, down: offlineAlert, up: onlineAlert };
/** The program that looks for faces and works the lock, apart from the recorder. */
export const DOOR: Watch = {
  // Later than the recorder's: with the PC off both stop, and the door may have written up to a minute earlier.
  tag: 'porch-door', staleMs: STALE_MS + 2 * 60_000,
  down: (since, now) => ({ title: 'The door unlock stopped', body: `Use your code. No sign of it since ${pacificTime(since, now)}; the recorder is still on.` }),
  up: (downFor) => ({ title: 'The door unlock is back', body: `It was off for ${duration(downFor)}.` }),
};
export const RING_STALE_MS = 20 * 60_000;
/** The recorder runs but can't read Ring, so visits go unnoticed. */
export const ringWatch = (why: string | null): Watch => ({
  tag: 'porch-ring', staleMs: RING_STALE_MS,
  down: (since, now) => ({ title: "Porch can't reach Ring", body: `No visits seen since ${pacificTime(since, now)}${why ? `: ${why}` : ''}.` }),
  up: (downFor) => ({ title: 'Porch can reach Ring again', body: `It couldn't for ${duration(downFor)}.` }),
});
/** The others are judged only while the recorder is up and has been for a while: with the PC off, one alert is enough,
 * and after a start they need a few minutes too. */
export const settled = (now: number, beat: Beat | null, w: Watchdog | null) =>
  !!beat && now - beat.at <= STALE_MS && w?.state === 'up' && now - w.since > STALE_MS && (beat.startedAt == null || now - beat.startedAt > STALE_MS);

/**
 * One tick. `beat` null (status/recorder missing: the recorder never ran) decides nothing.
 * - Stale for over STALE_MS and not already known down: down, alert.
 * - Known down but the alert never reached a device: alert again (until it does).
 * - Fresh again after a down that was alerted: up, "back online" with how long it was out. A down nobody was told about
 *   ends silently.
 */
export function decide(now: number, beat: Beat | null, prev: Watchdog | null, w: Watch = RECORDER): Decision {
  if (!beat) return { next: prev, alert: null };
  const down = now - beat.at > w.staleMs;
  if (down) {
    if (prev?.state === 'down') {
      if (prev.notifiedAt != null) return { next: prev, alert: null };
      return { next: prev, alert: w.down(prev.since, now) };
    }
    return { next: { state: 'down', since: beat.at, notifiedAt: null }, alert: w.down(beat.at, now) };
  }
  if (prev?.state === 'down') {
    // Back when the process restarted, if it did after the outage began; otherwise (network blip) the latest beat.
    const back = beat.startedAt != null && beat.startedAt > prev.since && beat.startedAt <= beat.at ? beat.startedAt : beat.at;
    const next: Watchdog = { state: 'up', since: back, notifiedAt: null };
    return { next, alert: prev.notifiedAt != null ? w.up(back - prev.since) : null };
  }
  if (!prev) return { next: { state: 'up', since: beat.at, notifiedAt: null }, alert: null };
  return { next: prev, alert: null };
}

const same = (a: Watchdog | null, b: Watchdog | null) => JSON.stringify(a) === JSON.stringify(b);

export interface Device { name: string; endpoint: string; p256dh: string; auth: string }
export interface PushBody { title: string; body: string; url: string; tag: string; kind: 'offline' }

/** The I/O a tick needs, so tests can stand in for Firestore and the push services. */
export interface Deps {
  now: number;
  url: string;
  heartbeat(): Promise<Beat | null>;
  watchdog(): Promise<Watchdog | null>;
  save(w: Watchdog): Promise<void>;
  /** Devices that opted in (offlineAlerts == true). */
  devices(): Promise<Device[]>;
  /** The push service's HTTP status, or 0 when unreachable. */
  push(d: Device, body: PushBody): Promise<number>;
  remove(d: Device): Promise<void>;
  log(m: string): void;
}

export interface TickResult { alert: Alert | null; sent: number; removed: number; saved: Watchdog | null }

export async function tick(d: Deps, w: Watch = RECORDER): Promise<TickResult> {
  const [beat, prev] = await Promise.all([d.heartbeat(), d.watchdog()]);
  const { next, alert } = decide(d.now, beat, prev, w);
  let sent = 0, removed = 0;
  let toSave = next;
  if (alert && next) {
    // One tag for both alerts, so "back online" replaces "offline" in Notification Centre.
    const body: PushBody = { ...alert, url: d.url, tag: w.tag, kind: 'offline' };
    const devices = await d.devices();
    await Promise.all(devices.map(async (dev) => {
      const status = await d.push(dev, body);
      if (status >= 200 && status < 300) sent++;
      else if (status === 404 || status === 410) { await d.remove(dev); removed++; d.log(`removed dead device ${dev.name}`); }
      else d.log(`push to ${dev.name} failed: ${status}`);
    }));
    if (sent) toSave = { ...next, notifiedAt: d.now };
    d.log(`${alert.title}: sent to ${sent} of ${devices.length}`);
  }
  if (toSave && !same(toSave, prev)) await d.save(toSave);
  return { alert, sent, removed, saved: toSave && !same(toSave, prev) ? toSave : null };
}

/** The devices (members/{uid}/devices/{id}) that turned offline alerts on, with a usable subscription. */
export function optedIn(docs: { name: string; fields: Record<string, unknown> }[]): Device[] {
  const out: Device[] = [];
  for (const { name, fields: f } of docs) {
    if (f.offlineAlerts !== true) continue;
    const sub = f.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
    const endpoint = sub?.endpoint, p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
    if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || typeof p256dh !== 'string' || typeof auth !== 'string') continue;
    out.push({ name, endpoint, p256dh, auth });
  }
  return out;
}
