// tests/security-review.test.mjs — 보안 리뷰 반영 회귀 테스트
// 대상: BYO 키 보관 정책(메모리 기본·명시적 저장) · CSP connect-src · 스트림 본문 상한 ·
//       레이트리밋/예산 원자화(fail-closed) · Cache API 활용 · Origin 정책 · 6to4/Teredo ·
//       quoteExistsInSource 엄격화 · statement 정수 검사 · DNS rebinding 한계 문서화 · CI
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import worker, { readJsonBody, isOriginAllowed } from '../worker/src/index.js';
import { GuardError, validateUrl, isPublicIp } from '../worker/src/security.js';
import { quoteExistsInSource, findStatementNumbers, verifyAndBuildFact } from '../worker/src/ai.js';

await import('../public/byo-store.js');
const ByoStore = globalThis.ByoStore;

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

/* ── 공용 목 ─────────────────────────────────────────────── */
const ARTICLE_URL = 'https://news.example.com/story';
const ARTICLE_HTML = `<!doctype html>
<html lang="en">
<head><title>Battery Breakthrough Test Article</title></head>
<body>
  <article>
    <h1>Battery Breakthrough Test Article</h1>
    <p>The new solid-state cell reached an energy density of 412 Wh/kg in laboratory tests.</p>
    <p>Capacity retention after 1,200 cycles was 91.3% in the control batch.</p>
    <p>The authors caution that the result is a hypothesis for large cells and has not yet been proven at scale.</p>
    <p>Independent reviewers said the assembly process still needs to be validated in a factory setting.</p>
  </article>
</body>
</html>`;

const FACT_OK = {
  headline_ko: '고체전해질 전지 실험실 결과',
  claims: [
    {
      short: '412 Wh/kg · 고체전해질', type: 'measurement', status: 'measured',
      statement: '새 고체전해질 전지는 실험실 시험에서 에너지 밀도 412 Wh/kg에 도달했다.',
      numbers: [{ token: '412 Wh/kg', value: '412', unit: 'Wh/kg' }],
      conditions: ['실험실 시험'],
      keywords: [{ label: '실험실 시험', kind: 'condition', any: ['실험실', 'laboratory'] }],
      quote: 'The new solid-state cell reached an energy density of 412 Wh/kg in laboratory tests.',
      source_section: 'Results',
    },
    {
      short: '91.3% · 용량 유지율', type: 'measurement', status: 'measured',
      statement: '대조군은 사이클 시험 후 용량 유지율이 91.3%였다.',
      numbers: [{ token: '91.3%', value: '91.3', unit: '%' }],
      conditions: ['대조군'],
      keywords: [{ label: '사이클 맥락', kind: 'condition', any: ['사이클', 'cycle'] }],
      quote: 'Capacity retention after 1,200 cycles was 91.3% in the control batch.',
      source_section: 'Results',
    },
    {
      short: '대형 셀 확장은 가설', type: 'hypothesis', status: 'hypothesis',
      statement: '저자들은 대형 셀로의 확장은 아직 가설이며 규모에서 입증되지 않았다고 밝혔다.',
      numbers: [], conditions: ['대형 셀'],
      keywords: [{ label: '불확실성 표지', kind: 'uncertainty', any: ['가설', '입증'] }],
      quote: 'The authors caution that the result is a hypothesis for large cells and has not yet been proven at scale.',
      source_section: 'Limits',
    },
  ],
};

const RENDER_OK = `# 고체전해질 전지 실험실 결과

실험실 시험에서 새 고체전해질 전지는 에너지 밀도 412 Wh/kg에 도달했다.

대조군은 사이클 시험에서 용량 유지율이 91.3%였다.

## 한계

저자들은 대형 셀로의 확장은 아직 가설이며 규모에서 입증되지 않았다고 밝혔다.`;

