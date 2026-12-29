#!/usr/bin/env bash
# scripts/smoke-deploy.sh — 배포 후 실측 스모크 테스트 (읽기 전용·안전 호출 중심)
#
# 사용:
#   bash scripts/smoke-deploy.sh https://url-lens-reader.<account-subdomain>.workers.dev
#   bash scripts/smoke-deploy.sh https://url-lens-reader.pages.dev [--with-ai] [--with-ratelimit-check]
#   (로컬 확인) bash scripts/smoke-deploy.sh http://127.0.0.1:8787
#
# 기본 점검(안전):
#   GET  /api/health · / · /manifest.webmanifest · /sw.js · /api/없는경로(404)
#   OPTIONS /api/render(204) · POST without Origin(403 forbidden_origin)
#   POST /api/render 잘못된 lens(400 invalid_lens) · lens=custom BYO 키 없음(403 custom_requires_byo)
#   · lens=custom + 더미 BYO 헤더 + 카트리지 누락(400 invalid_cartridge)
#   → AI·외부 fetch를 호출하지 않는다. 단, 잘못된 lens/custom 3회는 IP 분당 레이트리밋 슬롯을 3칸 사용한다(기본 6회/분).
#   GET /api/health 의 storage.edgeCache 로 Cache API(caches.default) 노출 여부를 PASS/WARN으로 알려 준다.
# --with-ai (선택, 무료 Workers AI 호출 1회 · 예산 소모):
#   POST /api/render 에 테스트 fixture fact + researcher 렌즈 → 200·rendering 확인, X-Daily-Free-Remaining 헤더 확인.
#   같은 요청이 24h 캐시에 걸리면 헤더가 없을 수 있다(캐시 응답에는 한도 헤더 미포함).
# --with-ratelimit-check (선택, AI 미호출 · 레이트리밋 슬롯 최대 10칸):
#   POST /api/extract 에 형식 오류 URL(400 invalid_url)을 연속으로 보내(각 1슬롯 소모, 외부 fetch·AI 없음)
#   429 rate_limited가 나오는지로 요청 간 레이트리밋 카운터 지속(Cache API 우선 → KV 폴백)을 확인한다.
#   429를 보지 못하거나 503 rate_limit_unavailable이면 WARN으로 알린다(실패로 치지 않음).
#
# 종료 코드: FAIL이 1개 이상이면 1. WARN은 실패로 치지 않는다.
set -u

BASE=""
WITH_AI=0
WITH_RL=0
for arg in "$@"; do
  case "$arg" in
    --with-ai) WITH_AI=1 ;;
    --with-ratelimit-check) WITH_RL=1 ;;
    -h|--help) sed -n '2,26p' "$0"; exit 0 ;;
    http://*|https://*) BASE="$arg" ;;
    *) echo "알 수 없는 인자: $arg (도움말: --help)" >&2; exit 2 ;;
  esac
done

if [ -z "$BASE" ]; then
  echo "사용법: bash scripts/smoke-deploy.sh <배포 URL> [--with-ai] [--with-ratelimit-check]" >&2
  exit 2
fi
BASE="${BASE%/}"
if ! printf '%s' "$BASE" | grep -Eq '^https?://[^/[:space:]]+$'; then
  echo "배포 URL은 오리진만 주세요 (예: https://url-lens-reader.<account-subdomain>.workers.dev): $BASE" >&2
  exit 2
fi
if ! command -v curl >/dev/null 2>&1; then echo "curl이 필요합니다" >&2; exit 2; fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

HDR="$TMP/headers.txt"
BODY="$TMP/body.txt"
LAST_CODE=""
PASS=0; FAIL=0; WARN=0

ok()   { PASS=$((PASS + 1)); printf '  [PASS] %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  [FAIL] %s\n' "$1"; }
warn() { WARN=$((WARN + 1)); printf '  [WARN] %s\n' "$1"; }

# http METHOD PATH [curl args...] → LAST_CODE, HDR, BODY
http() {
  local method="$1" path="$2"; shift 2
  : > "$HDR"; : > "$BODY"
  LAST_CODE="$(curl -sS -m 25 -X "$method" -D "$HDR" -o "$BODY" -w '%{http_code}' "$@" "$BASE$path" 2>"$TMP/curl.err")" || LAST_CODE="000"
  tr -d '\r' < "$HDR" > "$HDR.clean" 2>/dev/null && mv "$HDR.clean" "$HDR"
}

header_value() { # header name (case-insensitive) → 값
  grep -i "^$1:" "$HDR" 2>/dev/null | tail -n 1 | sed 's/^[^:]*:[[:space:]]*//'
}

expect_code() { # label expected
  if [ "$LAST_CODE" = "$2" ]; then ok "$1 → HTTP $2"; else fail "$1 → HTTP $LAST_CODE (기대 $2)"; fi
}
expect_body() { # label regex
  if grep -Eq "$2" "$BODY"; then ok "$1"; else fail "$1 (본문에서 /$2/ 없음)"; fi
}
expect_header() { # label header regex
  local v; v="$(header_value "$2")"
  if printf '%s' "$v" | grep -Eq "$3"; then ok "$1"; else fail "$1 ($2: '${v:-없음}' /$3/ 불일치)"; fi
}

