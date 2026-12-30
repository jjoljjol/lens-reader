// tests/android-capacitor.test.mjs — Capacitor Android 뼈대(방식 A: 로컬 번들 + API 오리진 분리) 검증
// 대상: capacitor.config.json · 스크립트 · public/app.js 네이티브 분기 · AndroidManifest · MainActivity ·
//       Worker ALLOWED_ORIGINS(https://localhost 정확 일치) · 번들 CSP 생성 · 아이콘/스플래시 리소스
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import worker, { isOriginAllowed } from '../worker/src/index.js';
import { buildCapacitorWeb, ANDROID_API_ORIGIN } from '../scripts/build-capacitor-web.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(root, rel));

/* ── 1. Capacitor 설정 ─────────────────────────────────── */
test('capacitor.config.json: appId com.aiorsi.lensreader · appName 혜안 WiseyE · 방식 A(로컬 번들, server.url 없음)', () => {
  const cfg = JSON.parse(read('capacitor.config.json'));
  assert.equal(cfg.appId, 'com.aiorsi.lensreader');
  assert.equal(cfg.appName, '혜안 WiseyE');
  assert.equal(cfg.webDir, 'capacitor-web');
  assert.equal(cfg.server?.androidScheme, 'https');
  assert.equal(cfg.server?.url, undefined, 'server.url(방식 B) 사용 안 함');
  assert.equal(cfg.android?.allowMixedContent, false);
  assert.equal(cfg.android?.webContentsDebuggingEnabled, false);
});

test('package.json: Capacitor 최소 의존성만 · 광고/추적 SDK 없음 · cap 스크립트 등록', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.dependencies?.['@capacitor/core']);
  assert.ok(pkg.dependencies?.['@capacitor/android']);
  assert.ok(pkg.devDependencies?.['@capacitor/cli']);
  assert.equal(pkg.scripts['cap:web'], 'node scripts/build-capacitor-web.mjs');
  assert.match(pkg.scripts['cap:sync'], /npm run cap:web && npx cap sync android/);
  assert.match(pkg.scripts['cap:icons'], /scripts\/make-android-icons\.py/);
  // 불필요한 플러그인·광고/추적 SDK 금지
  const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
  for (const d of deps) {
    assert.ok(!/admob|firebase|analytics|applovin|unity-ads|facebook|adjust|amplitude|mixpanel/i.test(d), '광고/추적 SDK 금지: ' + d);
    if (d.startsWith('@capacitor/')) assert.ok(['@capacitor/core', '@capacitor/android', '@capacitor/cli'].includes(d), '최소 Capacitor 패키지만: ' + d);
  }
});

