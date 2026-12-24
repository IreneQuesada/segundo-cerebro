// Service Worker de la web instalable: guarda la app (no los datos) para que
// abra rápido. Nunca guarda nada de Google (inicio de sesión ni Drive).
const CACHE = 'yogamom-v1'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) =>
  e.waitUntil(
    caches
      .keys()
      // Solo las cachés antiguas de yogamom: CacheStorage es de todo el origen y lo
      // comparten las demás apps del segundo cerebro (portada, FinLock…)
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('yogamom-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  ),
)

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return
  // Red primero (así siempre llega la última versión); sin conexión, la copia
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copia = res.clone()
          caches.open(CACHE).then((c) => c.put(e.request, copia))
        }
        return res
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  )
})
