// Real Ring doorbells through ring-client-api (unofficial; talks to Ring's own servers like the Ring app does).
import './udp-room.ts';
import { dirname, join } from 'node:path';
import { RingApi, RingCamera, PushNotificationAction } from 'ring-client-api';
import type { CameraEvent, CameraSource, EventKind } from './camera.ts';
import { ffmpegPath, isFfmpegNoise } from './ffmpeg.ts';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { type Log, minutes, rateLimited, readSaved, writeAtomic } from './ops.ts';
import { type ClipCall, saveCall } from './own-clip.ts';
import { sameVisit } from './pipeline.ts';
import type { RecorderStatus } from './store.ts';

/** ring-client-api's own errors/debug (push receiver, subscriptions) go to the console by default, which the
 * hidden task loses. Route them into our log. util.js isn't exported, so load it by path (same module instance).
 * ffmpeg progress is dropped, and an error that repeats (its retry loop logs every attempt) logs at most every 10 min. */
export async function routeRingLogs(log: Log) {
  const lib = dirname(createRequire(import.meta.url).resolve('ring-client-api'));
  const util = await import(pathToFileURL(join(lib, 'util.js')).href);
  const fmt = (m: unknown) => (m instanceof Error ? m.message : typeof m === 'string' ? m : JSON.stringify(m) ?? String(m));
  const clean = (ms: unknown[]) => ms.map(fmt).join(' ').split(/\r\n|\r|\n/).filter((l) => l.trim() && !isFfmpegNoise(l)).join(' | ').slice(0, 600);
  const limited = rateLimited(log);
  util.useLogger({
    logInfo: (...ms: unknown[]) => { const m = clean(ms); if (m) log(`ring: ${m}`); },
    logError: (...ms: unknown[]) => { const m = clean(ms); if (m) limited(m.replace(/\d+/g, '#').slice(0, 160), `ring error: ${m}`); },
  });
  util.enableDebug();
  // The push receiver reports a message it choked on only here: that hid every lost push until 2026-12-28.
  console.error = (...ms: unknown[]) => { const m = clean(ms); if (m) limited(`console:${m.slice(0, 160)}`, `library error: ${m}`); };
}

type Req = { url: string; method?: string; json?: unknown; allowNoResponse?: boolean; timeout?: number };
type Rest = { request<T = any>(o: Req): Promise<T> };
type HistoryItem = { event_id: string; event_type: string; start_time: string; end_time?: string; had_subscription?: boolean; is_active?: boolean;
  recording_status?: string; cv?: unknown; visualizations?: any };

const HIST = 'https://api.ring.com/evm/v2/history/devices';
/** ring-client-api retries a request with no response forever, so a dead network would leave every poll hanging (and
 * logging each retry). Our loops already retry, so give up on one request after 20 s. */
const FAIL_FAST = { allowNoResponse: true, timeout: 20_000 };

/** Turns what Ring's client throws into a short reason for the log and the app. */
export function friendlyRingError(e: unknown): string {
  const m = String((e as Error)?.message ?? e);
  const status = (e as { response?: { status?: number } })?.response?.status;
  if (/invalid_grant|refresh token is not valid|2-factor/i.test(m)) return 'Ring sign-in needed';
  if (status === 429 || /\b429\b|rate.?limit/i.test(m)) return 'Ring is limiting requests';
  if (status) return `Ring answered ${status}`;
  if (/timeout|timed out|aborted/i.test(m)) return "Ring didn't answer in time";
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|fetch failed|network/i.test(m)) return "Can't reach Ring";
  return m.slice(0, 200);
}

/** Whether Porch can still find visits. That is the event-history poll, the only route proven to report them for a shared
 * user, so only a history read that worked for every doorbell counts: other Ring calls (device health every minute,
 * dings/active every 3 s, which answers an empty list either way) can all succeed while history fails. The heartbeat
 * publishes it (status/recorder.ringOk) so the app can say "Can't reach Ring" instead of a green dot over a recorder that
 * hears nothing. */
