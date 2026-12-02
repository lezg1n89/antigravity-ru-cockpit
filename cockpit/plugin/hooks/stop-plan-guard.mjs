import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendJsonlSafe } from '../src/state/atomic-json.mjs';
import { getSessionState, isHandoffInterruptActive, updateSessionState } from '../src/state/sessions.mjs';
import { loadSettings } from '../src/state/settings.mjs';
import { unwrapToolArgs } from '../src/telemetry/reader.mjs';
import {
  readTranscriptLinesRaw,
  resolveHookTranscriptPath,
  runHookSafely,
} from './_common.mjs';

export const STOP_WORDS_RE =
  /(^|[^а-яё])(стоп|погоди|подожди|пауза|отмена|отмени|не\s+делай|остановись|останови|хватит|забудь)([^а-яё]|$)/i;

export const HANDOFF_STOP_RE =
  /(context-save|cockpit_register_handoff|стоп\s+текущей\s+работы|сделать\s+хэндофф|хэндофф\s+в\s+новую|сохрани\s+контекст|сохранение\s+контекста|\/handoff)/i;

const CONTINUE_REASON =
  'Сторож брошенного плана: ты ответил на попутный вопрос владельца, но в твоём активном списке update_steps остались незавершённые шаги. Не жди команды «продолжай», сразу вызывай инструменты следующего рабочего шага.';

function getStepIndex(stepObj, lineIdx) {
  const n = Number(stepObj?.step_index);
  return Number.isFinite(n) ? n : lineIdx;
}

/**
 * Удаляет блоки кода, однострочные вставки кода и ссылки (где встречаются технические «?token=...»),
 * оставляя чистый человеческий текст ответа модели.
 */
