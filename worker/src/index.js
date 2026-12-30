/* worker/src/index.js — AIorSI URL Lens Reader Worker 진입점
 * 라우트:
 *   GET  /api/health   → 상태 확인 (클라이언트가 온라인/로컬 모드 판별)
 *   POST /api/extract  → { url } 원문 메타만 반환 (본문 텍스트·HTML 미반환)
 *   POST /api/fact     → { url } [X-OpenRouter-Key] 원문 수집 → fact.json 생성·서버 검증 → { source, fact }
 *   POST /api/render   → { fact, lens } [X-OpenRouter-Key] fact+카트리지 → 렌더링 + Fact-Lock 재검증
 *   그 외 경로         → Cloudflare 정적 자산(env.ASSETS) 서빙 + 보안 헤더(CSP·noindex)
 */
import '../../public/lens-core.js';
import '../../public/cartridges.js';
import '../../public/custom-cart.js';
import {
  GuardError, LIMITS, validateUrl, fetchAndExtract,
} from './security.js';
import {
  extractFact, renderLens, getCartridge, sanitizeOpenRouterModel, validateCustomEndpoint, DEFAULT_AI_MODEL, DEFAULT_OPENROUTER_MODEL,
} from './ai.js';

const LensCore = globalThis.LensCore;
const CustomCart = globalThis.CustomCart;

export const VERSION = '0.3.0';

// 브라우저는 OpenRouter를 직접 호출하지 않는다(Worker가 1회성 중계) → connect-src는 'self'만
const STATIC_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/* ── 유틸 ───────────────────────────────────────────────── */
async function sha256Hex(str) {
  const data = new TextEncoder().encode(String(str));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function kstDateKey() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function parseAllowedOrigins(env) {
  return String((env && env.ALLOWED_ORIGINS) || '').split(',')
    .map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
}

export function isOriginAllowed(origin, env) {
  if (!origin) return false;
  if (parseAllowedOrigins(env).includes(origin)) return true;
  // 로컬 개발 오리진은 ALLOW_LOCAL_ORIGINS === 'true'를 명시했을 때만 허용한다(운영 기본값 false)
  if (String((env && env.ALLOW_LOCAL_ORIGINS) ?? 'false').toLowerCase() === 'true') {
    try {
      const u = new URL(origin);
      const h = u.hostname;
      if ((u.protocol === 'http:' || u.protocol === 'https:') && (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1')) return true;
    } catch (e) { /* ignore */ }
  }
  return false;
}

function corsHeaders(origin, env, selfOrigin = false) {
  // 같은 오리진(자체 정적 페이지)도 ACAO를 echo한다 — preflight/응답 헤더 일관성.
  // 허용 목록(ALLOWED_ORIGINS·로컬) 밖의 교차 오리진에는 여전히 붙이지 않는다.
  if (!origin || (!selfOrigin && !isOriginAllowed(origin, env))) return {};
  return { 'access-control-allow-origin': origin, 'vary': 'Origin' };
}

function jsonResponse(data, status, origin, env, extra = {}, selfOrigin = false) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
      'referrer-policy': 'no-referrer',
      ...corsHeaders(origin, env, selfOrigin),
      ...extra,
    },
  });
}

function withStaticHeaders(res) {
  const headers = new Headers(res.headers);
  headers.set('content-security-policy', STATIC_CSP);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('x-robots-tag', 'noindex, nofollow');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-frame-options', 'DENY');
  headers.set('permissions-policy', 'geolocation=(), camera=(), microphone=()');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/* ── 요청 바디 ──────────────────────────────────────────── *
 * Content-Length 헤더 유무와 무관하게 스트림(getReader)으로 maxBytes까지만 읽는다.
 * 초과하는 순간 reader.cancel() 후 413. Content-Length가 없거나 거짓이어도 전량 버퍼링하지 않는다.
 */
export async function readJsonBody(request, maxBytes = 16384) {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) throw new GuardError('unsupported_media_type', 'Content-Type: application/json 요청만 받습니다.', 415);
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) {
    try { if (request.body && typeof request.body.cancel === 'function') await request.body.cancel(); } catch (e) { /* ignore */ }
    throw new GuardError('body_too_large', '요청 본문이 너무 큽니다.', 413);
  }
  let bytes;
  if (!request.body || typeof request.body.getReader !== 'function') {
    // 스트림이 없는 환경의 폴백 — 읽은 뒤에도 크기를 검사한다
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new GuardError('body_too_large', '요청 본문이 너무 큽니다.', 413);
    bytes = buf;
  } else {
    const reader = request.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          total += value.byteLength;
          if (total > maxBytes) {
            try { await reader.cancel(); } catch (e) { /* ignore */ }
            throw new GuardError('body_too_large', '요청 본문이 너무 큽니다.', 413);
          }
          chunks.push(value);
        }
      }
    } finally {
      try { reader.releaseLock(); } catch (e) { /* ignore */ }
    }
    bytes = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
  }
  if (!bytes.byteLength) return {};
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch (e) {
    throw new GuardError('invalid_json', '요청 JSON을 해석할 수 없습니다.', 400);
  }
}

