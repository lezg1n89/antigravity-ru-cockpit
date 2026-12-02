import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const RING_CIRCUMFERENCE = 2 * Math.PI * 19; // ~119.38
const TOGGLE_AUX_PANE_RESULT_SCHEMA = {
  safeParse: (data) => ({ success: true, data: data && typeof data === 'object' ? data : {} }),
  parse: (data) => (data && typeof data === 'object' ? data : {}),
};

const uiState = {
  lastGoodSnapshot: null,
  lastSuccessTimeStr: '',
  consecutiveFailures: 0,
  inFlight: false,
  pollTimer: null,
  isDraggingSlider: false,
  sliderDraftValue: 70,
  isXrayExpanded: false,
  isWorkPlanOpen: false,
  workPlanUserToggled: false,
  isSubagentsOpen: true,
  subagentsUserToggled: false,
  swarmHintTimer: null,
  isProcessesOpen: false,
  processesUserToggled: false,
  stoppingPids: new Set(),
  togglingPlugins: new Set(),
  isRelayOpen: false,
  isPluginsOpen: false,
  showAllDoneSubagents: false,
  drawerAgentLink: null,
  isCollectingHandoff: false,
  collectingHandoffTimer: null,
  isStartingRelay: false,
  readyNewSession: null,
  selectedConversationId: '',
  hostConversationId: '',
  canSendMessage: false,
  canCallTools: true,
  copyFeedbackTimer: null,
  launchedHandoffIds: new Set(),
};

const $ = (id) => document.getElementById(id);

function formatClock(ms) {
  try {
    const d = new Date(ms || Date.now());
    return d.toLocaleTimeString('ru-RU', { hour12: false });
  } catch {
    return '--:--:--';
  }
}

