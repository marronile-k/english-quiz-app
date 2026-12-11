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
