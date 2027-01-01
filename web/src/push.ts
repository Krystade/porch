// This phone's push subscription, saved as members/{uid}/devices/{id} with its switches. Logic lives in pushsync.ts.
import { collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { VAPID_PUBLIC_KEY } from './config';
import { anyOn, applyPrefs, resync, type Prefs, type PushEnv, type Saved, type Synced } from './pushsync';
import { runTestAlert, type TestOutcome } from './testalert';

export { NEAR_LINE, LINE_MIN, LINE_MAX, NO_PREFS, RINGS_ONLY, anyOn, type Prefs, type Synced, type AlertsState } from './pushsync';

export function pushSupport(): 'ok' | 'home-screen' | 'unsupported' {
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  const standalone = (navigator as { standalone?: boolean }).standalone || matchMedia('(display-mode: standalone)').matches;
  if (ios && !standalone) return 'home-screen';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return 'ok';
}

function b64url(s: string) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function deviceId(endpoint: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

const SAVED_KEY = 'porch.alerts';
export function savedAlerts(): Saved | null {
  try { return JSON.parse(localStorage.getItem(SAVED_KEY) ?? 'null'); } catch { return null; }
}

function env(uid: string): PushEnv {
  const dev = (id: string) => doc(db, 'members', uid, 'devices', id);
  return {
    support: pushSupport(),
    permission: () => Notification.permission,
    requestPermission: () => Notification.requestPermission(),
    getSubscription: async () => (await navigator.serviceWorker.ready).pushManager.getSubscription(),
    subscribe: async () => (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64url(VAPID_PUBLIC_KEY) }),
    idOf: deviceId,
    readDevice: async (id) => {
      const d = await getDoc(dev(id));
      if (!d.exists()) return null;
      const x = d.data();
      return { rings: !!x.rings, motion: !!x.motion, peopleOnly: !!x.peopleOnly, nearOnly: !!x.nearOnly, packages: !!x.packages, summary: !!x.summary, offlineAlerts: !!x.offlineAlerts, ...(typeof x.nearLine === 'number' ? { nearLine: x.nearLine } : {}), ...(Array.isArray(x.quietFor) ? { quietFor: x.quietFor } : {}) };
    },
    writeDevice: (id, s, p) => setDoc(dev(id), {
      subscription: { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }, rings: p.rings, motion: p.motion, peopleOnly: p.peopleOnly, nearOnly: !!p.nearOnly, packages: p.packages, summary: p.summary, offlineAlerts: p.offlineAlerts, ...(p.nearLine != null ? { nearLine: p.nearLine } : {}), ...(p.quietFor?.length ? { quietFor: p.quietFor } : {}),
      ua: navigator.userAgent.slice(0, 120), updatedAt: Date.now(),
    }),
    deleteDevice: (id) => deleteDoc(dev(id)),
    saved: { get: savedAlerts, set: (s) => { try { localStorage.setItem(SAVED_KEY, JSON.stringify(s)); } catch { /* private mode */ } } },
  };
}

/** Every app open: re-subscribe if the subscription is missing or was dropped, and refresh the stored endpoint. */
export const syncPush = (uid: string): Promise<Synced> => resync(env(uid));
/** From a tap: saves the switches; asks for permission and subscribes the first time one turns on. */
export const savePrefs = (uid: string, p: Prefs): Promise<Synced> => applyPrefs(env(uid), p);

/** Phones (device docs with a switch on) that get this account's alerts. */
export async function countPhones(uid: string): Promise<number> {
  const s = await getDocs(collection(db, 'members', uid, 'devices'));
  return s.docs.filter((d) => anyOn(d.data() as Prefs)).length;
}

/** "Send test alert": writes pushtest/{this phone's device id}; the PC pushes to this phone and writes back how it went.
 * The wait starts before the write, so with no signal it ends instead of spinning. */
export function sendTestAlert(uid: string, deviceId: string, ms = 20_000): Promise<TestOutcome> {
  const ref = doc(db, 'pushtest', deviceId);
  return runTestAlert({
    online: () => navigator.onLine !== false,
    now: Date.now,
    write: (at) => setDoc(ref, { by: uid, at }),
    watch: (on, err) => onSnapshot(ref, { includeMetadataChanges: true },
      (s) => on({ exists: s.exists(), pending: s.metadata.hasPendingWrites, fromCache: s.metadata.fromCache, data: s.data() }), err),
  }, ms);
}
