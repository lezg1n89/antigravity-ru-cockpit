import {
  calculateContextMetrics,
  DEFAULT_CTX_MAX,
  formatTokensCompact,
} from '../telemetry/context.mjs';
import { analyzeDrainRisk } from '../telemetry/drain-guard.mjs';

export const BURN_RATE_ALERT_THRESHOLD_PER_MIN = 50_000;
export const CONSECUTIVE_ERRORS_ALERT_THRESHOLD = 3;

/**
 * Вычисляет личные метрики памяти (из рабочего потолка 512 000 токенов), расход и темп сжигания помощника (F-09).
 * Переиспользует calculateContextMetrics из telemetry/context.mjs без дублирования формул.
 */
export function calculateSubagentMetrics(sessionEntry, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const ctxMax = Number(options.ctxMax) > 0 ? Number(options.ctxMax) : DEFAULT_CTX_MAX;
  const role = String(options.role || sessionEntry?.title || 'Помощник');

  const ctx = calculateContextMetrics(sessionEntry, ctxMax);
  const steps = Array.isArray(sessionEntry?.plannerSteps) ? sessionEntry.plannerSteps : [];

  let heavyTokens = 0;
  let cacheTokens = 0;
  let heavyLast3Min = 0;
  const cutoff3Min = nowMs - 180_000;

  for (const s of steps) {
    const stepHeavy = (Number(s.inputTokens) || 0) + (Number(s.outputTokens) || 0);
    const stepCache = Number(s.cacheReadTokens) || 0;
    heavyTokens += stepHeavy;
    cacheTokens += stepCache;
    if ((Number(s.createdAtMs) || 0) >= cutoff3Min) {
      heavyLast3Min += stepHeavy;
    }
  }

  const spentTokens = heavyTokens + cacheTokens;
  const spentTokensStr = formatTokensCompact(spentTokens);
  const burnRatePerMin = Math.round(heavyLast3Min / 3);
  const burnRateStr = burnRatePerMin > 0 ? `${formatTokensCompact(burnRatePerMin)}/м` : '';

  const consecutiveToolErrors = Number(sessionEntry?.consecutiveToolErrors) || 0;
  const drainCheck = analyzeDrainRisk(sessionEntry, { nowMs, role, forceBackground: true });
  const drainByErrors = drainCheck.drainByErrors;
  const drainByBurnRate = burnRatePerMin >= BURN_RATE_ALERT_THRESHOLD_PER_MIN;
  const drainAlert = drainByErrors || drainByBurnRate;

  let drainReason = '';
  if (drainCheck.bannerText) {
    drainReason = drainCheck.bannerText;
  } else if (drainByBurnRate) {
    drainReason = `Помощник «${role}» сжигает ${formatTokensCompact(burnRatePerMin)} ток/мин (выше порога 50k/мин).`;
  }

  let memoryLevel = 'ok';
  if (ctx.ctxUsedPct >= 90) {
    memoryLevel = 'danger';
  } else if (ctx.ctxUsedPct >= 80) {
    memoryLevel = 'warn';
  }

  return {
    ctxUsed: ctx.ctxUsed,
    ctxLeft: ctx.ctxLeft,
    ctxMax: ctx.ctxMax,
    ctxUsedPct: ctx.ctxUsedPct,
    ctxLeftStr: ctx.ctxLeftStr,
    ctxUsedStr: ctx.ctxUsedStr,
    ctxMaxStr: ctx.ctxMaxStr,
    isEmpty: ctx.isEmpty,
    model: ctx.model,
    compactionsCount: ctx.compactionsCount || 0,
    lastCompaction: ctx.lastCompaction || null,
    memoryLevel,
    heavyTokens,
    heavyTokensStr: formatTokensCompact(heavyTokens),
    cacheTokens,
    cacheTokensStr: formatTokensCompact(cacheTokens),
    spentTokens,
    spentTokensStr,
    heavyLast3Min,
    burnRatePerMin,
    burnRateStr,
    consecutiveToolErrors,
    drainByErrors,
    drainByBurnRate,
    drainAlert,
    drainReason,
  };
}

/**
 * Форматирует строку расхода помощника для карточки (по docs/ft/02):
 * "расход 158k (8k/м)" для активного или "расход 120k (Готов)" для завершившего.
 */
export function formatSubagentSpendLabel(metrics, status) {
  const spent = metrics?.spentTokensStr || '0';
  if (status === 'done') {
    return `расход ${spent} (Готов)`;
  }
  if (metrics?.burnRatePerMin > 0) {
    return `расход ${spent} (${metrics.burnRateStr})`;
  }
  return `расход ${spent}`;
}
