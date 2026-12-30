#!/usr/bin/env bash
# scripts/deploy-preflight.sh — Cloudflare workers.dev / pages.dev 테스트 배포 전 읽기 전용 점검
# 로그인·배포·KV 생성 등 외부 상태를 바꾸는 일은 하지 않는다. wrangler.toml·정적 자산·감시 파일만 검사한다.
# 사용: bash scripts/deploy-preflight.sh
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

PASS=0
BLOCK=0
WARN=0

ok()   { PASS=$((PASS + 1)); printf '  [OK]   %s\n' "$1"; }
bad()  { BLOCK=$((BLOCK + 1)); printf '  [BLOCK] %s\n' "$1"; }
warn() { WARN=$((WARN + 1)); printf '  [WARN] %s\n' "$1"; }

# TOML 섹션(헤더 한 줄부터 다음 [ 로 시작하는 줄 전까지) 추출
section() {
  awk -v h="$1" '$0 == h { f = 1; next } /^\[/ { f = 0 } f { print }' wrangler.toml
}
has_line() { printf '%s\n' "$1" | grep -Eq "$2"; }

echo "== 1. wrangler.toml =="
if [ ! -f wrangler.toml ]; then
  bad "wrangler.toml 파일이 없습니다"
else
  ok "wrangler.toml 존재"

  if has_line "$(cat wrangler.toml)" '^previews[[:space:]]*=[[:space:]]*\{[[:space:]]*\}'; then
    ok "previews = { } (Workers Previews 필수 블록 · 비어 있으면 fail-closed 미리보기)"
  else
    bad "previews = { } 블록이 없습니다 — PR 미리보기(Workers Builds wrangler preview)가 실패합니다"
  fi

  if has_line "$(cat wrangler.toml)" '^workers_dev[[:space:]]*=[[:space:]]*true'; then
    ok "workers_dev = true (workers.dev 테스트 주소 생성)"
  else
    bad "workers_dev = true 가 아닙니다"
  fi

  if grep -Eq '^[[:space:]]*(routes|custom_domain)[[:space:]]*=' wrangler.toml || grep -Eq '^[[:space:]]*\[\[routes\]\]' wrangler.toml; then
    bad "routes/custom_domain 설정이 있습니다 — 2027-01-05 AdSense 재확인 전까지 커스텀 도메인은 보류"
  else
    ok "커스텀 도메인 routes/custom_domain 없음 (보류 원칙 유지)"
  fi

  MAIN="$(awk -F'"' '/^main[[:space:]]*=/{ print $2; exit }' wrangler.toml)"
  if [ -n "$MAIN" ] && [ -f "$MAIN" ]; then ok "main = $MAIN 실재"; else bad "main Worker 진입점 파일을 찾을 수 없습니다: ${MAIN:-미지정}"; fi

  CMP="$(awk -F'"' '/^compatibility_date[[:space:]]*=/{ print $2; exit }' wrangler.toml)"
  TODAY="$(date -u +%Y-%m-%d)"
  if printf '%s' "$CMP" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' && [ ! "$CMP" \> "$TODAY" ]; then
    ok "compatibility_date = $CMP (오늘 $TODAY 이전)"
  else
    bad "compatibility_date가 없거나 잘못됨/미래 날짜: '${CMP}'"
  fi

  ASSETS="$(section '[assets]')"
  if has_line "$ASSETS" '^directory[[:space:]]*=[[:space:]]*"\./public"' && [ -d public ]; then ok "[assets] directory = ./public"; else bad "[assets] directory = \"./public\" 설정/public 폴더 확인 필요"; fi
  if has_line "$ASSETS" '^binding[[:space:]]*=[[:space:]]*"ASSETS"'; then ok "[assets] binding = ASSETS"; else bad "[assets] binding = \"ASSETS\" 필요"; fi
  if has_line "$ASSETS" '^run_worker_first[[:space:]]*=[[:space:]]*true'; then ok "[assets] run_worker_first = true (/api/* 우선 + 정적 응답 보안 헤더)"; else bad "[assets] run_worker_first = true 필요"; fi

  AIB="$(section '[ai]')"
  if has_line "$AIB" '^binding[[:space:]]*=[[:space:]]*"AI"'; then ok "[ai] binding = AI (Workers AI 무료 경로)"; else bad "[ai] binding = \"AI\" 필요"; fi

  KVS="$(section '[[kv_namespaces]]')"
  KVID="$(printf '%s\n' "$KVS" | awk -F'"' '/^id[[:space:]]*=/{ print $2; exit }')"
  if has_line "$KVS" '^binding[[:space:]]*=[[:space:]]*"CACHE"'; then ok "[[kv_namespaces]] binding = CACHE"; else bad "[[kv_namespaces]] binding = \"CACHE\" 필요"; fi
  if printf '%s' "$KVID" | grep -Eq '^[0-9a-f]{32}$'; then
    ok "KV namespace id 채워짐"
  else
    bad "KV namespace id가 아직 플레이스홀더입니다 — 'npx wrangler login' 후 'npx wrangler kv namespace create CACHE' 출력의 id를 wrangler.toml에 넣으세요 (현재: ${KVID:-없음})"
  fi

  VARS="$(section '[vars]')"
  if has_line "$VARS" '^ALLOW_LOCAL_ORIGINS[[:space:]]*=[[:space:]]*"false"'; then ok "ALLOW_LOCAL_ORIGINS = \"false\" (운영 기본값)"; else bad "ALLOW_LOCAL_ORIGINS 운영 기본값 \"false\" 유지 필요"; fi

  ALLOWED="$(printf '%s\n' "$VARS" | awk -F'"' '/^ALLOWED_ORIGINS[[:space:]]*=/{ print $2; exit }')"
  if [ -z "$ALLOWED" ]; then
    ok "ALLOWED_ORIGINS 비어 있음 (workers.dev 같은 오리진은 자동 허용)"
    warn "pages.dev로 배포한다면 ALLOWED_ORIGINS에 그 Pages 오리진(https://<project>.pages.dev)을 넣어야 합니다"
  else
    ok "ALLOWED_ORIGINS = $ALLOWED"
  fi