function memoryKV(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key, type) {
      if (!store.has(key)) return null;
      const v = store.get(key);
      if (type === 'json') { try { return JSON.parse(v); } catch (e) { return null; } }
      return v;
    },
    async put(key, val) { store.set(key, String(val)); },
    async delete(key) { store.delete(key); },
  };
}

function makeFetch() {
  const calls = [];
  const fn = async (url) => {
    const s = String(url);
    calls.push(s);
    const u = new URL(s);
    if (u.hostname === 'cloudflare-dns.com') {
      const type = u.searchParams.get('type');
      const body = type === 'A' ? { Answer: [{ name: u.searchParams.get('name'), type: 1, data: '93.184.216.34' }] } : { Answer: [] };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/dns-json' } });
    }
    if (u.pathname === '/robots.txt') return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    return new Response(ARTICLE_HTML, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  };
  fn.calls = calls;
  return fn;
}

function makeAI() {
  const calls = { fact: 0, render: 0 };
  const ai = {
    async run(model, input) {
      const sys = (input.messages && input.messages[0] && input.messages[0].content) || '';
      if (sys.includes('fact-layer extractor')) { calls.fact += 1; return { response: JSON.stringify(FACT_OK) }; }
      calls.render += 1;
      return { response: RENDER_OK };
    },
  };
  return { ai, calls };
}

function makeEnv({ ai = makeAI().ai, kv = memoryKV(), vars = {} } = {}) {
  return {
    AI: ai,
    CACHE: kv,
    ALLOWED_ORIGINS: 'https://lens.example.com',
    ALLOW_LOCAL_ORIGINS: 'true',
    AI_MODEL: '@cf/openai/gpt-oss-20b',
    OPENROUTER_MODEL: 'openai/gpt-4o-mini',
    RATE_LIMIT_PER_MIN: '100',
    NEURONS_PER_CALL: '45',
    DAILY_NEURON_BUDGET: '8000',
    ...vars,
  };
}

function req(pathname, { method = 'POST', body, origin = 'http://localhost:8787', ip = '203.0.113.10', headers = {} } = {}) {
  const h = { 'cf-connecting-ip': ip, ...(origin ? { origin } : {}), ...headers };
  if (method !== 'GET' && method !== 'HEAD' && body !== undefined) h['content-type'] = h['content-type'] || 'application/json';
  return new Request('https://lens.example.com' + pathname, {
    method,
    headers: h,
    body: body === undefined || method === 'GET' || method === 'HEAD' ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

function withFetch(t, mock) {
  const orig = globalThis.fetch;
  globalThis.fetch = mock;
  t.after(() => { globalThis.fetch = orig; });
}

function installEdgeCache(t) {
  const map = new Map();
  const cache = {
    async match(request) {
      const key = typeof request === 'string' ? request : request.url;
      if (!map.has(key)) return undefined;
      const item = map.get(key);
      return new Response(item.body, { status: 200, headers: item.headers });
    },
    async put(request, response) {
      const key = typeof request === 'string' ? request : request.url;
      const body = await response.clone().text();
      map.set(key, { body, headers: Object.fromEntries(response.headers.entries()) });
    },
  };
  const orig = globalThis.caches;
  globalThis.caches = { default: cache };
  t.after(() => {
    if (orig === undefined) delete globalThis.caches;
    else globalThis.caches = orig;
  });
  return map;
}

/* ── 1. CSP connect-src ─────────────────────────────────── */
test('CSP: Worker 정적 헤더와 index.html meta 모두 connect-src를 self로만 제한(openrouter.ai 제거)', async () => {
  const html = read('public/index.html');
  const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(meta, 'index.html meta CSP 존재');
  assert.match(meta[1], /connect-src 'self'(;|$)/);
  assert.ok(!/openrouter\.ai/i.test(meta[1]), 'meta CSP에 openrouter.ai 없음');

  const env = makeEnv({
    vars: { ASSETS: { fetch: async () => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }) } },
  });
  const res = await worker.fetch(new Request('https://lens.example.com/'), env);
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /connect-src 'self'(;|$)/);
  assert.ok(!/openrouter\.ai/i.test(csp), '응답 CSP에 openrouter.ai 없음');
});

/* ── 2. BYO 키 보관 정책 ────────────────────────────────── */
function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('BYO 키: 기본은 페이지 메모리만 — remember 없이는 localStorage에 아무것도 쓰지 않고 새 페이지에서 사라진다', () => {
  const st = fakeStorage();
  const store = ByoStore.createStore({ storage: st });
  const r = store.save({ key: 'sk-or-v1-mem', model: 'openai/gpt-4o-mini', remember: false });
  assert.equal(r.remembered, false);
  assert.equal(st.map.size, 0, 'localStorage에 쓰지 않음');
  assert.equal(store.snapshot().key, 'sk-or-v1-mem');
  assert.equal(store.snapshot().remembered, false);

  // 새 페이지(새 스토어)에서는 기본 메모리라 남아 있지 않다
  const next = ByoStore.createStore({ storage: st });
  assert.equal(next.load().key, '');
  assert.equal(next.load().remembered, false);
});

test('BYO 키: "이 기기에 기억하기"를 체크한 경우에만 localStorage 저장 · 해제/지우기 시 즉시 삭제', () => {
  const st = fakeStorage();
  const store = ByoStore.createStore({ storage: st });
  const r = store.save({ key: 'sk-or-v1-keep', model: 'google/gemini-2.5-flash', remember: true });
  assert.equal(r.remembered, true);
  assert.ok(st.map.has(ByoStore.KEY_PERSIST));

  const reloaded = ByoStore.createStore({ storage: st }).load();
  assert.equal(reloaded.key, 'sk-or-v1-keep');
  assert.equal(reloaded.model, 'google/gemini-2.5-flash');
  assert.equal(reloaded.remembered, true);

  // 체크 해제 후 저장 → localStorage에서 삭제, 메모리에는 남음
  const un = store.save({ key: 'sk-or-v1-keep', remember: false });
  assert.equal(un.remembered, false);
  assert.equal(st.map.size, 0);

  store.save({ key: 'sk-or-v1-keep', remember: true });
  store.clear();
  assert.equal(st.map.size, 0);
  assert.equal(store.snapshot().key, '');
});

test('BYO 키: 구버전 localStorage 영구 저장 키는 메모리로 옮기고 저장소에서 즉시 삭제', () => {
  const st = fakeStorage();
  st.setItem(ByoStore.LEGACY_KEY, 'sk-or-v1-legacy');
  st.setItem(ByoStore.LEGACY_MODEL, 'openai/gpt-4.1-mini');
  const loaded = ByoStore.createStore({ storage: st }).load();
  assert.equal(loaded.key, 'sk-or-v1-legacy');
  assert.equal(loaded.migrated, true);
  assert.equal(loaded.remembered, false);
  assert.ok(!st.map.has(ByoStore.LEGACY_KEY));
  assert.ok(!st.map.has(ByoStore.LEGACY_MODEL));
  assert.ok(!st.map.has(ByoStore.KEY_PERSIST), '다시 영구 저장하지 않는다');
});

test('BYO UI·문서: 체크박스 기본 unchecked, 안내 문구가 실제 구현과 일치(부정확한 문구 없음)', () => {
  const html = read('public/index.html');
  const app = read('public/app.js');
  const readme = read('README.md');
  assert.match(html, /id="byoRemember"/);
  assert.ok(!/id="byoRemember"[^>]*\bchecked\b/.test(html), '기본 체크되지 않음');
  assert.match(html, /페이지 메모리에만/);
  assert.ok(!/localStorage에만 보관/.test(html), '구 안내 문구 제거');
  assert.match(app, /ByoStore/);
  assert.ok(!/localStorage\.setItem\(LS_KEY/.test(app), 'app.js가 localStorage에 직접 키를 저장하지 않는다');
  assert.match(readme, /페이지 메모리/);
  assert.match(readme, /이 기기에 기억하기/);
  assert.ok(!/BYO 키는 localStorage에만 보관/.test(readme), '구 문서 문구 제거');
});

/* ── 3. readJsonBody 스트림 상한 ─────────────────────────── */
test('readJsonBody: Content-Length 없이도 스트림으로 maxBytes까지만 읽고 초과 즉시 cancel·413', async () => {
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new TextEncoder().encode('a'.repeat(64)));
      if (pulls > 10000) controller.close();
    },
    cancel() { cancelled = true; },
  });
  const request = new Request('https://lens.example.com/api/fact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: stream,
    duplex: 'half',
  });
  assert.equal(request.headers.get('content-length'), null, 'Content-Length 없음');
  await assert.rejects(
    readJsonBody(request, 256),
    (e) => e instanceof GuardError && e.code === 'body_too_large' && e.status === 413
  );
  assert.equal(cancelled, true, '초과 즉시 reader.cancel()');
  assert.ok(pulls < 100, '전체 스트림을 버퍼링하지 않는다 (pulls=' + pulls + ')');
});