function formatResetWallClock(resetAtEpochMs) {
  const ts = Number(resetAtEpochMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  try {
    const d = new Date(ts);
    const now = new Date();
    const hm = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false });
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    const diffHours = (ts - now.getTime()) / 3_600_000;
    if (sameDay || (diffHours > 0 && diffHours < 20)) {
      return `в ${hm}`;
    }
    const dayMonth = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
    return `${dayMonth} в ${hm}`;
  } catch {
    return '';
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatShortK(tokens) {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function formatInlineMarkdownSafe(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function renderSafeMarkdownHtml(rawText) {
  const src = String(rawText || '').trim();
  if (!src) return '';
  const lines = src.split(/\r?\n/);
  const htmlParts = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      htmlParts.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      closeList();
      const lvl = Math.min(3, hMatch[1].length);
      htmlParts.push(`<h${lvl}>${formatInlineMarkdownSafe(escapeHtml(hMatch[2]))}</h${lvl}>`);
      continue;
    }
    const liMatch = trimmed.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
    if (liMatch) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${formatInlineMarkdownSafe(escapeHtml(liMatch[1]))}</li>`);
      continue;
    }
    closeList();
    htmlParts.push(`<p>${formatInlineMarkdownSafe(escapeHtml(trimmed))}</p>`);
  }
  closeList();
  return htmlParts.join('');
}

function showSwarmJumpHint(message) {
  const hintEl = $('swarm-jump-hint');
  if (!hintEl) return;
  if (uiState.swarmHintTimer) {
    clearTimeout(uiState.swarmHintTimer);
    uiState.swarmHintTimer = null;
  }
  if (!message) {
    hintEl.textContent = '';
    hintEl.classList.add('hidden');
    return;
  }
  hintEl.textContent = message;
  hintEl.classList.remove('hidden');
  uiState.swarmHintTimer = setTimeout(() => {
    hintEl.classList.add('hidden');
    uiState.swarmHintTimer = null;
  }, 6000);
}

async function openSwarmBoard() {
  showSwarmJumpHint('');
  try {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      window.parent.postMessage(
        { type: 'agy-ru:open-sidecar-tab', sidecarId: 'swarm/swarm_board' },
        '*',
      );
      if (window.top && window.top !== window.parent && window.top !== window) {
        window.top.postMessage(
          { type: 'agy-ru:open-sidecar-tab', sidecarId: 'swarm/swarm_board' },
          '*',
        );
      }
    }
  } catch {
    // резервный сигнал через HUD ниже
  }
  try {
    await callToolSafe('cockpit_open_sidecar', {
      sidecarId: 'swarm/swarm_board',
      conversationId: uiState.hostConversationId || uiState.selectedConversationId || undefined,
    });
  } catch {
    // ignore
  }
}

function openDrawer(title, bodyText, options = {}) {
  $('drawer-title').textContent = title || 'Просмотр';
  const richEl = $('drawer-rich-body');
  const preEl = $('drawer-body');
  if (options.richHtml) {
    richEl.innerHTML = options.richHtml;
    richEl.classList.remove('hidden');
    preEl.textContent = '';
    preEl.classList.add('hidden');
  } else {
    richEl.innerHTML = '';
    richEl.classList.add('hidden');
    preEl.textContent = bodyText || '';
    preEl.classList.remove('hidden');
  }

  const metaEl = $('drawer-meta');
  if (options.meta) {
    metaEl.textContent = options.meta;
    metaEl.classList.remove('hidden');
  } else {
    metaEl.textContent = '';
    metaEl.classList.add('hidden');
  }

  uiState.drawerAgentLink = options.conversationId
    ? {
        conversationId: options.conversationId,
        title: title || 'Помощник',
        isSwarm: Boolean(options.isSwarm),
      }
    : null;

  const canOpenChat = Boolean(options.conversationId && sidecarBridge?.ui?.toggleConversation);
  $('btn-drawer-open-chat').classList.toggle('hidden', !canOpenChat);
  $('btn-drawer-open-swarm').classList.toggle('hidden', !options.isSwarm);

  $('drawer-backdrop').classList.remove('hidden');
  $('btn-drawer-close').focus();
}

function closeDrawer() {
  uiState.drawerAgentLink = null;
  $('drawer-backdrop').classList.add('hidden');
}

function renderLoadingState() {
  const pill = $('live-pill');
  pill.className = 'live-pill state-loading tabular';
  $('live-pill-text').textContent = 'Чтение...';
  if (!uiState.lastGoodSnapshot) {
    $('project-name').textContent = 'Чтение показателей...';
  }
}

function renderReconnectState() {
  const pill = $('live-pill');
  pill.className = 'live-pill state-reconnect tabular';
  const suffix = uiState.lastSuccessTimeStr ? ` · Снимок на ${uiState.lastSuccessTimeStr}` : '';
  $('live-pill-text').textContent = `Переподключение...${suffix}`;
}

function renderQuotasCard(snapshot) {
  const quotas = snapshot.quotas;
  const body = $('quotas-body');
  const activeFamily = snapshot.activeModelFamily === 'claude_gpt' ? 'claude_gpt' : 'gemini';
  $('quota-family-badge').textContent = activeFamily === 'claude_gpt' ? 'Claude' : 'Gemini';

  if (!quotas || !quotas.available || (!quotas.gemini && !quotas.claude_gpt)) {
    body.innerHTML = `
      <div class="quota-unavailable">
        <span>Данные пула 5ч/7д временно не получены</span>
        <button type="button" class="btn-subtle" id="btn-refresh-quotas">Обновить</button>
      </div>
    `;
    const btn = $('btn-refresh-quotas');
    if (btn) {
      btn.addEventListener('click', () => {
        fetchSnapshot({ forceRefreshQuotas: true });
      });
    }
    return;
  }

  const primaryKey = activeFamily;
  const secondaryKey = primaryKey === 'claude_gpt' ? 'gemini' : 'claude_gpt';
  const labels = { gemini: 'Модели Gemini', claude_gpt: 'Модели Claude' };
  const primaryPool = quotas[primaryKey] || quotas[secondaryKey];
  const actualPrimaryKey = quotas[primaryKey] ? primaryKey : secondaryKey;
  const actualSecondaryKey = actualPrimaryKey === 'claude_gpt' ? 'gemini' : 'claude_gpt';
  const secondaryPool = quotas[actualSecondaryKey];

  const barLevel = (pct) => {
    const val = Number(pct);
    if (!Number.isFinite(val)) return '';
    if (val <= 10) return 'lvl-danger';
    if (val <= 30) return 'lvl-warn';
    return 'lvl-ok';
  };

  const renderRow = (title, item) => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(item?.remainingPct ?? 0))));
    const levelClass = barLevel(pct);
    const isCritical = pct <= 10;
    const wallClock = formatResetWallClock(item?.resetAtEpochMs);
    const inStr = item?.resetInStr ? String(item.resetInStr).trim() : '';
    let resetText = '';
    if (wallClock && inStr) {
      resetText = `Сброс ${escapeHtml(wallClock)} (через ${escapeHtml(inStr)})`;
    } else if (inStr) {
      resetText = `Сброс через ${escapeHtml(inStr)}`;
    } else if (wallClock) {
      resetText = `Сброс ${escapeHtml(wallClock)}`;
    }
    const resetCls = isCritical ? 'card-meta quota-reset-sub quota-reset-danger tabular' : 'card-meta quota-reset-sub tabular';
    return `
      <div class="quota-row">
        <div class="quota-row-head tabular">
          <span class="quota-title-nowrap">${escapeHtml(title)}: <strong>${pct}% ост.</strong></span>
        </div>
        <div class="linear-track">
          <div class="linear-fill ${levelClass}" style="width: ${pct}%"></div>
        </div>
        ${resetText ? `<div class="${resetCls}">${resetText}</div>` : ''}
      </div>
    `;
  };

  const renderPoolBlock = (poolKey, poolData, { isActive = false, withRefresh = false, isSecond = false } = {}) => {
    if (!poolData || (!poolData.h5 && !poolData.d7)) return '';
    const activeBadge = isActive ? '<span class="quota-active-pill">Активна</span>' : '';
    const refreshHtml = withRefresh
      ? '<button type="button" class="btn-subtle" id="btn-refresh-quotas" title="Принудительно обновить данные лимитов">Обновить</button>'
      : '';
    let sec = `<div class="quota-block${isSecond ? ' quota-pool-divider' : ''}">`;
    sec += `
      <div class="quota-head-row">
        <span class="card-meta" style="font-weight:600;color:var(--text-primary);">${escapeHtml(labels[poolKey])}${activeBadge}</span>
        ${refreshHtml}
      </div>
    `;
    if (poolData.h5) sec += renderRow('Лимит 5ч', poolData.h5);
    if (poolData.d7) sec += renderRow('Лимит 7д', poolData.d7);
    sec += `</div>`;
    return sec;
  };

  let html = renderPoolBlock(actualPrimaryKey, primaryPool, {
    isActive: actualPrimaryKey === activeFamily,
    withRefresh: true,
    isSecond: false,
  });
  if (secondaryPool && (secondaryPool.h5 || secondaryPool.d7)) {
    html += renderPoolBlock(actualSecondaryKey, secondaryPool, {
      isActive: actualSecondaryKey === activeFamily,
      withRefresh: false,
      isSecond: Boolean(html),
    });
  }
  body.innerHTML = html;

  const refreshBtn = $('btn-refresh-quotas');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      fetchSnapshot({ forceRefreshQuotas: true });
    });
  }
}

function renderWorkPlan(snapshot) {
  const plan = snapshot.workPlan || { steps: [], total: 0, doneCount: 0, inProgressCount: 0, failedCount: 0, focus: '' };
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  const total = steps.length;
  const doneCount = Number(plan.doneCount) || steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const failedCount = Number(plan.failedCount) || steps.filter((s) => s.status === 'failed').length;
  const inProgressCount = Number(plan.inProgressCount) || steps.filter((s) => s.status === 'in_progress').length;

  if (!uiState.workPlanUserToggled) {
    uiState.isWorkPlanOpen = total > 0;
  }

  const toggleBtn = $('toggle-workplan');
  const badgesEl = $('workplan-head-badges');
  const progressWrap = $('workplan-progress-wrap');
  const progressFill = $('workplan-progress-fill');
  const bodyEl = $('workplan-body');
  if (!toggleBtn || !bodyEl) return;

  toggleBtn.setAttribute('aria-expanded', String(uiState.isWorkPlanOpen));
  bodyEl.classList.toggle('hidden', !uiState.isWorkPlanOpen);

  if (badgesEl) {
    if (total === 0) {
      badgesEl.innerHTML = '<span class="card-meta" id="workplan-badge">Нет плана</span>';
    } else if (failedCount > 0) {
      badgesEl.innerHTML = `<span class="workplan-badge is-failed" id="workplan-badge">Сбой · ${doneCount}/${total}</span>`;
    } else if (doneCount === total) {
      badgesEl.innerHTML = `<span class="workplan-badge is-done" id="workplan-badge">Готово ${doneCount}/${total}</span>`;
    } else if (inProgressCount > 0) {
      badgesEl.innerHTML = `<span class="workplan-badge is-active" id="workplan-badge">В работе · ${doneCount}/${total}</span>`;
    } else {
      badgesEl.innerHTML = `<span class="workplan-badge" id="workplan-badge">${doneCount}/${total}</span>`;
    }
  }

  if (progressWrap && progressFill) {
    progressWrap.classList.toggle('hidden', total === 0);
    const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
    progressFill.style.width = `${pct}%`;
    progressFill.className = `workplan-progress-fill${failedCount > 0 ? ' is-failed' : doneCount === total && total > 0 ? ' is-done' : ''}`;
  }

  if (!uiState.isWorkPlanOpen) return;

  if (total === 0) {
    bodyEl.innerHTML = '<div class="empty-placeholder">Пошаговый план появится, когда агент разобьёт задачу на этапы.</div>';
    return;
  }

  const focusText = String(plan.focus || '').trim();
  const iconForStatus = (st) => {
    if (st === 'done') {
      return '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8.4 6.4 11.6 12.8 4.4"></path></svg>';
    }
    if (st === 'in_progress') {
      return '<span class="workplan-pulse-dot" aria-hidden="true"></span>';
    }
    if (st === 'failed') {
      return '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8"></path></svg>';
    }
    if (st === 'skipped') {
      return '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8"></path></svg>';
    }
    return '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="4.5"></circle></svg>';
  };

  let focusShown = false;
  bodyEl.innerHTML = steps
    .map((step, idx) => {
      const st = step.status || 'pending';
      let focusHtml = '';
      if (st === 'in_progress' && focusText && !focusShown) {
        focusShown = true;
        focusHtml = `<span class="workplan-step-focus" title="${escapeHtml(focusText)}">${escapeHtml(focusText)}</span>`;
      }
      return `
        <div class="workplan-step st-${escapeHtml(st)}">
          <span class="workplan-step-icon">${iconForStatus(st)}</span>
          <span class="workplan-step-main">
            <span class="workplan-step-title">${idx + 1}. ${escapeHtml(step.title || '')}</span>
            ${focusHtml}
          </span>
        </div>
      `;
    })
    .join('');
}

function renderSubagents(snapshot) {
  const sub = snapshot.subagents || { running: 0, waiting: 0, done: 0, error: 0, items: [] };
  const runningCnt = Number(sub.running) || 0;
  const thinkingCnt = Number(sub.thinkingCount) || 0;
  const toolCnt = Math.max(0, runningCnt - thinkingCnt);
  const waitingCnt = Number(sub.waiting) || 0;
  const doneCnt = Number(sub.done) || 0;
  const errorCnt = Number(sub.error) || 0;

  const runningTitle =
    runningCnt > 0
      ? `Выполняют инструменты: ${toolCnt} · Размышляют и пишут ответ: ${thinkingCnt}`
      : 'Нет активных помощников в работе';

  const counterHtml = [
    `<span class="counter-chip cnt-running" title="${escapeHtml(runningTitle)}"><span class="dot"></span>В работе: ${runningCnt}</span>`,
    `<span class="counter-chip cnt-waiting" title="Остановились в конце хода или ждут сообщения в Рое / вашего ответа"><span class="dot"></span>Ждут: ${waitingCnt}</span>`,
    `<span class="counter-chip cnt-done"><svg class="check-svg" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"></path></svg>Готовы: ${doneCnt}</span>`,
  ];
  if (errorCnt > 0) {
    counterHtml.push(`<span class="counter-chip cnt-error"><span class="dot"></span>Сбои: ${errorCnt}</span>`);
  }
  $('subagent-counters').innerHTML = counterHtml.join('');

  const list = $('subagent-list');
  const toggleBtn = $('toggle-subagents');
  const items = Array.isArray(sub.items) ? sub.items : [];
  const hasSwarmMembers = items.some((it) => it.source === 'swarm' || it.agentTypeName === 'swarm');
  const swarmHeaderBtn = $('btn-open-swarm-board');
  if (swarmHeaderBtn) {
    swarmHeaderBtn.classList.toggle('hidden', !hasSwarmMembers);
  }
  if (!uiState.subagentsUserToggled) {
    uiState.isSubagentsOpen = items.length > 0;
  }
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', String(uiState.isSubagentsOpen));
  }
  list.classList.toggle('hidden', !uiState.isSubagentsOpen);
  if (!uiState.isSubagentsOpen) {
    return;
  }
  if (items.length === 0) {
    list.innerHTML = '<div class="empty-placeholder">Активных фоновых помощников в этой сессии нет.</div>';
    return;
  }

  // При > 5 завершённых помощников оставляем на экране последние 3, остальные скрываем под кнопку (F-07)
  const nonDoneItems = items.filter((it) => it.status !== 'done');
  const doneItems = items.filter((it) => it.status === 'done');
  const shouldCollapseDone = doneItems.length > 5 && !uiState.showAllDoneSubagents;
  const visibleDoneItems = shouldCollapseDone ? doneItems.slice(0, 3) : doneItems;
  const hiddenDoneCount = doneItems.length - visibleDoneItems.length;
  const visibleItems = [...nonDoneItems, ...visibleDoneItems];

  const statusMeta = {
    error: { cls: 'st-error', label: 'сбой', full: 'Ошибка / Зациклился' },
    running: { cls: 'st-running', label: 'работает', full: 'В работе' },
    waiting: { cls: 'st-waiting', label: 'ждёт', full: 'Ждёт' },
    done: { cls: 'st-done', label: 'готов', full: 'Завершил' },
  };

  list.innerHTML = '';
  for (const agent of visibleItems) {
    const st = statusMeta[agent.status] || statusMeta.waiting;
    const depth = Math.max(1, Number(agent.depth) || 1);
    const indentPx = Math.min(2, Math.max(0, depth - 1)) * 8; // строго <= 16px
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `subagent-btn${agent.status === 'error' || agent.drainAlert ? ' is-error' : ''}`;
    if (indentPx > 0) btn.style.marginLeft = `${indentPx}px`;

    const roleText = agent.role || agent.id || 'Помощник';
    const modelLine = [agent.modelLabel, agent.effortLabel].filter(Boolean).join(' · ') || 'Наследует старшую · Старт...';
    const depthBadge = depth >= 2 ? `<span class="depth-badge">ур. ${depth}</span>` : '';
    const compBadge =
      Number(agent.compactionsCount) > 0
        ? `<span class="depth-badge comp-warn-badge" title="Память этого помощника сжималась">сжатий: ${Number(agent.compactionsCount)}</span>`
        : '';
    const juniorBadge = agent.isJunior
      ? `<span class="junior-badge ${agent.isAllowedJunior ? 'is-allowed' : 'is-forbidden'}">${escapeHtml(agent.juniorBadge || (agent.isAllowedJunior ? 'Браузер: норма' : 'Уровень Haiku (запрещён)'))}</span>`
      : '';

    const usedPct = Math.max(0, Math.min(100, Number(agent.ctxUsedPct) || 0));
    const memLvlClass =
      agent.memoryLevel === 'danger' || usedPct >= 80
        ? 'lvl-danger'
        : agent.memoryLevel === 'warn' || usedPct >= 50
          ? 'lvl-warn'
          : 'lvl-ok';

    const heavyLabel = agent.heavyTokensStr || agent.spentTokensStr || '0';
    const spendText =
      agent.status === 'done'
        ? `новые ${heavyLabel} (Готов)`
        : agent.burnRateStr
          ? `новые ${heavyLabel} (${agent.burnRateStr})`
          : `новые ${heavyLabel}`;

    const isSwarmAgent = agent.source === 'swarm' || agent.agentTypeName === 'swarm';
    const swarmChip = isSwarmAgent
      ? '<span class="swarm-inline-chip" role="button" tabindex="0" data-open-swarm="1" title="Открыть живую доску командного Роя">В Рой ↗</span>'
      : '';

    const isThinkingPhase = agent.phase === 'thinking' || agent.phase === 'starting';
    const statusCls = `${st.cls}${isThinkingPhase ? ' is-thinking' : ''}`;
    const showActivityLine =
      (agent.status === 'running' || agent.status === 'waiting') && Boolean(agent.activityHint);
    const activityLineHtml = showActivityLine
      ? `<span class="subagent-activity-row${isThinkingPhase ? ' is-thinking' : ''}" title="${escapeHtml(agent.activityHint)}">${escapeHtml(agent.activityHint)}</span>`
      : '';

    btn.innerHTML = `
      <span class="subagent-top">
        <span class="subagent-left">
          <span class="subagent-role-row">
            <span class="status-tag ${statusCls}" title="${escapeHtml(agent.statusLabel || st.full)}"><span class="dot"></span>${escapeHtml(agent.statusShortLabel || st.label)}</span>
            <span class="subagent-role" title="${escapeHtml(roleText)}">${escapeHtml(roleText)}</span>
            ${swarmChip}${depthBadge}${compBadge}
          </span>
          <span class="subagent-model-row">
            <span class="subagent-model-text tabular" title="${escapeHtml(modelLine)}">${escapeHtml(modelLine)}</span>
            ${juniorBadge}
          </span>
          ${activityLineHtml}
        </span>
        <span class="subagent-right tabular">
          <span class="subagent-mem-left">ост. ${escapeHtml(agent.ctxLeftStr || '512k')}</span>
          <span class="subagent-spend">${escapeHtml(spendText)}</span>
        </span>
      </span>
      <span class="subagent-mem-bar" aria-hidden="true">
        <span class="subagent-mem-fill ${memLvlClass}" style="width: ${usedPct.toFixed(1)}%"></span>
      </span>
    `;
    const jumpChipEl = btn.querySelector('[data-open-swarm="1"]');
    if (jumpChipEl) {
      jumpChipEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        openSwarmBoard();
      });
      jumpChipEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.stopPropagation();
          ev.preventDefault();
          openSwarmBoard();
        }
      });
    }
    btn.addEventListener('click', () => handleOpenAgentReport(agent));
    list.appendChild(btn);
  }

  if (doneItems.length > 5) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn-subtle subagents-expand-btn';
    toggleBtn.textContent = shouldCollapseDone
      ? `Показать ещё ${hiddenDoneCount} завершённых`
      : 'Свернуть завершённые';
    toggleBtn.addEventListener('click', () => {
      uiState.showAllDoneSubagents = !uiState.showAllDoneSubagents;
      if (uiState.lastGoodSnapshot) {
        renderSubagents(uiState.lastGoodSnapshot);
      }
    });
    list.appendChild(toggleBtn);
  }
}

