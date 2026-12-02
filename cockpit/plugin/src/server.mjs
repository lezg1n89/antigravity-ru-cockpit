import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

import {
  markLaunchingByUi,
  readHandoffText,
  registerPendingHandoff as registerPendingHandoffChecked,
} from './handoffs/relay.mjs';
import { enrichPluginsWithSessionState } from './ls/plugins.mjs';
import { openLocalDevUrl, readBackgroundTaskLog } from './processes/radar.mjs';
import { createDefaultProviders } from './providers.mjs';
import { resolveDataDir } from './state/atomic-json.mjs';
import { copyPathToClipboard } from './state/clipboard.mjs';
import {
  getActivePendingHandoff,
  getModeLabel,
  getSessionState,
  isHandoffInterruptActive,
  loadAllSessionsState,
  normalizeProjectRoot,
  setSessionMode,
  snoozeSessionHandoff,
  toggleSessionPlugin,
  updateSessionState,
  VALID_MODES,
} from './state/sessions.mjs';
import { clampThresholdPct, loadSettings, saveSettings } from './state/settings.mjs';
import { calculateSubagentMetrics } from './subagents/metrics.mjs';
import { parseModelAndEffort } from './subagents/models.mjs';
import { calculateContextMetrics, detectActiveModelFamily } from './telemetry/context.mjs';
import { writeHudStatus } from './telemetry/hud-writer.mjs';
import {
  buildSessionReportText,
  listRecentSessions,
  resolveBrainDir,
  resolveTranscriptPath,
  TranscriptReader,
} from './telemetry/reader.mjs';
import { calculateXray } from './telemetry/xray.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const APP_RESOURCE_URI = 'ui://cockpit/app.html';
export const MAX_STRUCTURED_CONTENT_BYTES = 250 * 1024;

const OPEN_COCKPIT_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [{ type: 'global', title: 'Командный Пульт' }],
  },
};

const REGISTER_HANDOFF_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

function resolveAppHtmlPath(options = {}) {
  if (options.appHtmlPath) return path.resolve(options.appHtmlPath);
  if (process.env.COCKPIT_APP_HTML && process.env.COCKPIT_APP_HTML.trim()) {
    return path.resolve(process.env.COCKPIT_APP_HTML.trim());
  }
  return path.resolve(__dirname, '..', 'ui', 'dist', 'app.html');
}

function loadAppHtml(htmlPath) {
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return [
    '<!doctype html>',
    '<html lang="ru"><head><meta charset="utf-8"><title>Русский Командный Пульт</title></head>',
    '<body style="font-family:system-ui,sans-serif;padding:16px;">',
    '<h3>Интерфейс Пульта ещё не собран</h3>',
    '<p>Выполните <code>npm run build:ui</code> в каталоге плагина.</p>',
    '</body></html>',
  ].join('');
}

/**
 * Ограничивает размер structuredContent максимум 250 КБ (по ТЗ tz/03),
 * обрезая второстепенные списки и длинные строки при превышении порога.
 */
export function enforceSnapshotSizeLimit(snapshot, maxBytes = MAX_STRUCTURED_CONTENT_BYTES) {
  const measure = (obj) => Buffer.byteLength(JSON.stringify(obj), 'utf8');
  if (measure(snapshot) <= maxBytes) {
    return snapshot;
  }

  const trimmed = structuredClone(snapshot);
  if (Array.isArray(trimmed.subagents?.items)) {
    trimmed.subagents.items = trimmed.subagents.items.slice(0, 20).map((it) => ({
      ...it,
      role: typeof it.role === 'string' ? it.role.slice(0, 80) : it.role,
    }));
  }
  if (Array.isArray(trimmed.plugins?.items)) {
    trimmed.plugins.items = trimmed.plugins.items.slice(0, 40);
  }
  if (Array.isArray(trimmed.handoffChain)) {
    trimmed.handoffChain = trimmed.handoffChain.slice(0, 10);
  }
  if (Array.isArray(trimmed.recentSessions)) {
    trimmed.recentSessions = trimmed.recentSessions.slice(0, 10).map((s) => ({
      ...s,
      title: typeof s.title === 'string' ? s.title.slice(0, 60) : s.title,
    }));
  }
  if (Array.isArray(trimmed.workPlan?.steps)) {
    trimmed.workPlan.steps = trimmed.workPlan.steps.slice(0, 12).map((st) => ({
      ...st,
      title: typeof st.title === 'string' ? st.title.slice(0, 90) : st.title,
    }));
  }
  return trimmed;
}

/**
 * Снимает технические английские штампы выполнения инструментов из сырых ответов среды.
 */
function stripRawToolBoilerplate(rawText) {
  if (typeof rawText !== 'string' || !rawText) return '';
  let text = rawText;
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch && reqMatch[1]) {
    text = reqMatch[1];
  }
  text = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/(?:Created At:\s*[^\r\n]+\r?\n?|Completed At:\s*[^\r\n]+\r?\n?)+/gi, '')
    .replace(/Command exited with code \d+\.?\s*/gi, '')
    .replace(/Command output:\s*/gi, '')
    .replace(/Showing lines \d+-\d+ of \d+\r?\n?/gi, '')
    .replace(/Waiting for a message that calls on you by name[^\r\n]*/gi, '')
    .replace(/^\s*\{\s*"status"\s*:\s*"posted"[^}]*\}\s*$/gim, '')
    .replace(/^\s*(?:OK|Created file\.?)\s*$/gim, '')
    .trim();
  return text;
}