export class RingLink {
  /** When the event-history poll last worked for every doorbell. */
  lastPollAt: number | null = null;
  lastError: string | null = null;
  lastErrorAt: number | null = null;
  private down = false;
  private since: number;
  private limited: ReturnType<typeof rateLimited>;
  constructor(private log: Log = () => {}, private now: () => number = Date.now, private staleMs = 2 * 60_000) {
    this.limited = rateLimited(log, 10 * 60_000, now);
    this.since = now();
  }
  polled(at: number) {
    this.lastPollAt = at;
    if (this.down && this.healthy) { this.down = false; this.log('Ring event list is being read again'); }
  }
  fail(e: unknown, what: string) {
    const why = friendlyRingError(e);
    this.lastError = why; this.lastErrorAt = this.now();
    this.limited(`${what}:${why}`, `Ring ${what} failed: ${why}`);
  }
  /** Ring's event list was read for every doorbell in the last 2 min (or Ring connected under 2 min ago and the first
   * read is still due). "Nothing failed" isn't enough: a dead network can just hang, and a poll that never started fails
   * nothing. */
  get healthy() { return this.now() - (this.lastPollAt ?? this.since) < this.staleMs; }
  /** Logs the moment the event list has gone unread too long (called every heartbeat). */
  check() {
    if (!this.healthy && !this.down) { this.down = true; this.log(`Ring event list not read for 2+ min: ${this.lastError ?? 'no reply'}`); }
    return this.healthy;
  }
  /** The health fields of status/recorder (see RecorderStatus in store.ts), with the live listener's state. */
  status(live: { ok: boolean; failedAt: number | null }): Pick<RecorderStatus, 'ringOk' | 'lastRingPollAt' | 'liveOk' | 'lastError' | 'lastErrorAt'> {
    const ringOk = this.check();
    const lastError = !ringOk ? this.lastError ?? "Can't reach Ring" : !live.ok ? 'Live view is unavailable' : null;
    return { ringOk, lastRingPollAt: this.lastPollAt, liveOk: live.ok, lastError,
      lastErrorAt: !ringOk ? this.lastErrorAt : !live.ok ? live.failedAt : null };
  }
}

