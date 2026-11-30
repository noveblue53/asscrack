// Minimal service worker for PWA installability.
// Does not intercept /api/ requests or cache auth/chat state.

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
    // Let the browser handle all network requests directly.
});
