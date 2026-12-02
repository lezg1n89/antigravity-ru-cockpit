/**
 * Конечный автомат 4 статусов помощников (F-07), сводные счётчики и сортировка карточек.
 *
 * Строгий порядок приоритета вычисления статуса (tz/02):
 * 1. error   (Ошибка / Зациклился)
 * 2. done    (Завершил)
 * 3. running (В работе)
 * 4. waiting (Ждёт)
 *
 * Порядок показа карточек (ft/02):
 * error -> running -> waiting -> done
 */

export const RUNNING_ACTIVITY_WINDOW_MS = 45_000;
export const STUCK_TURN_MS = 10 * 60 * 1000;

export const STATUS_META = {
  error: {
    code: 'error',
    label: 'Ошибка / Зациклился',
    shortLabel: 'сбой',
    priority: 0,
  },
  running: {
    code: 'running',
    label: 'В работе',
    shortLabel: 'раб',
    priority: 1,
  },
  waiting: {
    code: 'waiting',
    label: 'Ждёт',
    shortLabel: 'ждёт',
    priority: 2,
  },
  done: {
    code: 'done',
    label: 'Завершил',
    shortLabel: 'готов',
    priority: 3,
  },
};

export const STATUS_ORDER = ['error', 'running', 'waiting', 'done'];

function formatElapsedShortRu(elapsedMs) {
  const sec = Math.max(0, Math.floor((Number(elapsedMs) || 0) / 1000));
  if (sec < 5) return '';
  if (sec < 60) return `${sec} с`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  return remSec > 0 ? `${mins} мин ${remSec} с` : `${mins} мин`;
}

/**
 * Вычисляет статус конкретного узла дерева помощников в строгом порядке приоритета tz/02.
 */
