// Aurotrone's service worker: the app shell works offline, and a page that cannot reach the hub says so
// instead of showing the browser's dinosaur. Nothing private is cached: the shell is the page HTML,
// the manifest and the icons. Chat content is fetched fresh every time and never stored here.
const V = 'aurotrone-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/offline.html'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(V);
    // addAll fails the whole install if one entry 404s, so each file is added on its own.
    for (const u of SHELL) { try { await c.add(new Request(u, { cache: 'reload' })); } catch {} }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== V).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  // The hub's own API and streams are live data: never serve them from a cache.
  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/live')) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try { return await fetch(req); }
      catch {
        const c = await caches.open(V);
        return (await c.match('/')) || (await c.match('/offline.html')) || new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } });
      }
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(V);
    const hit = await c.match(req);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (r && r.ok && /\.(png|webmanifest|css|js|svg|ico)$/.test(u.pathname)) c.put(req, r.clone());
      return r;
    } catch { return new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } }); }
  })());
});
