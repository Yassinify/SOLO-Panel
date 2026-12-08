// Service worker that caches the web fonts (Google Fonts CSS and font files), so the fonts are not
// downloaded again on every visit. It only touches requests to the two font hosts below: panel,
// subscription and proxy traffic never passes through it.
'use strict';

const CACHE_NAME = 'solo-fonts-v1';
const CSS_HOST = 'fonts.googleapis.com'; // font CSS: small, may change, so it is refreshed in the background
const FILE_HOST = 'fonts.gstatic.com'; // font files: never change for a given URL, so the cache wins

self.addEventListener('install', () => {
  self.skipWaiting();
});

// Drops caches of older versions of this worker, then takes over the open pages.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

// A stylesheet link is a no-cors request, so its response is opaque (not "ok") but still cacheable.
function isCacheable(response) {
  return response.ok || response.type === 'opaque';
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const refresh = fetch(request).then(async (response) => {
    if (isCacheable(response)) await cache.put(request, response.clone());
    return response;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => {})); // a failed refresh keeps the cached copy
    return cached;
  }
  return refresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const { hostname } = new URL(request.url);
  if (hostname === FILE_HOST) event.respondWith(cacheFirst(request));
  else if (hostname === CSS_HOST) event.respondWith(staleWhileRevalidate(request, event));
});