export function computeSubagentStatus(node, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const entry = node?.entry || options.entry || null;
  const metrics = options.metrics || null;
  const drainGuardResult = options.drainGuardResult || null;

  const killedSwarmSet =
    options.killedSwarmNames instanceof Set
      ? options.killedSwarmNames
      : new Set(
          Array.isArray(options.killedSwarmNames)
            ? options.killedSwarmNames.map((n) => String(n || '').trim().toLowerCase())
            : [],
        );

  const lastStatus = String(entry?.lastStatus || '').toUpperCase();
  const consecutiveToolErrors =
    Number(metrics?.consecutiveToolErrors ?? entry?.consecutiveToolErrors ?? 0) || 0;
  const burnRateExceeded = Boolean(metrics?.drainByBurnRate || drainGuardResult?.burnRateExceeded);
  const drainAlert = Boolean(
    drainGuardResult?.drainAlert || metrics?.drainAlert || consecutiveToolErrors >= 3 || burnRateExceeded,
  );

  // 1. Высший приоритет: error (Ошибка / Зациклился)
  if (lastStatus === 'ERROR' || consecutiveToolErrors >= 3 || burnRateExceeded || drainAlert) {
    return {
      status: 'error',
      ...STATUS_META.error,
      phase: 'error',
      activityHint: 'Повторяет сбои или превысил темп расхода',
      drainAlert: true,
    };
  }

  // 2. Приоритет 2: done (Завершил)
  // По docs/tz/02-subagents-parser.md п. 2.2:
  // - для участника Роя (source === 'swarm') статус done ставится ТОЛЬКО если его имя в killedSwarmNames;
  // - для одиночного субагента (invoke_subagent) — по входящему сигналу завершения от sender=<subId>;
  // - для run_workflow — по завершению шага конвейера (без ожидающих tool_calls).
  const swarmNameLower = String(node?.swarmName || node?.role || '').trim().toLowerCase();
  const isSwarmNode = node?.source === 'swarm';
  const isKilledSwarm =
    Boolean(node?.isKilled) ||
    (isSwarmNode && Boolean(swarmNameLower) && killedSwarmSet.has(swarmNameLower));

  const hasParentDoneSignal = !isSwarmNode && Boolean(node?.hasParentDoneSignal);

  const toolCallsCount = Number(entry?.lastPlannerToolCallsCount) || 0;
  const toolResponsesCount = Number(entry?.toolResponsesSinceLastPlanner) || 0;
  const hasPendingToolCalls = toolCallsCount > toolResponsesCount;

  const isWorkflowDone =
    node?.source === 'run_workflow' &&
    Boolean(node?.workflowCompleted) &&
    !hasPendingToolCalls &&
    lastStatus !== 'RUNNING' &&
    lastStatus !== 'IN_PROGRESS';

  if (isKilledSwarm || hasParentDoneSignal || isWorkflowDone) {
    return {
      status: 'done',
      ...STATUS_META.done,
      phase: 'done',
      activityHint: 'Задача завершена',
      drainAlert: false,
    };
  }

  // 3. Приоритет 3: running (В работе: выполняет инструмент или размышляет посреди хода)
  const lastMtimeMs = Number(entry?.lastMtimeMs) || 0;
  const spawnedAtMs = Number(node?.spawnedAtMs) || 0;
  const hasTurnTracking = typeof entry?.turnEnded === 'boolean';

  if (hasTurnTracking) {
    const elapsedSinceWriteMs = lastMtimeMs > 0 ? Math.max(0, nowMs - lastMtimeMs) : 0;
    const isStuck = lastMtimeMs > 0 && elapsedSinceWriteMs >= STUCK_TURN_MS;

    const askIdx = Number.isInteger(entry.lastPlannerAskToolIndex) ? entry.lastPlannerAskToolIndex : -1;
    const waitIdx = Number.isInteger(entry.lastPlannerWaitToolIndex) ? entry.lastPlannerWaitToolIndex : -1;

    const isBlockedOnAskQuestion =
      askIdx >= 0 && toolResponsesCount <= askIdx && toolResponsesCount < toolCallsCount;
    const isPendingOnlySwarmWait =
      waitIdx >= 0 && toolResponsesCount === waitIdx && waitIdx === toolCallsCount - 1;

    const isActivelyRunningOrThinking =
      !isBlockedOnAskQuestion &&
      !isPendingOnlySwarmWait &&
      (lastStatus === 'RUNNING' ||
        lastStatus === 'IN_PROGRESS' ||
        (!isStuck && (hasPendingToolCalls || !entry.turnEnded)));

    if (isActivelyRunningOrThinking) {
      if ((Number(entry.totalStepsCount) || 0) === 0) {
        return {
          status: 'running',
          ...STATUS_META.running,
          shortLabel: 'старт',
          label: 'В работе (запускается)',
          phase: 'starting',
          activityHint: 'Запускается сессия помощника',
          drainAlert: false,
        };
      }

      if (hasPendingToolCalls || lastStatus === 'RUNNING' || lastStatus === 'IN_PROGRESS') {
        const baseTool = entry.lastToolSummaryRu || 'Выполняет рабочее действие';
        const dur = elapsedSinceWriteMs >= 10_000 ? formatElapsedShortRu(elapsedSinceWriteMs) : '';
        return {
          status: 'running',
          ...STATUS_META.running,
          shortLabel: 'работает',
          label: 'В работе (выполняет действие)',
          phase: 'tool',
          activityHint: dur ? `${baseTool} · ${dur}` : baseTool,
          drainAlert: false,
        };
      }

      const baseThink = entry.lastPlanner
        ? 'Размышляет и пишет ответ'
        : 'Изучает задачу и готовит первый шаг';
      const dur = elapsedSinceWriteMs >= 5_000 ? formatElapsedShortRu(elapsedSinceWriteMs) : '';
      return {
        status: 'running',
        ...STATUS_META.running,
        shortLabel: 'думает',
        label: 'В работе (размышляет и пишет ответ)',
        phase: 'thinking',
        activityHint: dur ? `${baseThink} · ${dur}` : baseThink,
        drainAlert: false,
      };
    }

    // 4. Приоритет 4 (с точным отслеживанием границ хода): waiting (Ждёт)
    if (isBlockedOnAskQuestion || entry.waitingKind === 'question_reply') {
      return {
        status: 'waiting',
        ...STATUS_META.waiting,
        shortLabel: 'ждёт вас',
        label: 'Ждёт вашего ответа на вопрос',
        phase: 'waiting_user',
        activityHint: 'Ждёт вашего ответа на вопрос',
        drainAlert: false,
      };
    }

    if (isPendingOnlySwarmWait || entry.waitingKind === 'swarm_wait') {
      return {
        status: 'waiting',
        ...STATUS_META.waiting,
        shortLabel: 'ждёт Рой',
        label: 'Ждёт сообщения на доске Роя',
        phase: 'waiting_swarm',
        activityHint: 'Ждёт сообщения на доске Роя',
        drainAlert: false,
      };
    }

    if (!entry.turnEnded && isStuck) {
      return {
        status: 'waiting',
        ...STATUS_META.waiting,
        shortLabel: 'ждёт',
        label: 'Нет отклика более 10 минут',
        phase: 'waiting_stuck',
        activityHint: 'Нет отклика более 10 мин',
        drainAlert: false,
      };
    }

    if (entry.waitingKind === 'canceled') {
      return {
        status: 'waiting',
        ...STATUS_META.waiting,
        shortLabel: 'ждёт',
        label: 'Ход прерван пользователем',
        phase: 'waiting_idle',
        activityHint: 'Ход прерван, ждёт команды',
        drainAlert: false,
      };
    }

    return {
      status: 'waiting',
      ...STATUS_META.waiting,
      shortLabel: 'ждёт',
      label: 'Ход завершён, ждёт следующей команды',
      phase: 'waiting_idle',
      activityHint: 'Ход завершён, ждёт команды',
      drainAlert: false,
    };
  }

  // Запасная ветка для только что порождённого узла без файла журнала или старых фикстур без turnEnded
  const isRecentlyModified = lastMtimeMs > 0 && nowMs - lastMtimeMs < RUNNING_ACTIVITY_WINDOW_MS;
  const isJustSpawned = !entry && spawnedAtMs > 0 && nowMs - spawnedAtMs < RUNNING_ACTIVITY_WINDOW_MS;

  if (
    lastStatus === 'RUNNING' ||
    lastStatus === 'IN_PROGRESS' ||
    hasPendingToolCalls ||
    isRecentlyModified ||
    isJustSpawned
  ) {
    if (!entry && isJustSpawned) {
      return {
        status: 'running',
        ...STATUS_META.running,
        shortLabel: 'старт',
        label: 'В работе (запускается)',
        phase: 'starting',
        activityHint: 'Запускается сессия помощника',
        drainAlert: false,
      };
    }
    return {
      status: 'running',
      ...STATUS_META.running,
      phase: hasPendingToolCalls ? 'tool' : 'thinking',
      activityHint: 'В работе',
      drainAlert: false,
    };
  }

  // 4. Приоритет 4: waiting (Ждёт)
  return {
    status: 'waiting',
    ...STATUS_META.waiting,
    phase: 'waiting_idle',
    activityHint: 'Ждёт',
    drainAlert: false,
  };
}

