/* public/sw.js — Lens Reader Service Worker (정적 앱 셸 캐시 전용)
 * 원칙:
 *  - 캐시하는 것은 아래 SHELL 목록의 같은 출처 정적 자산뿐이다(install 단계의 addAll이 유일한 캐시 쓰기).
 *  - /api/* 는 GET·POST 모두 가로채지 않고 캐시하지도 않는다(네트워크 전용 · 원문 절대 미저장).
 *  - 셸 목록 밖의 경로와 교차 출처 요청도 가로채지 않는다(브라우저 기본 동작 = 캐시 없음).
 *  - fetch 단계에서 cache.put 을 호출하는 곳은 없다.
 */
'use strict';

const SW_VERSION = 'v3-2026-12-30';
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

  event.respondWith(caches.match(key).then((hit) => hit || fetch(req)));
});