echo "== Smoke: $BASE =="

# 1. /api/health
http GET /api/health
expect_code "GET /api/health" 200
expect_body "health.ok=true" '"ok":true'
expect_body "health.ai.workersAi=true" '"workersAi":true'
expect_header "health X-Robots-Tag noindex" 'x-robots-tag' 'noindex'
expect_header "health JSON content-type" 'content-type' 'application/json'
if grep -q '"edgeCache":true' "$BODY"; then
  ok "health storage.edgeCache=true (Cache API caches.default 노출)"
else
  warn "health storage.edgeCache=false — Cache API 미노출 시 레이트리밋·캐시는 KV 폴백으로 동작(workers.dev Cache API 지원 여부는 배포 후 로그로 확인)"
fi

# 2. 정적 루트 + 보안 헤더
http GET /
expect_code "GET /" 200
expect_body "index: verifyStatus 마커" 'id="verifyStatus"'
expect_body "index: manifest 링크" 'manifest\.webmanifest'
expect_header "CSP default-src 'self'" 'content-security-policy' "default-src 'self'"
expect_header "CSP frame-ancestors 'none'" 'content-security-policy' "frame-ancestors 'none'"
expect_header "X-Robots-Tag noindex, nofollow" 'x-robots-tag' 'noindex, nofollow'
expect_header "X-Content-Type-Options nosniff" 'x-content-type-options' 'nosniff'
expect_header "X-Frame-Options DENY" 'x-frame-options' 'DENY'
expect_header "Referrer-Policy no-referrer" 'referrer-policy' 'no-referrer'

# 3. manifest.webmanifest
http GET /manifest.webmanifest
expect_code "GET /manifest.webmanifest" 200
expect_body "manifest name Lens Reader" '"name": *"Lens Reader"'
expect_body "manifest display standalone" '"display": *"standalone"'
expect_header "manifest CSP 부착" 'content-security-policy' "default-src 'self'"

# 4. sw.js
http GET /sw.js
expect_code "GET /sw.js" 200
expect_body "sw.js 서비스 워커 본문" 'CACHE_PREFIX'
expect_header "sw.js JS content-type" 'content-type' 'javascript'
expect_header "sw.js CSP 부착" 'content-security-policy' "default-src 'self'"

# 5. 없는 API 경로
http GET /api/__smoke_missing__
expect_code "GET /api/없는경로" 404
expect_body "없는 API error=not_found" '"error":"not_found"'

# 6. CORS preflight (레이트리밋 슬롯 미소모)
http OPTIONS /api/render -H "origin: $BASE" -H 'access-control-request-method: POST' -H 'access-control-request-headers: content-type'
expect_code "OPTIONS /api/render (허용 오리진)" 204
expect_header "preflight ACAO 같은 오리진" 'access-control-allow-origin' "^$(printf '%s' "$BASE" | sed 's/[.[\*^$(){}+?|\\]/\\&/g')\$"

# 7. Origin 없는 POST 차단 (레이트리밋 전 차단)
printf '{"url":"https://example.com"}' > "$TMP/no-origin.json"
http POST /api/extract -H 'content-type: application/json' --data-binary @"$TMP/no-origin.json"
expect_code "POST /api/extract (Origin 없음)" 403
expect_body "Origin 없음 → forbidden_origin" '"error":"forbidden_origin"'

# 8. 안전한 렌더 검증 (AI 호출 전 입력 검증 단계에서 거부 · 레이트리밋 슬롯 3칸)
printf '{"lens":"__smoke_unknown__","fact":{}}' > "$TMP/bad-lens.json"
http POST /api/render -H 'content-type: application/json' -H "origin: $BASE" --data-binary @"$TMP/bad-lens.json"
expect_code "POST /api/render 잘못된 lens" 400
expect_body "잘못된 lens → invalid_lens" '"error":"invalid_lens"'

# 8-b. lens=custom은 BYO 키 전용 — 키 없으면 예산·AI·캐시를 건드리지 않고 403 custom_requires_byo
printf '{"lens":"custom","fact":{},"cartridge":{"name":"smoke"}}' > "$TMP/custom-no-byo.json"
http POST /api/render -H 'content-type: application/json' -H "origin: $BASE" --data-binary @"$TMP/custom-no-byo.json"
expect_code "POST /api/render custom(BYO 키 없음)" 403
expect_body "custom BYO 없음 → custom_requires_byo" '"error":"custom_requires_byo"'

# 8-c. 더미 BYO 키 + 카트리지 누락 → BYO 체크 통과 후 cartridge 형식 검증 400 (OpenRouter 호출 전 거부)
printf '{"lens":"custom","fact":{}}' > "$TMP/bad-custom.json"
http POST /api/render -H 'content-type: application/json' -H "origin: $BASE" -H 'x-openrouter-key: sk-or-v1-testkey-123' --data-binary @"$TMP/bad-custom.json"
expect_code "POST /api/render custom 카트리지 누락(더미 BYO 키)" 400
expect_body "custom 카트리지 검증 → invalid_cartridge" '"error":"invalid_cartridge"'

