# 혜안 WiseyE (URL Lens Reader) Android 앱 (Capacitor) — 빌드·배포 가이드

> 대상: `android/` (Capacitor 8.7.x) · 패키지 `com.aiorsi.lensreader` · 앱 이름 `혜안 WiseyE` · 버전 1.0 (versionCode 1)
> 이 문서는 로컬 빌드 머신(CachyOS 등 Arch 계열, Windows, macOS 모두 동일)에서 **디버그 APK 확인 → 릴리스 서명 AAB**까지 그대로 따라 할 수 있게 쓴 안내서다.

---

## 0. 한눈에

| 항목 | 값 |
|---|---|
| 앱 방식 | **Capacitor Android (네이티브 WebView) + APK 로컬 번들** — TWA 아님 |
| 패키지 ID | `com.aiorsi.lensreader` |
| 웹뷰 오리진 | `https://localhost` (Capacitor `androidScheme: "https"`, 기본 hostname `localhost`) |
| API 오리진 | `https://url-lens-reader.jbpark1121.workers.dev` (네이티브일 때만 `app.js`가 절대 URL 사용) |
| Capacitor 버전 | CLI 8.7.x — **Node.js ≥ 22** 필요 (Capacitor 9.x CLI는 Node ≥ 24 요구라 8.x로 고정) |
| Android SDK | `compileSdk 36` · `targetSdk 36` · `minSdk 24` (Android 15/16 edge-to-edge 강제 대응 포함) |
| 권한 | `INTERNET` **1개만** (카메라·위치·연락처·저장소 권한 0개) |
| 광고/추적 SDK | 없음 (Capacitor core/android/cli 외 플러그인 없음) |
| 평문 HTTP | 차단 (`usesCleartextTraffic="false"`, `allowMixedContent: false`) |
| 기기 백업 | 비활성 (`allowBackup="false"` — 기기 localStorage에 저장될 수 있는 BYO 키가 클라우드 백업으로 나가지 않게) |

---

## 1. 구조와 채택 방식 (방식 A: 로컬 번들 + API 오리진 분리)

```
[OS 공유 시트]  ACTION_SEND(text/plain)
      │  EXTRA_TEXT · EXTRA_SUBJECT
      ▼
MainActivity.onNewIntent()  ──  https://localhost/?text=…&title=…  (앱 오리진만 로드)
      ▼
WebView 번들 셸 (APK assets/public = public/ + CSP 1줄 패치)
      ▼  app.js → handleShareQuery() → ShareCore.parseShareQuery()  (기존 PWA 공유 시트 흐름 100% 동일)
apiUrl('/api/health') · apiUrl('/api/fact') · apiUrl('/api/render')
      ▼  Origin: https://localhost  (교차 오리진 → CORS preflight)
Cloudflare Worker  https://url-lens-reader.jbpark1121.workers.dev
      └─ ALLOWED_ORIGINS = "https://localhost" 정확 일치 1개만 허용 (와일드카드 없음)
```

### 방식 A vs 방식 B

| 기준 | **A. 로컬 번들 (채택)** | B. `server.url`로 라이브 URL 직접 로드 |
|---|---|---|
| 오프라인 첫 화면 | APK에 번들된 셸이 즉시 뜸(샘플·붙여넣기 체험 가능, API만 실패) | 네트워크가 없으면 흰 화면 · 오프라인 스플래시 없음 |
| 공유 시트 프라이버시 | 공유된 URL·텍스트가 기기 안 `https://localhost/?text=`로만 전달 → **호스팅 엣지 로그에 안 남음** | 원격 `GET /?text=` 로 실려 엣지·액세스 로그에 남음 |
| Worker 변경 | `ALLOWED_ORIGINS`에 `https://localhost` 정확 1개 추가 + **재배포 1회 필요**(4절) | 변경 0 |
| Play 심사(최소 기능성) | 번들 셸 + 네이티브 공유 시트 → 원격 웹뷰 래퍼 오해 적음 | "웹사이트를 WebView로 감싼 앱"으로 보이기 쉬움 |
| 업데이트 | UI·문구 변경은 APK 재빌드·스토어 업로드 필요. API·프롬프트·모델은 Worker 배포로 즉시 반영 | 웹만 고치면 앱 즉시 반영 |
| 보안 | 오리진이 고정(`https://localhost`) · 번들 파일은 서버에서 바뀔 수 없음 · CSP는 `'self'` + API 오리진 1개 | 오리진은 동일하나 원격 콘텐츠가 곧 앱 |