fi

echo "== 2. 정적 자산·감시 파일 =="
for f in public/index.html public/styles.css public/app.js public/sw.js public/manifest.webmanifest public/icons/icon-192.png public/icons/icon-512.png; do
  if [ -f "$f" ]; then ok "정적 자산: $f"; else bad "정적 자산 누락: $f"; fi
done
if [ -f public/_headers ]; then ok "public/_headers (pages.dev용 보안 헤더)"; else warn "public/_headers 없음 — pages.dev 정적 응답에 보안 헤더가 붙지 않음"; fi
if [ -f 'functions/api/[[path]].js' ]; then ok "functions/api/[[path]].js (pages.dev same-origin /api 프록시)"; else warn "functions/api/[[path]].js 없음 — pages.dev 배포 시 /api 프록시 불가"; fi

echo "== 3. 배포 도구 =="
if command -v wrangler >/dev/null 2>&1 || [ -x node_modules/.bin/wrangler ]; then
  ok "wrangler CLI 설치 감지"
else
  warn "wrangler CLI가 이 환경에 설치되어 있지 않습니다 — 'npm ci' 후 npx wrangler ... 사용 (드라이런은 로그인 없이 가능)"
fi

echo
echo "결과: OK ${PASS} · BLOCK ${BLOCK} · WARN ${WARN}"
if [ "$BLOCK" -gt 0 ]; then
  echo "배포 전에 BLOCK 항목을 먼저 해결하세요."
  exit 1
fi
echo "배포 전 점검 통과 — 실제 배포는 사용자 확인 후 진행합니다."
