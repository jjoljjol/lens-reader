// build-samples.mjs — downloads/on-demand-render-proto/ 의 원본 데이터(fact.json·cartridges.json·renderings.json)에서
// public/cartridges.js 와 public/samples.js 를 생성한다.
// 사용: node scripts/build-samples.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const proto = path.resolve(root, '../../downloads/on-demand-render-proto');
const issueBodyPath = path.resolve(root, '../../work/issue40/issue40_body_after.md');

const fact = JSON.parse(fs.readFileSync(path.join(proto, 'fact.json'), 'utf8'));
const carts = JSON.parse(fs.readFileSync(path.join(proto, 'cartridges.json'), 'utf8'));
const rends = JSON.parse(fs.readFileSync(path.join(proto, 'renderings.json'), 'utf8'));
delete rends.note;

const body = fs.readFileSync(issueBodyPath, 'utf8');
const plain = body.replace(/[*#>`]/g, '').replace(/\[( |x|X)\]/g, '').replace(/\s+/g, ' ').trim();
const charCount = plain.length;
const readingMinutes = Math.max(1, Math.round(charCount / 500));

const cartridgesJs = `/* cartridges.js — 교체형 스타일 카트리지 4종 (researcher / worker / friendly / mine)
 * 원본: downloads/on-demand-render-proto/cartridges.json · 표현 층만 정의하며 숫자·단위·조건·불확실성은 fact.json에서만 온다.
 * 브라우저: window.CARTRIDGES · Worker/Node: globalThis.CARTRIDGES */
(function (global) {
  'use strict';
  global.CARTRIDGES = ${JSON.stringify(carts, null, 2)};
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;
fs.writeFileSync(path.join(root, 'public/cartridges.js'), cartridgesJs);

const pasteDemo = '지난주 공개된 배양육 스캐폴드 실험에서 3D 프린팅 콜라겐 지지체의 세포 부착률은 87.4%였다. 평면 배양 접시 대조군의 부착률은 62.1%로, 지지체를 사용했을 때 25.3%포인트 더 높았다. 배양 14일차의 생존 세포 수는 24,000,000개까지 늘었고, 포도당 소비량은 하루 평균 1.8배 증가했다. 실험은 500 mL 바이오리액터에서 진행됐다. 다만 저자들은 실험실 규모 결과이며 산업 규모로 일반화하려면 추가 검증이 필요하다고 밝혔다.';

const samples = {
  issue40: {
    label: 'Special Column #40 · Build the Tunnel First',
    source: {
      url: 'https://github.com/jjoljjol/my-homepage/issues/40',
      host: 'github.com',
      site: 'jjoljjol/my-homepage · GitHub Issue #40',
      title: 'Special Column · Dec 28, 2026 — Build the Tunnel First',
      byline: 'Scientific Translator · AIorSI',
      published: '2026-12-28',
      lang: 'en',
      charCount,
      readingMinutes,
      excerpt: 'I bought the hardware, installed Linux, and expected serious analysis to become light. Instead I got heat, shutdowns, and a GPU that averaged 11.03% utilisation on an RNA-seq alignment run.',
    },
    fact,
    renderings: rends,
  },
  pasteDemo,
};

const samplesJs = `/* samples.js — 오프라인/로컬 체험용 내장 샘플. API·배포 없이도 바로 열어 체험할 수 있게 한다.
 * issue40: 실제 AIorSI Special Column #40 (github.com/jjoljjol/my-homepage/issues/40)의 fact.json + 렌즈별 원고
 * pasteDemo: 텍스트 붙여넣기 체험용 예시 문단 */
(function (global) {
  'use strict';
  global.URL_LENS_SAMPLES = ${JSON.stringify(samples, null, 2)};
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;
fs.writeFileSync(path.join(root, 'public/samples.js'), samplesJs);

console.log('built public/cartridges.js, public/samples.js — charCount', charCount, 'readingMinutes', readingMinutes);