const STILL_OLD_MS = 10 * 60_000;
export class RingCameraSource implements CameraSource {
  get offline() { return this.cam.isOffline; }
  private listeners: ((e: CameraEvent) => void)[] = [];
  private delivered: { kind: EventKind; at: number; ringIds: string[]; t: number }[] = [];
  rest?: Rest;
  link?: RingLink;
  /** Last seen value of Ring's had_subscription on a real (non live-view) event. */
  plan = false;
  constructor(private cam: RingCamera, private log: Log = () => {}) {}
  get id() { return String(this.cam.id); }
  get name() { return this.cam.name; }
  onEvent(cb: (e: CameraEvent) => void) {
    this.listeners.push(cb);
    if (this.listeners.length > 1) return;
    this.cam.onNewNotification.subscribe((n) => {
      const cat = n.android_config?.category;
      const kind = cat === PushNotificationAction.Ding ? 'ring' : cat === PushNotificationAction.Motion ? 'motion' : null;
      if (!kind) return;
      const ding = n.data?.event?.ding;
      // Ring's start time, not when the push got here: it comes seconds late, and Google can resend one minutes later.
      const started = Date.parse((ding as { created_at?: string } | undefined)?.created_at ?? '');
      this.deliver({ kind, at: Number.isFinite(started) ? Math.min(started, Date.now()) : Date.now(), via: 'push', ringId: ding?.id == null ? undefined : String(ding.id), snapshotUuid: n.img?.snapshot_uuid,
        person: ding?.detection_type === 'human' || ding?.subtype === 'human' });
    });
  }
  /** A push ring-client-api got but passed over. True when nothing else has reported that visit. */
  fromPush(p: { kind: EventKind; at: number | null; ringId?: string }) {
    // Without Ring's id a late one can't be told from a visit already reported.
    if (!p.ringId && this.delivered.some((d) => d.kind === p.kind && Date.now() - d.t < 90_000)) return false;
    return this.listeners.length > 0 && this.deliver({ kind: p.kind, at: Math.min(p.at ?? Date.now(), Date.now()), via: 'push', person: false, ringId: p.ringId });
  }
  /** Hands a visit to the pipeline unless a faster route already did (see sameVisit). */
  private deliver(e: CameraEvent): boolean {
    const t = Date.now();
    this.delivered = this.delivered.filter((d) => t - d.t < 30 * 60_000);
    const dup = this.delivered.find((d) => sameVisit(d, e));
    if (dup) { if (e.ringId && !dup.ringIds.includes(e.ringId)) dup.ringIds.push(e.ringId); return false; }
    this.delivered.push({ kind: e.kind, at: e.at, ringIds: e.ringId ? [e.ringId] : [], t });
    for (const cb of this.listeners) cb(e);
    return true;
  }
  /** Poll fallbacks: fire only if no other route already reported this visit. */
  fromPoll(kind: EventKind, at: number, via: 'active' | 'history', extra: Partial<CameraEvent> = {}) {
    return this.deliver({ kind, at, person: false, via, ...extra });
  }
  private async get<T>(url: string, what: string): Promise<T> {
    if (!this.rest) throw new Error('no Ring connection');
    try { return await this.rest.request<T>({ url, ...FAIL_FAST }); }
    catch (e) { this.link?.fail(e, what); throw e; }
  }
  /** Ring's event list, newest first; deeper for visits older than a few minutes. */
  private history(at: number, limit?: number) {
    return this.get<{ items?: HistoryItem[]; pagination_key?: string }>(`${HIST}/${this.id}?limit=${limit ?? (Date.now() - at > 10 * 60_000 ? 100 : 20)}`, 'event history');
  }
  private closest(items: HistoryItem[], kind: EventKind, at: number) {
    const want = kind === 'ring' ? 'ding' : 'motion';
    return items.filter((e) => e.event_type === want && Math.abs(Date.parse(e.start_time) - at) < 90_000)
      .sort((a, b) => Math.abs(Date.parse(a.start_time) - at) - Math.abs(Date.parse(b.start_time) - at))[0];
  }
  async snapshot(e?: CameraEvent) {
    try {
      const jpg = await this.cam.getSnapshot(e?.snapshotUuid ? { uuid: e.snapshotUuid } : undefined);
      // Ring answers with its last stored still when the doorbell can't take one; that isn't how the door looks now.
      const took = (this.cam as unknown as { lastSnapshotTimestampLocal?: number }).lastSnapshotTimestampLocal;
      return !e?.snapshotUuid && took && Date.now() - took > STILL_OLD_MS ? null : jpg;
    }
    catch { return null; }   // battery cameras refuse snapshots while streaming or too often; the clip still records
  }
  /** The library's own recordToFile never ends when no video comes (ffmpeg counts video, not time) and can't be stopped. */
  async record(file: string, seconds: number, stop: () => boolean = () => false) {
    const call = await this.liveCall(), end = Date.now() + (seconds + 20) * 1000;
    let over = false;
    call.onCallEnded.subscribe(() => { over = true; });
    const saving = saveCall(call as unknown as ClipCall, file, seconds, this.log);
    void saving.done.then(() => { over = true; });
    try { while (!over && !stop() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); }
    finally { await saving.stop(); call.stop(); }
  }
  /** Ring's free analysis of the visit: person/package/vehicle/animal, Familiar Faces names, a one-line description. */
  async describe(kind: EventKind, at: number) {
    if (!this.rest) return null;
    const best = this.closest((await this.history(at)).items ?? [], kind, at);
    if (!best || best.is_active) return null;
    return ringAnalysis(best.cv);
  }
  cloudRecording() { return this.plan; }
  async refreshPlan() {
    if (!this.rest) return;
    // Deep enough to get past our own live calls: the door watcher makes one for every arrival.
    const h = await this.history(Date.now(), 100).catch(() => null);
    const last = (h?.items ?? []).find((e) => e.event_type !== 'on_demand');
    if (last) this.plan = !!last.had_subscription;
  }
  async cloudClip(kind: EventKind, at: number) {
    if (!this.rest) return null;
    const e = this.closest((await this.history(at)).items ?? [], kind, at);
    if (e) this.plan = !!e.had_subscription;
    if (!e || e.is_active || e.recording_status !== 'ready') return null;
    const media: any[] = e.visualizations?.cloud_media_visualization?.media ?? [];
    const m = media.find((x) => /video|mp4/i.test(`${x.file_type} ${x.file_family}`)) ?? media[0];
    if (!m?.url) return null;
    return { url: m.url as string, durationS: Math.round((Date.parse(e.end_time ?? e.start_time) - Date.parse(e.start_time)) / 1000) };
  }
  /** Rings and motion Ring logged after `since`, paging back (up to 500) so a long outage at a busy door isn't cut off. */
  async pastEvents(since: number) {
    if (!this.rest) return [];
    const out = new Map<string, { kind: EventKind; at: number; ringId: string }>();
    const listed = new Set<string>();
    let key: string | undefined;
    for (let page = 0; page < 5; page++) {
      const h = await this.get<{ items?: HistoryItem[]; pagination_key?: string }>(
        `${HIST}/${this.id}?limit=100${key ? `&pagination_key=${encodeURIComponent(key)}` : ''}`, 'event history');
      const items = h.items ?? [];
      let fresh = 0, oldest = Infinity;
      for (const e of items) {
        if (listed.has(e.event_id)) continue;
        listed.add(e.event_id); fresh++;
        const at = Date.parse(e.start_time);
        oldest = Math.min(oldest, at);
        const kind = e.event_type === 'ding' ? 'ring' as const : e.event_type === 'motion' ? 'motion' as const : null;
        if (kind && at > since) out.set(e.event_id, { kind, at, ringId: e.event_id });
      }
      if (!h.pagination_key || !fresh || oldest <= since) break;
      key = h.pagination_key;
    }
    return [...out.values()];
  }
  liveCall() { return this.cam.startLiveCall() as any; }
  /** For the log: which Wi-Fi it was last on, and what Ring says about it. */
  async network(): Promise<string> {
    const h = await this.cam.getHealth() as { wifi_name?: string; latest_signal_strength?: number; updated_at?: string } | undefined;
    return `${this.cam.data.alerts?.connection ?? 'unknown'}, Wi-Fi ${h?.wifi_name ?? '?'} at ${h?.latest_signal_strength ?? '?'} dBm, as of ${h?.updated_at ?? '?'}`;
  }
  /** Reads the doorbell again from the same device list ring.com uses (works for shared users too). The library does this
   * itself only for doorbells it found by location; for a shared user "offline" stayed as it was at the start. */
  async refresh() {
    const { devices } = await this.get<{ devices: any[] }>('https://api.ring.com/device_info/v3/devices', 'device health');
    const d = devices.find((x) => String(x.id) === this.id);
    if (d) this.cam.updateData({ ...this.cam.data, ...d, settings: this.cam.data.settings });
    return d;
  }
  async health() {
    const h = this.rest ? (await this.refresh())?.health : null;
    const base = { ...(this.cam.model === 'Unknown Model' ? {} : { model: this.cam.model }), offline: this.cam.isOffline };
    if (this.rest) {
      if (h) return { ...base, battery: h.battery_present ? h.battery_percentage ?? null : null,
        wired: !h.battery_present || !!h.ac_power || !!h.ext_power_state, wifi: h.rssi ?? null };
    }
    const d = this.cam.data as { health?: { latest_signal_strength?: number } };
    return { ...base, battery: this.cam.batteryLevel, wired: !this.cam.hasBattery, wifi: d.health?.latest_signal_strength ?? null };
  }
}

