// Service worker de Metanoia: recibe los avisos push y abre "Mi racha" al tocarlos.
// (No guarda contenido en caché: el dashboard siempre carga la versión más reciente.)
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { title: 'metanoia', body: event.data ? event.data.text() : '' }; }
  const base = self.registration.scope;
  event.waitUntil(self.registration.showNotification(d.title || 'metanoia', {
    body: d.body || '',
    icon: base + 'assets/icon-192.png',
    badge: base + 'assets/badge-96.png',
    tag: d.tag || 'metanoia',
    renotify: false,
    data: { url: d.url || (base + '#racha') },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || self.registration.scope + '#racha', self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope)) { c.navigate(target).catch(() => {}); return c.focus(); }
    }
    return self.clients.openWindow(target);
  }));
});