/* ── Cache API · KV 어댑터 ──────────────────────────────── *
 * 무료 KV는 쓰기 1,000/일이라 레이트리밋 카운터·24h 캐시까지 KV에 쓰면 금방 소진된다.
 * → 레이트리밋 카운터와 fact/render 24h 캐시는 Cache API(caches.default, 무료·쓰기 한도 없음)를 먼저 쓰고,
 *   Cache API가 없는 환경(로컬 Node 테스트·모의)에서는 KV로 폴백한다.
 * → 일일 AI 예산은 전역 공유가 필요하므로 KV를 쓴다(아래 makeBudgetEnsurer).
 * 한계: Cache API는 데이터센터(콜로) 단위라 전역 공유가 아니다. 레이트리밋은 콜로별 근사이고,
 *       KV get→put도 원자적이지 않아 서로 다른 isolate의 동시 요청은 한도를 조금 넘길 수 있다.
 *       정확한 전역 원자 카운터가 필요하면 Durable Object로 이관한다(README 7·8절).
 */
const INTERNAL_CACHE_BASE = 'https://cache.url-lens-reader.internal/';

function getEdgeCache() {
  try {
    if (typeof caches !== 'undefined' && caches && caches.default && typeof caches.default.match === 'function' && typeof caches.default.put === 'function') {
      return caches.default;
    }
  } catch (e) { /* ignore */ }
  return null;
}

function edgeCacheRequest(key) {
  return new Request(INTERNAL_CACHE_BASE + key, { method: 'GET' });
}

async function edgeCacheGetJson(key) {
  const cache = getEdgeCache();
  if (!cache) return { available: false, value: null };
  try {
    const res = await cache.match(edgeCacheRequest(key));
    if (!res) return { available: true, value: null };
    return { available: true, value: await res.json() };
  } catch (e) {
    return { available: false, value: null };
  }
}

async function edgeCachePutJson(key, value, ttlSeconds) {
  const cache = getEdgeCache();
  if (!cache) return false;
  try {
    const res = new Response(JSON.stringify(value), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `max-age=${ttlSeconds}` },
    });
    await cache.put(edgeCacheRequest(key), res);
    return true;
  } catch (e) {
    return false;
  }
}

async function getCachedJson(env, key) {
  const edge = await edgeCacheGetJson(key);
  if (edge.available) return edge.value;
  if (env.CACHE && typeof env.CACHE.get === 'function') {
    try { return await env.CACHE.get(key, 'json'); } catch (e) { return null; }
  }
  return null;
}

async function putCachedJson(env, key, value, ttlSeconds) {
  if (await edgeCachePutJson(key, value, ttlSeconds)) return;
  if (env.CACHE && typeof env.CACHE.put === 'function') {
    try { await env.CACHE.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds }); }
    catch (e) { console.error('[cache] KV put failed'); }
  }
}

/* 같은 isolate 안의 동시 요청은 카운터 갱신(get→check→put)을 직렬화한다 */
let counterChain = Promise.resolve();
function withCounterLock(fn) {
  const run = counterChain.then(fn, fn);
  counterChain = run.then(() => undefined, () => undefined);
  return run;
}

/* ── 레이트리밋 (IP 해시 × 분) ──────────────────────────── *
 * Cache API 카운터 우선 → 실패·미지원 시 KV 폴백. 어느 쪽도 읽기/쓰기가 안 되면 fail-closed(503)로
 * 제한이 조용히 꺼지지 않게 한다.
 */
