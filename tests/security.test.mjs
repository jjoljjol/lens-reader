// tests/security.test.mjs — SSRF/리다이렉트/한도/robots/noai/escape 단위 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS, GuardError, escapeHtml, validateUrl, isPublicIp, isPrivateIPv4, isPrivateIPv6,
  fetchWithGuards, isAllowedByRobots, parseXRobotsTag, detectRobotsMeta,
  fetchAndExtract, extractWithRegex, isDomainBlocked, parseBlockedDomains, resolveHostIps, assertPublicIps,
} from '../worker/src/security.js';

const HTML_OK = `<!doctype html>
<html lang="ko">
<head>
  <title>테스트 기사 제목</title>
  <meta property="og:title" content="OG 테스트 기사">
  <meta name="author" content="테스터">
  <meta property="article:published_time" content="2026-12-28T09:00:00Z">
</head>
<body>
  <nav>NAV_MENU_TEXT 여기를 읽으면 안 됩니다</nav>
  <article>
    <h1>본문 제목</h1>
    ${Array.from({ length: 6 }).map((_, i) => `<p>본문 문단 ${i + 1}. 실험 결과 수치가 들어간 설명 문장이며 충분히 길게 작성했습니다. 이 문장은 원문 본문으로 추출되어야 합니다.</p>`).join('\n    ')}
  </article>
  <footer>FOOTER_TEXT 여기도 읽지 않습니다</footer>
  <script>SCRIPT_TEXT_NEVER_INCLUDE</script>
</body>
</html>`;

function htmlResponse(body = HTML_OK, headers = {}) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
}

/* ── URL / SSRF 정적 검증 ─────────────────────────────────── */
test('validateUrl: 사설·루프백·링크로컬·메타데이터·비HTTP 스킴 전부 차단', () => {
  const blocked = [
    ['http://127.0.0.1/', 'ssrf_blocked'],
    ['http://127.0.0.1:80/admin', 'ssrf_blocked'],
    ['http://169.254.169.254/latest/meta-data/', 'ssrf_blocked'],
    ['http://10.0.0.5/', 'ssrf_blocked'],
    ['http://172.16.0.1/', 'ssrf_blocked'],
    ['http://172.31.255.255/', 'ssrf_blocked'],
    ['http://192.168.1.10/admin', 'ssrf_blocked'],
    ['http://100.64.0.1/', 'ssrf_blocked'],
    ['http://0.0.0.0/', 'ssrf_blocked'],
    ['http://[::1]/', 'ssrf_blocked'],
    ['http://[fc00::1]/', 'ssrf_blocked'],
    ['http://[fd12:3456::1]/', 'ssrf_blocked'],
    ['http://[fe80::1]/', 'ssrf_blocked'],
    ['https://[::ffff:127.0.0.1]/', 'ssrf_blocked'],
    ['http://2130706433/', 'ssrf_blocked'], // 10진수 IP → URL 파서가 127.0.0.1로 정규화
    ['http://0x7f000001/', 'ssrf_blocked'],
    ['http://localhost/', 'ssrf_blocked'],
    ['http://localhost:3000/', 'blocked_port'],
    ['http://api.localhost/', 'ssrf_blocked'],
    ['http://metadata.google.internal/', 'ssrf_blocked'],
    ['http://printer.local/', 'ssrf_blocked'],
    ['file:///etc/passwd', 'blocked_protocol'],
    ['ftp://example.com/x', 'blocked_protocol'],
    ['javascript:alert(1)', 'blocked_protocol'],
    ['gopher://example.com/', 'blocked_protocol'],
    ['http://user:pass@example.com/', 'blocked_url'],
    ['http://example.com:8080/', 'blocked_port'],
    ['https://example.com:22/', 'blocked_port'],
    ['not a url', 'invalid_url'],
    ['', 'invalid_url'],
    ['https://example.com/' + 'a'.repeat(2048), 'invalid_url'],
  ];
  for (const [url, code] of blocked) {
    assert.throws(() => validateUrl(url), (err) => {
      assert.ok(err instanceof GuardError, url + ' → GuardError여야 함');
      assert.equal(err.code, code, url + ' → ' + code + ' (실제: ' + err.code + ')');
      return true;
    }, url);
  }
});

