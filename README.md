# AIorSI · 혜안 (WiseyE) — URL Lens Reader (v0.3)

> **혜안 · WiseyE**는 **URL Lens Reader**의 새 브랜드다 — `Wise`(지혜)와 `eyE`(눈, Eye를 뒤집은 철자)가 가운데 `se`를 공유해 두 단어가 하나로 겹쳐 보이는 워드마크(`Wi` 레드 · `se` 바이올렛 · `yE` 블루).
>
> URL 하나를 붙여 넣으면 **원문을 재배포하지 않고**, 원문의 수치·단위·조건·불확실성을 `fact.json`으로 **잠근** 뒤,
> 고른 말투(연구원 / 3줄 / 쉬운 해설 / 내 말투)로 다시 쓴 글과 **Fact-Lock 배지**를 돌려주는 무가입 PWA 리더.

- 설계 메모: 프로토타입 작업 폴더의 `url-reader-mvp-plan.md` (저장소 밖 — 미포함)
- 공용 데이터 계약: `fact.json` · `cartridges.json` · `renderings.json` — 테스트용 스냅샷을 `tests/fixtures/`에 포함 (프로토타입과 동일)
- 아키텍처: **정적 프론트엔드(`public/`, Cloudflare Static Assets) + Cloudflare Worker(API)** — 같은 Worker 한 번의 배포로 서빙
- 브랜드: `AIorSI` (실명 노출 0) · 제품 브랜드 `혜안 · WiseyE` (영문 표기 `WiseyE`, 기술 부제 `URL Lens Reader`) · 광고/추적 스크립트 0 · 외부 폰트/CDN 0
- 상태: **로컬·모의 환경 검증 완료 / 실제 Cloudflare 런타임은 배포 후 검증 필요**. GitHub 공개 레포 `jjoljjol/lens-reader` · 2026-12-30 PR #1(보안 리뷰 반영) `main`에 squash 머지(`9ba1ac3`) · **v0.3 PWA·UX 고도화 PR #2(재리뷰 반영 완료, 1.3절)** · Cloudflare 실제 배포는 승인 후 진행
- 배포 기준: **1차 테스트 배포는 `workers.dev` / `pages.dev`** · 커스텀 도메인 `reader.aicelllab.com` 연결은 **2027-01-05 AdSense 재확인 이후로 보류**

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
npm test                       # Node 단위·통합 테스트 110개 (기존 84 + v0.3 PWA·UX 회귀 및 재리뷰 반영 23 + 배포 준비 회귀 3; Mock fetch/KV/AI) — 로컬·모의 환경
python3 scripts/screenshot.py  # Playwright Chromium E2E + 스크린샷 (desktop 1440×960 · mobile 390×844) — dev-server 목 AI
```

- **단위 테스트** (`tests/`): SSRF 차단 30+ 케이스, 리다이렉트 4회 차단·사설 IP 재검증, 2MB/타임아웃/noai/robots, HTML escape, Fact-Lock 숫자 훼손·금지어·불확실성 표지, 프로토타입 6/6·11/11·6/6·4/4 재현, Worker 엔드포인트 통합(모의), 리뷰 의견 반영 메타(헤지·3줄 행동·비유 표시·압축 기준), 검증 범위 상수, 배포 기준(커스텀 도메인 보류) 정적 검사 등.
- **E2E 검증 결과** (`scripts/screenshot.py`, 콘솔 에러 0): 샘플 로드 → `팩트 6/6 일치 · 숫자·단위 11/11 · 조건 6/6 · 불확실성 4/4` → 검증 범위·압축 기준·AI 재작성 고지·원문 링크·검증 환경 배지 확인 → 렌즈 전환(worker) → 클레임 점프 펄스 → friendly 비유 1개 표시 확인 → `.md` 내려받기 → 모바일 390px 가로 넘침 0 → 붙여넣기(3 claims, `팩트 3/3`) → 로컬 렌즈 전환 → **오프라인 모드**(정적만 서빙: 샘플 동작 + URL 입력 시 `offline` 안내 + 붙여넣기 진입) → **AI 모드 UI 흐름**(`/api/fact`·`/api/render` 응답을 route로 주입: Workers AI 배지·렌즈 전환 재렌더·`budget_exhausted` 오류 → BYO 키 패널 포커스 · **내 말투 BYO 없음 → `custom_requires_byo` 안내 + 키 입력란 포커스 + 서버 호출 0** · **공유 시트 `?text=` → `#shareNote` 공유 로그 안내 표시**). `file://`로 `public/index.html` 직접 열어도 내장 샘플이 동작하고 콘솔 에러 0.
- **스크린샷(v2)**: `python3 scripts/screenshot.py` → `screenshots/url_reader_desktop_v2.png` · `url_reader_mobile_v2.png` (보너스: `url_reader_landing_desktop_v2.png` · `url_reader_landing_mobile_v2.png` · `url_reader_paste_mobile_v2.png`). 저장소에는 미포함(`.gitignore`).
- **검증 환경 구분**: 위 테스트·E2E는 모두 **로컬·모의 환경**(Mock fetch/KV/AI, dev-server 목 AI) 근거다. **실제 Cloudflare 런타임**(HTMLRewriter 추출, 실제 Workers AI/OpenRouter 호출, DoH, KV)은 **아직 미검증**이며 배포 후 첫 E2E로 실측한다. UI에는 결과 플래그(`🧪 로컬·모의 검증 · CF 실런타임 미검증`)·푸터 `#verifyStatus`·결과 노트로, README에는 이 절과 6·9절로 분리 표기한다. 단, `/api/health`가 **실서버 Workers AI**(`ai.workersAi=true`이고 모델이 로컬 목 `mock-heuristic · dev-server`가 아님)를 반환하면 결과 플래그를 `☁ 실서버 연결됨 · Workers AI`, 상단 상태를 `실서버 연결됨`, 푸터를 `실서버 연결됨 · Workers AI` 실응답 기준으로 바꿔 표시한다.

---

## 1.1 검토 피드백 반영 (2026-12-29)

2026-12-29 내부 리뷰에서 나온 검토 피드백을 코드·문서·샘플에 반영했다(의견 → 변경).

| 구분 | 의견(요지) | 반영 내역 |
|---|---|---|
| **연구원 렌즈** | 결론 먼저·근거·수치·한계, 해석 문장의 `~로 보인다` vs `~이다` 구분 | `cartridges.json` researcher `ending`/`rhythm`/`structure`/`hedging` 추가, 금지어 확대(`확실히`·`틀림없이`·`분명히`), 샘플 원고도 해석 문장을 `~로 보인다`로 수정. AI 프롬프트 `EPISTEMIC LEVEL` 규칙 추가 |
| **직장인 렌즈** | 결론 3줄 안에 "그래서 뭘 해야 하나" 한 줄 | `worker.rules.structure`/`action_line` 추가, 샘플 3번 줄에 행동 문장(`…그래서 지금은 GPU를 바꾸기 전에, 일을 배치로 몰아 넣는 통로부터 만드세요.`) 반영, 로컬 규칙 렌더러도 3줄 마지막에 행동 한 줄 부착. 프롬프트 `COMPRESSION`에 action_line 준수 명시 |
| **일반 렌즈** | 비유 하나, 비유 문장은 별도 표시 | `friendly.rules.analogy`/`rhythm` 추가(비유 1개·`〔비유〕` 표시), 샘플 원고를 비유 1개로 정리하고 `〔비유〕` 문단으로 표시. UI는 `〔비유〕` 문단을 앰버 카드+태그로 렌더하고 Fact-Lock 카드에 비유 개수 표시. 프롬프트 `ANALOGY` 규칙 추가 |
| **공통** | 렌즈를 바꿔도 원문으로 돌아가는 길·"AI가 바꾼 글" 표시가 한눈에 | 글 상단 `#aiRewriteNote`("AI 재작성" 배지 + 카트리지 말투 고지 + `원문으로 돌아가기 ↗` 링크 `#origLink`) 상시 표시. 원문 스트립의 `원문 읽기 ↗`도 유지 |
| **홍보·데모(제안)** | "같은 글, 네 가지 얼굴" 15초 토글 · "AI가 바꿔도 숫자는 안 바뀐다" | 코드 변경 없음 — 다음 홍보·데모 소재 제안으로 기록(아직 미실행) |
| **Fact-Lock** | Fact-Lock 배지가 "전부 맞다"로 읽히면 안 됨 — 배지 옆 검증 범위 한 줄 | `lens-core.js`에 `VERIFICATION_SCOPE`(checked/notChecked/summary) 추가, Fact-Lock 카드 배지 아래 `#lockScope` 한 줄: "검증 범위 수치·단위·조건·불확실성 표지 1:1 대조 + 미출처 숫자·금지어 검출까지 — 의미 반전(상승↔감소)·인과 왜곡은 미포함(v1.1 NLI)". `analysis.verificationScope`로 API에도 포함 |
| **Fact-Lock** | 렌즈마다 "무엇을 줄였는지"(압축/생략 기준) 표시 | 카트리지 4종에 `compression.drops` / `compression.keeps` 추가, 글 상단 `#articleCompress`("이 렌즈가 줄인 것 · 생략·압축 / 남긴 것") 표시. 프롬프트 `COMPRESSION` 규칙·cartSpec에 포함 |
| **검증 상태** | 로컬/모의 검증과 배포(Cloudflare) 런타임 검증 상태 분리 | UI: 결과 플래그 `#envFlag`, 푸터 `#verifyStatus`, 결과 노트 문구. README: 상단 상태·1절 검증 환경 구분·6절 배포 후 검증 체크리스트·9절 테스트 요약 분리 |
| **배포** | `reader.aicelllab.com`은 2027-01-05 AdSense 재확인 전까지 연결 보류, Workers AI/BYO 설계 타당 | `wrangler.toml` 상단 주석(커스텀 도메인·routes 없음, workers.dev/pages.dev 기준), README 6절에 보류 명시·same-origin `/api` Pages Function 프록시 안내 추가. 실제 배포·레포 생성은 하지 않음 |

