// tests/deploy.test.mjs — 배포 기준(pages.dev/workers.dev, 커스텀 도메인 보류)과 UI 반영 마커 정적 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('wrangler.toml: 1차 배포는 workers.dev/pages.dev, 커스텀 도메인 연결은 2027-01-05 이후 보류', () => {
  const toml = read('wrangler.toml');
  assert.match(toml, /workers_dev\s*=\s*true/);
  assert.match(toml, /workers\.dev/);
  assert.match(toml, /pages\.dev/);
  assert.match(toml, /2027-01-05/);
  assert.match(toml, /reader\.aicelllab\.com/);
  assert.match(toml, /보류/);
  // 커스텀 도메인 라우트 설정은 넣지 않는다 (주석 설명만)
  assert.ok(!/^\s*routes\s*=/m.test(toml), 'routes 설정 없음');
  assert.ok(!/^\s*custom_domain\s*=/m.test(toml), 'custom_domain 설정 없음');
  assert.ok(!/^\s*\[\[?routes\]\]?/m.test(toml), '[[routes]] 없음');
});

test('wrangler.toml: Workers Previews 필수 previews 블록은 빈 값 — 없으면 Workers Builds의 wrangler preview 가 실패한다', () => {
  const toml = read('wrangler.toml');
  assert.match(toml, /^previews\s*=\s*\{\s*\}\s*$/m, 'previews = { } 빈 블록');
  // 프로덕션 설정을 미리보기에 물려주지 않는다: 하위 테이블·preview_urls 없음
  assert.ok(!/^\s*\[previews(\.|\])/m.test(toml), 'previews 하위 테이블 없음');
  assert.ok(!/^\s*preview_urls\s*=/m.test(toml), 'preview_urls 미설정(workers_dev=true 기본값)');
  // 라우트는 여전히 없음
  assert.ok(!/^\s*routes\s*=|^\s*custom_domain\s*=|^\s*\[\[?routes\]\]?/m.test(toml), 'routes/custom_domain 없음');
  const preflight = read('scripts/deploy-preflight.sh');
  assert.match(preflight, /previews/);
});

test('README: 배포 환경 검증 상태를 로컬/모의 vs 실제 Cloudflare로 분리하고 검토 피드백 반영 내역을 공개용 표현으로 담는다', () => {
  const md = read('README.md');
  assert.match(md, /로컬·모의/);
  assert.match(md, /실제 Cloudflare 런타임/);
  assert.match(md, /2027-01-05/);
  assert.match(md, /reader\.aicelllab\.com/);
  assert.match(md, /workers\.dev/);
  assert.match(md, /pages\.dev/);
  assert.match(md, /same-origin/);
  assert.match(md, /\/api/);
  assert.match(md, /검증 범위/);
  assert.match(md, /의미 반전/);
  assert.match(md, /검토 피드백 반영/);
  assert.match(md, /내부 리뷰/);
  assert.match(md, /리뷰 의견/);
  // 내부 운영 정보(채널 ID·스레드 ts·구 도메인)는 README에 남기지 않는다
  assert.ok(!/C0[A-Z0-9]{8,}/.test(md), '채널 ID 미노출');
  assert.ok(!/\b1\d{9}\.\d{6}\b/.test(md), '스레드 ts 미노출');
  assert.ok(!/aiorsi\.github/i.test(md), '구 도메인 미노출');
});

test('UI 정적 마커: 검증 범위 · 압축 기준 · AI 재작성 고지 · 비유 표시 · 검증 환경', () => {
  const html = read('public/index.html');
  const app = read('public/app.js');
  assert.match(html, /id="verifyStatus"/);
  assert.match(html, /id="articleCompress"/);
  assert.match(html, /read\.aicelllab\.com|reader\.aicelllab\.com/);
  assert.match(app, /id="lockScope"/);
  assert.match(app, /id="aiRewriteNote"/);
  assert.match(app, /id="origLink"/);
  assert.match(app, /id="envFlag"/);
  assert.match(app, /analogy-tag/);
  assert.match(app, /VERIFICATION_SCOPE/);
});