function shortenCleanDetail(value, maxLen = 110) {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Переводит системное имя инструмента и его аргументы в понятное русское действие для владельца.
 */
function describeToolInvocationRu(toolName, rawArgs = {}) {
  const name = String(toolName || '').trim();
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
  const fileBase = (p) => {
    const s = String(p || '').trim();
    return s ? path.basename(s.replace(/\\/g, '/')) : '';
  };

  switch (name) {
    case 'read_file':
      return { actionRu: 'Чтение файла', detail: fileBase(args.Path || args.path) };
    case 'write_file':
      return { actionRu: 'Создание файла', detail: fileBase(args.Path || args.path) };
    case 'edit_file':
      return { actionRu: 'Правка файла', detail: fileBase(args.Path || args.path) };
    case 'run_command':
      return {
        actionRu: 'Команда в терминале',
        detail: shortenCleanDetail(args.toolSummary || args.CommandLine || '', 90),
      };
    case 'search_web':
      return { actionRu: 'Поиск в интернете', detail: shortenCleanDetail(args.query || '', 90) };
    case 'update_focus':
      return { actionRu: 'Текущая цель', detail: shortenCleanDetail(args.focus || '', 90) };
    case 'update_steps':
      return { actionRu: 'Обновление плана шагов', detail: '' };
    case 'post_message':
      return { actionRu: 'Доклад на доску Роя', detail: '' };
    case 'send_message':
      return { actionRu: 'Сообщение помощнику', detail: shortenCleanDetail(args.Recipient || '', 48) };
    case 'read_board':
      return { actionRu: 'Чтение доски Роя', detail: '' };
    case 'swarm_wait':
      return { actionRu: 'Ожидание вызова в Рое', detail: 'Ждёт нового сообщения в Рое' };
    case 'swarm': {
      const act = String(args.action || '').trim();
      const target = String(args.name || args.title || '').trim();
      const actMap = {
        add: 'Добавление в Рой',
        kill: 'Завершение участника Роя',
        status: 'Проверка состава Роя',
        model: 'Смена модели в Рое',
        title: 'Название Роя',
      };
      return { actionRu: actMap[act] || 'Управление Роем', detail: shortenCleanDetail(target, 60) };
    }
    case 'invoke_subagent':
      return {
        actionRu: 'Запуск помощника',
        detail: shortenCleanDetail(args.Role || args.role || args.TypeName || '', 70),
      };
    case 'ask_question':
      return { actionRu: 'Вопрос владельцу', detail: '' };
    case 'call_mcp_tool':
      return { actionRu: 'Вызов плагина', detail: shortenCleanDetail(args.ToolName || '', 60) };
    default: {
      if (!name) return { actionRu: 'Шаг рассуждения', detail: '' };
      const cleanName = name.replace(/^mcp_[^_]+_/, '');
      return { actionRu: 'Вызов инструмента', detail: shortenCleanDetail(cleanName, 60) };
    }
  }
}

/**
 * Извлекает имя роли участника Роя и ID родительской беседы из системного приветствия Роя,
 * затем читает его настоящие доклады с доски <brainDir>/<parentId>/.system_generated/swarm/board.jsonl
 * (с резервным извлечением из вызовов post_message в самом журнале помощника).
 */
function extractSwarmContextForAgent(entry, { brainDir = '', role = '', agentTypeName = '' } = {}) {
  const initJoined = Array.isArray(entry?.initialSystemMessages)
    ? entry.initialSystemMessages.join('\n')
    : '';
  const senderMatch = initJoined.match(
    /sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
  );
  const parentId = senderMatch ? senderMatch[1] : '';

  let declaredSwarmRole = '';
  const boardRoleMatch =
    initJoined.match(/recorded on the board as #\d+ for @([a-z0-9][a-z0-9_-]{0,31})/i) ||
    initJoined.match(/\bYou are ([a-z0-9][a-z0-9_-]{0,31}),\s+one agent in a swarm/i);
  if (boardRoleMatch && boardRoleMatch[1]) {
    declaredSwarmRole = boardRoleMatch[1].trim();
  }

  const invocations = Array.isArray(entry?.toolCallInvocations) ? entry.toolCallInvocations : [];
  const hasSwarmTools = invocations.some((inv) =>
    ['post_message', 'swarm_wait', 'read_board', 'swarm'].includes(String(inv?.name || '')),
  );
  const isSwarm =
    agentTypeName === 'swarm' ||
    Boolean(declaredSwarmRole) ||
    hasSwarmTools ||
    /(\[swarm\]|one agent in a swarm|recorded on the board)/i.test(initJoined);

  const candidateNames = new Set(
    [declaredSwarmRole, role]
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean),
  );

  const swarmPosts = [];
  if (brainDir && parentId && candidateNames.size > 0) {
    const boardPath = path.join(brainDir, parentId, '.system_generated', 'swarm', 'board.jsonl');
    if (fs.existsSync(boardPath)) {
      try {
        const rawLines = fs.readFileSync(boardPath, 'utf8').split(/\r?\n/);
        for (const line of rawLines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const obj = JSON.parse(trimmed);
          const author = String(obj?.agent || '').trim().toLowerCase();
          const postText = String(obj?.text || '').trim();
          if (author && postText && candidateNames.has(author)) {
            swarmPosts.push({
              seq: Number(obj.seq) || swarmPosts.length + 1,
              time: String(obj.time || ''),
              text: postText.slice(0, 12_000),
            });
          }
        }
      } catch {
        // резервный обход ниже
      }
    }
  }

  if (swarmPosts.length === 0) {
    for (const inv of invocations) {
      if (inv?.name === 'post_message') {
        const args = inv.args && typeof inv.args === 'object' ? inv.args : {};
        const msgText = String(args.message || args.Message || args.text || args.content || '').trim();
        if (msgText) {
          swarmPosts.push({
            seq: swarmPosts.length + 1,
            time: '',
            text: msgText.slice(0, 12_000),
          });
        }
      }
    }
  }

  return { isSwarm, swarmPosts, parentId, declaredSwarmRole };
}

/**
 * Собирает чистую русскую хронику последних действий без сырых английских логов среды.
 */
function buildCleanTimeline(entry) {
  if (!entry) return [];
  const invocationsByStep = new Map();
  for (const inv of entry.toolCallInvocations || []) {
    const idx = Number(inv.stepIndex);
    if (!Number.isFinite(idx)) continue;
    const list = invocationsByStep.get(idx) || [];
    list.push(inv);
    invocationsByStep.set(idx, list);
  }

  const timeline = [];
  for (const step of entry.recentSteps || []) {
    const type = String(step.type || '').toUpperCase();
    const source = String(step.source || '').toUpperCase();
    const status = String(step.status || '').toUpperCase();

    if (source === 'USER_EXPLICIT' || (type === 'USER_INPUT' && source !== 'SYSTEM')) {
      const cleanReq = shortenCleanDetail(stripRawToolBoilerplate(step.contentPreview || ''), 200);
      if (cleanReq) {
        timeline.push({
          stepIndex: step.stepIndex,
          kind: 'user',
          actionRu: 'Запрос владельца',
          detail: cleanReq,
          isError: false,
        });
      }
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const invs = invocationsByStep.get(Number(step.stepIndex)) || [];
      if (invs.length > 0) {
        const described = invs.map((inv) => describeToolInvocationRu(inv.name, inv.args));
        const primary = described[0];
        const extraCount = described.length > 1 ? ` (+${described.length - 1})` : '';
        const details = described
          .map((d) => d.detail)
          .filter(Boolean)
          .slice(0, 2)
          .join(', ');
        timeline.push({
          stepIndex: step.stepIndex,
          kind: 'action',
          actionRu: `${primary.actionRu}${extraCount}`,
          detail: details,
          isError: false,
        });
      } else if (Array.isArray(step.toolNames) && step.toolNames.length > 0) {
        const described = step.toolNames.map((tn) => describeToolInvocationRu(tn, {}));
        timeline.push({
          stepIndex: step.stepIndex,
          kind: 'action',
          actionRu: described.map((d) => d.actionRu).join(', '),
          detail: described.map((d) => d.detail).filter(Boolean).join(', '),
          isError: false,
        });
      } else {
        const note = shortenCleanDetail(stripRawToolBoilerplate(step.contentPreview || ''), 180);
        if (note) {
          timeline.push({
            stepIndex: step.stepIndex,
            kind: 'reply',
            actionRu: 'Ответ помощника',
            detail: note,
            isError: false,
          });
        }
      }
      continue;
    }

    if (status === 'ERROR') {
      const errClean = shortenCleanDetail(stripRawToolBoilerplate(step.contentPreview || ''), 220);
      timeline.push({
        stepIndex: step.stepIndex,
        kind: 'error',
        actionRu: 'Ошибка при выполнении шага',
        detail: errClean || 'Инструмент вернул ошибку',
        isError: true,
      });
    }
  }

  return timeline.slice(-12);
}

/**
 * Форматирует русскую сводку шагов и финального ответа помощника для cockpit_get_agent_report (F-10).
 */
export function formatAgentReport(
  entry,
  { conversationId = '', role = '', agentTypeName = '', requestedModel = '', brainDir = '' } = {},
) {
  if (!entry) {
    return {
      found: false,
      isSwarm: agentTypeName === 'swarm',
      title: role || `Сессия ${String(conversationId || '').slice(0, 8)}`,
      modelLabel: 'Наследует старшую',
      effortLabel: 'Старт...',
      ctxLeftStr: '512k',
      ctxUsedStr: '0k',
      spentTokensStr: '0',
      stepsCount: 0,
      errorsCount: 0,
      finalAnswer: '',
      swarmPosts: [],
      cleanTimeline: [],
      text: buildSessionReportText(null),
    };
  }

  const metrics = calculateSubagentMetrics(entry, { role: role || entry.title || 'Помощник' });
  const swarmCtx = extractSwarmContextForAgent(entry, { brainDir, role, agentTypeName });
  const effectiveType = swarmCtx.isSwarm && !agentTypeName ? 'swarm' : agentTypeName;
  const modelInfo = parseModelAndEffort(metrics.model, requestedModel, effectiveType);
  const title =
    role ||
    swarmCtx.declaredSwarmRole ||
    entry.title ||
    `Сессия ${String(entry.conversationId || conversationId).slice(0, 8)}`;
  const finalAnswer = String(entry.lastFinalAnswer || entry.lastPlanner?.content || '').trim();
  const cleanTimeline = buildCleanTimeline(entry);

  const modelSuffix = modelInfo.juniorBadge ? ` [${modelInfo.juniorBadge}]` : '';
  const burnPart = metrics.burnRateStr ? ` · темп ${metrics.burnRateStr}` : '';

  const blocks = [
    `# Отчёт помощника: ${title}`,
    [
      `- **Модель и уровень:** ${modelInfo.modelLabel} · ${modelInfo.effortLabel}${modelSuffix}`,
      `- **Память (из 512k):** осталось ${metrics.ctxLeftStr} (занято ${metrics.ctxUsedStr} из ${metrics.ctxMaxStr}, ${metrics.ctxUsedPct.toFixed(1)}%)`,
      `- **Личный расход:** ${metrics.spentTokensStr}${burnPart}`,
      `- **Выполнено шагов:** ${entry.totalStepsCount} (ошибок подряд: ${metrics.consecutiveToolErrors})`,
    ].join('\n'),
  ];

  if (swarmCtx.swarmPosts.length > 0) {
    const postsMd = swarmCtx.swarmPosts
      .slice(-5)
      .map((p) => `### Доклад на доске Роя (#${p.seq})\n\n${p.text}`)
      .join('\n\n');
    blocks.push(`## Сообщения в Рое\n\n${postsMd}`);
  }

  if (finalAnswer) {
    blocks.push(`## Финальный ответ помощника\n\n${finalAnswer}`);
  }

  if (cleanTimeline.length > 0) {
    const stepsMd = cleanTimeline
      .map((item) => {
        const tail = item.detail ? `: ${item.detail}` : '';
        return `- **Шаг #${item.stepIndex}** · ${item.actionRu}${tail}`;
      })
      .join('\n');
    blocks.push(`## Последние действия\n\n${stepsMd}`);
  }

  return {
    found: true,
    isSwarm: swarmCtx.isSwarm,
    title,
    modelLabel: modelInfo.modelLabel,
    effortLabel: modelInfo.effortLabel,
    ctxLeftStr: metrics.ctxLeftStr,
    ctxUsedStr: metrics.ctxUsedStr,
    ctxUsedPct: metrics.ctxUsedPct,
    spentTokensStr: metrics.spentTokensStr,
    stepsCount: entry.totalStepsCount,
    errorsCount: metrics.consecutiveToolErrors,
    finalAnswer,
    swarmPosts: swarmCtx.swarmPosts.slice(-5),
    cleanTimeline,
    text: blocks.join('\n\n'),
  };
}

/**
 * Формирует краткую русскую текстовую сводку снимка для поля content (читает модель).
 */
function buildTextSummary(snapshot) {
  const ctx = snapshot.context;
  const projectLabel = snapshot.projectName || 'без привязанной папки';
  const modeLabel = getModeLabel(snapshot.mode, 'hud');
  const pctStr = ctx.ctxUsedPct.toFixed(1);
  return [
    `Русский Командный Пульт — проект: ${projectLabel}.`,
    `Память сессии: ${ctx.ctxLeftStr} ост. (занято ${ctx.ctxUsedStr} / ${ctx.ctxMaxStr}, ${pctStr}%, порог ${snapshot.thresholdPct}%).`,
    `Рентген: Правила ${snapshot.xray.rulesPct}% · Владелец ${snapshot.xray.userPct}% · ИИ ${snapshot.xray.modelPct}% · Файлы/Команды ${snapshot.xray.toolsPct}%.`,
    `Режим беседы: ${modeLabel}.`,
  ].join('\n');
}

/**
 * Создаёт полностью настроенный экземпляр MCP-сервера Русского Командного Пульта.
 */
export function createCockpitServer(options = {}) {
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDataDir();
  const brainDir = options.brainDir ? path.resolve(options.brainDir) : resolveBrainDir();
  const hudPath = options.hudPath || undefined;
  const appHtmlPath = resolveAppHtmlPath(options);
  const reader = options.reader || new TranscriptReader({ scratchRoot: options.scratchRoot });
  const providers = createDefaultProviders(options.providers || {}, {
    lsClient: options.lsClient,
    env: options.env,
    processScanner: options.processScanner,
    processKiller: options.processKiller,
  });
  const clipboardFn = options.copyPathToClipboard || copyPathToClipboard;
  const openLocalUrlFn = options.openLocalUrl || null;

  const server = new McpServer(
    {
      name: 'antigravity-ru-cockpit',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  const toolHandlers = new Map();
  function registerCockpitTool(name, config, handler) {
    toolHandlers.set(name, handler);
    return server.registerTool(name, config, handler);
  }

  /**
   * Единая сборка CockpitSnapshot с обновлением cockpit_hud_status.json.
   */
  async function buildSnapshot({
    conversationId = '',
    hostConversationId = '',
    workspacePath = '',
    forceRefreshQuotas = false,
    strictHostSession = false,
  } = {}) {
    const settings = loadSettings(dataDir);
    const recentSessions = listRecentSessions(brainDir, reader, 10);

    const envConvId = String((options.env || process.env).ANTIGRAVITY_CONVERSATION_ID || '').trim();
    const envConvExistsInBrain = Boolean(envConvId && resolveTranscriptPath(brainDir, envConvId));

    const detectedHostId = strictHostSession
      ? String(hostConversationId || conversationId || '').trim()
      : String(hostConversationId || '').trim() ||
        (envConvExistsInBrain ? envConvId : '') ||
        (recentSessions[0]?.id || '') ||
        envConvId;

    const targetId = String(conversationId || '').trim() || detectedHostId || 'empty-session';
    const isViewingOtherSession = Boolean(
      detectedHostId && targetId && targetId !== 'empty-session' && targetId !== detectedHostId,
    );

    const entry = targetId !== 'empty-session' ? reader.readIncremental(brainDir, targetId) : null;
    const sessionState = getSessionState(dataDir, targetId, settings.handoffThresholdPct);

    const resolvedWorkspacePath =
      String(workspacePath || '').trim() ||
      entry?.workspacePaths?.[0] ||
      sessionState.workspacePath ||
      '';
    const suggestedProjectPath =
      (!resolvedWorkspacePath && (entry?.suggestedProjectPath || sessionState.suggestedProjectPath)) || '';
    const projectPathForTitle = resolvedWorkspacePath || suggestedProjectPath;
    const projectName = projectPathForTitle ? path.basename(projectPathForTitle) : '';

    // Сохраняем обновлённый suggestedProjectPath / workspacePath в состояние сессии, если они появились
    if (
      targetId !== 'empty-session' &&
      ((resolvedWorkspacePath && resolvedWorkspacePath !== sessionState.workspacePath) ||
        (suggestedProjectPath && suggestedProjectPath !== sessionState.suggestedProjectPath))
    ) {
      updateSessionState(
        dataDir,
        targetId,
        {
          workspacePath: resolvedWorkspacePath || sessionState.workspacePath,
          suggestedProjectPath: suggestedProjectPath || sessionState.suggestedProjectPath,
        },
        settings.handoffThresholdPct,
      );
    }

    const context = calculateContextMetrics(entry);
    const xray = calculateXray(entry, context);
    const activeModelFamily = detectActiveModelFamily(context.model);

    const [quotas, subagents, processes, rawPlugins, handoffChain, rawGuards] = await Promise.all([
      providers.getQuotas({ activeModelFamily, forceRefresh: forceRefreshQuotas }),
      providers.getSubagents({ brainDir, conversationId: targetId, sessionEntry: entry, reader }),
      typeof providers.getProcesses === 'function'
        ? providers.getProcesses({
            brainDir,
            conversationId: targetId,
            sessionEntry: entry,
            workspacePath: resolvedWorkspacePath || suggestedProjectPath,
            forceRefresh: forceRefreshQuotas,
          })
        : Promise.resolve({ activeCount: 0, warningCount: 0, total: 0, items: [] }),
      providers.getPlugins({ workspacePath: resolvedWorkspacePath, forceRefresh: forceRefreshQuotas }),
      providers.getHandoffChain({
        workspacePath: resolvedWorkspacePath || suggestedProjectPath,
        dataDir,
        scratchRoot: options.scratchRoot,
      }),
      providers.getGuardCounters({ dataDir, conversationId: targetId }),
    ]);
    const plugins = enrichPluginsWithSessionState(rawPlugins, {
      sessionState,
      sessionEntry: entry,
    });

    const drainAlertsCount = Array.isArray(subagents?.items)
      ? subagents.items.filter((it) => it.drainAlert).length
      : 0;
    const guards = {
      modelGuardCount: rawGuards?.modelGuardCount || 0,
      planGuardCount: rawGuards?.planGuardCount || 0,
      drainGuardCount: Math.max(rawGuards?.drainGuardCount || 0, drainAlertsCount),
      modelGuardEvents: Array.isArray(rawGuards?.modelGuardEvents) ? rawGuards.modelGuardEvents : [],
      planGuardEvents: Array.isArray(rawGuards?.planGuardEvents) ? rawGuards.planGuardEvents : [],
      drainGuardEvents: Array.isArray(rawGuards?.drainGuardEvents) ? rawGuards.drainGuardEvents : [],
    };

    const descendantIds = Array.isArray(subagents?.descendantIds)
      ? subagents.descendantIds
      : Array.isArray(subagents?.items)
        ? subagents.items.map((it) => it?.id).filter(Boolean)
        : [];

    const tokens = await providers.getTokenAggregates({
      brainDir,
      conversationId: targetId,
      descendantIds,
      sessionEntry: entry,
      reader,
    });

    const nowMs = Date.now();
    const SOURCE_TAB_PRIORITY_MS = 15_000;
    const effectiveThresholdPct = sessionState.effectiveThresholdPct ?? settings.handoffThresholdPct;
    const handoffAlert = !context.isEmpty && context.ctxUsedPct >= effectiveThresholdPct;
    const pendingHandoff = getActivePendingHandoff(dataDir, resolvedWorkspacePath || suggestedProjectPath);
    const isForeignSourceTab = Boolean(
      pendingHandoff?.sourceConversationId &&
        targetId &&
        targetId !== 'empty-session' &&
        targetId !== pendingHandoff.sourceConversationId &&
        nowMs - Number(pendingHandoff.createdAtEpochMs || 0) < SOURCE_TAB_PRIORITY_MS,
    );
    const readyToLaunchNewSession = Boolean(
      pendingHandoff &&
        !pendingHandoff.consumed &&
        Number(pendingHandoff.launchingByUiAtMs || 0) === 0 &&
        !isForeignSourceTab,
    );

    const rawPlanSteps = Array.isArray(entry?.workPlanSteps) ? entry.workPlanSteps : [];
    const doneStepsCount = rawPlanSteps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
    const inProgressStepsCount = rawPlanSteps.filter((s) => s.status === 'in_progress').length;
    const failedStepsCount = rawPlanSteps.filter((s) => s.status === 'failed').length;
    const workPlan = {
      steps: rawPlanSteps,
      total: rawPlanSteps.length,
      doneCount: doneStepsCount,
      inProgressCount: inProgressStepsCount,
      failedCount: failedStepsCount,
      focus: String(entry?.workPlanFocus || ''),
      updatedAtMs: Number(entry?.workPlanUpdatedAtMs) || 0,
    };

    const snapshot = enforceSnapshotSizeLimit({
      version: 1,
      generatedAtMs: nowMs,
      pollIntervalMs: settings.pollIntervalMs,
      conversationId: targetId,
      hostConversationId: detectedHostId,
      isViewingOtherSession,
      projectName,
      workspacePath: resolvedWorkspacePath,
      suggestedProjectPath,
      hasWorkspaceBound: Boolean(resolvedWorkspacePath),
      mode: sessionState.mode,
      modeLabel: getModeLabel(sessionState.mode, 'hud'),
      thresholdPct: effectiveThresholdPct,
      globalThresholdPct: settings.handoffThresholdPct,
      snoozeStepPct: settings.snoozeStepPct,
      activeModelFamily: quotas?.activeModelFamily || activeModelFamily,
      context,
      xray,
      corruptedLinesCount: entry?.corruptedLinesCount || 0,
      handoffAlert,
      handoffPromptPending: Boolean(sessionState.handoffPromptPending || handoffAlert),
      readyToLaunchNewSession,
      pendingHandoff: readyToLaunchNewSession
        ? {
            id: pendingHandoff.id,
            handoffPath: pendingHandoff.handoffPath,
            mode: pendingHandoff.mode,
          }
        : null,
      quotas,
      tokens,
      workPlan,
      subagents,
      processes,
      guards,
      handoffChain,
      plugins,
      recentSessions,
    });

    // Обновляем компактный словарь HUD для строки над полем чата Контура 2
    try {
      const activePool =
        snapshot.activeModelFamily === 'claude_gpt' ? quotas?.claude_gpt : quotas?.gemini;
      writeHudStatus(
        targetId,
        {
          activeModelFamily: snapshot.activeModelFamily,
          ctxLeftStr: context.ctxLeftStr,
          ctxPct: context.ctxUsedPct,
          thresholdPct: effectiveThresholdPct,
          quota5hPct: activePool?.h5?.remainingPct ?? null,
          quota5hReset: activePool?.h5?.resetInStr || '',
          quota7dPct: activePool?.d7?.remainingPct ?? null,
          agentsRunning: subagents?.running || 0,
          agentsDone: subagents?.done || 0,
          drainAlert: Boolean(subagents?.drainAlert),
          modeLabel: snapshot.modeLabel,
        },
        {
          hudPath,
          isActive: !isViewingOtherSession,
          autoOpenInNewSession: settings.autoOpenInNewSession !== false,
        },
      );
    } catch {
      // Ошибка записи HUD не должна ронять основной ответ MCP-сервера
    }

    return snapshot;
  }

  // 1. UI-ресурс ui://cockpit/app.html
  server.registerResource(
    'cockpit-app',
    APP_RESOURCE_URI,
    {
      title: 'Русский Командный Пульт',
      description: 'Однофайловый интерфейс MCP App Русского Командного Пульта Antigravity (Вариант А)',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(appHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  );

  // 2. Публичный инструмент открытия Пульта (aux_pane + global)
  registerCockpitTool(
    'open_cockpit',
    {
      title: 'Русский Командный Пульт',
      description:
        'Открывает боковую панель или полноэкранный вид Русского Командного Пульта с живой памятью 512k, Рентгеном контекста, лимитами и управлением сессией.',
      inputSchema: {
        conversationId: z.string().optional().describe('Необязательный ID беседы для просмотра'),
        hostConversationId: z.string().optional().describe('ID активной беседы окна'),
        workspacePath: z.string().optional().describe('Путь к активной папке проекта'),
      },
      _meta: OPEN_COCKPIT_META,
    },
    async (args = {}) => {
      const snapshot = await buildSnapshot(args || {});
      return {
        content: [{ type: 'text', text: buildTextSummary(snapshot) }],
        structuredContent: snapshot,
      };
    },
  );

  // 3. Инструмент регистрации созданного хэндоффа с автооткрытием шторки
  registerCockpitTool(
    'cockpit_register_handoff',
    {
      title: 'Регистрация эстафеты хэндоффа',
      description:
        'Регистрирует сохранённый файл хэндоффа для бесшовного старта новой сессии и открывает боковую шторку Пульта.',
      inputSchema: {
        handoffPath: z.string().describe('Абсолютный путь к файлу docs/handoffs/*.md'),
        projectRoot: z.string().optional().describe('Корневой каталог проекта'),
        title: z.string().optional().describe('Краткий заголовок точки эстафеты'),
        mode: z.enum(VALID_MODES).optional().describe('Режим беседы для переноса в новую сессию'),
        conversationId: z.string().optional().describe('ID исходной беседы'),
      },
      _meta: REGISTER_HANDOFF_META,
    },
    async (args) => {
      const settings = loadSettings(dataDir);
      const envConvId = String((options.env || process.env).ANTIGRAVITY_CONVERSATION_ID || '').trim();
      const fallbackConvId = envConvId && resolveTranscriptPath(brainDir, envConvId) ? envConvId : '';
      let resolvedConvId = String(args.conversationId || fallbackConvId || '').trim();

      if (!resolvedConvId) {
        const allStates = loadAllSessionsState(dataDir);
        const normProj = normalizeProjectRoot(args.projectRoot || '');
        let bestId = '';
        let bestTs = 0;
        for (const [cid, st] of Object.entries(allStates)) {
          if (!isHandoffInterruptActive(st)) continue;
          const stRoot = normalizeProjectRoot(st.workspacePath || st.suggestedProjectPath || '');
          if (normProj && stRoot && normProj !== stRoot) continue;
          const ts = Number(st.handoffInterruptAtMs || 0);
          if (ts > bestTs) {
            bestTs = ts;
            bestId = cid;
          }
        }
        if (bestId) {
          resolvedConvId = bestId;
        }
      }

      const currentState = getSessionState(dataDir, resolvedConvId, settings.handoffThresholdPct);
      const reg = registerPendingHandoffChecked(dataDir, {
        projectRoot: args.projectRoot || currentState.workspacePath || currentState.suggestedProjectPath,
        handoffPath: args.handoffPath,
        mode: args.mode || currentState.mode,
        sourceConversationId: resolvedConvId,
      });

      if (reg.ok && resolvedConvId) {
        updateSessionState(
          dataDir,
          resolvedConvId,
          {
            handoffInterruptAtMs: 0,
            handoffInterruptInjectedAtMs: 0,
            handoffPromptPending: false,
            handoffCompletedAtMs: Date.now(),
            abortedPlanAtStepIdx: 1_000_000_000,
          },
          settings.handoffThresholdPct,
        );
      }

      const snapshot = await buildSnapshot({
        conversationId: resolvedConvId || undefined,
        workspacePath: args.projectRoot,
      });

      if (!reg.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: reg.error }],
          structuredContent: {
            ...snapshot,
            handoffRegisterOk: false,
            handoffRegisterError: reg.error,
          },
        };
      }

      return {
        content: [
          {
            type: 'text',
            text: `Хэндофф зарегистрирован (${reg.item.id}): ${reg.item.handoffPath}. Пульт готов к запуску новой сессии.`,
          },
        ],
        structuredContent: {
          ...snapshot,
          handoffRegisterOk: true,
        },
      };
    },
  );

  // 4. Скрытые сервисные инструменты интерфейса (visibility: ["app"])
  registerCockpitTool(
    'cockpit_get_snapshot',
    {
      title: 'Обновить снимок Пульта',
      description: 'Возвращает свежий CockpitSnapshot для цикла автообновления интерфейса.',
      inputSchema: {
        conversationId: z.string().optional(),
        hostConversationId: z.string().optional(),
        workspacePath: z.string().optional(),
        forceRefreshQuotas: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args = {}) => {
      const snapshot = await buildSnapshot(args || {});
      return {
        content: [{ type: 'text', text: buildTextSummary(snapshot) }],
        structuredContent: snapshot,
      };
    },
  );

  registerCockpitTool(
    'cockpit_set_threshold',
    {
      title: 'Изменить порог хэндоффа',
      description: 'Сохраняет новое значение ползунка порога памяти (20..95%).',
      inputSchema: {
        thresholdPct: z.number().min(20).max(95),
        conversationId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ thresholdPct, conversationId }) => {
      const clamped = clampThresholdPct(thresholdPct);
      const settings = saveSettings(dataDir, { handoffThresholdPct: clamped });
      if (conversationId && conversationId !== 'empty-session') {
        const current = getSessionState(dataDir, conversationId, settings.handoffThresholdPct);
        updateSessionState(
          dataDir,
          conversationId,
          {
            effectiveThresholdPct: clamped,
            handoffPromptPending: false,
            ...(clamped < Number(current.lastPromptedAtPct || 0) ? { lastPromptedAtPct: 0 } : {}),
          },
          settings.handoffThresholdPct,
        );
      }
      const snapshot = await buildSnapshot({ conversationId });
      return {
        content: [{ type: 'text', text: `Порог хэндоффа обновлён: ${clamped}%.` }],
        structuredContent: snapshot,
      };
    },
  );

  registerCockpitTool(
    'cockpit_snooze_handoff',
    {
      title: 'Отложить напоминание хэндоффа (+10%)',
      description: 'Сдвигает порог конкретной сессии вверх на +10% (максимум 95%).',
      inputSchema: {
        conversationId: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ conversationId }) => {
      const settings = loadSettings(dataDir);
      const updated = snoozeSessionHandoff(
        dataDir,
        conversationId,
        settings.handoffThresholdPct,
        settings.snoozeStepPct,
      );
      const snapshot = await buildSnapshot({ conversationId });
      return {
        content: [
          {
            type: 'text',
            text: `Напоминание о хэндоффе отложено до ${updated.effectiveThresholdPct}%.`,
          },
        ],
        structuredContent: snapshot,
      };
    },
  );

  registerCockpitTool(
    'cockpit_request_handoff_now',
    {
      title: 'Экстренная остановка работы для хэндоффа',
      description:
        'Атомарно помечает сессию на немедленную остановку текущей задачи при нажатии кнопки хэндоффа в Пульте.',
      inputSchema: {
        conversationId: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ conversationId }) => {
      const settings = loadSettings(dataDir);
      const updated = updateSessionState(
        dataDir,
        conversationId,
        {
          handoffInterruptAtMs: Date.now(),
          handoffInterruptInjectedAtMs: 0,
          handoffCompletedAtMs: 0,
          handoffPromptPending: false,
          abortedPlanAtStepIdx: 1_000_000_000,
        },
        settings.handoffThresholdPct,
      );
      return {
        content: [
          {
            type: 'text',
            text: `Зафиксирован сигнал остановки работы и сборки хэндоффа для ${conversationId}.`,
          },
        ],
        structuredContent: { ok: true, handoffInterruptAtMs: updated.handoffInterruptAtMs },
      };
    },
  );

  registerCockpitTool(
    'cockpit_mark_launching_ui',
    {
      title: 'Отметить запуск новой сессии панелью',
      description: 'Атомарно ставит метку launchingByUiAtMs перед target: "new", исключая двойной впрыск с SessionStart.',
      inputSchema: {
        handoffId: z.string().optional(),
        launchedConversationId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ handoffId, launchedConversationId }) => {
      const item = markLaunchingByUi(dataDir, handoffId, launchedConversationId);
      return {
        content: [
          {
            type: 'text',
            text: item
              ? `Метка запуска зафиксирована для эстафеты ${item.id}.`
              : 'Активная запись эстафеты не найдена.',
          },
        ],
        structuredContent: { ok: Boolean(item), item: item || null },
      };
    },
  );

  registerCockpitTool(
    'cockpit_set_session_mode',
    {
      title: 'Переключить режим беседы',
      description: 'Сохраняет выбранный режим текущей беседы (auto | prod | tickets | code | chat_docs).',
      inputSchema: {
        conversationId: z.string(),
        mode: z.enum(VALID_MODES),
      },
      _meta: APP_ONLY_META,
    },
    async ({ conversationId, mode }) => {
      const settings = loadSettings(dataDir);
      setSessionMode(dataDir, conversationId, mode, settings.handoffThresholdPct);
      const snapshot = await buildSnapshot({ conversationId });
      return {
        content: [{ type: 'text', text: `Режим беседы переключён на: ${getModeLabel(mode, 'full')}.` }],
        structuredContent: snapshot,
      };
    },
  );

  registerCockpitTool(
    'cockpit_get_agent_report',
    {
      title: 'Получить отчёт помощника',
      description: 'Возвращает форматированную русскую сводку шагов и финального ответа помощника для соседней вкладки шторки или встроенного drawer.',
      inputSchema: {
        conversationId: z.string(),
        role: z.string().optional(),
        agentTypeName: z.string().optional(),
        requestedModel: z.string().optional(),
        writeTempFile: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ conversationId, role, agentTypeName, requestedModel, writeTempFile = false }) => {
      const entry = reader.readIncremental(brainDir, conversationId);
      const report = formatAgentReport(entry, {
        conversationId,
        role,
        agentTypeName,
        requestedModel,
        brainDir,
      });

      let reportFilePath = '';
      let reportFileUri = '';
      if (writeTempFile && report.found) {
        try {
          const reportsDir = path.join(dataDir, 'reports');
          fs.mkdirSync(reportsDir, { recursive: true });
          const safeId = String(conversationId || 'agent').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || 'agent';
          reportFilePath = path.join(reportsDir, `agent-${safeId}.md`);
          const tmpPath = `${reportFilePath}.tmp.${process.pid}`;
          fs.writeFileSync(tmpPath, report.text, 'utf8');
          fs.renameSync(tmpPath, reportFilePath);
          reportFileUri = pathToFileURL(reportFilePath).href;
        } catch {
          reportFilePath = '';
          reportFileUri = '';
        }
      }

      return {
        content: [{ type: 'text', text: report.text }],
        structuredContent: {
          conversationId,
          found: report.found,
          isSwarm: report.isSwarm,
          title: report.title,
          modelLabel: report.modelLabel,
          effortLabel: report.effortLabel,
          ctxLeftStr: report.ctxLeftStr,
          ctxUsedStr: report.ctxUsedStr,
          ctxUsedPct: report.ctxUsedPct,
          spentTokensStr: report.spentTokensStr,
          stepsCount: report.stepsCount,
          errorsCount: report.errorsCount,
          finalAnswer: report.finalAnswer,
          swarmPosts: report.swarmPosts,
          cleanTimeline: report.cleanTimeline,
          reportFilePath,
          reportFileUri,
          text: report.text,
        },
      };
    },
  );

  registerCockpitTool(
    'cockpit_open_sidecar',
    {
      title: 'Открыть соседнюю панель в шторке',
      description: 'Посылает сигнал в строку чата Контура 2 для мгновенного открытия вкладки шторки (например, доски Роя Swarm).',
      inputSchema: {
        sidecarId: z.enum(['antigravity-ru-cockpit/cockpit', 'swarm/swarm_board']),
        conversationId: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ sidecarId, conversationId }) => {
      try {
        writeHudStatus(
          conversationId || 'default',
          {},
          {
            hudPath,
            isActive: false,
            openSidecarId: sidecarId,
          },
        );
      } catch {
        // ignore HUD write error
      }
      return {
        content: [{ type: 'text', text: `Запрошено открытие панели ${sidecarId}.` }],
        structuredContent: { ok: true, sidecarId },
      };
    },
  );

  registerCockpitTool(
    'cockpit_toggle_plugin',
    {
      title: 'Включить или отключить плагин в текущей сессии',
      description:
        'Переключает состояние плагина строго для указанной беседы (блокирует чтение его навыков и вызов MCP-инструментов через хуки Пульта).',
      inputSchema: {
        conversationId: z.string(),
        dir: z.string(),
        disabled: z.boolean(),
        name: z.string().optional(),
        displayName: z.string().optional(),
        localPath: z.string().optional(),
        mcpServers: z.array(z.string()).optional(),
        skills: z.array(z.string()).optional(),
        workspacePath: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ conversationId, dir, disabled, name, displayName, localPath, mcpServers, skills, workspacePath }) => {
      const settings = loadSettings(dataDir);
      try {
        toggleSessionPlugin(
          dataDir,
          conversationId,
          { dir, name, displayName, localPath, mcpServers, skills },
          disabled,
          settings.handoffThresholdPct,
        );
      } catch (err) {
        return {
          content: [{ type: 'text', text: err?.message || 'Не удалось переключить плагин.' }],
          structuredContent: { ok: false, error: err?.message || 'Не удалось переключить плагин.' },
        };
      }
      const snapshot = await buildSnapshot({ conversationId, workspacePath });
      const label = displayName || name || dir;
      const msg = disabled
        ? `Плагин «${label}» отключён в текущей сессии.`
        : `Плагин «${label}» снова включён в текущей сессии.`;
      return {
        content: [{ type: 'text', text: msg }],
        structuredContent: { ok: true, dir, disabled, snapshot },
      };
    },
  );

  registerCockpitTool(
    'cockpit_get_handoff_text',
    {
      title: 'Прочитать текст хэндоффа',
      description: 'Возвращает содержимое указанного файла эстафеты для встроенного просмотрщика drawer.',
      inputSchema: {
        handoffPath: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ handoffPath }) => {
      const res = readHandoffText(handoffPath);
      return {
        content: [{ type: 'text', text: res.text }],
        structuredContent: res,
      };
    },
  );

  registerCockpitTool(
    'cockpit_get_process_log',
    {
      title: 'Прочитать журнал фоновой задачи',
      description: 'Возвращает последние 32 КБ журнала .system_generated/tasks/task-N.log для встроенного просмотрщика.',
      inputSchema: {
        conversationId: z.string(),
        taskId: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ conversationId, taskId }) => {
      const res = readBackgroundTaskLog({ brainDir, conversationId, taskId });
      return {
        content: [{ type: 'text', text: res.text }],
        structuredContent: res,
      };
    },
  );

  registerCockpitTool(
    'cockpit_stop_process',
    {
      title: 'Безопасно остановить процесс проекта или фоновый Office',
      description: 'Останавливает только разрешённый процесс проекта, локальный сервер или безоконный зависший Office (PID), никогда не трогая видимые окна документов и Antigravity.',
      inputSchema: {
        pid: z.number().int().positive(),
        conversationId: z.string().optional(),
        workspacePath: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ pid, conversationId, workspacePath }) => {
      const stopRes =
        typeof providers.stopProcess === 'function'
          ? await providers.stopProcess({ pid, workspacePath: workspacePath || '' })
          : { ok: false, error: 'Провайдер остановки процессов не подключён.' };
      const snapshot = await buildSnapshot({
        conversationId,
        workspacePath,
        forceRefreshQuotas: false,
      });
      return {
        isError: !stopRes.ok,
        content: [
          {
            type: 'text',
            text: stopRes.ok
              ? `Процесс остановлен: ${stopRes.stoppedTitle || `PID ${pid}`}.`
              : stopRes.error || 'Не удалось остановить процесс.',
          },
        ],
        structuredContent: {
          ...snapshot,
          stopResult: stopRes,
        },
      };
    },
  );

  registerCockpitTool(
    'cockpit_open_local_url',
    {
      title: 'Открыть локальный адрес разработки',
      description: 'Открывает проверенный локальный адрес http://localhost:PORT в браузере Windows.',
      inputSchema: {
        url: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ url }) => {
      const res = await openLocalDevUrl(url, openLocalUrlFn);
      return {
        isError: !res.ok,
        content: [
          {
            type: 'text',
            text: res.ok ? `Открыт локальный адрес: ${res.openedUrl}` : res.error,
          },
        ],
        structuredContent: res,
      };
    },
  );

  registerCockpitTool(
    'cockpit_copy_path_to_clipboard',
    {
      title: 'Скопировать путь папки в буфер обмена',
      description: 'Проверяет существование каталога на диске и копирует путь в буфер обмена Windows 11.',
      inputSchema: {
        targetPath: z.string(),
      },
      _meta: APP_ONLY_META,
    },
    async ({ targetPath }) => {
      const result = clipboardFn(targetPath);
      return {
        content: [
          {
            type: 'text',
            text: result.ok
              ? `Путь скопирован в буфер обмена: ${result.copiedPath}`
              : result.error,
          },
        ],
        structuredContent: result,
      };
    },
  );

  async function executeTool(name, args = {}) {
    const handler = toolHandlers.get(name);
    if (!handler) {
      throw new Error(`Неизвестный инструмент Пульта: ${String(name)}`);
    }
    return handler(args || {});
  }

  return {
    server,
    buildSnapshot,
    executeTool,
    reader,
    dataDir,
    brainDir,
    appHtmlPath,
  };
}

// Запуск по stdio при прямом вызове `node src/server.mjs`
const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const { server } = createCockpitServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
