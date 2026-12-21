// Real Ring doorbells through ring-client-api (unofficial; talks to Ring's own servers like the Ring app does).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { RingApi, RingCamera, PushNotificationAction } from 'ring-client-api';
import type { CameraEvent, CameraSource } from './camera.ts';
import { ffmpegPath } from './ffmpeg.ts';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** ring-client-api's own errors/debug (push receiver, subscriptions) go to the console by default, which the
 * hidden task loses. Route them into our log. util.js isn't exported, so load it by path (same module instance). */
async function routeRingLogs(log: (m: string) => void) {
  const lib = dirname(createRequire(import.meta.url).resolve('ring-client-api'));
  const util = await import(pathToFileURL(join(lib, 'util.js')).href);
  const fmt = (m: unknown) => (m instanceof Error ? m.message : typeof m === 'string' ? m : JSON.stringify(m)).slice(0, 600);
  util.useLogger({ logInfo: (m: unknown) => log(`ring: ${fmt(m)}`), logError: (m: unknown) => log(`ring error: ${fmt(m)}`) });
  util.enableDebug();
}

type Rest = { request<T = any>(o: { url: string; method?: string; json?: unknown }): Promise<T> };

export class RingCameraSource implements CameraSource {
  private lastPush: Record<string, number> = {};
  private listeners: ((e: CameraEvent) => void)[] = [];
  rest?: Rest;
  /** Last seen value of Ring's had_subscription on a real (non live-view) event. */
  plan = false;
  constructor(private cam: RingCamera) {}
  get id() { return String(this.cam.id); }
  get name() { return this.cam.name; }
  onEvent(cb: (e: CameraEvent) => void) {
    this.listeners.push(cb);
    this.cam.onNewNotification.subscribe((n) => {
      const cat = n.android_config?.category;
      const kind = cat === PushNotificationAction.Ding ? 'ring' : cat === PushNotificationAction.Motion ? 'motion' : null;
      if (!kind) return;
      const ding = n.data?.event?.ding;
      this.lastPush[kind] = Date.now();
      cb({ kind, at: Date.now(), via: "push", ringId: ding?.id, snapshotUuid: n.img?.snapshot_uuid,
        person: ding?.detection_type === 'human' || ding?.subtype === 'human' });
    });
  }
  /** Poll fallbacks: fire only if nothing of the same kind was heard in the last 60 s (the fastest route wins). */
  fromPoll(kind: 'ring' | 'motion', at: number, via: 'active' | 'history', extra: Partial<CameraEvent> = {}) {
    if (Date.now() - (this.lastPush[kind] ?? 0) < 60_000) return false;
    this.lastPush[kind] = Date.now();
    for (const cb of this.listeners) cb({ kind, at, person: false, via, ...extra });
    return true;
  }
  async snapshot(e?: CameraEvent) {
    try { return await this.cam.getSnapshot(e?.snapshotUuid ? { uuid: e.snapshotUuid } : undefined); }
    catch { return null; }   // battery cameras refuse snapshots while streaming or too often; the clip still records
  }
  record(file: string, seconds: number) { return this.cam.recordToFile(file, seconds); }
  /** Ring's free analysis of the visit: person/package/vehicle/animal, Familiar Faces names, a one-line description. */
  async describe(kind: 'ring' | 'motion', at: number) {
    if (!this.rest) return null;
    const h = await this.rest.request<{ items?: any[] }>({ url: `https://api.ring.com/evm/v2/history/devices/${this.id}?limit=20` });
    const want = kind === 'ring' ? 'ding' : 'motion';
    const best = (h.items ?? []).filter((e) => e.event_type === want && Math.abs(Date.parse(e.start_time) - at) < 90_000)
      .sort((a, b) => Math.abs(Date.parse(a.start_time) - at) - Math.abs(Date.parse(b.start_time) - at))[0];
    if (!best || best.is_active) return null;
    return ringAnalysis(best.cv);
  }
  cloudRecording() { return this.plan; }
  async refreshPlan() {
    if (!this.rest) return;
    const h = await this.rest.request<{ items?: any[] }>({ url: `https://api.ring.com/evm/v2/history/devices/${this.id}?limit=10` }).catch(() => null);
    const last = (h?.items ?? []).find((e) => e.event_type !== 'on_demand');
    if (last) this.plan = !!last.had_subscription;
  }
  async cloudClip(kind: 'ring' | 'motion', at: number) {
    if (!this.rest) return null;
    const h = await this.rest.request<{ items?: any[] }>({ url: `https://api.ring.com/evm/v2/history/devices/${this.id}?limit=20` });
    const want = kind === 'ring' ? 'ding' : 'motion';
    const e = (h.items ?? []).filter((x) => x.event_type === want && Math.abs(Date.parse(x.start_time) - at) < 90_000)
      .sort((a, b) => Math.abs(Date.parse(a.start_time) - at) - Math.abs(Date.parse(b.start_time) - at))[0];
    if (e) this.plan = !!e.had_subscription;
    if (!e || e.is_active || e.recording_status !== 'ready') return null;
    const media: any[] = e.visualizations?.cloud_media_visualization?.media ?? [];
    const m = media.find((x) => /video|mp4/i.test(`${x.file_type} ${x.file_family}`)) ?? media[0];
    if (!m?.url) return null;
    return { url: m.url as string, durationS: Math.round((Date.parse(e.end_time) - Date.parse(e.start_time)) / 1000) };
  }
  async pastEvents(since: number) {
    if (!this.rest) return [];
    const h = await this.rest.request<{ items?: { event_type: string; start_time: string }[] }>(
      { url: `https://api.ring.com/evm/v2/history/devices/${this.id}?limit=100` });
    return (h.items ?? []).flatMap((e) => {
      const kind = e.event_type === 'ding' ? 'ring' as const : e.event_type === 'motion' ? 'motion' as const : null;
      const at = Date.parse(e.start_time);
      return kind && at > since ? [{ kind, at }] : [];
    });
  }
  liveCall() { return this.cam.startLiveCall() as any; }
  async health() {
    const base = this.cam.model === 'Unknown Model' ? {} : { model: this.cam.model };
    if (this.rest) {
      // Fresh numbers every heartbeat from the same device list ring.com uses (works for shared users too).
      const { devices } = await this.rest.request<{ devices: any[] }>({ url: 'https://api.ring.com/device_info/v3/devices' });
      const h = devices.find((x) => String(x.id) === this.id)?.health;
      if (h) return { ...base, battery: h.battery_present ? h.battery_percentage ?? null : null,
        wired: !h.battery_present || !!h.ac_power || !!h.ext_power_state, wifi: h.rssi ?? null };
    }
    const d = this.cam.data as { health?: { latest_signal_strength?: number } };
    return { ...base, battery: this.cam.batteryLevel, wired: !this.cam.hasBattery, wifi: d.health?.latest_signal_strength ?? null };
  }
}

