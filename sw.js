'use strict';

const VERSION = 'v1';
const CACHE_NAME = `duewise-shell-${VERSION}`;
const ROOT = self.registration.scope;
const APP_STATIC_RESOURCES = [
  ROOT,
  `${ROOT}index.html`,
  `${ROOT}styles.css`,
  `${ROOT}app.js`,
  `${ROOT}manifest.webmanifest`,
  `${ROOT}assets/icon.svg`,
  `${ROOT}assets/icon-192.png`,
  `${ROOT}assets/icon-512.png`
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_STATIC_RESOURCES);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith('duewise-shell-') && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(ROOT, response.clone());
        }
        return response;
      } catch (_) {
        const cached = await caches.match(ROOT) || await caches.match(`${ROOT}index.html`);
        if (cached) return cached;
        return new Response('Duewise is unavailable offline until it has been opened once.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    }
    return response;
  })());
});
