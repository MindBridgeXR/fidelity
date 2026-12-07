/* Cache only public assets and the anonymous offline screen. Never store staff
   HTML, API responses, sessions, names, or customer QR tokens. */
const CACHE = 'fidelity-staff-static-v19';
const ASSETS = [
  '/assets/staff.css',
  '/assets/v2.css',
  '/assets/master.css',
  '/assets/staff-ui.js',
  '/assets/app.css',
  '/assets/scanner.js',
  '/assets/html5-qrcode.js',
  '/assets/staff-icon-192.png',
  '/assets/staff-icon-512.png',
  '/staff/offline?lang=en',
  '/staff/offline?lang=ar',
];
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('fidelity-staff-static-') && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (ASSETS.includes(url.pathname + url.search)) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  } else if (request.mode === 'navigate' && url.pathname.startsWith('/staff/')) {
    const lang = url.searchParams.get('lang') === 'ar' ? 'ar' : 'en';
    event.respondWith(
      fetch(request).catch(async () => {
        const fallback = await caches.match(`/staff/offline?lang=${lang}`);
        return fallback || Response.error();
      }),
    );
  }
});
