# AIorSI · URL Lens Reader (v0.1 MVP)

> URL 하나를 붙여 넣으면 **원문을 재배포하지 않고**, 원문의 수치·단위·조건·불확실성을 `fact.json`으로 **잠근** 뒤,
> 고른 말투(연구원 / 3줄 / 쉬운 해설 / 내 말투)로 다시 쓴 글과 **Fact-Lock 배지**를 돌려주는 무가입 웹 리더.

- 설계 메모: 프로토타입 작업 폴더의 `url-reader-mvp-plan.md` (저장소 밖 — 미포함)
- 공용 데이터 계약: `fact.json` · `cartridges.json` · `renderings.json` — 테스트용 스냅샷을 `tests/fixtures/`에 포함 (프로토타입과 동일)
- 아키텍처: **정적 프론트엔드(`public/`, Cloudflare Static Assets) + Cloudflare Worker(API)** — 같은 Worker 한 번의 배포로 서빙
- 브랜드: `AIorSI` (실명 노출 0) · 광고/추적 스크립트 0 · 외부 폰트/CDN 0
- 상태: **로컬·모의 환경 검증 완료 / 실제 Cloudflare 런타임은 배포 후 검증 필요**. GitHub 공개 레포 `jjoljjol/lens-reader`에 푸시 완료(2026-12-29) · Cloudflare 배포는 보안 리뷰·승인 후 진행
- 배포 기준: **1차 테스트 배포는 `workers.dev` / `pages.dev`** · 커스텀 도메인 `reader.aicelllab.com` 연결은 **2027-01-05 AdSense 재확인 이후로 보류** (Muse 의견)

---

## 1. 바로 체험 (서버·키·배포 없이)

`public/index.html`을 열면(또는 `node scripts/dev-server.mjs`) **로컬 체험 모드**로 바로 동작한다.

1. **내장 샘플** — `📄 예시: Special Column #40 (Build the Tunnel First)` 클릭 → 실제 `Issue #40`의 `fact.json`(10 claims · numeric 토큰 11개) + 렌즈별 원고 4편이 로드되고, 렌즈 탭 전환·Fact-Lock 배지·숫자 하이라이트·팩트 층 보기·클레임 클릭 점프가 모두 동작한다.
2. **텍스트 붙여넣기** — `📋 텍스트 붙여넣기` 탭에서 기사 본문을 붙여넣고 `팩트 잠그기` → 규칙 기반으로 `fact.json`을 만들고 로컬 렌더(규칙 기반, AI 아님)를 즉시 보여준다. `📋 예시 문단 채우기`로 바로 시험 가능.
3. **URL로 읽기** — Worker API가 연결되면(아래 `dev-server` 또는 배포) 임의 URL이 켜진다. 서버가 없으면 오프라인 안내 카드 + 샘플/붙여넣기 버튼이 뜬다.

```bash
# 로컬 개발 서버 (의존성 0, 목 AI=규칙 기반 휴리스틱으로 API 흐름 확인)
node scripts/dev-server.mjs            # → http://127.0.0.1:8787
node scripts/dev-server.mjs --port=8795
```

> 실제 Workers AI/OpenRouter 모델로 확인하려면 `npx wrangler dev` 또는 배포 후 배포 URL에서 테스트한다. `dev-server`의 AI는 흐름 확인용 목(규칙 기반)이며 LLM이 아니다.

### 검증 스크립트

```bash
npm test                       # Node 단위·통합 테스트 66개 (Mock fetch/KV/AI) — 로컬·모의 환경
python3 scripts/screenshot.py  # Playwright Chromium E2E + 스크린샷 (desktop 1440×960 · mobile 390×844) — dev-server 목 AI
```

