/* Bewaart de app op het toestel, zodat hij meteen en zonder internet opent. */
const PREFIX = 'health-app-', VERSION = PREFIX + 'cd662d747c49';
const FILES = ['./', 'manifest.webmanifest', 'koppeling.gs', 'chart.js', 'inter.woff2', 'space-grotesk.woff2', 'herstelmeter-192.png', 'herstelmeter-512.png'];
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(x => x.startsWith(PREFIX) && x !== VERSION).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(caches.match(key).then(r => r || fetch(e.request)));
});