**미반영/보류**: 보안 리뷰는 1.2절에서 반영했다(NLI 의미 반전 검출은 v1.1 과제로 남김). 홍보·데모 아이디어는 콘텐츠 제작 단계에서 다룰 제안으로만 기록.

---

## 1.2 보안 리뷰 반영 (2026-12-29)

보안 리뷰(높음 1 · 중간 4 · 낮음 4 · 구조 의견)를 반영해 새 브랜치 + PR로 올렸다. `main` 직접 머지·Cloudflare 배포·커스텀 도메인 연결은 하지 않았다.

| 우선순위 | 리뷰 지적 | 반영 내역 |
|---|---|---|
| ① BYO 키 저장 · CSP | 키가 `localStorage`에 영구 저장되고 문서의 “메모리 전용” 설명이 구현과 달랐다. 정적 CSP `connect-src`에 브라우저가 직접 호출하지 않는 `https://openrouter.ai`가 있었다 | 기본을 **페이지 세션 메모리**(창을 닫거나 새로고침하면 삭제)로 바꾸고, `public/byo-store.js`로 보관 정책을 분리. **“이 기기에 기억하기” 체크박스(기본 unchecked)** 를 켜고 저장한 경우에만 `localStorage(urlLens.byo)`에 보관. 이전 버전이 `localStorage(urlLens.byoKey/urlLens.byoModel)`에 남긴 키는 메모리로 옮기고 저장소에서 즉시 삭제. UI·README 문구를 구현과 일치시킴. `public/index.html` meta CSP와 Worker 정적 응답 CSP 모두 `connect-src 'self'`만 남김 |
| ② `readJsonBody` 스트림 상한 | `Content-Length`가 없으면 `request.arrayBuffer()`로 전량 받은 뒤 검사했다 | `Content-Length` 유무와 무관하게 `request.body.getReader()` 스트림으로 `maxBytes`까지만 읽고, 초과 순간 `reader.cancel()` 후 413 `body_too_large` 반환. 스트림이 없는 환경만 폴백 검사 |
| ③ 레이트리밋 · 예산 원자화/쓰기 한도 | KV `get→put` 비원자적, 무료 KV 쓰기 1,000/일 소진 위험, 실패를 `catch`로 삼켜 제한이 조용히 꺼짐 | 레이트리밋 카운터·fact/render 24h 캐시를 **Cache API(`caches.default`)** 우선으로 옮겨 KV 쓰기를 일일 예산 카운터(Workers AI 호출당 1회)만 남김(Cache API가 없는 로컬·모의에서는 KV 폴백). 같은 isolate 안의 동시 요청은 `withCounterLock`으로 `get→check→put` 직렬화. 읽기/쓰기 실패 시 503 `rate_limit_unavailable` · `budget_unavailable`로 **fail-closed** + `console.error` 로그(키·IP·원문 미포함). 교차 isolate 비원자성·Cache API 콜로 단위 한계와 **Durable Object 전환 경로**를 4-B·7절에 명시 |
| ④ DNS rebinding 한계 · `quoteExistsInSource` | DoH 확인 후 `fetch()`가 호스트명을 다시 해석하는 TOCTOU 한계가 문서화되지 않았다. 80자 초과 인용은 앞 80자만, `...` 인용은 20자 조각 하나만 맞아도 통과했다. `statement` 숫자 검사가 단위 없는 정수를 놓쳤다 | `worker/src/security.js` 주석과 4-A·8절에 **TOCTOU 한계(Workers 플랫폼 egress 차단 의존, 실런타임 미검증)** 를 솔직히 명시. `quoteExistsInSource`는 **전체 인용 일치 또는 모든 `...` 조각(각 8자 이상)이 순서대로 일치**할 때만 통과. `findStatementNumbers`는 소수·쉼표·**단위 없는 정수**까지 검사(단어·코드 속 숫자 `3D`·`COVID-19`·`RNA-seq2`는 제외) |
| ⑤ CI · 낮음 항목 | `.github/workflows` 없음(gitleaks · semgrep · osv · npm test). `/api/extract`가 Origin 헤더 없는 요청에도 열림. `ALLOW_LOCAL_ORIGINS="true"`가 운영 기본값. IPv6 6to4/Teredo 내장 IPv4 미검사 | CI 워크플로(**npm test · gitleaks-action v2 · semgrep 로컬 규칙 `.github/semgrep.yml` · osv-scanner**)를 `.github/ci-workflow.yml` 템플릿으로 추가 + `.gitleaks.toml`. ※ GitHub App 연결에 workflows 권한이 없어 `.github/workflows/ci.yml`로 직접 푸시하지 못했다 — 이 파일을 `.github/workflows/ci.yml`로 복사해 커밋하면 CI가 활성화된다(내용 동일). **POST API는 Origin 헤더 필수**(없으면 403 `forbidden_origin`, `/api/extract` 포함). `ALLOW_LOCAL_ORIGINS` 운영 기본값 `"false"`(`wrangler.toml`·코드 기본값). `isPrivateIPv6`에 **6to4(`2002::/16`) · Teredo(`2001:0000::/32`)** 내장 IPv4(클라이언트는 XOR 0xffff) 검사 추가 |

- **구조 의견(`shared/` 분리, named export)**: 이번 PR에서는 보류했다 — `public/lens-core.js`는 브라우저 `<script>` 전역 + Worker·Node import를 함께 쓰는 UMD라 이동 시 정적 자산 경로·CSP·테스트 로더를 한꺼번에 바꾸는 큰 diff가 된다. 안전하고 리뷰하기 쉬운 diff를 우선해 기존 경로를 유지했고, v1.1에서 `shared/` + named export 전환을 검토한다(8절).
- **검증 범위**: 모든 테스트는 로컬·모의 환경(Mock fetch/KV/Cache API/AI) 근거다. **실제 Cloudflare 런타임**(Cache API 동작, Workers fetch의 사설 IP 차단, HTMLRewriter, Workers AI/OpenRouter 실호출)은 배포 후 6-C 체크리스트로 실측한다.
- **신규 회귀 테스트**: `tests/security-review.test.mjs` 18개 — CSP · BYO 저장 정책(메모리 기본/체크 시 저장/구버전 마이그레이션/UI 문구) · 스트림 상한·cancel · Origin 필수·`ALLOW_LOCAL_ORIGINS` 기본값 · 동시 요청 직렬화 · KV 실패 fail-closed · Cache API 사용 시 KV 쓰기 0(예산 제외) · 6to4/Teredo · quote 엄격화 · statement 정수 검사 · 문서화 · CI.

---

## 1.3 v0.3 PWA · 읽기 경험 고도화 (2026-12-30)

PR #1(보안 리뷰 반영)을 `main`에 squash 머지한 뒤 새 브랜치 `feat/pwa-ux-powerups` 위에 올린 고도화다. **새 외부 의존성은 없다**(`npm install` 불필요).