test('readJsonBody: 정상 크기 JSON은 스트림에서 그대로 파싱', async () => {
  const request = new Request('https://lens.example.com/api/fact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/' }),
  });
  assert.deepEqual(await readJsonBody(request, 1024), { url: 'https://example.com/' });
});

/* ── 4. Origin 정책 · ALLOW_LOCAL_ORIGINS 기본값 ─────────── */
test('/api/extract: Origin 헤더가 없는 요청은 403 forbidden_origin (외부 fetch 프록시 차단), 같은 오리진은 허용', async (t) => {
  const mock = makeFetch();
  withFetch(t, mock);
  const env = makeEnv();
  const noOrigin = await worker.fetch(new Request('https://lens.example.com/api/extract', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
    body: JSON.stringify({ url: ARTICLE_URL }),
  }), env);
  assert.equal(noOrigin.status, 403);
  assert.equal((await noOrigin.json()).error, 'forbidden_origin');
  assert.equal(mock.calls.length, 0, 'Origin 없는 요청은 외부 fetch를 하지 않는다');

  const same = await worker.fetch(req('/api/extract', { body: { url: ARTICLE_URL }, origin: 'https://lens.example.com', ip: '203.0.113.51' }), env);
  assert.equal(same.status, 200);
  assert.equal((await same.json()).source.host, 'news.example.com');
});

