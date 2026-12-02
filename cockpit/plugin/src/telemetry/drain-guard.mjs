import path from 'node:path';
import { readJsonlEventsSafe } from '../state/atomic-json.mjs';
import { formatTokensCompact } from './context.mjs';

export const EARLY_ALERT_ERRORS = 3;
export const HARD_STOP_ERRORS = 5;

export const EARLY_WINDOW_SIZE = 10;
export const EARLY_WINDOW_ERRORS = 4;

export const HARD_WINDOW_SIZE = 12;
export const HARD_WINDOW_ERRORS = 6;

export const REPEAT_WINDOW_SIZE = 15;
export const EARLY_REPEAT_ERRORS = 3;
export const HARD_REPEAT_ERRORS = 4;

export const BURN_RATE_ALERT_PER_MIN = 50_000;
export const BURN_WINDOW_MS = 180_000;

const SENDER_UUID_RE = /sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const ROLE_PATTERNS = [
  /recorded on the board as #\d+ for @([a-z0-9][a-z0-9_-]{0,31})/i,
  /\bYou are ([a-z0-9][a-z0-9_-]{0,31}),\s+one agent in a swarm/i,
  /\bRole:\s*([^\n\r]{2,64})/i,
];

function extractStepHeavyTokens(step) {
  const usage = step.usage || step.token_usage || step.tokenUsage || {};
  const input =
    Number(step.input_tokens ?? step.inputTokens ?? usage.input_tokens ?? usage.inputTokens ?? 0) || 0;
  const output =
    Number(step.output_tokens ?? step.outputTokens ?? usage.output_tokens ?? usage.outputTokens ?? 0) || 0;
  return Math.max(0, input + output);
}

