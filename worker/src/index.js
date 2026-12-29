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
import {
  GuardError, LIMITS, validateUrl, fetchAndExtract,
} from './security.js';
import {
  extractFact, renderLens, getCartridge, sanitizeOpenRouterModel, DEFAULT_AI_MODEL, DEFAULT_OPENROUTER_MODEL,
} from './ai.js';

const LensCore = globalThis.LensCore;

export const VERSION = '0.1.0';

const STATIC_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://openrouter.ai; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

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
  if (String((env && env.ALLOW_LOCAL_ORIGINS) ?? 'true') !== 'false') {
    try {
      const u = new URL(origin);
      const h = u.hostname;
      if ((u.protocol === 'http:' || u.protocol === 'https:') && (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1')) return true;
    } catch (e) { /* ignore */ }
  }
  return false;
}

function corsHeaders(origin, env) {
  if (!origin || !isOriginAllowed(origin, env)) return {};
  return { 'access-control-allow-origin': origin, 'vary': 'Origin' };
}

function jsonResponse(data, status, origin, env, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
      'referrer-policy': 'no-referrer',
      ...corsHeaders(origin, env),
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

/* ── 요청 바디 ──────────────────────────────────────────── */
async function readJsonBody(request, maxBytes = 16384) {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) throw new GuardError('unsupported_media_type', 'Content-Type: application/json 요청만 받습니다.', 415);
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared && declared > maxBytes) throw new GuardError('body_too_large', '요청 본문이 너무 큽니다.', 413);
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new GuardError('body_too_large', '요청 본문이 너무 큽니다.', 413);
  if (!buf.byteLength) return {};
  try {
    const parsed = JSON.parse(new TextDecoder().decode(buf));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
    return parsed;
  } catch (e) {
    throw new GuardError('invalid_json', '요청 JSON을 해석할 수 없습니다.', 400);
  }
}

