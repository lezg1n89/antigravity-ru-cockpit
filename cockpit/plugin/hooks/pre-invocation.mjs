import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendJsonlSafe } from '../src/state/atomic-json.mjs';
import { getModeLabel, getSessionState, updateSessionState } from '../src/state/sessions.mjs';
import { loadSettings } from '../src/state/settings.mjs';
import { analyzeDrainRisk } from '../src/telemetry/drain-guard.mjs';
import { resolveHudStatusPathFromDataDir, writeHudStatus } from '../src/telemetry/hud-writer.mjs';
import {
  consumePendingParentAlertsForHook,
  enqueueParentSubagentStopAlert,
} from '../src/telemetry/parent-alerts.mjs';
import { resolveBrainDir } from '../src/telemetry/reader.mjs';
import {
  readTranscriptLinesRaw,
  resolveHookTranscriptPath,
  runHookSafely,
} from './_common.mjs';

export const MODE_DIRECTIVES = Object.freeze({
  prod:
    'В этой сессии владельцем принудительно включён Режим 1 (Продукт 10★ / product-architect). ' +
    'Работай в роли совладельца и продуктового архитектора: веди мозговой штурм, спор по делу, глубокие ФТ в docs/ft/, инженерное ТЗ в docs/tz/, DESIGN.md и DECISIONS.md. ' +
    'СТРОГИЙ ЗАПРЕТ: НЕ пиши рабочий код реализации до утверждения ФТ/ТЗ и явного перехода владельца к разработке.',
  tickets:
    'В этой сессии владельцем принудительно включён Режим 2 (Тикеты / matt-pocock). ' +
    'Исполняй задачу строго по утверждённому ТЗ и пошаговым тикетам с автотестами и сверкой по матрице docs/traceability.md. ' +
    'Не перепридумывай утверждённый продукт на ходу без согласования с владельцем.',
  code:
    'В этой сессии владельцем принудительно включён Режим 3 (Кодинг / superpowers). ' +
    'Веди быструю инженерную работу по правкам, рефакторингу и отладке кода с проверкой автотестами без бюрократии с многостраничными ФТ/ТЗ.',
  chat_docs:
    'В этой сессии владельцем принудительно включён Режим 4 (Свободный диалог, поиск, исследования и документы). ' +
    'Отключи бюрократию с ФТ/ТЗ, тикетами Покока и кодерскими автотестами superpowers. ' +
    'Работай по правилам живого партнёра + humanizer-ru, используй search_web, browser, image-generator, generative_ui и навыки плагина research-and-office (deep-research, ppt-master, pptx, docx, xlsx, pdf, archify). ' +
    'Учти ограничение сети: встроенный субагент research работает без интернета, поэтому для фонового веб-исследования ищи сам через search_web / browser или вызывай сетевой субагент self (Model: "inherit"). ' +
    'СТРОГИЙ ЗАПРЕТ: даже если открыта папка с кодом, НЕ меняй код проекта и НЕ создавай файлы ФТ/ТЗ без прямого явного приказа владельца.',
});

function optionsBrainDir(payload, env) {
  const tp = String(payload?.transcriptPath || '').trim();
  if (tp) {
    const norm = path.resolve(tp);
    // <brainDir>/<convId>/.system_generated/logs/transcript.jsonl
    const parts = norm.split(path.sep);
    const sysIdx = parts.lastIndexOf('.system_generated');
    if (sysIdx >= 2) {
      return parts.slice(0, sysIdx - 1).join(path.sep);
    }
  }
  return resolveBrainDir(env);
}

/**
 * Обработчик события PreInvocation:
 * 1) Аварийный стоп-кран фонового слива лимита (F-23) при 5+ ошибках подряд в дочерней сессии;
 * 2) Изолированный по conversationId впрыск директивы 1 из 5 режимов беседы (F-20) строго при смене режима.
 */
