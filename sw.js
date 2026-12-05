// Offline cache appky (iba súbory appky, nie údaje z tabuľky – tie sú v localStorage)
const C = 'cesta-v18', IMG = 'cesta-img';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png', 'icons/icon.svg', 'tipy.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C && x !== IMG && x !== 'cesta-docs').map(x => caches.delete(x))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  // fotky z Wikimedia: najprv z cache (offline), inak stiahnuť a uložiť
  if (u.hostname === 'upload.wikimedia.org' || u.hostname === 'flagcdn.com') {
    e.respondWith(caches.open(IMG).then(async c => (await c.match(e.request.url)) || fetch(e.request).then(r => { c.put(e.request.url, r.clone()); return r; })));
    return;
  }
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('demo.json')) return;
  // stale-while-revalidate: hneď z cache, na pozadí aktualizovať
  e.respondWith(caches.open(C).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
