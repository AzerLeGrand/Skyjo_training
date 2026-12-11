/**
 * Service worker: lets the phone install the app (PWA) and, later, receive notifications.
 * No offline cache on purpose: the phone always loads the current version from the server.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
