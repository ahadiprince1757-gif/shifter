const RAW_CACHE_NAME = '__TIXAR_CACHE_NAME__';
const CACHE_NAME = RAW_CACHE_NAME.startsWith('__') ? 'Tixar-v20.0' : RAW_CACHE_NAME;

const PRECACHE_MANIFEST = /* __PRECACHE_MANIFEST__ */ [];
const ASSETS = PRECACHE_MANIFEST.length > 0
  ? PRECACHE_MANIFEST
  : [
      '/',
      '/index.html',
      '/manifest.json',
      '/tixar-logo.webp',
      '/tixar-logo.png',
    ];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        ASSETS.map((assetUrl) =>
          cache.add(assetUrl).catch((err) => {
            console.warn('[SW] Precache skipped for:', assetUrl, err?.message || err);
          })
        )
      );
    })
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keyList) => {
      return Promise.all(
        keyList.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = e.request.url;

  // Bypass service worker entirely in development
  if (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1') {
    return;
  }

  // Bypass non-GET requests
  if (e.request.method !== 'GET') {
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return;
  }

  // Bypass cross-origin requests (Render API/health, Supabase, Google Fonts, CDNs)
  if (parsedUrl.origin !== self.location.origin) {
    return;
  }

  if (
    url.includes('/api/') ||
    url.includes('/health') ||
    url.includes('/@vite') ||
    url.includes('/@react-refresh') ||
    url.includes('?t=') ||
    url.includes('supabase.co') ||
    url.includes('/auth/') ||
    url.includes('access_token') ||
    url.includes('refresh_token') ||
    url.includes('/rest/') ||
    url.includes('/realtime/')
  ) {
    return;
  }

  e.respondWith(
    (async () => {
      // Network-first for SPA navigations with reliable /index.html offline fallback
      if (
        e.request.mode === 'navigate' ||
        parsedUrl.pathname.endsWith('.html') ||
        parsedUrl.pathname === '/'
      ) {
        try {
          const netResponse = await fetch(e.request);
          if (netResponse && netResponse.status === 200) {
            const cache = await caches.open(CACHE_NAME);
            cache.put(e.request, netResponse.clone());
            if (parsedUrl.pathname === '/' || parsedUrl.pathname === '/index.html') {
              cache.put('/index.html', netResponse.clone());
            }
            return netResponse;
          }
          // Fall through to cached SPA shell on 5xx
          throw new Error(`Navigation returned status ${netResponse?.status}`);
        } catch {
          const exactMatch = await caches.match(e.request);
          if (exactMatch) return exactMatch;

          // Critical SPA fallback: serve cached /index.html for any deep route (/subjects/math, /learn/..., /gaps)
          const spaShell = (await caches.match('/index.html')) || (await caches.match('/'));
          if (spaShell) return spaShell;

          return new Response(
            '<html><body><h1>You are offline</h1><p>Please check your internet connection and try again.</p></body></html>',
            { headers: { 'Content-Type': 'text/html' } }
          );
        }
      }

      // Cache-first for JS/CSS/Images with graceful offline fallback
      const cachedResponse = await caches.match(e.request);
      if (cachedResponse) {
        return cachedResponse;
      }

      try {
        const netResponse = await fetch(e.request);
        if (netResponse && netResponse.status === 200) {
          const contentType = netResponse.headers.get('content-type') || '';
          if (
            (url.includes('/assets/') && url.endsWith('.js') && !contentType.includes('javascript')) ||
            (url.includes('/assets/') && url.endsWith('.css') && !contentType.includes('css'))
          ) {
            return new Response('Asset not found', { status: 404, statusText: 'Not Found' });
          }
          const cache = await caches.open(CACHE_NAME);
          cache.put(e.request, netResponse.clone());
        }
        return netResponse;
      } catch {
        return new Response('Service Unavailable', { status: 503, statusText: 'Offline' });
      }
    })()
  );
});