/* ── 레이트리밋 (IP 해시 × 분) ──────────────────────────── */
async function enforceRateLimit(request, env) {
  if (!env.CACHE || typeof env.CACHE.get !== 'function') return;
  const ip = request.headers.get('cf-connecting-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const ipHash = (await sha256Hex('rl|' + ip)).slice(0, 16);
  const minute = Math.floor(Date.now() / 60000);
  const key = `rl:${ipHash}:${minute}`;
  const limit = Number(env.RATE_LIMIT_PER_MIN || 6);
  let count = 0;
  try { count = Number(await env.CACHE.get(key)) || 0; } catch (e) { /* ignore */ }
  if (count >= limit) {
    throw new GuardError('rate_limited', `요청이 너무 잦습니다. 1분에 ${limit}회까지 사용할 수 있습니다. 잠시 후 다시 시도해 주세요.`, 429);
  }
  try {
    await env.CACHE.put(key, String(count + 1), { expirationTtl: 120 });
  } catch (e) { /* KV 쓰기 실패는 요청을 막지 않음 */ }
}

/* ── 일일 AI 예산 카운터 (KV) ───────────────────────────── */
function makeBudgetEnsurer(env, isByo) {
  return async function ensureBudget() {
    if (isByo) return; // BYO 키는 사용자 한도를 쓰므로 예산 무관
    if (!env.CACHE || typeof env.CACHE.get !== 'function') return;
    const key = 'budget:' + kstDateKey();
    const per = Number(env.NEURONS_PER_CALL || 45);
    const cap = Number(env.DAILY_NEURON_BUDGET || 8000);
    let cur = null;
    try { cur = await env.CACHE.get(key, 'json'); } catch (e) { cur = null; }
    cur = cur && typeof cur === 'object' ? cur : { neurons: 0, calls: 0 };
    const used = Number(cur.neurons) || 0;
    if (used + per > cap) {
      throw new GuardError('budget_exhausted', '오늘의 무료 AI 한도를 다 썼습니다. 내 OpenRouter 키로 계속하거나 매일 09:00(KST) 이후에 다시 시도하세요.', 429);
    }
    const next = { neurons: used + per, calls: (Number(cur.calls) || 0) + 1 };
    try { await env.CACHE.put(key, JSON.stringify(next), { expirationTtl: 172800 }); } catch (e) { /* ignore */ }
  };
}

/* ── BYO OpenRouter 키 (요청 1회성, 저장·로그 금지) ──────── */
function getByo(request, body, env) {
  const raw = request.headers.get('x-openrouter-key');
  const key = (raw || '').trim();
  if (!key) return null;
  if (key.length > 220 || /[\s\r\n]/.test(key)) {
    throw new GuardError('invalid_key', 'OpenRouter 키 형식이 올바르지 않습니다.', 400);
  }
  const requestedModel = body && typeof body.model === 'string' ? body.model : '';
  const model = sanitizeOpenRouterModel(requestedModel) || sanitizeOpenRouterModel(env.OPENROUTER_MODEL) || DEFAULT_OPENROUTER_MODEL;
  return { key, model };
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
      byoProvider: 'openrouter',
    },
    limits: {
      maxResponseBytes: LIMITS.MAX_RESPONSE_BYTES,
      fetchTimeoutMs: LIMITS.FETCH_TIMEOUT_MS,
      maxRedirects: LIMITS.MAX_REDIRECTS,
      maxTextChars: LIMITS.MAX_TEXT_CHARS,
      rateLimitPerMin: Number(env.RATE_LIMIT_PER_MIN || 6),
      dailyNeuronBudget: Number(env.DAILY_NEURON_BUDGET || 8000),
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

async function handleFact(body, request, env, origin, byok) {
  const url = validateUrl(body && body.url).toString();
  const cacheKey = 'fact:' + (await sha256Hex(url));
  if (env.CACHE && typeof env.CACHE.get === 'function') {
    try {
      const cached = await env.CACHE.get(cacheKey, 'json');
      if (cached && cached.fact && cached.source) {
        return jsonResponse({ source: cached.source, fact: cached.fact, meta: { cached: true, mode: 'cache', version: VERSION } }, 200, origin, env);
      }
    } catch (e) { /* 캐시 조회 실패는 무시하고 새로 생성 */ }
  }

  const ensureBudget = makeBudgetEnsurer(env, !!byok);
  const collected = await fetchAndExtract(url, { env }); // 원문 텍스트는 이 요청 메모리에서만 소비
  const out = await extractFact({ text: collected.text, source: collected.source, env, byok, ensureBudget });

  if (env.CACHE && typeof env.CACHE.put === 'function') {
    try {
      // fact.json + 원문 메타만 저장 (원문 텍스트는 저장하지 않음)
      await env.CACHE.put(cacheKey, JSON.stringify({ source: collected.source, fact: out.fact }), { expirationTtl: 86400 });
    } catch (e) { /* ignore */ }
  }
  return jsonResponse({
    source: collected.source,
    fact: out.fact,
    meta: { cached: false, mode: out.mode, model: out.model, droppedCount: (out.dropped || []).length, version: VERSION },
  }, 200, origin, env);
}

async function handleRender(body, request, env, origin, byok) {
  const lens = String((body && body.lens) || '').trim();
  const cartridge = getCartridge(lens);
  if (!cartridge) throw new GuardError('invalid_lens', '알 수 없는 렌즈입니다. (researcher / worker / friendly / mine)', 400);
  const fact = body && body.fact;
  const schema = LensCore.validateFactSchema(fact);
  if (!schema.ok) throw new GuardError('invalid_fact', 'fact.json 형식이 올바르지 않습니다: ' + schema.errors.slice(0, 3).join(' / '), 400);
  const factJson = JSON.stringify(fact);
  if (factJson.length > 40000) throw new GuardError('invalid_fact', 'fact.json이 너무 큽니다.', 400);

  const cacheKey = 'render:' + (await sha256Hex(lens + '|' + factJson));
  if (env.CACHE && typeof env.CACHE.get === 'function') {
    try {
      const cached = await env.CACHE.get(cacheKey, 'json');
      if (cached && typeof cached.rendering === 'string') {
        return jsonResponse({ rendering: cached.rendering, analysis: cached.analysis, lens, meta: { cached: true, mode: 'cache', version: VERSION } }, 200, origin, env);
      }
    } catch (e) { /* ignore */ }
  }

  const ensureBudget = makeBudgetEnsurer(env, !!byok);
  const out = await renderLens({ fact, cartridge, env, byok, ensureBudget });

  if (env.CACHE && typeof env.CACHE.put === 'function') {
    try {
      await env.CACHE.put(cacheKey, JSON.stringify({ rendering: out.rendering, analysis: out.analysis, gate: out.gate }), { expirationTtl: 86400 });
    } catch (e) { /* ignore */ }
  }
  return jsonResponse({
    rendering: out.rendering,
    analysis: out.analysis,
    lens,
    meta: { cached: false, mode: out.mode, model: out.model, retried: out.retried, gate: out.gate, note: out.note, calls: out.calls, version: VERSION },
  }, 200, origin, env);
}

/* ── API 라우터 ─────────────────────────────────────────── */
async function handleApi(request, env, url) {
  const origin = request.headers.get('origin');
  const path = url.pathname;
  // 같은 오리진(자체 정적 페이지에서의 호출)은 항상 허용, 그 외는 ALLOWED_ORIGINS/localhost 만
  const originOk = !origin || origin === url.origin || isOriginAllowed(origin, env);

  if (request.method === 'OPTIONS') {
    if (!originOk) {
      return jsonResponse({ error: 'forbidden_origin', message: '허용되지 않은 출처입니다.' }, 403, origin, env);
    }
    const acao = origin ? (isOriginAllowed(origin, env) ? corsHeaders(origin, env) : { 'access-control-allow-origin': origin, 'vary': 'Origin' }) : {};
    return new Response(null, {
      status: 204,
      headers: {
        ...acao,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type, x-openrouter-key',
        'access-control-max-age': '600',
        'x-robots-tag': 'noindex, nofollow',
      },
    });
  }

  if (!originOk) {
    return jsonResponse({ error: 'forbidden_origin', message: '허용되지 않은 출처입니다.' }, 403, origin, env);
  }

  if (path === '/api/health') {
    if (request.method !== 'GET') return jsonResponse({ error: 'method_not_allowed', message: 'GET만 허용합니다.' }, 405, origin, env);
    return jsonResponse(handleHealth(env), 200, origin, env);
  }

  if (path !== '/api/extract' && path !== '/api/fact' && path !== '/api/render') {
    return jsonResponse({ error: 'not_found', message: '없는 API 경로입니다.' }, 404, origin, env);
  }
  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed', message: 'POST만 허용합니다.' }, 405, origin, env);

  await enforceRateLimit(request, env);

  if (path === '/api/extract') {
    const body = await readJsonBody(request, 8192);
    const out = await handleExtract(body, env);
    return jsonResponse(out, 200, origin, env);
  }
  if (path === '/api/fact') {
    const body = await readJsonBody(request, 8192);
    const byok = getByo(request, body, env);
    return handleFact(body, request, env, origin, byok);
  }
  // /api/render
  const body = await readJsonBody(request, 65536);
  const byok = getByo(request, body, env);
  return handleRender(body, request, env, origin, byok);
}

function errorResponse(err, origin, env) {
  if (err instanceof GuardError) {
    return jsonResponse({ error: err.code, message: err.message }, err.status || 400, origin, env);
  }
  // 내부 오류는 상세를 노출하지 않는다 (키·URL·스택 로그 금지)
  return jsonResponse({ error: 'internal_error', message: '서버 내부 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' }, 500, origin, env);
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    try {
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }
      if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
        const res = await env.ASSETS.fetch(request);
        return withStaticHeaders(res);
      }
      return jsonResponse({ ok: false, error: 'not_found', message: '정적 자산이 연결되지 않았습니다.' }, 404, origin, env);
    } catch (err) {
      return errorResponse(err, origin, env);
    }
  },
};