test('ALLOW_LOCAL_ORIGINS: 운영 기본값은 false — env에 없으면 localhost 오리진을 거부한다', async (t) => {
  withFetch(t, makeFetch());
  assert.equal(isOriginAllowed('http://localhost:8787', {}), false);
  assert.equal(isOriginAllowed('http://127.0.0.1:8787', { ALLOW_LOCAL_ORIGINS: 'false' }), false);
  assert.equal(isOriginAllowed('http://localhost:8787', { ALLOW_LOCAL_ORIGINS: 'true' }), true);

  const env = makeEnv();
  delete env.ALLOW_LOCAL_ORIGINS;
  const denied = await worker.fetch(req('/api/extract', { body: { url: ARTICLE_URL }, origin: 'http://localhost:8787', ip: '203.0.113.52' }), env);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'forbidden_origin');
  // 같은 오리진은 ALLOW_LOCAL_ORIGINS와 무관하게 허용
  const self = await worker.fetch(req('/api/extract', { body: { url: ARTICLE_URL }, origin: 'https://lens.example.com', ip: '203.0.113.53' }), env);
  assert.equal(self.status, 200);

  const toml = read('wrangler.toml');
  assert.match(toml, /^\s*ALLOW_LOCAL_ORIGINS\s*=\s*"false"/m, 'wrangler.toml 운영 기본값 false');
});