export interface RingSetup {
  api: RingApi; cams: RingCameraSource[]; link: RingLink;
  /** Starts listening for visits (call after the pipeline is attached). Visits Ring lists from `since` on are reported. */
  watch(since?: number): () => void;
}

/** Reads the saved refresh token, keeps it current (Ring rotates it), returns every doorbell. On failure nothing is left
 * running (the Ring client is disconnected), so the caller can simply try again. */
export async function ringDoorbells(tokenFile: string, log: Log = () => {}, link = new RingLink(log)): Promise<RingSetup> {
  await routeRingLogs(log);
  const saved = readSaved(tokenFile);
  if (!saved) throw new Error(`no Ring token at ${tokenFile}: run npm -w recorder run ring-login`);
  if (saved.from === 'backup') log('Ring token file was empty; using the backup copy');
  const api = new RingApi({ refreshToken: saved.value, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, avoidSnapshotBatteryDrain: true,
    controlCenterDisplayName: 'Porch recorder' });
  let current = saved.value;
  api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
    if (!newRefreshToken || newRefreshToken === current) return;
    // Ring rotates the token about hourly; losing it means a 2FA sign-in by hand, so it's never written in place.
    try { writeAtomic(tokenFile, newRefreshToken); current = newRefreshToken; log('Ring token rotated and saved'); }
    catch (e) { log(`Ring token could not be saved: ${(e as Error).message}`); }
  });
  try {
    const { cams, raw } = await findDoorbells(api, log, link);
    const rest = api.restClient as unknown as Rest;
    return {
      api, cams, link,
      watch: (since) => {
        const stops = [pollHistory(rest, cams, { since, link, log }), pollActive(rest, cams, { link, log })];
        if (raw) stops.push(startPush(api, raw, log, { cams }));
        else instrumentPush((api as any).pushReceiver, log);
        return () => stops.forEach((s) => s());
      },
    };
  } catch (e) {
    api.disconnect();
    throw e;
  }
}