test('wrangler.toml: Static Assets 단일 오리진 + AI/KV 바인딩 + ALLOW_LOCAL_ORIGINS 운영 기본 false', () => {
  const toml = read('wrangler.toml');
  assert.match(toml, /^main\s*=\s*"worker\/src\/index\.js"/m);
  assert.match(toml, /^compatibility_date\s*=\s*"\d{4}-\d{2}-\d{2}"/m);
  assert.match(toml, /^workers_dev\s*=\s*true/m);
  assert.match(toml, /\[assets\][\s\S]*?directory\s*=\s*"\.\/public"/);
  assert.match(toml, /\[assets\][\s\S]*?binding\s*=\s*"ASSETS"/);
  assert.match(toml, /\[assets\][\s\S]*?run_worker_first\s*=\s*true/);
  assert.match(toml, /\[ai\][\s\S]*?binding\s*=\s*"AI"/);
  assert.match(toml, /\[\[kv_namespaces\]\][\s\S]*?binding\s*=\s*"CACHE"/);
  assert.match(toml, /^ALLOW_LOCAL_ORIGINS\s*=\s*"false"\s*$/m);
  for (const rel of ['public/index.html', 'public/sw.js', 'public/manifest.webmanifest']) {
    assert.ok(fs.existsSync(path.join(root, rel)), '정적 자산 존재: ' + rel);
  }
});

test('모바일 390px 푸터 검증 줄: .vs-text 래퍼로 자연 줄바꿈(단어 세로 접힘 방지)', () => {
  const html = read('public/index.html');
  const css = read('public/styles.css');
  assert.match(html, /<div class="vs-row ok"><span class="vs-dot"[^>]*><\/span><span class="vs-text"><b>로컬·모의 환경 검증 완료<\/b>/);
  assert.match(html, /<div class="vs-row pending"><span class="vs-dot"[^>]*><\/span><span class="vs-text"><b>실제 Cloudflare 런타임 미검증<\/b>/);
  assert.match(css, /\.vs-text\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.vs-text\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.ok(!/\.vs-row b\s*\{[^}]*white-space:\s*nowrap/.test(css), 'vs-row b nowrap 제거됨');
});

test('배포 점검 도구: pages.dev 프록시·_headers·preflight·smoke 스크립트', () => {
  const proxy = read('functions/api/[[path]].js');
  assert.match(proxy, /export async function onRequest/);
  assert.match(proxy, /WORKER_ORIGIN/);
  assert.match(proxy, /headers\.set\('origin', url\.origin\)/);
  const headers = read('public/_headers');
  assert.match(headers, /Content-Security-Policy: default-src 'self'/);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.match(headers, /X-Robots-Tag: noindex, nofollow/);
  assert.match(headers, /\/sw\.js[\s\S]*?Cache-Control: no-cache/);
  const smoke = read('scripts/smoke-deploy.sh');
  for (const needle of ['/api/health', '/manifest.webmanifest', '/sw.js', 'content-security-policy', 'x-daily-free-remaining', 'invalid_lens', 'invalid_cartridge', 'forbidden_origin']) {
    assert.ok(smoke.includes(needle), 'smoke 스크립트 항목: ' + needle);
  }
  const preflight = read('scripts/deploy-preflight.sh');
  assert.match(preflight, /ALLOW_LOCAL_ORIGINS/);
  assert.match(preflight, /kv namespace create CACHE/);
  assert.match(preflight, /\[0-9a-f\]\{32\}/);
  assert.match(preflight, /run_worker_first/);
  const md = read('README.md');
  assert.match(md, /scripts\/deploy-preflight\.sh/);
  assert.match(md, /scripts\/smoke-deploy\.sh/);
  assert.match(md, /functions\/api\/\[\[path\]\]\.js/);
});