/* ── 5. 레이트리밋 · 예산: 직렬화 · fail-closed · Cache API ─ */
test('레이트리밋: 같은 isolate 동시 요청도 직렬화 — 한도 1이면 둘 중 하나만 통과', async (t) => {
  withFetch(t, makeFetch());
  const env = makeEnv({ vars: { RATE_LIMIT_PER_MIN: '1' } });
  const ip = '198.51.100.201';
  const [a, b] = await Promise.all([
    worker.fetch(req('/api/extract', { body: { url: 'not a url' }, ip }), env),
    worker.fetch(req('/api/extract', { body: { url: 'not a url' }, ip }), env),
  ]);
  assert.deepEqual([a.status, b.status].sort((x, y) => x - y), [400, 429]);
});

test('레이트리밋 fail-closed: KV 읽기/쓰기 실패 시 조용히 통과하지 않고 503 rate_limit_unavailable + 로그', async (t) => {
  const errSpy = t.mock.method(console, 'error', () => {});
  withFetch(t, makeFetch());

  const readFail = makeEnv({ kv: { async get() { throw new Error('kv down'); }, async put() {} } });
  const r1 = await worker.fetch(req('/api/extract', { body: { url: 'not a url' }, ip: '198.51.100.202' }), readFail);
  assert.equal(r1.status, 503);
  assert.equal((await r1.json()).error, 'rate_limit_unavailable');

  const writeFail = makeEnv({ kv: { async get() { return null; }, async put() { throw new Error('KV write quota'); } } });
  const r2 = await worker.fetch(req('/api/extract', { body: { url: 'not a url' }, ip: '198.51.100.203' }), writeFail);
  assert.equal(r2.status, 503);
  assert.equal((await r2.json()).error, 'rate_limit_unavailable');
  assert.ok(errSpy.mock.calls.length >= 2, '실패를 명시적으로 로깅');
});

test('예산 fail-closed: budget KV 읽기/쓰기 실패 시 AI를 호출하지 않고 503 budget_unavailable', async (t) => {
  t.mock.method(console, 'error', () => {});
  withFetch(t, makeFetch());

  const kv = memoryKV();
  const origPut = kv.put;
  kv.put = async (key, val) => {
    if (String(key).startsWith('budget:')) throw new Error('KV write quota');
    return origPut(key, val);
  };
  const { ai, calls } = makeAI();
  const env = makeEnv({ ai, kv });
  const res = await worker.fetch(req('/api/fact', { body: { url: ARTICLE_URL }, ip: '203.0.113.60' }), env);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, 'budget_unavailable');
  assert.equal(calls.fact, 0, '예산 예약 실패 시 Workers AI 호출 없음');

  const kvRead = memoryKV();
  const origGet = kvRead.get;
  kvRead.get = async (key, type) => {
    if (String(key).startsWith('budget:')) throw new Error('KV read down');
    return origGet(key, type);
  };
  const { ai: ai2, calls: calls2 } = makeAI();
  const env2 = makeEnv({ ai: ai2, kv: kvRead });
  const res2 = await worker.fetch(req('/api/fact', { body: { url: ARTICLE_URL }, ip: '203.0.113.61' }), env2);
  assert.equal(res2.status, 503);
  assert.equal((await res2.json()).error, 'budget_unavailable');
  assert.equal(calls2.fact, 0);
});

