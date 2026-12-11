/**
 * Безопасный DOM-переводчик оболочки Antigravity 2.0 (F-25).
 * Использует MutationObserver + WeakMap<Node, string> для мгновенного
 * переключения RU <-> EN без перезагрузки и без затрагивания кода/терминалов/чата.
 */
(function (root, factory) {
  var exported = factory();
  root.__agyRuI18n = exported;
  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORAGE_KEY = 'agy-ru:lang';
  var TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label', 'data-slot-out'];

  var IGNORED_TAGS = new Set([
    'CODE',
    'PRE',
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEXTAREA',
    'SVG',
    'PATH',
    'KBD',
    'SAMP',
    'VAR',
  ]);

  var IGNORED_SELECTORS = [
    '.monaco-editor',
    '.monaco-diff-editor',
    '.view-lines',
    '.xterm',
    '.xterm-screen',
    '.xterm-rows',
    '[data-terminal]',
    '.chat-message',
    '.message-content',
    '.message-bubble',
    '.markdown-body',
    '.prose',
    '[data-testid="agent-message-bubble"]',
    '[data-testid="user-message-content"]',
    '[data-testid="teammate-message-content"]',
    '[data-testid="live-user-turn"]',
    '[data-testid="live-agent-turn"]',
    '[data-chat-message]',
    '[data-role="user"]',
    '[data-role="assistant"]',
    '[contenteditable="true"]',
    '#agy-ru-chat-bar',
    '#agy-ru-lang-toggle',
    '[data-agy-ru-ignore="true"]',
  ];

  var DEFAULT_PROTECTED = [
    /^\/[a-zA-Z0-9_-]+$/,
    /^(?:Gemini|Claude|GPT|Opus|Sonnet|Haiku|Carbon|Neon|Fable|Hydrogen)\b(?!\s+(?:Models|&|\/))/,
    /^[a-z]+_[a-z0-9_]+$/,
    /^(?:PreToolUse|PostToolUse|PreInvocation|PostInvocation|SessionStart)$/,
    /^[A-Za-z]:\\|^\/[^\s]+\//,
  ];

  function buildLookup(dictionary) {
    var exact = new Map();
    var lower = new Map();
    var patterns = [];
    var protectedRegexes = DEFAULT_PROTECTED.slice();

    if (dictionary && typeof dictionary === 'object') {
      if (Array.isArray(dictionary.protectedPatterns)) {
        protectedRegexes = [];
        for (var p = 0; p < dictionary.protectedPatterns.length; p++) {
          try {
            protectedRegexes.push(new RegExp(dictionary.protectedPatterns[p]));
          } catch (_err) {
            // Игнорируем некорректный шаблон
          }
        }
      }

      var sections = dictionary.sections && typeof dictionary.sections === 'object'
        ? dictionary.sections
        : { flat: dictionary };

      var sectionNames = Object.keys(sections);
      for (var s = 0; s < sectionNames.length; s++) {
        var sec = sections[sectionNames[s]];
        if (!sec || typeof sec !== 'object') continue;
        var keys = Object.keys(sec);
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k];
          var val = sec[key];
          if (typeof val !== 'string' || !key.trim() || !val.trim()) continue;
          var cleanKey = key.trim();
          var cleanVal = val.trim();
          if (!exact.has(cleanKey)) {
            exact.set(cleanKey, cleanVal);
          }
          var lk = cleanKey.toLowerCase();
          if (!lower.has(lk)) {
            lower.set(lk, cleanVal);
          }
        }
      }

      if (Array.isArray(dictionary.patterns)) {
        for (var r = 0; r < dictionary.patterns.length; r++) {
          var item = dictionary.patterns[r];
          if (!item || typeof item.pattern !== 'string' || typeof item.template !== 'string') continue;
          try {
            patterns.push({
              regex: new RegExp(item.pattern, item.flags || ''),
              template: item.template,
            });
          } catch (_err) {
            // Игнорируем некорректное регулярное выражение
          }
        }
      }
    }

    return { exact: exact, lower: lower, patterns: patterns, protectedRegexes: protectedRegexes };
  }

  function isProtectedText(trimmed, protectedRegexes) {
    if (!trimmed || trimmed.length < 2) return true;
    for (var i = 0; i < protectedRegexes.length; i++) {
      if (protectedRegexes[i].test(trimmed)) return true;
    }
    return false;
  }

  function normalizeTypography(str) {
    return str
      .replace(/\u00a0/g, ' ')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\u2026/g, '...');
  }

  function translateString(raw, lookup) {
    if (typeof raw !== 'string') return null;
    var match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match) return null;
    var leading = match[1];
    var core = match[2];
    var trailing = match[3];

    if (!core || core.length < 2) {
      return null;
    }

    // Явные точные ключи словаря проверяем до общих защитных регулярок (например "Stop", "Gemini API Key")
    var translated = lookup.exact.get(core);
    if (translated === undefined) {
      if (isProtectedText(core, lookup.protectedRegexes)) {
        return null;
      }
      translated = lookup.lower.get(core.toLowerCase());
    }

    var normCore = null;
    if (translated === undefined) {
      normCore = normalizeTypography(core);
      if (normCore !== core) {
        translated = lookup.exact.get(normCore);
        if (translated === undefined) {
          translated = lookup.lower.get(normCore.toLowerCase());
        }
      }
    }

    if (translated === undefined) {
      var candidateForPatterns = normCore !== null ? normCore : core;
      for (var i = 0; i < lookup.patterns.length; i++) {
        var rule = lookup.patterns[i];
        if (rule.regex.test(core)) {
          translated = core.replace(rule.regex, rule.template);
          break;
        }
        if (candidateForPatterns !== core && rule.regex.test(candidateForPatterns)) {
          translated = candidateForPatterns.replace(rule.regex, rule.template);
          break;
        }
      }
    }

    if (translated === undefined || translated === core) {
      return null;
    }

    return leading + translated + trailing;
  }

  function elementMatchesIgnored(el, extraSelectors) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName && IGNORED_TAGS.has(String(el.tagName).toUpperCase())) {
      return true;
    }
    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('data-agy-ru-ignore') === 'true') return true;
      if (el.getAttribute('contenteditable') === 'true') return true;
      var role = el.getAttribute('data-role');
      if (role === 'user' || role === 'assistant') return true;
      var testId = el.getAttribute('data-testid');
      if (
        testId === 'agent-message-bubble' ||
        testId === 'user-message-content' ||
        testId === 'teammate-message-content' ||
        testId === 'live-user-turn' ||
        testId === 'live-agent-turn'
      ) {
        return true;
      }
      if (el.getAttribute('data-chat-message') !== null) return true;
      if (el.getAttribute('data-terminal') !== null) return true;
    }
    if (el.id === 'agy-ru-chat-bar' || el.id === 'agy-ru-lang-toggle') {
      return true;
    }
    if (typeof el.matches === 'function') {
      for (var i = 0; i < IGNORED_SELECTORS.length; i++) {
        try {
          if (el.matches(IGNORED_SELECTORS[i])) return true;
        } catch (_err) {
          // Игнорируем неподдерживаемый селектор
        }
      }
      if (Array.isArray(extraSelectors) && extraSelectors.length > 0) {
        for (var e = 0; e < extraSelectors.length; e++) {
          try {
            if (el.matches(extraSelectors[e])) return true;
          } catch (_err2) {
            // Игнорируем неподдерживаемый селектор
          }
        }
      }
    } else if (typeof el.className === 'string' && el.className) {
      var classes = el.className.split(/\s+/);
      for (var c = 0; c < classes.length; c++) {
        var cls = classes[c];
        if (
          cls === 'monaco-editor' ||
          cls === 'monaco-diff-editor' ||
          cls === 'view-lines' ||
          cls === 'xterm' ||
          cls === 'xterm-screen' ||
          cls === 'xterm-rows' ||
          cls === 'chat-message' ||
          cls === 'message-content' ||
          cls === 'message-bubble' ||
          cls === 'markdown-body' ||
          cls === 'prose'
        ) {
          return true;
        }
      }
      if (Array.isArray(extraSelectors) && extraSelectors.length > 0) {
        for (var ex = 0; ex < extraSelectors.length; ex++) {
          var sel = extraSelectors[ex];
          if (typeof sel !== 'string') continue;
          if (sel.charAt(0) === '.' && classes.indexOf(sel.slice(1)) !== -1) return true;
          if (sel.charAt(0) === '#' && el.id === sel.slice(1)) return true;
        }
      }
    }
    return false;
  }

  function shouldSkipNode(node, extraSelectors) {
    var cur = node && node.nodeType === 1 ? node : node ? node.parentNode : null;
    while (cur && cur.nodeType === 1) {
      if (elementMatchesIgnored(cur, extraSelectors)) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function readSavedLang(storage, defaultLang) {
    try {
      if (storage && typeof storage.getItem === 'function') {
        var saved = storage.getItem(STORAGE_KEY);
        if (saved === 'ru' || saved === 'en') return saved;
      }
    } catch (_err) {
      // Хранилище может быть недоступно
    }
    return defaultLang === 'en' ? 'en' : 'ru';
  }

  function writeSavedLang(storage, lang) {
    try {
      if (storage && typeof storage.setItem === 'function') {
        storage.setItem(STORAGE_KEY, lang);
      }
    } catch (_err) {
      // Хранилище может быть недоступно
    }
  }

  function createI18nEngine(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var win = opts.window || (typeof window !== 'undefined' ? window : null);
    var storage = opts.storage || (win && win.localStorage ? win.localStorage : null);
    var lookup = buildLookup(opts.dictionary || {});
    var extraIgnoredSelectors = Array.isArray(opts.extraIgnoredSelectors) ? opts.extraIgnoredSelectors : null;
    var onLanguageChange = typeof opts.onLanguageChange === 'function' ? opts.onLanguageChange : null;

    var originalTextMap = new WeakMap();
    var originalAttrMap = new WeakMap();
    var trackedTextNodes = new Set();
    var trackedAttrElements = new Set();

    var currentLang = opts.initialLang === 'en' || opts.initialLang === 'ru'
      ? opts.initialLang
      : readSavedLang(storage, 'ru');

    var isMutating = false;
    var observer = null;
    var toggleButton = null;

    function applyToTextNode(node) {
      if (!node || node.nodeType !== 3) return false;
      if (shouldSkipNode(node, extraIgnoredSelectors)) return false;

      var curVal = node.nodeValue;
      if (typeof curVal !== 'string' || !curVal.trim()) return false;

      if (currentLang === 'en') {
        if (originalTextMap.has(node)) {
          var orig = originalTextMap.get(node);
          if (node.nodeValue !== orig) {
            isMutating = true;
            try {
              node.nodeValue = orig;
            } finally {
              isMutating = false;
            }
            return true;
          }
        }
        return false;
      }

      // Язык RU
      var sourceText = originalTextMap.has(node) ? originalTextMap.get(node) : curVal;
      var translated = translateString(sourceText, lookup);

      // Если хост-фреймворк подставил новый английский текст поверх уже переведённого узла
      if (originalTextMap.has(node) && curVal !== translated && curVal !== sourceText) {
        var fresh = translateString(curVal, lookup);
        if (fresh !== null) {
          originalTextMap.set(node, curVal);
          trackedTextNodes.add(node);
          translated = fresh;
        } else {
          return false;
        }
      }

      if (translated !== null) {
        if (!originalTextMap.has(node)) {
          originalTextMap.set(node, curVal);
          trackedTextNodes.add(node);
        }
        if (node.nodeValue !== translated) {
          isMutating = true;
          try {
            node.nodeValue = translated;
          } finally {
            isMutating = false;
          }
          return true;
        }
      }
      return false;
    }

    function applyToElementAttributes(el) {
      if (!el || el.nodeType !== 1) return false;
      if (shouldSkipNode(el, extraIgnoredSelectors)) return false;
      if (typeof el.getAttribute !== 'function' || typeof el.setAttribute !== 'function') return false;

      var changed = false;
      var saved = originalAttrMap.get(el);

      for (var i = 0; i < TRANSLATABLE_ATTRS.length; i++) {
        var attr = TRANSLATABLE_ATTRS[i];
        var val = el.getAttribute(attr);
        if (val === null || val === '') continue;

        if (currentLang === 'en') {
          if (saved && Object.prototype.hasOwnProperty.call(saved, attr)) {
            if (val !== saved[attr]) {
              isMutating = true;
              try {
                el.setAttribute(attr, saved[attr]);
              } finally {
                isMutating = false;
              }
              changed = true;
            }
          }
          continue;
        }

        var hasSavedAttr = Boolean(saved && Object.prototype.hasOwnProperty.call(saved, attr));
        var src = hasSavedAttr ? saved[attr] : val;
        var translated = translateString(src, lookup);

        // Если хост-фреймворк динамически обновил атрибут (например Pin -> Unpin, Copy -> Copied)
        if (hasSavedAttr && val !== translated && val !== src) {
          var freshAttr = translateString(val, lookup);
          if (freshAttr !== null) {
            saved[attr] = val;
            translated = freshAttr;
          } else {
            delete saved[attr];
            continue;
          }
        }

        if (translated !== null) {
          if (!saved) {
            saved = {};
            originalAttrMap.set(el, saved);
            trackedAttrElements.add(el);
          }
          if (!Object.prototype.hasOwnProperty.call(saved, attr)) {
            saved[attr] = val;
          }
          if (val !== translated) {
            isMutating = true;
            try {
              el.setAttribute(attr, translated);
            } finally {
              isMutating = false;
            }
            changed = true;
          }
        }
      }
      return changed;
    }

    function walkAndApply(rootNode) {
      if (!rootNode) return;
      if (rootNode.nodeType === 3) {
        applyToTextNode(rootNode);
        return;
      }
      if (rootNode.nodeType === 1) {
        if (elementMatchesIgnored(rootNode, extraIgnoredSelectors)) return;
        applyToElementAttributes(rootNode);
      }
      var children = rootNode.childNodes;
      if (!children) return;
      for (var i = 0; i < children.length; i++) {
        walkAndApply(children[i]);
      }
    }

    function updateToggleButtonUI() {
      if (!toggleButton) return;
      toggleButton.setAttribute('data-lang', currentLang);
      toggleButton.setAttribute('aria-pressed', currentLang === 'ru' ? 'true' : 'false');
      toggleButton.setAttribute(
        'title',
        currentLang === 'ru'
          ? 'Переключить интерфейс на английский (EN)'
          : 'Переключить интерфейс на русский (RU)',
      );
      if (typeof toggleButton.innerHTML === 'string' || 'textContent' in toggleButton) {
        toggleButton.textContent = currentLang === 'ru' ? '[RU] | EN' : 'RU | [EN]';
      }
    }

    function applyDockedStyle(btn, dockMode) {
      if (!btn || !btn.style) return;
      if (dockMode === 'left-toolbar' || dockMode === 'header') {
        btn.style.position = 'static';
        btn.style.top = '';
        btn.style.left = '';
        btn.style.right = '';
        btn.style.zIndex = '';
        btn.style.marginLeft = '6px';
        btn.style.marginRight = '0';
        btn.style.flexShrink = '0';
        btn.setAttribute('data-agy-ru-docked', dockMode);
      } else {
        btn.style.position = 'fixed';
        btn.style.top = '38px';
        btn.style.left = '196px';
        btn.style.right = '';
        btn.style.zIndex = '2147483000';
        btn.style.marginLeft = '0';
        btn.style.marginRight = '0';
        btn.style.flexShrink = '0';
        btn.setAttribute('data-agy-ru-docked', 'fallback');
      }
    }

    function readElementRect(el) {
      if (!el || typeof el.getBoundingClientRect !== 'function') return null;
      try {
        var r = el.getBoundingClientRect();
        if (!r || typeof r.width !== 'number' || typeof r.height !== 'number') return null;
        return r;
      } catch (_err) {
        return null;
      }
    }

    function hasRealGeometry(r) {
      return Boolean(r && typeof r.top === 'number' && typeof r.left === 'number' && r.width > 0 && r.height > 0);
    }

    function liftSingleChildWrapper(el) {
      var node = el;
      var parent = node ? node.parentNode : null;
      var steps = 0;
      while (
        steps < 2 &&
        parent &&
        parent.nodeType === 1 &&
        parent !== doc.body &&
        parent !== doc.documentElement &&
        parent.childNodes &&
        parent.childNodes.length === 1 &&
        parent.parentNode &&
        parent.parentNode.nodeType === 1
      ) {
        node = parent;
        parent = parent.parentNode;
        steps++;
      }
      return { node: node, parent: parent };
    }

    function isLeftToolbarSearchOrNavButton(btn) {
      if (!btn || btn.id === 'agy-ru-lang-toggle' || typeof btn.getAttribute !== 'function') return false;
      var testId = String(btn.getAttribute('data-testid') || '').toLowerCase();
      if (
        testId.indexOf('search') !== -1 ||
        testId.indexOf('command-palette') !== -1 ||
        testId.indexOf('quick-open') !== -1 ||
        testId === 'go-forward' ||
        testId === 'nav-forward' ||
        testId === 'go-back' ||
        testId === 'nav-back' ||
        testId === 'toggle-sidebar' ||
        testId === 'toggle-left-sidebar'
      ) {
        return true;
      }
      var label = (
        String(btn.getAttribute('aria-label') || '') +
        ' ' +
        String(btn.getAttribute('title') || '')
      ).toLowerCase();
      if (!label.trim()) return false;
      return (
        label.indexOf('search') !== -1 ||
        label.indexOf('поиск') !== -1 ||
        label.indexOf('command palette') !== -1 ||
        label.indexOf('палитра команд') !== -1 ||
        label.indexOf('quick open') !== -1 ||
        label.indexOf('go forward') !== -1 ||
        label.indexOf('вперед') !== -1 ||
        label.indexOf('вперёд') !== -1 ||
        label.indexOf('go back') !== -1 ||
        label.indexOf('назад') !== -1 ||
        label.indexOf('toggle sidebar') !== -1 ||
        label.indexOf('боковую панель') !== -1
      );
    }

    function findLeftToolbarAnchor() {
      if (!doc || typeof doc.querySelectorAll !== 'function') return null;
      var buttons = doc.querySelectorAll('button');
      if (!buttons || !buttons.length) return null;

      var matched = [];
      var topLeftIcons = [];

      for (var i = 0; i < buttons.length; i++) {
        var b = buttons[i];
        if (!b || b.id === 'agy-ru-lang-toggle') continue;
        var tid = typeof b.getAttribute === 'function' ? String(b.getAttribute('data-testid') || '') : '';
        if (tid === 'toggle-aux-sidebar') continue;

        var rect = readElementRect(b);
        var realGeom = hasRealGeometry(rect);

        if (realGeom) {
          // Игнорируем кнопки вне левой части верхней панели
          if (rect.top < 0 || rect.top > 96 || rect.left < 0 || rect.left > 460 || rect.width > 64 || rect.height > 56) {
            continue;
          }
          if (rect.width >= 16 && rect.height >= 16 && rect.width <= 48 && rect.height <= 48) {
            topLeftIcons.push({ el: b, rect: rect });
          }
        }

        if (isLeftToolbarSearchOrNavButton(b)) {
          matched.push({ el: b, rect: rect, score: realGeom ? rect.left : i });
        }
      }

      var chosen = null;
      if (matched.length > 0) {
        // Выбираем самую правую кнопку из левой группы навигации/поиска (обычно это лупа поиска)
        matched.sort(function (a, b) {
          return b.score - a.score;
        });
        chosen = matched[0].el;
      } else if (topLeftIcons.length >= 2) {
        // Геометрический фоллбек: берём самую правую иконку из горизонтального ряда в левой верхней полосе
        var bestRow = [];
        for (var rIdx = 0; rIdx < topLeftIcons.length; rIdx++) {
          var baseTop = topLeftIcons[rIdx].rect.top;
          var row = [];
          for (var cIdx = 0; cIdx < topLeftIcons.length; cIdx++) {
            if (Math.abs(topLeftIcons[cIdx].rect.top - baseTop) <= 10) {
              row.push(topLeftIcons[cIdx]);
            }
          }
          if (row.length > bestRow.length) {
            bestRow = row;
          }
        }
        if (bestRow.length >= 2) {
          bestRow.sort(function (a, b) {
            return b.rect.left - a.rect.left;
          });
          chosen = bestRow[0].el;
        }
      }

      if (!chosen) return null;
      var lifted = liftSingleChildWrapper(chosen);
      if (!lifted.parent || lifted.parent === doc.body || lifted.parent === doc.documentElement) {
        return null;
      }
      var nextSib = null;
      if (lifted.parent.childNodes && lifted.parent.childNodes.length) {
        var idx = Array.prototype.indexOf.call(lifted.parent.childNodes, lifted.node);
        if (idx !== -1 && idx + 1 < lifted.parent.childNodes.length) {
          nextSib = lifted.parent.childNodes[idx + 1];
        }
      }
      return { host: lifted.parent, beforeNode: nextSib, dockMode: 'left-toolbar' };
    }

    function findTogglePlacement(explicitContainer) {
      if (explicitContainer) {
        return { host: explicitContainer, beforeNode: null, dockMode: 'left-toolbar' };
      }
      // Приоритет 1: левая верхняя панель рядом с кнопкой поиска (никогда не наезжает на правые системные кнопки)
      var leftPlacement = findLeftToolbarAnchor();
      if (leftPlacement) {
        return leftPlacement;
      }

      if (doc && typeof doc.querySelector === 'function') {
        // Приоритет 2: явный контейнер заголовка окна
        var barHost =
          doc.querySelector('[data-testid="titlebar"]') ||
          doc.querySelector('.titlebar') ||
          doc.querySelector('[role="banner"]') ||
          doc.querySelector('header');
        if (barHost) {
          return { host: barHost, beforeNode: null, dockMode: 'header' };
        }
      }
      return { host: doc ? doc.body || doc.documentElement : null, beforeNode: null, dockMode: 'fallback' };
    }

    function placeToggleButton(btn, placement) {
      if (!btn || !placement || !placement.host) return;
      applyDockedStyle(btn, placement.dockMode);
      var host = placement.host;
      var beforeNode = placement.beforeNode;
      if (beforeNode && beforeNode !== btn && beforeNode.parentNode === host && typeof host.insertBefore === 'function') {
        if (btn.parentNode !== host || btn.nextSibling !== beforeNode) {
          host.insertBefore(btn, beforeNode);
        }
        return;
      }
      if (btn.parentNode !== host && typeof host.appendChild === 'function') {
        host.appendChild(btn);
      }
    }

    function repositionToggleButton(explicitContainer) {
      if (!toggleButton || opts.mountToggle === false) return;
      var docked = typeof toggleButton.getAttribute === 'function' ? toggleButton.getAttribute('data-agy-ru-docked') : '';
      var detached = !toggleButton.parentNode;
      if (!detached && docked === 'left-toolbar') return;
      var placement = findTogglePlacement(explicitContainer || opts.toggleContainer || null);
      var rank = { fallback: 0, header: 1, 'left-toolbar': 2 };
      var curRank = Object.prototype.hasOwnProperty.call(rank, docked) ? rank[docked] : -1;
      var nextRank = Object.prototype.hasOwnProperty.call(rank, placement.dockMode) ? rank[placement.dockMode] : 0;
      if (detached || nextRank > curRank) {
        isMutating = true;
        try {
          placeToggleButton(toggleButton, placement);
        } finally {
          isMutating = false;
        }
      }
    }

    function mountToggleButton(targetContainer) {
      if (!doc || typeof doc.createElement !== 'function') return null;
      var existing = typeof doc.getElementById === 'function' ? doc.getElementById('agy-ru-lang-toggle') : null;
      if (existing) {
        toggleButton = existing;
        updateToggleButtonUI();
        repositionToggleButton(targetContainer);
        return toggleButton;
      }

      var btn = doc.createElement('button');
      btn.id = 'agy-ru-lang-toggle';
      btn.type = 'button';
      btn.setAttribute('data-agy-ru-ignore', 'true');
      btn.setAttribute('aria-label', 'Переключатель языка интерфейса RU / EN');
      if (btn.style) {
        btn.style.display = 'inline-flex';
        btn.style.alignItems = 'center';
        btn.style.justifyContent = 'center';
        btn.style.height = '22px';
        btn.style.padding = '0 7px';
        btn.style.borderRadius = '5px';
        btn.style.border = '1px solid rgba(127, 127, 127, 0.34)';
        btn.style.background = 'rgba(127, 127, 127, 0.14)';
        btn.style.color = 'inherit';
        btn.style.fontFamily = 'var(--font-sans, system-ui, "Segoe UI", sans-serif)';
        btn.style.fontSize = '11px';
        btn.style.fontWeight = '600';
        btn.style.lineHeight = '20px';
        btn.style.letterSpacing = '0.02em';
        btn.style.whiteSpace = 'nowrap';
        btn.style.cursor = 'pointer';
        btn.style.userSelect = 'none';
        btn.style.WebkitAppRegion = 'no-drag';
      }

      if (typeof btn.addEventListener === 'function') {
        btn.addEventListener('click', function () {
          setLanguage(currentLang === 'ru' ? 'en' : 'ru');
        });
      }

      toggleButton = btn;
      updateToggleButtonUI();

      var placement = findTogglePlacement(targetContainer || null);
      placeToggleButton(btn, placement);
      return btn;
    }

    function setLanguage(lang) {
      var next = lang === 'en' ? 'en' : 'ru';
      currentLang = next;
      writeSavedLang(storage, next);

      // Быстрое переключение всех уже отслеживаемых узлов и атрибутов
      trackedTextNodes.forEach(function (node) {
        applyToTextNode(node);
      });
      trackedAttrElements.forEach(function (el) {
        applyToElementAttributes(el);
      });

      // При включении RU проходим дерево для любых узлов, появившихся во время EN
      if (next === 'ru' && doc && (doc.body || doc.documentElement)) {
        walkAndApply(doc.body || doc.documentElement);
      }

      updateToggleButtonUI();
      if (onLanguageChange) {
        try {
          onLanguageChange(currentLang);
        } catch (_cbErr) {
          // Игнорируем ошибку внешнего колбэка смены языка
        }
      }
      return currentLang;
    }

    function start(targetRoot) {
      var rootEl = targetRoot || (doc ? doc.body || doc.documentElement : null);
      if (rootEl) {
        walkAndApply(rootEl);
      }
      if (opts.mountToggle !== false) {
        mountToggleButton(opts.toggleContainer || null);
      }

      var ObserverCtor = opts.MutationObserver || (win && win.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (ObserverCtor && rootEl && !observer) {
        observer = new ObserverCtor(function (mutations) {
          if (isMutating) return;
          var hasChildList = false;
          for (var i = 0; i < mutations.length; i++) {
            var m = mutations[i];
            if (m.type === 'characterData' && m.target) {
              applyToTextNode(m.target);
            } else if (m.type === 'attributes' && m.target) {
              applyToElementAttributes(m.target);
            } else if (m.type === 'childList') {
              hasChildList = true;
              if (m.addedNodes) {
                for (var j = 0; j < m.addedNodes.length; j++) {
                  walkAndApply(m.addedNodes[j]);
                }
              }
            }
          }
          if (hasChildList && opts.mountToggle !== false) {
            repositionToggleButton();
          }
        });
        observer.observe(rootEl, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: TRANSLATABLE_ATTRS,
        });
      }
      return api;
    }

    function destroy() {
      if (observer && typeof observer.disconnect === 'function') {
        observer.disconnect();
      }
      observer = null;
      if (toggleButton && toggleButton.parentNode && typeof toggleButton.parentNode.removeChild === 'function') {
        toggleButton.parentNode.removeChild(toggleButton);
      }
      toggleButton = null;
    }

    var api = {
      start: start,
      destroy: destroy,
      setLanguage: setLanguage,
      getLanguage: function () {
        return currentLang;
      },
      toggleLanguage: function () {
        return setLanguage(currentLang === 'ru' ? 'en' : 'ru');
      },
      translateText: function (text) {
        return translateString(text, lookup);
      },
      walkAndApply: walkAndApply,
      getOriginalText: function (node) {
        return originalTextMap.get(node);
      },
      getToggleButton: function () {
        return toggleButton;
      },
    };

    return api;
  }

  return {
    createI18nEngine: createI18nEngine,
    buildLookup: buildLookup,
    translateString: translateString,
    shouldSkipNode: shouldSkipNode,
    elementMatchesIgnored: elementMatchesIgnored,
    TRANSLATABLE_ATTRS: TRANSLATABLE_ATTRS,
  };
});
