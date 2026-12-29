// tests/factlock.test.mjs — Fact-Lock 검사기 · fact.json 스키마 · 규칙 기반 fact 빌더 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// 프로토타입 데이터 계약(fact.json·cartridges.json·renderings.json) 스냅샷은 tests/fixtures/ 에 포함한다.
// (저장소 밖 작업폴더만 있을 때는 그 경로로 대체)
const fixturesDir = path.resolve(here, 'fixtures');
const protoDir = fs.existsSync(fixturesDir) ? fixturesDir : path.resolve(here, '../../../downloads/on-demand-render-proto');

await import('../public/lens-core.js');
await import('../public/cartridges.js');
await import('../public/samples.js');

const Core = globalThis.LensCore;
const FL = Core.FactLock;
const CARTS = globalThis.CARTRIDGES.cartridges;
const SAMPLES = globalThis.URL_LENS_SAMPLES;

const protoFact = JSON.parse(fs.readFileSync(path.join(protoDir, 'fact.json'), 'utf8'));
const protoCarts = JSON.parse(fs.readFileSync(path.join(protoDir, 'cartridges.json'), 'utf8'));
const protoRenderings = JSON.parse(fs.readFileSync(path.join(protoDir, 'renderings.json'), 'utf8'));

function cart(id) {
  return CARTS.find((c) => c.id === id);
}
function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

/* ── 프로토타입 데이터 계약 재사용 확인 ─────────────────── */
test('cartridges: 프로토타입 카트리지 4종(researcher/worker/friendly/mine)과 동일', () => {
  assert.equal(CARTS.length, 4);
  assert.deepEqual(CARTS.map((c) => c.id), ['researcher', 'worker', 'friendly', 'mine']);
  assert.deepEqual(CARTS, protoCarts.cartridges);
  for (const c of CARTS) {
    assert.ok(Array.isArray(c.rules.banned) && c.rules.banned.length > 0, c.id + ' banned[]');
    assert.ok(Array.isArray(c.rules.examples) && c.rules.examples.length > 0, c.id + ' examples[]');
  }
});

test('samples: 내장 샘플이 프로토타입 fact.json·renderings와 동일', () => {
  assert.deepEqual(SAMPLES.issue40.fact, protoFact);
  for (const id of ['researcher', 'worker', 'friendly', 'mine']) {
    assert.equal(SAMPLES.issue40.renderings[id], protoRenderings[id]);
  }
  assert.match(SAMPLES.issue40.source.url, /github\.com\/jjoljjol\/my-homepage\/issues\/40$/);
});

test('fact.json 스키마: 프로토타입 fact가 유효 (claims 10, numeric tokens 11)', () => {
  const r = Core.validateFactSchema(protoFact);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.equal(protoFact.claims.length, 10);
  const tokens = protoFact.claims.reduce((n, c) => n + c.numbers.length, 0);
  assert.equal(tokens, 11);
  assert.equal(protoFact.fact_layer.lock_summary.numeric_claims, 6);
  assert.equal(protoFact.fact_layer.lock_summary.numeric_tokens, 11);
  assert.equal(protoFact.fact_layer.lock_summary.condition_groups, 6);
  assert.equal(protoFact.fact_layer.lock_summary.uncertainty_groups, 4);
});

test('validateFactSchema: 잘못된 fact는 오류로 거부', () => {
  assert.equal(Core.validateFactSchema(null).ok, false);
  assert.equal(Core.validateFactSchema({}).ok, false);
  assert.equal(Core.validateFactSchema({ fact_layer: {}, claims: [] }).ok, false);
  const badLock = { fact_layer: {}, claims: [{ id: 'C1', statement: 'x', lock: 'weird' }] };
  assert.equal(Core.validateFactSchema(badLock).ok, false);
  const missingToken = { fact_layer: {}, claims: [{ id: 'C1', statement: 'x', numbers: [{ token: '' }] }] };
  assert.equal(Core.validateFactSchema(missingToken).ok, false);
  const okMin = { fact_layer: {}, claims: [{ id: 'C1', statement: 'x', lock: 'numeric', numbers: [{ token: '1%' }], keywords: [{ kind: 'condition', any: ['조건'] }] }] };
  assert.equal(Core.validateFactSchema(okMin).ok, true);
});

