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