/** Reads the saved refresh token, keeps it current (Ring rotates it), returns every doorbell. */
export async function ringDoorbells(tokenFile: string, log: (m: string) => void = () => {}): Promise<{ api: RingApi; cams: RingCameraSource[] }> {
  await routeRingLogs(log);
  if (!existsSync(tokenFile)) throw new Error(`no Ring token at ${tokenFile}: run npm -w recorder run ring-login`);
  const refreshToken = readFileSync(tokenFile, 'utf8').trim();
  const api = new RingApi({ refreshToken, ffmpegPath: ffmpegPath(), cameraStatusPollingSeconds: 120, avoidSnapshotBatteryDrain: true,
    controlCenterDisplayName: 'Porch recorder' });
  api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
    mkdirSync(dirname(tokenFile), { recursive: true });
    writeFileSync(tokenFile, newRefreshToken);
  });
  try {
    const cams = (await api.getCameras()).filter((c) => c.isDoorbot).map((c) => new RingCameraSource(c));
    cams.forEach((c) => { c.rest = api.restClient as unknown as Rest; });
    await Promise.all(cams.map((c) => c.refreshPlan()));
    cams.forEach((c) => log(`${c.name}: Ring plan ${c.plan ? "on — using Ring's own recordings" : "off — recording through Porch"}`));
    return { api, cams };
  } catch (e) {
    if (!/does not have any associated locations/.test((e as Error).message)) throw e;
  }
  // Users invited under Ring's 2026 "User Permissions" model get no locations from the endpoints ring-client-api
  // uses (dgreif/ring#1808). Ring's own website lists them via device_info/v3, and snapshots, live video and
  // event history all work by device id, so build the cameras from that.
  const rest = api.restClient as unknown as Rest;
  const { devices } = await rest.request<{ devices: any[] }>({ url: 'https://api.ring.com/device_info/v3/devices' });
  const doorbells = devices.filter((d) => /^(doorbell|lpd|jbox|cocoa_doorbell)/.test(String(d.kind)) && !d.deactivated_at);
  if (!doorbells.length) throw new Error('this Ring account can see no doorbells (shared or owned)');
  const raw: RingCamera[] = [];
  const cams: RingCameraSource[] = [];
  for (const d of doorbells) {
    const settings = await rest.request({ url: `https://api.ring.com/devices/v1/devices/${d.id}/settings` }).catch(() => ({}));
    const cam = new RingCamera({ ...d, settings } as any, true, api.restClient, true);
    const src = new RingCameraSource(cam);
    src.rest = rest;
    raw.push(cam); cams.push(src);
  }
  await Promise.all(cams.map((c) => c.refreshPlan()));
    cams.forEach((c) => log(`${c.name}: Ring plan ${c.plan ? "on — using Ring's own recordings" : "off — recording through Porch"}`));
  await (api as any).registerPushReceiver(raw, []).catch(() => {});
  pollHistory(rest, cams);
  pollActive(rest, cams);
  return { api, cams };
}

