const scope = self.registration.scope;
const prefix = 'cs-engenharia-shell-' + scope + ':';
const version = 'v62';
const cacheName = prefix + version;
const files = ["assets/InterVariable.woff2", 'index.html', 'styles.css', 'config.js', 'sync.js', 'realtime.js', 'dictation.js', 'app.js', 'report-pdf.js', 'assets/pdf/pdfmake.min.js', 'assets/pdf/vfs_fonts.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'assets/logo-conformare-check.jpg'];
const assets = new Set(files.map(file => new URL(file, scope).href));
const indexUrl = new URL('index.html', scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assets].map(url => new Request(url + '?v=' + version, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if ((name.startsWith(prefix) && name !== cacheName) || name === 'cs-engenharia-shell-v1-' + scope) {
        await caches.delete(name);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  const key = request.mode === 'navigate' && url.href === scope ? indexUrl : url.href;
  if (!assets.has(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(key, {ignoreSearch: true});
    return cached || fetch(request);
  })());
});

self.addEventListener('message',event=>{if(event.data==='cache-version')event.ports[0]?.postMessage(version)});