function renderProcesses(snapshot) {
  const proc = snapshot.processes || { activeCount: 0, warningCount: 0, items: [] };
  const items = Array.isArray(proc.items) ? proc.items : [];
  const activeCount = Number(proc.activeCount) || 0;
  const warningCount = Number(proc.warningCount) || 0;

  if (!uiState.processesUserToggled) {
    uiState.isProcessesOpen = activeCount > 0 || warningCount > 0;
  }

  const badgesEl = $('processes-head-badges');
  if (badgesEl) {
    const parts = [];
    if (warningCount > 0) {
      parts.push(`<span class="proc-pill is-warn">Внимание: ${warningCount}</span>`);
    }
    if (activeCount > 0) {
      parts.push(`<span class="proc-pill is-running">Активных: ${activeCount}</span>`);
    }
    if (parts.length === 0) {
      parts.push(`<span class="card-meta" id="processes-count">${items.length > 0 ? `0 акт. · ${items.length} архив` : '0'}</span>`);
    }
    badgesEl.innerHTML = parts.join('');
  }

  const body = $('processes-body');
  const toggleBtn = $('toggle-processes');
  if (!body || !toggleBtn) return;

  body.classList.toggle('hidden', !uiState.isProcessesOpen);
  toggleBtn.setAttribute('aria-expanded', String(uiState.isProcessesOpen));
  if (!uiState.isProcessesOpen) return;

  body.innerHTML = '';
  if (items.length === 0) {
    body.innerHTML =
      '<div class="empty-placeholder">Активных фоновых задач, локальных серверов и зависших копий Office сейчас нет.</div>';
  } else {
    const toneClassMap = {
      running: 'st-running',
      warn: 'st-waiting',
      error: 'st-error',
      done: 'st-done',
    };

    for (const item of items) {
      const row = document.createElement('div');
      row.className = `proc-row${item.tone === 'warn' ? ' is-warn' : ''}`;

      const info = document.createElement('div');
      info.className = 'proc-info';

      const tagCls = toneClassMap[item.tone] || 'st-done';
      info.innerHTML = `
        <span class="proc-top-line">
          <span class="status-tag ${tagCls}" title="${escapeHtml(item.statusLabel || '')}"><span class="dot"></span>${escapeHtml(item.statusShortLabel || item.status || '')}</span>
          <span class="proc-title" title="${escapeHtml(item.title || '')}">${escapeHtml(item.title || 'Процесс')}</span>
        </span>
        ${item.subtitle ? `<span class="proc-subtitle tabular" title="${escapeHtml(item.subtitle)}">${escapeHtml(item.subtitle)}</span>` : ''}
      `;
      row.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'proc-actions';

      if (item.hasLog && item.taskId) {
        const logBtn = document.createElement('button');
        logBtn.type = 'button';
        logBtn.className = 'btn-subtle';
        logBtn.textContent = 'Журнал';
        logBtn.title = 'Открыть последние строки журнала задачи';
        logBtn.addEventListener('click', async () => {
          const convId = snapshot.conversationId || uiState.selectedConversationId || '';
          openDrawer(`Журнал: ${item.title}`, 'Чтение журнала задачи...');
          try {
            const res = await callToolSafe('cockpit_get_process_log', {
              conversationId: convId,
              taskId: item.taskId,
            });
            const sc = res?.structuredContent || {};
            openDrawer(`Журнал: ${item.title}`, sc.text || 'Журнал пуст.', {
              meta: item.statusLabel || '',
            });
          } catch (err) {
            openDrawer(`Журнал: ${item.title}`, `Не удалось прочитать журнал: ${err?.message || 'ошибка'}`);
          }
        });
        actions.appendChild(logBtn);
      }

      if (item.openUrl) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn-subtle';
        openBtn.textContent = 'Открыть ↗';
        openBtn.title = `Открыть ${item.openUrl} в браузере`;
        openBtn.addEventListener('click', async () => {
          try {
            await callToolSafe('cockpit_open_local_url', { url: item.openUrl });
          } catch {
            // ignore
          }
        });
        actions.appendChild(openBtn);
      }

      if (item.canStop && item.pid) {
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'btn-subtle btn-proc-stop';
        const isStopping = uiState.stoppingPids.has(item.pid);
        stopBtn.textContent = isStopping ? 'Стоп...' : item.stopButtonLabel || 'Остановить';
        stopBtn.disabled = isStopping;
        stopBtn.title = `Безопасно остановить процесс PID ${item.pid}`;
        stopBtn.addEventListener('click', async () => {
          uiState.stoppingPids.add(item.pid);
          renderProcesses(snapshot);
          try {
            const res = await callToolSafe('cockpit_stop_process', {
              pid: item.pid,
              conversationId: snapshot.conversationId || undefined,
              workspacePath: snapshot.workspacePath || snapshot.suggestedProjectPath || undefined,
            });
            if (res?.structuredContent?.context) {
              renderSnapshot(res.structuredContent);
            } else {
              await fetchSnapshot({ forceRefreshQuotas: false });
            }
          } finally {
            uiState.stoppingPids.delete(item.pid);
          }
        });
        actions.appendChild(stopBtn);
      }

      if (actions.childNodes.length > 0) {
        row.appendChild(actions);
      }
      body.appendChild(row);
    }
  }

  const footer = document.createElement('div');
  footer.className = 'proc-footer-row';
  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'btn-subtle';
  refreshBtn.textContent = 'Обновить процессы';
  refreshBtn.addEventListener('click', () => {
    fetchSnapshot({ forceRefreshQuotas: true });
  });
  footer.appendChild(refreshBtn);
  body.appendChild(footer);
}

function renderHandoffRelay(snapshot) {
  const chain = Array.isArray(snapshot.handoffChain) ? snapshot.handoffChain : [];
  $('relay-count').textContent = String(chain.length);
  const body = $('relay-body');
  body.classList.toggle('hidden', !uiState.isRelayOpen);
  $('toggle-relay').setAttribute('aria-expanded', String(uiState.isRelayOpen));

  if (!uiState.isRelayOpen) return;
  body.innerHTML = '';
  if (chain.length === 0) {
    body.innerHTML = '<div class="empty-placeholder">В проекте пока нет сохранённых контрольных точек в docs/handoffs/.</div>';
    return;
  }

  for (const item of chain) {
    const row = document.createElement('div');
    row.className = 'list-item-row';

    const info = document.createElement('div');
    info.className = 'relay-item-info';

    const titleEl = document.createElement('span');
    titleEl.className = 'relay-item-title';
    titleEl.textContent = item.title || item.fileName;
    titleEl.title = item.path || item.fileName;

    const metaParts = [];
    if (item.dateStr) metaParts.push(item.dateStr);
    if (item.subtitle && item.subtitle !== item.title) metaParts.push(item.subtitle);
    if (item.scope === 'global') metaParts.push('глобальный');

    const metaEl = document.createElement('span');
    metaEl.className = 'relay-item-meta tabular';
    metaEl.textContent = metaParts.join(' · ') || item.fileName;

    info.appendChild(titleEl);
    info.appendChild(metaEl);
    row.appendChild(info);

    const actions = document.createElement('div');
    actions.className = 'relay-item-actions';

    const readBtn = document.createElement('button');
    readBtn.type = 'button';
    readBtn.className = 'btn-subtle';
    readBtn.textContent = 'Прочитать';
    readBtn.title = item.path || item.fileName;
    readBtn.addEventListener('click', () => handleOpenHandoffItem(item));
    actions.appendChild(readBtn);

    if (uiState.canSendMessage && !snapshot.isViewingOtherSession) {
      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'btn-subtle';
      startBtn.textContent = uiState.isStartingRelay ? 'Запуск...' : 'Старт отсюда ↗';
      startBtn.disabled = uiState.isStartingRelay;
      startBtn.addEventListener('click', () => handleStartFromHandoff(item));
      actions.appendChild(startBtn);
    }

    row.appendChild(actions);
    body.appendChild(row);
  }
}

