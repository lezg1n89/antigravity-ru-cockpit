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
  var TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'];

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
    '[data-message-id]',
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
    /^(?:PreToolUse|PostToolUse|PreInvocation|PostInvocation|SessionStart|Stop)$/,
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

  function translateString(raw, lookup) {
    if (typeof raw !== 'string') return null;
    var match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match) return null;
    var leading = match[1];
    var core = match[2];
    var trailing = match[3];

    if (!core || isProtectedText(core, lookup.protectedRegexes)) {
      return null;
    }

    var translated = lookup.exact.get(core);
    if (translated === undefined) {
      translated = lookup.lower.get(core.toLowerCase());
    }

    if (translated === undefined) {
      for (var i = 0; i < lookup.patterns.length; i++) {
        var rule = lookup.patterns[i];
        if (rule.regex.test(core)) {
          translated = core.replace(rule.regex, rule.template);
          break;
        }
      }
    }

    if (translated === undefined || translated === core) {
      return null;
    }

    return leading + translated + trailing;
  }

  function elementMatchesIgnored(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName && IGNORED_TAGS.has(String(el.tagName).toUpperCase())) {
      return true;
    }
    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('data-agy-ru-ignore') === 'true') return true;
      if (el.getAttribute('contenteditable') === 'true') return true;
      var role = el.getAttribute('data-role');
      if (role === 'user' || role === 'assistant') return true;
      if (el.getAttribute('data-message-id') !== null) return true;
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
    }
    return false;
  }

  function shouldSkipNode(node) {
    var cur = node && node.nodeType === 1 ? node : node ? node.parentNode : null;
    while (cur && cur.nodeType === 1) {
      if (elementMatchesIgnored(cur)) return true;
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
      if (shouldSkipNode(node)) return false;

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
      if (shouldSkipNode(el)) return false;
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

        var src = saved && Object.prototype.hasOwnProperty.call(saved, attr) ? saved[attr] : val;
        var translated = translateString(src, lookup);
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
        if (elementMatchesIgnored(rootNode)) return;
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

    function mountToggleButton(targetContainer) {
      if (!doc || typeof doc.createElement !== 'function') return null;
      var existing = typeof doc.getElementById === 'function' ? doc.getElementById('agy-ru-lang-toggle') : null;
      if (existing) {
        toggleButton = existing;
        updateToggleButtonUI();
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
        btn.style.height = '24px';
        btn.style.padding = '0 8px';
        btn.style.borderRadius = '6px';
        btn.style.border = '1px solid var(--color-border-primary, rgba(148, 163, 184, 0.35))';
        btn.style.background = 'var(--color-background-secondary, rgba(15, 23, 42, 0.72))';
        btn.style.color = 'var(--color-text-primary, inherit)';
        btn.style.fontFamily = 'var(--font-sans, system-ui, "Segoe UI", sans-serif)';
        btn.style.fontSize = '11px';
        btn.style.fontWeight = '600';
        btn.style.letterSpacing = '0.02em';
        btn.style.cursor = 'pointer';
        btn.style.userSelect = 'none';
        btn.style.WebkitAppRegion = 'no-drag';
      }

      var host = targetContainer || null;
      if (!host && typeof doc.querySelector === 'function') {
        host =
          doc.querySelector('[data-testid="titlebar"]') ||
          doc.querySelector('.titlebar') ||
          doc.querySelector('[role="banner"]') ||
          doc.querySelector('header');
      }
      if (!host) {
        host = doc.body || doc.documentElement;
        if (btn.style) {
          btn.style.position = 'fixed';
          btn.style.top = '6px';
          btn.style.right = '144px';
          btn.style.zIndex = '2147483000';
        }
      }

      if (typeof btn.addEventListener === 'function') {
        btn.addEventListener('click', function () {
          setLanguage(currentLang === 'ru' ? 'en' : 'ru');
        });
      }

      toggleButton = btn;
      updateToggleButtonUI();

      if (host && typeof host.appendChild === 'function') {
        host.appendChild(btn);
      }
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
          for (var i = 0; i < mutations.length; i++) {
            var m = mutations[i];
            if (m.type === 'characterData' && m.target) {
              applyToTextNode(m.target);
            } else if (m.type === 'attributes' && m.target) {
              applyToElementAttributes(m.target);
            } else if (m.type === 'childList' && m.addedNodes) {
              for (var j = 0; j < m.addedNodes.length; j++) {
                walkAndApply(m.addedNodes[j]);
              }
            }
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