**결론:** 오프라인 셸 보장·공유 데이터가 엣지 로그에 남지 않는 점·Play 심사에서 네이티브 앱으로 인정받는 점이 커서 **A를 채택**했다. 대가는 Worker `ALLOWED_ORIGINS` 반영을 위한 재배포 1회와, UI를 바꿀 때 앱 업데이트가 필요하다는 점이다(서버 로직·프롬프트는 지금처럼 Worker 배포만으로 반영된다).

### 왜 `webDir`가 `public`이 아니라 `capacitor-web`인가

- 웹(PWA)은 같은 오리진 `/api/*`를 쓰므로 `public/index.html`의 CSP는 `connect-src 'self'` 그대로다(보안 회귀 테스트가 이 값을 지킨다).
- Android 앱은 `https://localhost`에서 번들을 열고 API만 `workers.dev`로 나가므로, WebView가 요청을 보내려면 번들 HTML의 CSP `connect-src`에 API 오리진이 **정확히 1개** 있어야 한다.
- 그래서 `npm run cap:web`(`scripts/build-capacitor-web.mjs`)이 `public/`을 **한 글자도 바꾸지 않고** `capacitor-web/`으로 복사한 뒤, 복사본 `index.html`의 CSP 한 줄에만 `https://url-lens-reader.jbpark1121.workers.dev`를 추가한다. `capacitor-web/`은 생성물이라 `.gitignore`에 있다.

### 새로 만진 파일

| 파일 | 역할 |
|---|---|
| `capacitor.config.json` | `appId`·`appName`·`webDir: capacitor-web`·`server.androidScheme: https`·디버깅/혼합콘텐츠 끔 |
| `scripts/build-capacitor-web.mjs` | `public/` → `capacitor-web/` 복사 + 번들 CSP 1줄 패치 (`ANDROID_API_ORIGIN` 상수) |
| `public/app.js` | `isNativeApp()`일 때만 API 오리진 사용(`probeApi`·`apiPost`), 네이티브는 서비스워커 등록 생략, 공유 안내 문구 분기. **웹 경로는 기존과 동일** |
| `wrangler.toml` | `ALLOWED_ORIGINS = "https://localhost"` (정확 일치 · 와일드카드 금지). 배포는 별도 |
| `android/app/src/main/AndroidManifest.xml` | `ACTION_SEND` + `DEFAULT` + `text/plain` 공유 시트, `singleTask`, `adjustResize`, cleartext 차단, `allowBackup=false`, `INTERNET`만 |
| `android/.../MainActivity.java` | 공유 인텐트 → `?text=&title=` 쿼리로 앱 오리진 로드(`onNewIntent`, 콜드·웜 스타트 공통) + edge-to-edge WindowInsets 패딩 |
| `android/app/build.gradle` | `android/key.properties`가 있을 때만 릴리스 서명 적용 |
| `android/.../res/*` | 브랜드 아이콘(어댑티브 전경·라운드)·스플래시 11종, `#6D448F` 배경 |
| `scripts/make-android-icons.py` | 위 리소스 재생성기(Pillow) |
| `tests/android-capacitor.test.mjs` | 설정·매니페스트·MainActivity·Worker 오리진·번들 CSP·문서 위생 테스트 |

---

## 2. 사전 조건 (빌드 머신)

1. **Node.js ≥ 22** (Capacitor 8 CLI 요구. Node 24 이상으로 올리면 `@capacitor/*` 9.x로 올릴 수 있지만 그땐 별도 회귀 테스트 필요)
2. **JDK 21** — Capacitor 8의 Android 라이브러리가 Java 21 소스 레벨로 컴파일된다. **JDK 17에서는 `invalid source release: 21`로 실패**하므로 반드시 21을 설치하고 `JAVA_HOME`을 잡는다.
   - Arch/CachyOS 예: `sudo pacman -S jdk21-openjdk` 후 `export JAVA_HOME=/usr/lib/jvm/java-21-openjdk`
3. **Android SDK** — Android Studio(권장) 또는 command-line tools
   - 필요한 항목: `platforms;android-36`, `build-tools;36.0.0`(이상), `platform-tools`
   - `ANDROID_HOME`(또는 `ANDROID_SDK_ROOT`) 환경 변수, 또는 `android/local.properties`에 `sdk.dir=...`(이 파일은 gitignore됨 — 커밋 금지)
