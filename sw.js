/* راصد — يخزّن التطبيق داخل الهاتف ليعمل بدون إنترنت. */
const CACHE = 'rasd-v30';
const FILES = [
  './', './index.html', './css/app.css',
  './js/app.js', './js/core.js', './js/lists.js', './js/rasd.js', './js/inflate.js', './js/vault.js', './js/bio.js',
  './js/registry.js',
  './manifest.webmanifest', './تثبيت.html',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/* الملفات من الذاكرة أولاً: التطبيق يفتح فوراً وبدون إنترنت. */
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
