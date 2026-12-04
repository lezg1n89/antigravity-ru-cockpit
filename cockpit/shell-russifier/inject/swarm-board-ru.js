/**
 * Точка запуска русификатора для встроенного фрейма Доски Роя (swarm_board).
 * Внедряется главным процессом Electron только во фреймы plugin://, где
 * подтверждены маркеры Доски Роя, чтобы не затрагивать другие плагины.
 * Защищает текст сообщений агентов, код, имена участников и вкладку Raw.
 */
(function (root, factory) {
  var exported = factory(root);
  root.__agyRuSwarmBoard = exported;
  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var SWARM_BOARD_MARKERS =
    '[data-testid="swarm-board"], [data-testid="swarm-empty-state"], [data-testid="swarm-loading"]';

  /**
   * Защищённые зоны контента Доски Роя:
   * посты агентов, код, имена участников, каналы, сырой JSON/JSONL,
   * изолированный iframe нарратора и пользовательские формулировки задач.
   */
  var SWARM_BOARD_IGNORED_SELECTORS = [
    '.msg-body',
    '.msg-author',
    '.msg-to',
    '.msg-channel',
    '.sys-text',
    '#raw',
    '#raw-meta .path',
    '.raw-btn',
    '#ov-frame',
    '.ov-iframe',
    '.ov-who',
    '.ov-sys-text',
    '.o2-goal',
    '.o2-runsum',
    '.o2-runt',
    '.o2-runnote',
    '.o2-donem',
    '.o2-who',
    '.o2-thg',
    '.o2-askb',
    '.o2-askl',
    '.o2-cb',
    '.o2-sttag',
    '.o2-sttxt',
    '.o2-lb',
    '.o2-rcap',
    '.o2-tvcap',
    '.o2-mauth',
    '.o2-mrole',
    '.o2-mnow',
    '.hv-nm',
    '.hv-cht',
    '.hv-rh',
    '.hv-rl',
    '#gif-modal-title',
    '#swarm-meta',
    '[data-testid="swarm-member-owner"]',
    '[data-testid="swarm-member-workspace"]',
    '[data-testid="swarm-running-activity"]',
    '[data-testid="swarm-member-activity"]',
    '[data-testid="swarm-overview-iframe"]',
    '[data-testid="swarm-raw"]',
  ];

  function isSwarmBoardDocument(doc) {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    try {
      return Boolean(doc.querySelector(SWARM_BOARD_MARKERS));
    } catch (_err) {
      return false;
    }
  }

  function bootSwarmBoardRu(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var win = opts.window || (typeof window !== 'undefined' ? window : root);
    if (!isSwarmBoardDocument(doc)) return null;

    var initialLang = opts.initialLang === 'en' ? 'en' : 'ru';
    if (win && win.__agyRuSwarmI18n && typeof win.__agyRuSwarmI18n.setLanguage === 'function') {
      if (opts.initialLang === 'en' || opts.initialLang === 'ru') {
        win.__agyRuSwarmI18n.setLanguage(initialLang);
      }
      return win.__agyRuSwarmI18n;
    }

    var i18nMod = opts.i18n || (win && win.__agyRuI18n) || (root && root.__agyRuI18n);
    if (!i18nMod || typeof i18nMod.createI18nEngine !== 'function') return null;

    var dictionary =
      opts.dictionary || (win && win.__AGY_RU_SWARM_DICTIONARY__) || (root && root.__AGY_RU_SWARM_DICTIONARY__) || {};

    var originalTitle = typeof doc.title === 'string' ? doc.title : '';
    var syncTitle = function (lang) {
      try {
        if (typeof doc.title !== 'string') return;
        if (lang === 'ru' && (doc.title === 'Swarm' || originalTitle === 'Swarm')) {
          doc.title = 'Рой';
        } else if (lang === 'en' && originalTitle) {
          doc.title = originalTitle;
        }
      } catch (_titleErr) {
        // Игнорируем readonly title в тестах
      }
    };

    var engine = i18nMod.createI18nEngine({
      document: doc,
      window: win,
      dictionary: dictionary,
      initialLang: initialLang,
      mountToggle: false,
      extraIgnoredSelectors: SWARM_BOARD_IGNORED_SELECTORS,
      onLanguageChange: function (nextLang) {
        syncTitle(nextLang);
        if (typeof opts.onLanguageChange === 'function') {
          opts.onLanguageChange(nextLang);
        }
      },
    });

    engine.start();
    syncTitle(engine.getLanguage());

    if (doc.documentElement && typeof doc.documentElement.setAttribute === 'function') {
      doc.documentElement.setAttribute('data-agy-ru-swarm-booted', '1');
    }

    if (win) {
      win.__agyRuSwarmI18n = engine;
    }
    return engine;
  }

  return {
    SWARM_BOARD_MARKERS: SWARM_BOARD_MARKERS,
    SWARM_BOARD_IGNORED_SELECTORS: SWARM_BOARD_IGNORED_SELECTORS,
    isSwarmBoardDocument: isSwarmBoardDocument,
    bootSwarmBoardRu: bootSwarmBoardRu,
  };
});
