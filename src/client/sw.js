/**
 * Service worker: lets the phone install the app (PWA) and shows the turn notifications
 * sent by the server. No offline cache on purpose: the phone always loads the current
 * version from the server.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Message from the server (see src/server/push.js): { title, body, tag, url }
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { /* not JSON: show it as text */
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(data.title || '', {
    body: data.body || '',
    tag: data.tag,            // one notification per room: a new one replaces the previous
    renotify: !!data.tag,
    icon: '/icons/icon-192.png',
    data: { url: data.url || '/' }
  }));
});

// Tap on the notification: bring the app to the front, or open it on the online game
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of windows) {
      if ('focus' in w) return w.focus();
    }
    return self.clients.openWindow(url);
  })());
});
