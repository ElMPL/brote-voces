// Deja la app abierta sin conexión. Primero intenta la red (así siempre llega
// la versión nueva) y si no hay, usa lo guardado.
const CACHE = 'brote-voces-v3';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/style.css',
  'js/main.js', 'js/engine.js', 'js/stage.js', 'js/layout.js', 'js/playlist.js', 'js/rack.js', 'js/pianoroll.js', 'js/mixer.js', 'js/fx.js', 'js/fx-worklet.js', 'js/sonidos.js', 'js/ritmo.js', 'js/brote.js',
  'js/editor.js', 'js/store.js', 'js/calibrate.js', 'js/export.js', 'js/capture-worklet.js', 'js/pitch-worker.js',
  'assets/logo.png', 'assets/brote.png', 'assets/icon-192.png', 'assets/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return r;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
