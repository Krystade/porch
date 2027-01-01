// Push subscription logic with its browser and Firestore pieces passed in, so it is unit-tested without either.
// The device doc is members/{uid}/devices/{id}, id = hash of the push endpoint. This phone's last switches and id are
// also kept locally, so a subscription iOS dropped, or the PC deleted after a 410, is put back on the next open.

export interface Prefs { rings: boolean; motion: boolean; peopleOnly: boolean; nearOnly: boolean; packages: boolean; summary: boolean; offlineAlerts: boolean;
  /** How far down the door picture (0 to 1) someone's feet must get to be near. Unset: the usual line. */
  nearLine?: number;
  /** People (by id) this phone wants no "Near the door" alert about. */
  quietFor?: string[] }
/** The same numbers as the recorder's near-door.ts. */
export const NEAR_LINE = 0.85, LINE_MIN = 0.6, LINE_MAX = 0.95;
export const NO_PREFS: Prefs = { rings: false, motion: false, peopleOnly: false, nearOnly: false, packages: false, summary: false, offlineAlerts: false };
export const RINGS_ONLY: Prefs = { ...NO_PREFS, rings: true };
export const anyOn = (p?: Prefs | null) => !!p && (p.rings || p.motion || p.packages || p.summary || p.offlineAlerts);

export interface SubJSON { endpoint: string; keys: { p256dh: string; auth: string } }
export interface SubLike { endpoint: string; toJSON(): unknown; unsubscribe(): Promise<boolean> }
/** What this phone remembers: its switches, its device id, and whether its owner turned alerts off on purpose. */
export interface Saved { prefs: Prefs; deviceId?: string; optOut?: boolean }

export interface PushEnv {
  support: 'ok' | 'home-screen' | 'unsupported';
  permission: () => NotificationPermission;
  requestPermission: () => Promise<NotificationPermission>;
  getSubscription: () => Promise<SubLike | null>;
  subscribe: () => Promise<SubLike>;
  idOf: (endpoint: string) => Promise<string>;
  readDevice: (id: string) => Promise<Prefs | null>;
  writeDevice: (id: string, sub: SubJSON, p: Prefs) => Promise<void>;
  deleteDevice: (id: string) => Promise<void>;
  saved: { get(): Saved | null; set(s: Saved): void };
}

/** install: open in an iOS Safari tab · off: can be turned on with a tap · gone: was on, now dropped, needs a tap ·
 * unknown: couldn't check (offline) — no card. */
export type AlertsState = 'install' | 'unsupported' | 'denied' | 'off' | 'on' | 'gone' | 'unknown';
export interface Synced { state: AlertsState; prefs: Prefs; deviceId?: string; optOut?: boolean }

async function store(env: PushEnv, sub: SubLike, p: Prefs): Promise<string> {
  const id = await env.idOf(sub.endpoint);
  await env.writeDevice(id, sub.toJSON() as SubJSON, p);
  const old = env.saved.get()?.deviceId;
  if (old && old !== id) await env.deleteDevice(old).catch(() => {});   // endpoint rotated: drop the stale doc
  env.saved.set({ prefs: p, deviceId: id, optOut: false });
  return id;
}

/** On open, the doc already holds these switches: refresh it (keys, updatedAt) without waiting. With no signal the
 * write never settles, and waiting on it left the Settings switches greyed out. Firestore sends it once back online. */
function refresh(env: PushEnv, id: string, sub: SubLike, p: Prefs) {
  const old = env.saved.get()?.deviceId;
  env.saved.set({ prefs: p, deviceId: id, optOut: false });
  env.writeDevice(id, sub.toJSON() as SubJSON, p)
    .then(() => { if (old && old !== id) return env.deleteDevice(old); })
    .catch(() => {});
}

/** Runs on every app open: re-subscribes if the subscription is missing or was dropped, refreshes the stored endpoint. */
export async function resync(env: PushEnv): Promise<Synced> {
  const saved = env.saved.get();
  const optOut = !!saved?.optOut;
  if (env.support === 'home-screen') return { state: 'install', prefs: NO_PREFS, optOut };
  if (env.support === 'unsupported') return { state: 'unsupported', prefs: NO_PREFS, optOut };
  const perm = env.permission();
  if (perm === 'denied') return { state: 'denied', prefs: NO_PREFS, optOut };
  if (perm !== 'granted') return { state: 'off', prefs: NO_PREFS, optOut };
  const wanted = anyOn(saved?.prefs) ? saved!.prefs : null;
  try {
    let sub = await env.getSubscription();
    if (sub) {
      const id = await env.idOf(sub.endpoint);
      const remote = await env.readDevice(id);
      if (remote) { refresh(env, id, sub, remote); return { state: 'on', prefs: remote, deviceId: id, optOut }; }
      if (!wanted) return { state: 'off', prefs: NO_PREFS, optOut };
      // The doc is gone though this phone had alerts on: the PC drops subscriptions Apple says are dead. Start fresh.
      await sub.unsubscribe().catch(() => false);
      sub = null;
    }
    if (!wanted) return { state: 'off', prefs: NO_PREFS, optOut };
    try { sub = await env.subscribe(); } catch { return { state: 'gone', prefs: wanted, optOut }; }
    return { state: 'on', prefs: wanted, deviceId: await store(env, sub, wanted), optOut };
  } catch {
    return { state: 'unknown', prefs: wanted ?? NO_PREFS, optOut };
  }
}

/** Saves the switches from a tap. Asks for permission first (iOS wants it as the first await of the tap). */
export async function applyPrefs(env: PushEnv, p: Prefs): Promise<Synced> {
  if (!anyOn(p)) {
    const sub = await env.getSubscription();
    if (sub) { await env.deleteDevice(await env.idOf(sub.endpoint)); await sub.unsubscribe().catch(() => false); }
    env.saved.set({ prefs: p, optOut: true });
    return { state: 'off', prefs: p, optOut: true };
  }
  const perm = await env.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are off for Porch. Turn them on in iPhone Settings > Notifications > Porch.');
  const sub = (await env.getSubscription()) ?? (await env.subscribe());
  return { state: 'on', prefs: p, deviceId: await store(env, sub, p), optOut: false };
}

/** Alerts state from two sources: a tap (savePrefs) and a background re-sync (syncPush). A re-sync that overlapped a tap
 * read the doc before the tap's write, so its answer is dropped: a tap always wins. Among each kind, the newest wins. */
export function alertsWriter<T>(set: (v: T) => void) {
  let epoch = 0, taps = 0, syncs = 0;
  return {
    tap(p: Promise<T>): Promise<T> {
      const me = ++taps; epoch++;
      return p.finally(() => { epoch++; }).then((v) => { if (me === taps) set(v); return v; });
    },
    sync(p: Promise<T>): Promise<T> {
      const e = epoch, me = ++syncs;
      return p.then((v) => { if (e === epoch && me === syncs) set(v); return v; });
    },
  };
}
export type AlertsWriter<T> = ReturnType<typeof alertsWriter<T>>;

/** Alerts just came on for this phone (from off, gone or never): time for a test alert so its owner sees one. */
export const justTurnedOn = (before: Synced | null, after: Synced) => after.state === 'on' && !!after.deviceId && before?.state !== 'on';