export async function findDoorbells(api: RingApi, log: Log, link: RingLink): Promise<{ cams: RingCameraSource[]; raw: RingCamera[] | null }> {
  const rest = api.restClient as unknown as Rest;
  const plans = async (cams: RingCameraSource[]) => {
    await Promise.all(cams.map((c) => c.refreshPlan()));
    cams.forEach((c) => log(`${c.name}: Ring plan ${c.plan ? "on — using Ring's own recordings" : "off — recording through Porch"}`));
  };
  try {
    const cams = (await api.getCameras()).filter((c) => c.isDoorbot).map((c) => new RingCameraSource(c, log));
    cams.forEach((c) => { c.rest = rest; c.link = link; });
    await plans(cams);
    return { cams, raw: null };
  } catch (e) {
    if (!/does not have any associated locations/.test((e as Error).message)) throw e;
  }
  // Users invited under Ring's 2026 "User Permissions" model get no locations from the endpoints ring-client-api
  // uses (dgreif/ring#1808). Ring's own website lists them via device_info/v3, and snapshots, live video and
  // event history all work by device id, so build the cameras from that.
  const { devices } = await rest.request<{ devices: any[] }>({ url: 'https://api.ring.com/device_info/v3/devices' });
  const doorbells = devices.filter((d) => /^(doorbell|lpd|jbox|cocoa_doorbell)/.test(String(d.kind)) && !d.deactivated_at);
  if (!doorbells.length) throw new Error('this Ring account can see no doorbells (shared or owned)');
  const raw: RingCamera[] = [];
  const cams: RingCameraSource[] = [];
  for (const d of doorbells) {
    const settings = await rest.request({ url: `https://api.ring.com/devices/v1/devices/${d.id}/settings` }).catch(() => ({}));
    const cam = new RingCamera({ ...d, settings } as any, true, api.restClient, true);
    const src = new RingCameraSource(cam, log);
    src.rest = rest; src.link = link;
    raw.push(cam); cams.push(src);
  }
  await plans(cams);
  return { cams, raw };
}

