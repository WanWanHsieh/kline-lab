// 這個 service worker 不快取任何檔案（網站每次都要拿最新版），只負責兩件事：
// 讓網站可以「加入主畫面」，以及顯示到價提醒的系統通知（Android、iPhone 主畫面 App 只能透過它發通知）
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// 點通知：切回已開著的網站（帶到那檔股票），沒開就開一個新的
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const c = list[0];
    if (c) return c.focus().then(() => c.navigate?.(url));
    return self.clients.openWindow(url);
  }));
});
