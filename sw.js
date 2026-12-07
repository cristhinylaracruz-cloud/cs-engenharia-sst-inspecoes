const CACHE = 'cs-engenharia-shell-v1-' + self.registration.scope;
const FILES = ['./','./index.html','./styles.css','./config.js','./sync.js','./app.js','./manifest.webmanifest'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !FILES.some(file=>new URL(file,self.registration.scope).href===event.request.url)) return;
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    try {
      const response=await fetch(event.request);
      if(response.ok) await cache.put(event.request,response.clone());
      return response;
    } catch(error) { return await cache.match(event.request) || Response.error(); }
  })());
});