/** Logs what Ring's push channel does: whether it works for a shared user is unproven, and it used to fail silently. */
function instrumentPush(pr: any, log: Log, cams: RingCameraSource[] = [], readyAt = () => 0) {
  if (!pr || pr.__porchLogged) return;
  pr.__porchLogged = true;
  const limited = rateLimited(log);
  let connectedAt = 0;
  pr.on?.('ON_CONNECT', () => { connectedAt = Date.now(); limited('push-connect', 'Ring push: connected to Google (FCM)'); });
  pr.on?.('ON_DISCONNECT', () => limited('push-disconnect', 'Ring push: disconnected from Google (FCM); it reconnects by itself'));
  pr.onCredentialsChanged?.(() => log('Ring push: new FCM credentials; sending Ring the new token'));
  pr.onNotification?.(({ message }: { message?: { data?: Record<string, string> } }) => {
    let cat = 'no category';
    try { cat = JSON.parse(message?.data?.android_config ?? '{}').category ?? cat; } catch { cat = 'unreadable'; }
    log(`Ring push: message (${cat})`);
    // The library drops a push that isn't laid out as it expects: on Dec 31 a ring then waited 70 s for the event list.
    // What comes in the first seconds after connecting are repeats of old ones.
    const p = readPush(message?.data, cams);
    if (!p || !readyAt() || Date.now() - Math.max(readyAt(), connectedAt) < 3_000) return;
    setTimeout(() => { if (p.cam.fromPush(p)) log(`Ring push: ${p.kind} taken from the message itself; its fields: ${fieldsOf(message?.data)}`); }, 400);
  });
}

const parsed = (v: unknown) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };
/** Ids are longer than a number holds exactly, so they're read as text. */
const idIn = (s: unknown, of: string) => new RegExp(`"${of}"\\s*:\\s*\\{[^{}]*?"id"\\s*:\\s*"?(\\d+)`).exec(typeof s === 'string' ? s : '')?.[1];
/** The ring or motion a raw push message is about; null when it's about something else or another device. */
export function readPush(data: Record<string, string> | undefined, cams: RingCameraSource[]) {
  const cat = parsed(data?.android_config)?.category;
  const kind: EventKind | null = cat === PushNotificationAction.Ding ? 'ring' : cat === PushNotificationAction.Motion ? 'motion' : null;
  if (!data || !kind) return null;
  const device = idIn(data.data, 'device'), cam = device ? cams.find((c) => c.id === device) : cams.length === 1 ? cams[0] : undefined;
  if (!cam) return null;
  const started = Date.parse(parsed(data.data)?.event?.ding?.created_at ?? '');
  return { cam, kind, at: Number.isFinite(started) ? started : null, ringId: idIn(data.data, 'ding') };
}
/** Names only, two levels deep: the values hold ids and addresses. */
function fieldsOf(data: Record<string, string> = {}) {
  return Object.entries(data).map(([k, v]) => { const o = parsed(v); return o && typeof o === 'object' ? `${k}{${Object.entries(o).map(([a, b]) => (b && typeof b === 'object' ? `${a}{${Object.keys(b).join(' ')}}` : a)).join(' ')}}` : k; }).join(', ').slice(0, 500);
}

/** Ring's own push (seconds, not the ~1 min of the event list). Registration is logged step by step, and one that never
 * gets ready is torn down and tried again: 1 min, doubling to an hour. */
