#!/usr/bin/env python3
"""Playwright Chromium E2E 확인 + UI 스크린샷 (데스크톱 1440×960 · 모바일 390×844)

- scripts/dev-server.mjs 로 public/ + Worker API(목 AI) 를 로컬에서 띄워 확인한다.
- 산출물: screenshots/url_reader_desktop_v2.png, url_reader_mobile_v2.png
  (+ 보너스: url_reader_landing_desktop_v2.png / url_reader_landing_mobile_v2.png / url_reader_paste_mobile_v2.png)
  — SHOT_OUT 환경 변수로 출력 폴더를 바꿀 수 있다.
- 콘솔 에러 0 이 아니면 exit 1.

사용: PATH=<node bin>:$PATH python3 scripts/screenshot.py
"""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# 선택: Chromium 의존성 라이브러리가 별도 경로에 있으면 PLAYWRIGHT_LIBS_PATH(콜론 구분)로 지정한다
_extra_libs = os.environ.get('PLAYWRIGHT_LIBS_PATH', '')
if _extra_libs and Path(_extra_libs.split(':')[0]).is_dir():
    os.environ['LD_LIBRARY_PATH'] = _extra_libs + ':' + os.environ.get('LD_LIBRARY_PATH', '')

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(os.environ.get('SHOT_OUT') or (ROOT / 'screenshots')).resolve()
OUT.mkdir(parents=True, exist_ok=True)
PORT = int(os.environ.get('SHOT_PORT', '8795'))
NODE = os.environ.get('NODE_BIN') or 'node'


def wait_http(url, timeout=20):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            with urllib.request.urlopen(url, timeout=1) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def wait_fn(page, expr, arg=None, timeout=15000):
    page.wait_for_function(expr, arg=arg, timeout=timeout)


def wait_eval(page, expr, timeout=15.0):
    """CSP script-src 'self' 환경에서도 동작하는 폴링 (page.evaluate 사용)"""
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if page.evaluate(f'!!(' + expr + ')'):
                return True
        except Exception:
            pass
        time.sleep(0.1)
    raise TimeoutError('wait_eval timeout: ' + expr)


