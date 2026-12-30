#!/usr/bin/env node
/* scripts/build-capacitor-web.mjs — Capacitor Android 번들용 웹 자산 생성기
 *
 * public/ (웹·PWA 원본)은 한 글자도 바꾸지 않고 capacitor-web/ 으로 복사한 뒤,
 * index.html 의 meta CSP 에서 connect-src 'self' 뒤에 Android 앱 API 오리진 하나만 추가한다.
 *
 * 왜 필요한가:
 *  - 웹(PWA)은 같은 오리진 /api/* 를 쓰므로 public/index.html CSP 는 connect-src 'self' 그대로다
 *    (tests/security-review.test.mjs 가 이 값을 지킨다).
 *  - Capacitor Android 앱은 APK 안에 번들된 페이지를 WebView 오리진 https://localhost 에서 열고
 *    API 는 https://url-lens-reader.jbpark1121.workers.dev 로 교차 오리진 호출한다.
 *    connect-src 에 그 오리진이 없으면 WebView 가 요청 자체를 막는다.
 *  - 와일드카드(*)는 쓰지 않는다. 정확히 일치하는 API 오리진 1개만 추가한다.
 *
 * 실행: npm run cap:web  (또는 npm run cap:sync 가 먼저 호출)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ANDROID_API_ORIGIN = 'https://url-lens-reader.jbpark1121.workers.dev';
export const DEFAULT_OUT = 'capacitor-web';
const CSP_NEEDLE = "connect-src 'self'";

export function buildCapacitorWeb({ root, outName = DEFAULT_OUT } = {}) {
  const repoRoot = root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const srcDir = path.join(repoRoot, 'public');
  const outDir = path.isAbsolute(outName) ? outName : path.join(repoRoot, outName);
  if (!fs.existsSync(path.join(srcDir, 'index.html'))) throw new Error('public/index.html 을 찾을 수 없습니다: ' + srcDir);

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(srcDir, outDir, { recursive: true });

  const indexPath = path.join(outDir, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const occurrences = html.split(CSP_NEEDLE).length - 1;
  if (occurrences !== 1) {
    throw new Error(`index.html 의 CSP "${CSP_NEEDLE}" 를 정확히 1곳 찾아야 합니다 (발견 ${occurrences}).`);
  }
  const patched = html.replace(CSP_NEEDLE, `${CSP_NEEDLE} ${ANDROID_API_ORIGIN}`);
  fs.writeFileSync(indexPath, patched, 'utf8');
  return { outDir, indexPath, apiOrigin: ANDROID_API_ORIGIN };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outDir, apiOrigin } = buildCapacitorWeb();
  const rel = path.relative(process.cwd(), outDir) || outDir;
  console.log(`[cap:web] ${rel} 생성 완료 · CSP connect-src 'self' + ${apiOrigin}`);
}
