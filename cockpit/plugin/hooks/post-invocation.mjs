import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureDirSync, resolveDataDir } from '../src/state/atomic-json.mjs';
import {
  getModeLabel,
  getSessionState,
  isHandoffInterruptActive,
  snoozeSessionHandoff,
  updateSessionState,
} from '../src/state/sessions.mjs';
import { loadSettings, MAX_THRESHOLD_PCT } from '../src/state/settings.mjs';
import { calculateContextMetrics } from '../src/telemetry/context.mjs';
import { resolveHudStatusPathFromDataDir, writeHudStatus } from '../src/telemetry/hud-writer.mjs';
import { consumePendingParentAlertsForHook } from '../src/telemetry/parent-alerts.mjs';
import { resolveBrainDir, TranscriptReader } from '../src/telemetry/reader.mjs';

const HANDOFF_INTENT_RE =
  /(хэндофф|хендофф|handoff|передай|передач|новую\s+сессию|новый\s+чат|context-save|эстафет|вариант\s*1|^\s*1[\.\)\s]*$)/i;
const SWARM_SUBAGENT_HEADER_RE = /(You have just started|one agent in a swarm|recorded on the board as #\d+)/i;

function logHookError(dataDir, hookName, err) {
  try {
    ensureDirSync(dataDir);
    const line = `[${new Date().toISOString()}] ${hookName}: ${err?.stack || err?.message || String(err)}\n`;
    fs.appendFileSync(path.join(dataDir, 'hooks_errors.log'), line, 'utf8');
  } catch {
    // ошибка логирования не должна мешать возврату безопасного JSON
  }
}

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

/**
 * Основной обработчик перехватчика PostInvocation (F-15, F-16):
 * - отслеживает порог заполнения памяти (по умолчанию 70% от рабочего потолка 512k, то есть около 358k токенов);
 * - ровно один раз на пороге возвращает injectSteps с развилкой выбора и metadata.user_markdown;
 * - при ответе владельца «продолжить/отложить» (без слов хэндоффа) сдвигает порог этой беседы на +10% (до 95%).
 */
export function handlePostInvocation(payload = {}, options = {}) {
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDataDir(process.argv, options.env || process.env);
  const brainDir = options.brainDir ? path.resolve(options.brainDir) : resolveBrainDir(options.env || process.env);

  const conversationId = String(payload.conversationId || '').trim();
  const transcriptPath = String(payload.transcriptPath || '').trim();
  const workspacePaths = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
  const lastUserInput = String(payload.lastUserInput || '').trim();

  if (!conversationId && !transcriptPath) {
    return {};
  }

  const reader = options.reader || new TranscriptReader();
  const entry = reader.readIncremental(brainDir, conversationId || 'unknown', transcriptPath || null);
  if (!entry) {
    return {};
  }

  // Не впрыскиваем развилку хэндоффа внутрь фоновых воркеров Роя/субагентов
  if (!entry.hasExplicitUserInput && SWARM_SUBAGENT_HEADER_RE.test((entry.initialSystemMessages || []).join('\n'))) {
    return {};
  }

  const settings = loadSettings(dataDir);
  const convKey = conversationId || entry.conversationId;
  let state = getSessionState(dataDir, convKey, settings.handoffThresholdPct);

  // Сохраняем workspacePath, если ещё не записан
  if (workspacePaths[0] && !state.workspacePath) {
    state = updateSessionState(
      dataDir,
      convKey,
      { workspacePath: workspacePaths[0] },
      settings.handoffThresholdPct,
    );
  }

  // Экстренная остановка работы по кнопке хэндоффа в Пульте (срабатывает прямо посреди длинного рабочего хода!)
  if (isHandoffInterruptActive(state)) {
    const alreadyInjected = Number(state.handoffInterruptInjectedAtMs || 0) > 0;
    const isDirectButtonTurn =
      lastUserInput.includes('СТОП ТЕКУЩЕЙ РАБОТЫ') ||
      (HANDOFF_INTENT_RE.test(lastUserInput) && !state.handoffPromptPending);

    if (!alreadyInjected) {
      updateSessionState(
        dataDir,
        convKey,
        {
          handoffInterruptInjectedAtMs: Date.now(),
          handoffPromptPending: false,
          abortedPlanAtStepIdx: 1_000_000_000,
        },
        settings.handoffThresholdPct,
      );

      if (!isDirectButtonTurn) {
        return {
          injectSteps: [
            {
              systemMessage: {
                systemMessage:
                  'ЭКСТРЕННАЯ ОСТАНОВКА ПО КНОПКЕ ХЭНДОФФА ВЛАДЕЛЬЦА: немедленно прекрати выполнение текущей задачи прямо после этого шага (запрещено делать дальнейшие рабочие правки кода, запускать тесты задачи или вызывать помощников). Все недоделанные шаги запиши в раздел следующих шагов, прямо сейчас за 3 хода сохрани контекст по навыку context-save в docs/handoffs/, обнови INDEX.md, вызови cockpit_register_handoff и полностью останови работу в этой сессии.',
                metadata: {
                  user_markdown:
                    '> **Остановка работы по кнопке Пульта:** прерываю текущую задачу, сохраняю хэндофф и перевожу проект в чистую сессию...',
                },
              },
            },
          ],
        };
      }
    }
    return {};
  }

  // F-16: если ранее было показано предложение хэндоффа и владелец прислал новую реплику без слов хэндоффа — откладываем на +10%
  if (state.handoffPromptPending && lastUserInput) {
    const prevPromptUserInput = String(state.promptedAtUserInput || '').trim();
    const isNewUserReply = !prevPromptUserInput || lastUserInput !== prevPromptUserInput;
    if (isNewUserReply) {
      if (HANDOFF_INTENT_RE.test(lastUserInput)) {
        state = updateSessionState(
          dataDir,
          convKey,
          { handoffPromptPending: false },
          settings.handoffThresholdPct,
        );
      } else {
        state = snoozeSessionHandoff(
          dataDir,
          convKey,
          settings.handoffThresholdPct,
          settings.snoozeStepPct,
        );
      }
    }
  }

  const ctx = calculateContextMetrics(entry);
  if (ctx.isEmpty) {
    return {};
  }

  if (entry.hasExplicitUserInput) {
    try {
      writeHudStatus(
        convKey,
        {
          ctxLeftStr: ctx.ctxLeftStr,
          ctxPct: ctx.ctxUsedPct,
          thresholdPct: Number(state.effectiveThresholdPct) || settings.handoffThresholdPct,
          modeLabel: getModeLabel(state.mode || 'auto', 'hud'),
        },
        {
          hudPath: resolveHudStatusPathFromDataDir(dataDir, options.env || process.env),
          autoOpenInNewSession: settings.autoOpenInNewSession !== false,
        },
      );
    } catch {
      // сбой записи HUD не должен прерывать работу хука
    }
  }

  const effectiveThreshold = Number(state.effectiveThresholdPct) || settings.handoffThresholdPct;
  const lastPrompted = Number(state.lastPromptedAtPct) || 0;

  const parentAlertSteps = convKey ? consumePendingParentAlertsForHook(dataDir, convKey) : [];

  // F-15: порог достигнут впервые на текущей ступени (строго >= effectiveThreshold && lastPrompted < effectiveThreshold)
  if (ctx.ctxUsedPct >= effectiveThreshold && lastPrompted < effectiveThreshold) {
    updateSessionState(
      dataDir,
      convKey,
      {
        lastPromptedAtPct: effectiveThreshold,
        handoffPromptPending: true,
        promptedAtUserInput: lastUserInput,
      },
      settings.handoffThresholdPct,
    );

    const nextPct = Math.min(MAX_THRESHOLD_PCT, effectiveThreshold + (settings.snoozeStepPct || 10));
    const nextK = Math.round(((nextPct / 100) * ctx.ctxMax) / 1000);
    const pctStr = ctx.ctxUsedPct.toFixed(1);

    return {
      injectSteps: [
        ...parentAlertSteps,
        {
          systemMessage: {
            systemMessage: `ДОСТИГНУТ ПОРОГ ПАМЯТИ СЕССИИ (${effectiveThreshold}%+, сейчас ${pctStr}%, занято ${ctx.ctxUsedStr} из ${ctx.ctxMaxStr}). НЕМЕДЛЕННО ПРИОСТАНОВИ выполнение текущей задачи после этого шага (не начинай следующих шагов плана и не запускай новых рабочих правок или тестов), коротко зафиксируй рубеж остановки и сразу предложи пользователю выбор из 2 вариантов: 1) Собрать хэндофф через context-save, вызвать cockpit_register_handoff и перейти в новую сессию проекта (или нажать кнопку Хэндофф в новую сессию в Пульте); 2) Продолжить здесь (отложить порог на +${settings.snoozeStepPct || 10}% до ${nextPct}% / ${nextK}k). Остановись и дождись ответа.`,
            metadata: {
              user_markdown: `> **Память сессии достигла порога хэндоффа (${pctStr}% из ${ctx.ctxMaxStr} / порог ${effectiveThreshold}%).** По окончании этого шага выбери: передать контекст в новую чистую сессию проекта до автосжатия или отложить напоминание на +${settings.snoozeStepPct || 10}% (до ${nextPct}% / ${nextK}k).`,
            },
          },
        },
      ],
    };
  }

  return parentAlertSteps.length > 0 ? { injectSteps: parentAlertSteps } : {};
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const dataDir = resolveDataDir(process.argv, process.env);
  try {
    const payload = await readStdinJson();
    const out = handlePostInvocation(payload, { dataDir });
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (err) {
    logHookError(dataDir, 'post-invocation.mjs', err);
    process.stdout.write('{}\n');
  }
}
