// Avisos (Web Push) do Radar de Sorteios — carregado pelo service worker gerado pelo Workbox.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data?.text() }; }
  const title = d.title || 'Radar de Sorteios';
  event.waitUntil(self.registration.showNotification(title, {
    body: d.body || '',
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag: d.tag || undefined,
    renotify: Boolean(d.tag),
    data: { url: d.url || '/#agora' },
    lang: 'pt-BR',
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/#agora', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus();
        if ('navigate' in w) await w.navigate(url).catch(() => {});
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
