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

  // BYO 키 보관 정책은 byo-store.js가 담당: 기본은 페이지 메모리(창을 닫으면 삭제),
  // "이 기기에 기억하기" 체크박스를 켜고 저장한 경우에만 localStorage에 보관한다.
  var BYO = (window.ByoStore)
    ? window.ByoStore.createStore({
        storage: (function () { try { return window.localStorage; } catch (e) { return null; } })()
      })
    : null;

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
    lastUrl: ''
  };

  function cartById(id) {
    for (var i = 0; i < CARTS.length; i++) if (CARTS[i].id === id) return CARTS[i];
    return CARTS[0];
  }
  function currentCart() { return cartById(state.lens); }
  function currentRendering() { return state.renderings[state.lens] || ''; }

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
  function renderStatus() {
    var el = $('#apiStatus');
    el.className = 'status-pill ' + (state.online ? 'online' : 'offline');
    el.querySelector('.label').textContent = state.online ? 'AI 서버 연결됨' : '로컬 체험 모드';
    el.title = state.online
      ? ('Worker API 연결 · 무료 경로 모델 ' + ((state.health && state.health.ai && state.health.ai.model) || '-'))
      : '서버 없이 내장 샘플·텍스트 붙여넣기 체험만 동작합니다';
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
    budget_exhausted: '오늘의 무료 AI 한도를 다 썼습니다',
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
    } else if (code === 'budget_exhausted' || code === 'ai_unavailable' || code === 'ai_rate_limited' || code === 'ai_credit' || code === 'invalid_key') {
      actions.push('<button type="button" class="btn primary small" data-err-action="byo">🔑 OpenRouter 키 입력</button>');
      actions.push('<button type="button" class="btn ghost small" data-err-action="sample">📄 예시로 보기</button>');
    } else {
      actions.push('<button type="button" class="btn ghost small" data-err-action="sample">📄 예시로 보기</button>');
    }
    box.innerHTML =
      '<div class="err-ico" aria-hidden="true">' + (code === 'offline' ? '📴' : '⚠️') + '</div>' +
      '<div class="err-main">' +
        '<div class="err-title">' + esc(ERR_TITLES[code] || '처리하지 못했습니다') + (code ? '<span class="err-code">' + esc(code) + '</span>' : '') + '</div>' +
        '<p class="err-msg">' + esc(msg) + '</p>' +
        (actions.length ? '<div class="err-actions">' + actions.join('') + '</div>' : '') +
      '</div>';
  }
  function clearError() {
    var b = $('#errorBox');
    b.classList.add('hidden');
    b.innerHTML = '';
  }

  /* ── API 통신 ───────────────────────────────────────────── */
  async function probeApi() {
    if (location.protocol === 'file:') { state.online = false; renderStatus(); return; }
    try {
      var ctrl = new AbortController();
      var t = setTimeout(function () { ctrl.abort(); }, 2500);
      var res = await fetch('/api/health', { headers: { accept: 'application/json' }, signal: ctrl.signal });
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
    if (key) headers['x-openrouter-key'] = key;
    try {
      var res = await fetch(path, { method: 'POST', headers: headers, body: JSON.stringify(body), signal: ctrl.signal });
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
    $('#lensTabs').innerHTML = CARTS.map(function (c) {
      var active = c.id === state.lens;
      return '<button type="button" role="tab" aria-selected="' + active + '" class="lens-tab' + (active ? ' active' : '') +
        '" data-lens="' + esc(c.id) + '"' + (state.loading ? ' disabled' : '') + '>' +
        '<span class="emoji" aria-hidden="true">' + esc(c.emoji) + '</span>' + esc(c.name) + '</button>';
    }).join('');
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
    $('#articleHead').innerHTML =
      '<div class="ah-lens"><span class="ah-emoji" aria-hidden="true">' + esc(cart.emoji) + '</span>' +
        '<div><div class="ah-name">' + esc(cart.name) + '</div><div class="ah-tag">' + esc(cart.tagline) + '</div></div></div>' +
      '<div class="ah-actions">' +
        '<label class="toggle"><input type="checkbox" data-action="highlight"' + (state.highlight ? ' checked' : '') + '> 팩트 하이라이트</label>' +
        '<button type="button" class="btn ghost small" data-action="copy">📋 복사</button>' +
        '<button type="button" class="btn ghost small" data-action="md">⬇ .md</button>' +
      '</div>' +
      '<div class="ah-ainote" id="aiRewriteNote">' +
        '<span class="ai-badge">AI 재작성</span>' +
        '<span>이 본문은 AI가 ‘' + esc(cart.name) + '’ 말투로 다시 쓴 글입니다. 원문이 본체입니다.</span>' +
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
    if (state.engine === 'sample') {
      flags.push('<span class="flag brand">📄 내장 샘플 · 즉석 체험</span>');
    } else if (state.engine === 'paste') {
      flags.push('<span class="flag warn">🧪 로컬 규칙 렌더 (AI 아님)</span>');
    } else if (state.engine === 'ai') {
      var fm = (state.meta && state.meta.fact) || {};
      var rm = (state.meta && state.meta.render) || {};
      if (fm.cached || rm.cached) flags.push('<span class="flag">⚡ 24h 캐시</span>');
      if (rm.mode === 'openrouter' || fm.mode === 'openrouter') {
        flags.push('<span class="flag brand">🔑 OpenRouter BYO · ' + esc(rm.model || fm.model || '') + '</span>');
      } else if (rm.model || fm.model) {
        flags.push('<span class="flag brand">☁ Workers AI · ' + esc(rm.model || fm.model) + '</span>');
      }
      if (rm.retried) flags.push('<span class="flag warn">↻ Fact-Lock 재시도 1회</span>');
    }
    flags.push('<span class="flag env" id="envFlag" title="로컬·모의 환경(목 API)에서 검증. 실제 Cloudflare 런타임은 배포 후 첫 E2E로 검증 예정">🧪 로컬·모의 검증 · CF 실런타임 미검증</span>');
    $('#resultFlags').innerHTML = flags.join('');
  }

  function renderResultNote() {
    var note;
    if (state.engine === 'sample') {
      note = '내장 샘플: Special Column #40의 fact.json(10 claims)과 렌즈별 사전 작성 원고를 그대로 불러왔습니다. 원문은 GitHub 이슈이며, 수치·조건은 fact.json에서만 옵니다.';
    } else if (state.engine === 'paste') {
      note = '로컬 규칙 기반 체험 렌더입니다. AI가 다시 쓴 글이 아니라 붙여넣은 글에서 수치가 든 문장을 뽑아 카트리지 순서로 배열했고, Fact-Lock은 그대로 동작합니다.';
    } else {
      var rm = (state.meta && state.meta.render) || {};
      var fm = (state.meta && state.meta.fact) || {};
      var byo = rm.mode === 'openrouter' || fm.mode === 'openrouter';
      var model = rm.model || fm.model || '';
      note = 'AI 렌더 · ' + (byo ? 'OpenRouter BYO 키' : 'Workers AI 무료 경로') + (model ? ' (' + model + ')' : '') +
        '. 수치·단위·조건·표지 보존까지만 보장하며, 렌더링은 원문의 대체물이 아닌 읽기 보조입니다.' +
        (rm.note ? ' · ' + rm.note : '');
    }
    note += ' · 검증 환경: 로컬·모의 테스트 통과, 실제 Cloudflare 런타임은 배포 후 미검증.';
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
      var lens = state.lens;
      var renderRes = await apiPost('/api/render', { fact: state.fact, lens: lens, source: pickSource(state.source) }, 60000);
      state.renderings[lens] = renderRes.rendering;
      state.meta.render = renderRes.meta || {};
      state.loading = false;
      hideProgress();
      $('#result').classList.remove('hidden');
      document.body.classList.add('has-result');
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
    state.lens = id;
    renderLensTabs();
    if (state.renderings[id]) { renderAll(); return; }
    if (state.engine === 'ai' && state.online) {
      state.loading = true;
      setLensDisabled(true);
      showProgress('render');
      renderLensTabs();
      renderArticleSkeleton();
      try {
        var r = await apiPost('/api/render', { fact: state.fact, lens: id, source: pickSource(state.source) }, 60000);
        state.renderings[id] = r.rendering;
        state.meta = state.meta || {};
        state.meta.render = r.meta || {};
        state.loading = false;
        hideProgress();
        renderAll();
      } catch (err) {
        state.loading = false;
        hideProgress();
        showError(err);
        renderAll();
      }
      return;
    }
    if (state.engine === 'paste') {
      state.renderings[id] = Core.renderLocalLens(state.fact, cartById(id));
      renderAll();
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
    var input = $('#urlInput');
    if (input) input.value = state.source.url;
    $('#result').classList.remove('hidden');
    document.body.classList.add('has-result');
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

  /* ── 복사 · .md 내려받기 ────────────────────────────────── */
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

  function jumpToClaim(id) {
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
    target.classList.remove('pulse');
    void target.offsetWidth;
    target.classList.add('pulse');
  }

  /* ── BYO 키 (기본 페이지 메모리 · 명시적 체크 시에만 localStorage) ── */
  function loadByo() {
    var loaded = BYO ? BYO.load() : { key: '', model: '', remembered: false, migrated: false };
    $('#byoKey').value = loaded.key || '';
    $('#byoModel').value = loaded.model || 'openai/gpt-4o-mini';
    var rem = $('#byoRemember');
    if (rem) rem.checked = !!loaded.remembered;
    var note = $('#byoMigrated');
    if (note) note.classList.toggle('hidden', !loaded.migrated);
  }

  function saveByo() {
    var k = ($('#byoKey').value || '').trim();
    var m = ($('#byoModel').value || '').trim();
    var remEl = $('#byoRemember');
    var remember = !!(remEl && remEl.checked);
    if (!BYO) {
      toast(k ? '키를 이 페이지 메모리에만 보관합니다 (탭을 닫으면 사라짐)' : '키를 비웠습니다 — 무료 경로를 사용합니다');
      return;
    }
    var r = BYO.save({ key: k, model: m, remember: remember });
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
  }

  function clearByo() {
    if (BYO) BYO.clear();
    $('#byoKey').value = '';
    var remEl = $('#byoRemember');
    if (remEl) remEl.checked = false;
    var note = $('#byoMigrated');
    if (note) note.classList.add('hidden');
    toast('입력·저장된 OpenRouter 키를 모두 지웠습니다');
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
      var btn = e.target && e.target.closest ? e.target.closest('.lens-tab') : null;
      if (btn && btn.dataset.lens) setLens(btn.dataset.lens);
    });
    $('#articleCard').addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
      if (!el) return;
      if (el.dataset.action === 'copy') copyCurrent();
      else if (el.dataset.action === 'md') downloadMd();
    });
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
        $('#byoDetails').open = true;
        $('#byoDetails').scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(function () { $('#byoKey').focus(); }, 350);
      }
    });
    $('#byoSave').addEventListener('click', saveByo);
    $('#byoClear').addEventListener('click', clearByo);
    var remEl = $('#byoRemember');
    if (remEl) remEl.addEventListener('change', saveByo); // 체크 해제 즉시 localStorage에서 삭제
  }

  function init() {
    loadByo();
    bind();
    switchMode('url');
    updatePasteCount();
    renderStatus();
    var params = new URLSearchParams(location.search);
    probeApi().then(function () {
      if (params.get('sample') || params.get('demo') === 'sample') {
        loadSample();
      } else if (params.get('mode') === 'paste') {
        switchMode('paste');
        if (SAMPLES.pasteDemo) { $('#pasteInput').value = SAMPLES.pasteDemo; updatePasteCount(); }
      } else if (params.get('url') && state.online) {
        $('#urlInput').value = params.get('url');
        runUrl(params.get('url'));
      }
    });
    window.__urlLens = { state: state, loadSample: loadSample, runPaste: runPaste, runUrl: runUrl, switchMode: switchMode, setLens: setLens };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