class QuietStatic(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    srv = subprocess.Popen(
        [NODE, str(ROOT / 'scripts/dev-server.mjs'), f'--port={PORT}'],
        cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    console_errors = []
    page_errors = []
    checks = {}
    downloads = []
    try:
        base = f'http://127.0.0.1:{PORT}'
        if not wait_http(base + '/api/health'):
            print('dev-server did not start')
            sys.exit(1)

        with sync_playwright() as p:
            browser = p.chromium.launch(args=['--no-sandbox'])

            # ───────────────────────── Desktop 1440×960 ─────────────────────────
            ctx = browser.new_context(viewport={'width': 1440, 'height': 960}, device_scale_factor=1, accept_downloads=True)
            page = ctx.new_page()
            page.on('console', lambda m: console_errors.append(m.text) if m.type == 'error' else None)
            page.on('pageerror', lambda e: page_errors.append(str(e)))

            # 랜딩(결과 없음)
            page.goto(base + '/', wait_until='networkidle')
            wait_fn(page, "document.querySelector('#apiStatus').classList.contains('online')")
            page.wait_for_timeout(400)
            page.screenshot(path=str(OUT / 'url_reader_landing_desktop_v2.png'))
            checks['landing_online_status'] = page.inner_text('#apiStatus .label')

            # 무료 AI 한도 안내(무료는 한도가 낮음 + 계속 쓰려면 OpenRouter API 키 설정) + BYO 패널 열기 버튼
            checks['landing_free_limit_note'] = page.inner_text('#freeLimitNote')
            checks['landing_free_limit_footer'] = page.inner_text('#freeLimitFooter')
            checks['landing_quota_pill'] = page.inner_text('#quotaPill')
            checks['landing_byo_summary'] = page.inner_text('#byoDetails summary')
            assert '무료 AI는 일일 한도가 낮습니다' in checks['landing_free_limit_note'], checks
            assert '전체 사용자 합산 약' in checks['landing_free_limit_note'] and '회/일' in checks['landing_free_limit_note'], checks
            assert 'OpenRouter API 키(BYO)' in checks['landing_free_limit_note'] and '계속 사용하시려면' in checks['landing_free_limit_note'], checks
            assert '기본은 페이지 메모리에만' not in checks['landing_free_limit_note'], checks
            assert '무료 AI는 일일 한도가 낮습니다' in checks['landing_free_limit_footer'], checks
            assert '계속 쓰려면 API 키' in checks['landing_quota_pill'] or '무료 변환' in checks['landing_quota_pill'], checks
            assert 'API 키 설정 (계속 쓰기)' in checks['landing_byo_summary'], checks
            page.click('#openByoBtn')
            page.wait_for_timeout(500)
            checks['landing_byo_open_focus'] = page.evaluate("document.querySelector('#byoDetails').open && document.activeElement && document.activeElement.id === 'byoKey'")
            assert checks['landing_byo_open_focus'], checks
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), 'desktop landing horizontal overflow'

            # 내장 샘플 로드
            page.goto(base + '/?sample=issue40', wait_until='networkidle')
            page.wait_for_selector('#result:not(.hidden) .lock-big')
            page.evaluate('window.scrollTo(0, 0)')
            page.wait_for_timeout(700)

            checks['desktop_engine'] = page.evaluate('window.__urlLens.state.engine')
            checks['desktop_lock_main'] = page.inner_text('#lockCard .lb-main')
            checks['desktop_lock_sub'] = page.inner_text('#lockCard .lb-sub')
            checks['desktop_ft_marks'] = page.evaluate("document.querySelectorAll('#articleBody mark.ft').length")
            checks['desktop_source_title'] = page.inner_text('#sourceStrip .source-title')
            checks['desktop_h1'] = page.inner_text('#articleBody h1')
            assert checks['desktop_engine'] == 'sample', checks
            assert '팩트 6/6 일치' in checks['desktop_lock_main'], checks
            assert '숫자·단위 11/11' in checks['desktop_lock_sub'], checks
            assert '조건 6/6' in checks['desktop_lock_sub'], checks
            assert '불확실성 4/4' in checks['desktop_lock_sub'], checks
            assert checks['desktop_ft_marks'] >= 11, checks
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), 'desktop horizontal overflow'

            # 리뷰 반영 UI: 검증 범위 · 압축 기준 · AI 재작성 고지/원문 링크 · 검증 환경 배지/푸터
            checks['desktop_lock_scope'] = page.inner_text('#lockScope')
            checks['desktop_compress'] = page.inner_text('#articleCompress')
            checks['desktop_ai_note'] = page.inner_text('#aiRewriteNote')
            checks['desktop_orig_link'] = page.get_attribute('#origLink', 'href')
            checks['desktop_env_flag'] = page.inner_text('#envFlag')
            checks['desktop_verify_status'] = page.inner_text('#verifyStatus')
            checks['desktop_result_note'] = page.inner_text('#resultNote')
            assert '검증 범위' in checks['desktop_lock_scope'] and '의미 반전' in checks['desktop_lock_scope'] and '미포함' in checks['desktop_lock_scope'], checks
            assert '수치·단위' in checks['desktop_lock_scope'], checks
            assert '생략·압축' in checks['desktop_compress'] and '남긴 것' in checks['desktop_compress'], checks
            assert 'AI 재작성' in checks['desktop_ai_note'] and '원문으로 돌아가기' in checks['desktop_ai_note'], checks
            assert checks['desktop_orig_link'].startswith('https://github.com/jjoljjol/my-homepage/issues/40'), checks
            assert '로컬·모의 검증' in checks['desktop_env_flag'] and '미검증' in checks['desktop_env_flag'], checks
            assert '로컬·모의 환경 검증 완료' in checks['desktop_verify_status'] and '실제 Cloudflare 런타임 미검증' in checks['desktop_verify_status'], checks
            assert '2027-01-05' in checks['desktop_verify_status'], checks
            assert 'Cloudflare' in checks['desktop_result_note'], checks

            page.screenshot(path=str(OUT / 'url_reader_desktop_v2.png'))

            # 렌즈 전환(샘플 → worker)
            page.click('.lens-tab[data-lens="worker"]')
            page.wait_for_timeout(350)
            checks['desktop_lens_after_click'] = page.evaluate('window.__urlLens.state.lens')
            checks['desktop_worker_lock'] = page.inner_text('#lockCard .lb-main')
            checks['desktop_worker_has_checklist'] = page.evaluate("document.querySelectorAll('#articleBody .a-check li').length")
            assert checks['desktop_lens_after_click'] == 'worker', checks
            assert '팩트 6/6 일치' in checks['desktop_worker_lock'], checks
            assert checks['desktop_worker_has_checklist'] >= 1, checks
            checks['desktop_worker_compress'] = page.inner_text('#articleCompress')
            assert '체크리스트' in checks['desktop_worker_compress'] and checks['desktop_worker_compress'] != checks['desktop_compress'], checks
            checks['desktop_worker_ai_note'] = page.inner_text('#aiRewriteNote')
            assert '바쁜 직장인' in checks['desktop_worker_ai_note'], checks

            # claim 클릭 → 본문 해당 토큰으로 점프/펄스
            page.click('.claim-item[data-claim-jump="C5"]')
            page.wait_for_timeout(450)
            checks['desktop_claim_pulse'] = page.evaluate("document.querySelectorAll('#articleBody mark.pulse').length")
            assert checks['desktop_claim_pulse'] == 1, checks

            # friendly 렌즈: 비유 1개가 별도 표시(〔비유〕 → .analogy / .analogy-tag)로 렌더된다 (리뷰 의견)
            page.click('.lens-tab[data-lens="friendly"]')
            page.wait_for_timeout(350)
            checks['desktop_friendly_analogy_count'] = page.evaluate("document.querySelectorAll('#articleBody .analogy').length")
            checks['desktop_friendly_analogy_tag'] = page.inner_text('#articleBody .analogy-tag')
            checks['desktop_friendly_lock_analogy'] = page.inner_text('#lockAnalogy')
            checks['desktop_friendly_compress'] = page.inner_text('#articleCompress')
            assert checks['desktop_friendly_analogy_count'] == 1, checks
            assert checks['desktop_friendly_analogy_tag'] == '비유', checks
            assert '1개' in checks['desktop_friendly_lock_analogy'], checks
            assert '비유 1개' in checks['desktop_friendly_compress'], checks

            # 다시 worker 렌즈로 돌아가 .md 내려받기 이름 확인
            page.click('.lens-tab[data-lens="worker"]')
            page.wait_for_timeout(350)

            # .md 내려받기
            with page.expect_download() as dl_info:
                page.click('[data-action="md"]')
            dl = dl_info.value
            downloads.append(dl.suggested_filename)
            checks['desktop_download_name'] = dl.suggested_filename
            assert dl.suggested_filename.startswith('url-lens-worker') and dl.suggested_filename.endswith('.md'), checks

            # research lens back to default for mobile? not needed
            ctx.close()

            # ───────────────────────── Mobile 390×844 ─────────────────────────
            mctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
            mpage = mctx.new_page()
            mpage.on('console', lambda m: console_errors.append('mobile: ' + m.text) if m.type == 'error' else None)
            mpage.on('pageerror', lambda e: page_errors.append('mobile: ' + str(e)))

            mpage.goto(base + '/?sample=issue40', wait_until='networkidle')
            mpage.wait_for_selector('#result:not(.hidden) .lock-big')
            mpage.evaluate('window.scrollTo(0, 0)')
            mpage.wait_for_timeout(700)
            checks['mobile_lock_main'] = mpage.inner_text('#lockCard .lb-main')
            checks['mobile_overflow'] = mpage.evaluate('document.documentElement.scrollWidth - window.innerWidth')
            checks['mobile_title'] = mpage.inner_text('#articleBody h1')
            checks['mobile_ft_marks'] = mpage.evaluate("document.querySelectorAll('#articleBody mark.ft').length")
            checks['mobile_lock_scope'] = mpage.inner_text('#lockScope')
            checks['mobile_compress'] = mpage.inner_text('#articleCompress')
            checks['mobile_ai_note'] = mpage.inner_text('#aiRewriteNote')
            assert '팩트 6/6 일치' in checks['mobile_lock_main'], checks
            assert checks['mobile_overflow'] <= 1, checks
            assert checks['mobile_ft_marks'] >= 11, checks
            assert '의미 반전' in checks['mobile_lock_scope'] and '남긴 것' in checks['mobile_compress'], checks
            assert '원문으로 돌아가기' in checks['mobile_ai_note'], checks
            mpage.screenshot(path=str(OUT / 'url_reader_mobile_v2.png'))

            # 랜딩(모바일)
            mpage.goto(base + '/', wait_until='networkidle')
            wait_fn(mpage, "document.querySelector('#apiStatus').classList.contains('online')")
            mpage.wait_for_timeout(400)
            checks['mobile_landing_overflow'] = mpage.evaluate('document.documentElement.scrollWidth - window.innerWidth')
            assert checks['mobile_landing_overflow'] <= 1, checks
            mpage.screenshot(path=str(OUT / 'url_reader_landing_mobile_v2.png'))

            # 붙여넣기 체험 (모바일)
            mpage.goto(base + '/?mode=paste', wait_until='networkidle')
            mpage.wait_for_timeout(300)
            mpage.click('#pasteDemoFill')
            checks['mobile_paste_len'] = mpage.evaluate("document.querySelector('#pasteInput').value.length")
            assert checks['mobile_paste_len'] > 120, checks
            mpage.click('#pasteSubmit')
            wait_fn(mpage, "window.__urlLens.state.engine === 'paste'")
            mpage.wait_for_selector('#result:not(.hidden) .lock-big')
            mpage.evaluate('window.scrollTo(0, 0)')
            mpage.wait_for_timeout(600)
            checks['mobile_paste_engine'] = mpage.evaluate('window.__urlLens.state.engine')
            checks['mobile_paste_claims'] = mpage.evaluate('window.__urlLens.state.fact.claims.length')
            checks['mobile_paste_lock'] = mpage.inner_text('#lockCard .lb-main')
            checks['mobile_paste_flags'] = mpage.inner_text('#resultFlags')
            checks['mobile_paste_overflow'] = mpage.evaluate('document.documentElement.scrollWidth - window.innerWidth')
            assert checks['mobile_paste_engine'] == 'paste', checks
            assert checks['mobile_paste_claims'] >= 3, checks
            assert '일치' in checks['mobile_paste_lock'], checks
            assert '로컬 규칙 렌더' in checks['mobile_paste_flags'], checks
            assert checks['mobile_paste_overflow'] <= 1, checks
            mpage.screenshot(path=str(OUT / 'url_reader_paste_mobile_v2.png'))

            # 붙여넣기 결과에서 렌즈 전환(로컬 렌더)
            mpage.click('.lens-tab[data-lens="friendly"]')
            mpage.wait_for_timeout(300)
            checks['mobile_paste_switch_lens'] = mpage.evaluate('window.__urlLens.state.lens')
            checks['mobile_paste_switch_marks'] = mpage.evaluate("document.querySelectorAll('#articleBody mark.ft').length")
            assert checks['mobile_paste_switch_lens'] == 'friendly', checks
            assert checks['mobile_paste_switch_marks'] >= 1, checks

            # 오프라인 모드(정적 서버만, API 없음): 내장 샘플은 그대로 동작하고 URL 입력은 오프라인 안내를 띄운다
            static = ThreadingHTTPServer(('127.0.0.1', 0), partial(QuietStatic, directory=str(ROOT / 'public')))
            s_port = static.server_address[1]
            threading.Thread(target=static.serve_forever, daemon=True).start()
            offline_console = []
            octx = browser.new_context(viewport={'width': 1280, 'height': 800})
            opage = octx.new_page()
            opage.on('console', lambda m: offline_console.append(m.text) if m.type == 'error' else None)
            opage.on('pageerror', lambda e: page_errors.append('offline: ' + str(e)))
            opage.goto(f'http://127.0.0.1:{s_port}/?sample=issue40', wait_until='networkidle')
            opage.wait_for_selector('#result:not(.hidden) .lock-big')
            opage.wait_for_timeout(500)
            checks['offline_status'] = opage.inner_text('#apiStatus .label')
            checks['offline_engine'] = opage.evaluate('window.__urlLens.state.engine')
            checks['offline_lock'] = opage.inner_text('#lockCard .lb-main')
            assert checks['offline_status'] == '로컬 체험 모드', checks
            assert checks['offline_engine'] == 'sample' and '팩트 6/6 일치' in checks['offline_lock'], checks
            opage.fill('#urlInput', 'https://example.com/article')
            opage.click('#urlSubmit')
            opage.wait_for_selector('#errorBox:not(.hidden)')
            checks['offline_error_has_actions'] = opage.evaluate("document.querySelectorAll('#errorBox [data-err-action]').length")
            checks['offline_error_code'] = opage.inner_text('#errorBox .err-code')
            assert checks['offline_error_code'] == 'offline' and checks['offline_error_has_actions'] >= 2, checks
            opage.click('#errorBox [data-err-action="paste"]')
            checks['offline_paste_prefilled'] = opage.evaluate("document.querySelector('#pasteInput').value.length")
            assert checks['offline_paste_prefilled'] > 120, checks
            # 오프라인에서는 /api/health 404 리소스 로그만 예상된다 (앱 오류 0)
            checks['offline_non_resource_console_errors'] = [e for e in offline_console if 'Failed to load resource' not in e]
            assert len(checks['offline_non_resource_console_errors']) == 0, checks
            octx.close()
            static.shutdown()

            # AI(서버) 모드 UI 흐름: /api/fact·/api/render 응답을 Playwright route로 가로채 주입해 화면 전환을 검증
            a_ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
            apage = a_ctx.new_page()
            apage.on('console', lambda m: console_errors.append('ai-flow: ' + m.text) if m.type == 'error' else None)
            apage.on('pageerror', lambda e: page_errors.append('ai-flow: ' + str(e)))
            apage.goto(base + '/?sample=issue40', wait_until='networkidle')
            apage.wait_for_selector('#result:not(.hidden) .lock-big')
            bundle = json.loads(apage.evaluate("JSON.stringify({fact: window.__urlLens.state.fact, rends: window.__urlLens.state.renderings, source: window.__urlLens.state.source})"))
            src = bundle['source']
            state_box = {'fact_calls': 0, 'render_lens': [], 'fail_next_fact': False}

            def handle_fact(route):
                state_box['fact_calls'] += 1
                if state_box['fail_next_fact']:
                    state_box['fail_next_fact'] = False
                    route.fulfill(status=429, content_type='application/json', body=json.dumps({'error': 'budget_exhausted', 'message': '오늘의 무료 AI 한도를 다 썼습니다. 내 OpenRouter 키로 계속하거나 매일 09:00(KST) 이후에 다시 시도하세요.'}, ensure_ascii=False))
                    return
                route.fulfill(status=200, content_type='application/json', body=json.dumps({'source': src, 'fact': bundle['fact'], 'meta': {'cached': False, 'mode': 'workers-ai', 'model': '@cf/openai/gpt-oss-20b', 'droppedCount': 0, 'version': '0.1.0'}}, ensure_ascii=False))

            def handle_render(route):
                req_json = json.loads(route.request.post_data or '{}')
                lens = req_json.get('lens', 'researcher')
                state_box['render_lens'].append(lens)
                route.fulfill(status=200, content_type='application/json', body=json.dumps({'rendering': bundle['rends'].get(lens, ''), 'analysis': None, 'lens': lens, 'meta': {'cached': False, 'mode': 'workers-ai', 'model': '@cf/openai/gpt-oss-20b', 'retried': False, 'gate': 'ok', 'note': None, 'calls': 1, 'version': '0.1.0'}}, ensure_ascii=False))

            apage.route('**/api/fact', handle_fact)
            apage.route('**/api/render', handle_render)
            apage.fill('#urlInput', 'https://news.example.com/story')
            apage.click('#urlSubmit')
            wait_eval(apage, "window.__urlLens.state.engine === 'ai' && !document.querySelector('#result').classList.contains('hidden')")
            apage.wait_for_timeout(300)
            checks['ai_flow_engine'] = apage.evaluate('window.__urlLens.state.engine')
            checks['ai_flow_lock'] = apage.inner_text('#lockCard .lb-main')
            checks['ai_flow_flags'] = apage.inner_text('#resultFlags')
            checks['ai_flow_note'] = apage.inner_text('#resultNote')
            checks['ai_flow_fact_calls'] = state_box['fact_calls']
            assert checks['ai_flow_engine'] == 'ai' and '팩트 6/6 일치' in checks['ai_flow_lock'], checks
            assert 'Workers AI' in checks['ai_flow_flags'] and 'Workers AI' in checks['ai_flow_note'], checks
            assert state_box['render_lens'] == ['researcher'], state_box
            # 렌즈 전환 → /api/render 재호출
            apage.click('.lens-tab[data-lens="worker"]')
            wait_eval(apage, "window.__urlLens.state.lens === 'worker' && !!window.__urlLens.state.renderings.worker")
            apage.wait_for_timeout(300)
            checks['ai_flow_render_lens'] = list(state_box['render_lens'])
            checks['ai_flow_worker_lock'] = apage.inner_text('#lockCard .lb-main')
            asserts_ok = ('worker' in state_box['render_lens']) and ('팩트 6/6 일치' in checks['ai_flow_worker_lock'])
            assert asserts_ok, checks
            # 예산 소진 오류 → BYO 키 입력 버튼 → 상세 열림·포커스
            state_box['fail_next_fact'] = True
            apage.fill('#urlInput', 'https://news.example.com/story2')
            apage.click('#urlSubmit')
            apage.wait_for_selector('#errorBox:not(.hidden) .err-code')
            checks['ai_flow_error_code'] = apage.inner_text('#errorBox .err-code')
            checks['ai_flow_error_hint'] = apage.inner_text('#errorBox .err-hint')
            checks['ai_flow_error_byo_btn'] = apage.inner_text('#errorBox [data-err-action="byo"]')
            assert checks['ai_flow_error_code'] == 'budget_exhausted', checks
            assert '무료 AI는 일일 한도가 낮습니다' in checks['ai_flow_error_hint'] and 'OpenRouter API 키(BYO)' in checks['ai_flow_error_hint'], checks
            assert 'API 키 설정 (계속 쓰기)' in checks['ai_flow_error_byo_btn'], checks
            apage.click('#errorBox [data-err-action="byo"]')
            apage.wait_for_timeout(600)
            checks['ai_flow_byo_open_focus'] = apage.evaluate("document.querySelector('#byoDetails').open && document.activeElement && document.activeElement.id === 'byoKey'")
            assert checks['ai_flow_byo_open_focus'], checks

            # 내 말투(custom) + BYO 키 없음: 서버 호출 없이 안내 카드 + BYO 키 입력란 열림·포커스
            renders_before_custom = list(state_box['render_lens'])
            apage.evaluate("window.__urlLens.openCartDialog(null)")
            apage.fill('#cartName', 'E2E 말투')
            apage.click('#cartSave')
            apage.wait_for_selector('#errorBox:not(.hidden) .err-code')
            checks['ai_flow_custom_error_code'] = apage.inner_text('#errorBox .err-code')
            checks['ai_flow_custom_error_msg'] = apage.inner_text('#errorBox .err-msg')
            apage.wait_for_timeout(600)
            checks['ai_flow_custom_byo_focus'] = apage.evaluate("document.querySelector('#byoDetails').open && document.activeElement && document.activeElement.id === 'byoKey'")
            checks['ai_flow_custom_no_request'] = (list(state_box['render_lens']) == renders_before_custom)
            assert checks['ai_flow_custom_error_code'] == 'custom_requires_byo', checks
            assert 'OpenRouter BYO 키 전용' in checks['ai_flow_custom_error_msg'], checks
            assert checks['ai_flow_custom_byo_focus'], checks
            assert checks['ai_flow_custom_no_request'], checks

            # 실서버(/api/health 가 실제 Workers AI) 연결 시: 실서버 배지로 바뀐다(모의 배지·문구는 사라짐)
            rctx = browser.new_context(viewport={'width': 1440, 'height': 900})
            rpage = rctx.new_page()
            rpage.on('console', lambda m: console_errors.append('real-server: ' + m.text) if m.type == 'error' else None)
            rpage.on('pageerror', lambda e: page_errors.append('real-server: ' + str(e)))

            def handle_health(route):
                route.fulfill(status=200, content_type='application/json', body=json.dumps({
                    'ok': True, 'name': 'AIorSI URL Lens Reader API', 'version': '0.3.0',
                    'ai': {'workersAi': True, 'model': '@cf/openai/gpt-oss-20b', 'openrouterDefaultModel': 'openai/gpt-4o-mini', 'byoProvider': 'openrouter'},
                    'storage': {'edgeCache': True, 'kv': True},
                    'limits': {'dailyFreeCallsApprox': 114, 'neuronsPerCall': 70, 'dailyNeuronBudget': 8000},
                    'time': '2026-12-30T01:00:00.000Z',
                }, ensure_ascii=False))

            rpage.route('**/api/health', handle_health)
            rpage.goto(base + '/?sample=issue40', wait_until='networkidle')
            rpage.wait_for_selector('#result:not(.hidden) .lock-big')
            wait_eval(rpage, "window.__urlLens.state.online && document.querySelector('#apiStatus').classList.contains('online')")
            rpage.wait_for_timeout(400)
            checks['real_status'] = rpage.inner_text('#apiStatus .label')
            checks['real_env_flag'] = rpage.inner_text('#envFlag')
            checks['real_verify_status'] = rpage.inner_text('#verifyStatus')
            checks['real_result_note'] = rpage.inner_text('#resultNote')
            checks['real_quota_pill'] = rpage.inner_text('#quotaPill')
            checks['real_free_approx'] = rpage.evaluate("document.querySelector('#freeLimitNote [data-free-approx]').textContent")
            assert checks['real_status'] == '실서버 연결됨', checks
            assert '실서버 연결됨 · Workers AI' in checks['real_env_flag'] and '미검증' not in checks['real_env_flag'], checks
            assert '실서버 연결됨 · Workers AI' in checks['real_verify_status'] and '로컬·모의 환경 검증 완료' not in checks['real_verify_status'], checks
            assert 'Cloudflare Workers 실서버' in checks['real_result_note'] and '미검증' not in checks['real_result_note'], checks
            assert '계속 쓰려면 API 키' in checks['real_quota_pill'] and '114' in checks['real_quota_pill'], checks
            assert checks['real_free_approx'] == '114', checks
            rctx.close()

            # 공유 시트 GET ?text= 로 열면 공유 로그 노출 안내(#shareNote)가 보인다
            spage = a_ctx.new_page()
            spage.on('console', lambda m: console_errors.append('share-flow: ' + m.text) if m.type == 'error' else None)
            spage.on('pageerror', lambda e: page_errors.append('share-flow: ' + str(e)))
            spage.goto(base + '/?text=' + urllib.parse.quote('공유 메모 테스트'), wait_until='networkidle')
            spage.wait_for_selector('#shareNote:not(.hidden)')
            checks['share_note'] = spage.inner_text('#shareNote')
            assert '호스팅 엣지·액세스 로그' in checks['share_note'], checks
            assert '직접 입력창에 붙여넣' in checks['share_note'], checks
            spage.close()
            a_ctx.close()

            mctx.close()
            browser.close()

        checks['console_errors'] = [e for e in console_errors if 'Failed to load resource' not in e]
        checks['expected_network_logs'] = [e for e in console_errors if 'Failed to load resource' in e]
        checks['page_errors'] = page_errors
        checks['downloads'] = downloads
        print(json.dumps(checks, ensure_ascii=False, indent=2))
        failed = (len(checks['console_errors']) > 0) or (len(page_errors) > 0)
        print('RESULT:', 'FAIL' if failed else 'PASS', f"(console_errors={len(checks['console_errors'])}, page_errors={len(page_errors)}, expected_network_logs={len(checks['expected_network_logs'])})")
        sys.exit(1 if failed else 0)
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=3)
        except Exception:
            srv.kill()


if __name__ == '__main__':
    main()