function formatShortHm(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  try {
    return new Date(num).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

function buildPluginDrawerHtml(p, metaParts, copiedNote) {
  const statusLabel = p.globalDisabled
    ? 'Выключен глобально в Antigravity'
    : p.sessionDisabled
      ? 'Выключен в этой сессии (тумблер Пульта)'
      : 'Включён';

  const usedSkillMap = new Map();
  for (const us of Array.isArray(p.usedSkills) ? p.usedSkills : []) {
    if (us && us.name) usedSkillMap.set(String(us.name).toLowerCase(), us);
  }
  const allSkillNames = [];
  const seenSkills = new Set();
  for (const us of Array.isArray(p.usedSkills) ? p.usedSkills : []) {
    const key = String(us?.name || '').toLowerCase();
    if (key && !seenSkills.has(key)) {
      seenSkills.add(key);
      allSkillNames.push(us.name);
    }
  }
  for (const s of Array.isArray(p.skills) ? p.skills : []) {
    const key = String(s || '').toLowerCase();
    if (key && !seenSkills.has(key)) {
      seenSkills.add(key);
      allSkillNames.push(s);
    }
  }

  let sessionDisableHtml = '';
  if (p.sessionDisabled) {
    const bullets = [];
    if (p.skillsCount > 0) {
      bullets.push(`<div><strong>Навыки (${p.skillsCount}):</strong> чтение SKILL.md заблокировано в этой сессии.</div>`);
    }
    if (p.hasMcp) {
      bullets.push(
        '<div><strong>MCP-инструменты:</strong> вызовы заблокированы в этой сессии. Фоновый процесс остаётся в памяти до глобального выключения в Antigravity.</div>',
      );
    }
    if (p.rulesCount > 0) {
      bullets.push(
        `<div><strong>Правила (${p.rulesCount}):</strong> уже загружены в шапку чата при старте. Чтобы убрать их полностью, выключите плагин глобально в Antigravity и начните новую сессию.</div>`,
      );
    }
    if (p.blockedCallsCount > 0) {
      bullets.push(`<div><strong>Перехвачено попыток в сессии:</strong> ${p.blockedCallsCount}</div>`);
    }
    if (bullets.length === 0) {
      bullets.push('<div>Плагин помечен отключённым для текущей сессии, агент получил запрет на его использование.</div>');
    }
    sessionDisableHtml = `
      <div class="plugin-drawer-card is-warn">
        <div class="plugin-drawer-title">Что реально отключено в этой сессии</div>
        ${bullets.join('')}
      </div>
    `;
  }

  let skillsHtml = '';
  if (allSkillNames.length > 0) {
    const rows = allSkillNames.map((skillName) => {
      const hit = usedSkillMap.get(String(skillName).toLowerCase());
      if (hit) {
        const hm = formatShortHm(hit.lastAtMs);
        const timePart = hm ? ` · ${hm}` : '';
        return `
          <div class="plugin-skill-item is-used">
            <span class="plugin-skill-left">
              <span class="plugin-skill-dot" aria-hidden="true"></span>
              <span>${escapeHtml(skillName)}</span>
            </span>
            <span class="plugin-skill-meta tabular">применялся: ${hit.count} раз.${escapeHtml(timePart)}</span>
          </div>
        `;
      }
      return `
        <div class="plugin-skill-item is-idle">
          <span class="plugin-skill-left">
            <span class="plugin-skill-dot" aria-hidden="true"></span>
            <span>${escapeHtml(skillName)}</span>
          </span>
          <span class="plugin-skill-meta">не вызывался</span>
        </div>
      `;
    });
    skillsHtml = `
      <div class="plugin-drawer-card">
        <div class="plugin-drawer-title">Навыки плагина в этой сессии (${p.usedSkillsCount || 0} из ${allSkillNames.length})</div>
        <div class="plugin-skill-list">${rows.join('')}</div>
      </div>
    `;
  } else {
    skillsHtml = `
      <div class="plugin-drawer-card">
        <div class="plugin-drawer-title">Навыки плагина в этой сессии</div>
        <div class="card-meta">В этом плагине нет отдельных навыков SKILL.md.</div>
      </div>
    `;
  }

  let mcpHtml = '';
  const usedMcpTools = Array.isArray(p.usedMcpTools) ? p.usedMcpTools : [];
  if (usedMcpTools.length > 0) {
    const mcpRows = usedMcpTools.map((mt) => {
      const hm = formatShortHm(mt.lastAtMs);
      return `
        <div class="plugin-skill-item is-used">
          <span class="plugin-skill-left">
            <span class="plugin-skill-dot" aria-hidden="true"></span>
            <span>${escapeHtml(mt.name)}</span>
          </span>
          <span class="plugin-skill-meta tabular">${mt.count} вызов.${hm ? ` · ${escapeHtml(hm)}` : ''}</span>
        </div>
      `;
    });
    mcpHtml = `
      <div class="plugin-drawer-card">
        <div class="plugin-drawer-title">Вызовы MCP в этой сессии (${p.usedMcpCount || 0})</div>
        <div class="plugin-skill-list">${mcpRows.join('')}</div>
      </div>
    `;
  }

  return `
    <div class="plugin-drawer-box">
      <div class="plugin-drawer-card">
        <div class="plugin-drawer-title">Сводка плагина</div>
        <div><strong>Статус:</strong> ${escapeHtml(statusLabel)}</div>
        <div><strong>Состав:</strong> ${escapeHtml(metaParts.join(', ') || 'нет компонентов')}</div>
        <div><strong>Папка:</strong> <code>${escapeHtml(p.localPath || p.dir)}</code></div>
        <div><strong>Ссылка в Antigravity:</strong> <code>${escapeHtml(p.customizationUri || '')}</code></div>
        ${copiedNote ? `<div class="card-meta">${escapeHtml(copiedNote)}</div>` : ''}
      </div>
      ${sessionDisableHtml}
      ${skillsHtml}
      ${mcpHtml}
      <div class="plugin-drawer-card">
        <div class="plugin-drawer-title">Глобальное отключение (на все чаты сразу)</div>
        <div>Левая панель Antigravity → «Навыки и кастомизации» → вкладка «Плагины».</div>
      </div>
    </div>
  `;
}

async function handleToggleSessionPlugin(p, nextDisabled, snapshot) {
  if (!p || !p.dir || p.isProtected || p.globalDisabled || snapshot.isViewingOtherSession) return;
  const convId = snapshot.conversationId || uiState.selectedConversationId || uiState.hostConversationId;
  if (!convId || uiState.togglingPlugins.has(p.dir)) return;

  uiState.togglingPlugins.add(p.dir);
  if (uiState.lastGoodSnapshot) renderPlugins(uiState.lastGoodSnapshot);

  try {
    const res = await callToolSafe('cockpit_toggle_plugin', {
      conversationId: convId,
      dir: p.dir,
      disabled: Boolean(nextDisabled),
      name: p.name,
      displayName: p.displayName,
      localPath: p.localPath,
      mcpServers: Array.isArray(p.mcpServers) ? p.mcpServers : [],
      skills: Array.isArray(p.skills) ? p.skills : [],
      workspacePath: snapshot.workspacePath || undefined,
    });
    if (res?.structuredContent?.snapshot) {
      renderSnapshot(res.structuredContent.snapshot);
    } else {
      await fetchSnapshot();
    }
  } catch {
    // ошибка отразится при следующем опросе снимка
  } finally {
    uiState.togglingPlugins.delete(p.dir);
    if (uiState.lastGoodSnapshot) renderPlugins(uiState.lastGoodSnapshot);
  }
}

function renderPlugins(snapshot) {
  const plugins = snapshot.plugins || { available: false, items: [] };
  const items = Array.isArray(plugins.items) ? plugins.items : [];
  const usedInSessionCount = Number(plugins.usedInSessionCount) || items.filter((it) => Number(it.totalUsageCount) > 0).length;
  const sessionDisabledCount = Number(plugins.sessionDisabledCount) || items.filter((it) => Boolean(it.sessionDisabled)).length;

  const headBadges = $('plugins-head-badges');
  if (headBadges) {
    const parts = [];
    if (usedInSessionCount > 0) {
      parts.push(`<span class="proc-pill is-running">В деле: ${usedInSessionCount}</span>`);
    }
    if (sessionDisabledCount > 0) {
      parts.push(`<span class="proc-pill is-warn">Выкл: ${sessionDisabledCount}</span>`);
    }
    parts.push(`<span class="card-meta" id="plugins-count">${items.length}</span>`);
    headBadges.innerHTML = parts.join('');
  } else if ($('plugins-count')) {
    $('plugins-count').textContent = String(items.length);
  }

  const body = $('plugins-body');
  body.classList.toggle('hidden', !uiState.isPluginsOpen);
  $('toggle-plugins').setAttribute('aria-expanded', String(uiState.isPluginsOpen));

  if (!uiState.isPluginsOpen) return;
  body.innerHTML = '';
  if (!plugins.available) {
    body.innerHTML = '<div class="empty-placeholder">Список плагинов временно не получен от локальной службы Antigravity.</div>';
    return;
  }
  if (items.length === 0) {
    body.innerHTML = '<div class="empty-placeholder">Установленные плагины не найдены.</div>';
    return;
  }

  for (const p of items) {
    const row = document.createElement('div');
    row.className = 'list-item-row';

    const metaParts = [];
    if (p.skillsCount) metaParts.push(`${p.skillsCount} нав.`);
    if (p.rulesCount) metaParts.push(`${p.rulesCount} прав.`);
    if (p.hasMcp) metaParts.push('MCP');
    if (p.hasHooks) metaParts.push('Хуки');

    const isGlobalOff = Boolean(p.globalDisabled ?? p.disabled);
    const isSessionOff = Boolean(p.sessionDisabled) && !isGlobalOff;
    const statusCls = isGlobalOff ? 'is-off' : isSessionOff ? 'is-session-off' : 'is-on';
    const statusText = isGlobalOff ? 'Выкл глоб.' : isSessionOff ? 'Выкл в сессии' : 'Вкл';

    const usedCount = Number(p.totalUsageCount) || 0;
    const usedTipParts = [];
    if (Array.isArray(p.usedSkills) && p.usedSkills.length > 0) {
      usedTipParts.push(`Навыки: ${p.usedSkills.map((s) => `${s.name} (${s.count})`).join(', ')}`);
    }
    if (Number(p.usedMcpCount) > 0) {
      usedTipParts.push(`Вызовов MCP: ${p.usedMcpCount}`);
    }
    const usedBadgeHtml =
      usedCount > 0
        ? `<span class="plugin-used-pill tabular" title="${escapeHtml(usedTipParts.join(' · '))}">В деле: ${usedCount}</span>`
        : '';

    const caveats = Array.isArray(p.sessionCaveats) ? p.sessionCaveats : [];
    const caveatChips = [];
    if (caveats.includes('rules_in_prompt')) {
      caveatChips.push(
        '<span class="plugin-caveat-chip" title="Правила AGENTS.md уже загружены при старте чата; полностью убираются глобальным тумблером Antigravity">правила в шапке</span>',
      );
    }
    if (caveats.includes('mcp_in_memory')) {
      caveatChips.push(
        '<span class="plugin-caveat-chip" title="Вызовы MCP заблокированы в этой сессии, но процесс остаётся в памяти до глобального отключения">MCP в памяти</span>',
      );
    }
    if (Number(p.blockedCallsCount) > 0) {
      caveatChips.push(
        `<span class="plugin-caveat-chip is-blocked tabular" title="Сторож Пульта реально заблокировал попытки вызова этого плагина в текущей сессии">заблок: ${p.blockedCallsCount}</span>`,
      );
    }
    const caveatRowHtml =
      caveatChips.length > 0 ? `<span class="plugin-caveat-row">${caveatChips.join('')}</span>` : '';

    const wrap = document.createElement('div');
    wrap.className = 'plugin-meta-wrap';
    wrap.innerHTML = `
      <span class="plugin-name-row">
        <span class="plugin-status-pill ${statusCls}">${statusText}</span>
        <span class="list-item-main" title="${escapeHtml(p.displayName || p.name)}">${escapeHtml(p.displayName || p.name)}</span>
        ${usedBadgeHtml}
      </span>
      <span class="card-meta tabular">${escapeHtml(metaParts.join(' · ') || p.dir)}</span>
      ${caveatRowHtml}
    `;
    row.appendChild(wrap);

    const actions = document.createElement('div');
    actions.className = 'plugin-actions';

    if (p.isProtected) {
      const prot = document.createElement('span');
      prot.className = 'plugin-protected-tag';
      prot.textContent = 'Защищён';
      prot.title = 'Русский Командный Пульт защищён от случайного отключения';
      actions.appendChild(prot);
    } else {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'plugin-switch';
      sw.setAttribute('role', 'switch');
      const isEnabledInSession = !isGlobalOff && !isSessionOff;
      sw.setAttribute('aria-checked', String(isEnabledInSession));
      sw.setAttribute(
        'aria-label',
        `${isEnabledInSession ? 'Отключить' : 'Включить'} плагин ${p.displayName || p.name} в этой сессии`,
      );
      sw.disabled = isGlobalOff || Boolean(snapshot.isViewingOtherSession) || uiState.togglingPlugins.has(p.dir);
      sw.title = isGlobalOff
        ? 'Выключен глобально в настройках Antigravity'
        : snapshot.isViewingOtherSession
          ? 'Переключение доступно только в активной сессии'
          : isEnabledInSession
            ? 'Отключить этот плагин только в текущей сессии'
            : 'Снова включить этот плагин в текущей сессии';
      sw.innerHTML = '<span class="plugin-switch-knob" aria-hidden="true"></span>';
      sw.addEventListener('click', () => {
        handleToggleSessionPlugin(p, isEnabledInSession, snapshot);
      });
      actions.appendChild(sw);
    }

    const infoBtn = document.createElement('button');
    infoBtn.type = 'button';
    infoBtn.className = 'btn-subtle';
    infoBtn.textContent = 'Инфо';
    infoBtn.title = 'Описание плагина, применённые в этой сессии навыки и путь папки';
    infoBtn.addEventListener('click', async () => {
      let copiedNote = '';
      if (p.localPath) {
        try {
          const copyRes = await callToolSafe('cockpit_copy_path_to_clipboard', { targetPath: p.localPath });
          if (copyRes?.structuredContent?.ok) {
            copiedNote = 'Путь папки плагина скопирован в буфер обмена Windows.';
          }
        } catch {
          // ignore clipboard error
        }
      }
      openDrawer(p.displayName || p.name, '', {
        richHtml: buildPluginDrawerHtml(p, metaParts, copiedNote),
        meta: isGlobalOff ? 'Выкл глобально' : isSessionOff ? 'Выкл в сессии' : `В деле: ${usedCount}`,
      });
    });
    actions.appendChild(infoBtn);

    row.appendChild(actions);
    body.appendChild(row);
  }
}

function renderSnapshot(snapshot) {
  if (!snapshot) return;
  uiState.lastGoodSnapshot = snapshot;

  if (snapshot.hostConversationId && !uiState.hostConversationId) {
    uiState.hostConversationId = snapshot.hostConversationId;
  }
  if (!uiState.selectedConversationId && snapshot.conversationId) {
    uiState.selectedConversationId = snapshot.conversationId;
  }

  // Индикатор живого обновления (тикающие часы ЧЧ:ММ:СС при каждом успешном опросе каждые 2с)
  if (uiState.consecutiveFailures >= 3) {
    renderReconnectState();
  } else {
    const pill = $('live-pill');
    pill.className = 'live-pill tabular';
    const timeStr = uiState.lastSuccessTimeStr || formatClock(snapshot.generatedAtMs || Date.now());
    $('live-pill-text').textContent = `Живой эфир · ${timeStr}`;
  }

  // Шапка и кнопка копирования пути проекта
  const projectLabel = snapshot.projectName || 'Без привязанной папки';
  $('project-name').textContent = projectLabel;
  $('project-name').title = snapshot.workspacePath || snapshot.suggestedProjectPath || projectLabel;

  const copyTarget = !snapshot.hasWorkspaceBound ? snapshot.suggestedProjectPath : '';
  const clipRow = $('clipboard-row');
  if (copyTarget) {
    clipRow.classList.remove('hidden');
    $('clipboard-path-label').textContent = copyTarget;
    $('clipboard-path-label').title = copyTarget;
  } else {
    clipRow.classList.add('hidden');
  }

  // Селектор 10 недавних бесед показываем только в отдельном глобальном «Командном Пульте» (без привязки к чату)
  const sessionBar = $('session-bar');
  if (sessionBar) {
    sessionBar.classList.toggle('hidden', Boolean(uiState.isSidecarAuxPane || uiState.canSendMessage));
  }
  const select = $('session-select');
  const recent = Array.isArray(snapshot.recentSessions) ? snapshot.recentSessions : [];
  if (document.activeElement !== select) {
    select.innerHTML = '';
    if (recent.length === 0) {
      const opt = document.createElement('option');
      opt.value = snapshot.conversationId || '';
      opt.textContent = 'Текущая пустая сессия';
      select.appendChild(opt);
    } else {
      for (const s of recent) {
        const opt = document.createElement('option');
        opt.value = s.id;
        const pctPart = s.isEmpty ? '0.0%' : `${Number(s.ctxUsedPct || 0).toFixed(1)}%`;
        const hostTag = s.id === snapshot.hostConversationId ? ' [текущая]' : '';
        opt.textContent = `${s.title || s.id.slice(0, 8)} · ${pctPart}${hostTag}`;
        if (s.id === snapshot.conversationId) opt.selected = true;
        select.appendChild(opt);
      }
    }
  }

  // Плашка просмотра чужой сессии
  $('other-session-banner').classList.toggle('hidden', !snapshot.isViewingOtherSession);

  // Кнопки 5 режимов
  const activeMode = snapshot.mode || 'auto';
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    const isActive = btn.dataset.mode === activeMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  // Сигнальная зона с правилом приоритета
  const hasDrain = Boolean(snapshot.subagents?.drainAlert);
  const hasHandoffAlert = Boolean(snapshot.handoffAlert);
  const hasReadySession = Boolean(uiState.readyNewSession);
  const alertsZone = $('alerts-zone');
  alertsZone.classList.toggle('hidden', !hasDrain && !hasHandoffAlert && !hasReadySession);

  $('drain-alert-banner').classList.toggle('hidden', !hasDrain);
  if (hasDrain && snapshot.subagents?.drainBanner) {
    $('drain-alert-desc').textContent = snapshot.subagents.drainBanner;
  }

  // При одновременном сливе и пороге 50% — порог 50% сжимается в компактную строку 28px
  $('handoff-alert-full').classList.toggle('hidden', !hasHandoffAlert || hasDrain);
  $('handoff-alert-compact').classList.toggle('hidden', !hasHandoffAlert || !hasDrain);

  if (hasHandoffAlert) {
    const pctText = `${snapshot.context.ctxUsedPct.toFixed(1)}%`;
    $('handoff-alert-title').textContent = `Память сессии достигла порога (${pctText} / порог ${snapshot.thresholdPct}%)`;
    $('handoff-compact-text').textContent = `Порог памяти ${snapshot.thresholdPct}% (${pctText})`;
  }

  // Зелёная карточка готовности новой сессии проекта (F-18)
  const readyBanner = $('new-session-ready-banner');
  readyBanner.classList.toggle('hidden', !hasReadySession);
  if (hasReadySession) {
    const rs = uiState.readyNewSession;
    $('new-session-ready-desc').textContent = rs.fileName
      ? `Контекст из ${rs.fileName} передан в новую сессию на авточтение.`
      : 'Контекст эстафеты передан в новую сессию на авточтение.';
    const openNewBtn = $('btn-open-new-session');
    const canPostLink = Boolean(rs.conversationId) && uiState.canSendMessage && !snapshot.isViewingOtherSession;
    openNewBtn.classList.toggle('hidden', !canPostLink);
  }

  const actionsDisabled =
    !uiState.canSendMessage || Boolean(snapshot.isViewingOtherSession) || uiState.isCollectingHandoff;
  const manualBtn = $('btn-manual-handoff');
  const bannerBtn = $('btn-banner-handoff');
  const compactBtn = $('btn-compact-handoff');
  manualBtn.disabled = actionsDisabled;
  bannerBtn.disabled = actionsDisabled;
  compactBtn.disabled = actionsDisabled;
  manualBtn.textContent = uiState.isCollectingHandoff ? 'Собираю хэндофф...' : 'Сделать хэндофф сейчас';
  bannerBtn.textContent = uiState.isCollectingHandoff ? 'Собираю хэндофф...' : 'Хэндофф в новую сессию';
  compactBtn.textContent = uiState.isCollectingHandoff ? 'Сборка...' : 'Хэндофф';

  // Карточка Памяти (512k)
  const ctx = snapshot.context || { ctxLeftStr: '512k', ctxUsedStr: '0k', ctxMaxStr: '512k', ctxUsedPct: 0, isEmpty: true };
  const pct = Math.max(0, Math.min(100, Number(ctx.ctxUsedPct) || 0));
  const threshold = Number(snapshot.thresholdPct) || 80;
  let levelClass = '';
  if (pct >= 90) levelClass = 'lvl-danger';
  else if (pct >= threshold) levelClass = 'lvl-warn';

  $('ctx-pct-badge').textContent = `${pct.toFixed(1)}%`;
  $('ctx-left-big').textContent = `${ctx.ctxLeftStr} ост.`;
  $('ctx-subline').textContent = `занято ${ctx.ctxUsedStr} / ${ctx.ctxMaxStr}`;
  $('ctx-empty-note').classList.toggle('hidden', !ctx.isEmpty);

  const compCnt = Math.max(0, Number(ctx.compactionsCount) || 0);
  const compBtn = $('btn-compactions');
  const compTxt = $('ctx-compactions-text');
  if (compBtn && compTxt) {
    compBtn.classList.toggle('has-compactions', compCnt > 0);
    if (compCnt === 0) {
      compTxt.textContent = 'Сжатий памяти: 0 (без потерь)';
    } else {
      const lastC = ctx.lastCompaction;
      const dropPart = lastC?.fromStr && lastC?.toStr ? ` (${lastC.fromStr} -> ${lastC.toStr})` : '';
      compTxt.textContent = `Сжатий памяти: ${compCnt}${dropPart}`;
    }
  }

  const ringFg = $('ctx-ring-fg');
  ringFg.setAttribute('class', `ctx-ring-fg${levelClass ? ` ${levelClass}` : ''}`);
  const offset = RING_CIRCUMFERENCE * (1 - pct / 100);
  ringFg.style.strokeDashoffset = String(offset.toFixed(2));
  $('ctx-ring-text').textContent = `${Math.round(pct)}%`;

  const linearFill = $('ctx-linear-fill');
  linearFill.className = `linear-fill${levelClass ? ` ${levelClass}` : ''}`;
  linearFill.style.width = `${pct}%`;

  // Полоска Рентгена памяти
  const xray = snapshot.xray || { rulesPct: 100, userPct: 0, modelPct: 0, toolsPct: 0, isEmpty: true };
  $('xray-seg-rules').style.width = `${xray.rulesPct}%`;
  $('xray-seg-user').style.width = `${xray.userPct}%`;
  $('xray-seg-model').style.width = `${xray.modelPct}%`;
  $('xray-seg-tools').style.width = `${xray.toolsPct}%`;

  const xraySummary = `Правила ${xray.rulesPct}% (${formatShortK(xray.rulesTokens)}) · Владелец ${xray.userPct}% (${formatShortK(xray.userTokens)}) · ИИ ${xray.modelPct}% (${formatShortK(xray.modelTokens)}) · Файлы/Команды ${xray.toolsPct}% (${formatShortK(xray.toolsTokens)})`;
  $('xray-toggle').title = xraySummary;
  $('xray-lbl-rules').textContent = `Правила: ${xray.rulesPct}% (${formatShortK(xray.rulesTokens)})`;
  $('xray-lbl-user').textContent = `Владелец: ${xray.userPct}% (${formatShortK(xray.userTokens)})`;
  $('xray-lbl-model').textContent = `ИИ: ${xray.modelPct}% (${formatShortK(xray.modelTokens)})`;
  $('xray-lbl-tools').textContent = `Файлы/Команды: ${xray.toolsPct}% (${formatShortK(xray.toolsTokens)})`;
  $('xray-legend').classList.toggle('hidden', !uiState.isXrayExpanded);
  $('xray-toggle').setAttribute('aria-expanded', String(uiState.isXrayExpanded));

  // Ползунок порога: НЕ трогаем во время перетаскивания!
  if (!uiState.isDraggingSlider) {
    $('threshold-slider').value = String(threshold);
    $('threshold-value-label').textContent = `${threshold}%`;
  }

  // Лимиты 5ч / 7д
  renderQuotasCard(snapshot);

  // Затраты токенов: крупно — реальные новые токены, снизу — подставленные из кэша
  const tok = snapshot.tokens || {};
  $('tokens-burn-rate').textContent = tok.burnRatePerMin > 0 ? `Темп: ${tok.burnRateStr}` : 'Покой';
  const setTokenTile = (totalId, splitId, bucket) => {
    const totalEl = $(totalId);
    const splitEl = $(splitId);
    totalEl.textContent = bucket?.heavyStr || '0';
    splitEl.textContent = `+ ${bucket?.cacheStr || '0'} кэш`;
    if (bucket && typeof bucket.total === 'number') {
      const tip = `Новые токены (влияют на лимит): ${(bucket.heavy || 0).toLocaleString('ru-RU')} · Взято из кэша: ${(bucket.cache || 0).toLocaleString('ru-RU')} · Полный оборот всех шагов: ${bucket.total.toLocaleString('ru-RU')}`;
      totalEl.parentElement.title = tip;
    }
  };
  setTokenTile('tok-session-total', 'tok-session-split', tok.session);
  setTokenTile('tok-5h-total', 'tok-5h-split', tok.h5);
  setTokenTile('tok-7d-total', 'tok-7d-split', tok.d7);

  // План работ (update_steps)
  renderWorkPlan(snapshot);

  // Субагенты и Рой
  renderSubagents(snapshot);

  // Процессы и фоновые задачи
  renderProcesses(snapshot);

  // Щит сторожей
  const g = snapshot.guards || { modelGuardCount: 0, planGuardCount: 0 };
  const modelBadge = $('guard-model-badge');
  modelBadge.textContent = g.modelGuardCount > 0 ? `Перехвачено: ${g.modelGuardCount}` : 'Чисто (0)';
  modelBadge.classList.toggle('has-hits', g.modelGuardCount > 0);

  const planBadge = $('guard-plan-badge');
  planBadge.textContent = g.planGuardCount > 0 ? `Возвращено: ${g.planGuardCount}` : 'Чисто (0)';
  planBadge.classList.toggle('has-hits', g.planGuardCount > 0);

  // Списки хэндоффов и плагинов
  renderHandoffRelay(snapshot);
  renderPlugins(snapshot);

  // Автозапуск новой сессии после cockpit_register_handoff (защита от двойного впрыска)
  if (
    snapshot.readyToLaunchNewSession &&
    snapshot.pendingHandoff &&
    !snapshot.isViewingOtherSession &&
    uiState.canSendMessage &&
    !uiState.launchedHandoffIds.has(snapshot.pendingHandoff.id)
  ) {
    uiState.launchedHandoffIds.add(snapshot.pendingHandoff.id);
    launchNewSessionFromHandoff(snapshot.pendingHandoff);
  }
}

const sidecarBridge =
  typeof window !== 'undefined' && window.sidecar && typeof window.sidecar.fetch === 'function'
    ? window.sidecar
    : null;
let sidecarWorkspaceUris = [];

function syncSidecarTheme() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f8fafc)';
  document.documentElement.appendChild(probe);
  const c = getComputedStyle(probe).color || '';
  probe.remove();
  const nums = (c.match(/[\d.]+/g) || []).map(Number);
  if (nums.length >= 3) {
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    applyDocumentTheme(theme);
    document.documentElement.setAttribute('data-theme', theme);
  }
}

