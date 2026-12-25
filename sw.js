/* Bewaart de app op het toestel, zodat hij meteen en zonder internet opent. */
const PREFIX = 'health-app-', VERSION = PREFIX + '2f50d5926027';
const FILES = ['./', 'manifest.webmanifest', 'koppeling.gs', 'chart.js', 'inter.woff2', 'space-grotesk.woff2', 'herstelmeter-192.png', 'herstelmeter-512.png', 'melding.png'];
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(k => Promise.all(k.filter(x => x.startsWith(PREFIX) && x !== VERSION).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(caches.match(key).then(r => r || fetch(e.request)));
});

/* Het seintje zelf is leeg. De tekst komt via je geheime link uit je eigen Drive-koppeling. */
const uitOpslag = k => new Promise((ok, no) => {
  const r = indexedDB.open('health-app', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onerror = () => no(r.error);
  r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => { ok(q.result); r.result.close(); }; q.onerror = () => no(q.error); };
});
async function haalMelding() {
  for (let n = 0; n < 2; n++) try {
    const r = await fetch(await uitOpslag('link'), { method: 'POST', body: '{"action":"melding"}', credentials: 'omit', signal: AbortSignal.timeout(12000) });
    const o = await r.json();
    if (o.melding) return o.melding;
  } catch { }
  return { titel: 'Health', tekst: 'Er is nieuws over je nacht. Open de app om het te bekijken.', soort: 'nacht' };
}
self.addEventListener('push', e => e.waitUntil(haalMelding().then(m => self.registration.showNotification(m.titel, {
  body: m.tekst, tag: m.soort, renotify: true, icon: 'herstelmeter-192.png', badge: 'melding.png', lang: 'nl', timestamp: m.tijd }))));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(w => w.length ? w[0].focus() : self.clients.openWindow('./')));
});