test('validateUrl: 공인 http/https URL은 통과, fragment 제거', () => {
  const ok = validateUrl('https://example.com/article?x=1#section');
  assert.equal(ok.hostname, 'example.com');
  assert.equal(ok.hash, '');
  assert.equal(validateUrl('http://example.com:80/a').toString(), 'http://example.com/a');
  assert.equal(validateUrl('https://8.8.8.8/x').hostname, '8.8.8.8');
  assert.equal(validateUrl('https://[2606:4700:4700::1111]/').hostname, '[2606:4700:4700::1111]');
  assert.equal(validateUrl('  https://news.example.com/story  ').toString(), 'https://news.example.com/story');
});

test('isPublicIp: 공인/사설 IPv4·IPv6 대역 판별', () => {
  assert.equal(isPublicIp('8.8.8.8'), true);
  assert.equal(isPublicIp('1.1.1.1'), true);
  assert.equal(isPublicIp('93.184.216.34'), true);
  assert.equal(isPublicIp('172.15.255.255'), true);
  assert.equal(isPublicIp('172.32.0.1'), true);
  assert.equal(isPublicIp('100.128.0.1'), true);
  assert.equal(isPublicIp('127.0.0.1'), false);
  assert.equal(isPublicIp('10.255.255.255'), false);
  assert.equal(isPublicIp('172.16.0.1'), false);
  assert.equal(isPublicIp('172.31.255.255'), false);
  assert.equal(isPublicIp('192.168.0.1'), false);
  assert.equal(isPublicIp('169.254.169.254'), false);
  assert.equal(isPublicIp('100.64.0.1'), false);
  assert.equal(isPublicIp('224.0.0.1'), false);
  assert.equal(isPublicIp('240.0.0.1'), false);
  assert.equal(isPublicIp('2606:4700:4700::1111'), true);
  assert.equal(isPublicIp('::1'), false);
  assert.equal(isPublicIp('::'), false);
  assert.equal(isPublicIp('fc00::1'), false);
  assert.equal(isPublicIp('fe80::1'), false);
  assert.equal(isPublicIp('::ffff:192.168.1.1'), false);
  assert.equal(isPublicIp('::ffff:8.8.8.8'), true);
  assert.equal(isPrivateIPv4('10.1.2.3'), true);
  assert.equal(isPrivateIPv6('fd00::1'), true);
  assert.equal(isPrivateIPv6('2001:4860:4860::8888'), false);
  assert.throws(() => assertPublicIps('evil.test', ['93.184.216.34', '10.0.0.1']), (e) => e.code === 'ssrf_blocked');
});

/* ── HTML escape ─────────────────────────────────────────── */
test('escapeHtml: <, >, &, 따옴표 전부 이스케이프', () => {
  const raw = `<script>alert("x") & 'y'</script>`;
  const out = escapeHtml(raw);
  assert.equal(out, '&lt;script&gt;alert(&quot;x&quot;) &amp; &#39;y&#39;&lt;/script&gt;');
  assert.ok(!out.includes('<script>'));
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(`<img src=x onerror="alert(1)">`), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
});

/* ── 리다이렉트 3회 제한 · 매 홉 재검증 ──────────────────── */
test('fetchWithGuards: 리다이렉트 4회째는 too_many_redirects로 거부', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: '/hop' + calls } });
  };
  await assert.rejects(
    fetchWithGuards('https://example.com/start', { fetchImpl, resolve: async () => ['93.184.216.34'] }),
    (e) => e instanceof GuardError && e.code === 'too_many_redirects'
  );
  assert.equal(calls, 4, '초기 요청 + 리다이렉트 3회 후 4번째 홉에서 차단');
});

