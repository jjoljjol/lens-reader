/* custom-cart.js — 사용자 커스텀 "내 말투" 카트리지 빌더 (브라우저 localStorage 전용 · Worker 검증 공용)
 * - 저장 위치: 이 브라우저의 localStorage(urlLens.customCarts) 뿐. 계정·서버 저장소에는 올리지 않는다.
 * - BYO 키 정책(urlLens.byo)과 분리된 별도 키를 쓴다.
 * - 렌더 요청 때 선택한 규칙만 fact와 함께 1회성으로 Worker에 전달되며 서버에 저장·로그하지 않는다.
 * - Worker는 같은 toCartridge()로 들어온 카트리지를 길이 제한·허용 필드만 남겨 재검증한다.
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'urlLens.customCarts';
  var MAX_CARTS = 5;
  var LIMITS = {
    name: 24,
    emoji: 4,
    audience: 80,
    ending: 120,
    summaryMin: 20,
    summaryMax: 120,
    summaryDefault: 40,
    bannedWord: 20,
    bannedCount: 12,
    bannedRaw: 400
  };
  // 저장소가 발급하는 내부 id 형식(c로 시작하는 소문자·숫자). 카트리지 id/customId로 다른 렌즈 id를 흉내 내지 못한다.
  var ID_RX = /^c[a-z0-9]{3,23}$/;

  function oneLine(v) {
    return String(v == null ? '' : v).replace(/[\r\n\t\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function clampInt(v, min, max, def) {
    var n = Number(v);
    if (!isFinite(n)) return def;
    n = Math.round(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function parseBanned(input) {
    var raw;
    if (Array.isArray(input)) raw = input.join(',');
    else raw = String(input == null ? '' : input);
    raw = raw.slice(0, LIMITS.bannedRaw);
    var parts = raw.split(/[,，\n;]+/);
    var out = [];
    var seen = {};
    for (var i = 0; i < parts.length && out.length < LIMITS.bannedCount; i++) {
      var w = oneLine(parts[i]).slice(0, LIMITS.bannedWord);
      if (!w) continue;
      var key = w.toLowerCase();
      if (seen[key]) continue;
      seen[key] = 1;
      out.push(w);
    }
    return out;
  }

  /* 폼·API 입력 → 저장 가능한 깨끗한 정의. 이름이 없으면 null */
  function sanitizeDef(input) {
    input = input || {};
    var name = oneLine(input.name).slice(0, LIMITS.name);
    if (!name) return null;
    var emoji = oneLine(input.emoji).slice(0, LIMITS.emoji) || '✍️';
    var audience = oneLine(input.audience).slice(0, LIMITS.audience) || '일반 독자';
    var ending = oneLine(input.ending).slice(0, LIMITS.ending) || "'~다' 문어체. 짧고 담백하게";
    return {
      name: name,
      emoji: emoji,
      audience: audience,
      ending: ending,
      analogy: !!input.analogy,
      summaryLen: clampInt(input.summaryLen, LIMITS.summaryMin, LIMITS.summaryMax, LIMITS.summaryDefault),
      banned: parseBanned(input.banned)
    };
  }

  /* 정의 → 렌더러가 쓰는 카트리지 스펙 (id는 항상 'custom') */
  function toCartridge(def) {
    var d = sanitizeDef(def);
    if (!d) return null;
    return {
      id: 'custom',
      custom: true,
      customId: (def && typeof def.id === 'string' && ID_RX.test(def.id)) ? def.id : null,
      name: d.name,
      emoji: d.emoji,
      tagline: d.audience + '에게 맞춘 내 말투',
      audience: d.audience,
      rules: {
        ending: d.ending,
        rhythm: '한 문장 ' + d.summaryLen + '자 이내. 첫 문단 첫 줄에 한 줄 요약을 둔다',
        structure: '한 줄 요약 → 핵심 수치·조건 → 한계·주의',
        format: '짧은 문단. 소제목·불릿은 꼭 필요할 때만',
        banned: d.banned,
        examples: [],
        analogy: d.analogy
          ? '비유는 글 전체에 하나만 쓰고, 비유 문장 앞에 〔비유〕 표시를 붙인다. 비유는 수치·조건·인과 방향을 바꾸지 않는다.'
          : null
      },
      compression: {
        drops: ['군더더기·반복·과장'],
        keeps: ['한 줄 요약(' + d.summaryLen + '자 이내)', '핵심 수치·단위·조건', '한계']
      }
    };
  }

  function safeGet(storage, key) {
    try { return storage ? storage.getItem(key) : null; } catch (e) { return null; }
  }
  function safeSet(storage, key, val) {
    try { if (storage) { storage.setItem(key, val); return true; } } catch (e) { /* ignore */ }
    return false;
  }

  function createStore(opts) {
    opts = opts || {};
    var storage = opts.storage || null;
    var now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var memoryRaw = null; // storage를 못 쓸 때만 쓰는 메모리 폴백

    function readRaw() {
      var raw = safeGet(storage, STORAGE_KEY);
      if (raw == null) return memoryRaw;
      return raw;
    }
    function readAll() {
      var raw = readRaw();
      if (!raw) return [];
      try {
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        var out = [];
        for (var i = 0; i < arr.length && out.length < MAX_CARTS; i++) {
          var it = arr[i];
          if (!it || typeof it !== 'object') continue;
          var clean = sanitizeDef(it);
          if (!clean) continue;
          if (typeof it.id !== 'string' || !ID_RX.test(it.id)) continue;
          clean.id = it.id;
          clean.createdAt = typeof it.createdAt === 'string' ? it.createdAt : new Date(now()).toISOString();
          out.push(clean);
        }
        return out;
      } catch (e) { return []; }
    }
    function writeAll(list) {
      var raw = JSON.stringify(list);
      if (!safeSet(storage, STORAGE_KEY, raw)) memoryRaw = raw;
    }
    function newId() {
      var base = now().toString(36) + Math.random().toString(36).slice(2, 5);
      return ('c' + base.replace(/[^a-z0-9]/g, '')).slice(0, 16);
    }

    function list() {
      return readAll().map(function (c) { return Object.assign({}, c); });
    }
    function get(id) {
      if (typeof id !== 'string') return null;
      var all = readAll();
      for (var i = 0; i < all.length; i++) if (all[i].id === id) return Object.assign({}, all[i]);
      return null;
    }
    function save(input) {
      input = input || {};
      var clean = sanitizeDef(input);
      if (!clean) return { ok: false, error: 'name_required' };
      var all = readAll();
      var inputId = typeof input.id === 'string' && ID_RX.test(input.id) ? input.id : '';
      if (inputId) {
        for (var i = 0; i < all.length; i++) {
          if (all[i].id === inputId) {
            clean.id = inputId;
            clean.createdAt = all[i].createdAt;
            all[i] = clean;
            writeAll(all);
            return { ok: true, cart: Object.assign({}, clean) };
          }
        }
      }
      if (all.length >= MAX_CARTS) return { ok: false, error: 'max_carts' };
      clean.id = newId();
      var exists = false;
      for (var j = 0; j < all.length; j++) if (all[j].id === clean.id) exists = true;
      if (exists) clean.id = newId();
      clean.createdAt = new Date(now()).toISOString();
      all.push(clean);
      writeAll(all);
      return { ok: true, cart: Object.assign({}, clean) };
    }
    function remove(id) {
      var all = readAll();
      var next = all.filter(function (c) { return c.id !== id; });
      if (next.length === all.length) return false;
      writeAll(next);
      return true;
    }
    function clear() {
      writeAll([]);
    }

    return { list: list, get: get, save: save, remove: remove, clear: clear };
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    MAX_CARTS: MAX_CARTS,
    LIMITS: LIMITS,
    parseBanned: parseBanned,
    sanitizeDef: sanitizeDef,
    toCartridge: toCartridge,
    createStore: createStore
  };
  global.CustomCart = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
