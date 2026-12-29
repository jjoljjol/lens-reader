/* public/sw.js — Lens Reader Service Worker (정적 앱 셸 캐시 전용 · stale-while-revalidate)
 * 원칙:
 *  - 캐시하는 것은 아래 SHELL 목록의 같은 출처 정적 자산뿐이다.
 *  - /api/* 는 GET·POST 모두 가로채지 않고 캐시하지도 않는다(네트워크 전용 · 원문 절대 미저장).
 *  - 셸 목록 밖의 경로와 교차 출처 요청도 가로채지 않는다(브라우저 기본 동작 = 캐시 없음).
 *  - fetch 단계의 cache.put 은 SHELL 목록에 있는 같은 출처 GET 자산의 백그라운드 재검증에만 쓴다.
 *    (이 분기는 /api/*·교차 출처·POST·SHELL 목록 밖을 모두 걸러낸 뒤에만 도달한다.)
 */
'use strict';

const SW_VERSION = 'v4-2026-12-30';
const CACHE_PREFIX = 'lens-reader-';
const CACHE_NAME = CACHE_PREFIX + SW_VERSION;
const SHELL_INDEX = './index.html';
const SHELL = [
  './',
  SHELL_INDEX,
  './styles.css',
  './app.js',
  './cartridges.js',
  './lens-core.js',
  './byo-store.js',
  './share-core.js',
  './custom-cart.js',
  './history-store.js',
  './samples.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

function shellKeyFor(pathname) {
  if (pathname === '/' || pathname === '') return SHELL_INDEX;
  return '.' + pathname;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      .then(() => (typeof self.skipWaiting === 'function' ? self.skipWaiting() : undefined))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      ))
      .then(() => (self.clients && typeof self.clients.claim === 'function' ? self.clients.claim() : undefined))
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return; // POST 등은 그대로 통과
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // 교차 출처 미개입
  if (url.pathname.indexOf('/api/') === 0) return; // API는 네트워크 전용 · 캐시 금지

  if (req.mode === 'navigate') {
    // 네트워크 우선 → 오프라인일 때만 캐시된 앱 셸로 폴백
    event.respondWith(
      fetch(req).catch(() => caches.match(SHELL_INDEX).then((hit) => hit || caches.match('./')))
    );
    return;
  }

  const key = shellKeyFor(url.pathname);
  if (SHELL.indexOf(key) === -1) return; // 셸 목록 밖 정적 파일은 캐시하지 않고 통과

  // stale-while-revalidate: SHELL 자산만 해당.
  //  - 캐시에 있으면 즉시 반환하고, 백그라운드 fetch로 재검증해 200 응답만 cache.put 한다.
  //  - 캐시에 없으면 네트워크 응답을 반환하고 같은 응답을 캐시에 넣는다.
  event.respondWith((async () => {
    let cache = null;
    let cached;
    try {
      cache = await caches.open(CACHE_NAME);
      cached = await cache.match(key);
    } catch (e) {
      cache = null;
      cached = undefined;
    }

    const network = fetch(req).then((res) => {
      if (cache && res && res.status === 200) {
        const copy = res.clone();
        return cache.put(key, copy).then(() => res, () => res);
      }
      return res;
    }, (err) => {
      if (cached) return cached;
      throw err;
    });

    if (cached) {
      // 즉시 응답 + 백그라운드 갱신. 갱신 실패는 조용히 무시하고 캐시를 유지한다.
      event.waitUntil(network.then(() => undefined, () => undefined));
      return cached;
    }
    return network;
  })());
});
