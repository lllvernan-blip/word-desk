/* 单词场景练习台 · Service Worker */
const CACHE = 'wtp-shell-v78';
const CORE = [
  './',
  './index.html',
  './styles.css',
  './env.js',
  './app.js',
  './words-core.js',
  './words.js',
  './roots-data.js',
  './manifest.webmanifest',
  './NOTICE.md',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './content/manifest.json',
  './content/roots.json',
  './content/sensitive.json',
  './content/examples.json',
  './content/pronunciation/read-past-v1.mp3',
  './content/pronunciation/read-present-v1.mp3',
  './content/pronunciation/record-noun-v1.mp3',
  './content/pronunciation/record-verb-v1.mp3',
  './audio/index.json'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('wtp-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function fetchAndCache(req) {
  let write = Promise.resolve();
  const response = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (res && res.ok) {
      // Clone before handing the body to the caller, not after caches.open.
      const copy = res.clone();
      write = caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  });
  return { response, done: response.then(() => write).catch(() => {}) };
}

async function cachedFallback(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  if (req.mode === 'navigate') return caches.match('./index.html');
  return null;
}

function networkFirst(req, event) {
  const net = fetchAndCache(req);
  event.waitUntil(net.done);
  return net.response.then(async (res) => {
    if (res && res.ok) return res;
    return (await cachedFallback(req)) || res || Response.error();
  }).catch(async () => (await cachedFallback(req)) || Response.error());
}

function cacheFirst(req, bgUpdate, event) {
  let update = Promise.resolve();
  const response = caches.match(req).then((hit) => {
    if (hit && !bgUpdate) return hit;
    const net = fetchAndCache(req);
    update = net.done;
    return hit || net.response.catch(() => Response.error());
  });
  event.waitUntil(response.then(() => update).catch(() => {}));
  return response;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/audio/')) {
    if (req.headers.get('range')) return;
    e.respondWith(/\/audio\/index\.json$/.test(url.pathname) ? networkFirst(req, e) : cacheFirst(req, false, e));
    return;
  }
  if (/\/content\/sensitive\.json$/.test(url.pathname)) {
    e.respondWith(cacheFirst(req, true, e));
    return;
  }
  const isNetFirst = req.mode === 'navigate'
    || (req.headers.get('accept') || '').includes('text/html')
    || url.pathname.includes('/content/')
    || /\/(app\.js|env\.js|styles\.css)$/.test(url.pathname);
  e.respondWith(isNetFirst ? networkFirst(req, e) : cacheFirst(req, true, e));
});
