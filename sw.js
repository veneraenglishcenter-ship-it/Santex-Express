// Sayt fayllari qurilmada saqlanadi - internet bo'lmasa ham ochiladi
const CACHE = 'santex-online-1';
const FILES = ['./', 'cloud.js', 'config.js', 'fa-regular-400.woff2', 'fa-solid-900.woff2', 'fa.css', 'icon-192.png', 'icon-512.png', 'index.html', 'manifest.json', 'style.css', 'xlsx.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('santex') && x !== CACHE).map(x => caches.delete(x))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
