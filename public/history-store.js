/* history-store.js — 로컬 최근 렌즈 히스토리 (메타데이터만 · 브라우저 localStorage 전용)
 * 원칙: 저장하는 것은 제목·URL·렌즈·시각·종류뿐.
 *       원문 본문, 붙여넣은 텍스트, fact.json, 렌더링 원고는 절대 저장하지 않는다(넘겨도 버린다).
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'urlLens.history';
  var MAX_ITEMS = 12;

  function safeGet(storage, key) {
    try { return storage ? storage.getItem(key) : null; } catch (e) { return null; }
  }
  function safeSet(storage, key, val) {
    try { if (storage) { storage.setItem(key, val); return true; } } catch (e) { /* ignore */ }
    return false;
  }
  function clip(v, n) {
    return String(v == null ? '' : v).replace(/[\r\n\t\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  }
  function cleanUrl(raw) {
    var s = String(raw || '').trim();
    if (!s || s.length > 2048) return '';
    try {
      var u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (u.username || u.password) return '';
      return u.toString();
    } catch (e) { return ''; }
  }
  var LENS_RX = /^[a-z0-9:_-]{1,48}$/i;

  /* 허용 필드만 남긴다 — 그 밖의 어떤 필드(본문·원고·fact 등)도 버린다 */
  function sanitizeEntry(entry, idOverride) {
    if (!entry || typeof entry !== 'object') return null;
    var kind = entry.kind === 'sample' ? 'sample' : 'url';
    var url = cleanUrl(entry.url);
    if (kind === 'url' && !url) return null;
    if (kind === 'sample' && !url) url = '';
    var title = clip(entry.title, 120) || (kind === 'sample' ? '내장 샘플' : url);
    var lens = (typeof entry.lens === 'string' && LENS_RX.test(entry.lens)) ? entry.lens : 'researcher';
    var id = idOverride || (kind === 'sample' ? 'sample' : 'url:' + url);
    var at = (typeof entry.at === 'string' && !isNaN(Date.parse(entry.at))) ? entry.at : null;
    return { id: id, kind: kind, url: url, title: title, lens: lens, at: at };
  }

  function createStore(opts) {
    opts = opts || {};
    var storage = opts.storage || null;
    var now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var memoryRaw = null;

    function readAll() {
      var raw = safeGet(storage, STORAGE_KEY);
      if (raw == null) raw = memoryRaw;
      if (!raw) return [];
      try {
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        var out = [];
        for (var i = 0; i < arr.length && out.length < MAX_ITEMS; i++) {
          var e = sanitizeEntry(arr[i], typeof arr[i].id === 'string' ? arr[i].id : null);
          if (e) { e.at = e.at || new Date(now()).toISOString(); out.push(e); }
        }
        return out;
      } catch (e2) { return []; }
    }
    function writeAll(list) {
      var raw = JSON.stringify(list);
      if (!safeSet(storage, STORAGE_KEY, raw)) memoryRaw = raw;
    }

    function list() {
      return readAll().map(function (e) { return Object.assign({}, e); });
    }

    /* add(entry, { touch: false }) — touch false면 기존 항목의 시각을 유지(렌즈만 바꾼 경우) */
    function add(entry, o) {
      var clean = sanitizeEntry(entry);
      if (!clean) return null;
      var all = readAll();
      var existing = null;
      for (var i = 0; i < all.length; i++) if (all[i].id === clean.id) { existing = all[i]; break; }
      var touch = !(o && o.touch === false);
      var keepAt = existing && !touch && existing.at;
      clean.at = keepAt ? existing.at : new Date(now()).toISOString();
      var rest = all.filter(function (e) { return e.id !== clean.id; });
      rest.unshift(clean);
      writeAll(rest.slice(0, MAX_ITEMS));
      return Object.assign({}, clean);
    }

    function remove(id) {
      var all = readAll();
      var next = all.filter(function (e) { return e.id !== id; });
      if (next.length === all.length) return false;
      writeAll(next);
      return true;
    }
    function clear() {
      writeAll([]);
    }

    return { list: list, add: add, remove: remove, clear: clear };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    MAX_ITEMS: MAX_ITEMS,
    sanitizeEntry: sanitizeEntry,
    createStore: createStore
  };
  global.LensHistory = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