async function enforceRateLimit(request, env) {
  const ip = request.headers.get('cf-connecting-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const ipHash = (await sha256Hex('rl|' + ip)).slice(0, 16);
  const minute = Math.floor(Date.now() / 60000);
  const key = `rl:${ipHash}:${minute}`;
  const limit = Number(env.RATE_LIMIT_PER_MIN || 6);
  const msg = `요청이 너무 잦습니다. 1분에 ${limit}회까지 사용할 수 있습니다. 잠시 후 다시 시도해 주세요.`;

  return withCounterLock(async () => {
    const cache = getEdgeCache();
    if (cache) {
      try {
        const hit = await cache.match(edgeCacheRequest(key));
        const count = hit ? (Number(await hit.text()) || 0) : 0;
        if (count >= limit) throw new GuardError('rate_limited', msg, 429);
        const next = new Response(String(count + 1), {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'max-age=120' },
        });
        await cache.put(edgeCacheRequest(key), next);
        return;
      } catch (e) {
        if (e instanceof GuardError) throw e;
        // Cache API 실패 → KV 폴백으로 제한 유지
      }
    }
    if (!env.CACHE || typeof env.CACHE.get !== 'function' || typeof env.CACHE.put !== 'function') {
      console.error('[rate_limit] counter store unavailable');
      throw new GuardError('rate_limit_unavailable', '요청 한도를 확인할 수 없어 잠시 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.', 503);
    }
    let count;
    try {
      count = Number(await env.CACHE.get(key)) || 0;
    } catch (e) {
      console.error('[rate_limit] counter read failed');
      throw new GuardError('rate_limit_unavailable', '요청 한도를 확인할 수 없어 잠시 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.', 503);
    }
    if (count >= limit) throw new GuardError('rate_limited', msg, 429);
    try {
      await env.CACHE.put(key, String(count + 1), { expirationTtl: 120 });
    } catch (e) {
      // fail-closed: 카운터를 기록하지 못하면 제한이 꺼진 채 통과시키지 않는다
      console.error('[rate_limit] counter write failed');
      throw new GuardError('rate_limit_unavailable', '요청 한도를 확인할 수 없어 잠시 처리할 수 없습니다. 잠시 후 다시 시도해 주세요.', 503);
    }
  });
}

/* ── 일일 AI 예산 카운터 (KV, fail-closed) ──────────────── *
 * 무료 Workers AI 호출 전에 per(추정 Neurons)만큼 예약(increment)한다.
 * 읽기·쓰기 실패를 catch로 삼키지 않고 503 budget_unavailable로 닫는다.
 * 같은 isolate 안에서는 withCounterLock으로 직렬화(교차 isolate 원자성은 README 7·8절 한계 참고).
 */
function makeBudgetEnsurer(env, isByo) {
  const ensureBudget = async function ensureBudget() {
    if (isByo) return; // BYO 키는 사용자 한도를 쓰므로 예산 무관
    if (!env.CACHE || typeof env.CACHE.get !== 'function' || typeof env.CACHE.put !== 'function') {
      console.error('[budget] KV binding unavailable');
      throw new GuardError('budget_unavailable', '무료 AI 한도를 확인할 수 없어 지금은 쓸 수 없습니다. 내 OpenRouter 키로 계속하거나 잠시 후 다시 시도하세요.', 503);
    }
    const key = 'budget:' + kstDateKey();
    const per = Number(env.NEURONS_PER_CALL || 45);
    const cap = Number(env.DAILY_NEURON_BUDGET || 8000);
    await withCounterLock(async () => {
      let cur;
      try { cur = await env.CACHE.get(key, 'json'); }
      catch (e) {
        console.error('[budget] counter read failed');
        throw new GuardError('budget_unavailable', '무료 AI 한도를 확인할 수 없어 지금은 쓸 수 없습니다. 내 OpenRouter 키로 계속하거나 잠시 후 다시 시도하세요.', 503);
      }
      cur = cur && typeof cur === 'object' ? cur : { neurons: 0, calls: 0 };
      const used = Number(cur.neurons) || 0;
      if (used + per > cap) {
        throw new GuardError('budget_exhausted', '오늘의 무료 AI 한도를 다 썼습니다. 내 OpenRouter 키로 계속하거나 매일 09:00(KST) 이후에 다시 시도하세요.', 429);
      }
      const next = { neurons: used + per, calls: (Number(cur.calls) || 0) + 1 };
      try { await env.CACHE.put(key, JSON.stringify(next), { expirationTtl: 172800 }); }
      catch (e) {
        console.error('[budget] counter write failed');
        throw new GuardError('budget_unavailable', '무료 AI 한도를 확인할 수 없어 지금은 쓸 수 없습니다. 내 OpenRouter 키로 계속하거나 잠시 후 다시 시도하세요.', 503);
      }
      // 남은 무료 변환 횟수 추정치(UI 슬롯용) — 실제 차감은 다음 요청에서 반영된다
      ensureBudget.remaining = Math.max(0, Math.floor((cap - next.neurons) / per));
      ensureBudget.limit = Math.floor(cap / per);
    });
  };
  ensureBudget.remaining = null;
  ensureBudget.limit = null;
  ensureBudget.byo = !!isByo;
  return ensureBudget;
}

