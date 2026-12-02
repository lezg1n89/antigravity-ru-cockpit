import fs from 'node:fs';
import { formatTokensCompact } from './context.mjs';
import { resolveTranscriptPath, TranscriptReader } from './reader.mjs';

export const FIVE_HOURS_MS = 5 * 3600 * 1000;
export const SEVEN_DAYS_MS = 168 * 3600 * 1000;
export const BURN_WINDOW_MS = 180_000;

function makeBucket(heavy, cache) {
  const safeHeavy = Math.max(0, Math.round(heavy));
  const safeCache = Math.max(0, Math.round(cache));
  const total = safeHeavy + safeCache;
  return {
    total,
    heavy: safeHeavy,
    cache: safeCache,
    totalStr: formatTokensCompact(total),
    heavyStr: formatTokensCompact(safeHeavy),
    cacheStr: formatTokensCompact(safeCache),
  };
}

/**
 * Вычисляет фактический расход токенов в трёх разрезах (F-05):
 * 1) session — текущая корневая сессия вместе со всеми её потомками (descendantIds);
 * 2) h5 — скользящие 5 часов по всем сессиям в brainDir;
 * 3) d7 — скользящие 7 дней (168 часов) по всем сессиям в brainDir.
 * Папки brain/, чей transcript.jsonl старше 7 суток и не входит в дерево текущей сессии,
 * пропускаются целиком по stat.mtimeMs без открытия файла.
 */
export function calculateTokenAggregates({
  brainDir,
  conversationId = '',
  descendantIds = [],
  sessionEntry = null,
  reader = new TranscriptReader(),
  nowMs = Date.now(),
} = {}) {
  const cutoff5h = nowMs - FIVE_HOURS_MS;
  const cutoff7d = nowMs - SEVEN_DAYS_MS;
  const cutoff3m = nowMs - BURN_WINDOW_MS;

  const sessionSet = new Set();
  if (conversationId && conversationId !== 'empty-session') {
    sessionSet.add(conversationId);
  }
  if (Array.isArray(descendantIds)) {
    for (const id of descendantIds) {
      if (typeof id === 'string' && id.trim()) {
        sessionSet.add(id.trim());
      }
    }
  }

  let sessionHeavy = 0;
  let sessionCache = 0;
  let h5Heavy = 0;
  let h5Cache = 0;
  let d7Heavy = 0;
  let d7Cache = 0;
  let heavyLast3Min = 0;

  let scannedSessionsCount = 0;
  let skippedOldSessionsCount = 0;
  const processedIds = new Set();

  function accumulateEntry(id, entry) {
    if (!entry || processedIds.has(id)) return;
    processedIds.add(id);
    scannedSessionsCount += 1;

    const inSessionTree = sessionSet.has(id);
    const steps = Array.isArray(entry.plannerSteps) ? entry.plannerSteps : [];

    for (const step of steps) {
      const heavy = (Number(step.inputTokens) || 0) + (Number(step.outputTokens) || 0);
      const cache = Number(step.cacheReadTokens) || 0;
      const ts = Number(step.createdAtMs) || 0;

      if (inSessionTree) {
        sessionHeavy += heavy;
        sessionCache += cache;
        if (ts >= cutoff3m && ts <= nowMs + 60_000) {
          heavyLast3Min += heavy;
        }
      }

      if (ts >= cutoff7d) {
        d7Heavy += heavy;
        d7Cache += cache;
        if (ts >= cutoff5h) {
          h5Heavy += heavy;
          h5Cache += cache;
        }
      }
    }
  }

  // Сканируем каталог brainDir с пропуском старых папок (> 7 дней и не в дереве текущей сессии)
  if (brainDir && fs.existsSync(brainDir)) {
    let dirents = [];
    try {
      dirents = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      dirents = [];
    }

    for (const d of dirents) {
      if (!d.isDirectory()) continue;
      const id = d.name;
      const tPath = resolveTranscriptPath(brainDir, id);
      if (!tPath) continue;

      let stat;
      try {
        stat = fs.statSync(tPath);
      } catch {
        continue;
      }

      if (stat.mtimeMs < cutoff7d && !sessionSet.has(id)) {
        skippedOldSessionsCount += 1;
        continue;
      }

      const entry = reader.readIncremental(brainDir, id, tPath);
      accumulateEntry(id, entry);
    }
  }

  // Гарантируем учёт переданного sessionEntry, если его не оказалось при обходе
  if (sessionEntry && conversationId && !processedIds.has(conversationId)) {
    accumulateEntry(conversationId, sessionEntry);
  }

  const burnRatePerMin = Math.round(heavyLast3Min / 3);

  return {
    session: makeBucket(sessionHeavy, sessionCache),
    h5: makeBucket(h5Heavy, h5Cache),
    d7: makeBucket(d7Heavy, d7Cache),
    burnRatePerMin,
    burnRateStr: burnRatePerMin > 0 ? `${formatTokensCompact(burnRatePerMin)}/мин` : 'Покой',
    isPartialAggregate: false,
    scannedSessionsCount,
    skippedOldSessionsCount,
  };
}
