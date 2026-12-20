/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';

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
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) { if ('navigate' in w) { await (w as WindowClient).navigate(url); return (w as WindowClient).focus(); } }
    return self.clients.openWindow(url);
  })());
});