/* ── 2. 번들 CSP 생성기 (방식 A의 교차 오리진 허용) ─────── */
test('build-capacitor-web: public/ 원본 CSP는 그대로, 번들 index.html에만 정확한 API 오리진 1개를 connect-src에 추가', () => {
  const publicHtml = read('public/index.html');
  assert.match(publicHtml, /connect-src 'self';/, 'public CSP는 원래대로 connect-src self만');
  assert.ok(!publicHtml.includes(ANDROID_API_ORIGIN), 'public/index.html에는 workers.dev 오리진이 없어야 한다');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lens-cap-web-'));
  try {
    const outName = path.join(tmp, 'bundle');
    const { indexPath } = buildCapacitorWeb({ root, outName });
    const html = fs.readFileSync(indexPath, 'utf8');
    assert.ok(html.includes(`connect-src 'self' ${ANDROID_API_ORIGIN};`), '번들 CSP에 API 오리진 허용');
    assert.match(html, /connect-src 'self' https:\/\/url-lens-reader\.jbpark1121\.workers\.dev;/);
    assert.ok(!/connect-src[^;]*\*/.test(html), 'connect-src 와일드카드 금지');
    // 스크립트·스타일 등 나머지 자산은 그대로 복사
    for (const f of ['app.js', 'share-core.js', 'lens-core.js', 'styles.css', 'sw.js', 'manifest.webmanifest']) {
      assert.ok(fs.existsSync(path.join(outName, f)), '번들 자산 복사: ' + f);
    }
    assert.equal(fs.readFileSync(path.join(outName, 'app.js'), 'utf8'), read('public/app.js'), 'app.js 원본 그대로');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* ── 3. public/app.js 네이티브 분기 (웹 동작 무회귀) ────── */
test('app.js: Capacitor 네이티브일 때만 API 오리진 사용 · 웹은 기존 상대경로 /api/* 유지 · 네이티브는 SW 등록 생략', () => {
  const app = read('public/app.js');
  assert.ok(app.includes(`var NATIVE_API_ORIGIN = '${ANDROID_API_ORIGIN}';`), '빌드 스크립트의 CSP 오리진과 같은 상수');
  assert.match(app, /window\.Capacitor && typeof window\.Capacitor\.isNativePlatform === 'function' && window\.Capacitor\.isNativePlatform\(\)/);
  assert.match(app, /function apiUrl\(path\)\s*\{\s*return isNativeApp\(\) \? NATIVE_API_ORIGIN \+ path : path;\s*\}/);
  assert.ok(app.includes("fetch(apiUrl('/api/health')"), 'health 확인은 apiUrl 경유');
  assert.ok(app.includes('fetch(apiUrl(path)'), 'POST 요청은 apiUrl 경유');
  assert.ok(!/fetch\(NATIVE_API_ORIGIN/.test(app), '직접 하드코딩 호출 없음');
  // 네이티브에서는 서비스 워커 등록을 건너뛴다(웹 마커는 유지)
  const nativeGuard = app.indexOf('if (isNativeApp()) return;');
  const swRegister = app.indexOf("serviceWorker.register('./sw.js')");
  assert.ok(nativeGuard > -1 && swRegister > nativeGuard, 'SW 등록 전 네이티브 가드');
  // 공유 안내: 네이티브 문구 분기 + 웹 문구 보존
  assert.match(app, /이 기기 앱 안에서만 읽힙니다/);
  assert.match(app, /호스팅 엣지·액세스 로그에 남을 수 있습니다/);
});

/* ── 4. AndroidManifest: 공유 시트·최소 권한·HTTPS 전용 ── */
test('AndroidManifest: ACTION_SEND(text/plain) 공유 시트 · singleTask · cleartext 차단 · 권한은 INTERNET 하나만', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  // 공유 시트 intent-filter
  const shareBlock = manifest.match(/<intent-filter>[\s\S]*?android\.intent\.action\.SEND[\s\S]*?<\/intent-filter>/);
  assert.ok(shareBlock, 'ACTION_SEND intent-filter 존재');
  assert.match(shareBlock[0], /android\.intent\.category\.DEFAULT/);
  assert.match(shareBlock[0], /android:mimeType="text\/plain"/);
  // 런처 인텐트는 유지
  assert.match(manifest, /android\.intent\.action\.MAIN/);
  assert.match(manifest, /android\.intent\.category\.LAUNCHER/);
  assert.match(manifest, /android:launchMode="singleTask"/);
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  assert.match(manifest, /android:exported="true"/);
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:allowBackup="false"/);
  // 권한: INTERNET만
  const perms = [...manifest.matchAll(/<uses-permission[^>]*android:name="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(perms, ['android.permission.INTERNET']);
  for (const bad of ['CAMERA', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'READ_CONTACTS', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'RECORD_AUDIO']) {
    assert.ok(!manifest.includes(bad), '위험 권한 없음: ' + bad);
  }
});

/* ── 5. MainActivity: 공유 인텐트 전달 + edge-to-edge 인셋 ─ */
test('MainActivity.java: ACTION_SEND → ?text=&title= 쿼리로 앱 오리진에 로드 · onNewIntent · WindowInsets 패딩', () => {
  const java = read('android/app/src/main/java/com/aiorsi/lensreader/MainActivity.java');
  assert.match(java, /class MainActivity extends BridgeActivity/);
  assert.match(java, /public void onNewIntent\(Intent intent\)\s*\{\s*super\.onNewIntent\(intent\);/);
  assert.match(java, /Intent\.ACTION_SEND\.equals\(intent\.getAction\(\)\)/);
  assert.match(java, /intent\.getCharSequenceExtra\(Intent\.EXTRA_TEXT\)/);
  assert.match(java, /intent\.getCharSequenceExtra\(Intent\.EXTRA_SUBJECT\)/);
  // 앱 오리진(bridge.getAppUrl())만 대상 — 외부 URL 하드코딩 없음
  assert.match(java, /String baseUrl = bridge\.getAppUrl\(\);/);
  assert.match(java, /if \(!baseUrl\.endsWith\("\/"\)\) baseUrl = baseUrl \+ "\/";/, '쿼리 앞 경로를 / 로 정규화');
  assert.ok(!/loadUrl\("http/.test(java), '외부 URL 직접 로드 없음');
  assert.ok(!/https?:\/\/(?!localhost)/.test(java), 'MainActivity에 외부 오리진 하드코딩 없음');
  assert.match(java, /appendQueryParameter\("text"/);
  assert.match(java, /appendQueryParameter\("title"/);
  // share-core.js 상한과 일치
  assert.match(java, /MAX_SHARE_TEXT_CHARS = 20000/);
  assert.match(java, /MAX_SHARE_TITLE_CHARS = 200/);
  // edge-to-edge 보정
  assert.match(java, /WindowInsetsCompat\.Type\.systemBars\(\)/);
  assert.match(java, /WindowInsetsCompat\.Type\.displayCutout\(\)/);
  assert.match(java, /WindowInsetsCompat\.Type\.ime\(\)/);
  assert.match(java, /view\.setPadding\(insets\.left, insets\.top, insets\.right, insets\.bottom\)/);
  assert.match(java, /return WindowInsetsCompat\.CONSUMED;/);
  assert.match(java, /public void onConfigurationChanged\(Configuration newConfig\)/);
});

/* ── 6. Worker Origin 정책: https://localhost 정확 일치만 ── */
test('wrangler.toml ALLOWED_ORIGINS: Capacitor 오리진 https://localhost 정확히 1개 · 와일드카드/http 없음', () => {
  const toml = read('wrangler.toml');
  const m = toml.match(/^ALLOWED_ORIGINS\s*=\s*"([^"]*)"/m);
  assert.ok(m, 'ALLOWED_ORIGINS 설정 존재');
  const origins = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert.deepEqual(origins, ['https://localhost']);
  assert.ok(!m[1].includes('*'), '와일드카드 금지');
  assert.ok(!/http:\/\//.test(m[1]), 'http 오리진 금지');
  assert.match(toml, /^ALLOW_LOCAL_ORIGINS\s*=\s*"false"\s*$/m, '로컬 개발 오리진 스위치는 운영 기본 false 유지');
  // wrangler.toml 값이 실제 Worker 검증과 같은 규칙으로 동작하는지
  const env = { ALLOWED_ORIGINS: m[1] };
  assert.equal(isOriginAllowed('https://localhost', env), true);
  assert.equal(isOriginAllowed('https://localhost.evil.example', env), false, '접두·접미 일치 공격 거부');
  assert.equal(isOriginAllowed('https://evil.example', env), false);
  assert.equal(isOriginAllowed('http://localhost', env), false);
  assert.equal(isOriginAllowed('https://localhost:8443', env), false, '포트가 다른 오리진 거부');
});

test('Worker: 앱 오리진(https://localhost) preflight 허용 + 미등록 오리진 POST는 403 forbidden_origin', async () => {
  const toml = read('wrangler.toml');
  const allowed = toml.match(/^ALLOWED_ORIGINS\s*=\s*"([^"]*)"/m)[1];
  const env = { ALLOWED_ORIGINS: allowed, ALLOW_LOCAL_ORIGINS: 'false' };

  // 1) preflight(OPTIONS): 앱이 보내는 content-type + x-openrouter-key 허용
  const pre = await worker.fetch(new Request('https://url-lens-reader.jbpark1121.workers.dev/api/fact', {
    method: 'OPTIONS',
    headers: { origin: 'https://localhost', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-openrouter-key' },
  }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.match(pre.headers.get('access-control-allow-headers') || '', /x-openrouter-key/);
  assert.match(pre.headers.get('access-control-allow-methods') || '', /POST/);

  // 2) 미등록 오리진 POST → 403 (Origin 검증이 먼저)
  const denied = await worker.fetch(new Request('https://url-lens-reader.jbpark1121.workers.dev/api/fact', {
    method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"url":"https://example.com"}',
  }), env);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'forbidden_origin');

  // 3) 앱 오리진 POST → Origin 검증은 통과(이 테스트 env에는 KV/Cache 없음 → 레이트리밋 fail-closed 503)
  const passed = await worker.fetch(new Request('https://url-lens-reader.jbpark1121.workers.dev/api/fact', {
    method: 'POST', headers: { origin: 'https://localhost', 'content-type': 'application/json' }, body: '{"url":"https://example.com"}',
  }), env);
  assert.equal(passed.status, 503);
  assert.equal((await passed.json()).error, 'rate_limit_unavailable');
});

/* ── 7. Android 리소스·아이콘 ──────────────────────────── */
test('Android 리소스: 앱 이름 혜안 WiseyE · 브랜드 아이콘/스플래시 생성됨 · 기본 Capacitor 아이콘 벡터 제거', () => {
  const strings = read('android/app/src/main/res/values/strings.xml');
  assert.match(strings, /<string name="app_name">혜안 WiseyE<\/string>/);
  assert.match(strings, /<string name="title_activity_main">혜안 WiseyE<\/string>/);
  assert.match(strings, /<string name="package_name">com\.aiorsi\.lensreader<\/string>/);
  const bg = read('android/app/src/main/res/values/ic_launcher_background.xml');
  // WiseyE 3색 그라디언트(#be3a4c→#6d448f→#2d5da1) 중심 딥 플럼을 어댑티브 배경 단색으로 사용
  assert.match(bg, /#6D448F/);
  for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    for (const f of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
      assert.ok(exists(`android/app/src/main/res/mipmap-${d}/${f}`), `mipmap-${d}/${f}`);
    }
  }
  assert.ok(exists('android/app/src/main/res/drawable-port-xhdpi/splash.png'));
  assert.ok(exists('android/app/src/main/res/drawable-land-xxhdpi/splash.png'));
  assert.ok(exists('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml'));
  assert.ok(!exists('android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml'), '기본 Capacitor 전경 벡터 제거');
  assert.ok(exists('scripts/make-android-icons.py'), '아이콘 재생성 스크립트');
  // 런처 아이콘은 브랜드 그라데이션(인디고 계열) — 흰색 단색 기본 아이콘이 아님
  const png = fs.readFileSync(path.join(root, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'));
  assert.ok(png.length > 2000, '아이콘 PNG 존재');
});

/* ── 8. 빌드 문서 공개 위생 ─────────────────────────────── */
test('ANDROID_BUILD.md: 빌드·서명·Play 체크리스트 + 공개 위생(절대경로·실명·내부 정보 없음)', () => {
  const md = read('ANDROID_BUILD.md');
  for (const needle of [
    'npm run cap:sync', 'npx cap sync android', 'assembleDebug', 'bundleRelease', 'keystore',
    'key.properties', 'ALLOWED_ORIGINS', 'https://localhost', 'INTERNET', '데이터 안전', '개인정보처리방침',
    '비공개 테스트', 'com.aiorsi.lensreader', 'ACTION_SEND',
  ]) {
    assert.ok(md.includes(needle), 'ANDROID_BUILD.md 항목: ' + needle);
  }
  // 위생 검사(패턴은 조각으로 조립해 테스트 파일 자체가 금지 문자열을 담지 않게 한다)
  const absPathRx = new RegExp('/' + 'work' + 'space|/Users/|[A-Za-z]:\\\\');
  assert.ok(!absPathRx.test(md), '절대경로 없음');
  assert.ok(!/[A-Za-z0-9._%+-]+@(gmail|naver|kakao|daum)\./i.test(md), '개인 이메일 없음');
  assert.ok(!/C0[A-Z0-9]{8,}/.test(md), '슬랙 채널 ID 없음');
  assert.ok(!/\b1\d{9}\.\d{6}\b/.test(md), '스레드 ts 없음');
  const agentNamesRx = new RegExp(['\uD30C\uD2F0\uAE00', '\uB6F1\uC4F0', 'Bu' + 'ffy', '\uC548\uD2F0\uADF8\uB798\uBE44\uD2F0'].join('|'));
  assert.ok(!agentNamesRx.test(md), '내부 에이전트·도구 호칭 없음');
  // 새 코드/설정 파일에도 절대경로 없음
  for (const rel of ['android/app/src/main/java/com/aiorsi/lensreader/MainActivity.java', 'android/app/src/main/AndroidManifest.xml', 'scripts/build-capacitor-web.mjs', 'capacitor.config.json']) {
    assert.ok(!absPathRx.test(read(rel)), '절대경로 없음: ' + rel);
  }
});