4. (아이콘을 다시 만들 때만) Python 3 + Pillow

```bash
npm ci
npm test          # 113개 기존 + Android 뼈대 테스트 전부 통과해야 함
```

---

## 3. 빌드 단계

### 3.1 웹 번들 동기화 (**빌드 전에 매번**)

```bash
npm run cap:sync
# = npm run cap:web && npx cap sync android
#   1) public/ → capacitor-web/ 복사 + 번들 index.html CSP에 API 오리진 1개 추가
#   2) capacitor-web/ → android/app/src/main/assets/public 복사, capacitor.config.json 반영
```

- `android/app/src/main/assets/public`과 `android/app/src/main/assets/capacitor.config.json`은 생성물이라 gitignore에 있다. 새로 클론했거나 `public/`을 고쳤으면 **반드시 `npm run cap:sync`를 먼저 실행**한다.
- `npx cap sync android`를 직접 실행하면 `capacitor-web/`이 최신인지 보장되지 않는다 → `npm run cap:sync`를 쓴다.
- 아이콘·스플래시를 바꿀 때만: `npm run cap:icons` (Pillow로 `android/.../res` 재생성)

### 3.2 디버그 APK로 기기 확인

```bash
cd android
./gradlew assembleDebug
# 산출물: android/app/build/outputs/apk/debug/app-debug.apk

adb install -r app/build/outputs/apk/debug/app-debug.apk
```

기기에서 확인할 것:
- 앱 실행 → 상단바가 상태 표시줄에 가리지 않고, 하단 콘텐츠·입력창이 내비게이션 바에 가리지 않는가 (edge-to-edge 패딩)
- URL 입력 → 키보드가 올라올 때 입력창이 키보드 뒤로 숨지 않는가 (`adjustResize` + IME 인셋 패딩)
- Chrome에서 글을 열고 **공유 → 혜안 WiseyE** 선택 → 앱이 뜨자마자 URL이 채워지고 추출이 시작되는가 (웜 스타트에서 다시 공유해도 같은 동작)
- 긴 글을 공유 → 붙여넣기 칸에 채워지고 120자 이상이면 분석이 시작되는가
- 상태 배지가 "실서버 연결됨"으로 바뀌는가 → 안 바뀌고 403이면 **4절 Worker 재배포가 아직 안 된 것**
- 앱 아이콘(둥근/적응형)·스플래시가 브랜드(WiseyE 3색 그라디언트 `#be3a4c→#6d448f→#2d5da1` + 02 Mirror E 심볼)로 보이는가

### 3.3 릴리스 서명 AAB

**서명 키는 저장소 밖에 만든다. 키스토어·비밀번호는 절대 커밋·공유하지 않는다.**

1) 키스토어 생성 (한 번만, 안전한 백업 필수 — 업로드 키 분실 시 Play Console에서 재설정 절차 필요):

```bash
mkdir -p "$HOME/.keys/lens-reader"
keytool -genkeypair -v \
  -keystore "$HOME/.keys/lens-reader/lens-reader-release.jks" \
  -alias lens-reader -keyalg RSA -keysize 4096 -validity 10000
```

2) `android/key.properties` 작성 (gitignore에 등록돼 있음 — 커밋 금지):

```properties
storeFile=/home/<user>/.keys/lens-reader/lens-reader-release.jks
storePassword=<키스토어 비밀번호>
keyAlias=lens-reader
keyPassword=<키 비밀번호>
```

3) AAB 빌드:

```bash
cd android
./gradlew bundleRelease
# 산출물: android/app/build/outputs/bundle/release/app-release.aab
```

`android/key.properties`가 없으면 서명 없는 release 빌드가 나온다(디버그 빌드에는 영향 없음). `key.properties`가 있는데 비밀번호가 틀리면 Gradle이 바로 실패한다.

4) 확인:

```bash
jarsigner -verify -verbose -certs app/build/outputs/bundle/release/app-release.aab | tail -5
```

### 3.4 커밋 전 위생 체크

```bash
git status --short          # *.jks, *.keystore, key.properties, local.properties, assets/public이 보이면 안 됨
```

- `android/.gitignore`에 `*.jks`, `*.keystore`, `key.properties`가 등록돼 있다.
- 비밀번호·키는 채팅·이슈·PR 본문에도 쓰지 않는다. 비밀 관리 도구나 키 파일의 파일 권한(`chmod 600`)으로 보관한다.

---

## 4. Cloudflare Worker 설정 체크리스트 (방식 A 필수)

