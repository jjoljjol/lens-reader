import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCustomEndpoint, callCustomEndpoint } from '../worker/src/ai.js';
import '../public/byo-store.js';

test('validateCustomEndpoint accepts router base URL and appends path', () => {
  assert.equal(
    validateCustomEndpoint('https://personal-ai-router.jbpark1121.workers.dev/v1'),
    'https://personal-ai-router.jbpark1121.workers.dev/v1/chat/completions'
  );
  assert.equal(
    validateCustomEndpoint('https://example.com/v1/chat/completions'),
    'https://example.com/v1/chat/completions'
  );
});

test('validateCustomEndpoint blocks SSRF shapes', () => {
  const bad = [
    'http://example.com/v1',                 // https only
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://10.0.0.5/v1',
    'https://192.168.1.1/v1',
    'https://[::1]/v1',
    'https://169.254.169.254/latest',        // cloud metadata
    'https://internal.corp/v1',
    'https://user:pass@example.com/v1',
    'https://example.com:8443/v1',
    'not-a-url',
    '',
  ];
  for (const url of bad) {
    assert.throws(() => validateCustomEndpoint(url), undefined, url);
  }
});

test('callCustomEndpoint posts OpenAI shape with bearer token', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('dns.google') || String(url).includes('cloudflare-dns')) {
      return new Response(JSON.stringify({ Answer: [{ type: 1, data: '104.21.0.1' }] }),
        { status: 200, headers: { 'content-type': 'application/dns-json' } });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: '라우터 응답' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const out = await callCustomEndpoint({
    apiKey: 'router-token', baseUrl: 'https://personal-ai-router.jbpark1121.workers.dev/v1',
    model: 'auto', messages: [{ role: 'user', content: 'hi' }], fetchImpl,
  });
  assert.equal(out, '라우터 응답');
  const post = calls.find((c) => c.init && c.init.method === 'POST');
  assert.equal(post.url, 'https://personal-ai-router.jbpark1121.workers.dev/v1/chat/completions');
  assert.equal(post.init.headers.authorization, 'Bearer router-token');
  assert.equal(JSON.parse(post.init.body).model, 'auto');
  assert.equal(post.init.redirect, 'manual');
});

test('callCustomEndpoint rejects private DNS answers', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('dns')) {
      return new Response(JSON.stringify({ Answer: [{ type: 1, data: '10.1.2.3' }] }),
        { status: 200, headers: { 'content-type': 'application/dns-json' } });
    }
    throw new Error('must not be called');
  };
  await assert.rejects(
    callCustomEndpoint({ apiKey: 'k', baseUrl: 'https://rebind.example.com/v1', model: 'auto', messages: [], fetchImpl }),
    /사설|내부/
  );
});

test('byo-store keeps provider/baseUrl under same remember policy', () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  const store = globalThis.ByoStore.createStore({ storage });
  store.save({ key: 'tok', model: 'auto', provider: 'custom', baseUrl: 'https://r.example/v1', remember: false });
  assert.equal(mem.size, 0); // 기본은 메모리만
  assert.equal(store.snapshot().provider, 'custom');
  store.save({ key: 'tok', model: 'auto', provider: 'custom', baseUrl: 'https://r.example/v1', remember: true });
  const loaded = globalThis.ByoStore.createStore({ storage }).load();
  assert.equal(loaded.provider, 'custom');
  assert.equal(loaded.baseUrl, 'https://r.example/v1');
  store.clear();
  assert.equal(store.snapshot().provider, 'openrouter');
  assert.equal(mem.size, 0);
});

// Custom BYO endpoint: user-supplied base URL + key only. No personal keys in this app.
