const scope = new URL(self.registration.scope)
const cachePrefix = `cspaper-mobile:${scope.pathname}:`
// Change the cache version when a shipped shell asset changes.
const cacheName = `${cachePrefix}2`
const shell = new URL('index.html', scope).href
const assets = new Set([
  'typefaces/fonts.css', 'typefaces/mobile-sans-vf.woff2', 'typefaces/mobile-song-vf.woff2',
  'typefaces/mobile-kai.ttf', 'typefaces/mobile-times.ttf', 'typefaces/mobile-times-strong.ttf',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js'
].map(path => new URL(path, scope).href))

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([shell, ...assets])))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET') return
  if (assets.has(request.url)) {
    event.respondWith(caches.open(cacheName).then(async cache => await cache.match(request) ?? fetch(request)))
  } else if (request.mode === 'navigate') {
    const url = new URL(request.url)
    if (url.origin !== scope.origin || (url.pathname !== scope.pathname && url.pathname !== new URL(shell).pathname)) return
    event.respondWith(fetch(request).catch(async error => {
      const stored = await caches.open(cacheName).then(cache => cache.match(shell))
      if (!stored) throw error
      return stored
    }))
  }
})