export function stripCodeAndUrls(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\r\n]*`/g, ' ')
    .replace(/\[([^\]]*)\]\((?:https?|sidecar|customization|file|conversation):\/\/[^)]*\)/gi, '$1')
    .replace(/(?:https?|sidecar|customization|file|conversation):\/\/\S+/gi, ' ');
}

/**
 * Проверяет, заканчивается ли последний ответ модели вопросом или развилкой выбора к владельцу
 * (любой знак «?» в последних ~400 символах чистого текста вне кода и URL).
 */
export function endsWithChoiceQuestion(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const cleaned = stripCodeAndUrls(text).trim();
  if (!cleaned) return false;
  const tail = cleaned.slice(-400);
  return tail.includes('?');
}

/**
 * Проверяет, остались ли в текущем ходе (после currentUserStepIdx) запущенные
 * фоновые помощники (invoke_subagent / swarm add / run_workflow) без ответного сообщения.
 */
function hasPendingSpawnedHelpersInTurn(rawSteps, currentUserStepIdx) {
  let spawnedCount = 0;
  let completionSignals = 0;

  for (const { lineIdx, step } of rawSteps) {
    const idx = getStepIndex(step, lineIdx);
    if (idx <= currentUserStepIdx) continue;

    const type = String(step.type || '').toUpperCase();
    const content = String(step.content || '');

    if (type === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
      for (const tc of step.tool_calls) {
        const name = String(tc?.name || tc?.tool_name || '').toLowerCase();
        const args = unwrapToolArgs(tc?.args ?? tc?.arguments);
        if (name === 'invoke_subagent' || name === 'run_workflow') {
          spawnedCount += 1;
        } else if (name === 'swarm' && String(args.action || '').toLowerCase() === 'add') {
          spawnedCount += 1;
        }
      }
    } else if (type === 'SYSTEM_MESSAGE') {
      if (/(finished|completed|done|\[done\]|заверш)/i.test(content)) {
        completionSignals += 1;
      }
    }
  }

  return spawnedCount > completionSignals;
}

/**
 * Обработчик события Stop «Сторож брошенного плана» (F-27).
 * Срабатывает строго при одновременном выполнении всех 6 условий из docs/tz/05-modes-and-guards.md.
 */
export function handleStopPlanGuard(payload = {}, { dataDir, env = process.env } = {}) {
  const terminationReason = String(payload.terminationReason || '');
  const isUserCanceled = terminationReason === 'USER_CANCELED';

  // Условие 1а: только нормальная остановка без вызова инструментов (плюс фиксация ручной отмены USER_CANCELED)
  if (terminationReason !== 'NO_TOOL_CALL' && !isUserCanceled) {
    return { decision: 'stop' };
  }

  const conversationId = String(payload.conversationId || '').trim();
  const transcriptPath = resolveHookTranscriptPath(payload, env);
  if (!transcriptPath) {
    return { decision: 'stop' };
  }

  const rawSteps = readTranscriptLinesRaw(transcriptPath);
  if (rawSteps.length === 0) {
    return { decision: 'stop' };
  }

  // Максимальный индекс шага в журнале (нужен при отмене, т.к. update_steps идёт с индексом больше USER_INPUT)
  let maxStepIdx = -1;
  for (const { lineIdx, step } of rawSteps) {
    const idx = getStepIndex(step, lineIdx);
    if (idx > maxStepIdx) maxStepIdx = idx;
  }

  // Условие 1б: наличие USER_EXPLICIT (исключает срабатывание внутри фоновых субагентов)
  const explicitUserSteps = [];
  for (const { lineIdx, step } of rawSteps) {
    const source = String(step.source || '').toUpperCase();
    const type = String(step.type || '').toUpperCase();
    if (source === 'USER_EXPLICIT' && type === 'USER_INPUT') {
      explicitUserSteps.push({
        stepIdx: getStepIndex(step, lineIdx),
        content: String(step.content || ''),
      });
    }
  }

  if (explicitUserSteps.length === 0) {
    return { decision: 'stop' };
  }

  const lastUserStep = explicitUserSteps[explicitUserSteps.length - 1];
  const currentUserStepIdx = lastUserStep.stepIdx;
  const abortCutoffIdx = Math.max(currentUserStepIdx, maxStepIdx);
  const prevUserStepIdx =
    explicitUserSteps.length >= 2 ? explicitUserSteps[explicitUserSteps.length - 2].stepIdx : -1;

  const settings = loadSettings(dataDir);

  // Если владелец нажал кнопку «Стоп» в окне — помечаем текущий план/ход отменённым и не возвращаем его на следующем шаге
  if (isUserCanceled) {
    if (conversationId) {
      updateSessionState(
        dataDir,
        conversationId,
        { abortedPlanAtStepIdx: abortCutoffIdx },
        settings.handoffThresholdPct,
      );
    }
    return { decision: 'stop' };
  }

  const state = getSessionState(dataDir, conversationId, settings.handoffThresholdPct);

  // Условие 6 (проверяем до всего, чтобы надёжно записать abortedPlanAtStepIdx для защиты от зомби-планов и никогда не будить сессию во время/после хэндоффа!)
  const lastUserInput = String(payload.lastUserInput || lastUserStep.content || '').trim();
  const recentlyCompletedHandoff =
    Number(state.handoffCompletedAtMs || 0) > 0 &&
    Date.now() - Number(state.handoffCompletedAtMs || 0) < 10 * 60_000;
  if (
    STOP_WORDS_RE.test(lastUserInput) ||
    HANDOFF_STOP_RE.test(lastUserInput) ||
    isHandoffInterruptActive(state) ||
    recentlyCompletedHandoff
  ) {
    if (conversationId) {
      updateSessionState(
        dataDir,
        conversationId,
        { abortedPlanAtStepIdx: abortCutoffIdx },
        settings.handoffThresholdPct,
      );
    }
    return { decision: 'stop' };
  }

  // Условие 2: двойная защита от зацикливания (не более 1 автовозврата на реплику владельца)
  if (payload.continuationActive === true) {
    return { decision: 'stop' };
  }
  if (currentUserStepIdx === Number(state.lastAutoContinueUserStepIdx ?? -1)) {
    return { decision: 'stop' };
  }

  // Условие 3: отсутствие ожидаемых фоновых задач и запущенных в этом ходе помощников
  if (payload.fullyIdle !== true) {
    return { decision: 'stop' };
  }
  if (hasPendingSpawnedHelpersInTurn(rawSteps, currentUserStepIdx)) {
    return { decision: 'stop' };
  }

  // Условие 5а: нет активного опроса хэндоффа
  if (state.handoffPromptPending === true) {
    return { decision: 'stop' };
  }

  // Обходим журнал: ищем последний update_steps, ask_question, прерванные инструменты и последний PLANNER_RESPONSE
  let lastUpdateStepsIdx = -1;
  let lastUpdateStepsArr = null;
  let hasAskQuestionInTurn = false;
  let hasAskQuestionBetweenLastTwoUsers = false;
  let hasRegisterHandoffInTurn = false;
  let lastPlannerContent = '';
  let toolCallsBetweenLastTwoUsers = 0;
  let plainCompletionBetweenLastTwoUsers = 0;
  let toolCallsAfterCurrentUser = 0;

  for (const { lineIdx, step } of rawSteps) {
    const idx = getStepIndex(step, lineIdx);
    const type = String(step.type || '').toUpperCase();
    if (type !== 'PLANNER_RESPONSE') continue;

    if (typeof step.content === 'string') {
      lastPlannerContent = step.content;
    }

    const tcs = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    const isBetweenLastTwoUsers =
      prevUserStepIdx >= 0 && idx > prevUserStepIdx && idx < currentUserStepIdx;

    if (isBetweenLastTwoUsers) {
      if (tcs.length > 0) {
        toolCallsBetweenLastTwoUsers += tcs.length;
      } else {
        plainCompletionBetweenLastTwoUsers += 1;
      }
    } else if (idx > currentUserStepIdx && tcs.length > 0) {
      toolCallsAfterCurrentUser += tcs.length;
    }

    for (const tc of tcs) {
      const name = String(tc?.name || tc?.tool_name || '').toLowerCase();
      const args = unwrapToolArgs(tc?.args ?? tc?.arguments);
      if (name === 'update_steps' && Array.isArray(args.steps)) {
        lastUpdateStepsIdx = idx;
        lastUpdateStepsArr = args.steps;
      }
      if (name === 'ask_question') {
        if (idx > currentUserStepIdx) {
          hasAskQuestionInTurn = true;
        } else if (isBetweenLastTwoUsers) {
          hasAskQuestionBetweenLastTwoUsers = true;
        }
      }
      if (idx > currentUserStepIdx && name.includes('cockpit_register_handoff')) {
        hasRegisterHandoffInTurn = true;
      }
    }
  }

  if (hasRegisterHandoffInTurn) {
    if (conversationId) {
      updateSessionState(
        dataDir,
        conversationId,
        { abortedPlanAtStepIdx: abortCutoffIdx },
        settings.handoffThresholdPct,
      );
    }
    return { decision: 'stop' };
  }

  // Условие 5б и 5в: не вызывался ask_question и ответ не заканчивается вопросом к владельцу
  if (hasAskQuestionInTurn || endsWithChoiceQuestion(lastPlannerContent)) {
    return { decision: 'stop' };
  }

  // Сигнал А: свежий незакрытый план update_steps (защита от «зомби-планов»)
  let openSteps = [];
  if (
    lastUpdateStepsArr &&
    lastUpdateStepsIdx >= 0 &&
    lastUpdateStepsIdx > Number(state.abortedPlanAtStepIdx ?? -1) &&
    !(prevUserStepIdx >= 0 && lastUpdateStepsIdx < prevUserStepIdx)
  ) {
    openSteps = lastUpdateStepsArr.filter((s) => {
      const st = String(s?.status || '').toLowerCase();
      return st === 'in_progress' || st === 'pending';
    });
  }

  // Сигнал Б: предыдущая задача была прервана на полпути попутным вопросом владельца (без финального ответа и без ask_question),
  // а агент после попутного вопроса ответил голым текстом (0 вызовов инструментов) и пытается остановиться
  const wasInterruptedMidWork =
    prevUserStepIdx >= 0 &&
    prevUserStepIdx > Number(state.abortedPlanAtStepIdx ?? -1) &&
    toolCallsBetweenLastTwoUsers > 0 &&
    plainCompletionBetweenLastTwoUsers === 0 &&
    !hasAskQuestionBetweenLastTwoUsers &&
    toolCallsAfterCurrentUser === 0;

  if (openSteps.length === 0 && !wasInterruptedMidWork) {
    return { decision: 'stop' };
  }

  const reasonText =
    openSteps.length > 0
      ? CONTINUE_REASON
      : 'Сторож брошенного плана: владелец задал попутный вопрос посреди выполнения предыдущей задачи, и ты ответил только текстом без вызова инструментов. Не бросай прерванную задачу на полпути, сразу вызывай инструменты следующего рабочего шага.';

  // Все условия совпали: сохраняем защиту, пишем в журнал и возвращаем агента в работу!
  if (conversationId) {
    updateSessionState(
      dataDir,
      conversationId,
      { lastAutoContinueUserStepIdx: currentUserStepIdx },
      settings.handoffThresholdPct,
    );
  }
  appendJsonlSafe(path.join(dataDir, 'plan_guard_events.jsonl'), {
    ts: new Date().toISOString(),
    conversationId,
    userStepIdx: currentUserStepIdx,
    openStepsCount: openSteps.length > 0 ? openSteps.length : 1,
    trigger: openSteps.length > 0 ? 'update_steps' : 'mid_turn_interruption',
  });

  return {
    decision: 'continue',
    reason: reasonText,
  };
}

const isDirect =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirect) {
  runHookSafely('stop-plan-guard', { decision: 'stop' }, handleStopPlanGuard);
}
