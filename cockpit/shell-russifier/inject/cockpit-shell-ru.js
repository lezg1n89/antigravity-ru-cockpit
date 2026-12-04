/**
 * Единая точка запуска русификатора оболочки Antigravity 2.0 и строки Пульта над чатом.
 * Встраивается патчером patcher.mjs в app.asar вместе с локальным словарём dictionary/ru-RU.json.
 * Не выполняет никаких сетевых запросов.
 */
(function (root) {
  'use strict';

  function bootCockpitShellRu(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var win = opts.window || (typeof window !== 'undefined' ? window : root);
    if (!doc) return null;

    var docEl = doc.documentElement;
    if (docEl && docEl.getAttribute && docEl.getAttribute('data-agy-ru-booted') === '1') {
      return win.__agyRuRuntime || null;
    }
    if (docEl && docEl.setAttribute) {
      docEl.setAttribute('data-agy-ru-booted', '1');
    }

    var i18nMod = opts.i18n || (win && win.__agyRuI18n) || (root && root.__agyRuI18n);
    var chatBarMod = opts.chatBar || (win && win.__agyRuChatBar) || (root && root.__agyRuChatBar);
    var dictionary = opts.dictionary || (win && win.__AGY_RU_DICTIONARY__) || (root && root.__AGY_RU_DICTIONARY__) || {};

    var i18nEngine = null;
    if (i18nMod && typeof i18nMod.createI18nEngine === 'function') {
      var syncLangToHost = function (lang) {
        try {
          if (win && win.__agyRuHud && typeof win.__agyRuHud.setLang === 'function') {
            win.__agyRuHud.setLang(lang);
          }
        } catch (_syncErr) {
          // Игнорируем недоступный IPC в автономном режиме
        }
      };
      i18nEngine = i18nMod.createI18nEngine({
        document: doc,
        window: win,
        dictionary: dictionary,
        onLanguageChange: syncLangToHost,
      });
      i18nEngine.start();
      syncLangToHost(i18nEngine.getLanguage());
    }

    var chatBar = null;
    if (chatBarMod && typeof chatBarMod.createChatBarController === 'function') {
      chatBar = chatBarMod.createChatBarController({
        document: doc,
        window: win,
        autoOpenNewSession: opts.autoOpenNewSession !== false,
      });
      chatBar.start();
    }

    var runtime = {
      version: '1.0.0',
      i18n: i18nEngine,
      chatBar: chatBar,
      destroy: function () {
        if (i18nEngine) i18nEngine.destroy();
        if (chatBar) chatBar.destroy();
        if (docEl && docEl.removeAttribute) {
          docEl.removeAttribute('data-agy-ru-booted');
        }
      },
    };

    if (win) {
      win.__agyRuRuntime = runtime;
    }
    return runtime;
  }

  root.__agyRuBoot = bootCockpitShellRu;
  if (typeof module === 'object' && module.exports) {
    module.exports = { bootCockpitShellRu: bootCockpitShellRu };
  }
  if (typeof document !== 'undefined' && !root.__AGY_RU_NO_AUTOBOOT__) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        bootCockpitShellRu();
      });
    } else {
      bootCockpitShellRu();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