/** Every 15 s, reads Ring's event list for each doorbell and reports new rings/motion that push didn't. */
export function pollHistory(rest: Rest, cams: RingCameraSource[], everyMs = 15_000) {
  const seen = new Set<string>();
  let first = true;
  const tick = async () => {
    for (const c of cams) {
      const h = await rest.request<{ items?: { event_id: string; event_type: string; start_time: string }[] }>(
        { url: `https://api.ring.com/evm/v2/history/devices/${c.id}?limit=10` }).catch(() => null);
      const lastReal = (h?.items ?? []).find((e) => e.event_type !== 'on_demand') as any;
      if (lastReal && 'had_subscription' in lastReal) c.plan = !!lastReal.had_subscription;
      for (const e of [...(h?.items ?? [])].reverse()) {
        if (seen.has(e.event_id)) continue;
        seen.add(e.event_id);
        const kind = e.event_type === 'ding' ? 'ring' : e.event_type === 'motion' ? 'motion' : null;
        const at = Date.parse(e.start_time);
        if (!first && kind && Date.now() - at < 120_000) c.fromPoll(kind, at, 'history');
      }
    }
    first = false;
  };
  tick();
  return setInterval(tick, everyMs);
}

/** Every 3 s, asks Ring for visits still in progress (the event list only shows them once they end, ~1 min late). */
export function pollActive(rest: Rest, cams: RingCameraSource[], everyMs = 3_000) {
  const seen = new Set<string>();
  const byId = new Map(cams.map((c) => [c.id, c]));
  const tick = async () => {
    const active = await rest.request<{ id: number | string; id_str?: string; doorbot_id: number; kind: string; created_at?: string; detection_type?: string }[]>(
      { url: 'https://api.ring.com/clients_api/dings/active' }).catch(() => null);
    for (const d of active ?? []) {
      const key = String(d.id_str ?? d.id);
      if (seen.has(key)) continue;
      seen.add(key);
      const cam = byId.get(String(d.doorbot_id));
      const kind = d.kind === 'ding' ? 'ring' : d.kind === 'motion' ? 'motion' : null;
      if (cam && kind) cam.fromPoll(kind, d.created_at ? Date.parse(d.created_at) : Date.now(), 'active', { ringId: key, person: d.detection_type === 'human' });
    }
    if (seen.size > 500) seen.clear();
  };
  return setInterval(() => { tick().catch(() => {}); }, everyMs);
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