앱은 `Origin: https://localhost`로 Worker API를 부른다. Worker는 `ALLOWED_ORIGINS`에 **정확히 일치하는 오리진 하나만** 허용한다.

- [ ] `wrangler.toml`에 `ALLOWED_ORIGINS = "https://localhost"` — 이 저장소 변경에 포함됨 (와일드카드 `*` 금지, `http://localhost` 아님, `ALLOW_LOCAL_ORIGINS`는 운영 기본 `"false"` 유지)
- [ ] 운영 Worker **재배포 1회**: `npx wrangler deploy` (이 변경은 저장소 설정만 반영한 상태이며, 배포는 승인 후 별도 진행)
- [ ] 배포 후 preflight 확인:

```bash
curl -i -X OPTIONS https://url-lens-reader.jbpark1121.workers.dev/api/fact \
  -H 'Origin: https://localhost' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type,x-openrouter-key'
# 기대: 204 · access-control-allow-origin: https://localhost · allow-headers에 x-openrouter-key

curl -s -o /dev/null -w '%{http_code}\n' -X POST https://url-lens-reader.jbpark1121.workers.dev/api/fact \
  -H 'Origin: https://evil.example' -H 'content-type: application/json' -d '{"url":"https://example.com"}'
# 기대: 403
```

- 앱에서 `forbidden_origin`(403)이 보이면 ① Worker 재배포 전이거나 ② 웹뷰 오리진이 바뀐 것이다(오리진은 `https://localhost`여야 함).
- 나중에 Pages(pages.dev)나 커스텀 도메인을 추가하면 `ALLOWED_ORIGINS`에 그 오리진을 **쉼표로 명시**한다. 와일드카드·하위 도메인 패턴은 쓰지 않는다.

---

## 5. Google Play 비공개 테스트 체크리스트

### 앱 등록·출시

- [ ] Play Console에 앱 생성: 앱 이름 `혜안 WiseyE`, 기본 언어 한국어, 앱(게임 아님), 무료
- [ ] 패키지 ID `com.aiorsi.lensreader` 확인 (한 번 등록하면 변경 불가)
- [ ] AAB 업로드 → **Play App Signing**(업로드 키 = 위 3.3 키스토어)
- [ ] `versionCode`/`versionName`은 `android/app/build.gradle`에서 관리 — 업로드할 때마다 `versionCode` 증가
- [ ] targetSdk 36(Android 16) — Play 최신 요건 충족
- [ ] 스토어 등록 정보: 휴대폰 스크린샷 2장 이상, 512×512 앱 아이콘(Play용, `public/icons/icon-512.png` 사용 가능), 1024×500 피처 그래픽, 짧은 설명·전체 설명
- [ ] 비공개 테스트 트랙 생성 → 테스터 이메일 목록(또는 Google 그룹) 등록 → 초대 링크 배포 → 출시 노트 작성
- [ ] **TWA가 아니라 일반 Capacitor 네이티브 WebView 앱**이다 — 번들 셸이 APK에 들어 있고 OS 공유 시트(`ACTION_SEND`)를 네이티브로 받는다(원격 웹뷰 래퍼 아님)

### 앱 콘텐츠 선언

- [ ] **앱 액세스**: 로그인·계정 없음 → "모든 기능을 제한 없이 사용할 수 있음"
- [ ] **광고**: 앱에 광고 없음 (광고 SDK·수익화 SDK 0개)
- [ ] **콘텐츠 등급 설문**: 사용자가 지정한 공개 웹페이지를 읽어 요약하는 뉴스·정보·참고 앱. 사용자 간 소통·위치 공유·결제 없음
- [ ] **데이터 안전 섹션 초안** (제출 전 실제 동작과 한 번 더 대조):

  | 항목 | 신고 내용 |
  |---|---|
  | 수집하지 않는 데이터 | 이름·이메일·전화번호·계정·연락처·위치·사진·오디오·기기 식별자·결제 정보 — 무가입이며 어떤 식별자도 수집하지 않음 |
  | 앱 활동(사용자가 분석을 요청한 URL·텍스트) | 앱 기능 수행을 위해 HTTPS로 앱 서버(Cloudflare Workers)에 전송. **원문 본문·HTML은 저장하지 않음**, 구조화된 fact.json과 원문 메타는 최대 24시간 캐시 후 소멸, 계정·기기 식별자와 연결되지 않음. 판매·광고 목적의 제3자 공유 없음. AI 처리는 Cloudflare Workers AI(처리자) 또는 사용자 본인이 넣은 OpenRouter 키(BYO)로만 수행 |
  | BYO OpenRouter API 키 | 기본은 페이지 메모리에만 보관(창을 닫으면 삭제). 사용자가 "이 기기에 기억하기"를 켠 경우에만 기기 `localStorage`에 저장. 요청 1회성으로만 서버 중계, 서버 저장·로그 없음. 기기 클라우드 백업 비활성(`allowBackup=false`) |
  | 전송 중 암호화 | 예 — HTTPS(TLS)만 허용, 평문 HTTP 차단 |
  | 사용자 삭제 요청 | 계정이 없어 서버에 삭제할 사용자 데이터가 없음. 최근 본 글·저장된 키는 앱 안에서 또는 앱 데이터 삭제로 즉시 삭제 |
  | 추적·광고 | 없음 (광고·분석·추적 SDK 없음) |
  | 권한 | `INTERNET` 하나만 사용 |