test('cartridges: SIM 의견 반영 메타 — hedging/action_line/analogy/compression', () => {
  for (const c of CARTS) {
    assert.ok(c.compression && Array.isArray(c.compression.drops) && c.compression.drops.length > 0, c.id + ' compression.drops');
    assert.ok(Array.isArray(c.compression.keeps) && c.compression.keeps.length > 0, c.id + ' compression.keeps');
  }
  const researcher = cart('researcher');
  assert.match(researcher.rules.hedging || '', /보인다/);
  assert.match(researcher.rules.ending, /~로 보인다/);
  assert.ok(researcher.rules.banned.includes('확실히'));
  const worker = cart('worker');
  assert.match(worker.rules.action_line || '', /그래서/);
  assert.match(worker.rules.structure, /그래서/);
  assert.ok(worker.rules.banned.includes('참고로'));
  const friendly = cart('friendly');
  assert.match(friendly.rules.analogy || '', /〔비유〕/);
  assert.match(friendly.rules.rhythm, /하나만/);
  assert.ok(friendly.rules.banned.includes('쉽게 말해'));
  for (const c of CARTS) {
    assert.ok(!c.rules.banned.includes('그래서'), c.id + ' 행동 문장 접속어는 금지어가 아님');
  }
});

test('samples: SIM 의견이 샘플 원고에도 반영 — 연구원 헤지 · 직장인 3줄 행동 · 일반인 비유 1개 표시', () => {
  const researcher = SAMPLES.issue40.renderings.researcher;
  assert.match(researcher, /~?로 보인다|스케줄로 보인다/);
  const worker = SAMPLES.issue40.renderings.worker;
  const sec = worker.split('## 결론 3줄')[1].split('##')[0];
  const lines = sec.split('\n').filter((l) => /^\d+\.\s+/.test(l));
  assert.equal(lines.length, 3, '결론 3줄');
  assert.ok(lines.some((l) => /그래서/.test(l) && /만드세요|하세요/.test(l)), '3줄 안에 행동 한 줄');
  const friendly = SAMPLES.issue40.renderings.friendly;
  assert.equal((friendly.match(/〔비유〕/g) || []).length, 1, '비유 표시 1개');
  for (const id of ['researcher', 'worker', 'friendly', 'mine']) {
    const a = FL.analyze(SAMPLES.issue40.renderings[id], cart(id), SAMPLES.issue40.fact);
    assert.equal(a.status, 'ok', id + ' status');
    assert.equal(a.tokenPassed, 11, id + ' tokens');
  }
  assert.equal(FL.analyze(friendly, cart('friendly'), SAMPLES.issue40.fact).analogyCount, 1);
  assert.equal(FL.analyze(SAMPLES.issue40.renderings.worker, cart('worker'), SAMPLES.issue40.fact).analogyCount, 0);
});

test('Fact-Lock 검증 범위: 배지는 표면 검증만 — 의미 반전은 미포함을 명시', () => {
  const scope = FL.VERIFICATION_SCOPE;
  assert.ok(Array.isArray(scope.checked) && scope.checked.some((s) => /수치·단위/.test(s)));
  assert.ok(Array.isArray(scope.notChecked) && scope.notChecked.some((s) => /의미 반전/.test(s)));
  assert.match(scope.summary, /의미 반전/);
  assert.match(scope.summary, /미포함/);
  const a = FL.analyze(protoRenderings.researcher, cart('researcher'), protoFact);
  assert.equal(a.verificationScope, scope.summary);
  assert.equal(a.analogyCount, 0);
});