export function startPush(api: RingApi, raw: RingCamera[], log: Log, o: { readyMs?: number; firstRetryMs?: number; cams?: RingCameraSource[] } = {}) {
  let readyAt = 0, delay = o.firstRetryMs ?? 60_000, attempt = 0, stopped = false, timer: NodeJS.Timeout | undefined;
  const go = async () => {
    if (stopped) return;
    attempt++;
    log(`Ring push: registering${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
    const done: Promise<void> = (api as any).registerPushReceiver(raw, [])
      .catch((e: Error) => log(`Ring push: registration failed: ${friendlyRingError(e)}`));
    const pr = (api as any).pushReceiver;   // set before registerPushReceiver's first await
    instrumentPush(pr, log, o.cams, () => readyAt);
    const ready = await Promise.race([
      pr?.whenReady ? pr.whenReady.then(() => true, () => false) : done.then(() => false),
      new Promise<boolean>((r) => { const t = setTimeout(() => r(false), o.readyMs ?? 90_000); t.unref?.(); }),
    ]);
    if (stopped) return;
    if (ready) { readyAt = Date.now(); log('Ring push: ready; rings and motion should now arrive in seconds ("via push" in this log)'); return; }
    log(`Ring push: not ready after ${Math.round((o.readyMs ?? 90_000) / 1000)} s; trying again in ${minutes(delay)}`);
    try { pr?.whenReady?.catch(() => {}); pr?.destroy?.(); } catch { /* already gone */ }
    timer = setTimeout(go, delay);
    timer.unref?.();
    delay = Math.min(delay * 2, 60 * 60_000);
  };
  go().catch((e) => log(`Ring push: ${(e as Error).message}`));
  return () => { stopped = true; clearTimeout(timer); };
}

/** Runs `tick` every `everyMs` after the previous run finishes: never two at once, so a slow Ring can't pile requests up. */
function every(tick: () => Promise<void>, everyMs: number, firstMs: number, log?: Log) {
  let stopped = false, timer: NodeJS.Timeout | undefined;
  const limited = log ? rateLimited(log) : null;
  const run = async () => {
    try { await tick(); } catch (e) { limited?.(`tick:${(e as Error).message}`, `Ring poll error: ${(e as Error).stack ?? e}`); }
    if (!stopped) timer = setTimeout(run, everyMs);
  };
  if (firstMs <= 0) run(); else timer = setTimeout(run, firstMs);
  return () => { stopped = true; clearTimeout(timer); };
}

/** Ring lists a visit only once it has ended, so a visit that started up to this long before the last good poll can
 * still be new. */
const LISTING_LAG_MS = 10 * 60_000;

/** Pages one catch-up reads per doorbell at most (2,000 events). */
const MAX_PAGES = 20;

/** Every 5 s, reads Ring's event list for each doorbell and reports the rings/motion no faster route did: everything that
 * appeared since that doorbell's last read that worked, paging back as far as that, so an outage of any length loses
 * nothing (up to MAX_PAGES pages; past that it logs what may be missing). Each doorbell keeps its own place, so one that
 * keeps failing doesn't hold the others back. With no `since`, the first read only learns what's already listed. After a
 * gap pages are 100 events instead of 10. */
export function pollHistory(rest: Rest, cams: RingCameraSource[], o: { everyMs?: number; since?: number; link?: RingLink; log?: Log } = {}) {
  const seen = new Map<string, number>();
  /** Per doorbell: visits after `from` (less the listing lag) are reported; `readAt` is the last read that worked. */
  const place = new Map(cams.map((c) => [c.id, { from: o.since ?? null as number | null, readAt: null as number | null }]));
  const limited = o.log ? rateLimited(o.log) : null;
  /** Reads back to `from` and returns the new events, oldest first. Throws if any page fails, so nothing is half-read. */
  const read = async (c: RingCameraSource, from: number | null, deep: boolean) => {
    const cutoff = from == null ? null : from - LISTING_LAG_MS;
    const found = new Map<string, HistoryItem>();
    let key: string | undefined;
    for (let page = 0; ; page++) {
      const h = await rest.request<{ items?: HistoryItem[]; pagination_key?: string }>(
        { url: `${HIST}/${c.id}?limit=${deep ? 100 : 10}${key ? `&pagination_key=${encodeURIComponent(key)}` : ''}`, ...FAIL_FAST });
      const items = h?.items ?? [];
      if (page === 0) {
        const lastReal = items.find((e) => e.event_type !== 'on_demand');
        if (lastReal && 'had_subscription' in lastReal) c.plan = !!lastReal.had_subscription;
      }
      let fresh = 0, oldest = Infinity;
      for (const e of items) {
        oldest = Math.min(oldest, Date.parse(e.start_time));
        if (seen.has(e.event_id) || found.has(e.event_id)) continue;
        found.set(e.event_id, e); fresh++;
      }
      if (cutoff == null || !h?.pagination_key || !fresh || oldest <= cutoff) break;
      if (page + 1 >= MAX_PAGES) {
        limited?.(`pages:${c.id}`, `Ring event list: stopped after ${MAX_PAGES} pages on ${c.name}; visits before ${new Date(oldest).toISOString()} may be missing`);
        break;
      }
      key = h.pagination_key;
    }
    return [...found.values()].sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
  };
  const tick = async () => {
    const started = Date.now();
    for (const c of cams) {
      const p = place.get(c.id)!;
      let items: HistoryItem[];
      try { items = await read(c, p.from, p.readAt == null || started - p.readAt > 60_000); }
      catch (e) { o.link?.fail(e, 'event history'); continue; }
      for (const e of items) {
        const at = Date.parse(e.start_time);
        seen.set(e.event_id, at);
        const kind = e.event_type === 'ding' ? 'ring' : e.event_type === 'motion' ? 'motion' : null;
        if (kind && p.from != null && at > p.from - LISTING_LAG_MS) c.fromPoll(kind, at, 'history', { ringId: String(e.event_id) });
      }
      p.from = p.readAt = started;
    }
    const reads = [...place.values()].map((p) => p.readAt);
    if (reads.every((t) => t != null)) o.link?.polled(Math.min(...(reads as number[])));
    for (const [id, at] of seen) if (at < started - 2 * 86_400_000) seen.delete(id);
  };
  return every(tick, o.everyMs ?? 5_000, 0, o.log);
}

/** Every 3 s, asks Ring for visits still in progress (the event list only shows them once they end, ~1 min late).
 * Whether Ring answers this for a shared user is unproven, so the first answer and any visits on other devices are logged. */
export function pollActive(rest: Rest, cams: RingCameraSource[], o: { everyMs?: number; link?: RingLink; log?: Log } = {}) {
  const seen = new Set<string>();
  const byId = new Map(cams.map((c) => [c.id, c]));
  const limited = o.log ? rateLimited(o.log) : null;
  let answered = false;
  const tick = async () => {
    let active: { id: number | string; id_str?: string; doorbot_id: number; kind: string; created_at?: string; detection_type?: string }[];
    try {
      const r = await rest.request<typeof active>({ url: 'https://api.ring.com/clients_api/dings/active', ...FAIL_FAST });
      active = Array.isArray(r) ? r : [];
    } catch (e) { o.link?.fail(e, 'active visits'); return; }
    if (!answered) { answered = true; o.log?.(`Ring active visits: answering (${active.length} now)`); }
    const others = active.filter((d) => !byId.has(String(d.doorbot_id)));
    if (others.length) limited?.('others', `Ring active visits: ${others.length} on a device Porch doesn't watch (${[...new Set(others.map((d) => d.kind))].join(', ')})`);
    for (const d of active) {
      const key = String(d.id_str ?? d.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const cam = byId.get(String(d.doorbot_id));
      const kind = d.kind === 'ding' ? 'ring' : d.kind === 'motion' ? 'motion' : null;
      if (cam && kind) cam.fromPoll(kind, d.created_at ? Date.parse(d.created_at) : Date.now(), 'active', { ringId: key, person: d.detection_type === 'human' });
    }
    if (seen.size > 500) seen.clear();
  };
  const ms = o.everyMs ?? 3_000;
  return every(tick, ms, ms, o.log);
}

/** Maps Ring's cv block to Porch tags. Ring's placeholder text ("Motion detected.") is not a description. */
export function ringAnalysis(cv: any): { tags: string[]; names: string[]; description: string | null } {
  const types = new Set<string>([cv?.detection_type, ...(cv?.detection_types ?? []).map((d: any) => d?.detection_type)].filter(Boolean));
  const tags = new Set<string>();
  if (cv?.person_detected || types.has('human')) tags.add('person');
  for (const t of types) {
    if (/package/.test(t)) tags.add('package');
    if (/vehicle|car/.test(t)) tags.add('vehicle');
    if (/animal|pet|dog|cat/.test(t)) tags.add('animal');
  }
  const names = [...new Set<string>((cv?.profiles ?? []).filter((p: any) => p?.resolution_status === 'named' && p.profile_name).map((p: any) => p.profile_name))];
  const d: string | null = cv?.full_description ?? null;
  const description = d && !/^(motion|someone|a person)? ?(detected|is at your|rang)/i.test(d) && d !== 'Motion detected.' ? d : null;
  return { tags: [...tags], names, description };
}
