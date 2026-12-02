import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isProtectedPlugin } from '../state/sessions.mjs';

/**
 * Извлекает идентификатор установочной директории плагина `dir` строго как последний
 * сегмент пути `.path` (с нормализацией file:/// и обратных слэшей Windows).
 */
export function extractPluginDir(rawPath, fallbackName = '') {
  if (typeof rawPath === 'string' && rawPath.trim()) {
    const normalized = rawPath
      .trim()
      .replace(/^file:\/\/\//i, '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length > 0) {
      try {
        return decodeURIComponent(parts[parts.length - 1]);
      } catch {
        return parts[parts.length - 1];
      }
    }
  }
  return String(fallbackName || '').trim();
}

/**
 * Потоково очищает ответ GetAllPlugins от тяжёлых текстов SKILL.md и hooksJson,
 * оставляя компактный список плагинов со ссылками customization://<dir>.
 */
export function normalizePluginsResponse(rawResponse) {
  const list = Array.isArray(rawResponse?.plugins) ? rawResponse.plugins : null;
  if (!list) {
    return {
      available: false,
      items: [],
    };
  }

  const items = [];
  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const rawPath = String(p.path || '');
    const normPath = rawPath.replace(/\\/g, '/').toLowerCase();
    const dir = extractPluginDir(rawPath, p.name);
    if (!dir) continue;

    const localPath = rawPath
      .trim()
      .replace(/^file:\/\/\//i, '')
      .replace(/\//g, path.sep);

    const skillNames = Array.isArray(p.skills)
      ? p.skills
          .map((s) => String(s?.name || '').trim())
          .filter(Boolean)
          .slice(0, 40)
      : [];
    const mcpServerNames = Array.isArray(p.mcpServers)
      ? p.mcpServers
          .map((m) => String(m?.name || '').trim())
          .filter(Boolean)
          .slice(0, 16)
      : [];

    items.push({
      name: String(p.name || dir),
      displayName: String(p.displayName || p.name || dir),
      dir,
      localPath,
      disabled: Boolean(p.disabled),
      isGlobal: p.isGlobal !== false,
      isBuiltin: normPath.includes('/builtin/plugins/'),
      skillsCount: Array.isArray(p.skills) ? p.skills.length : 0,
      skills: skillNames,
      rulesCount: Array.isArray(p.rules) ? p.rules.length : 0,
      hasHooks: Boolean(p.hooksJson && String(p.hooksJson).trim().length > 0),
      hasMcp: mcpServerNames.length > 0,
      mcpServers: mcpServerNames,
      customizationUri: `customization://${dir}`,
    });
  }

  items.sort((a, b) => {
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
    return a.displayName.localeCompare(b.displayName, 'ru');
  });

  return {
    available: true,
    items,
  };
}

function normSlashLower(raw) {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * Считает за 0 токенов, какие навыки (SKILL.md) и MCP-инструменты каждого плагина
 * реально применялись в текущей сессии по журналу transcript.jsonl.
 */
export function computeSessionPluginUsage(sessionEntry, pluginItems = []) {
  const usageMap = new Map();
  const invocations = Array.isArray(sessionEntry?.toolCallInvocations)
    ? sessionEntry.toolCallInvocations
    : [];

  if (invocations.length === 0 || !Array.isArray(pluginItems) || pluginItems.length === 0) {
    return usageMap;
  }

  const normalizedPlugins = pluginItems.map((p) => {
    const dir = String(p?.dir || '').trim();
    const dirLower = dir.toLowerCase();
    const nameLower = String(p?.name || dir).trim().toLowerCase();
    const localLower = normSlashLower(p?.localPath);
    const mcpNames = Array.isArray(p?.mcpServers)
      ? p.mcpServers.map((m) => String(m || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const serverSet = new Set([dirLower, nameLower, ...mcpNames].filter(Boolean));
    for (const s of mcpNames) {
      if (dirLower) serverSet.add(`${dirLower}_${s}`);
      if (nameLower) serverSet.add(`${nameLower}_${s}`);
    }
    return { dir, dirLower, nameLower, localLower, serverSet };
  });

  const getBucket = (dir) => {
    let b = usageMap.get(dir);
    if (!b) {
      b = {
        skillsByName: new Map(),
        mcpToolsByName: new Map(),
        usedSkillCallsTotal: 0,
        usedMcpCount: 0,
        lastUsedAtMs: 0,
      };
      usageMap.set(dir, b);
    }
    return b;
  };

  for (const inv of invocations) {
    if (!inv || typeof inv !== 'object') continue;
    const toolName = String(inv.name || '').trim().toLowerCase();
    const args = inv.args && typeof inv.args === 'object' ? inv.args : {};
    const ts = Number(inv.createdAtMs) || 0;

    if (toolName === 'read_file') {
      const rawPath = String(args.Path || args.path || args.TargetFile || args.filePath || '').trim();
      if (!rawPath) continue;
      const normFile = normSlashLower(rawPath);
      const skillMatch = normFile.match(/\/skills\/([^/]+)\/skill\.md$/i);
      const refSkillMatch = skillMatch || normFile.match(/\/skills\/([^/]+)\//i);
      if (!refSkillMatch) continue;
      const skillName = refSkillMatch[1];

      for (const np of normalizedPlugins) {
        const byLocal = np.localLower && normFile.startsWith(`${np.localLower}/`);
        const byDir = np.dirLower && normFile.includes(`/plugins/${np.dirLower}/`);
        const byName = np.nameLower && normFile.includes(`/plugins/${np.nameLower}/`);
        if (byLocal || byDir || byName) {
          const bucket = getBucket(np.dir);
          const prev = bucket.skillsByName.get(skillName) || { name: skillName, count: 0, lastAtMs: 0 };
          prev.count += 1;
          if (ts > prev.lastAtMs) prev.lastAtMs = ts;
          bucket.skillsByName.set(skillName, prev);
          bucket.usedSkillCallsTotal += 1;
          if (ts > bucket.lastUsedAtMs) bucket.lastUsedAtMs = ts;
          break;
        }
      }
      continue;
    }

    if (toolName === 'call_mcp_tool' || toolName === 'read_resource' || toolName === 'list_resources') {
      const serverName = String(args.ServerName || args.serverName || '').trim().toLowerCase();
      if (!serverName) continue;
      const calledTool = String(args.ToolName || args.toolName || toolName).trim();
      for (const np of normalizedPlugins) {
        const matched =
          np.serverSet.has(serverName) ||
          (np.dirLower && serverName.startsWith(`${np.dirLower}_`)) ||
          (np.nameLower && serverName.startsWith(`${np.nameLower}_`));
        if (matched) {
          const bucket = getBucket(np.dir);
          const prev = bucket.mcpToolsByName.get(calledTool) || { name: calledTool, count: 0, lastAtMs: 0 };
          prev.count += 1;
          if (ts > prev.lastAtMs) prev.lastAtMs = ts;
          bucket.mcpToolsByName.set(calledTool, prev);
          bucket.usedMcpCount += 1;
          if (ts > bucket.lastUsedAtMs) bucket.lastUsedAtMs = ts;
          break;
        }
      }
      continue;
    }

    if (toolName.startsWith('mcp_')) {
      for (const np of normalizedPlugins) {
        if (
          (np.dirLower && toolName.startsWith(`mcp_${np.dirLower}_`)) ||
          (np.nameLower && toolName.startsWith(`mcp_${np.nameLower}_`))
        ) {
          const bucket = getBucket(np.dir);
          const prev = bucket.mcpToolsByName.get(toolName) || { name: toolName, count: 0, lastAtMs: 0 };
          prev.count += 1;
          if (ts > prev.lastAtMs) prev.lastAtMs = ts;
          bucket.mcpToolsByName.set(toolName, prev);
          bucket.usedMcpCount += 1;
          if (ts > bucket.lastUsedAtMs) bucket.lastUsedAtMs = ts;
          break;
        }
      }
    }
  }

  return usageMap;
}

/**
 * Обогащает список плагинов состоянием тумблера текущей сессии, предупреждениями о правилах/MCP,
 * счётчиками применённых навыков и сортировкой: использованные в сессии -> включённые -> выключенные.
 */
export function enrichPluginsWithSessionState(pluginsPayload, { sessionState = null, sessionEntry = null } = {}) {
  if (!pluginsPayload || !pluginsPayload.available || !Array.isArray(pluginsPayload.items)) {
    return {
      available: false,
      usedInSessionCount: 0,
      sessionDisabledCount: 0,
      totalCount: 0,
      items: [],
    };
  }

  const disabledList = Array.isArray(sessionState?.disabledPlugins) ? sessionState.disabledPlugins : [];
  const sessionDisabledSet = new Set(disabledList.map((d) => String(d?.dir || '').trim()).filter(Boolean));
  const blockedMap =
    sessionState?.pluginBlockedCounts && typeof sessionState.pluginBlockedCounts === 'object'
      ? sessionState.pluginBlockedCounts
      : {};

  const usageMap = computeSessionPluginUsage(sessionEntry, pluginsPayload.items);

  const enriched = pluginsPayload.items.map((p) => {
    const protectedFlag = isProtectedPlugin(p.dir) || isProtectedPlugin(p.name);
    const globalDisabled = Boolean(p.disabled);
    const sessionDisabled = !protectedFlag && !globalDisabled && sessionDisabledSet.has(p.dir);
    const effectiveDisabled = globalDisabled || sessionDisabled;

    const sessionCaveats = [];
    if (sessionDisabled) {
      if (Number(p.rulesCount) > 0) sessionCaveats.push('rules_in_prompt');
      if (p.hasMcp) sessionCaveats.push('mcp_in_memory');
    }

    const bucket = usageMap.get(p.dir);
    const usedSkills = bucket
      ? [...bucket.skillsByName.values()].sort((a, b) => b.lastAtMs - a.lastAtMs || b.count - a.count)
      : [];
    const usedMcpTools = bucket
      ? [...bucket.mcpToolsByName.values()].sort((a, b) => b.lastAtMs - a.lastAtMs || b.count - a.count)
      : [];
    const usedSkillCallsTotal = bucket ? bucket.usedSkillCallsTotal : 0;
    const usedMcpCount = bucket ? bucket.usedMcpCount : 0;
    const totalUsageCount = usedSkillCallsTotal + usedMcpCount;
    const lastUsedAtMs = bucket ? bucket.lastUsedAtMs : 0;
    const blockedCallsCount = Number(blockedMap[p.dir]) || 0;

    return {
      ...p,
      isProtected: protectedFlag,
      globalDisabled,
      sessionDisabled,
      effectiveDisabled,
      sessionCaveats,
      usedSkills,
      usedSkillsCount: usedSkills.length,
      usedSkillCallsTotal,
      usedMcpCount,
      usedMcpTools,
      totalUsageCount,
      lastUsedAtMs,
      blockedCallsCount,
    };
  });

  // Сортировка: 0 = использован в сессии, 1 = включён, 2 = выключен в сессии, 3 = выключен глобально
  const rankOf = (item) => {
    if (item.globalDisabled) return 3;
    if (item.sessionDisabled) return 2;
    if (item.totalUsageCount > 0) return 0;
    return 1;
  };

  enriched.sort((a, b) => {
    const ra = rankOf(a);
    const rb = rankOf(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) {
      if (b.lastUsedAtMs !== a.lastUsedAtMs) return b.lastUsedAtMs - a.lastUsedAtMs;
      if (b.totalUsageCount !== a.totalUsageCount) return b.totalUsageCount - a.totalUsageCount;
    }
    if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? 1 : -1;
    return a.displayName.localeCompare(b.displayName, 'ru');
  });

  const usedInSessionCount = enriched.filter((it) => it.totalUsageCount > 0).length;
  const sessionDisabledCount = enriched.filter((it) => it.sessionDisabled).length;

  return {
    available: true,
    usedInSessionCount,
    sessionDisabledCount,
    totalCount: enriched.length,
    items: enriched,
  };
}

/**
 * Создаёт кэширующий провайдер списка плагинов (TTL 60с).
 * В памяти удерживается только очищенный лёгкий массив без текстов SKILL.md.
 */
export function createPluginsProvider({ lsClient, cacheTtlMs = 60_000, nowFn = () => Date.now() }) {
  let cachedResult = null;
  let cachedKey = '';
  let cachedAtMs = 0;

  return async function getPlugins({ workspacePath = '', forceRefresh = false } = {}) {
    const nowMs = nowFn();
    const normWs = String(workspacePath || '').trim();
    const isFresh =
      !forceRefresh &&
      cachedResult !== null &&
      cachedKey === normWs &&
      nowMs - cachedAtMs < cacheTtlMs;

    if (isFresh) {
      return cachedResult;
    }

    const body = {};
    if (normWs) {
      try {
        body.workspaceUris = [pathToFileURL(path.resolve(normWs)).href];
      } catch {
        // ignore invalid workspace path
      }
    }

    const rpcRes = await lsClient.callRpc('GetAllPlugins', body);
    if (!rpcRes.ok) {
      return {
        available: false,
        items: [],
      };
    }

    const normalized = normalizePluginsResponse(rpcRes.data);
    if (normalized.available) {
      cachedResult = normalized;
      cachedKey = normWs;
      cachedAtMs = nowMs;
    }
    return normalized;
  };
}