/* 무료 경로 응답에만 남은 무료 변환 횟수 헤더를 붙인다(BYO·캐시·실패 응답에는 없음) */
function quotaHeaders(ensureBudget) {
  if (!ensureBudget || ensureBudget.byo || ensureBudget.remaining == null) return {};
  return {
    'x-daily-free-remaining': String(ensureBudget.remaining),
    'x-daily-free-limit': String(ensureBudget.limit == null ? '' : ensureBudget.limit),
  };
}

/* ── BYO 키 (요청 1회성, 저장·로그 금지) ──────────────────
 * 기본은 OpenRouter. x-byo-base-url 헤더가 있으면 커스텀 OpenAI 호환
 * 엔드포인트로 본다(예: 개인 라우터). 주소 검증은 validateCustomEndpoint가
 * 맡고, 공개 무료 경로에는 어떤 경우에도 붙지 않는다. */
function getByo(request, body, env) {
  const raw = request.headers.get('x-openrouter-key');
  const key = (raw || '').trim();
  if (!key) return null;
  if (key.length > 220 || /[\s\r\n]/.test(key)) {
    throw new GuardError('invalid_key', 'API 키 형식이 올바르지 않습니다.', 400);
  }
  const requestedModel = body && typeof body.model === 'string' ? body.model : '';
  const baseUrl = (request.headers.get('x-byo-base-url') || '').trim();
  if (baseUrl) {
    validateCustomEndpoint(baseUrl); // 형식·SSRF 사전 검증(호출 시 재검증)
    return { key, model: sanitizeOpenRouterModel(requestedModel) || 'auto', provider: 'custom', baseUrl };
  }
  const model = sanitizeOpenRouterModel(requestedModel) || sanitizeOpenRouterModel(env.OPENROUTER_MODEL) || DEFAULT_OPENROUTER_MODEL;
  return { key, model, provider: 'openrouter' };
}

/* ── 엔드포인트 ─────────────────────────────────────────── */
function handleHealth(env) {
  return {
    ok: true,
    name: 'AIorSI URL Lens Reader API',
    version: VERSION,
    ai: {
      workersAi: !!(env.AI && typeof env.AI.run === 'function'),
      model: env.AI_MODEL || DEFAULT_AI_MODEL,
      openrouterDefaultModel: env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL,
      byoProvider: 'openrouter+custom',
    },
    storage: {
      edgeCache: !!getEdgeCache(),
      kv: !!(env.CACHE && typeof env.CACHE.get === 'function' && typeof env.CACHE.put === 'function'),
    },
    limits: {
      maxResponseBytes: LIMITS.MAX_RESPONSE_BYTES,
      fetchTimeoutMs: LIMITS.FETCH_TIMEOUT_MS,
      maxRedirects: LIMITS.MAX_REDIRECTS,
      maxTextChars: LIMITS.MAX_TEXT_CHARS,
      rateLimitPerMin: Number(env.RATE_LIMIT_PER_MIN || 6),
      dailyNeuronBudget: Number(env.DAILY_NEURON_BUDGET || 8000),
      neuronsPerCall: Number(env.NEURONS_PER_CALL || 45),
      dailyFreeCallsApprox: Math.floor(Number(env.DAILY_NEURON_BUDGET || 8000) / Math.max(1, Number(env.NEURONS_PER_CALL || 45))),
    },
    time: new Date().toISOString(),
  };
}

