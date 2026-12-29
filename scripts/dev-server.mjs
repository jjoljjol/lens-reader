// scripts/dev-server.mjs — wrangler 없이 로컬에서 바로 확인하는 개발 서버 (의존성 0)
// 정적 자산(public/)과 Worker /api/* 를 같은 포트에서 서빙한다.
// AI 바인딩은 화면·API 흐름 확인용 목(규칙 기반 휴리스틱)으로 대체된다. 실제 AI는 `wrangler dev`/배포에서 env.AI로 연결.
// 사용: node scripts/dev-server.mjs [--port=8787]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../worker/src/index.js';

await import('../public/lens-core.js');
await import('../public/cartridges.js');
const Core = globalThis.LensCore;
const CARTS = globalThis.CARTRIDGES.cartridges;

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const publicDir = path.join(root, 'public');
const portArg = process.argv.find((a) => a.startsWith('--port='));
const port = Number((portArg && portArg.split('=')[1]) || process.env.PORT || 8787);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const ASSETS = {
  async fetch(request) {
    const u = new URL(request.url);
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const filePath = path.normalize(path.join(publicDir, rel));
    if (!filePath.startsWith(publicDir)) return new Response('Forbidden', { status: 403 });
    try {
      const body = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      return new Response(body, { status: 200, headers: { 'content-type': MIME[ext] || 'application/octet-stream' } });
    } catch (e) {
      return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  },
};

function memoryKV() {
  const store = new Map();
  return {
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

// 목 AI: 실제 AI 대신 규칙 기반(휴리스틱)으로 fact/렌더를 만들어 흐름을 확인한다.
const MOCK_AI = {
  async run(model, input) {
    const msgs = input.messages || [];
    const sys = (msgs[0] && msgs[0].content) || '';
    const user = (msgs[msgs.length - 1] && msgs[msgs.length - 1].content) || '';
    if (sys.includes('fact-layer extractor')) {
      const m = user.match(/<article_data>\nTITLE: ([\s\S]*?)\nURL: [\s\S]*?\nLANG: [\s\S]*?\n\n([\s\S]*)\n<\/article_data>/);
      const title = m ? m[1] : '';
      const text = m ? m[2] : '';
      const fact = Core.buildHeuristicFact(text, { title: '', url: '' });
      const raw = {
        headline_ko: title.slice(0, 80),
        claims: fact.claims.map((c) => ({
          short: c.short, type: c.type, status: c.status, statement: c.statement,
          numbers: c.numbers.map((n) => ({ token: n.token, value: n.value, unit: n.unit })),
          conditions: [], keywords: [], quote: c.quote, source_section: 'mock',
        })),
      };
      return { response: JSON.stringify(raw) };
    }
    const cm = user.match(/<cartridge>\n([\s\S]*?)\n<\/cartridge>/);
    const fm = user.match(/<fact_json>\n([\s\S]*?)\n<\/fact_json>/);
    const cartSpec = cm ? JSON.parse(cm[1]) : CARTS[0];
    const factPrompt = fm ? JSON.parse(fm[1]) : { claims: [] };
    const fact = {
      headline_ko: factPrompt.headline,
      claims: (factPrompt.claims || []).map((c) => ({
        ...c,
        numbers: (c.numbers || []).map((n) => ({ token: n.token, value: n.value ?? null, unit: n.unit ?? null, aliases: n.aliases || [] })),
      })),
    };
    const cart = CARTS.find((c) => c.id === cartSpec.id) || CARTS[0];
    return { response: Core.renderLocalLens(fact, cart) };
  },
};

const env = {
  AI: MOCK_AI,
  CACHE: memoryKV(),
  ASSETS,
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || '',
  ALLOW_LOCAL_ORIGINS: 'true',
  AI_MODEL: 'mock-heuristic (dev-server)',
  OPENROUTER_MODEL: 'openai/gpt-4o-mini',
  RATE_LIMIT_PER_MIN: process.env.RATE_LIMIT_PER_MIN || '60',
  DAILY_NEURON_BUDGET: '8000',
  NEURONS_PER_CALL: '45',
};

const HOP_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'keep-alive', 'upgrade', 'proxy-connection']);

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP_HEADERS.has(k.toLowerCase()) || v === undefined) continue;
      if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
      else headers.set(k, v);
    }
    const request = new Request(`http://localhost:${port}${req.url}`, {
      method: req.method,
      headers,
      body: (req.method === 'GET' || req.method === 'HEAD') ? undefined : body,
    });
    const response = await worker.fetch(request, env);
    res.statusCode = response.status;
    response.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('dev-server error: ' + (e && e.message));
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[dev-server] http://localhost:${port}  (mock AI: heuristic, no wrangler needed)`);
});