/**
 * Сортирует карточки помощников в порядке: error -> running -> waiting -> done.
 * Внутри одинакового статуса — более свежие по активности сверху (чтобы среди >5 done оставались последние 3).
 */
export function sortSubagentCards(items) {
  const list = Array.isArray(items) ? [...items] : [];
  list.sort((a, b) => {
    const pa = STATUS_META[a?.status]?.priority ?? 99;
    const pb = STATUS_META[b?.status]?.priority ?? 99;
    if (pa !== pb) return pa - pb;

    const ta = Number(a?.lastActivityMs) || 0;
    const tb = Number(b?.lastActivityMs) || 0;
    if (ta !== tb) return tb - ta;

    const da = Number(a?.depth) || 1;
    const db = Number(b?.depth) || 1;
    if (da !== db) return da - db;

    return String(a?.role || a?.id || '').localeCompare(String(b?.role || b?.id || ''), 'ru');
  });
  return list;
}

/**
 * Возвращает сводные счётчики по всем 4 статусам (F-07).
 */
export function summarizeSubagentStatuses(items) {
  const summary = {
    running: 0,
    waiting: 0,
    done: 0,
    error: 0,
    total: 0,
  };
  if (!Array.isArray(items)) return summary;

  for (const item of items) {
    const st = item?.status;
    if (st === 'running' || st === 'waiting' || st === 'done' || st === 'error') {
      summary[st] += 1;
    } else {
      summary.waiting += 1;
    }
    summary.total += 1;
  }
  return summary;
}