# 9. 선택: 실제 무료 AI 렌더 1회
if [ "$WITH_AI" = "1" ]; then
  echo "-- --with-ai: 무료 Workers AI 렌더 1회 실호출 --"
  FACT_FILE="$ROOT/tests/fixtures/fact.json"
  if [ ! -f "$FACT_FILE" ]; then
    fail "--with-ai: fixture 없음 ($FACT_FILE)"
  else
    { printf '{"lens":"researcher","fact":'; cat "$FACT_FILE"; printf '}'; } > "$TMP/render.json"
    http POST /api/render -H 'content-type: application/json' -H "origin: $BASE" --data-binary @"$TMP/render.json"
    if [ "$LAST_CODE" = "200" ]; then
      ok "POST /api/render (fixture fact · researcher) → HTTP 200"
      expect_body "rendering 본문 존재" '"rendering":"[^"]'
      REM="$(header_value 'x-daily-free-remaining')"
      if printf '%s' "$REM" | grep -Eq '^[0-9]+$'; then
        ok "X-Daily-Free-Remaining = $REM (X-Daily-Free-Limit = $(header_value 'x-daily-free-limit'))"
      else
        warn "X-Daily-Free-Remaining 헤더 없음 (24h 캐시 응답이거나 무료 경로 아님) — 첫 호출이면 배포 로그 확인"
      fi
    else
      fail "POST /api/render (fixture fact · researcher) → HTTP $LAST_CODE: $(head -c 300 "$BODY" 2>/dev/null)"
    fi
  fi
fi

# 10. 선택: 레이트리밋 카운터 지속성(Cache API 우선 → KV 폴백) 실측
if [ "$WITH_RL" = "1" ]; then
  echo "-- --with-ratelimit-check: 연속 경량 요청으로 레이트리밋 카운터 지속성 확인 (최대 10회 · AI/외부 fetch 없음) --"
  printf '{"url":"not-a-url"}' > "$TMP/rl-probe.json"
  RL_PROBE=10
  RL_I=0
  RL_SEEN_429=0
  RL_SEEN_503=0
  RL_LAST=""
  while [ "$RL_I" -lt "$RL_PROBE" ]; do
    RL_I=$((RL_I + 1))
    http POST /api/extract -H 'content-type: application/json' -H "origin: $BASE" --data-binary @"$TMP/rl-probe.json"
    RL_LAST="$LAST_CODE"
    if [ "$LAST_CODE" = "429" ]; then RL_SEEN_429=1; break; fi
    if [ "$LAST_CODE" = "503" ]; then RL_SEEN_503=1; break; fi
  done
  if [ "$RL_SEEN_429" = "1" ]; then
    ok "레이트리밋 카운터 지속: 연속 경량 요청 ${RL_I}회째에 429 (요청 간 카운터 유지 확인)"
    expect_body "429 응답 → rate_limited" '"error":"rate_limited"'
  elif [ "$RL_SEEN_503" = "1" ]; then
    warn "레이트리밋 카운터 저장소 503 rate_limit_unavailable (fail-closed) — Cache API·KV 읽기/쓰기 실패. 배포 바인딩·로그 확인"
  else
    warn "${RL_PROBE}회 연속 경량 요청에도 429 없음(마지막 HTTP ${RL_LAST}) — RATE_LIMIT_PER_MIN이 ${RL_PROBE}보다 크거나 분이 바뀌었을 수 있음 · workers.dev Cache API 지속성은 로그·대시보드로 확인"
  fi
fi

echo
echo "결과: PASS $PASS · FAIL $FAIL · WARN $WARN"
echo "Cache API 지속성 확인 가이드 (workers.dev)"
echo "  · 위 health 점검의 storage.edgeCache 로 caches.default 노출 여부를 먼저 본다."
echo "  · bash scripts/smoke-deploy.sh <배포 URL> --with-ratelimit-check 로 연속 경량 요청(400 invalid_url)을 보내"
echo "    429 rate_limited가 떠서 PASS가 나오면 요청 간 레이트리밋 카운터가 지속(Cache API 우선 → KV 폴백)되는 것이다."
echo "  · Cache API는 콜로(데이터센터) 단위 캐시라 다른 콜로에서는 카운터가 0부터 시작할 수 있다."
echo "    workers.dev에서 Cache API 저장이 실제로 되는지는 wrangler tail 로그·Cloudflare 대시보드로 확인하고,"
echo "    Cache API가 막혀 있으면 KV 폴백 키(rl:<ipHash>:<분>)로 지속되는지 확인한다."
echo "    RATE_LIMIT_PER_MIN 값이 프로브 횟수(최대 10회)보다 크면 429가 안 떠 WARN으로 남는다."
if [ "$FAIL" -gt 0 ]; then
  echo "스모크 실패 항목이 있습니다. 실제 Cloudflare 런타임 미검증 표기는 실측 통과 전까지 유지합니다."
  exit 1
fi
echo "스모크 통과 — 실제 런타임 실측 결과는 README 6-C 체크리스트에 기록하세요."
