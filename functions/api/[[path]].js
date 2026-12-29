/* functions/api/[[path]].js — Cloudflare Pages(pages.dev) 배포용 same-origin /api/* → Worker 프록시
 *
 * 왜 필요한가:
 *  - pages.dev 정적 사이트는 /api/* 를 서버로 보내지 못하고, 프론트 CSP는 connect-src 'self' 라서
 *    브라우저가 다른 오리진(workers.dev)을 직접 호출할 수 없다. 그래서 같은 오리진 /api/* 를 이 함수가 받아
 *    Worker로 넘긴다(응답 헤더·본문 그대로 반환).
 *
 * 설정(배포 시 한 번):
 *  - Pages 프로젝트 환경변수: WORKER_ORIGIN = https://url-lens-reader.<account-subdomain>.workers.dev
 *  - Worker(wrangler.toml)의 ALLOWED_ORIGINS 에 이 Pages 오리진을 추가: https://url-lens-reader.pages.dev
 *    (이 프록시는 브라우저 Origin을 pages.dev 오리진으로 맞춰 전달한다)
 *
 * workers.dev 단일 오리진 배포에서는 이 파일이 쓰이지 않는다.
 */
export async function onRequest(context) {
  const configured = String((context.env && context.env.WORKER_ORIGIN) || '').trim().replace(/\/+$/, '');
  if (!configured || !/^https?:\/\/[^/\s]+$/.test(configured)) {
    return new Response(JSON.stringify({
      error: 'proxy_not_configured',
      message: 'WORKER_ORIGIN이 설정되지 않았습니다. Pages 환경변수에 Worker 주소(https://...)를 넣어 주세요.',
    }), {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' },
    });
  }

  const url = new URL(context.request.url);
  const target = configured + url.pathname + url.search;
  const headers = new Headers(context.request.headers);
  headers.delete('host');
  headers.set('origin', url.origin); // Worker Origin 정책: ALLOWED_ORIGINS에 pages.dev 오리진 등록 전제

  const init = { method: context.request.method, headers };
  if (context.request.method !== 'GET' && context.request.method !== 'HEAD') init.body = context.request.body;

  const upstream = await fetch(new Request(target, init));
  const out = new Headers(upstream.headers);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}
