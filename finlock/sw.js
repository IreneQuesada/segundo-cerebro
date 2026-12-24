// Service Worker — cachea el shell de la app para instalación PWA
// Estrategia «red primero»: con conexión siempre se sirve la última versión
// publicada (así un cambio de formato del .enc llega al móvil sin reinstalar);
// sin conexión se usa la copia en caché. Subir CACHE al cambiar la lista SHELL.
const CACHE = 'finlock-mobile-v23'
const SHELL = [
  './',
  './index.html',
  './css/style.css',
  './js/marco.js',
  './js/config.js',
  './js/crypto.js',
  './js/drive.js',
  './calculos/comun.js',
  './calculos/cuentas.js',
  './calculos/categorias.js',
  './calculos/planificados.js',
  './calculos/resumen.js',
  './js/queries.js',
  './js/app.js',
  './manifest.json',
  './icono-192.png',
  './icono-512.png'
]

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k.startsWith('finlock-mobile-') && k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', e => {
  // Nunca cachear llamadas a APIs externas
  const url = e.request.url
  if (e.request.method !== 'GET' ||
      url.includes('googleapis.com') ||
      url.includes('accounts.google.com') ||
      url.includes('apis.google.com') ||
      url.includes('gstatic.com') ||
      url.includes('cdnjs.cloudflare.com')) return

  e.respondWith(
    fetch(e.request)
      .then(r => {
        if (r.ok) {
          const copia = r.clone()
          caches.open(CACHE).then(c => c.put(e.request, copia))
        }
        return r
      })
      .catch(() => caches.match(e.request))
  )
})
