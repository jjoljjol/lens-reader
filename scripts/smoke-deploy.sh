#!/usr/bin/env bash
# scripts/smoke-deploy.sh — 배포 후 실측 스모크 테스트 (읽기 전용·안전 호출 중심)
#
# 사용:
#   bash scripts/smoke-deploy.sh https://url-lens-reader.<account-subdomain>.workers.dev
#   bash scripts/smoke-deploy.sh https://url-lens-reader.pages.dev [--with-ai]
#   (로컬 확인) bash scripts/smoke-deploy.sh http://127.0.0.1:8787
#
# 기본 점검(안전):
#   GET  /api/health · / · /manifest.webmanifest · /sw.js · /api/없는경로(404)
#   OPTIONS /api/render(204) · POST without Origin(403 forbidden_origin)
#   POST /api/render 잘못된 lens(400 invalid_lens) · lens=custom 카트리지 누락(400 invalid_cartridge)
#   → AI·외부 fetch를 호출하지 않는다. 단, 잘못된 lens/custom 2회는 IP 분당 레이트리밋 슬롯을 2칸 사용한다(기본 6회/분).
# --with-ai (선택, 무료 Workers AI 호출 1회 · 예산 소모):
#   POST /api/render 에 테스트 fixture fact + researcher 렌즈 → 200·rendering 확인, X-Daily-Free-Remaining 헤더 확인.
#   같은 요청이 24h 캐시에 걸리면 헤더가 없을 수 있다(캐시 응답에는 한도 헤더 미포함).
#
# 종료 코드: FAIL이 1개 이상이면 1. WARN은 실패로 치지 않는다.
set -u

BASE=""
WITH_AI=0
for arg in "$@"; do
  case "$arg" in
    --with-ai) WITH_AI=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    http://*|https://*) BASE="$arg" ;;
    *) echo "알 수 없는 인자: $arg (도움말: --help)" >&2; exit 2 ;;
  esac
done

if [ -z "$BASE" ]; then
  echo "사용법: bash scripts/smoke-deploy.sh <배포 URL> [--with-ai]" >&2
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

# 8. 안전한 렌더 검증 (AI 호출 전 입력 검증 단계에서 거부 · 레이트리밋 슬롯 2칸)
printf '{"lens":"__smoke_unknown__","fact":{}}' > "$TMP/bad-lens.json"
http POST /api/render -H 'content-type: application/json' -H "origin: $BASE" --data-binary @"$TMP/bad-lens.json"
expect_code "POST /api/render 잘못된 lens" 400
expect_body "잘못된 lens → invalid_lens" '"error":"invalid_lens"'

printf '{"lens":"custom","fact":{}}' > "$TMP/bad-custom.json"
http POST /api/render -H 'content-type: application/json' -H "origin: $BASE" --data-binary @"$TMP/bad-custom.json"
expect_code "POST /api/render custom 카트리지 누락" 400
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

echo
echo "결과: PASS $PASS · FAIL $FAIL · WARN $WARN"
if [ "$FAIL" -gt 0 ]; then
  echo "스모크 실패 항목이 있습니다. 실제 Cloudflare 런타임 미검증 표기는 실측 통과 전까지 유지합니다."
  exit 1
fi
echo "스모크 통과 — 실제 런타임 실측 결과는 README 6-C 체크리스트에 기록하세요."