// Инициализация MCP Apps SDK строго по контракту: обработчики ДО app.connect()
const app = new App({ name: 'antigravity-ru-cockpit', version: '0.1.0' }, {});

app.ontoolinput = () => {
  renderLoadingState();
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (sc && typeof sc === 'object' && sc.context) {
    uiState.consecutiveFailures = 0;
    uiState.lastSuccessTimeStr = formatClock(Date.now());
    renderSnapshot(sc);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

async function callToolSafe(name, args = {}) {
  if (!uiState.canCallTools) return null;
  if (sidecarBridge) {
    const resp = await sidecarBridge.fetch('/api/tool', {
      method: 'POST',
      body: JSON.stringify({
        name,
        arguments: args,
        workspaceUris: sidecarWorkspaceUris,
      }),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return resp.json();
  }
  return app.callServerTool({ name, arguments: args });
}

async function sendChatText(text, meta = undefined, extraOptions = {}) {
  if (!uiState.canSendMessage) return null;
  if (sidecarBridge) {
    const target = meta?.['com.google.antigravity/message']?.target || 'active';
    if (target === 'new') {
      const resp = await sidecarBridge.fetch('/api/start-conversation', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          model: 'gemini-4-neon-high',
          sourceConversationId: uiState.hostConversationId || uiState.selectedConversationId || '',
          workspaceUris: sidecarWorkspaceUris,
          handoffPath: extraOptions.handoffPath || '',
          title: extraOptions.title || '',
        }),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return resp.json();
    }
    if (!uiState.hostConversationId) return null;
    return sidecarBridge.agent.sendMessage(text, uiState.hostConversationId);
  }
  const payload = {
    role: 'user',
    content: { type: 'text', text },
  };
  if (meta) payload._meta = meta;
  return app.sendMessage(payload);
}

function navigateToConversationIfPossible(newConvId) {
  if (!newConvId) return false;
  if (sidecarBridge?.ui && typeof sidecarBridge.ui.toggleConversation === 'function') {
    try {
      sidecarBridge.ui.toggleConversation(newConvId, { openSidePanel: true });
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function setCollectingHandoff(active) {
  uiState.isCollectingHandoff = Boolean(active);
  clearTimeout(uiState.collectingHandoffTimer);
  if (active) {
    uiState.collectingHandoffTimer = setTimeout(() => {
      uiState.isCollectingHandoff = false;
      if (uiState.lastGoodSnapshot) renderSnapshot(uiState.lastGoodSnapshot);
    }, 15_000);
  }
  if (uiState.lastGoodSnapshot) {
    renderSnapshot(uiState.lastGoodSnapshot);
  }
}

function buildHandoffRestorePrompt(handoffPath) {
  return (
    `Прочитай файл эстафеты ${handoffPath} по навыку context-restore (все 5 разделов про себя, без написания краткой справки по прошлой сессии): ` +
    'выведи одну строку-маячок (файл, папка проекта, ветка Git; предупреждение добавляй только при расхождении ветки или коммитов), ' +
    'затем перечисли только незавершённые задачи с открытыми вопросами и дай предложение старта. ' +
    'СТРОГО: не пиши краткую справку по прошлой сессии и не начинай никакую работу автоматически, остановись и дождись моего ответа.'
  );
}

async function launchNewSessionFromHandoff(pending) {
  try {
    await callToolSafe('cockpit_mark_launching_ui', { handoffId: pending.id });
    const restorePrompt = buildHandoffRestorePrompt(pending.handoffPath);
    const res = await sendChatText(
      restorePrompt,
      { 'com.google.antigravity/message': { target: 'new' } },
      { handoffPath: pending.handoffPath },
    );
    const newConvId = res?.conversationId || res?._meta?.['com.google.antigravity/message']?.conversationId || '';
    if (newConvId) {
      await callToolSafe('cockpit_mark_launching_ui', {
        handoffId: pending.id,
        launchedConversationId: newConvId,
      });
    }
    const fileName = String(pending.handoffPath || '').split(/[\\/]/).pop() || 'handoff.md';
    uiState.readyNewSession = {
      conversationId: newConvId,
      fileName,
      handoffPath: pending.handoffPath,
    };
    setCollectingHandoff(false);
    navigateToConversationIfPossible(newConvId);
  } catch {
    setCollectingHandoff(false);
    // При ошибке резервный слой SessionStart подхватит файл при открытии новой беседы
  }
}

async function fetchSnapshot(extraArgs = {}) {
  if (uiState.inFlight || !uiState.canCallTools) return;
  uiState.inFlight = true;
  try {
    const reqArgs = uiState.isSidecarAuxPane
      ? {
          conversationId: uiState.hostConversationId || '',
          hostConversationId: uiState.hostConversationId || '',
          strictHostSession: true,
          ...extraArgs,
        }
      : {
          conversationId: uiState.selectedConversationId || undefined,
          hostConversationId: uiState.hostConversationId || undefined,
          ...extraArgs,
        };
    const res = await callToolSafe('cockpit_get_snapshot', reqArgs);
    const sc = res?.structuredContent;
    if (sc && typeof sc === 'object' && sc.context) {
      uiState.consecutiveFailures = 0;
      uiState.lastSuccessTimeStr = formatClock(Date.now());
      renderSnapshot(sc);
    }
  } catch {
    uiState.consecutiveFailures += 1;
    if (uiState.consecutiveFailures >= 3) {
      renderReconnectState();
    }
  } finally {
    uiState.inFlight = false;
    scheduleNextPoll();
  }
}

function scheduleNextPoll() {
  if (uiState.pollTimer) {
    clearTimeout(uiState.pollTimer);
    uiState.pollTimer = null;
  }
  const baseMs = uiState.lastGoodSnapshot?.pollIntervalMs || 2000;
  const delayMs = document.visibilityState === 'hidden' ? 15000 : baseMs;
  uiState.pollTimer = setTimeout(() => {
    fetchSnapshot();
  }, delayMs);
}

async function tryOpenFileInAuxPane(fileUri) {
  if (!fileUri) return false;
  if (sidecarBridge?.ui?.toggleAuxPane) {
    try {
      sidecarBridge.ui.toggleAuxPane({ tabType: 'fileView', uri: fileUri });
      return true;
    } catch {
      return false;
    }
  }
  try {
    const result = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri: fileUri },
      },
      TOGGLE_AUX_PANE_RESULT_SCHEMA,
    );
    return Boolean(result && result.isError !== true);
  } catch {
    return false;
  }
}

function buildRichAgentReportHtml(sc) {
  if (!sc || !sc.found) return '';

  const modelVal = [sc.modelLabel, sc.effortLabel].filter(Boolean).join(' · ') || 'Старшая модель';
  const memPctStr = Number.isFinite(Number(sc.ctxUsedPct)) ? ` (${Number(sc.ctxUsedPct).toFixed(1)}%)` : '';
  const memVal = `ост. ${sc.ctxLeftStr || '512k'}${memPctStr}`;
  const spendVal = sc.spentTokensStr || '0';
  const stepsVal = `${Number(sc.stepsCount) || 0} шаг.${Number(sc.errorsCount) > 0 ? ` · сбоев: ${Number(sc.errorsCount)}` : ''}`;

  let html = `
    <div class="report-kpi-grid tabular">
      <div class="report-kpi-tile">
        <div class="report-kpi-label">Модель и уровень</div>
        <div class="report-kpi-val">${escapeHtml(modelVal)}</div>
      </div>
      <div class="report-kpi-tile">
        <div class="report-kpi-label">Память из 512k</div>
        <div class="report-kpi-val">${escapeHtml(memVal)}</div>
      </div>
      <div class="report-kpi-tile">
        <div class="report-kpi-label">Личный расход</div>
        <div class="report-kpi-val">${escapeHtml(spendVal)}</div>
      </div>
      <div class="report-kpi-tile">
        <div class="report-kpi-label">Ход работы</div>
        <div class="report-kpi-val">${escapeHtml(stepsVal)}</div>
      </div>
    </div>
  `;

  const posts = Array.isArray(sc.swarmPosts) ? sc.swarmPosts : [];
  if (posts.length > 0) {
    html += `<div class="report-section"><div class="report-section-title">Доклады в командном Рое</div>`;
    for (const p of posts) {
      html += `
        <div class="report-post-card">
          <div class="report-post-head">Сообщение на доске #${Number(p.seq) || 1}</div>
          <div class="report-md">${renderSafeMarkdownHtml(p.text)}</div>
        </div>
      `;
    }
    html += `</div>`;
  }

  if (sc.finalAnswer && String(sc.finalAnswer).trim()) {
    html += `
      <div class="report-section">
        <div class="report-section-title">Итоговый ответ помощника</div>
        <div class="report-md">${renderSafeMarkdownHtml(sc.finalAnswer)}</div>
      </div>
    `;
  }

  const timeline = Array.isArray(sc.cleanTimeline) ? sc.cleanTimeline : [];
  if (timeline.length > 0) {
    html += `<div class="report-section"><div class="report-section-title">Последние действия</div><div class="report-step-list tabular">`;
    for (const step of timeline) {
      const cls = step.isError ? 'report-step-row is-error' : 'report-step-row';
      const detailHtml = step.detail
        ? ` <span class="report-step-detail">· ${escapeHtml(step.detail)}</span>`
        : '';
      html += `
        <div class="${cls}">
          <span class="report-step-num">#${Number(step.stepIndex) || 0}</span>
          <span class="report-step-main"><span class="report-step-action">${escapeHtml(step.actionRu || 'Шаг')}</span>${detailHtml}</span>
        </div>
      `;
    }
    html += `</div></div>`;
  }

  if (posts.length === 0 && !sc.finalAnswer && timeline.length === 0) {
    html += `
      <div class="report-section">
        <div class="report-md"><p>Помощник только запущен и ещё готовит первый шаг.</p></div>
      </div>
    `;
  }

  return html;
}

async function handleOpenAgentReport(agentOrId, fallbackTitle) {
  const isObj = agentOrId && typeof agentOrId === 'object';
  const conversationId = isObj ? agentOrId.id : String(agentOrId || '');
  const role = isObj ? agentOrId.role || agentOrId.id : String(fallbackTitle || '');
  const agentTypeName = isObj
    ? agentOrId.agentTypeName || (agentOrId.source === 'swarm' ? 'swarm' : '')
    : '';
  const isSwarmFromCard = Boolean(isObj && (agentOrId.source === 'swarm' || agentOrId.agentTypeName === 'swarm'));

  try {
    const res = await callToolSafe('cockpit_get_agent_report', {
      conversationId,
      role: role || undefined,
      agentTypeName: agentTypeName || undefined,
      writeTempFile: false,
    });
    const sc = res?.structuredContent;

    const metaParts = [];
    if (sc?.modelLabel) metaParts.push(sc.modelLabel);
    if (sc?.effortLabel) metaParts.push(sc.effortLabel);
    if (sc?.ctxLeftStr) metaParts.push(`ост. ${sc.ctxLeftStr}`);
    if (sc?.spentTokensStr) metaParts.push(`расход ${sc.spentTokensStr}`);

    const richHtml = buildRichAgentReportHtml(sc);
    openDrawer(sc?.title || role || 'Отчёт помощника', sc?.text || 'Нет данных отчёта.', {
      meta: metaParts.join(' · '),
      conversationId,
      isSwarm: Boolean(sc?.isSwarm || isSwarmFromCard),
      richHtml,
    });
  } catch (err) {
    openDrawer('Отчёт помощника', `Не удалось загрузить отчёт: ${err?.message || String(err)}`, {
      conversationId,
      isSwarm: isSwarmFromCard,
    });
  }
}

async function handleOpenHandoffItem(item) {
  const handoffPath = typeof item === 'string' ? item : item?.path || '';
  const title = typeof item === 'string' ? 'Эстафета' : item?.title || item?.fileName || 'Эстафета';
  const fileUri = typeof item === 'object' ? item?.fileUri || '' : '';
  const hasWorkspaceBound = Boolean(uiState.lastGoodSnapshot?.hasWorkspaceBound);

  // В боковой шторке при открытом проекте сначала пробуем открыть файл в соседней вкладке (F-19)
  if (hasWorkspaceBound && fileUri) {
    const openedInPane = await tryOpenFileInAuxPane(fileUri);
    if (openedInPane) {
      return;
    }
  }

  try {
    const res = await callToolSafe('cockpit_get_handoff_text', { handoffPath });
    const sc = res?.structuredContent;
    if (hasWorkspaceBound && sc?.fileUri && sc.fileUri !== fileUri) {
      const openedInPane = await tryOpenFileInAuxPane(sc.fileUri);
      if (openedInPane) return;
    }
    openDrawer(sc?.title || title || 'Эстафета', sc?.text || 'Файл недоступен.', {
      meta: typeof item === 'object' && item?.dateStr ? item.dateStr : '',
    });
  } catch (err) {
    openDrawer('Эстафета', `Не удалось прочитать файл: ${err?.message || String(err)}`);
  }
}

async function handleStartFromHandoff(itemOrPath) {
  if (!uiState.canSendMessage || uiState.lastGoodSnapshot?.isViewingOtherSession || uiState.isStartingRelay) {
    return;
  }
  const handoffPath = typeof itemOrPath === 'string' ? itemOrPath : itemOrPath?.path || '';
  const itemTitle = typeof itemOrPath === 'object' && itemOrPath?.title ? String(itemOrPath.title) : '';
  const fileName =
    (typeof itemOrPath === 'object' && itemOrPath?.fileName) ||
    String(handoffPath).split(/[\\/]/).pop() ||
    'handoff.md';
  if (!handoffPath) return;

  uiState.isStartingRelay = true;
  if (uiState.lastGoodSnapshot) renderHandoffRelay(uiState.lastGoodSnapshot);

  const prompt = buildHandoffRestorePrompt(handoffPath);
  try {
    await callToolSafe('cockpit_mark_launching_ui', {});
    const res = await sendChatText(
      prompt,
      { 'com.google.antigravity/message': { target: 'new' } },
      { handoffPath, title: itemTitle },
    );
    const newConvId = res?.conversationId || res?._meta?.['com.google.antigravity/message']?.conversationId || '';
    if (newConvId) {
      await callToolSafe('cockpit_mark_launching_ui', { launchedConversationId: newConvId });
    }
    uiState.readyNewSession = {
      conversationId: newConvId,
      fileName,
      handoffPath,
    };
    navigateToConversationIfPossible(newConvId);
  } catch {
    await sendChatText(prompt);
  } finally {
    uiState.isStartingRelay = false;
    if (uiState.lastGoodSnapshot) renderSnapshot(uiState.lastGoodSnapshot);
  }
}

async function triggerManualHandoff() {
  if (
    !uiState.canSendMessage ||
    uiState.lastGoodSnapshot?.isViewingOtherSession ||
    uiState.isCollectingHandoff
  ) {
    return;
  }
  setCollectingHandoff(true);
  const convId =
    uiState.hostConversationId ||
    uiState.selectedConversationId ||
    uiState.lastGoodSnapshot?.conversationId ||
    '';
  try {
    if (convId && convId !== 'empty-session') {
      try {
        await callToolSafe('cockpit_request_handoff_now', { conversationId: convId });
      } catch {
        // продолжаем отправку сообщения даже при сбое предзаписи флага
      }
    }
    await sendChatText(
      'СТОП ТЕКУЩЕЙ РАБОТЫ. Немедленно останови выполнение текущей задачи (не доделывай оставшиеся шаги здесь, перенеси их в план следующих шагов), собери полный хэндофф по навыку context-save в docs/handoffs/ за 3 хода, обнови INDEX.md, вызови cockpit_register_handoff для перехода в чистую сессию и полностью останови работу в этой сессии.',
    );
  } catch {
    setCollectingHandoff(false);
  }
}

// Навешиваем обработчики элементов DOM один раз
function bindUiEvents() {
  $('xray-toggle').addEventListener('click', () => {
    uiState.isXrayExpanded = !uiState.isXrayExpanded;
    $('xray-legend').classList.toggle('hidden', !uiState.isXrayExpanded);
    $('xray-toggle').setAttribute('aria-expanded', String(uiState.isXrayExpanded));
  });

  const slider = $('threshold-slider');
  const startDrag = () => {
    uiState.isDraggingSlider = true;
  };
  slider.addEventListener('pointerdown', startDrag);
  slider.addEventListener('mousedown', startDrag);
  slider.addEventListener('touchstart', startDrag, { passive: true });
  slider.addEventListener('input', () => {
    uiState.isDraggingSlider = true;
    uiState.sliderDraftValue = Number(slider.value);
    $('threshold-value-label').textContent = `${uiState.sliderDraftValue}%`;
  });
  slider.addEventListener('change', async () => {
    const nextVal = Number(slider.value);
    uiState.sliderDraftValue = nextVal;
    uiState.isDraggingSlider = false;
    $('threshold-value-label').textContent = `${nextVal}%`;
    try {
      const res = await callToolSafe('cockpit_set_threshold', {
        thresholdPct: nextVal,
        conversationId: uiState.selectedConversationId || undefined,
      });
      if (res?.structuredContent?.context) renderSnapshot(res.structuredContent);
    } catch {
      // восстановится на следующем опросе
    }
  });
  window.addEventListener('pointerup', () => {
    if (uiState.isDraggingSlider) uiState.isDraggingSlider = false;
  });

  // Копирование пути папки проекта в буфер обмена Windows
  $('btn-copy-path').addEventListener('click', async () => {
    const targetPath = uiState.lastGoodSnapshot?.suggestedProjectPath || uiState.lastGoodSnapshot?.workspacePath;
    if (!targetPath) return;
    const btn = $('btn-copy-path');
    try {
      const res = await callToolSafe('cockpit_copy_path_to_clipboard', { targetPath });
      if (res?.structuredContent?.ok) {
        btn.textContent = 'Скопировано!';
        clearTimeout(uiState.copyFeedbackTimer);
        uiState.copyFeedbackTimer = setTimeout(() => {
          btn.textContent = 'Скопировать адрес папки';
        }, 2500);
      }
    } catch {
      btn.textContent = 'Ошибка копирования';
    }
  });

  // Выбор беседы из 10 недавних
  $('session-select').addEventListener('change', (ev) => {
    uiState.selectedConversationId = ev.target.value;
    fetchSnapshot();
  });

  $('btn-return-host').addEventListener('click', () => {
    uiState.selectedConversationId = uiState.hostConversationId || '';
    fetchSnapshot();
  });

  // Переключатель 5 режимов беседы
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.mode;
      const convId = uiState.selectedConversationId || uiState.lastGoodSnapshot?.conversationId || 'empty-session';
      try {
        const res = await callToolSafe('cockpit_set_session_mode', { conversationId: convId, mode });
        if (res?.structuredContent?.context) renderSnapshot(res.structuredContent);
      } catch {
        // ignore
      }
    });
  });

  // Кнопки хэндоффа, новой готовой сессии и откладывания (+10%)
  $('btn-manual-handoff').addEventListener('click', triggerManualHandoff);
  $('btn-banner-handoff').addEventListener('click', triggerManualHandoff);
  $('btn-compact-handoff').addEventListener('click', triggerManualHandoff);

  $('btn-open-new-session').addEventListener('click', async () => {
    const rs = uiState.readyNewSession;
    if (!rs || !rs.conversationId) return;
    if (navigateToConversationIfPossible(rs.conversationId)) {
      return;
    }
    await sendChatText(
      `Новая чистая сессия готова (${rs.fileName}): [Перейти в новую сессию проекта](conversation://${rs.conversationId})`,
    );
  });
  $('btn-dismiss-new-session').addEventListener('click', () => {
    uiState.readyNewSession = null;
    if (uiState.lastGoodSnapshot) renderSnapshot(uiState.lastGoodSnapshot);
  });

  const snoozeHandler = async () => {
    const convId = uiState.selectedConversationId || uiState.lastGoodSnapshot?.conversationId;
    if (!convId) return;
    try {
      const res = await callToolSafe('cockpit_snooze_handoff', { conversationId: convId });
      if (res?.structuredContent?.context) renderSnapshot(res.structuredContent);
    } catch {
      // ignore
    }
  };
  $('btn-banner-snooze').addEventListener('click', snoozeHandler);
  $('btn-compact-snooze').addEventListener('click', snoozeHandler);

  // Кнопка истории сжатий памяти сессии
  const compBtnEl = $('btn-compactions');
  if (compBtnEl) {
    compBtnEl.addEventListener('click', () => {
      const ctx = uiState.lastGoodSnapshot?.context || {};
      const events = Array.isArray(ctx.compactionEvents) ? ctx.compactionEvents : [];
      if (events.length === 0) {
        openDrawer(
          'Сжатий памяти: 0 (память целая)',
          'В этой беседе контекст ещё ни разу не сжимался, вся исходная переписка и детали на месте.\n\nПодсказка: встроенное автосжатие Antigravity срабатывает около 512k токенов, поэтому рабочий потолок памяти сессии равен 512k, а порог хэндоффа по умолчанию стоит на 70% (около 358k токенов).',
        );
        return;
      }
      const lines = events.map((ev, idx) => {
        const ts = ev.createdAtMs ? formatClock(ev.createdAtMs) : '--:--:--';
        return `${idx + 1}. [${ts}] Шаг #${ev.stepIndex}: сжато с ${ev.fromStr} до ${ev.toStr}`;
      });
      lines.push(
        '',
        'При каждом сжатии ранняя переписка сворачивается платформой в краткую сводку. Чтобы переносить работу без потери деталей до автосжатия на 512k, рекомендуем держать порог хэндоффа на 70% (около 358k токенов).',
      );
      openDrawer(`Сжатий памяти в этой сессии: ${events.length}`, lines.join('\n'));
    });
  }

  // Плашки сторожей: раскрытие журнала срабатываний во встроенном drawer
  $('btn-guard-model').addEventListener('click', () => {
    const g = uiState.lastGoodSnapshot?.guards || {};
    const events = Array.isArray(g.modelGuardEvents) ? g.modelGuardEvents : [];
    if (events.length === 0) {
      openDrawer(
        'Сторож моделей — Чисто (0)',
        'Перехватов младших моделей уровня Haiku/Flash в этой сессии не зафиксировано.\n\nСторож активен на всех 3 каналах: invoke_subagent (исключение только browser), swarm (add/model) и run_workflow.',
      );
      return;
    }
    const lines = events.map((ev, i) => {
      const ts = ev.ts ? formatClock(Date.parse(ev.ts)) : '--:--:--';
      return `${i + 1}. [${ts}] ${ev.tool || 'tool'} (${ev.role || 'helper'}): ${ev.originalModel} -> ${ev.replacedWith}`;
    });
    openDrawer(`Сторож моделей — перехвачено: ${events.length}`, lines.join('\n'));
  });

  $('btn-guard-plan').addEventListener('click', () => {
    const g = uiState.lastGoodSnapshot?.guards || {};
    const events = Array.isArray(g.planGuardEvents) ? g.planGuardEvents : [];
    if (events.length === 0) {
      openDrawer(
        'Сторож плана — Чисто (0)',
        'Автовозвратов после попутных вопросов с незакрытым планом update_steps в этой сессии не зафиксировано.',
      );
      return;
    }
    const lines = events.map((ev, i) => {
      const ts = ev.ts ? formatClock(Date.parse(ev.ts)) : '--:--:--';
      return `${i + 1}. [${ts}] Автовозврат на шаге владельца #${ev.userStepIdx} (незакрытых шагов: ${ev.openStepsCount})`;
    });
    openDrawer(`Сторож плана — возвращено: ${events.length}`, lines.join('\n'));
  });

  // Раскрываемые секции
  const toggleProcBtn = $('toggle-processes');
  if (toggleProcBtn) {
    toggleProcBtn.addEventListener('click', () => {
      uiState.processesUserToggled = true;
      uiState.isProcessesOpen = !uiState.isProcessesOpen;
      if (uiState.lastGoodSnapshot) renderProcesses(uiState.lastGoodSnapshot);
    });
  }

  $('toggle-relay').addEventListener('click', () => {
    uiState.isRelayOpen = !uiState.isRelayOpen;
    if (uiState.lastGoodSnapshot) renderHandoffRelay(uiState.lastGoodSnapshot);
  });

  $('toggle-plugins').addEventListener('click', () => {
    uiState.isPluginsOpen = !uiState.isPluginsOpen;
    if (uiState.lastGoodSnapshot) renderPlugins(uiState.lastGoodSnapshot);
  });

  const workplanToggle = $('toggle-workplan');
  if (workplanToggle) {
    workplanToggle.addEventListener('click', () => {
      uiState.workPlanUserToggled = true;
      uiState.isWorkPlanOpen = !uiState.isWorkPlanOpen;
      if (uiState.lastGoodSnapshot) renderWorkPlan(uiState.lastGoodSnapshot);
    });
  }

  const subagentsToggle = $('toggle-subagents');
  if (subagentsToggle) {
    subagentsToggle.addEventListener('click', () => {
      uiState.subagentsUserToggled = true;
      uiState.isSubagentsOpen = !uiState.isSubagentsOpen;
      if (uiState.lastGoodSnapshot) renderSubagents(uiState.lastGoodSnapshot);
    });
  }

  // Кнопки быстрого перехода в Рой и Drawer
  const swarmHeaderBtn = $('btn-open-swarm-board');
  if (swarmHeaderBtn) {
    swarmHeaderBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openSwarmBoard();
    });
  }

  window.addEventListener('message', (ev) => {
    const msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'agy-ru:open-sidecar-result' && msg.sidecarId === 'swarm/swarm_board') {
      if (msg.ok) {
        showSwarmJumpHint('');
      } else {
        showSwarmJumpHint(
          'Не удалось переключиться автоматически: нажмите «+» в правом верхнем углу шторки, откройте «Расширения» и выберите «Рой».',
        );
      }
    }
  });

  $('btn-drawer-open-swarm').addEventListener('click', () => {
    closeDrawer();
    openSwarmBoard();
  });
  $('btn-drawer-open-chat').addEventListener('click', () => {
    const info = uiState.drawerAgentLink;
    if (!info || !info.conversationId) return;
    navigateToConversationIfPossible(info.conversationId);
  });
  $('btn-drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', (ev) => {
    if (ev.target === $('drawer-backdrop')) closeDrawer();
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') closeDrawer();
  });

  // Смена видимости вкладки (2с <-> 15с)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      fetchSnapshot();
    } else {
      scheduleNextPoll();
    }
  });
}

