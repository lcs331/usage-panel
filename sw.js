// The shell cache: the page opens offline, the data still needs the network.
const CACHE = 'usage-panel-workspace-w01-w05-v34';
const SHELL = [
  './',
  './index.html',
  './vue.global.prod.js',
  './markdown.js',
  './session-phone.js',
  './session-workspace.js',
  './pricing-rules.js',
  './pricing-settings.js',
  './computer-setup.md',
  './manifest.json',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Network first, so a push lands at once; the cache only answers when the network does not.
// Anything cross-origin (Supabase, the exchange rate) is left alone.
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('./index.html')))
  );
});

















