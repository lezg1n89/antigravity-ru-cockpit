/**
 * Узкая русская строка показателей над полем ввода чата (F-26).
 * Стиль: Вариант А («Инженерная Bento-сетка», DESIGN.md разд. 5).
 * Читает снимки по conversationId через безопасный IPC-мост window.__agyRuHud.read()
 * без открытия сетевых портов.
 */
(function (root, factory) {
  var exported = factory();
  root.__agyRuChatBar = exported;
  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var POLL_INTERVAL_MS = 2000;
  var STALE_THRESHOLD_MS = 15000;
  var COMPACT_BREAKPOINT_PX = 560;
  var BAR_ID = 'agy-ru-chat-bar';
  var COCKPIT_SIDECAR_ID = 'antigravity-ru-cockpit/cockpit';
  var SWARM_SIDECAR_ID = 'swarm/swarm_board';
  var ALLOWED_SIDECAR_IDS = [COCKPIT_SIDECAR_ID, SWARM_SIDECAR_ID];

  var SHORT_MODE_LABELS = {
    'Авто': 'Авто',
    '1. Продукт 10★': '10★',
    'Продукт 10★': '10★',
    '2. Тикеты': 'Тикеты',
    'Тикеты': 'Тикеты',
    '3. Кодинг': 'Код',
    'Кодинг': 'Код',
    '4. Чат / Доки': 'Чат/Доки',
    'Чат / Доки': 'Чат/Доки',
  };

  function shortenModeLabel(label) {
    var clean = String(label || 'Авто').trim();
    if (Object.prototype.hasOwnProperty.call(SHORT_MODE_LABELS, clean)) {
      return SHORT_MODE_LABELS[clean];
    }
    return clean.length > 10 ? clean.slice(0, 10) : clean;
  }

  function formatPct(value, compact) {
    var num = Number(value);
    if (!Number.isFinite(num)) return '0';
    if (compact) return String(Math.round(num));
    return Number.isInteger(num) ? String(num) : num.toFixed(1).replace(/\.0$/, '');
  }

  function formatQuotaVal(pct) {
    if (pct === null || pct === undefined || pct === '' || !Number.isFinite(Number(pct))) {
      return '—';
    }
    return Math.round(Number(pct)) + '%';
  }

  /**
   * Извлекает conversationId текущей вкладки из URL или DOM-атрибутов окна.
   */
  function detectConversationId(doc, win) {
    if (doc && typeof doc.querySelectorAll === 'function') {
      var holders = doc.querySelectorAll('[data-conversation-id], [data-chat-id], [data-session-id]');
      for (var hIdx = 0; hIdx < holders.length; hIdx++) {
        var holder = holders[hIdx];
        if (!holder || holder.id === BAR_ID || typeof holder.getAttribute !== 'function') continue;
        var attrId =
          holder.getAttribute('data-conversation-id') ||
          holder.getAttribute('data-chat-id') ||
          holder.getAttribute('data-session-id');
        if (attrId && attrId.trim()) return attrId.trim();
      }
    }

    var href = win && win.location && typeof win.location.href === 'string' ? win.location.href : '';
    if (href) {
      var paramMatch = href.match(/[?&#](?:cascadeId|conversationId|chatId|sessionId)=([A-Za-z0-9_-]{4,128})/i);
      if (paramMatch) return paramMatch[1];

      var pathMatch = href.match(/\/(?:conversation|conversations|chat|c)\/([A-Za-z0-9_-]{4,128})/i);
      if (pathMatch) return pathMatch[1];

      var uuidMatch = href.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      if (uuidMatch) return uuidMatch[1];
    }

    if (doc && typeof doc.querySelectorAll === 'function') {
      var slots = doc.querySelectorAll('[data-testid="sidecar-iframe-slot"]');
      for (var i = 0; i < slots.length; i++) {
        var slot = slots[i];
        if (slot && typeof slot.getAttribute === 'function' && slot.getAttribute('data-visible') === 'true') {
          var sidecarUrl = String(slot.getAttribute('data-sidecar-url') || '');
          var slotMatch = sidecarUrl.match(/[?&]conversationId=([A-Za-z0-9_-]{4,128})/i);
          if (slotMatch) return slotMatch[1];
        }
      }
    }

    return '';
  }

  /**
   * Выбирает снимок из словаря HUD по conversationId текущей вкладки (с изоляцией окон)
   * или по lastActiveId, если conversationId вкладки не определён.
   */
  function selectSessionRecord(hudData, conversationId) {
    if (!hudData || typeof hudData !== 'object') {
      return { record: null, resolvedId: '' };
    }
    var sessions = hudData.sessions && typeof hudData.sessions === 'object' ? hudData.sessions : {};

    if (conversationId && Object.prototype.hasOwnProperty.call(sessions, conversationId)) {
      return { record: sessions[conversationId], resolvedId: conversationId };
    }

    if (!conversationId && hudData.lastActiveId && Object.prototype.hasOwnProperty.call(sessions, hudData.lastActiveId)) {
      return { record: sessions[hudData.lastActiveId], resolvedId: hudData.lastActiveId };
    }

    // Если conversationId известен, но в словаре его нет (например, новая пустая вкладка),
    // не подмешиваем чужую сессию; если в словаре вообще нет совпадений, вернём null.
    return { record: null, resolvedId: conversationId || '' };
  }

  /**
   * Проверяет, устарел ли снимок (старше 15 секунд).
   */
  function isRecordStale(record, hudData, nowMs) {
    if (!record || typeof record !== 'object') return true;
    var ts = Number(record.updatedAtMs || (hudData && hudData.updatedAtMs) || 0);
    if (!Number.isFinite(ts) || ts <= 0) return true;
    return nowMs - ts > STALE_THRESHOLD_MS;
  }

  /**
   * Запасное чтение родных лимитов 5ч / 7д из DOM окна (когда плагин Пульта выключен).
   */
  function readNativeQuotasFromDom(doc) {
    var result = { quota5hPct: null, quota7dPct: null };
    if (!doc || typeof doc.querySelector !== 'function') return result;

    var el5 = doc.querySelector('[data-agy-quota-5h]');
    var el7 = doc.querySelector('[data-agy-quota-7d]');
    if (el5 && typeof el5.getAttribute === 'function') {
      var v5 = parseFloat(el5.getAttribute('data-agy-quota-5h'));
      if (Number.isFinite(v5)) result.quota5hPct = v5;
    }
    if (el7 && typeof el7.getAttribute === 'function') {
      var v7 = parseFloat(el7.getAttribute('data-agy-quota-7d'));
      if (Number.isFinite(v7)) result.quota7dPct = v7;
    }
    return result;
  }

  /**
   * Формирует текстовое представление и семантическое состояние строки для Варианта А.
   */
  function formatChatBarModel(record, options) {
    var opts = options || {};
    var widthPx = Number.isFinite(Number(opts.widthPx)) ? Number(opts.widthPx) : 720;
    var compact = widthPx < COMPACT_BREAKPOINT_PX;
    var offline = Boolean(opts.offline) || !record;

    if (offline) {
      var nativeQ = opts.nativeQuotas || { quota5hPct: null, quota7dPct: null };
      var q5Off = formatQuotaVal(nativeQ.quota5hPct);
      var q7Off = formatQuotaVal(nativeQ.quota7dPct);
      var offlineText = compact
        ? '5ч: ' + q5Off + ' · 7д: ' + q7Off + ' · Пульт выключен'
        : '5ч: ' + q5Off + ' · 7д: ' + q7Off + ' · Пульт выключен';
      return {
        compact: compact,
        offline: true,
        memoryState: 'neutral',
        drainAlert: false,
        text: offlineText,
        segments: [
          { id: 'quotas', text: '5ч: ' + q5Off + ' · 7д: ' + q7Off, tone: 'neutral' },
          { id: 'offline', text: 'Пульт выключен', tone: 'muted' },
        ],
      };
    }

    var ctxLeftStr = String(record.ctxLeftStr || '512k').trim();
    var ctxPct = Number(record.ctxPct) || 0;
    var thresholdPct = Number(record.thresholdPct) || 70;
    var q5 = formatQuotaVal(record.quota5hPct);
    var q5Reset = record.quota5hReset ? ' (' + String(record.quota5hReset).trim() + ')' : '';
    var q7 = formatQuotaVal(record.quota7dPct);
    var running = Math.max(0, Number(record.agentsRunning) || 0);
    var done = Math.max(0, Number(record.agentsDone) || 0);
    var drainAlert = Boolean(record.drainAlert);
    var modeLabel = String(record.modeLabel || 'Авто').trim();

    var memoryState = 'ok';
    if (ctxPct >= 90) {
      memoryState = 'danger';
    } else if (ctxPct >= thresholdPct) {
      memoryState = 'warning';
    }

    var quotaTone = 'ok';
    if (record.quota5hPct !== null && record.quota5hPct !== undefined && Number.isFinite(Number(record.quota5hPct))) {
      var q5Num = Number(record.quota5hPct);
      if (q5Num <= 10) quotaTone = 'danger';
      else if (q5Num <= 30) quotaTone = 'warning';
    } else {
      quotaTone = 'muted';
    }

    var memSeg;
    var quotaSeg;
    var agentsSeg;
    var modeSeg;

    if (compact) {
      memSeg =
        'Пам: ' +
        ctxLeftStr +
        ' (' +
        formatPct(ctxPct, true) +
        '%)' +
        (memoryState !== 'ok' ? ' · Хэндофф ↗' : '');
      quotaSeg = '5ч: ' + q5 + ' · 7д: ' + q7;
      agentsSeg = drainAlert ? 'Слив!' : 'Аг: ' + running + '/' + done;
      modeSeg = shortenModeLabel(modeLabel);
    } else {
      memSeg =
        'Память: ' +
        ctxLeftStr +
        ' ост. (' +
        formatPct(ctxPct, false) +
        '% / порог ' +
        thresholdPct +
        '%)' +
        (memoryState !== 'ok' ? ' · Хэндофф ↗' : '');
      quotaSeg = '5ч: ' + q5 + q5Reset + ' · 7д: ' + q7;
      agentsSeg = drainAlert
        ? 'Слив: ' + Math.max(1, running) + ' сбой!'
        : 'Агенты: ' + running + ' раб / ' + done + ' гот';
      modeSeg = modeLabel;
    }

    var segments = [
      { id: 'memory', text: memSeg, tone: memoryState },
      { id: 'quotas', text: quotaSeg, tone: quotaTone },
      { id: 'agents', text: agentsSeg, tone: drainAlert ? 'danger' : 'neutral' },
      { id: 'mode', text: modeSeg, tone: 'neutral' },
    ];

    return {
      compact: compact,
      offline: false,
      memoryState: memoryState,
      drainAlert: drainAlert,
      text: segments.map(function (s) { return s.text; }).join(' · '),
      segments: segments,
    };
  }

  function findChatInputContainer(doc, explicitTarget) {
    if (explicitTarget) return explicitTarget;
    if (!doc || typeof doc.querySelector !== 'function') return null;
    var selectors = [
      '[data-testid="agent-input-box"]',
      '[data-testid="chat-input-container"]',
      '[data-testid="composer"]',
      '.chat-input-container',
      '.composer-container',
      '[data-chat-input-container]',
    ];
    for (var i = 0; i < selectors.length; i++) {
      var found = doc.querySelector(selectors[i]);
      if (found) return found;
    }
    var textarea = doc.querySelector('textarea');
    if (textarea && textarea.parentNode) return textarea.parentNode;
    return doc.body || null;
  }

  var SWARM_LABEL_RE = /^(?:swarm|рой)(?:\s|$|\(|·|\d)/i;
  var FORBIDDEN_FILE_TESTID_RE = /(?:file-tree|explorer|folder|workspace|files)/i;
  var EXTENSIONS_LABEL_RE = /^(?:extensions|plugins|расширения|плагины)(?:\s|$|\(|·|\d)/i;
  var activeOpenTimers = Object.create(null);

  function isElementInsideExcludedArea(el) {
    if (!el || el.id === BAR_ID) return true;
    if (typeof el.getAttribute === 'function') {
      var testId = String(el.getAttribute('data-testid') || '');
      if (testId === 'sidecar-iframe-slot' || FORBIDDEN_FILE_TESTID_RE.test(testId)) {
        return true;
      }
    }
    var tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'IFRAME') return true;
    return false;
  }

  function matchesSidecarTriggerElement(el, targetId, inAuxPane) {
    if (isElementInsideExcludedArea(el)) return false;
    var text = String(el.textContent || '').trim();
    var aria = typeof el.getAttribute === 'function' ? String(el.getAttribute('aria-label') || '').trim() : '';
    var title = typeof el.getAttribute === 'function' ? String(el.getAttribute('title') || '').trim() : '';
    var tabId = typeof el.getAttribute === 'function' ? String(el.getAttribute('data-tab-id') || '').trim() : '';
    var sidecarAttr =
      typeof el.getAttribute === 'function' ? String(el.getAttribute('data-sidecar-id') || '').trim() : '';
    var combined = (text + ' ' + aria + ' ' + title + ' ' + tabId + ' ' + sidecarAttr).toLowerCase();

    if (sidecarAttr === targetId) return true;
    if (tabId && tabId.toLowerCase().indexOf(targetId.toLowerCase()) !== -1) return true;

    if (targetId === SWARM_SIDECAR_ID) {
      if (combined.indexOf(SWARM_SIDECAR_ID) !== -1 || combined.indexOf('swarm_board') !== -1) {
        return true;
      }
      if (SWARM_LABEL_RE.test(text)) {
        return true;
      }
      if (inAuxPane && (SWARM_LABEL_RE.test(aria) || SWARM_LABEL_RE.test(title))) {
        return true;
      }
      return false;
    }

    return (
      combined.indexOf('пульт сессии') !== -1 ||
      combined.indexOf('session cockpit') !== -1 ||
      combined.indexOf(targetId.toLowerCase()) !== -1
    );
  }

  function findAuxPaneSidecarTrigger(doc, sidecarId) {
    var targetId = sidecarId || COCKPIT_SIDECAR_ID;
    if (!doc) return null;
    if (typeof doc.querySelector === 'function') {
      var byTabId = doc.querySelector('[data-tab-id*="' + targetId + '"]');
      if (byTabId) return byTabId;
      if (targetId === SWARM_SIDECAR_ID) {
        var bySwarmTabId = doc.querySelector('[data-tab-id*="swarm_board"]');
        if (bySwarmTabId) return bySwarmTabId;
      }
    }
    if (typeof doc.querySelectorAll !== 'function') return null;

    // 1. Сначала ищем строго внутри полосы вкладок / правой шторки, чтобы не задеть левое меню папок
    var auxContainers = doc.querySelectorAll(
      '[data-side-panel-strip], [role="tablist"], [data-testid*="side-panel"], [data-testid*="aux-pane"]',
    );
    if (auxContainers && auxContainers.length > 0) {
      for (var cIdx = 0; cIdx < auxContainers.length; cIdx++) {
        var container = auxContainers[cIdx];
        if (!container || typeof container.querySelectorAll !== 'function') continue;
        var scoped = container.querySelectorAll('button, [role="tab"], [role="menuitem"]');
        for (var sIdx = 0; sIdx < scoped.length; sIdx++) {
          if (matchesSidecarTriggerElement(scoped[sIdx], targetId, true)) {
            return scoped[sIdx];
          }
        }
      }
    }

    // 2. Запасной проход по документу для упрощённых раскладок, но с защитой от папок/дерева файлов
    var candidates = doc.querySelectorAll('button, [role="tab"], [role="menuitem"]');
    for (var i = 0; i < candidates.length; i++) {
      if (matchesSidecarTriggerElement(candidates[i], targetId, false)) {
        return candidates[i];
      }
    }
    return null;
  }

  function findAuxPaneCockpitTrigger(doc) {
    return findAuxPaneSidecarTrigger(doc, COCKPIT_SIDECAR_ID);
  }

  function findSidecarPluginMenuItem(doc, sidecarId) {
    var targetId = sidecarId || COCKPIT_SIDECAR_ID;
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;

    var items = doc.querySelectorAll('[data-testid="plugins-submenu-item"]');
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item || typeof item.getAttribute !== 'function') continue;
      if (item.getAttribute('data-sidecar-id') === targetId) {
        return item;
      }
    }

    var bySidecarAttr = doc.querySelectorAll('[data-sidecar-id="' + targetId + '"]');
    for (var j = 0; j < bySidecarAttr.length; j++) {
      if (!isElementInsideExcludedArea(bySidecarAttr[j])) {
        return bySidecarAttr[j];
      }
    }

    var menuScopes = doc.querySelectorAll(
      '[data-testid="side-panel-new-tab-view"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
    );
    for (var mIdx = 0; mIdx < menuScopes.length; mIdx++) {
      var scope = menuScopes[mIdx];
      if (!scope || typeof scope.querySelectorAll !== 'function') continue;
      var entries = scope.querySelectorAll('button, [role="menuitem"], [role="option"], [role="button"], a');
      for (var eIdx = 0; eIdx < entries.length; eIdx++) {
        if (matchesSidecarTriggerElement(entries[eIdx], targetId, true)) {
          return entries[eIdx];
        }
      }
    }

    return null;
  }

  function findCockpitPluginMenuItem(doc) {
    return findSidecarPluginMenuItem(doc, COCKPIT_SIDECAR_ID);
  }

  function findExtensionsCard(doc) {
    if (!doc) return null;
    if (typeof doc.querySelector === 'function') {
      var direct = doc.querySelector('[data-testid="new-tab-card-extensions"]');
      if (direct) return direct;
    }
    if (typeof doc.querySelectorAll !== 'function') return null;
    var scopes = doc.querySelectorAll(
      '[data-testid="side-panel-new-tab-view"], [role="menu"], [data-radix-popper-content-wrapper]',
    );
    for (var sIdx = 0; sIdx < scopes.length; sIdx++) {
      var scope = scopes[sIdx];
      if (!scope || typeof scope.querySelectorAll !== 'function') continue;
      var btns = scope.querySelectorAll('button, [role="menuitem"], [role="button"]');
      for (var bIdx = 0; bIdx < btns.length; bIdx++) {
        var el = btns[bIdx];
        if (isElementInsideExcludedArea(el)) continue;
        var tid = typeof el.getAttribute === 'function' ? String(el.getAttribute('data-testid') || '') : '';
        if (tid === 'plugins-submenu-item') continue;
        var text = String(el.textContent || '').trim();
        var aria = typeof el.getAttribute === 'function' ? String(el.getAttribute('aria-label') || '').trim() : '';
        if (
          /extension|plugin/i.test(tid) ||
          EXTENSIONS_LABEL_RE.test(text) ||
          EXTENSIONS_LABEL_RE.test(aria)
        ) {
          return el;
        }
      }
    }
    return null;
  }

  function triggerElementClick(el, win) {
    if (!el) return false;
    try {
      if (typeof el.dispatchEvent === 'function' && win) {
        if (typeof win.PointerEvent === 'function') {
          el.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        } else if (typeof win.MouseEvent === 'function') {
          el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        }
      }
    } catch (_evErr) {
      // ignore synthetic pointer error
    }
    if (typeof el.click === 'function') {
      el.click();
      return true;
    }
    return false;
  }

  function notifySidecarOpenResult(win, replySource, targetId, ok, reason) {
    if (ok && win && typeof win.dispatchEvent === 'function' && typeof win.CustomEvent === 'function') {
      var evName = targetId === COCKPIT_SIDECAR_ID ? 'agy-ru:auto-open-cockpit' : 'agy-ru:open-sidecar';
      win.dispatchEvent(new win.CustomEvent(evName, { detail: { opened: true, sidecarId: targetId } }));
    }
    if (replySource && typeof replySource.postMessage === 'function') {
      try {
        replySource.postMessage(
          {
            type: 'agy-ru:open-sidecar-result',
            sidecarId: targetId,
            ok: Boolean(ok),
            reason: reason || '',
          },
          '*',
        );
      } catch (_postErr) {
        // ignore postMessage reply error
      }
    }
  }

  function isSidecarTabSelected(doc, tab, sidecarId) {
    var targetId = sidecarId || COCKPIT_SIDECAR_ID;
    if (doc && typeof doc.querySelector === 'function') {
      var strip = doc.querySelector('[data-side-panel-strip]');
      if (strip && typeof strip.getAttribute === 'function') {
        var activeTabId = String(strip.getAttribute('data-active-tab-id') || '');
        if (activeTabId) {
          return activeTabId.indexOf(targetId) !== -1;
        }
      }
    }
    if (doc && typeof doc.querySelectorAll === 'function') {
      var slots = doc.querySelectorAll('[data-testid="sidecar-iframe-slot"]');
      for (var i = 0; i < slots.length; i++) {
        var s = slots[i];
        if (
          s &&
          typeof s.getAttribute === 'function' &&
          s.getAttribute('data-sidecar-id') === targetId &&
          s.getAttribute('data-visible') === 'true'
        ) {
          return true;
        }
      }
    }
    if (tab && typeof tab.getAttribute === 'function') {
      return tab.getAttribute('aria-selected') === 'true' || tab.getAttribute('data-active') === 'true';
    }
    return false;
  }

  function isCockpitTabSelected(doc, tab) {
    return isSidecarTabSelected(doc, tab, COCKPIT_SIDECAR_ID);
  }

  function restoreComposerFocus(doc, prevActive) {
    if (!prevActive || prevActive === (doc && doc.body) || typeof prevActive.focus !== 'function') {
      return;
    }
    try {
      prevActive.focus({ preventScroll: true });
    } catch (_e) {
      try {
        prevActive.focus();
      } catch (_e2) {
        // ignore
      }
    }
  }

  function toggleCockpitPane(doc, win) {
    var toggled = false;
    var toggleSidebarBtn =
      doc && typeof doc.querySelector === 'function'
        ? doc.querySelector('[data-testid="toggle-aux-sidebar"]')
        : null;
    var sidebarCollapsed =
      toggleSidebarBtn &&
      typeof toggleSidebarBtn.getAttribute === 'function' &&
      toggleSidebarBtn.getAttribute('aria-expanded') === 'false';

    if (sidebarCollapsed && typeof toggleSidebarBtn.click === 'function') {
      toggleSidebarBtn.click();
      ensureCockpitOpen(doc, win);
      toggled = true;
    } else {
      var tab = findAuxPaneCockpitTrigger(doc);
      if (tab && typeof tab.click === 'function') {
        var isSelected = isCockpitTabSelected(doc, tab);
        if (isSelected) {
          if (toggleSidebarBtn && typeof toggleSidebarBtn.click === 'function') {
            toggleSidebarBtn.click();
            toggled = true;
          } else if (doc && typeof doc.querySelector === 'function') {
            var collapseBtn = doc.querySelector('[data-aux-pane-toggle], [data-testid="aux-pane-close"]');
            if (collapseBtn && typeof collapseBtn.click === 'function') {
              collapseBtn.click();
              toggled = true;
            }
          }
        }
        if (!toggled) {
          tab.click();
          toggled = true;
        }
      } else {
        toggled = ensureCockpitOpen(doc, win);
      }
    }

    if (win && typeof win.dispatchEvent === 'function' && typeof win.CustomEvent === 'function') {
      win.dispatchEvent(new win.CustomEvent('agy-ru:toggle-cockpit', { detail: { toggled: toggled } }));
    }
    return toggled;
  }

  /**
   * Раскрывает указанную вкладку sidecar (Пульт Сессии или доску Роя Swarm) в правой шторке за 0 токенов,
   * строго не сворачивая её, если она уже активна.
   * Поддерживает асинхронную отрисовку экрана новой вкладки и подменю расширений React/Radix.
   */
  function ensureSidecarTabOpen(doc, win, requestedSidecarId, options) {
    var targetId = requestedSidecarId || COCKPIT_SIDECAR_ID;
    if (ALLOWED_SIDECAR_IDS.indexOf(targetId) === -1) return false;
    if (!doc) return false;
    var opts = options || {};
    var replySource = opts.replySource || null;
    var retryDelayMs = Number(opts.retryDelayMs) > 0 ? Number(opts.retryDelayMs) : 50;
    var maxAttempts = Number(opts.maxAttempts) > 0 ? Number(opts.maxAttempts) : 12;
    var prevActive = doc.activeElement || null;
    var openedSidebarNow = false;

    if (activeOpenTimers[targetId]) {
      clearTimeout(activeOpenTimers[targetId]);
      delete activeOpenTimers[targetId];
    }

    if (typeof doc.querySelector === 'function') {
      var toggleSidebarBtn = doc.querySelector('[data-testid="toggle-aux-sidebar"]');
      if (
        toggleSidebarBtn &&
        typeof toggleSidebarBtn.getAttribute === 'function' &&
        toggleSidebarBtn.getAttribute('aria-expanded') === 'false' &&
        typeof toggleSidebarBtn.click === 'function'
      ) {
        triggerElementClick(toggleSidebarBtn, win);
        openedSidebarNow = true;
      }
    }

    function tryClickReadyTarget() {
      var tab = findAuxPaneSidecarTrigger(doc, targetId);
      if (tab && typeof tab.click === 'function') {
        if (isSidecarTabSelected(doc, tab, targetId)) {
          if (openedSidebarNow) restoreComposerFocus(doc, prevActive);
          notifySidecarOpenResult(win, replySource, targetId, true, 'already_selected');
          return true;
        }
        triggerElementClick(tab, win);
        restoreComposerFocus(doc, prevActive);
        notifySidecarOpenResult(win, replySource, targetId, true, 'tab_clicked');
        return true;
      }

      var menuItem = findSidecarPluginMenuItem(doc, targetId);
      if (menuItem && typeof menuItem.click === 'function') {
        triggerElementClick(menuItem, win);
        restoreComposerFocus(doc, prevActive);
        notifySidecarOpenResult(win, replySource, targetId, true, 'menu_item_clicked');
        return true;
      }

      return false;
    }

    if (tryClickReadyTarget()) {
      return true;
    }

    if (typeof doc.querySelector !== 'function') {
      notifySidecarOpenResult(win, replySource, targetId, false, 'no_dom');
      return false;
    }

    // Шаг 1: Если открыт экран новой вкладки — не нажимаем "+", иначе открываем экран новой вкладки / меню добавления
    var triggeredMenuOpen = false;
    var newTabView = doc.querySelector('[data-testid="side-panel-new-tab-view"]');
    if (!newTabView) {
      var newTabBtn = doc.querySelector('[data-testid="side-panel-new-tab-button"]');
      if (newTabBtn && typeof newTabBtn.click === 'function') {
        triggerElementClick(newTabBtn, win);
        triggeredMenuOpen = true;
      } else {
        var addBtn = doc.querySelector(
          '[data-testid="aux-panel-plus-dropdown-trigger"], [data-testid="aux-pane-add"], .aux-pane-add, [aria-label*="Add panel"]',
        );
        if (addBtn && typeof addBtn.click === 'function') {
          triggerElementClick(addBtn, win);
          triggeredMenuOpen = true;
        }
      }
    } else {
      triggeredMenuOpen = true;
    }

    var extCardClicked = false;

    function tryAdvanceStep() {
      if (tryClickReadyTarget()) {
        return true;
      }

      var extCard = findExtensionsCard(doc);
      if (extCard && typeof extCard.click === 'function') {
        var expanded =
          typeof extCard.getAttribute === 'function' && extCard.getAttribute('aria-expanded') === 'true';
        if (!expanded && !extCardClicked) {
          extCardClicked = true;
          triggerElementClick(extCard, win);
          if (tryClickReadyTarget()) {
            return true;
          }
        }
      }

      return false;
    }

    // Синхронная проверка (сработает мгновенно, если React/DOM уже отрисовал карточку и пункты)
    if (tryAdvanceStep()) {
      return true;
    }

    // Асинхронный цикл ожидания React-рендера (экран новой вкладки -> карточка Расширения -> пункт плагина)
    if ((triggeredMenuOpen || openedSidebarNow) && typeof setTimeout === 'function') {
      var attempt = 0;
      var pollStep = function () {
        delete activeOpenTimers[targetId];
        attempt += 1;
        if (tryAdvanceStep()) {
          return;
        }
        if (attempt < maxAttempts) {
          activeOpenTimers[targetId] = setTimeout(pollStep, retryDelayMs);
        } else {
          notifySidecarOpenResult(win, replySource, targetId, false, 'target_not_found');
        }
      };
      activeOpenTimers[targetId] = setTimeout(pollStep, retryDelayMs);
      return true;
    }

    notifySidecarOpenResult(win, replySource, targetId, false, 'no_trigger');
    return false;
  }

  function ensureCockpitOpen(doc, win) {
    return ensureSidecarTabOpen(doc, win, COCKPIT_SIDECAR_ID);
  }

  function applyBarStyles(btn, model) {
    if (!btn || !btn.style) return;
    btn.style.display = 'flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'flex-start';
    btn.style.gap = '6px';
    btn.style.width = '100%';
    btn.style.height = '28px';
    btn.style.minHeight = '28px';
    btn.style.maxHeight = '28px';
    btn.style.marginBottom = '6px';
    btn.style.padding = '0 10px';
    btn.style.boxSizing = 'border-box';
    btn.style.borderRadius = '8px';
    btn.style.overflow = 'hidden';
    btn.style.whiteSpace = 'nowrap';
    btn.style.textOverflow = 'ellipsis';
    btn.style.cursor = 'pointer';
    btn.style.fontFamily = 'var(--font-sans, system-ui, "Segoe UI", sans-serif)';
    btn.style.fontSize = '12px';
    btn.style.fontWeight = '500';
    btn.style.fontVariantNumeric = 'tabular-nums';
    btn.style.background = 'var(--color-background-secondary, rgba(148, 163, 184, 0.12))';
    btn.style.color = 'var(--color-text-primary, inherit)';

    if (model.drainAlert || model.memoryState === 'danger') {
      btn.style.border = '1px solid var(--color-text-danger, #DC2626)';
    } else if (model.memoryState === 'warning') {
      btn.style.border = '1px solid var(--color-text-warning, #D97706)';
    } else {
      btn.style.border = '1px solid var(--color-border-primary, rgba(148, 163, 184, 0.30))';
    }
  }

  function toneColor(tone) {
    if (tone === 'danger') return 'var(--color-text-danger, #DC2626)';
    if (tone === 'warning') return 'var(--color-text-warning, #D97706)';
    if (tone === 'ok') return 'var(--color-text-success, #16A34A)';
    if (tone === 'muted') return 'var(--color-text-secondary, #64748B)';
    return 'inherit';
  }

  function createChatBarController(options) {
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    var win = opts.window || (typeof window !== 'undefined' ? window : null);
    var pollIntervalMs = Number(opts.pollIntervalMs) || POLL_INTERVAL_MS;
    var nowFn = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    var getConversationId =
      typeof opts.getConversationId === 'function'
        ? opts.getConversationId
        : function () { return detectConversationId(doc, win); };
    var readHud =
      typeof opts.readHud === 'function'
        ? opts.readHud
        : function () {
            if (win && win.__agyRuHud && typeof win.__agyRuHud.read === 'function') {
              return win.__agyRuHud.read();
            }
            return Promise.resolve(null);
          };
    var readNativeQuotas =
      typeof opts.readNativeQuotas === 'function'
        ? opts.readNativeQuotas
        : function () { return readNativeQuotasFromDom(doc); };

    var button = null;
    var timer = null;
    var resizeObserver = null;
    var lastModel = null;
    var lastHudData = null;
    var autoOpenEnabled = Boolean(opts.autoOpenNewSession);
    var autoOpenedMap = Object.create(null);
    var autoOpenAttempts = Object.create(null);
    var lastHandledSidecarReqMs = 0;
    var lastPostMsgOpenBySidecar = Object.create(null);
    var messageListenerBound = false;

    function bindMessageListener() {
      if (win && typeof win.addEventListener === 'function' && !messageListenerBound) {
        win.addEventListener('message', onWindowMessage);
        messageListenerBound = true;
      }
    }

    function onWindowMessage(ev) {
      var msg = ev && ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'agy-ru:open-sidecar-tab' && typeof msg.sidecarId === 'string') {
        lastPostMsgOpenBySidecar[msg.sidecarId] = nowFn();
        ensureSidecarTabOpen(doc, win, msg.sidecarId, { replySource: ev && ev.source ? ev.source : null });
      }
    }

    try {
      if (win && win.sessionStorage && typeof win.sessionStorage.getItem === 'function') {
        var savedRaw = win.sessionStorage.getItem('agy_ru_auto_opened_convs');
        if (savedRaw) {
          var savedArr = JSON.parse(savedRaw);
          if (Array.isArray(savedArr)) {
            for (var sIdx = 0; sIdx < savedArr.length; sIdx++) {
              if (savedArr[sIdx]) autoOpenedMap[String(savedArr[sIdx])] = true;
            }
          }
        }
      }
    } catch (_storageErr) {
      // ignore sessionStorage errors
    }

    function markAutoOpened(key) {
      autoOpenedMap[key] = true;
      try {
        if (win && win.sessionStorage && typeof win.sessionStorage.setItem === 'function') {
          var keys = Object.keys(autoOpenedMap).slice(-50);
          win.sessionStorage.setItem('agy_ru_auto_opened_convs', JSON.stringify(keys));
        }
      } catch (_storageErr) {
        // ignore
      }
    }

    function measureWidth() {
      if (typeof opts.getWidth === 'function') {
        return Number(opts.getWidth()) || 720;
      }
      if (button && typeof button.getBoundingClientRect === 'function') {
        var rect = button.getBoundingClientRect();
        if (rect && rect.width > 0) return rect.width;
      }
      if (button && button.parentNode && typeof button.parentNode.getBoundingClientRect === 'function') {
        var pRect = button.parentNode.getBoundingClientRect();
        if (pRect && pRect.width > 0) return pRect.width;
      }
      if (button && Number(button.offsetWidth) > 0) return Number(button.offsetWidth);
      if (win && Number(win.innerWidth) > 0) return Number(win.innerWidth);
      return 720;
    }

    function renderModel(model, resolvedId) {
      lastModel = model;
      if (!button) return model;

      applyBarStyles(button, model);
      button.setAttribute('data-compact', model.compact ? 'true' : 'false');
      button.setAttribute('data-status', model.offline ? 'offline' : 'online');
      button.setAttribute('data-memory-state', model.memoryState);
      button.setAttribute('data-drain-alert', model.drainAlert ? 'true' : 'false');
      button.setAttribute('data-conversation-id', resolvedId || '');
      button.setAttribute(
        'title',
        model.text + ' — нажмите, чтобы открыть или свернуть «Пульт Сессии»',
      );
      button.setAttribute('aria-label', model.text);

      // Заполняем содержимое через DOM-узлы без innerHTML с непроверенными строками
      if (typeof doc.createElement === 'function' && typeof button.appendChild === 'function') {
        while (button.firstChild) {
          button.removeChild(button.firstChild);
        }

        // Строгий векторный индикатор без эмодзи (кружок 8px)
        var dot = doc.createElement('span');
        dot.setAttribute('aria-hidden', 'true');
        if (dot.style) {
          dot.style.display = 'inline-block';
          dot.style.width = '7px';
          dot.style.height = '7px';
          dot.style.borderRadius = '50%';
          dot.style.flexShrink = '0';
          dot.style.background = model.offline
            ? 'var(--color-text-secondary, #64748B)'
            : model.drainAlert || model.memoryState === 'danger'
              ? 'var(--color-text-danger, #DC2626)'
              : model.memoryState === 'warning'
                ? 'var(--color-text-warning, #D97706)'
                : 'var(--color-text-success, #16A34A)';
        }
        button.appendChild(dot);

        for (var i = 0; i < model.segments.length; i++) {
          if (i > 0) {
            var sep = doc.createElement('span');
            sep.textContent = ' · ';
            if (sep.style) sep.style.opacity = '0.55';
            button.appendChild(sep);
          }
          var seg = model.segments[i];
          var span = doc.createElement('span');
          span.setAttribute('data-segment', seg.id);
          span.textContent = seg.text;
          if (span.style) {
            if (seg.tone === 'warning' || seg.tone === 'danger' || seg.tone === 'muted') {
              span.style.color = toneColor(seg.tone);
            }
            if (seg.tone === 'warning' || seg.tone === 'danger') {
              span.style.fontWeight = '600';
            }
          }
          button.appendChild(span);
        }
      } else {
        button.textContent = model.text;
      }

      return model;
    }

    function mount(explicitContainer) {
      bindMessageListener();
      if (!doc || typeof doc.createElement !== 'function') return null;

      var existing = typeof doc.getElementById === 'function' ? doc.getElementById(BAR_ID) : null;
      if (existing) {
        button = existing;
        return button;
      }

      var anchor = findChatInputContainer(doc, explicitContainer || opts.mountBefore);
      if (!anchor) return null;

      var btn = doc.createElement('button');
      btn.id = BAR_ID;
      btn.type = 'button';
      btn.setAttribute('data-agy-ru-ignore', 'true');
      btn.setAttribute('data-status', 'offline');

      if (typeof btn.addEventListener === 'function') {
        btn.addEventListener('click', function () {
          if (typeof opts.onToggleCockpit === 'function') {
            opts.onToggleCockpit(doc, win);
          } else {
            toggleCockpitPane(doc, win);
          }
        });
      }

      if (anchor.parentNode && typeof anchor.parentNode.insertBefore === 'function' && anchor !== doc.body) {
        anchor.parentNode.insertBefore(btn, anchor);
      } else if (typeof anchor.appendChild === 'function') {
        anchor.appendChild(btn);
      }

      button = btn;

      var ResizeObserverCtor = opts.ResizeObserver || (win && win.ResizeObserver) || null;
      if (ResizeObserverCtor && !resizeObserver) {
        try {
          resizeObserver = new ResizeObserverCtor(function () {
            if (lastHudData !== null || lastModel !== null) {
              applyHudSnapshot(lastHudData);
            }
          });
          resizeObserver.observe(btn);
        } catch (_err) {
          // Игнорируем сбой ResizeObserver в нестандартной среде
        }
      }

      return btn;
    }

    function applyHudSnapshot(hudData) {
      lastHudData = hudData;
      var convId = getConversationId();
      var selected = selectSessionRecord(hudData, convId);
      var stale = isRecordStale(selected.record, hudData, nowFn());
      var widthPx = measureWidth();

      var model = formatChatBarModel(stale ? null : selected.record, {
        widthPx: widthPx,
        offline: stale,
        nativeQuotas: stale ? readNativeQuotas() : null,
      });

      var rendered = renderModel(model, selected.resolvedId);

      if (
        hudData &&
        typeof hudData.openSidecarId === 'string' &&
        Number(hudData.openSidecarRequestedAtMs) > lastHandledSidecarReqMs &&
        nowFn() - Number(hudData.openSidecarRequestedAtMs) <= STALE_THRESHOLD_MS
      ) {
        lastHandledSidecarReqMs = Number(hudData.openSidecarRequestedAtMs);
        var recentPostAt = Number(lastPostMsgOpenBySidecar[hudData.openSidecarId]) || 0;
        if (!recentPostAt || nowFn() - recentPostAt > 5000) {
          ensureSidecarTabOpen(doc, win, hudData.openSidecarId);
        }
      }

      if (autoOpenEnabled && (!hudData || hudData.autoOpenInNewSession !== false)) {
        var nowVal = nowFn();
        var signalConvId =
          hudData &&
          hudData.autoOpenConvId &&
          Number(hudData.autoOpenRequestedAtMs) > 0 &&
          nowVal - Number(hudData.autoOpenRequestedAtMs) <= STALE_THRESHOLD_MS
            ? String(hudData.autoOpenConvId)
            : '';
        var targetConvId = convId || signalConvId;
        if (targetConvId) {
          if (!autoOpenedMap[targetConvId] && (autoOpenAttempts[targetConvId] || 0) < 6) {
            autoOpenAttempts[targetConvId] = (autoOpenAttempts[targetConvId] || 0) + 1;
            if (ensureCockpitOpen(doc, win)) {
              markAutoOpened(targetConvId);
              if (signalConvId && signalConvId !== targetConvId) {
                markAutoOpened(signalConvId);
              }
            }
          }
        }
      }

      return rendered;
    }

    function refresh() {
      return Promise.resolve()
        .then(function () {
          return readHud();
        })
        .then(
          function (hudData) {
            return applyHudSnapshot(hudData);
          },
          function () {
            return applyHudSnapshot(null);
          },
        );
    }

    function start() {
      bindMessageListener();
      mount();
      refresh();
      if (!timer && pollIntervalMs > 0) {
        timer = setInterval(function () {
          if (!button) mount();
          refresh();
        }, pollIntervalMs);
      }
      return api;
    }

    function destroy() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      var timerKeys = Object.keys(activeOpenTimers);
      for (var tIdx = 0; tIdx < timerKeys.length; tIdx++) {
        clearTimeout(activeOpenTimers[timerKeys[tIdx]]);
        delete activeOpenTimers[timerKeys[tIdx]];
      }
      if (messageListenerBound && win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('message', onWindowMessage);
        messageListenerBound = false;
      }
      if (resizeObserver && typeof resizeObserver.disconnect === 'function') {
        resizeObserver.disconnect();
      }
      resizeObserver = null;
      if (button && button.parentNode && typeof button.parentNode.removeChild === 'function') {
        button.parentNode.removeChild(button);
      }
      button = null;
    }

    var api = {
      start: start,
      destroy: destroy,
      mount: mount,
      refresh: refresh,
      applyHudSnapshot: applyHudSnapshot,
      getButton: function () {
        return button;
      },
      getLastModel: function () {
        return lastModel;
      },
      toggleCockpit: function () {
        return toggleCockpitPane(doc, win);
      },
    };

    return api;
  }

  return {
    BAR_ID: BAR_ID,
    POLL_INTERVAL_MS: POLL_INTERVAL_MS,
    STALE_THRESHOLD_MS: STALE_THRESHOLD_MS,
    COMPACT_BREAKPOINT_PX: COMPACT_BREAKPOINT_PX,
    shortenModeLabel: shortenModeLabel,
    detectConversationId: detectConversationId,
    selectSessionRecord: selectSessionRecord,
    isRecordStale: isRecordStale,
    formatChatBarModel: formatChatBarModel,
    toggleCockpitPane: toggleCockpitPane,
    ensureCockpitOpen: ensureCockpitOpen,
    ensureSidecarTabOpen: ensureSidecarTabOpen,
    createChatBarController: createChatBarController,
  };
});