| 기능 | 내용 |
|---|---|
| **PWA 완비 + Android 공유 시트** | `public/manifest.webmanifest`(이름 `혜안 · WiseyE (URL Lens Reader)` · short_name `WiseyE` · `display: standalone` · 192/512/maskable 아이콘 · `share_target` GET `?url=&text=&title=`) + `public/sw.js`(같은 출처 SHELL 정적 자산만 **stale-while-revalidate**: 캐시 즉시 응답 + 백그라운드 네트워크 재검증 `cache.put`; `/api/*`·POST·교차 출처·목록 밖 경로는 가로채지도 캐시하지도 않음, 버전업 시 옛 `lens-reader-*` 캐시 삭제) + `public/share-core.js`(`text` 안에 섞인 URL도 추출). **Android 공유 시트 사용법**: Chrome에서 글을 열고 공유 → Lens Reader 선택 → URL이면 입력칸에 채워지고 온라인이면 바로 추출, 텍스트면 붙여넣기 칸에 채워져 120자 이상일 때 바로 분석한다. 설치 버튼은 `beforeinstallprompt`가 있을 때만 상단에 보인다. 서비스 워커는 https(`workers.dev`/`pages.dev`) 또는 localhost에서만 등록한다. **⚠️ 공유 시트 GET 쿼리 투명화**: `share_target`은 `GET /?url=&text=&title=` 방식(Android 일부 앱이 URL을 `text`에 담아 보내는 호환성 때문에 유지)이라 공유된 URL·텍스트가 요청 URL에 실려 **호스팅 엣지·액세스 로그에 남을 수 있다**. 직접 입력창에 붙여넣은 텍스트는 원격 AI를 호출하지 않으면 서버로 보내지 않으며, 민감한 비공개 텍스트는 공유 시트 대신 직접 붙여넣기를 권장한다(푸터·`#shareNote` 안내). |
| **원문 ↔ 렌즈 나란히 비교** | `⇆ 원문 ↔ 렌즈 나란히 비교`(단축키 `D`). 데스크톱은 **원문 근거**(원문에서 그대로 복사한 짧은 인용 + 잠긴 수치)와 렌즈 본문을 나란히, 모바일은 `렌즈 / 원문 근거` 탭 전환. 렌즈 본문의 파란 팩트 토큰을 누르면 해당 근거 카드로, 근거 카드의 “렌즈에서 이 토큰 보기 →”를 누르면 본문의 그 토큰으로 스크롤·강조한다. **원문 전체는 여전히 브라우저로 오지 않는다** — `fact.json`의 인용만 보여 준다. |
| **내 말투 카트리지 편집기 (로컬 전용)** | 이름·이모지·대상 독자·어조·한 줄 요약 길이(20~120자)·비유 허용·금지어를 편집해 최대 5개까지 `localStorage(urlLens.customCarts)`에만 저장한다. BYO 키 정책(`urlLens.byo`)과 분리된 키다. 샘플/붙여넣기 모드에서는 사전 원고가 없어 규칙 기반 로컬 미리보기로 보여 주고(키 없이 무료), “AI 재작성”이 아니라 “로컬 규칙 렌더”로 표시한다. **원격 URL의 AI 렌더(`lens:'custom'`)는 OpenRouter BYO 키 전용**이다 — 전역 무료 Workers AI 예산을 보호하기 위해 BYO 키가 없으면 서버가 AI·예산·캐시를 건드리지 않고 `403 custom_requires_byo`를 반환한다. 서버 검사 순서는 ① BYO 키 유무(없으면 형식과 무관하게 403) → ② cartridge 형식 검증(키가 있으면 오류 시 `400 invalid_cartridge`)이며, 렌더 때는 선택한 규칙만 fact와 함께 **요청 1회성**으로 전달하고 저장·로그하지 않는다. UI는 키 없이 custom을 누르면 “내 말투 AI 렌더는 OpenRouter BYO 키 전용입니다” 안내와 함께 키 입력란을 열어 포커스한다. |
| **읽기 경험 파워업** | 단축키 `1`~`4` 렌즈 · `5` 내 말투 · `D` 비교 · `T` 테마 · `Esc` 패널 닫기(입력칸에 타자가 있을 때는 무시). `📤 공유용 복사`로 AI 재작성 여부·Fact-Lock 수치·검증 범위·원문 URL을 포함한 정직한 Markdown을 원클릭 복사. **최근 본 글**(메타데이터만: 제목·URL·렌즈·시각, 최대 12개, 전체 삭제 가능) — 원문 본문·렌즈 원고·fact는 저장하지 않는다. 다크/라이트 테마(기본은 `prefers-color-scheme` 따름, 선택은 이 브라우저에만, `prefers-reduced-motion` 존중). 상단 **무료 변환 한도** 슬롯: 무료 경로 응답 헤더 `X-Daily-Free-Remaining`(실수치) → 없으면 `/api/health`의 추정치 → 오프라인/샘플 모드에서는 안내 배지. |
| **로컬 저장 정책** | `localStorage`에 남는 것은 ① BYO 키(기본은 페이지 메모리, “이 기기에 기억하기” 체크 시만) ② 내 말투 카트리지(`urlLens.customCarts`) ③ 최근 본 글 메타데이터(`urlLens.history` — 제목·URL·렌즈·시각만) ④ 테마 선택(`urlLens.theme`)뿐이다. **원문 본문·렌즈 원고·fact.json은 어디에도 저장하지 않는다**. 서비스 워커의 `cache.put`은 같은 출처 SHELL 목록 자산의 백그라운드 재검증에만 쓰이고, `/api/*`·교차 출처·목록 밖 경로는 가로채지도 캐시하지 않는다(원문 미저장). 최근 본 글의 “전체 삭제”로 언제든 즉시 지울 수 있다. |
| **공개 레포 위생** | 커스텀 카트리지 이름·이모지 등 동적 값은 모두 `esc()`로 이스케이프한 뒤에만 `innerHTML`에 넣는다. 프롬프트의 `<cartridge>`/`<fact_json>` 데이터 블록은 `</`를 `‹/`로 중화해 사용자 입력으로 블록을 닫지 못한다. 내부 운영 정보 없음. |

### 1.4 재리뷰 반영 (2026-12-30)

v0.3 PR #2 재리뷰의 중간 2건 · 낮음 2건을 반영했다.

| 우선순위 | 지적 | 반영 내역 |
|---|---|---|
| 중간 ① 공유 시트 GET 쿼리 투명화 | `share_target`이 `GET /?url=&text=&title=`이라 공유된 URL·텍스트가 호스팅 엣지·액세스 로그에 먼저 도달할 수 있는데 “서버로 보내지 않는다”류 문구와 어긋날 수 있음 | Android 일부 앱이 URL을 `text`에 담아 보내는 호환성 때문에 `share_target`은 GET 유지. 푸터·`#shareNote`(공유 시트로 열릴 때 표시)·`app.js` 안내·README를 **“직접 입력창에 붙여넣은 텍스트는 원격 AI를 호출하지 않으면 서버로 보내지 않지만, 공유 시트로 전달되는 URL·텍스트는 요청 URL 특성상 호스팅 엣지·액세스 로그에 닿을 수 있음(민감한 비공개 텍스트는 직접 붙여넣기 권장)”**으로 정정 |
| 중간 ② `custom` 렌즈 무료 예산 보호 | `lens:'custom'`이 무료 Workers AI 예산을 소모할 수 있었다 | `POST /api/render`에서 `lens:'custom'`은 **BYO OpenRouter 키가 있을 때만** 허용. 검사 순서는 ① BYO 키 유무 → ② cartridge 형식 검증으로 고정해, BYO 키가 없으면 AI·예산·캐시를 건드리지 않고 `403 custom_requires_byo`(형식과 무관), 키가 있으면 형식 오류는 `400 invalid_cartridge`를 반환한다. 클라이언트는 원격 URL에서 BYO 키 없이 custom을 누르면 서버 호출 없이 “내 말투 AI 렌더는 OpenRouter BYO 키 전용입니다” 안내와 함께 BYO 키 입력란을 열어 포커스하고, URL 읽기 중 custom이 선택돼 있으면 기본 렌즈로 읽고 토스트로 알린다. 샘플·붙여넣기 로컬 규칙 미리보기는 키 없이 그대로 동작 |
| 낮음 ③ `sw.js` stale-while-revalidate | 셸 정적 자산이 cache-first라 배포 직후 구버전 자산이 남을 수 있었다 | SHELL 목록의 같은 출처 GET 자산만 **stale-while-revalidate**로 전환(캐시 즉시 응답 + `event.waitUntil` 백그라운드 fetch 재검증 후 200 응답만 `cache.put`, 캐시 미스는 네트워크 응답을 캐시에 채움). `/api/*`·POST·교차 출처·SHELL 목록 밖 경로는 이전과 동일하게 가로채지도 캐시하지도 않으며 `cache.put`은 SHELL 가드 뒤 분기에만 있다. `SW_VERSION`을 `v4-2026-12-30`으로 올려 옛 캐시는 activate에서 삭제 |
| 낮음 ④ `smoke-deploy.sh` Cache API 지속성 점검 | 배포 후 Cache API 레이트리밋 카운터가 요청 간 지속되는지 확인할 항목이 없었다 | `/api/health`에 `storage:{edgeCache,kv}`를 노출해 스모크가 `storage.edgeCache`를 PASS/WARN으로 보고, `--with-ratelimit-check` 옵션으로 형식 오류 `POST /api/extract`(400 `invalid_url`, AI·외부 fetch 없음)를 연속 전송해 `429 rate_limited`가 나오는지로 카운터 지속성(Cache API 우선 → KV 폴백)을 확인한다(PASS/WARN · 최대 10슬롯). 기본 스모크에 custom BYO 없음 `403 custom_requires_byo`를 추가하고 카트리지 누락 검사는 더미 BYO 헤더를 붙여 `400 invalid_cartridge`를 유지한다. 스크립트 끝에 `workers.dev` Cache API 지속성 확인 가이드(`storage.edgeCache`·`wrangler tail`·대시보드·KV 폴백 `rl:<ipHash>:<분>`)를 출력한다 |