function parseStepTimeMs(step) {
  if (typeof step.createdAtMs === 'number' && Number.isFinite(step.createdAtMs)) {
    return step.createdAtMs;
  }
  const raw = step.created_at || step.createdAt;
  if (typeof raw === 'string' && raw.trim()) {
    const ts = Date.parse(raw);
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

/**
 * Очищает сырой текст ошибки от временных меток выполнения, оставляя читаемую суть сбоя.
 */
export function cleanErrorPreview(rawErrorText, maxLen = 220) {
  const raw = String(rawErrorText || '')
    .replace(/^(?:Created At|Completed At):\s*[^\r\n]+$/gim, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';
  return raw.length > maxLen ? `${raw.slice(0, maxLen - 1).trimEnd()}…` : raw;
}

/**
 * Строит нормализованную сигнатуру ошибки («одинаковая по смыслу ошибка»),
 * убирая плавающие номера строк, даты, шестнадцатеричные адреса и числа.
 */
export function normalizeErrorSignature(rawErrorText) {
  const cleaned = cleanErrorPreview(rawErrorText, 300).toLowerCase();
  if (!cleaned) return 'generic_error';
  const normalized = cleaned
    .replace(/\b0x[0-9a-f]+\b/gi, '0x#')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/:\d+(?::\d+)?/g, ':#')
    .replace(/\b\d+\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.slice(0, 120) || 'generic_error';
}

function formatToolActionBrief(name, args) {
  const toolName = String(name || '').trim();
  if (!toolName) return '';
  const a = args && typeof args === 'object' ? args : {};
  const target =
    a.toolSummary ||
    a.Path ||
    a.path ||
    a.CommandLine ||
    a.query ||
    a.Role ||
    a.name ||
    '';
  const cleanTarget = String(target || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  return cleanTarget ? `${toolName} (${cleanTarget})` : toolName;
}

function computeSlidingStats(outcomes) {
  const list = Array.isArray(outcomes) ? outcomes : [];
  const last10 = list.slice(-EARLY_WINDOW_SIZE);
  const last12 = list.slice(-HARD_WINDOW_SIZE);
  const last15 = list.slice(-REPEAT_WINDOW_SIZE);

  const windowErrors10 = last10.filter((o) => o.isError).length;
  const windowErrors12 = last12.filter((o) => o.isError).length;

  const sigCounts = new Map();
  let maxRepeatedError15 = 0;
  for (const o of last15) {
    if (!o.isError) continue;
    const sig = o.sig || 'generic_error';
    const next = (sigCounts.get(sig) || 0) + 1;
    sigCounts.set(sig, next);
    if (next > maxRepeatedError15) {
      maxRepeatedError15 = next;
    }
  }

  let lastErrorSample = '';
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].isError && list[i].preview) {
      lastErrorSample = list[i].preview;
      break;
    }
  }

  return {
    outcomesCount: list.length,
    windowErrors10,
    windowErrors12,
    maxRepeatedError15,
    lastErrorSample,
  };
}

function extractMetaFromSystemTexts(sysTexts) {
  let parentId = '';
  let declaredRole = '';
  for (const msg of sysTexts || []) {
    if (typeof msg !== 'string' || !msg) continue;
    if (!parentId) {
      const sm = msg.match(SENDER_UUID_RE);
      if (sm && sm[1]) parentId = sm[1].toLowerCase();
    }
    if (!declaredRole) {
      for (const re of ROLE_PATTERNS) {
        const rm = msg.match(re);
        if (rm && rm[1]) {
          declaredRole = rm[1].trim();
          break;
        }
      }
    }
  }
  return { parentId, declaredRole };
}

/**
 * Анализирует SessionCacheEntry или массив сырых шагов журнала по Варианту А:
 * - Ранняя тревога: 3 ошибки подряд, ИЛИ 4 ошибки из последних 10 действий, ИЛИ 3 одинаковые ошибки из 15, ИЛИ темп >= 50k/мин;
 * - Стоп-кран фонового помощника: 5 ошибок подряд, ИЛИ 6 ошибок из последних 12 действий, ИЛИ 4 одинаковые ошибки из последних 15 действий;
 * - Извлекает parentId, роль, причину остановки, последнюю ошибку и последнее действие для уведомления главного агента.
 */
export function analyzeDrainRisk(entryOrSteps, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const cutoff3m = nowMs - BURN_WINDOW_MS;

  let consecutiveToolErrors = 0;
  let heavyTokensLast3Min = 0;
  let hasExplicitUserInput = false;
  let totalSteps = 0;
  let outcomes = [];
  let sysMessages = [];
  let lastToolAction = '';

  if (Array.isArray(entryOrSteps)) {
    totalSteps = entryOrSteps.length;
    for (const item of entryOrSteps) {
      const step = item && typeof item === 'object' && item.step ? item.step : item;
      if (!step || typeof step !== 'object') continue;

      const type = String(step.type || '').toUpperCase();
      const source = String(step.source || '').toUpperCase();
      const status = String(step.status || '').toUpperCase();
      const contentStr = typeof step.content === 'string' ? step.content : '';

      if (source === 'USER_EXPLICIT' && type === 'USER_INPUT') {
        hasExplicitUserInput = true;
      }

      if (
        (type === 'SYSTEM_MESSAGE' || source === 'SYSTEM' || contentStr.includes('<SYSTEM_MESSAGE>')) &&
        sysMessages.length < 4 &&
        contentStr
      ) {
        sysMessages.push(contentStr.slice(0, 2000));
      }

      if (type === 'PLANNER_RESPONSE') {
        const ts = parseStepTimeMs(step);
        if (ts >= cutoff3m && ts <= nowMs + 60_000) {
          heavyTokensLast3Min += extractStepHeavyTokens(step);
        }
        if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
          const lastTc = step.tool_calls[step.tool_calls.length - 1];
          const tcName = lastTc?.name || lastTc?.tool_name || '';
          let tcArgs = lastTc?.args ?? lastTc?.arguments ?? {};
          if (typeof tcArgs === 'string') {
            try {
              tcArgs = JSON.parse(tcArgs);
            } catch {
              tcArgs = {};
            }
          }
          const formatted = formatToolActionBrief(tcName, tcArgs);
          if (formatted) lastToolAction = formatted;
        }
      } else if (
        (type === 'GENERIC' || type === 'TOOL_RESULT' || type.includes('TOOL')) &&
        type !== 'SYSTEM_MESSAGE'
      ) {
        const hasErr = status === 'ERROR' || Boolean(step.error);
        const rawErrText = String(step.error || (hasErr ? contentStr : '') || '');
        if (hasErr) {
          consecutiveToolErrors += 1;
        } else if (status === 'DONE' || status === 'SUCCESS' || status === 'OK' || !status) {
          consecutiveToolErrors = 0;
        }
        outcomes.push({
          isError: hasErr,
          sig: hasErr ? normalizeErrorSignature(rawErrText) : '',
          preview: hasErr ? cleanErrorPreview(rawErrText) : '',
        });
        if (outcomes.length > REPEAT_WINDOW_SIZE) {
          outcomes.shift();
        }
      }
    }
  } else if (entryOrSteps && typeof entryOrSteps === 'object') {
    totalSteps = Number(entryOrSteps.totalStepsCount) || 0;
    hasExplicitUserInput = Boolean(entryOrSteps.hasExplicitUserInput);
    consecutiveToolErrors = Number(entryOrSteps.consecutiveToolErrors) || 0;
    outcomes = Array.isArray(entryOrSteps.recentToolOutcomes) ? entryOrSteps.recentToolOutcomes : [];
    sysMessages = Array.isArray(entryOrSteps.initialSystemMessages) ? entryOrSteps.initialSystemMessages : [];

    const invs = Array.isArray(entryOrSteps.toolCallInvocations) ? entryOrSteps.toolCallInvocations : [];
    if (invs.length > 0) {
      const lastInv = invs[invs.length - 1];
      lastToolAction = formatToolActionBrief(lastInv?.name, lastInv?.args);
    }

    const steps = Array.isArray(entryOrSteps.plannerSteps) ? entryOrSteps.plannerSteps : [];
    for (const s of steps) {
      const ts = Number(s.createdAtMs) || 0;
      if (ts >= cutoff3m && ts <= nowMs + 60_000) {
        heavyTokensLast3Min += (Number(s.inputTokens) || 0) + (Number(s.outputTokens) || 0);
      }
    }
  }

  const { parentId, declaredRole } = extractMetaFromSystemTexts(sysMessages);
  const role = String(options.role || declaredRole || entryOrSteps?.title || 'Фоновый помощник').trim();
  const sliding = computeSlidingStats(outcomes);

  const burnRatePerMin = Math.round(heavyTokensLast3Min / 3);
  const isBackgroundSubagent =
    options.forceBackground === true || (totalSteps > 0 && !hasExplicitUserInput);

  const earlyByConsecutive = consecutiveToolErrors >= EARLY_ALERT_ERRORS;
  const earlyByWindow = sliding.windowErrors10 >= EARLY_WINDOW_ERRORS;
  const earlyByRepeat = sliding.maxRepeatedError15 >= EARLY_REPEAT_ERRORS;

  const stopByConsecutive = consecutiveToolErrors >= HARD_STOP_ERRORS;
  const stopByWindow = sliding.windowErrors12 >= HARD_WINDOW_ERRORS;
  const stopByRepeat = sliding.maxRepeatedError15 >= HARD_REPEAT_ERRORS;

  const drainByErrors =
    earlyByConsecutive || earlyByWindow || earlyByRepeat || stopByConsecutive || stopByWindow || stopByRepeat;
  const drainByBurnRate = burnRatePerMin >= BURN_RATE_ALERT_PER_MIN;
  const drainAlert = drainByErrors || drainByBurnRate;
  const shouldTerminateBackground =
    isBackgroundSubagent && (stopByConsecutive || stopByWindow || stopByRepeat);

  let stopTrigger = '';
  let stopReasonRu = '';
  if (stopByConsecutive) {
    stopTrigger = 'consecutive_5';
    stopReasonRu = `после ${consecutiveToolErrors} ошибок подряд`;
  } else if (stopByWindow) {
    stopTrigger = 'window_6_of_12';
    stopReasonRu = `после ${sliding.windowErrors12} ошибок за последние ${Math.min(HARD_WINDOW_SIZE, sliding.outcomesCount)} действий`;
  } else if (stopByRepeat) {
    stopTrigger = 'repeated_4_of_15';
    stopReasonRu = `после ${sliding.maxRepeatedError15} повторов одной и той же ошибки за последние ${Math.min(REPEAT_WINDOW_SIZE, sliding.outcomesCount)} действий`;
  }

  let errorDetailRu = '';
  if (earlyByConsecutive || stopByConsecutive) {
    errorDetailRu = `${consecutiveToolErrors} ошибки подряд`;
  } else if (earlyByWindow || stopByWindow) {
    errorDetailRu = `${sliding.windowErrors12 || sliding.windowErrors10} ошибок в окне последних шагов`;
  } else if (earlyByRepeat || stopByRepeat) {
    errorDetailRu = `${sliding.maxRepeatedError15} повтора одной ошибки`;
  }

  let bannerText = '';
  if (drainByErrors && drainByBurnRate) {
    bannerText = `Помощник «${role}»: ${errorDetailRu} и темп ${formatTokensCompact(burnRatePerMin)}/мин (выше 50k/мин).`;
  } else if (drainByErrors) {
    bannerText = `Помощник «${role}»: ${errorDetailRu} (темп ${formatTokensCompact(burnRatePerMin)}/мин).`;
  } else if (drainByBurnRate) {
    bannerText = `Помощник «${role}» сжигает ${formatTokensCompact(burnRatePerMin)} ток/мин (выше порога 50k/мин).`;
  }

  return {
    role,
    parentId,
    consecutiveToolErrors,
    windowErrors10: sliding.windowErrors10,
    windowErrors12: sliding.windowErrors12,
    maxRepeatedError15: sliding.maxRepeatedError15,
    lastErrorSample: sliding.lastErrorSample,
    lastToolAction,
    heavyTokensLast3Min,
    burnRatePerMin,
    isBackgroundSubagent,
    drainByErrors,
    drainByBurnRate,
    drainAlert,
    shouldTerminateBackground,
    stopTrigger,
    stopReasonRu,
    bannerText,
  };
}

/**
 * Читает счётчики и последние события журналов всех трёх сторожей из PLUGIN_DATA.
 */
export function readGuardSummary(dataDir, conversationId = null, maxEvents = 25) {
  const modelAll = readJsonlEventsSafe(path.join(dataDir, 'guard_events.jsonl'), conversationId);
  const planAll = readJsonlEventsSafe(path.join(dataDir, 'plan_guard_events.jsonl'), conversationId);
  const drainAll = readJsonlEventsSafe(path.join(dataDir, 'drain_guard_events.jsonl'), conversationId);

  return {
    modelGuardCount: modelAll.length,
    planGuardCount: planAll.length,
    drainGuardCount: drainAll.length,
    modelGuardEvents: modelAll.slice(-maxEvents).reverse(),
    planGuardEvents: planAll.slice(-maxEvents).reverse(),
    drainGuardEvents: drainAll.slice(-maxEvents).reverse(),
  };
}
