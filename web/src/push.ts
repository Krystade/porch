// This phone's push subscription, saved as members/{uid}/devices/{id} with its rings/motion switches.
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { VAPID_PUBLIC_KEY } from './config';

export interface Prefs { rings: boolean; motion: boolean; peopleOnly: boolean; packages: boolean; summary: boolean }
export const NO_PREFS: Prefs = { rings: false, motion: false, peopleOnly: false, packages: false, summary: false };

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

async function currentSub() {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function loadPrefs(uid: string): Promise<Prefs> {
  if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return NO_PREFS;
  const sub = await currentSub();
  if (!sub) return NO_PREFS;
  const d = await getDoc(doc(db, 'members', uid, 'devices', await deviceId(sub.endpoint)));
  if (!d.exists()) return NO_PREFS;
  const x = d.data();
  return { rings: !!x.rings, motion: !!x.motion, peopleOnly: !!x.peopleOnly, packages: !!x.packages, summary: !!x.summary };
}

/** Saves the switches; asks for permission and subscribes the first time one turns on. Must run from a tap (iOS). */
export async function savePrefs(uid: string, p: Prefs): Promise<Prefs> {
  if (!p.rings && !p.motion && !p.packages && !p.summary) {
    const sub = await currentSub();
    if (sub) { await deleteDoc(doc(db, 'members', uid, 'devices', await deviceId(sub.endpoint))); await sub.unsubscribe(); }
    return p;
  }
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are off for Porch in iPhone Settings.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64url(VAPID_PUBLIC_KEY) }));
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  await setDoc(doc(db, 'members', uid, 'devices', await deviceId(j.endpoint)), {
    subscription: { endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth } }, rings: p.rings, motion: p.motion, peopleOnly: p.peopleOnly, packages: p.packages, summary: p.summary,
    ua: navigator.userAgent.slice(0, 120), updatedAt: Date.now(),
  });
  return p;
}
