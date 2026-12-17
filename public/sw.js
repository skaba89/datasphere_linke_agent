// Retire an older installation at this URL. Do not fetch, cache, or erase site data.
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil(self.registration.unregister())
})