- **단위 테스트** (`tests/`): SSRF 차단 30+ 케이스, 리다이렉트 4회 차단·사설 IP 재검증, 2MB/타임아웃/noai/robots, HTML escape, Fact-Lock 숫자 훼손·금지어·불확실성 표지, 프로토타입 6/6·11/11·6/6·4/4 재현, Worker 엔드포인트 통합(모의), SIM 의견 반영 메타(헤지·3줄 행동·비유 표시·압축 기준), 검증 범위 상수, 배포 기준(커스텀 도메인 보류) 정적 검사 등.
- **E2E 검증 결과** (`scripts/screenshot.py`, 콘솔 에러 0): 샘플 로드 → `팩트 6/6 일치 · 숫자·단위 11/11 · 조건 6/6 · 불확실성 4/4` → 검증 범위·압축 기준·AI 재작성 고지·원문 링크·검증 환경 배지 확인 → 렌즈 전환(worker) → 클레임 점프 펄스 → friendly 비유 1개 표시 확인 → `.md` 내려받기 → 모바일 390px 가로 넘침 0 → 붙여넣기(3 claims, `팩트 3/3`) → 로컬 렌즈 전환 → **오프라인 모드**(정적만 서빙: 샘플 동작 + URL 입력 시 `offline` 안내 + 붙여넣기 진입) → **AI 모드 UI 흐름**(`/api/fact`·`/api/render` 응답을 route로 주입: Workers AI 배지·렌즈 전환 재렌더·`budget_exhausted` 오류 → BYO 키 패널 포커스). `file://`로 `public/index.html` 직접 열어도 내장 샘플이 동작하고 콘솔 에러 0.
- **스크린샷(v2)**: `python3 scripts/screenshot.py` → `screenshots/url_reader_desktop_v2.png` · `url_reader_mobile_v2.png` (보너스: `url_reader_landing_desktop_v2.png` · `url_reader_landing_mobile_v2.png` · `url_reader_paste_mobile_v2.png`). 저장소에는 미포함(`.gitignore`).
- **검증 환경 구분**: 위 테스트·E2E는 모두 **로컬·모의 환경**(Mock fetch/KV/AI, dev-server 목 AI) 근거다. **실제 Cloudflare 런타임**(HTMLRewriter 추출, 실제 Workers AI/OpenRouter 호출, DoH, KV)은 **아직 미검증**이며 배포 후 첫 E2E로 실측한다. UI에는 결과 플래그(`🧪 로컬·모의 검증 · CF 실런타임 미검증`)·푸터 `#verifyStatus`·결과 노트로, README에는 이 절과 6·9절로 분리 표기한다.

---

## 1.1 에이전트 의견 반영 (2026-12-29)

슬랙 스레드(`C0CR0GDMFQU` / `1798514772.471359`)의 SIM·리뿌·Muse 의견을 코드·문서·샘플에 반영했다(원문 → 변경).