test('Cache API 활용: 운영(caches.default)에서는 레이트리밋·fact/render 캐시를 KV에 쓰지 않고 예산만 KV에 쓴다', async (t) => {
  const cacheMap = installEdgeCache(t);
  withFetch(t, makeFetch());
  const { ai, calls } = makeAI();
  const kv = memoryKV();
  const env = makeEnv({ ai, kv });

  const r1 = await worker.fetch(req('/api/fact', { body: { url: ARTICLE_URL }, ip: '203.0.113.31' }), env);
  assert.equal(r1.status, 200);
  const fact = (await r1.json()).fact;
  const r2 = await worker.fetch(req('/api/render', { body: { fact, lens: 'researcher' }, ip: '203.0.113.32' }), env);
  assert.equal(r2.status, 200);

  const kvKeys = Array.from(kv.store.keys());
  assert.ok(!kvKeys.some((k) => k.startsWith('rl:')), '레이트리밋 카운터는 Cache API 사용');
  assert.ok(!kvKeys.some((k) => k.startsWith('fact:') || k.startsWith('render:')), 'fact/render 캐시는 Cache API 사용');
  assert.ok(kvKeys.some((k) => k.startsWith('budget:')), '일일 예산만 KV');
  assert.ok(cacheMap.size >= 4, 'Cache API에 rl·fact·render 저장 (entries=' + cacheMap.size + ')');

  // 같은 URL 재요청 → Cache API 히트(cached true), AI 추가 호출 없음
  const r3 = await worker.fetch(req('/api/fact', { body: { url: ARTICLE_URL }, ip: '203.0.113.33' }), env);
  const j3 = await r3.json();
  assert.equal(j3.meta.cached, true);
  assert.equal(calls.fact, 1);
  assert.equal(calls.render, 1);
});

/* ── 6. IPv6 6to4 · Teredo ───────────────────────────────── */
test('IPv6 6to4(2002::/16)·Teredo(2001:0000::/32) 내장 IPv4 검사', () => {
  assert.equal(isPublicIp('2002:7f00:0001::'), false, '6to4 + 127.0.0.1');
  assert.equal(isPublicIp('2002:0a00:0001::'), false, '6to4 + 10.0.0.1');
  assert.equal(isPublicIp('2002:5db8:d822::'), true, '6to4 + 93.184.216.34');
  assert.equal(isPublicIp('2001:0000:4136:e378:8000:63bf:80ff:fffe'), false, 'Teredo 클라이언트 127.0.0.1(XOR)');
  assert.equal(isPublicIp('2001:0000:0a00:0001:0000:0000:80ff:fffe'), false, 'Teredo 서버 10.0.0.1');
  assert.equal(isPublicIp('2001:0000:5db8:d822:0000:0000:f7f7:f7f7'), true, 'Teredo 서버 93.184.216.34 · 클라이언트 8.8.8.8');

  assert.throws(() => validateUrl('http://[2002:7f00:0001::]/'), (e) => e.code === 'ssrf_blocked');
  assert.throws(() => validateUrl('http://[2001:0000:4136:e378:8000:63bf:80ff:fffe]/'), (e) => e.code === 'ssrf_blocked');
});

/* ── 7. quoteExistsInSource 엄격화 · statement 정수 검사 ─── */
test('quoteExistsInSource: 전체 인용 또는 모든 ... 조각이 순서대로 원문에 있어야 통과', () => {
  const src = 'The new solid-state cell reached an energy density of 412 Wh/kg in laboratory tests. '
    + 'Capacity retention after 1,200 cycles was 91.3% in the control batch. '
    + 'The authors caution that the result is a hypothesis for large cells and has not yet been proven at scale.';

  assert.equal(quoteExistsInSource('Capacity retention after 1,200 cycles was 91.3% in the control batch.', src), true, '전체 인용 일치');

  // 80자 초과 인용의 앞부분만 맞고 뒷부분을 지어낸 경우 → 거부
  const prefix = 'The new solid-state cell reached an energy density of 412 Wh/kg in laboratory tests.';
  assert.ok(prefix.length > 80);
  assert.equal(quoteExistsInSource(prefix + ' This fabricated tail is not in the source at all.', src), false, '앞 80자만 맞는 인용 거부');

  // ... 조각 하나만 맞고 다른 조각을 지어낸 경우 → 거부
  assert.equal(quoteExistsInSource('Capacity retention after 1,200 cycles was 91.3% ... completely fabricated conclusion by the authors', src), false, '일부 조각만 맞는 인용 거부');

  // 모든 조각이 순서대로 있으면 통과
  assert.equal(quoteExistsInSource('The new solid-state cell reached an energy density of 412 Wh/kg ... Capacity retention after 1,200 cycles was 91.3%', src), true, '모든 조각 순서 일치');

  // 순서가 뒤바뀐 조각 → 거부
  assert.equal(quoteExistsInSource('Capacity retention after 1,200 cycles was 91.3% ... The new solid-state cell reached an energy density of 412 Wh/kg', src), false, '조각 순서 불일치 거부');

  // 짧은 조각(8자 미만)은 신뢰하지 않는다
  assert.equal(quoteExistsInSource('the ... in laboratory tests.', src), false);
});

