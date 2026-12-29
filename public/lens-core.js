/* lens-core.js — AIorSI URL Lens Reader 공용 코어
 * - Fact-Lock 검사기(FactLock): 온디맨드 렌더링 프로토타입(downloads/on-demand-render-proto)의 검사기를 그대로 이식
 *   (숫자·단위 토큰 / 조건 / 불확실성 / 미출처 숫자 / 카트리지 금지어)
 * - fact.json 스키마 검증(validateFactSchema)
 * - 붙여넣기 체험용 규칙 기반 fact 빌더(buildHeuristicFact) + 로컬 렌더러(renderLocalLens)
 * 브라우저: window.LensCore / window.FactLock · Worker/Node: globalThis.LensCore / globalThis.FactLock
 */
(function (global) {
  'use strict';

  var RX_ESC = /[.*+?^${}()|[\]\\]/g;

  function escRx(s) { return String(s).replace(RX_ESC, '\\$&'); }

  /* 비교용 정규화: 소문자, 공백·하이픈 제거, ×/℃ 통일 */
  function normPlain(s) {
    return String(s).toLowerCase()
      .replace(/[×✕✖]/g, 'x')
      .replace(/℃/g, '°c')
      .replace(/[–—~〜]/g, '-')
      .replace(/[\s\-_]/g, '');
  }

  /* fact.json 토큰 하나 → 관대한 정규식 (공백 유연, ×↔x, °C↔℃) */
  function tokenRegex(alt) {
    var rx = escRx(alt).split(/\s+/).join('\\s*');
    rx = rx.replace(/×/g, '[×xX]');
    rx = rx.replace(/°C/g, '\u0001').replace(/℃/g, '\u0001').replace(/°/g, '\u0001');
    rx = rx.replace(/\u0001/g, '\\s?[°℃]C?');
    if (/^\d/.test(alt)) rx = '(?<![\\d.,])' + rx + '(?![\\d])';
    return rx;
  }

  /* 렌더링 문장 안에서 fact.json 토큰이 실제로 발견된 위치들 */
  function findFactSpans(text, fact) {
    var spans = [];
    var claims = (fact && fact.claims) || [];
    for (var i = 0; i < claims.length; i++) {
      var c = claims[i];
      var nums = c.numbers || [];
      for (var j = 0; j < nums.length; j++) {
        var n = nums[j];
        var alts = [n.token].concat(n.aliases || []);
        for (var k = 0; k < alts.length; k++) {
          var re = new RegExp(tokenRegex(alts[k]), 'gi');
          var m;
          while ((m = re.exec(text))) {
            if (m[0].length === 0) { re.lastIndex++; continue; }
            spans.push({ start: m.index, end: m.index + m[0].length, claim: c.id, token: n.token });
          }
        }
      }
    }
    spans.sort(function (a, b) { return a.start - b.start || (b.end - b.start) - (a.end - a.start); });
    var out = [];
    for (var s = 0; s < spans.length; s++) {
      var hit = false;
      for (var o = 0; o < out.length; o++) {
        if (spans[s].start < out[o].end && spans[s].end > out[o].start) { hit = true; break; }
      }
      if (!hit) out.push(spans[s]);
    }
    out.sort(function (a, b) { return a.start - b.start; });
    return out;
  }

  /* 팩트 잠금에 없는(미출처) 숫자 찾기 */
  function findUnregistered(text, spans, fact) {
    var allowed = {};
    var claims = (fact && fact.claims) || [];
    for (var i = 0; i < claims.length; i++) {
      var nums = claims[i].numbers || [];
      for (var j = 0; j < nums.length; j++) {
        var v = nums[j].value;
        if (v !== null && v !== undefined) allowed[String(v)] = 1;
      }
    }
    var wl = (fact && fact.fact_layer && fact.fact_layer.whitelist_numbers) || [];
    for (var w = 0; w < wl.length; w++) allowed[String(wl[w])] = 1;

    var out = [];
    var seen = {};
    var patterns = [
      /\d[\d,]*\.\d+/g,
      /\d[\d,]*\s?(?:%|×|배|℃|°C|GB|TB|MB|ms|reads|리드|개|건|번|명|초)/gi
    ];
    for (var p = 0; p < patterns.length; p++) {
      var re = patterns[p];
      var m;
      while ((m = re.exec(text))) {
        var start = m.index, end = m.index + m[0].length;
        var inside = false;
        for (var s = 0; s < spans.length; s++) {
          if (start >= spans[s].start && start < spans[s].end) { inside = true; break; }
        }
        if (inside) continue;
        var rawNum = (m[0].match(/^\d[\d,]*(?:\.\d+)?/) || [''])[0].replace(/,/g, '');
        if (allowed[rawNum]) continue;
        var key = start + '|' + m[0];
        if (seen[key]) continue;
        seen[key] = 1;
        out.push({ text: m[0].trim(), start: start, end: end, value: rawNum });
      }
    }
    return out;
  }

  /* 검증 범위 명시 — Fact-Lock이 잡는 것/못 잡는 것 (배지가 "전부 맞다"로 읽히지 않게) */
  var VERIFICATION_SCOPE = {
    title: 'Fact-Lock 검증 범위',
    checked: ['수치·단위 토큰 1:1 대조', '조건 키워드', '불확실성·범위 표지', '미출처 숫자 검출', '카트리지 금지어 검출'],
    notChecked: ['의미 반전(상승↔감소)', '인과·비유의 의미 왜곡(NLI)', '문장 간 논리 일관성'],
    summary: '수치·단위·조건·불확실성 표지 1:1 대조 + 미출처 숫자·금지어 검출까지 — 의미 반전(상승↔감소)·인과 왜곡은 미포함(v1.1 NLI)'
  };

  /* 비유 문장 표시(〔비유〕) 위치 */
  var ANALOGY_MARKER_RX = /〔\s*비유\s*〕/g;
  function findAnalogies(text) {
    var out = [];
    var s = String(text || '');
    ANALOGY_MARKER_RX.lastIndex = 0;
    var m;
    while ((m = ANALOGY_MARKER_RX.exec(s))) out.push({ start: m.index, end: m.index + m[0].length });
    return out;
  }

  /* 현재 카트리지의 금지어(AI 티) 스캔 */
  function findBanned(text, cart) {
    var out = [];
    var low = text.toLowerCase();
    var banned = (cart && cart.rules && cart.rules.banned) || [];
    for (var i = 0; i < banned.length; i++) {
      var w = banned[i];
      if (!w) continue;
      var lw = w.toLowerCase();
      var idx = low.indexOf(lw);
      while (idx !== -1) {
        out.push({ word: w, start: idx, end: idx + w.length });
        idx = low.indexOf(lw, idx + lw.length);
      }
    }
    return out;
  }

  function analyze(text, cart, fact) {
    text = String(text || '');
    var spans = findFactSpans(text, fact);
    var np = normPlain(text);

    var claims = [];
    var numericTotal = 0, numericPassed = 0;
    var tokenTotal = 0, tokenPassed = 0;
    var condTotal = 0, condPassed = 0;
    var uncTotal = 0, uncPassed = 0;
    var uncClaimsTotal = 0, uncClaimsPassed = 0;

    var all = (fact && fact.claims) || [];
    for (var i = 0; i < all.length; i++) {
      var c = all[i];
      if (!c.lock) continue;
      var missingTokens = [];
      var missingGroups = [];
      var nums = c.numbers || [];
      for (var j = 0; j < nums.length; j++) {
        tokenTotal += 1;
        var found = false;
        for (var s = 0; s < spans.length; s++) {
          if (spans[s].claim === c.id && spans[s].token === nums[j].token) { found = true; break; }
        }
        if (found) tokenPassed += 1; else missingTokens.push(nums[j].token);
      }
      var kws = c.keywords || [];
      for (var g = 0; g < kws.length; g++) {
        var grp = kws[g];
        var isUnc = (grp.kind === 'uncertainty' || grp.kind === 'scope' || grp.kind === 'topic');
        if (isUnc) uncTotal += 1; else condTotal += 1;
        var any = grp.any || [];
        var ok = false;
        for (var a = 0; a < any.length; a++) {
          if (np.indexOf(normPlain(any[a])) !== -1) { ok = true; break; }
        }
        if (ok) { if (isUnc) uncPassed += 1; else condPassed += 1; }
        else missingGroups.push(grp.label || (any[0] || '?'));
      }
      var passed = missingTokens.length === 0 && missingGroups.length === 0;
      if (c.lock === 'numeric') { numericTotal += 1; if (passed) numericPassed += 1; }
      else { uncClaimsTotal += 1; if (passed) uncClaimsPassed += 1; }
      claims.push({ id: c.id, claim: c, passed: passed, missingTokens: missingTokens, missingGroups: missingGroups });
    }

    var unregistered = findUnregistered(text, spans, fact);
    var banned = findBanned(text, cart);

    var factOk = numericPassed === numericTotal && tokenPassed === tokenTotal &&
                 condPassed === condTotal && uncPassed === uncTotal && unregistered.length === 0;
    var styleOk = banned.length === 0;
    var status = factOk ? (styleOk ? 'ok' : 'warn') : 'bad';

    return {
      spans: spans,
      claims: claims,
      numericTotal: numericTotal, numericPassed: numericPassed,
      tokenTotal: tokenTotal, tokenPassed: tokenPassed,
      condTotal: condTotal, condPassed: condPassed,
      uncTotal: uncTotal, uncPassed: uncPassed,
      uncClaimsTotal: uncClaimsTotal, uncClaimsPassed: uncClaimsPassed,
      unregistered: unregistered,
      banned: banned,
      factOk: factOk,
      styleOk: styleOk,
      status: status,
      analogyCount: findAnalogies(text).length,
      verificationScope: VERIFICATION_SCOPE.summary,
      missingClaimCount: numericTotal - numericPassed,
      missingTokenCount: tokenTotal - tokenPassed
    };
  }

  var FL = {
    normPlain: normPlain,
    tokenRegex: tokenRegex,
    findFactSpans: findFactSpans,
    findUnregistered: findUnregistered,
    findBanned: findBanned,
    findAnalogies: findAnalogies,
    VERIFICATION_SCOPE: VERIFICATION_SCOPE,
    analyze: analyze
  };

  /* ── fact.json 스키마 검증 (Worker · 브라우저 공용) ─────── */
  function validateFactSchema(fact) {
    var errors = [];
    if (!fact || typeof fact !== 'object') return { ok: false, errors: ['fact.json이 객체가 아닙니다.'] };
    if (!fact.fact_layer || typeof fact.fact_layer !== 'object') errors.push('fact_layer가 없습니다.');
    if (!Array.isArray(fact.claims) || fact.claims.length === 0) {
      errors.push('claims[]가 비어 있습니다.');
    } else if (fact.claims.length > 20) {
      errors.push('claims가 너무 많습니다(최대 20).');
    } else {
      fact.claims.forEach(function (c, i) {
        var tag = (c && c.id) ? c.id : 'claims[' + i + ']';
        if (!c || typeof c !== 'object') { errors.push(tag + ': 객체가 아닙니다.'); return; }
        if (typeof c.statement !== 'string' || !c.statement.trim()) errors.push(tag + ': statement가 없습니다.');
        if (c.numbers && !Array.isArray(c.numbers)) errors.push(tag + ': numbers는 배열이어야 합니다.');
        (c.numbers || []).forEach(function (n, j) {
          if (!n || typeof n.token !== 'string' || !n.token.trim()) errors.push(tag + ': numbers[' + j + '].token이 없습니다.');
        });
        if (c.keywords && !Array.isArray(c.keywords)) errors.push(tag + ': keywords는 배열이어야 합니다.');
        (c.keywords || []).forEach(function (g, j) {
          if (!g || !Array.isArray(g.any) || g.any.length === 0) errors.push(tag + ': keywords[' + j + '].any가 없습니다.');
        });
        if (c.lock && c.lock !== 'numeric' && c.lock !== 'uncertainty') errors.push(tag + ': lock 값이 잘못되었습니다(' + c.lock + ').');
      });
    }
    return { ok: errors.length === 0, errors: errors };
  }

  /* ── 붙여넣기 체험: 규칙 기반 fact 빌더 ───────────────── */
  var HEURISTIC_UNIT_RX = /(?:%|×|배|℃|°C|GB|TB|MB|KB|ms|reads?|리드|trajectory-beats\/s|초|개|건|번|명)/;

  function findNumericTokens(sentence) {
    var re = /\d[\d,]*(?:\.\d+)?\s*(?:%|×|배|℃|°C|GB|TB|MB|KB|ms|reads?|리드|trajectory-beats\/s|초|개|건|번|명)?/g;
    var out = [], seen = {}, m;
    while ((m = re.exec(sentence))) {
      var raw = m[0].trim();
      if (!raw) continue;
      var before = m.index > 0 ? sentence.charAt(m.index - 1) : '';
      if (/[\d.,A-Za-z]/.test(before)) continue;
      var numMatch = raw.match(/^\d[\d,]*(?:\.\d+)?/);
      if (!numMatch) continue;
      var after = m.index + m[0].length < sentence.length ? sentence.charAt(m.index + m[0].length) : '';
      if (/[A-Za-z]/.test(after)) continue;
      var token = raw.replace(/\s+/g, ' ');
      var unitPart = token.slice(numMatch[0].length).trim();
      var hasUnit = HEURISTIC_UNIT_RX.test(unitPart);
      var hasDecimal = token.indexOf('.') !== -1;
      var hasComma = token.indexOf(',') !== -1;
      if (!hasUnit && !hasDecimal && !hasComma) continue;
      var value = numMatch[0].replace(/,/g, '');
      if (seen[value]) continue;
      seen[value] = 1;
      out.push({ token: token, value: value, unit: unitPart || null, aliases: [] });
    }
    return out;
  }

  function splitSentences(text) {
    var t = String(text || '').replace(/\r/g, '').replace(/\*\*|__|`/g, '').replace(/^[#>\s-]+/gm, '');
    t = t.replace(/([.!?。])\s+(?=[A-Z0-9가-힣"“(])/g, '$1\n');
    t = t.replace(/\n+/g, '\n');
    return t.split('\n').map(function (s) { return s.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
  }

  function buildHeuristicFact(text, meta) {
    meta = meta || {};
    var src = String(text || '').trim();
    var sentences = splitSentences(src);
    var claims = [];
    var used = {};
    var tokensTotal = 0;
    for (var i = 0; i < sentences.length && claims.length < 8; i++) {
      var s = sentences[i];
      if (s.length < 8) continue;
      var toks = findNumericTokens(s);
      if (!toks.length) continue;
      var dup = false;
      for (var d = 0; d < toks.length; d++) if (used[toks[d].value]) dup = true;
      if (dup) continue;
      var stmt = s.length > 220 ? s.slice(0, 217).trim() + '…' : s;
      for (var u = 0; u < toks.length; u++) used[toks[u].value] = 1;
      tokensTotal += toks.length;
      claims.push({
        id: 'C' + (claims.length + 1),
        short: (toks[0].token + (toks.length > 1 ? ' 외 ' + (toks.length - 1) : '')).slice(0, 40),
        type: 'measurement',
        status: 'measured',
        status_ko: '측정',
        lock: 'numeric',
        statement: stmt,
        statement_en: '',
        numbers: toks,
        conditions: [],
        keywords: [],
        uncertainty: null,
        caveat: null,
        quote: stmt,
        source_section: '붙여넣은 텍스트'
      });
    }
    var years = {};
    var yre = /\b(?:19|20)\d{2}\b/g, ym;
    while ((ym = yre.exec(src))) years[Number(ym[0])] = 1;
    var whitelist = Object.keys(years).map(Number);
    var headline = String(meta.title || '').trim();
    if (!headline) headline = (sentences[0] || '붙여넣은 글').slice(0, 80);
    return {
      '@context': 'https://schema.org',
      '@type': 'TechArticle',
      headline: headline,
      headline_ko: headline,
      description: claims.slice(0, 2).map(function (c) { return c.statement; }).join(' ').slice(0, 300),
      inLanguage: meta.lang || 'ko',
      datePublished: meta.published || null,
      author: { '@type': 'Person', name: 'Scientific Translator · AIorSI' },
      publisher: { '@type': 'Organization', name: 'AIorSI', url: 'https://jjoljjol.github.io/' },
      url: meta.url || '',
      isPartOf: { '@type': 'CreativeWorkSeries', name: 'AIorSI URL Lens Reader' },
      fact_layer: {
        version: '1.0.0',
        locked: true,
        extracted_at: new Date().toISOString().slice(0, 10),
        source_ref: meta.url || '붙여넣은 텍스트',
        rule: '숫자·단위·조건·불확실성 표시는 이 파일에 있는 값만 쓴다. 스타일 카트리지는 표현만 바꾸며 여기 값을 바꿀 수 없다.',
        lock_summary: { numeric_claims: claims.length, numeric_tokens: tokensTotal, condition_groups: 0, uncertainty_groups: 0 },
        whitelist_numbers: whitelist
      },
      claims: claims
    };
  }

  /* ── 붙여넣기 체험: 규칙 기반 로컬 렌더러 (AI 아님) ────── */
  function renderLocalLens(fact, cart) {
    var claims = (fact && fact.claims) || [];
    var title = (fact && (fact.headline_ko || fact.headline)) || '렌즈 브리핑';
    var statements = claims.map(function (c) { return c.statement; });
    var id = cart && cart.id;
    var note = '이 렌더링은 붙여넣은 글에서 규칙 기반으로 수치만 잠근 로컬 체험용 원고입니다. AI 서버 연결 시 카트리지 말투로 다시 씁니다.';
    var out = [];
    var i;
    if (id === 'worker') {
      out.push('# ' + title, '', '## 결론 3줄', '');
      var top = statements.slice(0, 3);
      for (i = 0; i < top.length; i++) {
        var line = top[i];
        // SIM 의견: 3줄 요약 안에 '그래서 뭘 해야 하나' 행동 한 줄을 넣는다
        if (i === top.length - 1) line += ' 그래서 지금은 원문에서 조건과 단위를 확인한 뒤 인용하세요.';
        out.push((i + 1) + '. ' + line);
      }
      if (statements.length > 3) {
        out.push('', '## 그 밖의 수치', '');
        for (i = 3; i < statements.length; i++) out.push('- ' + statements[i]);
      }
      out.push('', '## 지금 할 일', '');
      out.push('- [ ] 원문에서 각 수치가 측정된 조건과 범위를 확인하세요.');
      out.push('- [ ] 숫자를 인용할 때 단위와 기준을 함께 적으세요.');
      out.push('', '> ' + note);
      return out.join('\n');
    }
    if (id === 'friendly') {
      out.push('# ' + title, '');
      out.push('붙여넣은 글에서 숫자가 들어간 문장만 골라서, 숫자를 건드리지 않고 그대로 잠가 두었어요.', '');
      for (i = 0; i < statements.length; i++) { out.push(statements[i], ''); }
      out.push(note);
      return out.join('\n').trim();
    }
    if (id === 'mine') {
      out.push('# ' + title, '');
      for (i = 0; i < statements.length; i++) { out.push(statements[i], ''); }
      out.push('한 줄. 숫자는 원문 그대로 잠그고, 말만 바꿉니다.');
      return out.join('\n');
    }
    out.push('# ' + title, '', '## 핵심 수치', '');
    for (i = 0; i < statements.length; i++) out.push('- ' + statements[i]);
    out.push('', '## 한계', '', '- ' + note);
    return out.join('\n');
  }

  var core = {
    version: '0.1.0',
    FactLock: FL,
    validateFactSchema: validateFactSchema,
    buildHeuristicFact: buildHeuristicFact,
    renderLocalLens: renderLocalLens,
    splitSentences: splitSentences,
    findNumericTokens: findNumericTokens
  };

  global.LensCore = core;
  global.FactLock = FL;
})(typeof globalThis !== 'undefined' ? globalThis : this);