/* ── Fact-Lock: 프로토타입 결과 재현 (6/6 · 11/11 · 6/6 · 4/4) ── */
test('Fact-Lock: 4개 렌즈 원고 모두 status ok · 6/6 · 11/11 · 6/6 · 4/4 재현', () => {
  for (const id of ['researcher', 'worker', 'friendly', 'mine']) {
    const a = FL.analyze(protoRenderings[id], cart(id), protoFact);
    assert.equal(a.status, 'ok', id + ' status');
    assert.equal(a.numericPassed, 6, id + ' numeric claims');
    assert.equal(a.numericTotal, 6, id + ' numeric total');
    assert.equal(a.tokenPassed, 11, id + ' tokens');
    assert.equal(a.tokenTotal, 11, id + ' token total');
    assert.equal(a.condPassed, 6, id + ' conditions');
    assert.equal(a.condTotal, 6, id + ' cond total');
    assert.equal(a.uncPassed, 4, id + ' uncertainty');
    assert.equal(a.uncTotal, 4, id + ' unc total');
    assert.equal(a.unregistered.length, 0, id + ' unregistered');
    assert.equal(a.banned.length, 0, id + ' banned');
    assert.equal(a.factOk, true);
    assert.equal(a.styleOk, true);
  }
});

test('Fact-Lock: 숫자 훼손(92.5°C → 99°C) → bad · 미출처 99°C · 누락 92.5°C', () => {
  const tampered = protoRenderings.researcher.split('92.5°C').join('99°C');
  assert.notEqual(tampered, protoRenderings.researcher);
  const a = FL.analyze(tampered, cart('researcher'), protoFact);
  assert.equal(a.status, 'bad');
  assert.equal(a.factOk, false);
  assert.equal(a.tokenPassed, 10);
  assert.equal(a.missingTokenCount, 1);
  assert.ok(a.unregistered.some((u) => u.text === '99°C'), '미출처 숫자 99°C 감지');
  const c5 = a.claims.find((c) => c.id === 'C5');
  assert.equal(c5.passed, false);
  assert.deepEqual(c5.missingTokens, ['92.5°C']);
});

test('Fact-Lock: 토큰 누락(11.03% 삭제) → bad · C1 누락 토큰', () => {
  const broken = protoRenderings.friendly.replace(/11\.03%/g, '십일 퍼센트');
  const a = FL.analyze(broken, cart('friendly'), protoFact);
  assert.equal(a.status, 'bad');
  const c1 = a.claims.find((c) => c.id === 'C1');
  assert.equal(c1.passed, false);
  assert.deepEqual(c1.missingTokens, ['11.03%']);
  assert.equal(a.numericPassed, 5);
});

test('Fact-Lock: 금지어 주입 → warn (사실은 유지, 스타일 린트만 실패)', () => {
  const injected = protoRenderings.worker + '\n\n이것은 혁신적인 접근입니다.';
  const a = FL.analyze(injected, cart('worker'), protoFact);
  assert.equal(a.factOk, true);
  assert.equal(a.styleOk, false);
  assert.equal(a.status, 'warn');
  assert.ok(a.banned.some((b) => b.word === '혁신'));
});

test('Fact-Lock: 불확실성 표지(가설) 삭제 → bad · C7 누락 표지', () => {
  const noHypo = protoRenderings.friendly.replace(/가설/g, '설명');
  const a = FL.analyze(noHypo, cart('friendly'), protoFact);
  assert.equal(a.status, 'bad');
  assert.equal(a.uncPassed, 3);
  const c7 = a.claims.find((c) => c.id === 'C7');
  assert.equal(c7.passed, false);
  assert.ok(c7.missingGroups.length >= 1);
});

test('Fact-Lock: 조건 키워드 누락(RNA-seq 맥락 제거) → C1 실패', () => {
  const noRna = protoRenderings.researcher.replace(/RNA-seq/g, '유전체 분석').replace(/RNAseq/g, '유전체 분석').replace(/RNA 정렬/g, '유전체 분석');
  const a = FL.analyze(noRna, cart('researcher'), protoFact);
  assert.equal(a.status, 'bad');
  const c1 = a.claims.find((c) => c.id === 'C1');
  assert.equal(c1.passed, false);
  assert.ok(c1.missingGroups.includes('RNA-seq 맥락'));
});

test('Fact-Lock: 단위 변형(55배 alias, 92.5℃, 2.04x) 허용', () => {
  const text = protoRenderings.researcher
    .replace(/92\.5°C/g, '92.5℃')
    .replace(/2\.04×/g, '2.04x')
    .replace(/55×/g, '55배');
  const a = FL.analyze(text, cart('researcher'), protoFact);
  assert.equal(a.factOk, true, JSON.stringify(a.claims.filter((c) => !c.passed)));
  assert.equal(a.tokenPassed, 11);
});

