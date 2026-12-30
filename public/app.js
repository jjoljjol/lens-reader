/* public/app.js — AIorSI URL Lens Reader 클라이언트
 * - 서버(Worker) 연결 시: POST /api/fact → POST /api/render (전체 파이프라인, 원문 텍스트는 응답에 없음)
 * - 서버 없이: 내장 샘플(Special Column #40) + 직접 붙여넣기(규칙 기반 fact/로컬 렌더) 체험
 * - 렌더링은 전부 escape하는 자체 markdown-lite 렌더러 (원시 HTML 금지)
 */
(function () {
  'use strict';

  var Core = window.LensCore;
  var FL = Core.FactLock;
  var CARTS = (window.CARTRIDGES && window.CARTRIDGES.cartridges) || [];
  var SAMPLES = window.URL_LENS_SAMPLES || {};
  var ShareCore = window.ShareCore || null;
  var CustomCart = window.CustomCart || null;
  var LensHistory = window.LensHistory || null;

  function getStorage() { try { return window.localStorage; } catch (e) { return null; } }

  // BYO 키 보관 정책은 byo-store.js가 담당: 기본은 페이지 메모리(창을 닫으면 삭제),
  // "이 기기에 기억하기" 체크박스를 켜고 저장한 경우에만 localStorage에 보관한다.
  var BYO = (window.ByoStore)
    ? window.ByoStore.createStore({ storage: getStorage() })
    : null;
  // 내 말투 카트리지(로컬 저장 전용) · 최근 본 글 메타데이터(원문 본문 미저장) — 각각 별도 localStorage 키
  var CUSTOM = CustomCart ? CustomCart.createStore({ storage: getStorage() }) : null;
  var HISTORY = LensHistory ? LensHistory.createStore({ storage: getStorage() }) : null;
  var THEME_KEY = 'urlLens.theme';

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var state = {
    online: false,
    health: null,
    mode: 'url',
    source: null,
    fact: null,
    lens: (CARTS[0] && CARTS[0].id) || 'researcher',
    renderings: {},
    engine: null, // 'sample' | 'ai' | 'paste'
    meta: null,
    loading: false,
    highlight: true,
    lastUrl: '',
    compare: false,
    compareView: 'lens', // 'lens' | 'source' (모바일 탭)
    theme: 'auto', // 'auto' | 'light' | 'dark'
    customCarts: [],
    quota: { remaining: null, limit: null }
  };

  function isCustomLens(id) { return typeof id === 'string' && id.indexOf('custom:') === 0; }

  function customCartById(tabId) {
    if (!isCustomLens(tabId)) return null;
    var cid = tabId.slice(7);
    for (var i = 0; i < state.customCarts.length; i++) {
      if (state.customCarts[i].id === cid) return state.customCarts[i];
    }
    return null;
  }

  function cartById(id) {
    for (var i = 0; i < CARTS.length; i++) if (CARTS[i].id === id) return CARTS[i];
    var def = customCartById(id);
    if (def && CustomCart) {
      var cart = CustomCart.toCartridge(def);
      if (cart) return cart;
    }
    return CARTS[0];
  }
  function currentCart() { return cartById(state.lens); }
  function currentRendering() { return state.renderings[state.lens] || ''; }
  function reloadCustomCarts() {
    state.customCarts = CUSTOM ? CUSTOM.list() : [];
    // 삭제된 커스텀 카트리지를 가리키고 있으면 첫 기본 렌즈로 되돌린다
    if (isCustomLens(state.lens) && !customCartById(state.lens)) {
      state.lens = (CARTS[0] && CARTS[0].id) || 'researcher';
    }
  }
  function isLocalPreview() {
    if (state.engine === 'paste') return true;
    if (state.engine === 'sample' && isCustomLens(state.lens)) return true;
    return false;
  }
  function outputLabel() { return isLocalPreview() ? '로컬 규칙 렌더 (AI 아님)' : 'AI 재작성'; }

  /* ── rich text: escape + Fact-Lock 하이라이트 ───────────── */
  function richText(raw, cart) {
    raw = String(raw == null ? '' : raw);
    var fact = state.fact;
    var spans = FL.findFactSpans(raw, fact);
    var bad = FL.findUnregistered(raw, spans, fact);
    var ban = FL.findBanned(raw, cart);
    var items = [];
    var i;
    if (state.highlight) {
      for (i = 0; i < spans.length; i++) {
        items.push({ start: spans[i].start, end: spans[i].end, cls: 'ft', claim: spans[i].claim, title: 'fact.json · ' + spans[i].claim + ' · ' + spans[i].token });
      }
    }
    for (i = 0; i < bad.length; i++) items.push({ start: bad[i].start, end: bad[i].end, cls: 'bad', title: 'fact.json에 없는 숫자: ' + bad[i].text });
    for (i = 0; i < ban.length; i++) items.push({ start: ban[i].start, end: ban[i].end, cls: 'ban', title: '카트리지 금지어: ' + ban[i].word });

    items.sort(function (a, b) { return a.start - b.start || (b.end - b.start) - (a.end - a.start); });
    var chosen = [];
    for (i = 0; i < items.length; i++) {
      var it = items[i];
      var hit = false;
      for (var c = 0; c < chosen.length; c++) {
        if (it.start < chosen[c].end && it.end > chosen[c].start) { hit = true; break; }
      }
      if (!hit) chosen.push(it);
    }
    chosen.sort(function (a, b) { return a.start - b.start; });

    var out = '', pos = 0;
    for (i = 0; i < chosen.length; i++) {
      var m = chosen[i];
      out += esc(raw.slice(pos, m.start));
      out += '<mark class="' + m.cls + '"' + (m.claim ? ' data-claim="' + esc(m.claim) + '"' : '') +
             ' title="' + esc(m.title) + '">' + esc(raw.slice(m.start, m.end)) + '</mark>';
      pos = m.end;
    }
    out += esc(raw.slice(pos));
    return out.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  }

  /* ── markdown-lite → blocks (프로토타입 렌더러 이식) ────── */
  function parseBlocks(md) {
    var lines = String(md || '').replace(/\r/g, '').split('\n');
    var blocks = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }
      if (/^###\s+/.test(line)) { blocks.push({ t: 'h3', text: line.replace(/^###\s+/, '') }); i++; continue; }
      if (/^##\s+/.test(line)) { blocks.push({ t: 'h2', text: line.replace(/^##\s+/, '') }); i++; continue; }
      if (/^#\s+/.test(line)) { blocks.push({ t: 'h1', text: line.replace(/^#\s+/, '') }); i++; continue; }
      if (/^---+$/.test(line.trim())) { blocks.push({ t: 'hr' }); i++; continue; }
      if (/^\|.*\|\s*$/.test(line)) {
        var rows = [];
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) {
          var cells = lines[i].trim().slice(1, -1).split('|').map(function (s) { return s.trim(); });
          var sep = true;
          for (var ci = 0; ci < cells.length; ci++) if (!/^:?-{2,}:?$/.test(cells[ci])) sep = false;
          if (!sep) rows.push(cells);
          i++;
        }
        blocks.push({ t: 'table', rows: rows });
        continue;
      }
      if (/^>\s?/.test(line)) {
        var bufq = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { bufq.push(lines[i].replace(/^>\s?/, '').trim()); i++; }
        blocks.push({ t: 'quote', text: bufq.join(' ') });
        continue;
      }
      if (/^-\s+\[( |x|X)\]\s+/.test(line)) {
        var citems = [];
        while (i < lines.length && /^-\s+\[( |x|X)\]\s+/.test(lines[i])) {
          var cm = lines[i].match(/^-\s+\[( |x|X)\]\s+(.*)$/);
          citems.push({ text: cm[2], checked: cm[1].toLowerCase() === 'x' });
          i++;
        }
        blocks.push({ t: 'check', items: citems });
        continue;
      }
      if (/^-\s+/.test(line)) {
        var uitems = [];
        while (i < lines.length && /^-\s+/.test(lines[i]) && !/^-\s+\[/.test(lines[i])) {
          uitems.push(lines[i].replace(/^-\s+/, '').trim()); i++;
        }
        blocks.push({ t: 'ul', items: uitems });
        continue;
      }
      if (/^\d+\.\s+/.test(line)) {
        var oitems = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          oitems.push(lines[i].replace(/^\d+\.\s+/, '').trim()); i++;
        }
        blocks.push({ t: 'ol', items: oitems });
        continue;
      }
      var bufp = [];
      while (i < lines.length && lines[i].trim() && !/^(#|>|\||-|\d+\.\s|---)/.test(lines[i].trim())) {
        bufp.push(lines[i].trim()); i++;
      }
      if (bufp.length) blocks.push({ t: 'p', text: bufp.join(' ') });
      else i++;
    }
    return blocks;
  }

  var ANALOGY_LEAD_RX = /^\s*〔\s*비유\s*〕\s*/;
  function richBlockText(text, cart) {
    var t = String(text == null ? '' : text);
    if (ANALOGY_LEAD_RX.test(t)) {
      return '<span class="analogy-tag">비유</span> ' + richText(t.replace(ANALOGY_LEAD_RX, ''), cart);
    }
    return richText(t, cart);
  }

  function blockHtml(b, cart) {
    switch (b.t) {
      case 'h1': return '<h1 class="a-h1">' + richText(b.text, cart) + '</h1>';
      case 'h2': return '<h2 class="a-h2">' + richText(b.text, cart) + '</h2>';
      case 'h3': return '<h3 class="a-h3">' + richText(b.text, cart) + '</h3>';
      case 'p': {
        var isAnalog = ANALOGY_LEAD_RX.test(b.text);
        if (isAnalog) return '<p class="analogy">' + richBlockText(b.text, cart) + '</p>';
        return '<p>' + richText(b.text, cart) + '</p>';
      }
      case 'hr': return '<hr>';
      case 'quote': return '<blockquote class="a-quote">' + richBlockText(b.text, cart) + '</blockquote>';
      case 'ul': return '<ul>' + b.items.map(function (t) {
        return '<li' + (ANALOGY_LEAD_RX.test(t) ? ' class="analogy"' : '') + '>' + richBlockText(t, cart) + '</li>';
      }).join('') + '</ul>';
      case 'ol': return '<ol>' + b.items.map(function (t) {
        return '<li' + (ANALOGY_LEAD_RX.test(t) ? ' class="analogy"' : '') + '>' + richBlockText(t, cart) + '</li>';
      }).join('') + '</ol>';
      case 'check': return '<ul class="a-check">' + b.items.map(function (it) {
        return '<li><span class="cbox">' + (it.checked ? '☑' : '☐') + '</span><span>' + richText(it.text, cart) + '</span></li>';
      }).join('') + '</ul>';
      case 'table': {
        var rows = b.rows.map(function (cells, ri) {
          return '<tr>' + cells.map(function (c) {
            return (ri === 0 ? '<th>' : '<td>') + richText(c, cart) + (ri === 0 ? '</th>' : '</td>');
          }).join('') + '</tr>';
        }).join('');
        return '<div class="tblwrap"><table class="a-table">' + rows + '</table></div>';
      }
    }
    return '';
  }

  function renderArticleHtml(md, cart) {
    return parseBlocks(md).map(function (b) { return blockHtml(b, cart); }).join('');
  }

  /* ── 상태 표시 · 토스트 ─────────────────────────────────── */
  /* 실서버(Cloudflare Workers AI) 판별: /api/health 의 ai.workersAi=true 는 로컬 dev-server 목 AI도
   * true 이므로, 모델 이름이 목(mock-heuristic · dev-server)이 아닐 때만 실서버로 본다. */
  var FREE_DAILY_APPROX_DEFAULT = 114;
  function freeDailyApprox() {
    var lim = (state.health && state.health.limits) || {};
    var n = Number(lim.dailyFreeCallsApprox);
    return (n > 0) ? n : FREE_DAILY_APPROX_DEFAULT;
  }
  function freeLimitNotice() {
    return '무료 AI는 일일 한도가 낮습니다(전체 사용자 합산 약 ' + freeDailyApprox() + '회/일). 계속 사용하시려면 OpenRouter API 키(BYO)를 설정해 주세요.';
  }
  function isRealWorkersAi() {
    var h = state.health || {};
    var ai = h.ai || {};
    if (!state.online || !ai.workersAi) return false;
    var m = String(ai.model || '');
    if (!m || /mock|dev-server|heuristic/i.test(m)) return false;
    return true;
  }
  function syncFreeLimitText() {
    var els = document.querySelectorAll('[data-free-approx]');
    var n = String(freeDailyApprox());
    for (var i = 0; i < els.length; i++) els[i].textContent = n;
  }
  function renderVerifyStatus() {
    var box = $('#verifyStatus');
    if (!box) return;
    if (isRealWorkersAi()) {
      var model = (state.health && state.health.ai && state.health.ai.model) || 'Workers AI';
      box.innerHTML =
        '<div class="vs-row ok"><span class="vs-dot" aria-hidden="true"></span><span class="vs-text"><b>실서버 연결됨 · Workers AI</b> — Cloudflare Workers <code>/api/health</code> 실응답 확인 · 무료 경로 모델 <code>' + esc(model) + '</code> · KV/캐시 바인딩 활성</span></div>' +
        '<div class="vs-row pending"><span class="vs-dot" aria-hidden="true"></span><span class="vs-text"><b>커스텀 도메인 보류</b> — <code>reader.aicelllab.com</code> 연결은 2027-01-05 AdSense 재확인 이후로 보류(기본 테스트 배포는 <code>workers.dev</code>/<code>pages.dev</code>).</span></div>';
      return;
    }
    box.innerHTML =
      '<div class="vs-row ok"><span class="vs-dot" aria-hidden="true"></span><span class="vs-text"><b>로컬·모의 환경 검증 완료</b> — Node 단위·통합 테스트(목 fetch/KV/AI) + Playwright E2E(dev-server 목 AI) 통과</span></div>' +
      '<div class="vs-row pending"><span class="vs-dot" aria-hidden="true"></span><span class="vs-text"><b>실제 Cloudflare 런타임 미검증</b> — HTMLRewriter 추출 · Workers AI/OpenRouter 실호출 · DoH · KV는 배포 후 첫 E2E로 실측 예정. 커스텀 도메인 <code>reader.aicelllab.com</code> 연결은 2027-01-05 AdSense 재확인 이후로 보류(기본 테스트 배포는 <code>workers.dev</code>/<code>pages.dev</code>).</span></div>';
  }
  function renderStatus() {
    var el = $('#apiStatus');
    var real = isRealWorkersAi();
    el.className = 'status-pill ' + (state.online ? 'online' : 'offline');
    el.querySelector('.label').textContent = real ? '실서버 연결됨' : (state.online ? '로컬 모의 서버' : '로컬 체험 모드');
    el.title = real
      ? ('Cloudflare Workers 실서버 연결 · Workers AI 무료 경로 모델 ' + ((state.health && state.health.ai && state.health.ai.model) || '-'))
      : (state.online ? '로컬 dev-server(목 AI) 연결 — 실서버 아님' : '서버 없이 내장 샘플·텍스트 붙여넣기 체험만 동작합니다');
    renderQuota();
    renderVerifyStatus();
    syncFreeLimitText();
  }

  /* 일일 무료 변환 남은 횟수 슬롯: 서버 헤더(실수치) → 서버 예산 기반 추정 → 오프라인 안내 배지
   * 무료 한도가 낮다는 점과 계속 쓰려면 OpenRouter API 키(BYO)를 설정해야 한다는 안내를 늘 함께 둔다. */
  function renderQuota() {
    var el = $('#quotaPill');
    if (!el) return;
    if (!state.online) {
      el.className = 'quota-pill offline';
      el.textContent = '로컬 체험 · 무료 한도 없음';
      el.title = '서버 미연결: 내장 샘플·텍스트 붙여넣기 체험은 무료 변환 횟수를 쓰지 않습니다';
      return;
    }
    if (state.quota && state.quota.remaining != null) {
      el.className = 'quota-pill live';
      el.textContent = '오늘 무료 변환 ' + state.quota.remaining + '회 남음 · 계속 쓰려면 API 키';
      el.title = freeLimitNotice() + ' (무료 Workers AI 경로 기준, 하루 약 ' + (state.quota.limit != null ? state.quota.limit : freeDailyApprox()) + '회 추정 · OpenRouter BYO 키는 별도)';
      return;
    }
    var lim = (state.health && state.health.limits) || {};
    if (lim.dailyFreeCallsApprox) {
      el.className = 'quota-pill';
      el.textContent = '무료 변환 하루 최대 약 ' + lim.dailyFreeCallsApprox + '회 · 계속 쓰려면 API 키';
      el.title = freeLimitNotice() + ' (서버 일일 Neurons 예산 기준 추정 · 실제 남은 횟수는 첫 무료 변환 후 표시)';
    } else {
      el.className = 'quota-pill';
      el.textContent = '무료 한도 확인 중';
      el.title = freeLimitNotice();
    }
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2300);
  }

  /* ── 진행 표시 ──────────────────────────────────────────── */
  var STEP_DEFS = [
    { key: 'extract', label: '원문 추출' },
    { key: 'fact', label: 'fact 잠금' },
    { key: 'render', label: '렌즈 렌더' },
    { key: 'lock', label: 'Fact-Lock 대조' }
  ];

  function showProgress(phase) {
    var box = $('#progress');
    box.classList.remove('hidden');
    var activeIdx = phase === 'fact' ? 1 : 3;
    $('#progressTitle').textContent = phase === 'fact'
      ? '원문을 읽고 fact.json으로 잠그는 중…'
      : '고른 렌즈로 다시 쓰고 Fact-Lock으로 대조하는 중…';
    $('#progressSteps').innerHTML = STEP_DEFS.map(function (s, i) {
      var cls = i < activeIdx ? 'done' : (i === activeIdx ? 'active' : '');
      return '<span class="pstep ' + cls + '">' + (i < activeIdx ? '✓ ' : (i === activeIdx ? '● ' : '')) + esc(s.label) + '</span>';
    }).join('');
  }
  function hideProgress() { $('#progress').classList.add('hidden'); }

  /* ── 에러 카드 ──────────────────────────────────────────── */
  var ERR_TITLES = {
    offline: '서버 연결이 없어 URL 읽기를 켤 수 없습니다',
    invalid_url: 'URL을 확인해 주세요',
    blocked_protocol: '허용되지 않는 URL 형식입니다',
    blocked_url: '허용되지 않는 URL입니다',
    blocked_port: '허용되지 않는 포트입니다',
    ssrf_blocked: '내부망 주소는 읽을 수 없습니다',
    robots_disallowed: '원문 사이트가 수집을 허용하지 않습니다',
    robots_unavailable: 'robots.txt를 확인할 수 없습니다',
    noai_meta: '이 페이지는 AI·검색 사용을 거부합니다',
    unreadable_content: '원문 본문을 읽지 못했습니다',
    upstream_blocked: '원문이 접근을 거부했습니다',
    upstream_http: '원문 서버 오류입니다',
    timeout: '원문 응답이 제한 시간을 넘었습니다',
    too_large: '원문이 너무 큽니다',
    too_many_redirects: '리다이렉트가 너무 많습니다',
    not_html: 'HTML 문서가 아닙니다',
    blocked_domain: '옵트아웃된 도메인입니다',
    rate_limited: '요청이 너무 잦습니다',
    budget_exhausted: '오늘의 무료 AI 한도를 다 썼습니다 — API 키를 설정하면 계속 쓸 수 있습니다',
    custom_requires_byo: '내 말투 AI 렌더는 OpenRouter BYO 키 전용입니다',
    ai_unavailable: '무료 AI 경로가 연결되지 않았습니다',
    ai_error: 'AI 처리 중 문제가 있었습니다',
    invalid_key: 'OpenRouter 키를 확인해 주세요',
    no_facts: '잠글 수치를 찾지 못했습니다',
    paste_short: '붙여넣은 글이 너무 짧습니다',
    paste_long: '붙여넣은 글이 너무 깁니다',
    network: '서버에 연결하지 못했습니다',
    forbidden_origin: '허용되지 않은 출처입니다'
  };

  function showError(err) {
    var box = $('#errorBox');
    box.classList.remove('hidden');
    var code = (err && err.code) || '';
    var msg = (err && err.message) || '알 수 없는 오류가 발생했습니다.';
    var actions = [];
    if (state.lastUrl && /^https?:/i.test(state.lastUrl)) {
      actions.push('<a class="btn ghost small" href="' + esc(state.lastUrl) + '" target="_blank" rel="noopener noreferrer">원문 열기 ↗</a>');
    }
    if (code === 'offline') {
      actions.push('<button type="button" class="btn primary small" data-err-action="sample">📄 예시로 보기</button>');
      actions.push('<button type="button" class="btn ghost small" data-err-action="paste">📋 텍스트 붙여넣기</button>');
    } else if (code === 'budget_exhausted' || code === 'ai_unavailable' || code === 'ai_rate_limited' || code === 'ai_credit' || code === 'invalid_key' || code === 'custom_requires_byo') {
      actions.push('<button type="button" class="btn primary small" data-err-action="byo">🔑 API 키 설정 (계속 쓰기)</button>');
      actions.push('<button type="button" class="btn ghost small" data-err-action="sample">📄 예시로 보기</button>');
    } else {
      actions.push('<button type="button" class="btn ghost small" data-err-action="sample">📄 예시로 보기</button>');
    }
    var byoHint = (code === 'budget_exhausted' || code === 'ai_unavailable' || code === 'custom_requires_byo' || code === 'ai_rate_limited' || code === 'ai_credit' || code === 'invalid_key')
      ? '<p class="err-hint">💡 ' + esc(freeLimitNotice()) + '</p>'
      : '';
    box.innerHTML =
      '<div class="err-ico" aria-hidden="true">' + (code === 'offline' ? '📴' : '⚠️') + '</div>' +
      '<div class="err-main">' +
        '<div class="err-title">' + esc(ERR_TITLES[code] || '처리하지 못했습니다') + (code ? '<span class="err-code">' + esc(code) + '</span>' : '') + '</div>' +
        '<p class="err-msg">' + esc(msg) + '</p>' +
        byoHint +
        (actions.length ? '<div class="err-actions">' + actions.join('') + '</div>' : '') +
      '</div>';
  }
  function clearError() {
    var b = $('#errorBox');
    b.classList.add('hidden');
    b.innerHTML = '';
  }

  /* ── 내 말투(custom) AI 렌더 BYO 게이트 ──────────────────
   * 원격 URL의 custom 렌즈 AI 렌더는 OpenRouter BYO 키 전용이다(전역 무료 예산 보호).
   * 키가 없으면 서버 호출 전에 깔끔한 안내를 띄우고 BYO 키 입력란을 열어 포커스한다.
   */
  function hasByoKey() {
    var el = $('#byoKey');
    return !!(el && (el.value || '').trim());
  }
  function openByoPanel() {
    var d = $('#byoDetails');
    if (d) d.open = true;
    if (d && d.scrollIntoView) d.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(function () { var k = $('#byoKey'); if (k && k.focus) k.focus(); }, 350);
  }
  function promptCustomRequiresByo() {
    showError({
      code: 'custom_requires_byo',
      message: '내 말투 AI 렌더는 OpenRouter BYO 키 전용입니다. ' + freeLimitNotice() + ' OpenRouter 키를 입력한 뒤 다시 시도해 주세요.'
    });
    openByoPanel();
  }

  /* Capacitor Android 앱 전용 API 오리진 — 웹(PWA)은 같은 오리진의 /api/* 를 그대로 쓴다.
   * 앱은 로컬 번들(오리진 https://localhost)을 열기 때문에 API만 workers.dev로 보낸다.
   * scripts/build-capacitor-web.mjs의 CSP connect-src 허용 값과 반드시 같아야 한다. */
  var NATIVE_API_ORIGIN = 'https://url-lens-reader.jbpark1121.workers.dev';

  function isNativeApp() {
    try {
      return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
    } catch (e) { return false; }
  }

  function apiUrl(path) {
    return isNativeApp() ? NATIVE_API_ORIGIN + path : path;
  }

  /* 공유 시트(GET ?url=&text=&title=)로 받은 요청 안내 — 호스팅 엣지·액세스 로그에 남을 수 있음 */
  function showShareNotice() {
    var el = $('#shareNote');
    if (!el) return;
    if (isNativeApp()) {
      el.textContent = '📲 공유 시트로 전달된 URL·텍스트는 이 기기 앱 안에서만 읽힙니다. 원격 AI로 렌즈를 만들면 원문 수집을 위해 서버가 해당 URL을 방문하며, 직접 입력창에 붙여넣은 텍스트는 원격 AI를 호출하지 않으면 서버로 보내지 않습니다.';
    } else {
      el.textContent = '📲 공유 시트로 전달된 URL·텍스트는 요청 주소(GET ?url=&text=&title=)에 실려 호스팅 엣지·액세스 로그에 남을 수 있습니다. 민감한 비공개 텍스트는 직접 입력창에 붙여넣어 주세요.';
    }
    el.classList.remove('hidden');
  }

  /* ── API 통신 ───────────────────────────────────────────── */
  async function probeApi() {
    if (location.protocol === 'file:') { state.online = false; renderStatus(); return; }
    try {
      var ctrl = new AbortController();
      var t = setTimeout(function () { ctrl.abort(); }, 2500);
      var res = await fetch(apiUrl('/api/health'), { headers: { accept: 'application/json' }, signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) { state.online = false; renderStatus(); return; }
      var data = await res.json();
      if (data && data.ok) { state.online = true; state.health = data; }
    } catch (e) { state.online = false; }
    renderStatus();
  }

  async function apiPost(path, body, timeoutMs) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 45000);
    var headers = { 'content-type': 'application/json', accept: 'application/json' };
    var keyEl = $('#byoKey');
    var key = keyEl ? (keyEl.value || '').trim() : '';
    if (key) {
      headers['x-openrouter-key'] = key;
      var modelEl = $('#byoModel');
      if (modelEl && (modelEl.value || '').trim() && body && typeof body === 'object') {
        body = Object.assign({}, body, { model: modelEl.value.trim() });
      }
      var provEl = $('#byoProvider');
      var baseEl = $('#byoBaseUrl');
      if (provEl && provEl.value === 'custom' && baseEl && (baseEl.value || '').trim()) {
        headers['x-byo-base-url'] = baseEl.value.trim();
      }
    }
    try {
      var res = await fetch(apiUrl(path), { method: 'POST', headers: headers, body: JSON.stringify(body), signal: ctrl.signal });
      // 무료 경로 응답이 남은 일일 무료 변환 횟수 헤더를 주면 즉시 UI 슬롯에 반영한다
      var rem = (res.headers && res.headers.get) ? res.headers.get('x-daily-free-remaining') : null;
      if (rem !== null && /^\d+$/.test(rem)) {
        var limH = res.headers.get('x-daily-free-limit');
        state.quota = {
          remaining: Number(rem),
          limit: (limH !== null && /^\d+$/.test(limH)) ? Number(limH) : state.quota.limit
        };
        renderQuota();
      }
      var data = null;
      try { data = await res.json(); } catch (e) { data = null; }
      if (!res.ok) {
        var err = new Error((data && data.message) || ('요청에 실패했습니다 (' + res.status + ')'));
        err.code = (data && data.error) || ('http_' + res.status);
        err.status = res.status;
        throw err;
      }
      return data;
    } catch (e) {
      if (e && e.name === 'AbortError') {
        var te = new Error('응답이 오래 걸려 요청을 취소했습니다. 잠시 후 다시 시도해 주세요.');
        te.code = 'timeout';
        throw te;
      }
      if (e instanceof TypeError) {
        var ne = new Error('서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
        ne.code = 'network';
        throw ne;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  function pickSource(s) {
    s = s || {};
    return { url: s.url, title: s.title, site: s.site, host: s.host, byline: s.byline, published: s.published, lang: s.lang };
  }

  /* ── 결과 렌더 ──────────────────────────────────────────── */
  function scrollToResult() {
    var el = $('#result');
    if (!el) return;
    var top = el.getBoundingClientRect().top + window.scrollY - 76;
    try { window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' }); } catch (e) { window.scrollTo(0, Math.max(0, top)); }
  }

  function renderSourceStrip() {
    var s = state.source || {};
    var isSample = state.engine === 'sample';
    var isPaste = state.engine === 'paste';
    var hasUrl = s.url && /^https?:\/\//i.test(s.url);
    var bits = [];
    if (s.host) bits.push('<b>' + esc(s.host) + '</b>');
    if (s.byline) bits.push(esc(s.byline));
    if (s.published) bits.push(esc(String(s.published).slice(0, 10)));
    if (s.lang) bits.push('원문 언어 ' + esc(s.lang));
    if (s.readingMinutes) bits.push('약 ' + esc(s.readingMinutes) + '분');
    if (s.charCount) bits.push('본문 ' + Number(s.charCount).toLocaleString('ko-KR') + '자');
    var tag = isSample ? '<span class="source-tag sample">📄 내장 샘플</span>'
      : (isPaste ? '<span class="source-tag paste">📋 붙여넣은 텍스트</span>'
        : '<span class="source-tag">자동 추출</span>');
    var link = hasUrl ? '<a class="btn ghost small" href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">원문 읽기 ↗</a>' : '';
    $('#sourceStrip').innerHTML =
      '<div class="source-main">' +
        '<div class="source-kicker">원문 · Original</div>' +
        '<div class="source-title">' + esc(s.title || s.site || '원문') + '</div>' +
        '<div class="source-meta">' + bits.join(' · ') + '</div>' +
      '</div>' +
      '<div class="source-actions">' + tag + link + '</div>';
  }

  function renderLensTabs() {
    var tabs = CARTS.map(function (c, i) {
      var active = c.id === state.lens;
      return '<button type="button" role="tab" aria-selected="' + active + '" class="lens-tab' + (active ? ' active' : '') +
        '" data-lens="' + esc(c.id) + '" title="단축키 ' + (i + 1) + '"' + (state.loading ? ' disabled' : '') + '>' +
        '<span class="emoji" aria-hidden="true">' + esc(c.emoji) + '</span>' + esc(c.name) + '</button>';
    });
    state.customCarts.forEach(function (def) {
      var tabId = 'custom:' + def.id;
      var active = tabId === state.lens;
      tabs.push('<button type="button" role="tab" aria-selected="' + active + '" class="lens-tab lens-custom' + (active ? ' active' : '') +
        '" data-lens="' + esc(tabId) + '" title="내 말투 · 단축키 5 (AI 렌더는 OpenRouter BYO 키 전용)"' + (state.loading ? ' disabled' : '') + '>' +
        '<span class="emoji" aria-hidden="true">' + esc(def.emoji || '✍️') + '</span>' + esc(def.name) + '</button>');
    });
    tabs.push('<button type="button" class="lens-tab lens-add" data-cart-edit="new" title="내 말투 카트리지 만들기">＋ 내 말투</button>');
    if (isCustomLens(state.lens)) {
      tabs.push('<button type="button" class="lens-tab lens-edit" data-cart-edit="current" title="지금 고른 내 말투 편집">✎ 편집</button>');
    }
    $('#lensTabs').innerHTML = tabs.join('');
  }

  function renderArticle() {
    var cart = currentCart();
    var md = currentRendering();
    if (!cart || !md) return;
    var analysis = FL.analyze(md, cart, state.fact);
    var src = state.source || {};
    var hasUrl = src.url && /^https?:\/\//i.test(src.url);
    var originLink = hasUrl
      ? '<a class="orig-link" id="origLink" href="' + esc(src.url) + '" target="_blank" rel="noopener noreferrer">원문으로 돌아가기 ↗</a>'
      : '<span class="orig-none">원문은 붙여넣은 텍스트입니다</span>';
    // 로컬 규칙 렌더(붙여넣기 체험 · 샘플에서의 내 말투 미리보기)는 AI 재작성이라고 표기하지 않는다
    var localPreview = isLocalPreview();
    var badge = localPreview ? '로컬 규칙 렌더' : 'AI 재작성';
    var badgeNote = localPreview
      ? '이 본문은 AI가 다시 쓴 글이 아니라, 수치가 든 문장을 규칙으로 배열한 미리보기입니다. 원문이 본체입니다.'
      : '이 본문은 AI가 ‘' + esc(cart.name) + '’ 말투로 다시 쓴 글입니다. 원문이 본체입니다.';
    $('#articleHead').innerHTML =
      '<div class="ah-lens"><span class="ah-emoji" aria-hidden="true">' + esc(cart.emoji) + '</span>' +
        '<div><div class="ah-name">' + esc(cart.name) + '</div><div class="ah-tag">' + esc(cart.tagline) + '</div></div></div>' +
      '<div class="ah-actions">' +
        '<label class="toggle"><input type="checkbox" data-action="highlight"' + (state.highlight ? ' checked' : '') + '> 팩트 하이라이트</label>' +
        '<button type="button" class="btn ghost small" data-action="share" title="AI 재작성·검증 범위·원문 URL 포함 공유용 Markdown 복사">📤 공유용 복사</button>' +
        '<button type="button" class="btn ghost small" data-action="copy">📋 복사</button>' +
        '<button type="button" class="btn ghost small" data-action="md">⬇ .md</button>' +
      '</div>' +
      '<div class="ah-ainote" id="aiRewriteNote">' +
        '<span class="ai-badge">' + badge + '</span>' +
        '<span>' + badgeNote + '</span>' +
        originLink +
      '</div>';
    var comp = cart.compression || {};
    var drops = (comp.drops || []).join(' · ');
    var keeps = (comp.keeps || []).join(' · ');
    $('#articleCompress').innerHTML =
      '<span class="cmp-title">이 렌즈가 줄인 것</span>' +
      (drops ? '<span class="cmp-item drop"><b>생략·압축</b> ' + esc(drops) + '</span>' : '') +
      (keeps ? '<span class="cmp-item keep"><b>남긴 것</b> ' + esc(keeps) + '</span>' : '');
    var legend =
      '<span><mark class="ft">파랑</mark> 팩트 잠금 토큰</span>' +
      '<span><mark class="bad">빨강</mark> 미출처 숫자</span>' +
      '<span><mark class="ban">노랑</mark> 카트리지 금지어</span>' +
      '<span>· Fact-Lock ' + esc(analysis.status === 'ok' ? '통과' : (analysis.status === 'warn' ? '스타일 경고' : '불일치')) + '</span>';
    if (cart.rules && cart.rules.analogy) {
      legend += '<span class="legend-analogy"><span class="analogy-tag">비유</span> 비유 문장 — 원문 의미를 바꾸지 않기 위한 별도 표시</span>';
    }
    $('#articleLegend').innerHTML = legend;
    $('#articleBody').innerHTML = renderArticleHtml(md, cart);
  }

  function renderArticleSkeleton() {
    $('#articleHead').innerHTML =
      '<div class="ah-lens"><span class="ah-emoji" aria-hidden="true">' + esc(currentCart().emoji) + '</span>' +
        '<div><div class="ah-name">' + esc(currentCart().name) + '</div><div class="ah-tag">Fact-Lock을 대조하며 다시 쓰는 중…</div></div></div>';
    $('#articleLegend').innerHTML = '';
    $('#articleBody').innerHTML =
      '<div class="article-loading" aria-hidden="true">' +
        '<div class="skel h28"></div>' +
        '<div class="skel w92"></div><div class="skel w85"></div><div class="skel w60"></div>' +
        '<div class="skel h28"></div>' +
        '<div class="skel w92"></div><div class="skel w85"></div>' +
      '</div>';
  }

  function renderLockCard() {
    var cart = currentCart();
    var md = currentRendering();
    var a = FL.analyze(md, cart, state.fact);
    var statusLabel = a.status === 'ok' ? '통과' : (a.status === 'warn' ? '스타일 경고' : '불일치');
    var icon = a.status === 'ok' ? '🔒' : (a.status === 'warn' ? '⚠️' : '⛔');

    var meters = [];
    function addMeter(label, passed, total) {
      if (!total) return;
      var pct = Math.round((passed / total) * 100);
      var cls = passed === total ? 'full' : (passed === 0 ? 'zero' : '');
      meters.push('<div class="meter ' + cls + '"><span>' + esc(label) + '</span><b>' + passed + '/' + total + '</b>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div></div>');
    }
    addMeter('숫자·단위 토큰', a.tokenPassed, a.tokenTotal);
    addMeter('조건 키워드', a.condPassed, a.condTotal);
    addMeter('불확실성 표지', a.uncPassed, a.uncTotal);
    addMeter('팩트 claim', a.numericPassed, a.numericTotal);

    var claimsHtml = a.claims.map(function (cc) {
      var c = cc.claim;
      return '<li><button type="button" class="claim-item ' + (cc.passed ? 'ok' : 'fail') + '" data-claim-jump="' + esc(c.id) + '">' +
        '<span class="ck">' + (cc.passed ? '✓' : '✕') + '</span>' +
        '<span class="cid">' + esc(c.id) + '</span>' +
        '<span class="cshort" title="' + esc(c.statement) + '">' + esc(c.short || c.statement) + '</span>' +
        '<span class="cstatus ' + esc(c.status || '') + '">' + esc(c.status_ko || c.status || '') + '</span>' +
        '</button></li>';
    }).join('');

    var problems = [];
    for (var i = 0; i < a.claims.length; i++) {
      var cc = a.claims[i];
      if (cc.missingTokens.length) problems.push(esc(cc.id) + ' 누락 토큰: ' + esc(cc.missingTokens.join(', ')));
      if (cc.missingGroups.length) problems.push(esc(cc.id) + ' 누락 조건/표지: ' + esc(cc.missingGroups.join(', ')));
    }
    if (a.unregistered.length) problems.push('미출처 숫자: ' + esc(a.unregistered.map(function (u) { return u.text; }).join(', ')));
    if (a.banned.length) {
      var uniq = [];
      a.banned.forEach(function (b) { if (uniq.indexOf(b.word) === -1) uniq.push(b.word); });
      problems.push('금지어: ' + esc(uniq.join(', ')));
    }

    var bottom = problems.length
      ? '<div class="lock-problems"><b>⚠ 사실·스타일 불일치 — 숨기지 않습니다</b><ul>' + problems.map(function (p) { return '<li>' + p + '</li>'; }).join('') + '</ul></div>'
      : '<div class="lock-oknote">✓ 문제 없음 — 누락 토큰 0 · 미출처 숫자 0 · 금지어 0</div>';

    $('#lockCard').innerHTML =
      '<div class="side-head"><span class="side-title">🔒 Fact-Lock</span><span class="pill ' + a.status + '">' + statusLabel + '</span></div>' +
      '<div class="lock-big ' + a.status + '"><div class="lb-ico" aria-hidden="true">' + icon + '</div><div>' +
        '<div class="lb-main">팩트 ' + a.numericPassed + '/' + a.numericTotal + ' 일치' + (a.status === 'bad' ? ' — 불일치 있음' : '') + '</div>' +
        '<div class="lb-sub">숫자·단위 ' + a.tokenPassed + '/' + a.tokenTotal + ' · 조건 ' + a.condPassed + '/' + a.condTotal + ' · 불확실성 ' + a.uncPassed + '/' + a.uncTotal + '</div>' +
      '</div></div>' +
      (meters.length ? '<div class="meters">' + meters.join('') + '</div>' : '') +
      '<div class="lock-scope" id="lockScope" title="Fact-Lock이 실제로 대조하는 항목과 대조하지 않는 항목">' +
        '<b>검증 범위</b> ' + esc(FL.VERIFICATION_SCOPE ? FL.VERIFICATION_SCOPE.summary : '') +
      '</div>' +
      (a.analogyCount ? '<div class="lock-analogy" id="lockAnalogy"><span class="analogy-tag">비유</span> 비유 표시 ' + a.analogyCount + '개 — 비유 문장의 의미 보존은 사람이 확인합니다</div>' : '') +
      '<ul class="claim-list">' + claimsHtml + '</ul>' +
      bottom +
      '<div class="lock-foot">표면 검증만: 위 ‘검증 범위’ 밖의 의미 반전·인과 왜곡은 잡지 못합니다(v1.1 NLI).</div>';
  }

  function renderFactCard() {
    var fact = state.fact || {};
    var claims = fact.claims || [];
    var tokens = 0;
    claims.forEach(function (c) { tokens += (c.numbers || []).length; });
    var fl = fact.fact_layer || {};
    var items = claims.map(function (c) {
      var nums = (c.numbers || []).map(function (n) { return '<span class="fchip">' + esc(n.token) + '</span>'; }).join('');
      var conds = (c.conditions || []).map(function (x) { return '<span class="fchip cond">' + esc(x) + '</span>'; }).join('');
      var kws = (c.keywords || []).map(function (g) {
        return '<span class="fchip kw" title="' + esc((g.any || []).join(' / ')) + '">' + esc(g.kind) + ': ' + esc(g.label || (g.any || [])[0] || '') + '</span>';
      }).join('');
      var quote = c.quote ? '<details class="fact-quote"><summary>근거 인용 보기</summary><blockquote>' + esc(c.quote) + '</blockquote></details>' : '';
      var chips = nums + conds + kws;
      return '<div class="fact-item">' +
        '<div class="fact-item-head"><span class="cid">' + esc(c.id) + '</span><span class="fshort">' + esc(c.short || '') + '</span>' +
          '<span class="cstatus ' + esc(c.status || '') + '">' + esc(c.status_ko || c.status || '') + '</span>' +
          (c.lock ? '<span class="pill brand">' + esc(c.lock) + '</span>' : '') + '</div>' +
        '<p class="fact-stmt">' + esc(c.statement || '') + '</p>' +
        (chips ? '<div class="fact-chips">' + chips + '</div>' : '') +
        quote + '</div>';
    }).join('');
    $('#factCard').innerHTML =
      '<div class="side-head"><span class="side-title">🧱 fact.json</span><span class="pill neutral">' + claims.length + ' claims · ' + tokens + ' tokens</span></div>' +
      '<details id="factDetails"><summary>팩트 층 펼쳐 보기 (원문 인용·조건·키워드)</summary>' +
        '<div class="fact-meta">locked · v' + esc(fl.version || '1.0.0') + ' · source_ref ' + esc(fl.source_ref || fact.url || '-') + '</div>' +
        '<div class="fact-meta">' + esc(fl.rule || '') + '</div>' +
        items +
      '</details>';
  }

  function renderFlags() {
    var flags = [];
    var a = FL.analyze(currentRendering(), currentCart(), state.fact);
    flags.push('<span class="flag ' + (a.status === 'ok' ? 'ok' : (a.status === 'warn' ? 'warn' : 'bad')) + '">' +
      (a.status === 'ok' ? '🔒' : (a.status === 'warn' ? '⚠️' : '⛔')) + ' 팩트 ' + a.numericPassed + '/' + a.numericTotal + '</span>');
    if (isCustomLens(state.lens)) {
      flags.push('<span class="flag brand" title="이 브라우저 localStorage에만 저장된 카트리지">✍️ 내 말투 · 로컬 저장</span>');
    }
    if (state.engine === 'sample') {
      flags.push('<span class="flag brand">📄 내장 샘플 · 무료 변환 0회</span>');
      if (isLocalPreview()) flags.push('<span class="flag warn">🧪 내 말투 미리보기 · 로컬 규칙 렌더</span>');
    } else if (state.engine === 'paste') {
      flags.push('<span class="flag warn">🧪 로컬 규칙 렌더 (AI 아님)</span>');
    } else if (state.engine === 'ai') { 
      var fm = (state.meta && state.meta.fact) || {};
      var rm = (state.meta && state.meta.render) || {};
      if (fm.cached || rm.cached) flags.push('<span class="flag">⚡ 24h 캐시</span>');
      if (rm.mode === 'custom' || fm.mode === 'custom') {
        flags.push('<span class="flag brand">🔑 커스텀 엔드포인트 · ' + esc(rm.model || fm.model || '') + '</span>');
      } else if (rm.mode === 'openrouter' || fm.mode === 'openrouter') {
        flags.push('<span class="flag brand">🔑 OpenRouter BYO · ' + esc(rm.model || fm.model || '') + '</span>');
      } else if (rm.model || fm.model) {
        flags.push('<span class="flag brand">☁ Workers AI · ' + esc(rm.model || fm.model) + '</span>');
      }
      if (rm.retried) flags.push('<span class="flag warn">↻ Fact-Lock 재시도 1회</span>');
    }
    if (isRealWorkersAi()) {
      flags.push('<span class="flag ok" id="envFlag" title="Cloudflare Workers 실서버 /api/health 실응답 확인 · Workers AI 무료 경로">☁ 실서버 연결됨 · Workers AI</span>');
    } else {
      flags.push('<span class="flag env" id="envFlag" title="로컬·모의 환경(목 API)에서 검증. 실제 Cloudflare 런타임은 배포 후 첫 E2E로 검증 예정">🧪 로컬·모의 검증 · CF 실런타임 미검증</span>');
    }
    $('#resultFlags').innerHTML = flags.join('');
  }

  function renderResultNote() {
    var note;
    if (state.engine === 'sample') {
      note = isCustomLens(state.lens)
        ? '내장 샘플: Special Column #40의 fact.json을 그대로 쓰고, 내 말투 카트리지는 사전 원고가 없어 로컬 규칙 렌더로 미리보기합니다. AI 서버가 연결되고 OpenRouter BYO 키가 있으면 실제 AI 렌더로 적용됩니다.'
        : '내장 샘플: Special Column #40의 fact.json(10 claims)과 렌즈별 사전 작성 원고를 그대로 불러왔습니다. 원문은 GitHub 이슈이며, 수치·조건은 fact.json에서만 옵니다.';
    } else if (state.engine === 'paste') {
      note = '로컬 규칙 기반 체험 렌더입니다. AI가 다시 쓴 글이 아니라 붙여넣은 글에서 수치가 든 문장을 뽑아 카트리지 순서로 배열했고, Fact-Lock은 그대로 동작합니다.';
    } else {
      var rm = (state.meta && state.meta.render) || {};
      var fm = (state.meta && state.meta.fact) || {};
      var byo = rm.mode === 'openrouter' || fm.mode === 'openrouter';
      var custom = rm.mode === 'custom' || fm.mode === 'custom';
      var model = rm.model || fm.model || '';
      note = 'AI 렌더 · ' + (custom ? '커스텀 엔드포인트 키' : byo ? 'OpenRouter BYO 키' : 'Workers AI 무료 경로') + (model ? ' (' + model + ')' : '') +
        '. 수치·단위·조건·표지 보존까지만 보장하며, 렌더링은 원문의 대체물이 아닌 읽기 보조입니다.' +
        (rm.note ? ' · ' + rm.note : '');
    }
    note += isRealWorkersAi()
      ? ' · 검증 환경: Cloudflare Workers 실서버(Workers AI) /api/health 실응답 기준.'
      : ' · 검증 환경: 로컬·모의 테스트 통과, 실제 Cloudflare 런타임은 배포 후 미검증.';
    $('#resultNote').textContent = note;
  }

  function renderAll() {
    if (!state.fact) return;
    renderSourceStrip();
    renderLensTabs();
    renderArticle();
    renderLockCard();
    renderFactCard();
    renderFlags();
    renderResultNote();
    if (state.compare) renderComparePane();
  }

  function setLensDisabled(flag) {
    $$('#lensTabs .lens-tab').forEach(function (b) { b.disabled = !!flag; });
  }

  /* ── 흐름: URL ──────────────────────────────────────────── */
  function hideResult() {
    $('#result').classList.add('hidden');
    document.body.classList.remove('has-result');
  }

  async function runUrl(raw) {
    clearError();
    var urlStr = String(raw || '').trim();
    var u = null;
    try {
      u = new URL(urlStr);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') u = null;
      if (u && (u.username || u.password)) u = null;
      if (u && urlStr.length > 2048) u = null;
    } catch (e) { u = null; }
    if (!u) {
      showError({ code: 'invalid_url', message: 'URL 형식이 아닙니다. http:// 또는 https://로 시작하는 2048자 이하 주소를 넣어 주세요.' });
      return;
    }
    state.lastUrl = u.toString();
    if (!state.online) {
      showError({ code: 'offline', message: '지금은 로컬 체험 모드입니다(서버 미연결). 내장 샘플이나 텍스트 붙여넣기로 바로 체험할 수 있고, Cloudflare Worker를 배포·연결하면 임의 URL 읽기가 켜집니다.' });
      return;
    }
    if (state.loading) return;
    var lens = state.lens;
    if (isCustomLens(lens) && !hasByoKey() && CARTS[0]) {
      // 원격 URL의 내 말투 AI 렌더는 BYO 전용 → 키가 없으면 기본 렌즈로 읽고 안내한다
      lens = CARTS[0].id;
      state.lens = lens;
      toast('내 말투 AI 렌더는 OpenRouter BYO 키 전용이라 기본 렌즈로 읽었습니다');
    }
    state.loading = true;
    state.engine = 'ai';
    state.meta = null;
    hideResult();
    showProgress('fact');
    try {
      var factRes = await apiPost('/api/fact', { url: u.toString() }, 60000);
      state.source = factRes.source;
      state.fact = factRes.fact;
      state.renderings = {};
      state.meta = { fact: factRes.meta || {} };
      showProgress('render');
      var renderRes = await apiPost('/api/render', { fact: state.fact, lens: lens, source: pickSource(state.source) }, 60000);
      state.renderings[lens] = renderRes.rendering;
      state.meta.render = renderRes.meta || {};
      state.loading = false;
      hideProgress();
      $('#result').classList.remove('hidden');
      document.body.classList.add('has-result');
      recordHistory('url', state.source && state.source.url, state.source && (state.source.title || state.source.site), lens);
      renderAll();
      scrollToResult();
    } catch (err) {
      state.loading = false;
      hideProgress();
      showError(err);
    }
  }

  /* ── 흐름: 렌즈 전환 ────────────────────────────────────── */
  async function setLens(id) {
    if (!state.fact || state.loading) return;
    if (id === state.lens && state.renderings[id]) return;
    if (state.engine === 'ai' && state.online && isCustomLens(id) && !hasByoKey()) {
      // 원격 URL(서버 AI 렌더)에서 BYO 키 없이 custom을 누른 경우 → 서버 호출 없이 안내 + 키 입력란 포커스
      renderLensTabs();
      promptCustomRequiresByo();
      return;
    }
    var prevLens = state.lens;
    state.lens = id;
    renderLensTabs();
    if (state.renderings[id]) { renderAll(); touchHistoryLens(); return; }
    if (state.engine === 'ai' && state.online) {
      state.loading = true;
      setLensDisabled(true);
      showProgress('render');
      renderLensTabs();
      renderArticleSkeleton();
      try {
        var body = { fact: state.fact, lens: id, source: pickSource(state.source) };
        if (isCustomLens(id)) {
          // 내 말투: 카트리지 정의는 localStorage에만 있고, 이 요청 1회성으로만 전달된다 (BYO 키 필수)
          body.lens = 'custom';
          body.cartridge = currentCart();
        }
        var r = await apiPost('/api/render', body, 60000);
        state.renderings[id] = r.rendering;
        state.meta = state.meta || {};
        state.meta.render = r.meta || {};
        state.loading = false;
        hideProgress();
        renderAll();
        touchHistoryLens();
      } catch (err) {
        state.loading = false;
        hideProgress();
        if (err && err.code === 'custom_requires_byo') {
          state.lens = prevLens;
          promptCustomRequiresByo();
        } else {
          showError(err);
        }
        renderAll();
      }
      return;
    }
    if (state.engine === 'paste' || state.engine === 'sample') {
      // 붙여넣기 체험 · 샘플에서의 내 말투: 사전 렌더가 없으므로 규칙 기반 로컬 렌더로 미리보기
      state.renderings[id] = Core.renderLocalLens(state.fact, cartById(id));
      renderAll();
      touchHistoryLens();
    }
  }

  /* ── 흐름: 내장 샘플 ────────────────────────────────────── */
  function loadSample() {
    var s = SAMPLES && SAMPLES.issue40;
    if (!s) { toast('내장 샘플이 없습니다.'); return; }
    clearError();
    hideProgress();
    state.loading = false;
    state.engine = 'sample';
    state.source = Object.assign({}, s.source);
    state.fact = s.fact;
    state.renderings = Object.assign({}, s.renderings);
    state.meta = null;
    state.lastUrl = state.source.url;
    // 내 말투가 선택된 상태로 샘플을 열면 사전 원고가 없으므로 로컬 규칙 렌더 미리보기를 채운다
    if (isCustomLens(state.lens)) {
      var cc = currentCart();
      if (cc) state.renderings[state.lens] = Core.renderLocalLens(state.fact, cc);
    }
    var input = $('#urlInput');
    if (input) input.value = state.source.url;
    $('#result').classList.remove('hidden');
    document.body.classList.add('has-result');
    recordHistory('sample', state.source.url, state.source.title, state.lens);
    renderAll();
    scrollToResult();
  }

  /* ── 흐름: 텍스트 붙여넣기 (로컬 체험) ──────────────────── */
  function updatePasteCount() {
    var n = ($('#pasteInput').value || '').length;
    $('#pasteCount').textContent = n.toLocaleString('ko-KR') + '자 · 최소 120자' + (n >= 120 ? ' ✓' : '');
  }

  function runPaste(rawText) {
    clearError();
    var text = String(rawText || '').trim();
    if (text.length < 120) { showError({ code: 'paste_short', message: '붙여넣은 글이 너무 짧습니다. 120자 이상의 기사·문단을 넣어 주세요.' }); return; }
    if (text.length > 20000) { showError({ code: 'paste_long', message: '붙여넣은 글이 너무 깁니다(최대 20,000자). 앞부분만 넣어 주세요.' }); return; }
    var fact = Core.buildHeuristicFact(text, { title: '', url: '', lang: 'ko' });
    if (!fact.claims || !fact.claims.length) {
      showError({ code: 'no_facts', message: '이 글에서 잠글 수치(숫자+단위)를 찾지 못했습니다. 수치가 들어간 문장을 포함해 다시 시도해 주세요.' });
      return;
    }
    var first = Core.splitSentences(text)[0] || '붙여넣은 글';
    fact.headline = first.slice(0, 70) + (first.length > 70 ? '…' : '');
    fact.headline_ko = fact.headline;
    state.engine = 'paste';
    state.source = {
      url: '', host: '', site: '붙여넣은 텍스트', title: fact.headline,
      byline: '', published: '', lang: 'ko', charCount: text.length,
      readingMinutes: Math.max(1, Math.round(text.length / 500))
    };
    state.fact = fact;
    state.renderings = {};
    state.meta = null;
    state.lastUrl = '';
    state.lens = state.lens || (CARTS[0] && CARTS[0].id);
    state.renderings[state.lens] = Core.renderLocalLens(fact, currentCart());
    $('#result').classList.remove('hidden');
    document.body.classList.add('has-result');
    renderAll();
    scrollToResult();
    toast('붙여넣은 글에서 ' + fact.claims.length + '개 claim을 잠갔습니다 (로컬 체험)');
  }

  /* ── 복사 · 공유용 복사 · .md 내려받기 ─────────────────── */
  function copyToClipboard(text, okMsg) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      toast(ok ? okMsg : '복사에 실패했습니다. 본문을 직접 선택해 복사해 주세요.');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, fallback);
    }
    fallback();
    return Promise.resolve();
  }

  function originLabel() {
    if (state.engine === 'sample') return '내장 샘플';
    if (state.engine === 'paste') return '붙여넣은 텍스트';
    return '자동 추출';
  }

  /* AI 재작성·검증 범위·원문 URL 포함 정직한 공유용 Markdown */
  function copyShareText() {
    var md = currentRendering();
    if (!md) return;
    var cart = currentCart();
    var a = FL.analyze(md, cart, state.fact);
    var text;
    if (ShareCore && ShareCore.buildShareMarkdown) {
      text = ShareCore.buildShareMarkdown({
        rendering: md,
        source: state.source || {},
        cartName: cart.name,
        outputLabel: outputLabel(),
        originLabel: originLabel(),
        analysis: a,
        scope: FL.VERIFICATION_SCOPE ? FL.VERIFICATION_SCOPE.summary : ''
      });
    } else {
      text = md;
    }
    copyToClipboard(text, '공유용 Markdown을 복사했습니다 (AI 재작성·검증 범위·원문 URL 포함)');
  }

  async function copyCurrent() {
    var md = currentRendering();
    if (!md) return;
    var s = state.source || {};
    var suffix = (s.url && /^https?:/i.test(s.url)) ? '\n\n— 원문: ' + (s.title || '') + ' (' + s.url + ')' : '';
    var text = md + suffix;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast('렌즈 원고를 복사했습니다 (개인 열람용)');
        return;
      }
    } catch (e) { /* fallback */ }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    toast(ok ? '렌즈 원고를 복사했습니다 (개인 열람용)' : '복사에 실패했습니다. 본문을 직접 선택해 복사해 주세요.');
  }

  function downloadMd() {
    var md = currentRendering();
    if (!md) return;
    var s = state.source || {};
    var cart = currentCart();
    var a = FL.analyze(md, cart, state.fact);
    var header = [
      '> 원문: ' + (s.title || '원문') + (s.url ? ' · ' + s.url : ''),
      '> 이 문서는 원문의 구조화·요약이며 개인 열람용입니다. 공개 게시·재판매를 금지합니다.',
      '> 렌즈: ' + cart.name + ' · Fact-Lock: 팩트 ' + a.numericPassed + '/' + a.numericTotal + ' · 숫자·단위 ' + a.tokenPassed + '/' + a.tokenTotal +
        ' · 조건 ' + a.condPassed + '/' + a.condTotal + ' · 불확실성 ' + a.uncPassed + '/' + a.uncTotal
    ];
    var content = header.join('\n') + '\n\n' + md + '\n';
    var blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var aEl = document.createElement('a');
    aEl.href = url;
    aEl.download = 'url-lens-' + state.lens + '-' + new Date().toISOString().slice(0, 10) + '.md';
    document.body.appendChild(aEl);
    aEl.click();
    document.body.removeChild(aEl);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('.md 파일로 내려받았습니다 (개인 열람용)');
  }

  function pulseEl(el) {
    if (!el) return;
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
  }

  /* ── 나란히 비교 (원문 근거 ↔ 렌즈 본문) ───────────────── */
  function renderComparePane() {
    var pane = $('#comparePane');
    if (!pane) return;
    var fact = state.fact || {};
    var claims = fact.claims || [];
    var items = claims.map(function (c) {
      var nums = (c.numbers || []).map(function (n) { return '<span class="fchip">' + esc(n.token) + '</span>'; }).join('');
      var conds = (c.conditions || []).map(function (x) { return '<span class="fchip cond">' + esc(x) + '</span>'; }).join('');
      var quote = c.quote
        ? '<blockquote class="cmp-quote">' + esc(c.quote) + '</blockquote>'
        : '<div class="cmp-noquote">원문 인용 없음</div>';
      return '<article class="cmp-item" data-evidence="' + esc(c.id) + '" tabindex="-1">' +
        '<div class="cmp-item-head"><span class="cid">' + esc(c.id) + '</span>' +
          '<span class="fshort">' + esc(c.short || '') + '</span>' +
          '<span class="cstatus ' + esc(c.status || '') + '">' + esc(c.status_ko || c.status || '') + '</span></div>' +
        '<p class="cmp-stmt">' + esc(c.statement || '') + '</p>' +
        '<div class="cmp-quote-label">원문에서 그대로 복사한 근거 인용</div>' +
        quote +
        ((nums || conds) ? '<div class="fact-chips">' + nums + conds + '</div>' : '') +
        '<button type="button" class="btn ghost small cmp-jump" data-claim-jump-lens="' + esc(c.id) + '">렌즈에서 이 토큰 보기 →</button>' +
      '</article>';
    }).join('');
    pane.innerHTML =
      '<div class="side-head"><span class="side-title">📄 원문 근거 (Fact-Lock)</span><span class="pill neutral">' + claims.length + ' claims</span></div>' +
      '<p class="cmp-note">원문 전체는 보안 원칙상 브라우저로 오지 않습니다. 원문에서 그대로 복사한 짧은 인용과 잠긴 수치만 보여 줍니다. 렌즈 본문의 파란 <mark class="ft">수치</mark>를 누르면 해당 근거로, 여기서 “렌즈에서 이 토큰 보기”를 누르면 본문의 그 토큰으로 이동합니다.</p>' +
      '<div class="cmp-list">' + (items || '<div class="muted">근거 claim이 없습니다.</div>') + '</div>';
  }

  function switchCompareView(view) {
    state.compareView = view === 'source' ? 'source' : 'lens';
    var grid = $('#resultGrid');
    if (grid) {
      grid.classList.toggle('view-source', state.compareView === 'source');
      grid.classList.toggle('view-lens', state.compareView !== 'source');
    }
    $$('#compareSwitch .compare-tab').forEach(function (b) {
      var on = b.dataset.compareView === state.compareView;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
  }

  function setCompare(on) {
    state.compare = !!on;
    var grid = $('#resultGrid');
    var pane = $('#comparePane');
    var btn = $('#compareToggle');
    var sw = $('#compareSwitch');
    if (grid) grid.classList.toggle('compare', state.compare);
    if (pane) pane.classList.toggle('hidden', !state.compare);
    if (sw) sw.classList.toggle('hidden', !state.compare);
    if (btn) {
      btn.setAttribute('aria-pressed', String(state.compare));
      btn.classList.toggle('active', state.compare);
    }
    document.body.classList.toggle('compare-on', state.compare);
    if (state.compare) {
      renderComparePane();
      switchCompareView(state.compareView);
    } else {
      switchCompareView('lens');
    }
  }

  function jumpToClaim(id) {
    if (state.compare && state.compareView !== 'lens') switchCompareView('lens');
    if (!state.highlight) {
      state.highlight = true;
      renderArticle();
    }
    var body = $('#articleBody');
    var marks = body.querySelectorAll('mark[data-claim]');
    var target = null;
    for (var i = 0; i < marks.length; i++) if (marks[i].getAttribute('data-claim') === id) { target = marks[i]; break; }
    if (!target) { toast('본문에서 ' + id + ' 토큰 위치를 찾지 못했습니다'); return; }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pulseEl(target);
  }

  /* 렌즈 본문의 팩트 토큰 클릭 → 원문 근거 카드로 스크롤·강조 */
  function jumpToEvidence(id) {
    if (!state.compare) setCompare(true);
    if (state.compareView !== 'source' && window.matchMedia && window.matchMedia('(max-width: 1020px)').matches) switchCompareView('source');
    var items = $$('#comparePane .cmp-item');
    var target = null;
    for (var i = 0; i < items.length; i++) if (items[i].getAttribute('data-evidence') === id) { target = items[i]; break; }
    if (!target) { toast(id + ' 근거를 원문 인용에서 찾지 못했습니다'); return; }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pulseEl(target);
  }

  /* ── 최근 본 글 히스토리 (메타데이터만: 제목·URL·렌즈·시각 · 원문 본문 미저장) ── */
  function relTime(iso) {
    var t = Date.parse(iso);
    if (isNaN(t)) return '';
    var diff = Math.max(0, Date.now() - t);
    var m = Math.floor(diff / 60000);
    if (m < 1) return '방금 전';
    if (m < 60) return m + '분 전';
    var h = Math.floor(m / 60);
    if (h < 24) return h + '시간 전';
    var d = Math.floor(h / 24);
    if (d < 7) return d + '일 전';
    return new Date(t).toISOString().slice(0, 10);
  }

  function recordHistory(kind, url, title, lens) {
    if (!HISTORY) return;
    var entry = HISTORY.add({ kind: kind, url: url || '', title: title || '', lens: lens || state.lens });
    if (entry) renderRecent();
  }
  function touchHistoryLens() {
    if (!HISTORY || !state.source) return;
    var kind = state.engine === 'sample' ? 'sample' : 'url';
    if (kind === 'url' && !/^https?:\/\//i.test(state.source.url || '')) return;
    var entry = HISTORY.add({
      kind: kind, url: state.source.url || '', title: state.source.title || state.source.site || '', lens: state.lens
    }, { touch: false });
    if (entry) renderRecent();
  }
  function renderRecent() {
    var card = $('#recentCard');
    var listEl = $('#recentList');
    if (!card || !listEl) return;
    var items = HISTORY ? HISTORY.list() : [];
    card.classList.toggle('hidden', !items.length);
    listEl.innerHTML = items.map(function (h) {
      var c = cartById(h.lens);
      var lensLabel = c ? (c.emoji + ' ' + c.name) : ('렌즈 ' + h.lens);
      var kindTag = h.kind === 'sample' ? '샘플' : (h.url ? h.url.replace(/^https?:\/\//i, '').split('/')[0] : '');
      return '<button type="button" class="recent-item" data-history-open="' + esc(h.id) + '" title="다시 열기: ' + esc(h.title) + '">' +
        '<span class="ri-title">' + esc(h.title || '제목 없음') + '</span>' +
        '<span class="ri-meta">' + esc(lensLabel) + (kindTag ? ' · ' + esc(kindTag) : '') + (h.at ? ' · ' + esc(relTime(h.at)) : '') + '</span>' +
      '</button>';
    }).join('');
  }
  function openHistory(id) {
    if (!HISTORY) return;
    var items = HISTORY.list();
    var hit = null;
    for (var i = 0; i < items.length; i++) if (items[i].id === id) { hit = items[i]; break; }
    if (!hit) { renderRecent(); return; }
    var savedLens = hit.lens;
    var lensOk = isCustomLens(savedLens) ? !!customCartById(savedLens) : (cartById(savedLens).id === savedLens);
    state.lens = lensOk ? savedLens : ((CARTS[0] && CARTS[0].id) || 'researcher');
    if (hit.kind === 'sample') { loadSample(); return; }
    switchMode('url');
    clearError();
    var input = $('#urlInput');
    if (input) input.value = hit.url;
    runUrl(hit.url);
  }

  /* ── 테마 (기본은 prefers-color-scheme 따름 · 선택은 localStorage에만) ── */
  function loadTheme() {
    var t = null;
    try { t = localStorage.getItem(THEME_KEY); } catch (e) { t = null; }
    state.theme = (t === 'light' || t === 'dark') ? t : 'auto';
    applyTheme();
    try {
      var mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
      if (mq && mq.addEventListener) mq.addEventListener('change', function () { if (state.theme === 'auto') applyTheme(); });
    } catch (e) { /* ignore */ }
  }
  function effectiveTheme() {
    if (state.theme === 'dark' || state.theme === 'light') return state.theme;
    try { return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'; } catch (e) { return 'light'; }
  }
  function applyTheme() {
    var eff = effectiveTheme();
    // CSS는 실제 적용 테마(light|dark)만 본다. state.theme에는 사용자 선택(auto 포함)을 보관
    document.documentElement.setAttribute('data-theme', eff);
    var b = $('#themeToggle');
    if (b) {
      b.textContent = eff === 'dark' ? '☀️' : '🌙';
      b.title = '테마: ' + (eff === 'dark' ? '다크' : '라이트') + (state.theme === 'auto' ? ' (시스템 따름)' : '') + ' · 클릭하면 전환 (T)';
      b.setAttribute('aria-label', '테마 전환 (현재 ' + (eff === 'dark' ? '다크' : '라이트') + ')');
    }
  }
  function toggleTheme() {
    var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    state.theme = next;
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ignore */ }
    applyTheme();
    toast(next === 'dark' ? '다크 테마로 바꿨습니다' : '라이트 테마로 바꿨습니다');
  }

  /* ── 내 말투 카트리지 편집기 (localStorage 전용) ────────── */
  function openCartDialog(def) {
    var dlg = $('#cartDialog');
    if (!dlg) return;
    var d = def && def.id ? def : null;
    $('#cartDialogTitle').textContent = d ? '내 말투 카트리지 편집' : '새 내 말투 카트리지';
    $('#cartId').value = d ? d.id : '';
    $('#cartName').value = d ? d.name : '';
    $('#cartEmoji').value = d ? d.emoji : '';
    $('#cartAudience').value = d ? d.audience : '';
    $('#cartEnding').value = d ? d.ending : '';
    $('#cartSummary').value = d ? d.summaryLen : 40;
    $('#cartAnalogy').checked = !!(d && d.analogy);
    $('#cartBanned').value = d ? (d.banned || []).join(', ') : '';
    $('#cartDelete').classList.toggle('hidden', !d);
    if (typeof dlg.showModal === 'function') {
      try { if (!dlg.open) dlg.showModal(); } catch (e) { dlg.setAttribute('open', ''); }
    } else {
      dlg.setAttribute('open', '');
    }
    setTimeout(function () { var n = $('#cartName'); if (n && n.focus) n.focus(); }, 30);
  }
  function closeCartDialog() {
    var dlg = $('#cartDialog');
    if (!dlg) return;
    if (typeof dlg.close === 'function' && dlg.open) dlg.close();
    else dlg.removeAttribute('open');
  }
  function saveCartFromForm() {
    if (!CUSTOM) return;
    var res = CUSTOM.save({
      id: ($('#cartId').value || '').trim() || undefined,
      name: $('#cartName').value,
      emoji: $('#cartEmoji').value,
      audience: $('#cartAudience').value,
      ending: $('#cartEnding').value,
      analogy: $('#cartAnalogy').checked,
      summaryLen: $('#cartSummary').value,
      banned: $('#cartBanned').value
    });
    if (!res.ok) {
      if (res.error === 'max_carts') toast('내 말투는 최대 ' + (CustomCart ? CustomCart.MAX_CARTS : 5) + '개까지 저장할 수 있습니다');
      else toast('카트리지 이름을 입력해 주세요');
      var n = $('#cartName');
      if (n && n.focus) n.focus();
      return;
    }
    reloadCustomCarts();
    closeCartDialog();
    var tabId = 'custom:' + res.cart.id;
    toast('“' + res.cart.name + '” 말투를 이 브라우저에 저장했습니다');
    if (state.fact) setLens(tabId);
    else renderLensTabs();
  }
  function deleteCartFromDialog() {
    var id = ($('#cartId').value || '').trim();
    if (!id || !CUSTOM) return;
    var wasActive = state.lens === 'custom:' + id;
    CUSTOM.remove(id);
    reloadCustomCarts();
    closeCartDialog();
    if (wasActive && state.fact) {
      if (!state.renderings[state.lens] && (state.engine === 'paste' || state.engine === 'sample')) {
        state.renderings[state.lens] = Core.renderLocalLens(state.fact, currentCart());
      }
      renderAll();
    } else {
      renderLensTabs();
    }
    toast('카트리지를 삭제했습니다 (이 브라우저에서만)');
  }

  /* ── 키보드 단축키 ──────────────────────────────────────── */
  function isTypingTarget(t) {
    if (!t) return false;
    var tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!t.isContentEditable;
  }
  function onKeydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var dlg = $('#cartDialog');
    if (e.key === 'Escape') {
      if (dlg && dlg.open) { e.preventDefault(); closeCartDialog(); return; }
      if (state.compare) { setCompare(false); return; }
      return;
    }
    if (isTypingTarget(e.target)) return;
    if (dlg && dlg.open) return;
    var k = String(e.key || '').toLowerCase();
    if (k >= '1' && k <= '4') {
      if (!state.fact || state.loading) return;
      var c = CARTS[Number(k) - 1];
      if (c) { e.preventDefault(); setLens(c.id); }
      return;
    }
    if (k === '5') {
      if (!state.fact || state.loading) return;
      e.preventDefault();
      if (state.customCarts.length) setLens('custom:' + state.customCarts[0].id);
      else openCartDialog(null);
      return;
    }
    if (k === 'd') {
      if (!state.fact) return;
      e.preventDefault();
      setCompare(!state.compare);
      return;
    }
    if (k === 't') { e.preventDefault(); toggleTheme(); }
  }

  /* ── PWA: 설치 버튼(beforeinstallprompt) · 서비스 워커 등록 ── */
  var deferredInstall = null;
  function initPwa() {
    var btn = $('#installBtn');
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches && btn) btn.classList.add('hidden');
    } catch (e) { /* ignore */ }
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredInstall = e;
      if (btn) btn.classList.remove('hidden');
    });
    window.addEventListener('appinstalled', function () {
      deferredInstall = null;
      if (btn) btn.classList.add('hidden');
      toast('앱으로 설치했습니다 — 홈 화면에서 열 수 있습니다');
    });
    if (btn) {
      btn.addEventListener('click', function () {
        if (!deferredInstall) { toast('브라우저 메뉴의 “홈 화면에 추가”로 설치할 수 있습니다'); return; }
        var ev = deferredInstall;
        deferredInstall = null;
        try { ev.prompt(); } catch (e) { /* ignore */ }
        if (ev.userChoice && ev.userChoice.then) {
          ev.userChoice.then(function () { btn.classList.add('hidden'); }, function () { btn.classList.add('hidden'); });
        }
      });
    }
    if (isNativeApp()) return; // Capacitor 앱은 APK에 번들된 셸을 그대로 로드하므로 서비스 워커를 등록하지 않는다
    if (!('serviceWorker' in navigator)) return;
    var local = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname === '[::1]';
    if (location.protocol !== 'https:' && !local) return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* SW 실패해도 앱은 그대로 동작 */ });
    });
  }

  /* ── BYO 키 (기본 페이지 메모리 · 명시적 체크 시에만 localStorage) ── */
  function syncByoProvider() {
    var provEl = $('#byoProvider');
    var custom = !!(provEl && provEl.value === 'custom');
    var field = $('#byoBaseUrlField');
    if (field) field.classList.toggle('hidden', !custom);
    var modelEl = $('#byoModel');
    if (modelEl) modelEl.placeholder = custom ? 'auto' : 'openai/gpt-4o-mini';
  }

  function loadByo() {
    var loaded = BYO ? BYO.load() : { key: '', model: '', remembered: false, migrated: false };
    $('#byoKey').value = loaded.key || '';
    $('#byoModel').value = loaded.model || (loaded.provider === 'custom' ? 'auto' : 'openai/gpt-4o-mini');
    var provEl = $('#byoProvider');
    if (provEl) provEl.value = loaded.provider === 'custom' ? 'custom' : 'openrouter';
    var baseEl = $('#byoBaseUrl');
    if (baseEl) baseEl.value = loaded.baseUrl || '';
    syncByoProvider();
    var rem = $('#byoRemember');
    if (rem) rem.checked = !!loaded.remembered;
    var note = $('#byoMigrated');
    if (note) note.classList.toggle('hidden', !loaded.migrated);
  }

  function saveByo() {
    var k = ($('#byoKey').value || '').trim();
    var m = ($('#byoModel').value || '').trim();
    var provEl = $('#byoProvider');
    var provider = provEl && provEl.value === 'custom' ? 'custom' : 'openrouter';
    var baseEl = $('#byoBaseUrl');
    var baseUrl = baseEl ? (baseEl.value || '').trim() : '';
    if (provider === 'custom' && k && !/^https:\/\//i.test(baseUrl)) {
      toast('커스텀 엔드포인트는 https:// 로 시작하는 Base URL이 필요합니다');
      return;
    }
    var remEl = $('#byoRemember');
    var remember = !!(remEl && remEl.checked);
    if (!BYO) {
      toast(k ? '키를 이 페이지 메모리에만 보관합니다 (탭을 닫으면 사라짐)' : '키를 비웠습니다 — 무료 경로를 사용합니다');
      return;
    }
    var r = BYO.save({ key: k, model: m, provider: provider, baseUrl: baseUrl, remember: remember });
    var note = $('#byoMigrated');
    if (note) note.classList.add('hidden');
    if (r.persistFailed) {
      if (remEl) remEl.checked = false;
      toast('브라우저 저장소를 쓸 수 없어 이 페이지 메모리에만 보관합니다');
    } else if (r.remembered) {
      toast('OpenRouter 키를 이 기기 브라우저(localStorage)에 저장했습니다');
    } else if (k) {
      toast('키를 이 페이지 메모리에만 보관합니다 (탭을 닫으면 사라짐)');
    } else {
      toast('키를 비웠습니다 — 무료 경로를 사용합니다');
    }
    syncByoNotice();
  }

  function clearByo() {
    if (BYO) BYO.clear();
    $('#byoKey').value = '';
    var baseEl = $('#byoBaseUrl');
    if (baseEl) baseEl.value = '';
    var provEl = $('#byoProvider');
    if (provEl) provEl.value = 'openrouter';
    syncByoProvider();
    var remEl = $('#byoRemember');
    if (remEl) remEl.checked = false;
    var note = $('#byoMigrated');
    if (note) note.classList.add('hidden');
    syncByoNotice();
    toast('입력·저장된 OpenRouter 키를 모두 지웠습니다');
  }

  /* 무료 한도 안내(#freeLimitNote)를 BYO 키 설정 여부에 맞춰 바꾼다 */
  var freeNoteDefaultHtml = null;
  function syncByoNotice() {
    var note = $('#freeLimitNote');
    if (!note) return;
    var sp = note.querySelector('span');
    if (freeNoteDefaultHtml === null) freeNoteDefaultHtml = sp ? sp.innerHTML : '';
    var set = hasByoKey();
    note.classList.toggle('is-set', set);
    if (sp) {
      sp.innerHTML = set
        ? '✅ <b>OpenRouter API 키가 설정되었습니다</b> — 무료 AI 한도와 상관없이 계속 사용할 수 있습니다.'
        : freeNoteDefaultHtml;
    }
    var btn = $('#openByoBtn');
    if (btn) btn.textContent = set ? '🔑 API 키 변경' : '🔑 API 키 설정 (계속 쓰기)';
    syncFreeLimitText();
  }

  /* ── 모드 전환 ──────────────────────────────────────────── */
  function switchMode(mode) {
    state.mode = mode;
    $$('.mode-tab').forEach(function (b) {
      var on = b.dataset.mode === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $('#modeUrl').classList.toggle('hidden', mode !== 'url');
    $('#modePaste').classList.toggle('hidden', mode !== 'paste');
  }

  /* ── 이벤트 바인딩 ──────────────────────────────────────── */
  function bind() {
    $('#urlForm').addEventListener('submit', function (e) {
      e.preventDefault();
      runUrl($('#urlInput').value);
    });
    $('#sampleBtn').addEventListener('click', loadSample);
    $('#pasteDemoBtn').addEventListener('click', function () {
      switchMode('paste');
      var ta = $('#pasteInput');
      ta.value = (SAMPLES && SAMPLES.pasteDemo) || '';
      updatePasteCount();
      ta.focus();
    });
    $$('.mode-tab').forEach(function (b) {
      b.addEventListener('click', function () { switchMode(b.dataset.mode); });
    });
    $('#pasteInput').addEventListener('input', updatePasteCount);
    $('#pasteSubmit').addEventListener('click', function () { runPaste($('#pasteInput').value); });
    $('#pasteDemoFill').addEventListener('click', function () {
      var ta = $('#pasteInput');
      ta.value = (SAMPLES && SAMPLES.pasteDemo) || '';
      updatePasteCount();
      ta.focus();
    });

    $('#lensTabs').addEventListener('click', function (e) {
      var edit = e.target && e.target.closest ? e.target.closest('[data-cart-edit]') : null;
      if (edit) {
        if (edit.dataset.cartEdit === 'current') openCartDialog(customCartById(state.lens));
        else openCartDialog(null);
        return;
      }
      var btn = e.target && e.target.closest ? e.target.closest('.lens-tab') : null;
      if (btn && btn.dataset.lens) setLens(btn.dataset.lens);
    });
    $('#articleCard').addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
      if (!el) return;
      if (el.dataset.action === 'copy') copyCurrent();
      else if (el.dataset.action === 'md') downloadMd();
      else if (el.dataset.action === 'share') copyShareText();
      else if (el.dataset.action === 'compare') setCompare(!state.compare);
    });
    // 렌즈 본문의 팩트 잠금 토큰 클릭 → 원문 근거(인용)로 스크롤·강조
    $('#articleBody').addEventListener('click', function (e) {
      var mark = e.target && e.target.closest ? e.target.closest('mark.ft[data-claim]') : null;
      if (mark && mark.getAttribute('data-claim')) jumpToEvidence(mark.getAttribute('data-claim'));
    });
    var compareBtn = $('#compareToggle');
    if (compareBtn) compareBtn.addEventListener('click', function () { setCompare(!state.compare); });
    var compareSwitch = $('#compareSwitch');
    if (compareSwitch) {
      compareSwitch.addEventListener('click', function (e) {
        var tab = e.target && e.target.closest ? e.target.closest('[data-compare-view]') : null;
        if (tab) switchCompareView(tab.dataset.compareView);
      });
    }
    var comparePane = $('#comparePane');
    if (comparePane) {
      comparePane.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-claim-jump-lens]') : null;
        if (btn) jumpToClaim(btn.dataset.claimJumpLens);
      });
    }
    var recentList = $('#recentList');
    if (recentList) {
      recentList.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('[data-history-open]') : null;
        if (btn) openHistory(btn.dataset.historyOpen);
      });
    }
    var historyClear = $('#historyClear');
    if (historyClear) {
      historyClear.addEventListener('click', function () {
        if (HISTORY) HISTORY.clear();
        renderRecent();
        toast('최근 본 글 기록을 지웠습니다 (원문 본문은 저장한 적이 없습니다)');
      });
    }
    var themeBtn = $('#themeToggle');
    if (themeBtn) themeBtn.addEventListener('click', toggleTheme);
    // 내 말투 카트리지 다이얼로그
    $('#cartClose').addEventListener('click', closeCartDialog);
    $('#cartCancel').addEventListener('click', closeCartDialog);
    $('#cartDelete').addEventListener('click', deleteCartFromDialog);
    $('#cartForm').addEventListener('submit', function (e) { e.preventDefault(); saveCartFromForm(); });
    document.addEventListener('keydown', onKeydown);
    $('#articleCard').addEventListener('change', function (e) {
      var t = e.target;
      if (t && t.dataset && t.dataset.action === 'highlight') {
        state.highlight = !!t.checked;
        renderArticle();
      }
    });
    $('#lockCard').addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-claim-jump]') : null;
      if (el) jumpToClaim(el.dataset.claimJump);
    });
    $('#errorBox').addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-err-action]') : null;
      if (!el) return;
      var act = el.dataset.errAction;
      if (act === 'sample') {
        loadSample();
      } else if (act === 'paste') {
        clearError();
        switchMode('paste');
        var ta = $('#pasteInput');
        if (!ta.value && SAMPLES.pasteDemo) { ta.value = SAMPLES.pasteDemo; updatePasteCount(); }
        ta.focus();
      } else if (act === 'byo') {
        clearError();
        openByoPanel();
      }
    });
    $('#byoSave').addEventListener('click', saveByo);
    var provEl = $('#byoProvider');
    if (provEl) provEl.addEventListener('change', syncByoProvider);
    $('#byoClear').addEventListener('click', clearByo);
    var openByoBtn = $('#openByoBtn');
    if (openByoBtn) openByoBtn.addEventListener('click', openByoPanel);
    var remEl = $('#byoRemember');
    if (remEl) remEl.addEventListener('change', saveByo); // 체크 해제 즉시 localStorage에서 삭제
  }

  function cleanShareUrl() {
    try { window.history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
  }

  function handleShareQuery(params) {
    if (!ShareCore || !ShareCore.parseShareQuery) return;
    var share = ShareCore.parseShareQuery(location.search);
    if (share.kind !== 'none') showShareNotice();
    if (share.kind === 'url') {
      $('#urlInput').value = share.url;
      cleanShareUrl();
      runUrl(share.url); // 온라인이면 바로 추출, 오프라인이면 offline 안내 카드
    } else if (share.kind === 'paste') {
      switchMode('paste');
      $('#pasteInput').value = share.text;
      updatePasteCount();
      cleanShareUrl();
      runPaste(share.text);
    } else if (share.kind === 'text') {
      switchMode('paste');
      $('#pasteInput').value = share.text;
      updatePasteCount();
      cleanShareUrl();
      toast('공유된 텍스트를 붙여넣기 칸에 채웠습니다 (120자 이상이면 분석)');
    }
  }

  function init() {
    loadTheme();
    loadByo();
    syncByoNotice();
    reloadCustomCarts();
    bind();
    initPwa();
    switchMode('url');
    updatePasteCount();
    renderLensTabs();
    renderRecent();
    renderStatus();
    var params = new URLSearchParams(location.search);
    probeApi().then(function () {
      renderQuota();
      if (params.get('sample') || params.get('demo') === 'sample') {
        loadSample();
      } else if (params.get('mode') === 'paste') {
        switchMode('paste');
        if (SAMPLES.pasteDemo) { $('#pasteInput').value = SAMPLES.pasteDemo; updatePasteCount(); }
      } else {
        handleShareQuery(params);
      }
    });
    window.__urlLens = {
      state: state, loadSample: loadSample, runPaste: runPaste, runUrl: runUrl,
      switchMode: switchMode, setLens: setLens, setCompare: setCompare, toggleTheme: toggleTheme,
      openCartDialog: openCartDialog, saveCartFromForm: saveCartFromForm, renderRecent: renderRecent
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
