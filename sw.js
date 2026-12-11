// Service Worker：アプリのファイルをスマホの中にしまっておき、電波がなくても開けるようにする
// やり方は「ネット優先」：まずネットから最新を取りに行き、取れたらしまい直す。取れなければしまってあるものを出す。
// そのため、GitHub に新しい版を送れば、次に電波のあるところで開いたときに新しい版になる。

const CACHE = 'english-quiz-v1';
const FILES = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './words.json',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/badge-96.png',
];

// 初めて入れたとき：ファイルをまとめてしまう
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
  self.skipWaiting();
});

// 新しい版に切り替わったとき：名前の違う古いしまい物を捨てる
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ファイルを読むたびに：ネット優先、だめならしまってあるもの
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});

// ---- 毎朝の通知（2026-12-11 追加） ----
// 職場の PC（tools/send-push.ps1、Windows のタスクで毎朝5時）から合図が届いたら、通知を出す。
// 合図に中身はないので、出す文はここで決める。
self.addEventListener('push', (event) => {
  event.waitUntil(self.registration.showNotification('Ortho Words', {
    body: 'おはようございます。今日の10問をどうぞ。',
    icon: 'icons/icon-192.png',
    badge: 'icons/badge-96.png', // 通知バーに出る白い小さなアイコン
    tag: 'daily',                 // 前の日の通知が残っていたら、置き換える
  }));
});

// 通知を押したら、アプリを開く（もう開いていれば、それを前に出す）
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if ('focus' in c) return c.focus();
    }
    return self.clients.openWindow('./');
  })());
});
