/* byo-store.js — BYO OpenRouter 키 보관 정책 (브라우저 · Node 테스트 공용)
 * - 기본: 페이지 세션 메모리(창을 닫거나 새로고침하면 사라진다). localStorage에 아무것도 쓰지 않는다.
 * - 사용자가 "이 기기에 기억하기" 체크박스를 켜고 저장을 누른 경우에만 localStorage(urlLens.byo)에 보관한다.
 * - 이전 버전이 localStorage(urlLens.byoKey / urlLens.byoModel)에 영구 저장해 둔 키는 읽어서 메모리로 옮기고
 *   저장소에서 즉시 삭제한다(기본 메모리 원칙으로 복귀).
 */
(function (global) {
  'use strict';

  var KEY_PERSIST = 'urlLens.byo';       // { key, model } — 명시적 저장(이 기기에 기억하기)만
  var LEGACY_KEY = 'urlLens.byoKey';     // 구버전 영구 저장 키 — 읽고 삭제
  var LEGACY_MODEL = 'urlLens.byoModel';
  var DEFAULT_MODEL = 'openai/gpt-4o-mini';

  function safeGet(storage, name) {
    try { return storage ? storage.getItem(name) : null; } catch (e) { return null; }
  }
  function safeSet(storage, name, value) {
    try { if (storage) { storage.setItem(name, value); return true; } } catch (e) { /* ignore */ }
    return false;
  }
  function safeRemove(storage, name) {
    try { if (storage) storage.removeItem(name); } catch (e) { /* ignore */ }
  }

  function createStore(opts) {
    opts = opts || {};
    var storage = opts.storage || null;
    var memory = { key: '', model: '', provider: 'openrouter', baseUrl: '', remembered: false };

    function load() {
      var migrated = false;
      var persisted = null;
      var raw = safeGet(storage, KEY_PERSIST);
      if (raw) {
        try {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && typeof parsed.key === 'string') {
            persisted = { key: parsed.key, model: typeof parsed.model === 'string' ? parsed.model : '',
              provider: parsed.provider === 'custom' ? 'custom' : 'openrouter',
              baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '' };
          }
        } catch (e) { persisted = null; }
      }
      if (persisted) {
        memory.key = persisted.key;
        memory.model = persisted.model;
        memory.provider = persisted.provider;
        memory.baseUrl = persisted.baseUrl;
        memory.remembered = true;
      } else {
        var legacyKey = safeGet(storage, LEGACY_KEY);
        var legacyModel = safeGet(storage, LEGACY_MODEL);
        if (legacyKey || legacyModel) {
          memory.key = legacyKey || '';
          memory.model = legacyModel || '';
          memory.remembered = false;
          migrated = true;
        }
      }
      // 구버전 영구 저장 키는 항상 지운다(기본은 메모리)
      safeRemove(storage, LEGACY_KEY);
      safeRemove(storage, LEGACY_MODEL);
      return { key: memory.key, model: memory.model, provider: memory.provider, baseUrl: memory.baseUrl, remembered: memory.remembered, migrated: migrated };
    }

    function save(input) {
      input = input || {};
      var key = String(input.key || '').trim();
      var model = String(input.model || '').trim();
      var remember = !!input.remember;
      memory.key = key;
      memory.model = model;
      memory.provider = input.provider === 'custom' ? 'custom' : 'openrouter';
      memory.baseUrl = String(input.baseUrl || '').trim();
      memory.remembered = remember && !!key;
      safeRemove(storage, LEGACY_KEY);
      safeRemove(storage, LEGACY_MODEL);
      if (remember && key) {
        var ok = safeSet(storage, KEY_PERSIST, JSON.stringify({ key: key, model: model, provider: memory.provider, baseUrl: memory.baseUrl }));
        if (!ok) {
          memory.remembered = false;
          return { remembered: false, persistFailed: true };
        }
        return { remembered: true, persistFailed: false };
      }
      safeRemove(storage, KEY_PERSIST);
      return { remembered: false, persistFailed: false };
    }

    function clear() {
      memory.key = '';
      memory.model = '';
      memory.provider = 'openrouter';
      memory.baseUrl = '';
      memory.remembered = false;
      safeRemove(storage, KEY_PERSIST);
      safeRemove(storage, LEGACY_KEY);
      safeRemove(storage, LEGACY_MODEL);
    }

    return {
      load: load,
      save: save,
      clear: clear,
      snapshot: function () { return { key: memory.key, model: memory.model, provider: memory.provider, baseUrl: memory.baseUrl, remembered: memory.remembered }; }
    };
  }

  var api = {
    createStore: createStore,
    KEY_PERSIST: KEY_PERSIST,
    LEGACY_KEY: LEGACY_KEY,
    LEGACY_MODEL: LEGACY_MODEL,
    DEFAULT_MODEL: DEFAULT_MODEL
  };
  global.ByoStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