test('fetchWithGuards: 리다이렉트 3회까지는 통과', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (calls <= 3) return new Response(null, { status: 301, headers: { location: '/hop' + calls } });
    return htmlResponse(HTML_OK);
  };
  const res = await fetchWithGuards('https://example.com/start', { fetchImpl, resolve: async () => ['93.184.216.34'] });
  assert.equal(calls, 4);
  assert.equal(res.hops, 3);
  assert.match(res.finalUrl, /\/hop3$/);
  assert.ok(res.html.includes('본문 문단'));
});

test('fetchWithGuards: 리다이렉트가 내부망으로 향하면 그 홉에서 ssrf_blocked', async () => {
  const fetchImpl = async (url) => {
    if (url.startsWith('https://example.com/')) {
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
    }
    throw new Error('내부망으로 실제 요청이 나가면 안 됩니다');
  };
  await assert.rejects(
    fetchWithGuards('https://example.com/start', { fetchImpl, resolve: async () => ['93.184.216.34'] }),
    (e) => e.code === 'ssrf_blocked'
  );
});

test('fetchWithGuards: 리다이렉트 대상 호스트가 사설 IP로 풀리면 차단', async () => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    return new Response(null, { status: 302, headers: { location: 'https://rebind.evil.test/secret' } });
  };
  const resolve = async (host) => (host === 'rebind.evil.test' ? ['127.0.0.1'] : ['93.184.216.34']);
  await assert.rejects(
    fetchWithGuards('https://example.com/start', { fetchImpl, resolve }),
    (e) => e.code === 'ssrf_blocked'
  );
  assert.equal(fetched.length, 1, '사설 IP로 풀린 호스트에는 요청 자체를 보내지 않는다');
});

test('fetchWithGuards: 호스트명이 사설 IP로 풀리면 요청 전 ssrf_blocked', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return htmlResponse(); };
  await assert.rejects(
    fetchWithGuards('https://internal.example/', { fetchImpl, resolve: async () => ['10.1.2.3'] }),
    (e) => e.code === 'ssrf_blocked'
  );
  await assert.rejects(
    fetchWithGuards('https://internal.example/', { fetchImpl, resolve: async () => ['93.184.216.34', '169.254.169.254'] }),
    (e) => e.code === 'ssrf_blocked'
  );
  assert.equal(called, false);
});

test('resolveHostIps: DoH A/AAAA 응답을 읽고 사설 IP는 거부', async () => {
  const dohFetch = async (url) => {
    const u = new URL(url);
    assert.equal(u.hostname, 'cloudflare-dns.com');
    const type = u.searchParams.get('type');
    const body = type === 'A'
      ? { Answer: [{ type: 5, data: 'alias.example.' }, { type: 1, data: '93.184.216.34' }] }
      : { Answer: [] };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/dns-json' } });
  };
  const ips = await resolveHostIps('news.example.com', { fetchImpl: dohFetch });
  assert.deepEqual(ips, ['93.184.216.34']);

  const evilDoh = async (url) => {
    const type = new URL(url).searchParams.get('type');
    const body = type === 'A' ? { Answer: [{ type: 1, data: '127.0.0.1' }] } : { Answer: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  await assert.rejects(fetchWithGuards('https://rebind.test/', { fetchImpl: dohFetch, resolve: (h) => resolveHostIps(h, { fetchImpl: evilDoh }) }), (e) => e.code === 'ssrf_blocked');
});

/* ── 응답 한도 · 타임아웃 · content-type ─────────────────── */
test('fetchWithGuards: 2 MB 초과 응답은 too_large (스트림 중단)', async () => {
  const big = '<p>' + 'a'.repeat(LIMITS.MAX_RESPONSE_BYTES + 1024) + '</p>';
  const fetchImpl = async () => htmlResponse(big);
  await assert.rejects(
    fetchWithGuards('https://example.com/big', { fetchImpl, resolve: async () => ['93.184.216.34'] }),
    (e) => e.code === 'too_large'
  );
});

test('fetchWithGuards: 8초 타임아웃 → timeout (짧은 timeoutMs로 검증)', async () => {
  const hang = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    });
  });
  await assert.rejects(
    fetchWithGuards('https://example.com/slow', { fetchImpl: hang, resolve: async () => ['93.184.216.34'], timeoutMs: 30 }),
    (e) => e.code === 'timeout'
  );
  assert.equal(LIMITS.FETCH_TIMEOUT_MS, 8000);
  assert.equal(LIMITS.MAX_REDIRECTS, 3);
  assert.equal(LIMITS.MAX_RESPONSE_BYTES, 2 * 1024 * 1024);
});

