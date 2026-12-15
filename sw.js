// Keeps the big downloads (models, the runner, three.js) on the device, so a second visit starts fast.
// Models and the runner: served from the cache, then refreshed in the background (an update shows next visit).
// three.js from unpkg is a fixed version, so the cached copy is kept. Pages and scripts always try the network first.
const CACHE = 'zongo-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const pinned = url.hostname === 'unpkg.com' && url.pathname.startsWith('/three@');
  const heavy = url.origin === location.origin && /\/(models|me)\//.test(url.pathname);
  const local = url.origin === location.origin;
  if (!pinned && !heavy && !local) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    const fetchAndStore = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; });
    if (pinned) return hit || fetchAndStore;
    if (heavy) { if (hit) { e.waitUntil(fetchAndStore.catch(() => {})); return hit; } return fetchAndStore; }
    return fetchAndStore.catch(() => hit || Response.error());   // offline: fall back to the last copy
  })());
});
