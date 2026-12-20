/* Web Push 接收端：只显示通用文案（服务端推送体不含消息正文）。 */

/* install 不自动 skipWaiting：等待页面通过 postMessage 版本协商后接管，避免旧页面/旧订阅被打断。 */
self.addEventListener('install', () => {
  /* 直接接管：页面侧没有协商发送方，旧 SW 否则永久停在 waiting。 */
  void self.skipWaiting();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let title = 'UFOT';
  let body = '你有新消息';
  let convId = '';
  try {
    const data = event.data ? event.data.json() : {};
    if (data && typeof data === 'object') {
      if (typeof data.title === 'string') title = data.title;
      if (typeof data.body === 'string') body = data.body;
      if (typeof data.convId === 'string' || typeof data.convId === 'number') convId = String(data.convId);
    }
  } catch (err) {
    /* 载荷不可解析时用默认文案 */
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      /* 按会话区分 tag，避免多会话通知互相覆盖 */
      tag: convId ? `ufot-${convId}` : 'ufot-notification',
      data: { convId },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const convId = event.notification.data && event.notification.data.convId;
  const url = convId ? `/#/chats/${convId}` : '/#/chats';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      // 已打开目标会话的窗口只聚焦，不强行导航/丢失正在编辑的草稿。
      // 精确匹配 convId（`#/chats/1` 不能匹配 `#/chats/12`）。
      const route = convId
        ? new RegExp(`#/chats/${String(convId).replace(/[^0-9]/g, '')}(?:$|[/?#])`)
        : /#\/chats(?:$|\?)/;
      const exact = clients.find((c) => typeof c.url === 'string' && route.test(c.url));
      if (exact && 'focus' in exact) return exact.focus();
      return self.clients.openWindow(url);
    }),
  );
});

/* 订阅过期 / VAPID 密钥轮换时自动重订阅并上报，避免推送静默失效。 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    self.registration.pushManager
      .subscribe({
        userVisibleOnly: true,
        /* applicationServerKey 由服务端在 /api/push/subscribe 内协商；无 VAPID 上下文时交由服务端拒绝 */
        applicationServerKey: (event.oldSubscription && event.oldSubscription.options.applicationServerKey) || undefined,
      })
      .then((subscription) =>
        fetch('/api/push/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({
            subscription: subscription.toJSON(),
            previous: event.oldSubscription ? event.oldSubscription.endpoint : undefined,
          }),
        }).then((res) => {
          if (!res.ok) throw new Error('subscribe ' + res.status);
        }),
      )
      .catch((err) => {
        console.error('[sw] resubscribe failed', err);
      }),
  );
});