| 에이전트 | 의견(원문 요지) | 반영 내역 |
|---|---|---|
| **SIM** | 연구원: 결론 먼저·근거·수치·한계, 해석 문장의 `~로 보인다` vs `~이다` 구분 | `cartridges.json` researcher `ending`/`rhythm`/`structure`/`hedging` 추가, 금지어 확대(`확실히`·`틀림없이`·`분명히`), 샘플 원고도 해석 문장을 `~로 보인다`로 수정. AI 프롬프트 `EPISTEMIC LEVEL` 규칙 추가 |
| **SIM** | 직장인: 결론 3줄 안에 "그래서 뭘 해야 하나" 한 줄 | `worker.rules.structure`/`action_line` 추가, 샘플 3번 줄에 행동 문장(`…그래서 지금은 GPU를 바꾸기 전에, 일을 배치로 몰아 넣는 통로부터 만드세요.`) 반영, 로컬 규칙 렌더러도 3줄 마지막에 행동 한 줄 부착. 프롬프트 `COMPRESSION`에 action_line 준수 명시 |
| **SIM** | 일반인: 비유 하나, 비유 문장은 별도 표시 | `friendly.rules.analogy`/`rhythm` 추가(비유 1개·`〔비유〕` 표시), 샘플 원고를 비유 1개로 정리하고 `〔비유〕` 문단으로 표시. UI는 `〔비유〕` 문단을 앰버 카드+태그로 렌더하고 Fact-Lock 카드에 비유 개수 표시. 프롬프트 `ANALOGY` 규칙 추가 |
| **SIM** | 공통: 렌즈를 바꿔도 원문으로 돌아가는 길·"AI가 바꾼 글" 표시가 한눈에 | 글 상단 `#aiRewriteNote`("AI 재작성" 배지 + 카트리지 말투 고지 + `원문으로 돌아가기 ↗` 링크 `#origLink`) 상시 표시. 원문 스트립의 `원문 읽기 ↗`도 유지 |
| **SIM** | (홍보/데모 앵글) "같은 글, 네 가지 얼굴" 15초 토글 · "AI가 바꿔도 숫자는 안 바뀐다" · 쓰레드 학습 글 연결 | 코드 변경 없음 — 다음 홍보·데모 소재 제안으로 보고서에 기록(아직 미실행) |
| **리뿌** | Fact-Lock 배지가 "전부 맞다"로 읽히면 안 됨 — 배지 옆 검증 범위 한 줄 | `lens-core.js`에 `VERIFICATION_SCOPE`(checked/notChecked/summary) 추가, Fact-Lock 카드 배지 아래 `#lockScope` 한 줄: "검증 범위 수치·단위·조건·불확실성 표지 1:1 대조 + 미출처 숫자·금지어 검출까지 — 의미 반전(상승↔감소)·인과 왜곡은 미포함(v1.1 NLI)". `analysis.verificationScope`로 API에도 포함 |
| **리뿌** | 렌즈마다 "무엇을 줄였는지"(압축/생략 기준) 표시 | 카트리지 4종에 `compression.drops` / `compression.keeps` 추가, 글 상단 `#articleCompress`("이 렌즈가 줄인 것 · 생략·압축 / 남긴 것") 표시. 프롬프트 `COMPRESSION` 규칙·cartSpec에 포함 |
| **리뿌** | 로컬/모의 검증과 배포(Cloudflare) 런타임 검증 상태 분리 | UI: 결과 플래그 `#envFlag`, 푸터 `#verifyStatus`, 결과 노트 문구. README: 상단 상태·1절 검증 환경 구분·6절 배포 후 검증 체크리스트·9절 테스트 요약 분리 |
| **Muse** | `reader.aicelllab.com`은 2027-01-05 AdSense 재확인 전까지 연결 보류, 페이지 영향 없음(PR #44), Workers AI/BYO 설계 타당 | `wrangler.toml` 상단 주석(커스텀 도메인·routes 없음, workers.dev/pages.dev 기준), README 6절에 보류 명시·same-origin `/api` Pages Function 프록시 안내 추가. 실제 배포·레포 생성은 하지 않음 |

**미반영/보류**: 버피 보안 리뷰(추가 답글 없음)는 계속 대기 — NLI(의미 반전) 검출은 v1.1 과제로 남김. 홍보/데모 앵글은 콘텐츠 제작 단계에서 다룰 제안으로만 기록.

---

## 2. 폴더 구조

```
lens-reader/
├── public/                    # 정적 프론트엔드 (Cloudflare Static Assets)
│   ├── index.html             # 1페이지 리더 (URL 입력 · 붙여넣기 · BYO 키 · 결과)
│   ├── styles.css             # 라이트 모던 반응형 (390px ~ 1440px)
│   ├── app.js                 # 상태 머신 · markdown-lite 렌더 · API 클라이언트
│   ├── lens-core.js           # 공용 코어: Fact-Lock 검사기 · fact 스키마 검증 · 붙여넣기 빌더/로컬 렌더
│   ├── cartridges.js          # 교체형 스타일 카트리지 4종 (researcher/worker/friendly/mine)
│   └── samples.js             # 내장 샘플 (Issue #40 fact.json + 렌즈 원고 4편, 붙여넣기 예시)
├── worker/src/
│   ├── index.js               # 라우터: /api/health · /api/extract · /api/fact · /api/render + 정적 서빙 헤더
│   ├── security.js            # SSRF 가드 · DoH 해석 · 리다이렉트 · 한도 · robots/noai · HTMLRewriter/정규식 추출
│   └── ai.js                  # Workers AI + OpenRouter BYO · 프롬프트 · 서버 검증 · Fact-Lock 게이트(1회 재시도)
├── tests/                     # node --test 단위·통합 테스트 4종 (66 tests)
│   └── fixtures/              # 프로토타입 데이터 계약 스냅샷 (fact.json · cartridges.json · renderings.json)
├── scripts/
│   ├── build-samples.mjs      # 프로토타입 JSON → public/cartridges.js · samples.js 생성
│   ├── dev-server.mjs         # 의존성 0 로컬 서버 (정적 + Worker API, 목 AI)
│   └── screenshot.py          # Playwright E2E + 스크린샷 캡처
├── wrangler.toml              # 배포 설정 (AI 바인딩 · KV · vars · static assets)
├── package.json
└── README.md
```

---

## 3. 동작 흐름

```
[URL 입력] → POST /api/fact
   Worker: validateUrl(SSRF) → robots.txt 확인 → DoH로 공인 IP 확인 → 가드 fetch(리다이렉트≤3·2MB·8s)
        → HTMLRewriter 본문 추출(12,000자) → X-Robots-Tag/meta noai·noindex 확인
        → LLM fact 추출(데이터 블록 격리) → 서버 결정적 검증(원문에 실재하는 숫자 토큰만 통과)
        → fact.json 반환 (원문 텍스트·HTML은 응답·저장 X)
   ↓
[렌즈 선택] → POST /api/render
   Worker: fact.json + 카트리지 → LLM 렌더 → Fact-Lock.analyze()
        → 실패 시 누락 토큰/금지어를 피드백해 1회 재생성 → 그래도 실패면 status:"bad" 경고 배지로 그대로 반환
        → { rendering, analysis } 반환
   ↓
[화면] 원문 링크·제목·도메인 고정 → 렌즈 탭 → 본문(팩트 토큰 파랑 · 미출처 숫자 빨강 · 금지어 노랑)
       → Fact-Lock 카드(6/6 · 11/11 · 6/6 · 4/4) → fact.json 펼쳐보기 → 복사 · .md 내려받기
```

### API 계약

| 엔드포인트 | 요청 | 응답(핵심) |
|---|---|---|
| `GET /api/health` | — | `{ ok, version, ai:{workersAi, model, byoProvider}, limits }` |
| `POST /api/extract` | `{ url }` | `{ source:{url,host,title,site,byline,published,lang,charCount,readingMinutes,excerpt} }` — **본문 텍스트 없음** |
| `POST /api/fact` | `{ url }` + 선택 헤더 `X-OpenRouter-Key`, body `model` | `{ source, fact, meta:{cached, mode:'workers-ai'|'openrouter'|'cache', model, droppedCount} }` |
| `POST /api/render` | `{ fact, lens }` + 선택 헤더 `X-OpenRouter-Key` | `{ rendering, analysis, lens, meta:{cached, mode, model, retried, gate:'ok'|'warn'|'bad', note, calls} }` |

- 오류 JSON: `{ error: "<code>", message: "<한국어 안내>" }` — `invalid_url`, `ssrf_blocked`, `blocked_protocol`, `blocked_port`, `blocked_url`, `forbidden_origin`, `rate_limited`, `robots_disallowed`, `robots_unavailable`, `noai_meta`, `unreadable_content`, `upstream_blocked`, `upstream_http`, `timeout`, `too_large`, `too_many_redirects`, `not_html`, `blocked_domain`, `budget_exhausted`, `ai_unavailable`, `ai_error`, `invalid_key`, `no_facts`, `invalid_lens`, `invalid_fact`, `invalid_json`, `body_too_large` …
- 모든 API 응답: `Cache-Control: no-store` · `X-Robots-Tag: noindex, nofollow` · `X-Content-Type-Options: nosniff` · `Referrer-Policy: no-referrer`.
- 정적 응답: CSP(`default-src 'self'; script-src 'self'; ... connect-src 'self' https://openrouter.ai; frame-ancestors 'none'`) + `X-Frame-Options: DENY` + `X-Robots-Tag: noindex`.

### 공용 코어(`lens-core.js`)

프로토타입의 `FactLock.analyze()`를 그대로 이식해 **브라우저 · Worker · Node 테스트**가 같은 검사기를 쓴다.

- `FactLock.analyze(text, cartridge, fact)` → `{ status:'ok'|'warn'|'bad', numericPassed/numericTotal, tokenPassed/tokenTotal, condPassed/condTotal, uncPassed/uncTotal, unregistered[], banned[], claims[] … }`
- `validateFactSchema(fact)` → `{ ok, errors[] }`
- `buildHeuristicFact(text, meta)` · `renderLocalLens(fact, cartridge)` → 붙여넣기 체험용 (규칙 기반, AI 아님)
- 프로토타입 결과 재현: 4개 렌즈 모두 `팩트 6/6 · 숫자·단위 11/11 · 조건 6/6 · 불확실성 4/4` (테스트로 고정)

---

## 4. 보안 · 저작권 안전선 (코드 + 테스트)

| 위협 | 구현 | 테스트 |
|---|---|---|
| SSRF — 내부망 접근 | `http/https`만 · `user:pass@` 금지 · 포트 80/443만 · 사설/루프백/링크로컬/메타데이터 CIDR(IPv4·IPv6, `::ffff:`·NAT64 포함) 차단 · 호스트명은 DoH로 A/AAAA를 미리 풀어 전부 공인 IP인지 확인 | 30+ URL 거부 케이스, DNS가 사설 IP 반환 시 요청 전 차단 |
| 리다이렉트 우회 | `redirect:'manual'`로 직접 추적 **최대 3회**, 매 홉 `validateUrl`·IP 재검증, 최종 origin의 robots.txt도 재확인 | 4회째 `too_many_redirects`, 내부망 리다이렉트·사설 IP 리다이렉트 `ssrf_blocked` |
| 대용량·오응답 폭탄 | 타임아웃 8초(`AbortController`), 응답 2 MB 스트림 상한(초과 시 reader 취소), `text/html`만, 본문 12,000자 상한 | `too_large`, `timeout`, `not_html`, `upstream_blocked` |
| 로봇 정책 | `robots.txt`(RFC 9309: UA 지정 그룹 우선, 최장 일치, `*`·`$`), `X-Robots-Tag`·`meta robots`의 `noai`/`noindex`/`none` 거부, 5xx·조회 불가는 보수적 거부, 옵트아웃 도메인 블록리스트(env + KV `blocked:<host>`) | robots 6케이스, meta/X-Robots-Tag noai, blocked_domain |
| 원문 재배포 금지 | Worker가 추출 원문 텍스트를 **요청 메모리에서만** 소비 후 폐기. API 응답·KV 캐시·화면에 원문 전문 없음(메타 + 140자 excerpt만). fact `quote`는 접힌 "근거 인용 보기"에만 | 응답·KV 캐시에 뒷문단 원문 부재 검증 |
| 프롬프트 인젝션 | 본문을 `<article_data>` 데이터 블록으로만 전달, 본문 내 닫기 태그 무력화, "지시문 실행 금지" 시스템 규칙. fact 결과는 서버 결정적 검증(원문 실재 토큰·인용만) + 렌더는 Fact-Lock + 금지어 | 닫기 태그 무력화, 환각 토큰·미검증 불확실성 claim drop |
| 출력 XSS | 자체 markdown-lite 렌더러가 모든 텍스트 escape 후에만 마크업 부여(원시 HTML 금지) · CSP · `externally` 로드 0 | `escapeHtml`, CSP 헤더 |
| 프록시 오용 | `/api/*` Origin 허용목록(`ALLOWED_ORIGINS`) + localhost만 허용, preflight, `application/json`만, 본문 크기 상한, IP별 분당 6회, 전역 일일 Neurons 예산 | forbidden_origin, rate_limited, budget_exhausted, 415/413 |
| 키·로그 | BYO 키는 localStorage에만 보관, 요청 1회성 헤더 전달, 서버 저장·로그·에코 없음 | BYO 응답·KV에 키 부재 검증 |

---

## 5. AI 호출 (하이브리드)

1. **무료 기본 경로 — Cloudflare Workers AI**: `env.AI.run(env.AI_MODEL, ...)`, 기본 모델 `@cf/openai/gpt-oss-20b`(중형, `wrangler.toml` vars로 교체 가능). 호출 전 KV 일일 예산 카운터(`budget:YYYY-MM-DD`, 기본 8,000 Neurons 상한·호출당 45 추정)를 확인하고, 소진 시 `429 budget_exhausted` + BYO 키/09:00(KST) 안내.
2. **BYO API Key — OpenRouter**: UI `🔑 내 OpenRouter 키로 상위 모델 쓰기`에 키(·모델)를 입력 → localStorage 저장 → 요청 헤더 `X-OpenRouter-Key`로 **1회성 중계**(서버 저장·로그 X). 키가 있으면 예산과 무관하게 OpenRouter 사용, 모델은 body `model`(예: `google/gemini-2.5-flash`) 또는 `OPENROUTER_MODEL`.
3. 키 미입력 시에도 데모(내장 샘플)/무료 경로로 동작한다.

> 참고: Workers AI Free 10,000 Neurons/일은 매일 00:00 UTC(09:00 KST) 초기화. 모델·프롬프트에 따라 호출당 Neurons가 다르므로 `NEURONS_PER_CALL`·`DAILY_NEURON_BUDGET`은 배포 후 대시보드 실측으로 조정한다.

---

## 6. 배포 준비 — 1차는 `workers.dev` / `pages.dev`, 커스텀 도메인은 보류

> **배포 정책 (2026-12-29 Muse 의견 반영)**: 1차 테스트 배포는 **`workers.dev` 또는 `pages.dev`** 기준으로 한다.
> 커스텀 도메인 **`reader.aicelllab.com` 연결은 2027-01-05 AdSense 재확인 이후로 보류**한다 — AdSense 검토 중인 본 사이트(`aicelllab.com` 계열)와 묶이면 심사 변수만 늘어난다.
> `wrangler.toml`에는 `routes`·`custom_domain`을 넣지 않았고, **실제 배포·GitHub 레포 생성은 사용자 최종 확인 후** 진행한다(아직 안 함).

준비물: **Cloudflare 계정(무료)** 하나. 서버 시크릿/API 키는 필요 없다(Workers AI는 `[ai]` 바인딩, BYO 키는 사용자 브라우저에만).

### 6-A. 기본안: Worker + Static Assets 한 번에 배포 (`*.workers.dev`)

1. **KV 네임스페이스 만들기 & 설정 채우기**
   ```bash
   npx wrangler login
   npx wrangler kv namespace create CACHE      # 출력된 id 를 wrangler.toml 에
   ```
   - `wrangler.toml`: `[[kv_namespaces]]`의 `id`/`preview_id`를 발급값으로 교체
   - `ALLOWED_ORIGINS`: 같은 오리진은 자동 허용이라 비워 둬도 된다. localhost/127.0.0.1은 `ALLOW_LOCAL_ORIGINS`로 허용
   - (선택) `AI_MODEL`을 실측 품질에 맞춰 교체, `RATE_LIMIT_PER_MIN`·`DAILY_NEURON_BUDGET` 조정
2. **Worker + 정적 자산 한 번에 배포**
   ```bash
   npx wrangler deploy
   # → https://url-lens-reader.<account-subdomain>.workers.dev
   ```
   - `workers_dev = true`(기본)라 `wrangler deploy`만으로 `workers.dev` 테스트 주소가 생긴다. `[assets]` 설정으로 `public/`(정적 프론트엔드)이 Worker와 함께 서빙된다(정적 자산 무료·무제한).
3. **배포 후 확인(실제 Cloudflare 런타임 검증 단계)**
   - `GET https://url-lens-reader.<account-subdomain>.workers.dev/api/health` → `{ ok:true, ai:{ workersAi:true, model } }`
   - `https://url-lens-reader.<account-subdomain>.workers.dev/?sample=issue40` → 샘플 렌더링·Fact-Lock 6/6 확인
   - 실제 URL 1~2개로 `렌즈로 읽기` → 결과 → 렌즈 전환 → 복사/.md 확인 (HTMLRewriter 추출·robots/DoH·Workers AI 실호출 확인)
   - BYO 키 1회로 OpenRouter 실호출 확인 → 키가 응답·KV에 없는지 확인

### 6-B. 대안: 정적은 Cloudflare Pages(`*.pages.dev`) + same-origin `/api` 프록시

Pages 정적 사이트는 `/api/*`를 서버로 보내지 못하므로, `pages.dev`에서 쓰려면 **same-origin `/api/*` → Worker(`workers.dev`) 프록시**가 필요하다(CSP `connect-src 'self'` 유지).

1. 정적 배포:
   ```bash
   npx wrangler pages deploy public --project-name url-lens-reader
   # → https://url-lens-reader.pages.dev
   ```
2. Pages Functions 프록시 예시 — `functions/api/[[path]].js` (저장소에는 아직 추가하지 않은 안내용 예시):
   ```js
   // pages.dev same-origin /api/* → Worker(workers.dev) 프록시
   const WORKER_ORIGIN = 'https://url-lens-reader.<account-subdomain>.workers.dev';
   export async function onRequest(context) {
     const url = new URL(context.request.url);
     const target = WORKER_ORIGIN + url.pathname + url.search;
     const headers = new Headers(context.request.headers);
     headers.set('origin', url.origin); // Worker CORS: ALLOWED_ORIGINS에 pages.dev 오리진 등록
     const init = { method: context.request.method, headers };
     if (context.request.method !== 'GET' && context.request.method !== 'HEAD') init.body = context.request.body;
     return fetch(new Request(target, init));
   }
   ```
   - `wrangler.toml`의 `ALLOWED_ORIGINS`에 Pages 오리진을 추가: `ALLOWED_ORIGINS = "https://url-lens-reader.pages.dev"`
   - Worker는 `wrangler deploy`로 먼저 띄워 둔다(6-A의 KV·`[ai]` 설정 그대로).

### 6-C. 보류 항목 · 배포 후 필수 검증

- **커스텀 도메인 `reader.aicelllab.com` 연결: 보류** — 2027-01-05 AdSense 재확인 이후에 붙인다. 그 전까지 `wrangler.toml`에 route/custom_domain을 넣지 않고, UI·문서의 링크는 `workers.dev`/`pages.dev` 기준으로만 안내한다.
- 배포 후 첫 E2E에서 확인할 것(현재 미검증): ① 실제 `HTMLRewriter` 본문 추출 품질 ② 실제 Workers AI 모델·Neurons 실측(`NEURONS_PER_CALL` 보정) ③ OpenRouter BYO 실호출·키 비저장 ④ DoH 실해석·robots.txt/`noai` 실동작 ⑤ KV 쓰기 한도·캐시 hit.
- `/api/health`의 `{ ok:true }`는 배포 확인의 시작일 뿐 — 위 5개가 실측되기 전까지 README·UI의 "실제 Cloudflare 런타임 미검증" 표기를 유지한다.

### 배포 시 필요한 최소 작업 요약
- Cloudflare 계정 로그인(무료 플랜) + **KV 네임스페이스 1개 생성**(`CACHE`) + `wrangler.toml`의 `id` 기입 → `npx wrangler deploy` → `https://url-lens-reader.<account-subdomain>.workers.dev`
- 시크릿 등록 없음 (Workers AI는 계정 바인딩 `[ai]`, BYO 키는 서버 시크릿이 아님)
- 실제 Cloudflare 배포는 보안 리뷰·승인 후 (`jjoljjol/lens-reader`를 wrangler로 배포)
- 커스텀 도메인 연결은 **2027-01-05 AdSense 재확인 이후**로 보류


---

## 7. 비용·한도 감각 (2026-12 기준, Free)

| 항목 | Free | 비고 |
|---|---|---|
| Workers 요청 | 100,000/일 | 정적 자산은 별도 무료 |
| Workers CPU | 호출당 10ms | 본문 추출은 HTMLRewriter(네이티브 스트리밍)로 CPU 절약 |
| Workers AI | 10,000 Neurons/일 | UI가 `DAILY_NEURON_BUDGET=8000`에서 무료 경로를 닫고 BYO 안내 |
| KV | 읽기 10만/일 · **쓰기 1,000/일** · 1GB | 요청당 대략 캐시·예산·레이트리밋으로 쓰기 몇 회 → 실질 일 ~150~200 요청 선이 MVP 상한. 트래픽이 늘면 캐시는 Cache API, 레이트리밋은 Cloudflare Rate Limiting 규칙으로 이관(v1.1) |

- 캐시: `/api/fact` → `fact:{sha256(url)}`(TTL 24h, fact+메타만 저장) · `/api/render` → `render:{sha256(lens|fact)}`(TTL 24h)
- 렌즈는 선택한 것부터 1개씩 렌더한다(초기 Neurons 절약, BYO는 동일 흐름에서 무료 한도 무관).

---

## 8. 알려진 한계 · 다음(v1.1+)

- Fact-Lock은 **표면 검증**만 한다 — 숫자·단위·조건·불확실성 표지 1:1 대조 + 미출처 숫자·금지어 검출까지. 의미 반전(상승↔감소)·인과/비유의 의미 왜곡은 잡지 못함 → NLI 함의 대조(v1.1). 이 범위는 배지 아래 `#lockScope`와 `FactLock.VERIFICATION_SCOPE`로 상시 표시한다(리뿌 의견).
- 학술 근거 수준(측정 vs 해석)은 카트리지 규칙(`hedging`)과 프롬프트 지시로 유도하지만, Fact-Lock이 문장의 태도(단정/추정)를 자동 판정하지는 않는다 — 사람 확인·NLI 과제.
- `HTMLRewriter` 추출은 `<p>/<h1~4>/<li>/<pre>/<figcaption>` 블록 기반 → JS 렌더링(SPA)·페이월·로그인 페이지는 `unreadable_content`로 정직하게 실패한다. 품질이 부족하면 Workers Paid($5/월, CPU 30초)에서 Readability 보강.
- `url` 기반 캐시는 본문 변경을 감지하지 않는다(URL 해시, 24h TTL). v1.1에서 본문 해시 키로 전환 검토.
- 붙여넣기 모드·`dev-server`의 AI는 **규칙 기반(휴리스틱)**이며 LLM 품질이 아니다 — 실제 AI는 Workers AI/OpenRouter 경로에서만.
- Workers Free 10ms CPU 안에 들어가도록 추출은 스트리밍으로 구현했으나, 실제 사이트 5개 E2E는 **배포 후** 실측이 필요하다(로컬은 모의 fetch 검증).
- `noai`/`noindex` 메타·`X-Robots-Tag`·robots.txt 5xx는 모두 보수적으로 거부한다.
- 옵트아웃/삭제 요청 창구: `BLOCKED_DOMAINS` 환경변수 또는 KV `blocked:<hostname>` 추가 즉시 차단(셀프서비스 페이지는 v1.1).

---

## 9. 테스트 요약 (2026-12-29 로컬·모의 환경 실행)

```
npm test                        → # tests 66 · # pass 66 · # fail 0        [로컬·모의: Mock fetch/KV/AI]
python3 scripts/screenshot.py   → RESULT: PASS (console_errors=0, page_errors=0) [로컬·모의: dev-server 목 AI]
  desktop 1440×960 · mobile 390×844 (가로 넘침 0)
  팩트 6/6 · 숫자·단위 11/11 · 조건 6/6 · 불확실성 4/4
  검증 범위(#lockScope) · 압축 기준(#articleCompress) · AI 재작성 고지(#aiRewriteNote/#origLink) · 검증 환경 배지(#envFlag) 확인
  렌즈 전환(worker) · 클레임 점프 · friendly 비유 1개 표시(.analogy/.analogy-tag) · .md 내려받기
  붙여넣기 3 claims → 팩트 3/3 · 로컬 규칙 렌더 · 렌즈 전환
  오프라인 모드(API 없음) · AI 모드 UI 흐름(route 주입 · budget_exhausted → BYO 패널 포커스)
  콘솔 에러 0 · page error 0 (의도한 429 응답의 리소스 로그만 제외)
스크린샷 v2: screenshots/url_reader_desktop_v2.png · url_reader_mobile_v2.png
             (+ url_reader_landing_desktop_v2.png · url_reader_landing_mobile_v2.png · url_reader_paste_mobile_v2.png)
실제 Cloudflare 런타임: 미검증 (배포 후 6-C 체크리스트로 실측)
```