async function bootstrap() {
  bindUiEvents();
  renderLoadingState();

  if (sidecarBridge) {
    uiState.isSidecarAuxPane = true;
    uiState.hostConversationId = String(sidecarBridge.conversationId || '').trim();
    uiState.selectedConversationId = uiState.hostConversationId;
    uiState.canCallTools = true;
    uiState.canSendMessage = true;
    syncSidecarTheme();
    if (typeof MutationObserver === 'function' && document.documentElement) {
      new MutationObserver(() => syncSidecarTheme()).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['style'],
      });
    }
    if (typeof sidecarBridge.onWorkspaceChange === 'function') {
      sidecarBridge.onWorkspaceChange((uris) => {
        sidecarWorkspaceUris = Array.isArray(uris) ? uris : [];
        fetchSnapshot();
      });
    }
    await fetchSnapshot();
    return;
  }

  try {
    await app.connect();
    const ctx = app.getHostContext();
    applyThemeContext(ctx);
    const caps = app.getHostCapabilities();
    uiState.canSendMessage = Boolean(caps?.message);
    uiState.canCallTools = caps?.serverTools !== false;
  } catch {
    uiState.canCallTools = false;
    renderReconnectState();
    return;
  }

  if (!uiState.lastGoodSnapshot) {
    await fetchSnapshot();
  } else {
    scheduleNextPoll();
  }
}

bootstrap();