---

## 2. 폴더 구조

```
lens-reader/
├── public/                    # 정적 프론트엔드 (Cloudflare Static Assets)
│   ├── index.html             # 1페이지 리더 (URL 입력 · 붙여넣기 · BYO 키 · 결과)
│   ├── styles.css             # 라이트 모던 반응형 (390px ~ 1440px)
│   ├── app.js                 # 상태 머신 · markdown-lite 렌더 · API 클라이언트 · 단축키 · 비교 모드 · PWA
│   ├── byo-store.js           # BYO 키 보관 정책(기본 페이지 메모리 · 명시적 체크 시에만 localStorage)
│   ├── lens-core.js           # 공용 코어: Fact-Lock 검사기 · fact 스키마 검증 · 붙여넣기 빌더/로컬 렌더
│   ├── cartridges.js          # 교체형 스타일 카트리지 4종 (researcher/worker/friendly/mine)
│   ├── custom-cart.js         # 내 말투 카트리지 빌더(localStorage 전용) — Worker가 같은 함수로 재검증
│   ├── history-store.js       # 최근 본 글 메타데이터 저장(제목·URL·렌즈·시각만 · 원문 본문 미저장)
│   ├── share-core.js          # Android 공유 시트 파라미터 해석 + 공유용 Markdown 생성
│   ├── manifest.webmanifest   # PWA 매니페스트 (standalone · 아이콘 · share_target GET)
│   ├── sw.js                  # 서비스 워커 — SHELL 정적 자산만 stale-while-revalidate (/api/*·교차 출처 미개입 · 원문 미저장)
│   ├── _headers               # pages.dev 정적 응답용 CSP·noindex 보안 헤더 (Worker는 withStaticHeaders로 동일 값 부여)
│   ├── icons/                 # 앱 아이콘 (SVG · 192 · 512 · maskable 512 · apple-touch 180)
│   └── samples.js             # 내장 샘플 (Issue #40 fact.json + 렌즈 원고 4편, 붙여넣기 예시)
├── worker/src/
│   ├── index.js               # 라우터: /api/health · /api/extract · /api/fact · /api/render + 정적 서빙 헤더
│   ├── security.js            # SSRF 가드 · DoH 해석 · 리다이렉트 · 한도 · robots/noai · HTMLRewriter/정규식 추출
│   └── ai.js                  # Workers AI + OpenRouter BYO · 프롬프트 · 서버 검증 · Fact-Lock 게이트(1회 재시도)
├── tests/                     # node --test 단위·통합 테스트 6종
│   ├── security-review.test.mjs  # 보안 리뷰 반영 회귀 18개
│   ├── pwa-ux.test.mjs        # v0.3 PWA(sw.js vm 실행)·공유 시트·내 말투·최근 본 글·비교·테마·무료 한도 헤더 회귀
│   └── fixtures/              # 프로토타입 데이터 계약 스냅샷 (fact.json · cartridges.json · renderings.json)
├── .github/
│   ├── ci-workflow.yml        # CI 워크플로 템플릿(npm test · gitleaks · semgrep · osv-scanner) — .github/workflows/ci.yml 로 이동 대기
│   └── semgrep.yml            # 저장소 전용 경량 Semgrep 규칙(레지스트리·메트릭 없음)
├── .gitleaks.toml             # 기본 gitleaks 규칙 + 테스트용 가짜 키 1건만 허용
├── functions/api/[[path]].js  # pages.dev 배포용 same-origin /api/* → Worker 프록시 (WORKER_ORIGIN 환경변수)
├── scripts/
│   ├── build-samples.mjs      # 프로토타입 JSON → public/cartridges.js · samples.js 생성
│   ├── make-icons.py          # public/icons/*.png 재생성 (Pillow)
│   ├── dev-server.mjs         # 의존성 0 로컬 서버 (정적 + Worker API, 목 AI)
│   ├── deploy-preflight.sh    # 배포 전 읽기 전용 점검 (wrangler.toml·플레이스홀더·정적 자산)
│   ├── smoke-deploy.sh        # 배포 후 실측 스모크 (헤더·health·manifest·sw.js·안전한 입력 검증)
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
| `GET /api/health` | — | `{ ok, version, ai:{workersAi, model, byoProvider}, storage:{edgeCache, kv}, limits }` |
| `POST /api/extract` | `{ url }` | `{ source:{url,host,title,site,byline,published,lang,charCount,readingMinutes,excerpt} }` — **본문 텍스트 없음** |
| `POST /api/fact` | `{ url }` + 선택 헤더 `X-OpenRouter-Key`, body `model` | `{ source, fact, meta:{cached, mode:'workers-ai'|'openrouter'|'cache', model, droppedCount} }` |
| `POST /api/render` | `{ fact, lens, cartridge? }` + 선택 헤더 `X-OpenRouter-Key` — `cartridge`는 `lens:'custom'`일 때만. **`lens:'custom'`은 BYO 키 필수**: 키가 없으면 AI·예산·캐시를 건드리지 않고 `403 custom_requires_byo`(BYO 체크 → cartridge 형식 검증 순서, 키가 있으면 오류 시 `400 invalid_cartridge`, 서버가 길이·허용 필드 재검증) | `{ rendering, analysis, lens, meta:{cached, mode, model, retried, gate:'ok'|'warn'|'bad', note, calls} }` · 무료 경로 응답 헤더 `X-Daily-Free-Remaining` · `X-Daily-Free-Limit`(남은 무료 변환 추정치, 캐시·BYO 응답에는 없음) |

- 오류 JSON: `{ error: "<code>", message: "<한국어 안내>" }` — `invalid_url`, `ssrf_blocked`, `blocked_protocol`, `blocked_port`, `blocked_url`, `forbidden_origin`, `rate_limited`, `rate_limit_unavailable`, `robots_disallowed`, `robots_unavailable`, `noai_meta`, `unreadable_content`, `upstream_blocked`, `upstream_http`, `timeout`, `too_large`, `too_many_redirects`, `not_html`, `blocked_domain`, `budget_exhausted`, `budget_unavailable`, `ai_unavailable`, `ai_error`, `invalid_key`, `custom_requires_byo`, `no_facts`, `invalid_lens`, `invalid_cartridge`, `invalid_fact`, `invalid_json`, `body_too_large` …
- **Origin 정책(2026-12-29 보안 리뷰 반영)**: POST `/api/extract` · `/api/fact` · `/api/render`는 **Origin 헤더가 있는 브라우저 요청만** 받는다(같은 오리진, `ALLOWED_ORIGINS`, 또는 `ALLOW_LOCAL_ORIGINS="true"`일 때의 localhost). Origin 없는 요청(curl 등)은 403 `forbidden_origin` — `/api/extract`가 외부 fetch 프록시로 열리지 않는다. `GET /api/health`만 Origin 없는 상태 확인을 허용한다.
- 모든 API 응답: `Cache-Control: no-store` · `X-Robots-Tag: noindex, nofollow` · `X-Content-Type-Options: nosniff` · `Referrer-Policy: no-referrer`.
- 정적 응답: CSP(`default-src 'self'; script-src 'self'; ... connect-src 'self'; frame-ancestors 'none'`) + `X-Frame-Options: DENY` + `X-Robots-Tag: noindex`. `index.html`의 meta CSP도 동일하게 `connect-src 'self'`만 허용한다(브라우저는 OpenRouter를 직접 호출하지 않고 Worker가 1회성 중계).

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
| SSRF — 내부망 접근 | `http/https`만 · `user:pass@` 금지 · 포트 80/443만 · 사설/루프백/링크로컬/메타데이터 CIDR(IPv4·IPv6, `::ffff:`·NAT64·**6to4 `2002::/16`·Teredo `2001:0000::/32`** 내장 IPv4 포함) 차단 · 호스트명은 DoH로 A/AAAA를 미리 풀어 전부 공인 IP인지 확인. **DNS rebinding TOCTOU 한계는 4-A절 참고** | 30+ URL 거부 케이스, DNS가 사설 IP 반환 시 요청 전 차단, 6to4/Teredo 내장 사설 IPv4 거부 |
| 리다이렉트 우회 | `redirect:'manual'`로 직접 추적 **최대 3회**, 매 홉 `validateUrl`·IP 재검증, 최종 origin의 robots.txt도 재확인 | 4회째 `too_many_redirects`, 내부망 리다이렉트·사설 IP 리다이렉트 `ssrf_blocked` |
| 대용량·오응답 폭탄 | 타임아웃 8초(`AbortController`), 응답 2 MB 스트림 상한(초과 시 reader 취소), `text/html`만, 본문 12,000자 상한. **요청 본문**: `Content-Length` 유무와 무관하게 `request.body.getReader()` 스트림으로 `maxBytes`까지만 읽고 초과 즉시 `reader.cancel()`·413 | `too_large`, `timeout`, `not_html`, `upstream_blocked`, 스트림 초과 시 cancel·413 |
| 로봇 정책 | `robots.txt`(RFC 9309: UA 지정 그룹 우선, 최장 일치, `*`·`$`), `X-Robots-Tag`·`meta robots`의 `noai`/`noindex`/`none` 거부, 5xx·조회 불가는 보수적 거부, 옵트아웃 도메인 블록리스트(env + KV `blocked:<host>`) | robots 6케이스, meta/X-Robots-Tag noai, blocked_domain |
| 원문 재배포 금지 | Worker가 추출 원문 텍스트를 **요청 메모리에서만** 소비 후 폐기. API 응답·캐시·화면에 원문 전문 없음(메타 + 140자 excerpt만). fact `quote`는 접힌 "근거 인용 보기"에만 | 응답·캐시에 뒷문단 원문 부재 검증 |
| 프롬프트 인젝션 · 근거 검증 | 본문을 `<article_data>` 데이터 블록으로만 전달, 본문 내 닫기 태그 무력화, "지시문 실행 금지" 시스템 규칙. fact 결과는 서버 결정적 검증: **인용은 전체 문장 일치 또는 모든 `...` 조각(각 8자 이상)이 순서대로 일치**해야 통과, **`statement` 숫자 검사는 단위 없는 정수까지 포함**(단어·코드 속 숫자 제외) + 렌더는 Fact-Lock + 금지어 | 닫기 태그 무력화, 환각 토큰·앞 80자만 맞는 인용·일부 조각만 맞는 인용·단위 없는 정수 stray drop |
| 출력 XSS | 자체 markdown-lite 렌더러가 모든 텍스트 escape 후에만 마크업 부여(원시 HTML 금지) · CSP(`connect-src 'self'`) · `externally` 로드 0 | `escapeHtml`, CSP 헤더·meta에 `openrouter.ai` 부재 |
| 프록시 오용 | **POST `/api/*` Origin 필수**(같은 오리진/`ALLOWED_ORIGINS`, 로컬은 `ALLOW_LOCAL_ORIGINS="true"`일 때만; 운영 기본값 `"false"`), preflight, `application/json`만, 본문 크기 상한, IP별 분당 6회(같은 isolate 동시 요청 직렬화, **fail-closed** 503), 전역 일일 Neurons 예산(**fail-closed** 503) | Origin 없는 POST 403, `ALLOW_LOCAL_ORIGINS` 미설정 시 localhost 거부, 동시 요청 한도 직렬화, KV 실패 시 503 |
| 키·로그 | BYO 키는 **기본 페이지 세션 메모리에만**(창을 닫으면 삭제). **"이 기기에 기억하기"를 체크하고 저장한 경우에만** `localStorage(urlLens.byo)`에 보관, 구버전 `localStorage` 키는 메모리로 옮기고 삭제. 요청 1회성 헤더 전달, 서버 저장·로그·에코 없음 | BYO 응답·KV에 키 부재 검증, 메모리 기본/체크 시 저장/마이그레이션 단위 테스트 |
| PWA · 서비스 워커 · 로컬 저장 | `sw.js`는 같은 출처 SHELL 목록 정적 자산만 stale-while-revalidate(캐시 즉시 응답 + 백그라운드 재검증 `cache.put`)로 다루고 `/api/*`·POST·교차 출처·목록 밖 경로는 가로채지 않고 캐시하지도 않는다. `localStorage`에는 BYO 키(명시 시)·내 말투 카트리지·최근 본 글 메타데이터(제목·URL·렌즈·시각)·테마 선택만 저장하고 **원문 본문·렌즈 원고·fact는 저장하지 않는다**. 커스텀 카트리지는 BYO 키가 있을 때만 Worker가 같은 함수로 재검증하고 요청 1회성으로만 쓰며, `<cartridge>`/`<fact_json>` 블록은 `</`→`‹/`로 중화한다. 공유 시트 GET 쿼리(URL·텍스트)는 호스팅 엣지·액세스 로그에 남을 수 있음을 UI·문서에 명시한다 | `sw.js`를 vm으로 실행해 동작 검증(SHELL 파일 실재·API 미개입·stale-while-revalidate `waitUntil`·`cache.put`은 SHELL 가드 뒤에만·오프라인 셸 폴백·구버전 캐시 삭제) · history-store 미저장 필드 검증 · custom-cart 저장·검증 · `</cartridge>` 주입 테스트 |

### 4-A. DNS rebinding TOCTOU 한계 (솔직한 범위)

- `fetchWithGuards`는 DoH(`cloudflare-dns.com`)로 A/AAAA를 미리 풀어 전부 공인 IP인지 확인한 뒤 `fetch(current)`를 보낸다. 그러나 **`fetch()`는 연결 시점에 호스트명을 다시 해석**한다. Workers `fetch` API에는 해석한 IP로 연결을 고정하는 옵션이 없다.
- 따라서 TTL 0 도메인이 **DoH 응답에는 공인 IP를, Worker의 실제 연결에는 사설·메타데이터 IP를** 주는 DNS rebinding은 이 코드만으로 막지 못한다(TOCTOU). 이 레포는 **Cloudflare Workers 플랫폼의 사설·링크로컬 egress 차단에 의존**하며, 그 동작은 로컬·모의 환경에서 검증할 수 없어 **실제 Cloudflare 런타임에서 아직 미검증**이다(6-C 체크리스트).
- 완화: DoH 사전 검사로 일반적인 사설 IP 매핑·리다이렉트는 차단, 리다이렉트 매 홉 재검증, 포트 80/443·`http/https`만 허용, 응답 2 MB·8초 제한. 더 강한 보장이 필요하면 egress 프록시(공인 IP 고정) 뒤로 보내거나 플랫폼 제약을 별도 검증한다.

### 4-B. 레이트리밋·예산 저장소와 한계 (Cache API · KV · Durable Object 전환 경로)

- **저장소 배치**: 레이트리밋 카운터(`rl:<ipHash>:<minute>`)와 fact/render 24h 캐시(`fact:…`·`render:…`)는 `caches.default`(**Cache API**, 무료·쓰기 한도 없음)를 먼저 쓰고, Cache API가 없는 환경(로컬 Node 테스트·모의)에서는 KV로 폴백한다. 일일 AI 예산(`budget:YYYY-MM-DD`)은 전역 공유가 필요하므로 KV를 쓴다.
- **요청당 KV 쓰기**: 운영(Cache API 사용)에서는 Workers AI 호출당 예산 1회만 KV에 쓴다. URL 읽기+렌즈 렌더 흐름 기준 보통 **2회**(fact 1 + render 1, 재시도 시 1회 추가). 무료 KV 쓰기 1,000/일 기준 **대략 하루 500회 흐름**이 상한이다(Cache API 미지원 환경에서는 레이트리밋·캐시까지 KV에 써서 훨씬 빨리 소진).
- **원자성**: 같은 isolate 안의 동시 요청은 `withCounterLock`으로 `get→check→put`을 직렬화한다. 그러나 **서로 다른 isolate·콜로의 동시 요청은 KV `get→put`이 원자적이지 않아** 한도를 조금 넘겨 예약할 수 있다(레이트리밋은 Cache API도 콜로 단위라 전역 공유가 아니다). 정확한 전역 원자 카운터가 필요하면 **Durable Object**로 이관한다: `env.BUDGET.idFromName('budget:' + kstDateKey())`·`env.RATE_LIMITER.idFromName(ipHash + ':' + minute)`로 단일 인스턴스에 라우팅하고 `state.storage.transaction()`(또는 `blockConcurrencyWhile` + 단일 writer)으로 증가·검사·TTL(`deleteAlarm`)을 처리한다. Durable Object는 유료 플랜(또는 계정의 무료 한도) 확인 후 `wrangler.toml`에 `[[durable_objects.bindings]]`·`[[migrations]]`를 추가한다.
- **fail-closed**: 카운터 읽기/쓰기가 실패하면 조용히 통과시키지 않는다. 레이트리밋은 503 `rate_limit_unavailable`, 무료 AI 예산은 AI 호출 전에 503 `budget_unavailable`로 닫고(`console.error`에 키·IP·원문 없이 한 줄 로그), BYO OpenRouter 키 경로는 계속 동작한다. KV 바인딩이 없는 배포도 같은 503으로 닫힌다.
- **실런타임 미검증**: Cache API가 `workers.dev`에서 기대대로 동작하는지(cache.put 허용 호스트, TTL, 콜로 일관성)는 배포 후 6-C에서 확인한다.

---

## 5. AI 호출 (하이브리드)

1. **무료 기본 경로 — Cloudflare Workers AI**: `env.AI.run(env.AI_MODEL, ...)`, 기본 모델 `@cf/openai/gpt-oss-20b`(중형, `wrangler.toml` vars로 교체 가능). 호출 전 KV 일일 예산 카운터(`budget:YYYY-MM-DD`, 기본 8,000 Neurons 상한·호출당 70 추정 = **전체 사용자 합산 약 114회/일**)를 같은 isolate 안에서 직렬화해 **예약(increment)** 하고, 소진 시 `429 budget_exhausted` + BYO 키/09:00(KST) 안내. KV 읽기·쓰기 실패 시에는 제한이 꺼지지 않도록 `503 budget_unavailable`로 닫는다(4-B절).
   > ⚠️ **무료 AI는 일일 한도가 낮습니다(전체 사용자 합산 약 114회/일). 계속 사용하시려면 OpenRouter API 키(BYO)를 설정해 주세요.** — UI의 무료 한도 슬롯·상단 안내(`#freeLimitNote`)·BYO 패널(`🔑 API 키 설정 (계속 쓰기)`)·오류 카드(`budget_exhausted`·`custom_requires_byo`)·푸터(`#freeLimitFooter`)에 같은 문구를 표시한다.
2. **BYO API Key — OpenRouter**: UI `🔑 API 키 설정 (계속 쓰기) — 내 API 키`에 키(·모델)를 입력하면 **기본은 페이지 세션 메모리에만** 보관한다(창을 닫거나 새로고침하면 삭제). “이 기기에 기억하기” 체크박스를 켜고 저장한 경우에만 `localStorage(urlLens.byo)`에 보관한다. 키는 요청 헤더 `X-OpenRouter-Key`로 **1회성 중계**(서버 저장·로그 X). 키가 있으면 예산과 무관하게 OpenRouter 사용, 모델은 body `model`(예: `google/gemini-2.5-flash`) 또는 `OPENROUTER_MODEL`.
3. 키 미입력 시에도 데모(내장 샘플)/무료 경로로 동작한다. **단, `lens:'custom`(내 말투)의 원격 URL AI 렌더는 BYO 키 전용**이다 — 무료 Workers AI 예산을 보호하기 위해 BYO 키가 없으면 `403 custom_requires_byo`로 거부한다(샘플·붙여넣기 로컬 미리보기는 키 없이 무료).

> 참고: Workers AI Free 10,000 Neurons/일은 매일 00:00 UTC(09:00 KST) 초기화. 모델·프롬프트에 따라 호출당 Neurons가 다르므로 `NEURONS_PER_CALL`·`DAILY_NEURON_BUDGET`은 배포 후 대시보드 실측으로 조정한다.

---

## 6. 배포 준비 — 1차는 `workers.dev` / `pages.dev`, 커스텀 도메인은 보류

> **배포 정책 (2026-12-29 검토 반영)**: 1차 테스트 배포는 **`workers.dev` 또는 `pages.dev`** 기준으로 한다.
> 커스텀 도메인 **`reader.aicelllab.com` 연결은 2027-01-05 AdSense 재확인 이후로 보류**한다 — AdSense 검토 중인 본 사이트(`aicelllab.com` 계열)와 묶이면 심사 변수만 늘어난다.
> `wrangler.toml`에는 `routes`·`custom_domain`을 넣지 않았고, **실제 배포·GitHub 레포 생성은 사용자 최종 확인 후** 진행한다(아직 안 함).

준비물: **Cloudflare 계정(무료)** 하나. 서버 시크릿/API 키는 필요 없다(Workers AI는 `[ai]` 바인딩, BYO 키는 사용자 브라우저에만).

### 6-A. 기본안: Worker + Static Assets 한 번에 배포 (`*.workers.dev`)

0. **배포 전 읽기 전용 점검(로그인·배포 없음)**
   ```bash
   bash scripts/deploy-preflight.sh            # KV id 플레이스홀더가 남아 있으면 BLOCK으로 알려 준다
   ```
1. **KV 네임스페이스 만들기 & 설정 채우기**
   ```bash
   npx wrangler login
   npx wrangler kv namespace create CACHE      # 출력된 id 를 wrangler.toml 에
   ```
   - `wrangler.toml`: `[[kv_namespaces]]`의 `id`를 발급값(32자리 hex)으로 교체. `preview_id`는 `wrangler dev --remote`용 선택 항목이라 주석 상태로 둔다
   - `ALLOWED_ORIGINS`: 같은 오리진은 자동 허용이라 비워 둬도 된다. localhost/127.0.0.1은 `ALLOW_LOCAL_ORIGINS`로 허용 — **운영 기본값은 `"false"`** 이므로 `wrangler.toml`은 그대로 두고 로컬은 `scripts/dev-server.mjs`(내부에서 `"true"` 설정)만 쓰도록 한다.
   - (선택) `AI_MODEL`을 실측 품질에 맞춰 교체, `RATE_LIMIT_PER_MIN`·`DAILY_NEURON_BUDGET` 조정
2. **Worker + 정적 자산 한 번에 배포**
   ```bash
   npx wrangler deploy
   # → https://url-lens-reader.<account-subdomain>.workers.dev
   ```
   - `workers_dev = true`(기본)라 `wrangler deploy`만으로 `workers.dev` 테스트 주소가 생긴다. `[assets]` 설정으로 `public/`(정적 프론트엔드)이 Worker와 함께 서빙된다(정적 자산 무료·무제한).
3. **배포 후 확인(실제 Cloudflare 런타임 검증 단계)**
   - 스모크(읽기 전용·안전 호출): `bash scripts/smoke-deploy.sh https://url-lens-reader.<account-subdomain>.workers.dev`
     - `GET /api/health`(포함 `storage.edgeCache` PASS/WARN) · `/` · `/manifest.webmanifest` · `/sw.js` · 없는 API(404) · `OPTIONS` · Origin 없는 POST(403) · 잘못된 lens(400 `invalid_lens`) · custom BYO 키 없음(403 `custom_requires_byo`) · 더미 BYO 헤더 + custom 카트리지 누락(400 `invalid_cartridge`) · CSP·`X-Robots-Tag` 헤더를 확인한다(AI 미호출, 레이트리밋 슬롯 3칸 사용).
     - `--with-ai` 를 붙이면 테스트 fixture fact로 `/api/render` 무료 Workers AI 1회를 실호출해 `X-Daily-Free-Remaining` 헤더를 확인한다(예산 소모 · 24h 캐시에 걸리면 헤더 없음).
     - `--with-ratelimit-check` 를 붙이면 형식 오류 URL의 `POST /api/extract`(400 `invalid_url`, AI·외부 fetch 없음)를 연속으로 보내 429 `rate_limited`가 뜨는지로 **요청 간 레이트리밋 카운터 지속(Cache API 우선 → KV 폴백)**을 확인한다(PASS/WARN · 최대 10슬롯). 스크립트 끝에 `workers.dev`에서 Cache API(`caches.default`) 지속성을 확인하는 가이드(`storage.edgeCache`·`wrangler tail`·대시보드·KV 폴백 `rl:<ipHash>:<분>`)를 출력한다.
   - `GET https://url-lens-reader.<account-subdomain>.workers.dev/api/health` → `{ ok:true, ai:{ workersAi:true, model } }`
   - `https://url-lens-reader.<account-subdomain>.workers.dev/?sample=issue40` → 샘플 렌더링·Fact-Lock 6/6 확인
   - 실제 URL 1~2개로 `렌즈로 읽기` → 결과 → 렌즈 전환 → 복사/.md 확인 (HTMLRewriter 추출·robots/DoH·Workers AI 실호출 확인)
   - BYO 키 1회로 OpenRouter 실호출 확인 → 키가 응답·KV에 없는지 확인

### 6-B. 대안: 정적은 Cloudflare Pages(`*.pages.dev`) + same-origin `/api` 프록시

Pages 정적 사이트는 `/api/*`를 서버로 보내지 못하므로, `pages.dev`에서 쓰려면 **same-origin `/api/*` → Worker(`workers.dev`) 프록시**가 필요하다(CSP `connect-src 'self'` 유지).

1. 정적 배포(저장소 루트에서 실행 — 루트의 `functions/`가 함께 업로드된다):
   ```bash
   npx wrangler pages deploy public --project-name url-lens-reader
   # → https://url-lens-reader.pages.dev
   ```
2. same-origin `/api/*` 프록시 — 저장소의 `functions/api/[[path]].js` 가 그대로 쓰인다.
   - Pages 프로젝트 환경변수에 Worker 주소를 넣는다: `WORKER_ORIGIN = https://url-lens-reader.<account-subdomain>.workers.dev` (없으면 503 `proxy_not_configured`로 명확히 실패)
   - `wrangler.toml`의 `ALLOWED_ORIGINS`에 Pages 오리진을 추가: `ALLOWED_ORIGINS = "https://url-lens-reader.pages.dev"` — 프록시가 브라우저 Origin을 pages.dev 오리진으로 전달하므로 Worker가 이 오리진을 허용해야 한다
   - `public/_headers`가 pages.dev 정적 응답에 CSP·`X-Robots-Tag`·`X-Frame-Options`·`/sw.js` `Cache-Control: no-cache`를 부여한다(workers.dev에서는 Worker의 `withStaticHeaders()`가 같은 값을 붙임)
   - Worker는 `wrangler deploy`로 먼저 띄워 둔다(6-A의 KV·`[ai]` 설정 그대로).
3. 배포 후 스모크: `bash scripts/smoke-deploy.sh https://url-lens-reader.pages.dev` (필요 시 `--with-ai`)

### 6-C. 보류 항목 · 배포 후 필수 검증

- **커스텀 도메인 `reader.aicelllab.com` 연결: 보류** — 2027-01-05 AdSense 재확인 이후에 붙인다. 그 전까지 `wrangler.toml`에 route/custom_domain을 넣지 않고, UI·문서의 링크는 `workers.dev`/`pages.dev` 기준으로만 안내한다.
- 배포 후 첫 E2E에서 확인할 것(현재 미검증): ① 실제 `HTMLRewriter` 본문 추출 품질 ② 실제 Workers AI 모델·Neurons 실측(`NEURONS_PER_CALL` 보정) ③ OpenRouter BYO 실호출·키 비저장 ④ DoH 실해석·robots.txt/`noai` 실동작 ⑤ **Cache API(`caches.default`) 동작** — `rl:` 카운터·`fact:`/`render:` 캐시가 KV가 아닌 Cache API에 저장되는지, `workers.dev`에서 `cache.put`이 허용되는지(`/api/health`의 `storage.edgeCache` · `--with-ratelimit-check`의 429 지속성 PASS/WARN로 확인) ⑥ **Origin 정책** — 같은 오리진 POST 200, Origin 없는 curl POST 403 ⑦ **fail-closed** — KV를 일부러 막은 테스트 배포에서 503 `rate_limit_unavailable`/`budget_unavailable` ⑧ **Workers 플랫폼 사설 IP egress 차단** — DNS rebinding TOCTOU 위험 범위 확인(4-A절).
- `/api/health`의 `{ ok:true }`는 배포 확인의 시작일 뿐 — 위 항목이 실측되기 전까지 README·UI의 "실제 Cloudflare 런타임 미검증" 표기를 유지한다.
- 배포 후 스모크(`scripts/smoke-deploy.sh`)는 헤더·정적 자산·`/api/health`·안전한 입력 검증(Origin 없는 POST 403 · `invalid_lens` · `custom_requires_byo` · `invalid_cartridge`)을 자동 확인한다. `--with-ai`는 무료 Workers AI 렌더 1회로 `X-Daily-Free-Remaining` 헤더를 확인하고, `--with-ratelimit-check`는 연속 경량 요청으로 레이트리밋 카운터(Cache API 우선 → KV 폴백) 지속성을 확인한다.

### 배포 시 필요한 최소 작업 요약
- Cloudflare 계정 로그인(무료 플랜) + **KV 네임스페이스 1개 생성**(`CACHE`) + `wrangler.toml`의 `id` 기입 → `bash scripts/deploy-preflight.sh` 통과 → `npx wrangler deploy` → `https://url-lens-reader.<account-subdomain>.workers.dev` → `bash scripts/smoke-deploy.sh <배포 URL>`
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
| KV | 읽기 10만/일 · **쓰기 1,000/일** · 1GB | 운영에서는 **일일 예산 카운터만** KV에 쓴다(Workers AI 호출당 1회 → 전형적인 URL+렌즈 흐름 2회 → 대략 하루 500회 흐름 상한, 재시도 시 +1). 레이트리밋 카운터·fact/render 24h 캐시는 Cache API로 이관(4-B절). Cache API가 없는 환경만 KV 폴백 |
| Cache API (`caches.default`) | 무료 · 쓰기 한도 없음 · **콜로 단위** | 레이트리밋 카운터(TTL 120s)·fact/render 24h 캐시에 사용. 전역 공유가 아니므로 정확한 전역 레이트리밋이 필요하면 Durable Object·Cloudflare Rate Limiting 규칙으로 이관 |

- 캐시: `/api/fact` → `fact:{sha256(url)}`(TTL 24h, fact+메타만 저장) · `/api/render` → `render:{sha256(lens|fact)}`(TTL 24h) — Cache API 우선, 없으면 KV.
- 렌즈는 선택한 것부터 1개씩 렌더한다(초기 Neurons 절약, BYO는 동일 흐름에서 무료 한도 무관).
- **Durable Object 전환 경로**: 정확한 전역 원자 카운터가 필요해지면 ① `wrangler.toml`에 `[[durable_objects.bindings]]`(BUDGET·RATE_LIMITER) + `[[migrations]]` 추가·`new_sqlite_classes`로 클래스 등록 ② Worker에 `export class BudgetCounter`/`RateLimiter extends DurableObject` 구현 — `state.storage.transaction()` 안에서 `get→check→put`과 TTL 정리(alarm으로 `deleteAll`) ③ Worker에서는 `env.BUDGET.idFromName('budget:'+kstDateKey())` · `env.RATE_LIMITER.idFromName(ipHash+':'+minute)`의 `.fetch()`/RPC로 단일 인스턴스 호출 ④ KV의 `budget:` 카운터 경로 제거. 플랜·요금 확인 후 이관한다.

---

## 8. 알려진 한계 · 다음(v1.1+)

- Fact-Lock은 **표면 검증**만 한다 — 숫자·단위·조건·불확실성 표지 1:1 대조 + 미출처 숫자·금지어 검출까지. 의미 반전(상승↔감소)·인과/비유의 의미 왜곡은 잡지 못함 → NLI 함의 대조(v1.1). 이 범위는 배지 아래 `#lockScope`와 `FactLock.VERIFICATION_SCOPE`로 상시 표시한다.
- 학술 근거 수준(측정 vs 해석)은 카트리지 규칙(`hedging`)과 프롬프트 지시로 유도하지만, Fact-Lock이 문장의 태도(단정/추정)를 자동 판정하지는 않는다 — 사람 확인·NLI 과제.
- `HTMLRewriter` 추출은 `<p>/<h1~4>/<li>/<pre>/<figcaption>` 블록 기반 → JS 렌더링(SPA)·페이월·로그인 페이지는 `unreadable_content`로 정직하게 실패한다. 품질이 부족하면 Workers Paid($5/월, CPU 30초)에서 Readability 보강.
- `url` 기반 캐시는 본문 변경을 감지하지 않는다(URL 해시, 24h TTL). v1.1에서 본문 해시 키로 전환 검토.
- 붙여넣기 모드·`dev-server`의 AI는 **규칙 기반(휴리스틱)**이며 LLM 품질이 아니다 — 실제 AI는 Workers AI/OpenRouter 경로에서만.
- Workers Free 10ms CPU 안에 들어가도록 추출은 스트리밍으로 구현했으나, 실제 사이트 5개 E2E는 **배포 후** 실측이 필요하다(로컬은 모의 fetch 검증).
- `noai`/`noindex` 메타·`X-Robots-Tag`·robots.txt 5xx는 모두 보수적으로 거부한다.
- **DNS rebinding TOCTOU**: DoH 사전 확인 후 `fetch()`가 호스트명을 다시 해석한다. Workers fetch로는 연결 IP를 고정할 수 없어, 이 코드는 Workers 플랫폼의 사설·링크로컬 egress 차단에 의존한다 — 실제 Cloudflare 런타임 미검증(4-A절).
- **카운터 원자성**: 레이트리밋·예산은 같은 isolate 안에서만 직렬화되고, 교차 isolate/콜로에서는 KV `get→put`·Cache API 콜로 캐시가 비원자적이다. 정확한 전역 원자 카운터는 Durable Object 전환 경로로 남긴다(4-B·7절).
- **Cache API 실런타임 미검증**: `workers.dev`에서 Cache API 동작은 배포 후 6-C 체크리스트로 실측한다.
- **`shared/` 분리 보류**: `public/lens-core.js`의 UMD 전역 + 상대경로 import 구조는 브라우저·Worker·Node가 그대로 쓸 수 있어 유지한다. named export + `shared/` 이동은 정적 자산 경로·CSP·테스트 로더를 함께 바꾸는 리팩터링이라 v1.1에서 별도로 다룬다.
- **PWA 설치·서비스 워커**는 https(`workers.dev`/`pages.dev`) 또는 localhost에서만 동작한다. `share_target` 공유 시트는 Chromium 계열(Android Chrome) 기준이며 iOS Safari는 웹앱을 공유 대상으로 등록하지 않는다 — iOS에서는 URL 입력·붙여넣기로 같은 흐름을 쓴다.
- **공유 시트 GET 쿼리 로그 노출**: `share_target`은 `GET /?url=&text=&title=`이라 공유된 URL·텍스트가 요청 URL에 실려 호스팅 엣지·액세스 로그에 남을 수 있다(Android 일부 앱이 URL을 `text`에 담아 보내는 호환성을 위해 GET 유지). 직접 입력창에 붙여넣은 텍스트는 원격 AI를 호출하지 않으면 서버로 보내지 않으며, 민감한 비공개 텍스트는 공유 시트 대신 직접 붙여넣기를 권장한다.
- **서비스 워커 캐시**: SHELL 정적 자산만 stale-while-revalidate로 재검증하므로 최신 JS/CSS는 백그라운드 갱신 후 다음 로드에 반영된다(오프라인은 마지막 캐시 사용). `SW_VERSION`을 올리면 옛 `lens-reader-*` 캐시는 activate에서 삭제된다.
- **최근 본 글**은 메타데이터만 저장하므로 오프라인에서 다시 열 수 있는 것은 내장 샘플뿐이다(URL 글은 서버 연결이 필요).
- **내 말투 미리보기**: 샘플/붙여넣기 모드에서는 사전 원고가 없어 AI가 아닌 규칙 기반 로컬 렌더로 보여 주며 UI에 “로컬 규칙 렌더”로 표시한다. 원격 URL의 AI 렌더는 서버 연결 시에만, 그리고 **OpenRouter BYO 키가 있을 때만** 동작한다(BYO 없이 `lens:'custom'` 요청 시 `403 custom_requires_byo`).
- **무료 변환 남은 횟수**는 서버 일일 Neurons 예산 추정치(`NEURONS_PER_CALL=70` 기준 약 114회/일, 2026-12-30 wrangler.toml)다. 교차 isolate 동시 요청에서는 약간 어긋날 수 있고, 캐시 응답·BYO 경로는 차감하지 않는다.
- 옵트아웃/삭제 요청 창구: `BLOCKED_DOMAINS` 환경변수 또는 KV `blocked:<hostname>` 추가 즉시 차단(셀프서비스 페이지는 v1.1).

---

## 9. 테스트 요약 (2026-12-30 로컬·모의 환경 실행)

```
npm test                        → # tests 110 · # pass 110 · # fail 0        [로컬·모의: Mock fetch/KV/Cache API/AI]
  (기존 84개 + v0.3 PWA·UX 회귀 및 재리뷰 반영 23개: tests/pwa-ux.test.mjs + 배포 준비 회귀 3개: tests/deploy.test.mjs)
  v0.3 회귀: manifest·아이콘 · sw.js vm 실행(install SHELL·API 미개입·stale-while-revalidate `waitUntil`·`cache.put`은 SHELL 가드 뒤에만·오프라인 셸·구캐시 삭제) ·
            공유 시트 해석·공유 Markdown · custom-cart 저장·검증 · history-store 메타데이터만 저장 ·
            /api/render custom 카트리지(BYO 없으면 403 custom_requires_byo·검사 순서·재검증·주입 중화·캐시 키, BYO 경로는 OpenRouter 모의) · 무료 한도 헤더·health 추정치/storage · UI 정적 마커 · 다크 테마 CSS · README 위생
            재리뷰 반영(공유 시트 GET 로그 투명화 문구 · custom BYO 안내 · SW stale-while-revalidate · smoke --with-ratelimit-check)
CI (.github/ci-workflow.yml)   → npm test · gitleaks · semgrep(로컬 규칙) · osv-scanner — .github/workflows/ci.yml 로 복사 후 PR에서 실행(로컬에서는 YAML 구문 검증만)
python3 scripts/screenshot.py   → 로컬·모의 E2E PASS (console_errors=0, page_errors=0) [로컬·모의: dev-server 목 AI]
  v0.3 E2E(Playwright Chromium 1440×960 · 390×844) 확인 항목:
   · manifest 200(혜안 · WiseyE (URL Lens Reader)·standalone·share_target GET) · 서비스 워커 등록·active(scope /)
   · 샘플 로드 → 단축키 2(직장인) → D 비교 모드(근거 10 claims) → 본문 팩트 토큰 클릭 → 근거 카드 펄스 → 근거→본문 토큰 점프
   · 공유용 복사(AI 재작성·검증 범위·Fact-Lock·원문 URL 포함) · 내 말투 생성→적용(로컬 규칙 렌더 배지·localStorage 저장·편집/삭제)
   · 테마 다크 전환·저장 · Esc로 비교 닫기 · 최근 본 글 메타데이터 필드만 저장·전체 삭제
   · 공유 시트 ?text=(120자+) 자동 붙여넣기 분석 · ?url= 입력칸 자동 채움 · 모바일 비교 탭(렌즈↔원문 근거)·가로 넘침 0
   · AI 흐름: 내 말투 BYO 없음 → custom_requires_byo 안내 + BYO 키 입력란 포커스 + 서버 호출 0 · 공유 시트 ?text= → #shareNote 안내 표시
  ※ 샌드박스 외부 egress 차단으로 ?url=https://example.com 자동 읽기는 /api/fact 502(예상된 실패) — 외부 사이트 실호출은 배포 후 검증
실제 Cloudflare 런타임: 미검증 (배포 후 6-C 체크리스트로 실측)
```