async function handleExtract(body, env) {
  const url = validateUrl(body && body.url);
  const collected = await fetchAndExtract(url.toString(), { env });
  // 원문 텍스트·HTML은 응답에 넣지 않는다. 메타만 반환.
  return { source: collected.source, meta: { version: VERSION } };
}

async function handleFact(body, request, env, origin, byok, selfOrigin = false) {
  const url = validateUrl(body && body.url).toString();
  const cacheKey = 'fact:' + (await sha256Hex(url));
  const cached = await getCachedJson(env, cacheKey);
  if (cached && cached.fact && cached.source) {
    return jsonResponse({ source: cached.source, fact: cached.fact, meta: { cached: true, mode: 'cache', version: VERSION } }, 200, origin, env, {}, selfOrigin);
  }

  const ensureBudget = makeBudgetEnsurer(env, !!byok);
  const collected = await fetchAndExtract(url, { env }); // 원문 텍스트는 이 요청 메모리에서만 소비
  const out = await extractFact({ text: collected.text, source: collected.source, env, byok, ensureBudget });

  // fact.json + 원문 메타만 저장 (원문 텍스트는 저장하지 않음) — Cache API 우선, 없으면 KV
  await putCachedJson(env, cacheKey, { source: collected.source, fact: out.fact }, 86400);
  return jsonResponse({
    source: collected.source,
    fact: out.fact,
    meta: { cached: false, mode: out.mode, model: out.model, droppedCount: (out.dropped || []).length, version: VERSION },
  }, 200, origin, env, quotaHeaders(ensureBudget), selfOrigin);
}

async function handleRender(body, request, env, origin, byok, selfOrigin = false) {
  const lens = String((body && body.lens) || '').trim();
  let cartridge = null;
  if (lens === 'custom') {
    // 사용자 커스텀 "내 말투"는 BYO OpenRouter 키 전용이다 — 전역 무료 Workers AI 예산을 건드리지 않는다.
    // 검사 순서: ① BYO 키 유무(없으면 403 custom_requires_byo) → ② cartridge 형식(400 invalid_cartridge).
    // 키 없는 custom 요청은 cartridge 형식과 무관하게 403이며, 키가 있으면 형식 오류는 400이다.
    if (!byok) {
      throw new GuardError('custom_requires_byo', '내 말투 AI 렌더는 OpenRouter BYO 키 전용입니다. 🔑 OpenRouter 키를 입력한 뒤 다시 시도해 주세요.', 403);
    }
    // 사용자 커스텀 "내 말투" 카트리지 — 허용 필드·길이만 남겨 재검증하고 저장하지 않는다(요청 1회성)
    cartridge = CustomCart ? CustomCart.toCartridge(body && body.cartridge) : null;
    if (!cartridge) throw new GuardError('invalid_cartridge', '내 말투 카트리지 형식이 올바르지 않습니다. (이름 필수)', 400);
  } else {
    cartridge = getCartridge(lens);
    if (!cartridge) throw new GuardError('invalid_lens', '알 수 없는 렌즈입니다. (researcher / worker / friendly / mine / custom)', 400);
  }
  const fact = body && body.fact;
  const schema = LensCore.validateFactSchema(fact);
  if (!schema.ok) throw new GuardError('invalid_fact', 'fact.json 형식이 올바르지 않습니다: ' + schema.errors.slice(0, 3).join(' / '), 400);
  const factJson = JSON.stringify(fact);
  if (factJson.length > 40000) throw new GuardError('invalid_fact', 'fact.json이 너무 큽니다.', 400);

  // 캐시 키에 커스텀 카트리지 스펙까지 포함(이름·규칙이 다르면 다른 키)
  const cartKey = lens === 'custom' ? JSON.stringify(cartridge) : lens;
  const cacheKey = 'render:' + (await sha256Hex(cartKey + '|' + factJson));
  const cached = await getCachedJson(env, cacheKey);
  if (cached && typeof cached.rendering === 'string') {
    return jsonResponse({ rendering: cached.rendering, analysis: cached.analysis, lens, meta: { cached: true, mode: 'cache', version: VERSION } }, 200, origin, env, {}, selfOrigin);
  }

  const ensureBudget = makeBudgetEnsurer(env, !!byok);
  const out = await renderLens({ fact, cartridge, env, byok, ensureBudget });

  await putCachedJson(env, cacheKey, { rendering: out.rendering, analysis: out.analysis, gate: out.gate }, 86400);
  return jsonResponse({
    rendering: out.rendering,
    analysis: out.analysis,
    lens,
    meta: { cached: false, mode: out.mode, model: out.model, retried: out.retried, gate: out.gate, note: out.note, calls: out.calls, version: VERSION },
  }, 200, origin, env, quotaHeaders(ensureBudget), selfOrigin);
}