export function handlePreInvocation(payload = {}, { dataDir, env = process.env } = {}) {
  const conversationId = String(payload.conversationId || '').trim();
  const workspacePath =
    Array.isArray(payload.workspacePaths) && typeof payload.workspacePaths[0] === 'string'
      ? payload.workspacePaths[0].trim()
      : '';

  const transcriptPath = resolveHookTranscriptPath(payload, env);
  const rawSteps = transcriptPath ? readTranscriptLinesRaw(transcriptPath) : [];

  // 1. Аварийный стоп-кран Предохранителя слива лимита (F-23) с автоматическим уведомлением главного агента
  if (rawSteps.length > 0) {
    const drain = analyzeDrainRisk(rawSteps);
    if (drain.shouldTerminateBackground) {
      const stopReasonRu = drain.stopReasonRu || 'после серии повторяющихся ошибок';
      const brainDir = optionsBrainDir(payload, env);
      const notifyRes = enqueueParentSubagentStopAlert(dataDir, {
        subagentId: conversationId,
        parentId: drain.parentId,
        brainDir,
        role: drain.role,
        stopReasonRu,
        lastErrorSample: drain.lastErrorSample,
        lastToolAction: drain.lastToolAction,
        env,
      });

      appendJsonlSafe(path.join(dataDir, 'drain_guard_events.jsonl'), {
        ts: new Date().toISOString(),
        conversationId,
        parentId: notifyRes.parentId || drain.parentId || '',
        role: drain.role,
        stopTrigger: drain.stopTrigger,
        stopReasonRu,
        consecutiveToolErrors: drain.consecutiveToolErrors,
        windowErrors12: drain.windowErrors12,
        maxRepeatedError15: drain.maxRepeatedError15,
        burnRatePerMin: drain.burnRatePerMin,
        notifiedParent: Boolean(notifyRes.enqueued || notifyRes.deliveredImmediately),
        action: 'terminate',
      });
      return {
        injectSteps: [
          {
            errorMessage: {
              userMessage: `Предохранитель слива лимита остановил фонового помощника ${stopReasonRu}.`,
            },
          },
        ],
        terminationBehavior: 'terminate',
      };
    }
  }

  if (!conversationId) {
    return {};
  }

  const settings = loadSettings(dataDir);
  const state = getSessionState(dataDir, conversationId, settings.handoffThresholdPct);
  const lastUserInput = String(payload.lastUserInput || '').trim();

  // Если агент уже перехватил кнопку хэндоффа на лету в PostInvocation и зарегистрировал эстафету (< 2 мин назад),
  // гасим дошедшее из очереди сообщение кнопки за 0 токенов, чтобы не запускать повторный хэндофф в закрытой сессии.
  if (
    lastUserInput.includes('СТОП ТЕКУЩЕЙ РАБОТЫ') &&
    Number(state.handoffCompletedAtMs || 0) > 0 &&
    Date.now() - Number(state.handoffCompletedAtMs || 0) < 120_000
  ) {
    updateSessionState(
      dataDir,
      conversationId,
      { handoffInterruptAtMs: 0, handoffInterruptInjectedAtMs: 0 },
      settings.handoffThresholdPct,
    );
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown:
                '> Эстафета уже сохранена на лету и передана в новую сессию проекта; работа в этой сессии остановлена.',
            },
          },
        },
      ],
      terminationBehavior: 'terminate',
    };
  }

  const patch = {};
  if (workspacePath && workspacePath !== state.workspacePath) {
    patch.workspacePath = workspacePath;
  }

  const currentMode = state.mode || 'auto';
  const directive = MODE_DIRECTIVES[currentMode] || '';

  // Автооткрытие «Пульта Сессии» один раз при первом ходе человека в новой беседе
  const isHumanRootChat = rawSteps.some(
    ({ step }) =>
      String(step?.source || '').toUpperCase() === 'USER_EXPLICIT' &&
      String(step?.type || '').toUpperCase() === 'USER_INPUT',
  );
  const alreadyCalledOpenCockpit = rawSteps.some(
    ({ step }) =>
      String(step?.type || '').toUpperCase() === 'PLANNER_RESPONSE' &&
      Array.isArray(step?.tool_calls) &&
      step.tool_calls.some((tc) => JSON.stringify(tc || {}).includes('open_cockpit')),
  );

  const injectSteps = [...consumePendingParentAlertsForHook(dataDir, conversationId)];
  if (isHumanRootChat) {
    const shouldRequestAutoOpen = settings.autoOpenInNewSession !== false && !state.cockpitAutoOpened;
    try {
      writeHudStatus(
        conversationId,
        {
          thresholdPct: state.effectiveThresholdPct || settings.handoffThresholdPct,
          modeLabel: getModeLabel(currentMode, 'hud'),
        },
        {
          hudPath: resolveHudStatusPathFromDataDir(dataDir, env),
          autoOpenInNewSession: settings.autoOpenInNewSession !== false,
          requestAutoOpen: shouldRequestAutoOpen,
        },
      );
    } catch {
      // сбой записи HUD не должен прерывать работу хука
    }

    if (shouldRequestAutoOpen) {
      patch.cockpitAutoOpened = true;
      if (!alreadyCalledOpenCockpit) {
        injectSteps.push({
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown: '[Пульт Сессии](sidecar://antigravity-ru-cockpit/cockpit/?auto_open=true)',
            },
          },
        });
      }
    }
  }

  // Директива по отключённым/включённым плагинам текущей сессии (впрыскивается строго при изменении набора)
  const disabledList = Array.isArray(state.disabledPlugins) ? state.disabledPlugins : [];
  const disabledKey = disabledList
    .map((p) => String(p?.dir || '').trim())
    .filter(Boolean)
    .sort()
    .join(',');
  const prevDisabledKey = String(state.lastInjectedDisabledPluginsKey || '');
  if (disabledKey !== prevDisabledKey) {
    patch.lastInjectedDisabledPluginsKey = disabledKey;
    if (disabledKey) {
      const names = disabledList
        .map((p) => String(p?.displayName || p?.name || p?.dir || '').trim())
        .filter(Boolean)
        .join(', ');
      injectSteps.push({
        systemMessage: {
          systemMessage:
            `В этой сессии владельцем отключены плагины через тумблер Пульта: ${names}. ` +
            'СТРОГИЙ ЗАПРЕТ: НЕ читай навыки (SKILL.md) и НЕ вызывай MCP-инструменты этих плагинов в этой сессии, пока владелец снова не включит их.',
        },
      });
    } else if (prevDisabledKey) {
      injectSteps.push({
        systemMessage: {
          systemMessage:
            'Владелец снова включил ранее отключённые плагины в этой сессии: ограничения на их навыки и инструменты сняты.',
        },
      });
    }
  }

  // В режиме "auto" директива режима не впрыскивается; сбрасываем lastInjectedMode, если раньше был ручной режим
  if (currentMode === 'auto' || !directive) {
    if (state.lastInjectedMode && state.lastInjectedMode !== 'auto') {
      patch.lastInjectedMode = 'auto';
    }
    if (Object.keys(patch).length > 0) {
      updateSessionState(dataDir, conversationId, patch, settings.handoffThresholdPct);
    }
    return injectSteps.length > 0 ? { injectSteps } : {};
  }

  // Впрыскиваем директиву строго при смене режима (или первом ходе с ним), не раздувая траекторию
  if (state.lastInjectedMode !== currentMode) {
    patch.lastInjectedMode = currentMode;
    updateSessionState(dataDir, conversationId, patch, settings.handoffThresholdPct);
    injectSteps.push({
      systemMessage: {
        systemMessage: directive,
      },
    });
    return { injectSteps };
  }

  if (Object.keys(patch).length > 0) {
    updateSessionState(dataDir, conversationId, patch, settings.handoffThresholdPct);
  }
  return injectSteps.length > 0 ? { injectSteps } : {};
}

const isDirect =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirect) {
  runHookSafely('pre-invocation', {}, handlePreInvocation);
}