- [ ] **개인정보처리방침 URL (필수 입력 항목)** — 공개 페이지 `public/privacy.html`을 추가했다(`docs/play-privacy-policy` PR, 머지·배포 후 **`https://url-lens-reader.jbpark1121.workers.dev/privacy.html`**로 공개). 위 데이터 안전 초안과 같은 내용(무가입·원문 미저장·24h 캐시·BYO 키 기기 저장·무료 한도 약 114회/일·공유 시트 차이·광고/추적 없음·문의처)을 담았으니 Play Console에는 배포 후 이 URL을 입력한다.

---

## 6. 로컬 검증 범위 · 알려진 한계

- 이 저장소에서 **실제 Gradle 빌드까지 확인했다** (JDK 21 Corretto · Android SDK platform 36 · build-tools 36.0.0 · Gradle 8.14.3 · Node 22, `--no-daemon`):
  - `./gradlew assembleDebug` → `app-debug.apk` (약 4.4 MB) 성공
  - `./gradlew bundleRelease` (서명 키 없이) → 서명 없는 `app-release.aab` (약 3.2 MB) 성공 — `key.properties`가 없을 때의 동작 확인
  - APK `aapt2 dump` 확인: `package com.aiorsi.lensreader` · `targetSdkVersion 36` · label `혜안 WiseyE` · `uses-permission INTERNET`만 · `launchMode=2(singleTask)` · `ACTION_SEND`+`DEFAULT`+`text/plain` · `usesCleartextTraffic=false` · `allowBackup=false` · `windowSoftInputMode=adjustResize`
  - APK에 번들된 `assets/public/index.html` CSP: `connect-src 'self' https://url-lens-reader.jbpark1121.workers.dev` · `app.js`에 `NATIVE_API_ORIGIN` 포함 · 브랜드 mipmap/splash 리소스 포함
  - 매니페스트 병합 시 androidx가 앱 전용 서명 권한 `com.aiorsi.lensreader.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`을 자동 추가한다(일반 권한 아님 · 사용자 동의 불필요).
- `npm test`(123개)가 `capacitor.config.json`·매니페스트·`MainActivity.java`·번들 CSP 생성·Worker 오리진 허용/거부·리소스 존재를 자동 검증한다.
- **아직 하지 않은 것**: 실제 기기/에뮬레이터 설치·실행(공유 시트 UI·edge-to-edge 여백·키보드 동작은 3.2 체크리스트로 실기 확인 필요), 서명 키 생성·서명된 AAB, Play Console 업로드, Worker 재배포(4절).
- 앱 UI·문구를 고치면 웹과 달리 `npm run cap:sync` → `versionCode` 증가 → AAB 재빌드·업로드가 필요하다. 서버 프롬프트·모델·API 로직은 `npx wrangler deploy`만으로 즉시 반영된다.
- 공유 시트로 받은 텍스트는 URL 쿼리로 앱 오리진에만 넘어간다(기기 밖·호스팅 로그로 나가지 않음). 20,000자(텍스트) / 200자(제목)로 잘라 전달하며, 이는 `public/share-core.js` 상한과 같다.
- 서비스 워커는 네이티브 앱에서 등록하지 않는다(셸이 이미 APK에 번들됨).
- Capacitor CLI 8.x는 Node 22에서 확인했다. Node 24+로 올리면 `@capacitor/*` 9.x 업그레이드를 검토할 수 있으며, 그때는 `npx cap sync` 후 재테스트가 필요하다.