/* ── API 라우터 ─────────────────────────────────────────── */
async function handleApi(request, env, url) {
  const origin = request.headers.get('origin');
  const path = url.pathname;
  // 출처 정책: 같은 오리진(자체 정적 페이지) 또는 ALLOWED_ORIGINS(로컬은 ALLOW_LOCAL_ORIGINS='true'일 때만)만 허용.
  // POST API는 Origin 헤더가 있는 브라우저 요청만 받는다(Origin 없는 curl 등이 /api/extract 외부 fetch 프록시를 열지 못하게).
  // GET /api/health만 Origin 없는 상태 확인(모니터링)을 허용한다.
  const selfOrigin = !!origin && origin === url.origin;
  const originAllowed = selfOrigin || (!!origin && isOriginAllowed(origin, env));

  if (request.method === 'OPTIONS') {
    if (!originAllowed) {
      return jsonResponse({ error: 'forbidden_origin', message: '허용되지 않은 출처입니다.' }, 403, origin, env, {}, selfOrigin);
    }
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders(origin, env, selfOrigin),
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type, x-openrouter-key, x-byo-base-url',
        'access-control-max-age': '600',
        'x-robots-tag': 'noindex, nofollow',
      },
    });
  }

  if (path === '/api/health') {
    if (origin && !originAllowed) {
      return jsonResponse({ error: 'forbidden_origin', message: '허용되지 않은 출처입니다.' }, 403, origin, env, {}, selfOrigin);
    }
    if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed', message: 'GET만 허용합니다.' }, 405, origin, env, {}, selfOrigin);
    return jsonResponse(handleHealth(env), 200, origin, env, {}, selfOrigin);
  }

  if (path !== '/api/extract' && path !== '/api/fact' && path !== '/api/render') {
    return jsonResponse({ error: 'not_found', message: '없는 API 경로입니다.' }, 404, origin, env, {}, selfOrigin);
  }
  if (!originAllowed) {
    return jsonResponse({ error: 'forbidden_origin', message: '허용되지 않은 출처입니다. 이 페이지를 통해 호출해 주세요.' }, 403, origin, env, {}, selfOrigin);
  }
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed', message: 'POST만 허용합니다.' }, 405, origin, env, {}, selfOrigin);

  await enforceRateLimit(request, env);

  if (path === '/api/extract') {
    const body = await readJsonBody(request, 8192);
    const out = await handleExtract(body, env);
    return jsonResponse(out, 200, origin, env, {}, selfOrigin);
  }
  if (path === '/api/fact') {
    const body = await readJsonBody(request, 8192);
    const byok = getByo(request, body, env);
    return handleFact(body, request, env, origin, byok, selfOrigin);
  }
  // /api/render
  const body = await readJsonBody(request, 65536);
  const byok = getByo(request, body, env);
  return handleRender(body, request, env, origin, byok, selfOrigin);
}

function errorResponse(err, origin, env, selfOrigin = false) {
  if (err instanceof GuardError) {
    return jsonResponse({ error: err.code, message: err.message }, err.status || 400, origin, env, {}, selfOrigin);
  }
  // 내부 오류는 상세를 노출하지 않는다 (키·URL·스택 로그 금지)
  return jsonResponse({ error: 'internal_error', message: '서버 내부 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' }, 500, origin, env, {}, selfOrigin);
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const selfOrigin = !!origin && origin === url.origin;
    try {
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
        const res = await env.ASSETS.fetch(request);
        return withStaticHeaders(res);
      }
      return jsonResponse({ ok: false, error: 'not_found', message: '정적 자산이 연결되지 않았습니다.' }, 404, origin, env, {}, selfOrigin);
    } catch (err) {
      return errorResponse(err, origin, env, selfOrigin);
    }
  },
};