test('Fact-Lock: whitelist_numbers(연도)는 미출처 숫자로 잡지 않는다', () => {
  assert.ok(protoFact.fact_layer.whitelist_numbers.includes(2026));
  assert.equal(FL.findUnregistered('2026년 12월 28일 기준입니다.', FL.findFactSpans('2026년 12월 28일 기준입니다.', protoFact), protoFact).length, 0);
  // 반면 whitelist에 없는 소수는 잡는다
  const unreg = FL.findUnregistered('정확히 12.34배 좋아졌다.', [], protoFact);
  assert.ok(unreg.some((u) => u.value === '12.34'));
});

/* ── 붙여넣기 체험: 규칙 기반 fact 빌더 + 로컬 렌더 ──────── */
test('buildHeuristicFact: 붙여넣기 예시에서 수치 claim을 뽑고 스키마를 만족', () => {
  const text = SAMPLES.pasteDemo;
  const fact = Core.buildHeuristicFact(text, { title: '배양육 스캐폴드 실험', url: '', lang: 'ko' });
  assert.equal(Core.validateFactSchema(fact).ok, true);
  assert.ok(fact.claims.length >= 3, 'claims ≥ 3 (실제 ' + fact.claims.length + ')');
  const tokens = fact.claims.flatMap((c) => c.numbers.map((n) => n.token));
  assert.ok(tokens.includes('87.4%'));
  assert.ok(tokens.includes('62.1%'));
  assert.ok(tokens.includes('25.3%'));
  assert.ok(tokens.includes('24,000,000개'));
  assert.ok(tokens.includes('1.8배'));
  // 모든 토큰이 원문에 실제로 존재
  for (const t of tokens) assert.ok(text.includes(t), t + ' 토큰이 원문에 있어야 함');
  // 연도는 whitelist로
  assert.ok(Array.isArray(fact.fact_layer.whitelist_numbers));
  // 3D·500 mL·14일차 같은 숫자는 토큰이 되지 않는다
  assert.ok(!tokens.some((t) => t.startsWith('3') || t === '500' || t === '14'));
});

test('buildHeuristicFact: 수치가 없는 글은 claims 0 (앱에서 no_facts 안내)', () => {
  const fact = Core.buildHeuristicFact('이 글에는 숫자가 전혀 없습니다. 그냥 문장만 있습니다.', {});
  assert.equal(fact.claims.length, 0);
});

test('renderLocalLens: 4개 카트리지 로컬 렌더 모두 Fact-Lock 통과 · 금지어 0', () => {
  const fact = Core.buildHeuristicFact(SAMPLES.pasteDemo, { title: '배양육 스캐폴드 실험', url: '', lang: 'ko' });
  const first = Core.splitSentences(SAMPLES.pasteDemo)[0];
  fact.headline = first;
  fact.headline_ko = first;
  for (const c of CARTS) {
    const md = Core.renderLocalLens(fact, c);
    const a = FL.analyze(md, c, fact);
    assert.equal(a.status, 'ok', c.id + ' → ' + a.status + ' / ' + JSON.stringify({
      missing: a.claims.filter((x) => !x.passed).map((x) => ({ id: x.id, t: x.missingTokens, g: x.missingGroups })),
      unreg: a.unregistered.map((u) => u.text),
      banned: a.banned.map((b) => b.word),
    }));
    assert.equal(a.tokenPassed, a.tokenTotal, c.id + ' tokens');
    assert.equal(a.unregistered.length, 0, c.id + ' unregistered');
    assert.equal(a.banned.length, 0, c.id + ' banned');
  }
});

test('renderLocalLens: 로컬 렌더를 훼손하면 Fact-Lock이 잡는다', () => {
  const fact = Core.buildHeuristicFact(SAMPLES.pasteDemo, { title: '실험', url: '', lang: 'ko' });
  const md = Core.renderLocalLens(fact, cart('researcher')).replace('87.4%', '90%');
  const a = FL.analyze(md, cart('researcher'), fact);
  assert.equal(a.status, 'bad');
  assert.ok(a.unregistered.some((u) => u.text === '90%'));
  assert.ok(a.claims.some((c) => c.missingTokens.includes('87.4%')));
});
