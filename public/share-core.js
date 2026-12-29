/* share-core.js — 공유 시트(Web Share Target) 파라미터 해석 + 공유용 Markdown 생성 (순수 함수)
 * 브라우저: window.ShareCore · Node 테스트: globalThis.ShareCore
 * - 외부 기사 본문을 저장하거나 서버로 보내지 않는다. 이미 사용자가 공유한 URL/텍스트만 해석한다.
 */
(function (global) {
  'use strict';

  var URL_RX = /https?:\/\/[^\s<>"'`]+/i;
  var TRAIL_RX = /[)\].,;:!?}>'"」，。、]+$/;

  /* 문자열 안에서 첫 번째 http(s) URL을 추출·검증한다. 없으면 '' */
  function extractFirstUrl(text) {
    var s = String(text == null ? '' : text);
    var m = s.match(URL_RX);
    if (!m) return '';
    var raw = m[0];
    for (var i = 0; i < 4; i++) {
      var trimmed = raw.replace(TRAIL_RX, '');
      if (trimmed === raw) break;
      raw = trimmed;
    }
    return validateUrl(raw);
  }

  function validateUrl(raw) {
    var s = String(raw || '').trim();
    if (!s || s.length > 2048) return '';
    try {
      var u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (u.username || u.password) return '';
      return u.toString();
    } catch (e) { return ''; }
  }

  /* Android 공유 시트가 넘기는 ?url=&text=&title= 해석
   * 우선순위: url 파라미터 → text 안의 URL → title 안의 URL → (URL 없으면) 텍스트 붙여넣기
   * 반환: { kind: 'url'|'paste'|'text'|'none', url, text, title }
   */
  function parseShareQuery(search) {
    var params;
    if (search && typeof search.get === 'function') params = search;
    else {
      try { params = new URLSearchParams(String(search || '')); } catch (e) { params = new URLSearchParams(''); }
    }
    var rawUrl = String(params.get('url') || '').trim();
    var rawText = String(params.get('text') || '').trim();
    var rawTitle = String(params.get('title') || '').trim();

    var url = validateUrl(rawUrl) || extractFirstUrl(rawUrl);
    if (!url) url = extractFirstUrl(rawText);
    if (!url) url = extractFirstUrl(rawTitle);

    if (url) {
      // 공유된 text에 URL 말고 다른 문장이 섞여 있으면 제목 후보로만 남긴다
      var extra = rawText.replace(URL_RX, '').replace(/\s+/g, ' ').trim();
      return {
        kind: 'url',
        url: url,
        title: (rawTitle || extra).slice(0, 200),
        text: rawText.slice(0, 20000)
      };
    }

    var combined = [rawTitle, rawText].filter(Boolean).join('\n').trim();
    if (!combined) return { kind: 'none', url: '', text: '', title: '' };
    if (combined.length >= 120) {
      return { kind: 'paste', url: '', title: rawTitle.slice(0, 200), text: combined.slice(0, 20000) };
    }
    return { kind: 'text', url: '', title: rawTitle.slice(0, 200), text: combined.slice(0, 20000) };
  }

  /* 현재 렌즈 결과를 정직한 출처·검증 범위와 함께 공유용 Markdown으로 만든다 */
  function buildShareMarkdown(input) {
    input = input || {};
    var md = String(input.rendering || '').trim();
    var src = input.source || {};
    var a = input.analysis || {};
    var title = String(src.title || src.site || '원문');
    var url = /^https?:\/\//i.test(String(src.url || '')) ? String(src.url) : '';
    var lines = [];
    lines.push('# ' + title);
    lines.push('');
    lines.push('> 렌즈: ' + String(input.cartName || '알 수 없음') + ' · ' + String(input.outputLabel || 'AI 재작성'));
    if (url) lines.push('> 원문: ' + title + ' — ' + url);
    else lines.push('> 원문: ' + String(input.originLabel || '붙여넣은 텍스트') + ' (URL 없음)');
    if (input.originLabel) lines.push('> 출처 구분: ' + String(input.originLabel));
    if (a && typeof a.numericTotal === 'number') {
      lines.push('> Fact-Lock: 팩트 ' + a.numericPassed + '/' + a.numericTotal +
        ' · 숫자·단위 ' + a.tokenPassed + '/' + a.tokenTotal +
        ' · 조건 ' + a.condPassed + '/' + a.condTotal +
        ' · 불확실성 ' + a.uncPassed + '/' + a.uncTotal);
    }
    if (input.scope) lines.push('> 검증 범위: ' + String(input.scope));
    lines.push('> 이 텍스트는 원문의 구조화·요약이며 개인 열람용입니다. 원문이 본체이며 공개 게시·재판매를 금지합니다.');
    lines.push('');
    lines.push(md);
    if (url) {
      lines.push('');
      lines.push('— 원문: ' + url);
    }
    return lines.join('\n');
  }

  var api = {
    extractFirstUrl: extractFirstUrl,
    validateUrl: validateUrl,
    parseShareQuery: parseShareQuery,
    buildShareMarkdown: buildShareMarkdown
  };
  global.ShareCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