test('fetchWithGuards: HTML이 아닌 content-type은 not_html', async () => {
  const fetchImpl = async () => new Response('{"a":1}', { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(
    fetchWithGuards('https://example.com/api', { fetchImpl, resolve: async () => ['93.184.216.34'] }),
    (e) => e.code === 'not_html'
  );
});

test('fetchWithGuards: 상류 401/403은 upstream_blocked', async () => {
  const fetchImpl = async () => new Response('nope', { status: 403, headers: { 'content-type': 'text/html' } });
  await assert.rejects(
    fetchWithGuards('https://example.com/paywall', { fetchImpl, resolve: async () => ['93.184.216.34'] }),
    (e) => e.code === 'upstream_blocked' && e.httpStatus === 403
  );
});

/* ── robots.txt · X-Robots-Tag · meta ────────────────────── */
test('robots.txt: Disallow/Allow 최장 일치 · UA별 그룹 우선 · 와일드카드', () => {
  const general = [
    'User-agent: *',
    'Disallow: /private',
    'Allow: /private/public',
    'Disallow: /*.pdf$',
  ].join('\n');

  assert.equal(isAllowedByRobots(general, '/private/x', 'AIorSILens').allowed, false, 'Disallow 적용');
  assert.equal(isAllowedByRobots(general, '/private/public/a', 'AIorSILens').allowed, true, '더 긴 Allow가 우선');
  assert.equal(isAllowedByRobots(general, '/a/b.pdf', 'AIorSILens').allowed, false, '$ 끝 앵커');
  assert.equal(isAllowedByRobots(general, '/a/b.pdf?x=1', 'AIorSILens').allowed, true);
  assert.equal(isAllowedByRobots(general, '/', 'AIorSILens').allowed, true);

  // UA 지정 그룹이 있으면 * 그룹 대신 그 그룹만 적용 (RFC 9309)
  const txt = [
    'User-agent: *',
    'Disallow: /',
    '',
    'User-agent: AIorSILens',
    'Disallow: /secret',
    'Allow: /secret/open',
  ].join('\n');
  assert.equal(isAllowedByRobots(txt, '/secret/page', 'AIorSILens').allowed, false, '지정 UA 그룹이 * 그룹보다 우선');
  assert.equal(isAllowedByRobots(txt, '/secret/open/doc', 'AIorSILens').allowed, true);
  assert.equal(isAllowedByRobots(txt, '/', 'AIorSILens').allowed, true);
  assert.equal(isAllowedByRobots(txt, '/private/x', 'OtherBot').allowed, false, '* 그룹은 다른 봇에 적용');

  const denyAll = 'User-agent: AIorSILens\nDisallow: /\n';
  assert.equal(isAllowedByRobots(denyAll, '/any', 'AIorSILens').allowed, false);

  const emptyDisallow = 'User-agent: *\nDisallow:\n';
  assert.equal(isAllowedByRobots(emptyDisallow, '/anything', 'AIorSILens').allowed, true);

  const starOnly = 'User-agent: *\nDisallow: /\n';
  assert.equal(isAllowedByRobots(starOnly, '/', 'AIorSILens').allowed, false);
});

test('X-Robots-Tag / meta robots: noai·noindex·none 감지', () => {
  assert.deepEqual(parseXRobotsTag('noai'), { noai: true, noindex: false });
  assert.deepEqual(parseXRobotsTag('googlebot: noindex, nofollow'), { noai: false, noindex: true });
  assert.deepEqual(parseXRobotsTag('noimageai, noindex'), { noai: true, noindex: true });
  assert.deepEqual(parseXRobotsTag('none'), { noai: false, noindex: true });
  assert.deepEqual(parseXRobotsTag('index, follow'), { noai: false, noindex: false });

  assert.equal(detectRobotsMeta('<meta name="robots" content="noai">').noai, true);
  assert.equal(detectRobotsMeta('<meta content="noindex, nofollow" name="robots">').noindex, true);
  assert.equal(detectRobotsMeta('<meta property="og:title" content="noai">').noai, false, 'og 태그는 robots 메타가 아님');
  assert.equal(detectRobotsMeta('<meta name="googlebot" content="none">').noindex, true);
});

/* ── 본문 추출(폴백) ─────────────────────────────────────── */
test('extractWithRegex: title/og/meta 추출, nav·footer·script 제외, article 우선', () => {
  const out = extractWithRegex(HTML_OK, 'https://news.example.com/story');
  assert.equal(out.title, 'OG 테스트 기사');
  assert.equal(out.byline, '테스터');
  assert.equal(out.lang, 'ko');
  assert.equal(out.published, '2026-12-28T09:00:00Z');
  assert.ok(out.text.includes('본문 문단 1.'));
  assert.ok(out.text.includes('본문 문단 6.'));
  assert.ok(!out.text.includes('NAV_MENU_TEXT'));
  assert.ok(!out.text.includes('FOOTER_TEXT'));
  assert.ok(!out.text.includes('SCRIPT_TEXT_NEVER_INCLUDE'));
  assert.equal(out.robotsMeta.noai, false);
  // 12,000자 상한
  const long = '<article>' + '<p>' + '가'.repeat(30000) + '</p>' + '</article>';
  assert.ok(extractWithRegex(long, 'https://x.example/').text.length <= LIMITS.MAX_TEXT_CHARS);
});

test('extractWithRegex: noai/noindex 메타 감지', () => {
  const out = extractWithRegex(
    '<html><head><meta name="robots" content="noai, noimageai"><title>t</title></head><body><article><p>본문입니다 충분히 길게 씁니다.</p></article></body></html>',
    'https://x.example/'
  );
  assert.equal(out.robotsMeta.noai, true);
});

/* ── 전체 수집 파이프라인 ────────────────────────────────── */
function makeCollectFetch({ robots = null, robotsStatus = 404, html = HTML_OK, articleHeaders = {}, articleStatus = 200 } = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const u = new URL(String(url));
    if (u.hostname === 'cloudflare-dns.com') {
      const type = u.searchParams.get('type');
      const data = type === 'A' ? { Answer: [{ type: 1, data: '93.184.216.34' }] } : { Answer: [] };
      return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/dns-json' } });
    }
    if (u.pathname === '/robots.txt') {
      if (robots === null) return new Response('not found', { status: robotsStatus, headers: { 'content-type': 'text/plain' } });
      return new Response(robots, { status: robotsStatus === 404 ? 200 : robotsStatus, headers: { 'content-type': 'text/plain' } });
    }
    return new Response(html, { status: articleStatus, headers: { 'content-type': 'text/html; charset=utf-8', ...articleHeaders } });
  };
  fn.calls = calls;
  return fn;
}

test('fetchAndExtract: 정상 URL → 메타 + 텍스트(메모리) 반환, HTML은 반환하지 않음', async () => {
  const fetchImpl = makeCollectFetch();
  const out = await fetchAndExtract('https://news.example.com/story', { fetchImpl });
  assert.ok(out.source);
  assert.equal(out.source.url, 'https://news.example.com/story');
  assert.equal(out.source.title, 'OG 테스트 기사');
  assert.equal(out.source.host, 'news.example.com');
  assert.ok(out.source.charCount > 200);
  assert.ok(typeof out.source.excerpt === 'string' && out.source.excerpt.length <= 141);
  assert.ok(out.text.includes('본문 문단 1.'));
  assert.equal(out.html, undefined, '원문 HTML은 반환하지 않는다');
  // robots.txt 404 → 허용, DoH로 news.example.com 조회됨
  assert.ok(fetchImpl.calls.some((c) => c.includes('cloudflare-dns.com')));
});

test('fetchAndExtract: robots.txt Disallow → robots_disallowed', async () => {
  const fetchImpl = makeCollectFetch({ robots: 'User-agent: *\nDisallow: /story\n' });
  await assert.rejects(fetchAndExtract('https://news.example.com/story', { fetchImpl }), (e) => e.code === 'robots_disallowed' && e.status === 403);
});

test('fetchAndExtract: robots.txt 5xx/조회 불가는 보수적으로 robots_unavailable', async () => {
  const fetchImpl = makeCollectFetch({ robots: 'oops', robotsStatus: 503 });
  await assert.rejects(fetchAndExtract('https://news.example.com/story', { fetchImpl }), (e) => e.code === 'robots_unavailable');
});

test('fetchAndExtract: meta noai / X-Robots-Tag noai → noai_meta', async () => {
  const noaiHtml = HTML_OK.replace('<title>', '<meta name="robots" content="noai"><title>');
  await assert.rejects(fetchAndExtract('https://news.example.com/story', { fetchImpl: makeCollectFetch({ html: noaiHtml }) }), (e) => e.code === 'noai_meta');

  const noindexHtml = HTML_OK.replace('<title>', '<meta name="robots" content="noindex, nofollow"><title>');
  await assert.rejects(fetchAndExtract('https://news.example.com/story', { fetchImpl: makeCollectFetch({ html: noindexHtml }) }), (e) => e.code === 'noai_meta');

  await assert.rejects(
    fetchAndExtract('https://news.example.com/story', { fetchImpl: makeCollectFetch({ articleHeaders: { 'x-robots-tag': 'noai' } }) }),
    (e) => e.code === 'noai_meta'
  );
});

test('fetchAndExtract: 본문이 200자 미만이면 unreadable_content (페이월/로그인 추정)', async () => {
  const tiny = '<html><head><title>Login</title></head><body><article><p>Please log in to read this article.</p></article></body></html>';
  await assert.rejects(fetchAndExtract('https://news.example.com/story', { fetchImpl: makeCollectFetch({ html: tiny }) }), (e) => e.code === 'unreadable_content');
});

test('fetchAndExtract: 옵트아웃 도메인 블록리스트(env·KV) 차단', async () => {
  await assert.rejects(
    fetchAndExtract('https://news.example.com/story', { env: { BLOCKED_DOMAINS: 'example.com' }, fetchImpl: makeCollectFetch() }),
    (e) => e.code === 'blocked_domain'
  );
  const kv = { get: async (k) => (k === 'blocked:news.example.com' ? '1' : null) };
  await assert.rejects(
    fetchAndExtract('https://news.example.com/story', { env: { CACHE: kv }, fetchImpl: makeCollectFetch() }),
    (e) => e.code === 'blocked_domain'
  );
  assert.equal(isDomainBlocked('sub.example.com', parseBlockedDomains('https://example.com/path, *.org')), true);
  assert.equal(isDomainBlocked('example.org', parseBlockedDomains('*.org')), true);
  assert.equal(isDomainBlocked('notexample.com', parseBlockedDomains('example.com')), false);
});
