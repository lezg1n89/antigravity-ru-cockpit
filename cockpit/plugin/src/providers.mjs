import path from 'node:path';
import { scanHandoffRelayBook } from './handoffs/relay.mjs';
import { LanguageServerClient } from './ls/client.mjs';
import { createPluginsProvider } from './ls/plugins.mjs';
import { createQuotasProvider } from './ls/quotas.mjs';
import { createProcessesProvider } from './processes/radar.mjs';
import { calculateSubagentMetrics, formatSubagentSpendLabel } from './subagents/metrics.mjs';
import { parseModelAndEffort } from './subagents/models.mjs';
import {
  computeSubagentStatus,
  sortSubagentCards,
  summarizeSubagentStatuses,
} from './subagents/status.mjs';
import { buildSubagentTree } from './subagents/tree.mjs';
import { calculateTokenAggregates } from './telemetry/aggregates.mjs';
import { analyzeDrainRisk, readGuardSummary } from './telemetry/drain-guard.mjs';

/**
 * Собирает полный снимок радара «Субагенты и Рой» (F-06..F-09):
 * дерево потомков до 5 уровней, статусы, шкала моделей конца 2026 года,
 * личный остаток памяти из 512k и личный расход каждого помощника.
 */
export function buildSubagentsSnapshot({
  brainDir = '',
  conversationId = '',
  sessionEntry = null,
  reader = null,
  nowMs = Date.now(),
} = {}) {
  const tree = buildSubagentTree({
    brainDir,
    rootConversationId: conversationId,
    rootEntry: sessionEntry,
    reader: reader || undefined,
  });

  const killedSet = new Set(tree.killedSwarmNames);

  const rawItems = tree.nodes.map((node) => {
    const metrics = calculateSubagentMetrics(node.entry, {
      nowMs,
      role: node.role,
    });
    const modelInfo = parseModelAndEffort(
      metrics.model,
      node.requestedModel,
      node.agentTypeName,
    );
    const drainGuardResult = analyzeDrainRisk(node.entry, {
      nowMs,
      role: node.role,
    });
    const statusInfo = computeSubagentStatus(node, {
      nowMs,
      entry: node.entry,
      metrics,
      drainGuardResult,
      killedSwarmNames: killedSet,
    });
    const spendLabel = formatSubagentSpendLabel(metrics, statusInfo.status);
    const lastActivityMs = Math.max(
      Number(node.entry?.lastStepAtMs) || 0,
      Number(node.entry?.lastMtimeMs) || 0,
      Number(node.spawnedAtMs) || 0,
    );

    return {
      id: node.id,
      parentId: node.parentId,
      depth: node.depth,
      source: node.source,
      role: node.role,
      swarmName: node.swarmName,
      agentTypeName: node.agentTypeName,
      status: statusInfo.status,
      statusLabel: statusInfo.label,
      statusShortLabel: statusInfo.shortLabel,
      phase: statusInfo.phase || statusInfo.status,
      activityHint: statusInfo.activityHint || '',
      modelLabel: modelInfo.modelLabel,
      effortLabel: modelInfo.effortLabel,
      tier: modelInfo.tier,
      isJunior: modelInfo.isJunior,
      isAllowedJunior: modelInfo.isAllowedJunior,
      juniorBadge: modelInfo.juniorBadge,
      rawModel: modelInfo.rawModel,
      ctxUsed: metrics.ctxUsed,
      ctxLeft: metrics.ctxLeft,
      ctxMax: metrics.ctxMax,
      ctxUsedPct: metrics.ctxUsedPct,
      ctxLeftStr: metrics.ctxLeftStr,
      ctxUsedStr: metrics.ctxUsedStr,
      memoryLevel: metrics.memoryLevel,
      compactionsCount: metrics.compactionsCount || 0,
      lastCompaction: metrics.lastCompaction || null,
      spentTokens: metrics.spentTokens,
      spentTokensStr: metrics.spentTokensStr,
      heavyTokens: metrics.heavyTokens,
      heavyTokensStr: metrics.heavyTokensStr,
      cacheTokens: metrics.cacheTokens,
      cacheTokensStr: metrics.cacheTokensStr,
      burnRatePerMin: metrics.burnRatePerMin,
      burnRateStr: metrics.burnRateStr,
      spendLabel,
      consecutiveToolErrors: Math.max(metrics.consecutiveToolErrors, drainGuardResult.consecutiveToolErrors),
      drainAlert: statusInfo.drainAlert,
      drainReason: drainGuardResult.bannerText || metrics.drainReason,
      lastActivityMs,
    };
  });

  const items = sortSubagentCards(rawItems);
  const summary = summarizeSubagentStatuses(items);
  const thinkingCount = items.filter(
    (it) => it.status === 'running' && (it.phase === 'thinking' || it.phase === 'starting'),
  ).length;
  const alertItem = items.find((it) => it.drainAlert) || null;

  return {
    running: summary.running,
    thinkingCount,
    waiting: summary.waiting,
    done: summary.done,
    error: summary.error,
    total: summary.total,
    drainAlert: Boolean(alertItem),
    drainBanner: alertItem
      ? alertItem.drainReason || `Помощник «${alertItem.role}» находится в состоянии ошибки.`
      : null,
    descendantIds: tree.descendantIds,
    maxDepthReached: tree.maxDepthReached,
    items,
  };
}

/**
 * Создаёт реестр провайдеров данных для CockpitSnapshot.
 * Подключены живые модули Тикета 03 (quotas.mjs, plugins.mjs, aggregates.mjs),
 * радар субагентов/Роя Тикета 04 (tree.mjs, status.mjs, models.mjs, metrics.mjs)
 * и Книга Эстафет Тикета 06 (handoffs/relay.mjs).
 */
export function createDefaultProviders(overrides = {}, config = {}) {
  const lsClient =
    config.lsClient ||
    overrides.lsClient ||
    new LanguageServerClient({ env: config.env || process.env });

  const defaultGetQuotas = createQuotasProvider({ lsClient });
  const defaultGetPlugins = createPluginsProvider({ lsClient });
  const defaultProcesses = createProcessesProvider({
    systemScanner: config.processScanner,
    processKiller: config.processKiller,
  });

  const base = {
    async getQuotas(params = {}) {
      return defaultGetQuotas(params);
    },

    async getProcesses(params = {}) {
      return defaultProcesses.getProcesses(params);
    },

    async stopProcess(params = {}) {
      return defaultProcesses.stopProcess(params);
    },

    async getTokenAggregates({ brainDir, conversationId, descendantIds = [], sessionEntry, reader, nowMs } = {}) {
      return calculateTokenAggregates({
        brainDir,
        conversationId,
        descendantIds,
        sessionEntry,
        reader,
        nowMs,
      });
    },

    async getSubagents({ brainDir, conversationId, sessionEntry, reader, nowMs } = {}) {
      return buildSubagentsSnapshot({ brainDir, conversationId, sessionEntry, reader, nowMs });
    },

    async getPlugins(params = {}) {
      return defaultGetPlugins(params);
    },

    async getHandoffChain({ workspacePath, scratchRoot } = {}) {
      return scanHandoffRelayBook({
        workspacePath,
        scratchRoot,
        includeGlobalWhenNoWorkspace: Boolean(!workspacePath),
      });
    },

    async getGuardCounters({ dataDir, conversationId } = {}) {
      return readGuardSummary(dataDir, conversationId);
    },
  };

  return {
    ...base,
    ...overrides,
  };
}
