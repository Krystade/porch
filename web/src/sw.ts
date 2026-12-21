/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { openFromNotification, type ClientsLike } from './swclick';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | { url: string; revision: string | null })[] };
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let p: { title?: string; body?: string; url?: string; tag?: string } = {};
  try { p = e.data?.json() ?? {}; } catch { p = { title: 'Porch', body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(p.title ?? 'Porch', {
    body: p.body ?? '', tag: p.tag, data: { url: p.url ?? self.registration.scope }, icon: 'icon-192.png', badge: 'icon-192.png',
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data?.url as string) ?? self.registration.scope, self.registration.scope).href;
  e.waitUntil(openFromNotification(self.clients as unknown as ClientsLike, url, self.registration.scope));
});

// The push service replaced this phone's subscription: subscribe again; the app stores the new endpoint on its next open.
self.addEventListener('pushsubscriptionchange', (e) => {
  const ev = e as ExtendableEvent & { oldSubscription?: PushSubscription | null; newSubscription?: PushSubscription | null };
  if (ev.newSubscription) return;
  const key = ev.oldSubscription?.options.applicationServerKey;
  if (key) ev.waitUntil(self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch(() => undefined));
});
