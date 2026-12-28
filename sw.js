const CACHE_VERSION = 'kazoku-calendar-v12';
const NETWORK_TIMEOUT_MS = 3000;

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/icon-192.svg',
  './icons/icon-512.svg',
  './js/app.js',
  './js/holidays.js',
  './js/dateUtils.js',
  './js/recurrence.js',
  './js/conflicts.js',
  './js/storage.js',
  './js/providers/demoSeedData.js',
  './js/providers/localDemoProvider.js',
  './js/providers/googleCalendarProvider.js',
  './js/ui/dom.js',
  './js/ui/icons.js',
  './js/ui/monthView.js',
  './js/ui/timelineView.js',
  './js/ui/familyView.js',
  './js/ui/eventSheet.js',
  './js/ui/settingsSheet.js',
];

const NEVER_CACHE_HOSTS = [
  'googleapis.com',
  'www.googleapis.com',
  'accounts.google.com',
  'oauth2.googleapis.com',
  'gstatic.com',
  'googleusercontent.com',
];

function isBlockedHost(hostname) {
  return NEVER_CACHE_HOSTS.some(
    (blocked) => hostname === blocked || hostname.endsWith('.' + blocked)
  );
}

const KNOWN_SHELL_PATHNAMES = new Set(
  APP_SHELL_ASSETS.map((asset) => new URL(asset, self.location.href).pathname)
);

async function fetchWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(new Request(request, { cache: 'no-cache' }), {
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  // Atomic precache: do NOT swallow failures so a broken install never replaces a working SW
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) =>
        cache.addAll(
          APP_SHELL_ASSETS.map((u) => new Request(u, { cache: 'reload' }))
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Never intercept or cache Google API / OAuth endpoints or cross-origin traffic
  if (isBlockedHost(url.hostname) || url.origin !== self.location.origin) {
    return;
  }

  // Only cache known app-shell pathnames to prevent cache pollution
  const isKnownShell = KNOWN_SHELL_PATHNAMES.has(url.pathname);
  if (!isKnownShell && req.mode !== 'navigate') {
    return;
  }

  // Canonicalize known-shell cache key (strip ?v=... query string) to avoid duplicate/stale entries
  const cacheKey = url.origin + url.pathname;

  // Network-first with short 3s Lie-Fi timeout and offline cache fallback
  event.respondWith(
    fetchWithTimeout(req, NETWORK_TIMEOUT_MS)
      .then((res) => {
        if (isKnownShell && res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(cacheKey, clone));
        }
        return res;
      })
      .catch(() =>
        caches.match(isKnownShell ? cacheKey : req).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') {
            return caches.match('./index.html').then(
              (fallback) => fallback || new Response('Offline', { status: 503, statusText: 'Offline' })
            );
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
      )
  );
});