test('findStatementNumbers: 단위 없는 정수도 검출하고, 코드·단어 속 숫자는 제외', () => {
  assert.deepEqual(findStatementNumbers('효율이 3배로 늘고 500 mL를 썼다.'), ['3', '500']);
  assert.deepEqual(findStatementNumbers('3D 프린팅과 COVID-19, RNA-seq2는 숫자가 아니다.'), []);
  assert.deepEqual(findStatementNumbers('2026년 12월 28일에 91.3%를 기록했다.'), ['2026', '12', '28', '91.3']);
  assert.deepEqual(findStatementNumbers('1,200 cycles'), ['1200']);

  const src = 'The new solid-state cell reached an energy density of 412 Wh/kg in laboratory tests.';
  const { fact, dropped } = verifyAndBuildFact({
    claims: [
      { short: 'ok', statement: '에너지 밀도는 412 Wh/kg였다.', numbers: [{ token: '412 Wh/kg' }], keywords: [], quote: '' },
      { short: 'stray', statement: '실험은 3가지 조건에서 412 Wh/kg를 넘었다.', numbers: [{ token: '412 Wh/kg' }], keywords: [], quote: '' },
    ],
  }, { text: src, source: { url: 'https://news.example.com/story', title: 'Battery', lang: 'en', published: '' } });
  assert.equal(fact.claims.length, 1, '단위 없는 정수 3이 허용 목록에 없어 해당 claim은 drop');
  assert.ok(dropped.some((d) => d.reason === 'statement_number' && d.numbers.includes('3')));
});

/* ── 8. 문서화 · CI ─────────────────────────────────────── */
test('DNS rebinding TOCTOU 한계를 security.js 주석과 README에 솔직하게 명시', () => {
  const sec = read('worker/src/security.js');
  const readme = read('README.md');
  assert.match(sec, /DNS rebinding|TOCTOU/i);
  assert.match(sec, /다시 해석/);
  assert.match(readme, /DNS rebinding|TOCTOU/i);
  assert.match(readme, /다시 해석|재해석/);
  assert.match(readme, /플랫폼|Workers/);
  assert.match(readme, /Durable Object/);
});

test('CI 워크플로: npm test · gitleaks · semgrep · osv-scanner가 모두 들어 있다', () => {
  // GitHub App workflows 권한 제한으로 아직 .github/workflows/ci.yml 로 직접 올리지 못해
  // 같은 내용을 .github/ci-workflow.yml 템플릿으로 둔다(권한 부여 후 workflows/ci.yml 로 이동).
  const wfPath = fs.existsSync(path.join(root, '.github/workflows/ci.yml')) ? '.github/workflows/ci.yml' : '.github/ci-workflow.yml';
  const ci = read(wfPath);
  assert.match(ci, /npm test/);
  assert.match(ci, /gitleaks\/gitleaks-action@v2/);
  assert.match(ci, /semgrep/);
  assert.match(ci, /osv-scanner/);
  assert.ok(fs.existsSync(path.join(root, '.github/semgrep.yml')));
  assert.ok(fs.existsSync(path.join(root, '.gitleaks.toml')));
});
