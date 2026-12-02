import crypto from 'node:crypto';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './atomic-json.mjs';
import { clampThresholdPct, DEFAULT_SETTINGS, MAX_THRESHOLD_PCT } from './settings.mjs';

export const VALID_MODES = Object.freeze(['auto', 'prod', 'tickets', 'code', 'chat_docs']);

export const MODE_LABELS = Object.freeze({
  auto: { full: 'Авто', short: 'Авто', hud: 'Авто' },
  prod: { full: '1. Продукт 10★', short: '10★', hud: 'Продукт 10★' },
  tickets: { full: '2. Тикеты', short: 'Тикеты', hud: 'Тикеты' },
  code: { full: '3. Кодинг', short: 'Код', hud: 'Кодинг' },
  chat_docs: { full: '4. Чат / Доки', short: 'Чат/Доки', hud: 'Чат / Доки' },
});

export function getModeLabel(mode, variant = 'hud') {
  const entry = MODE_LABELS[mode] || MODE_LABELS.auto;
  return entry[variant] || entry.hud;
}

export function getSessionsStatePath(dataDir) {
  return path.join(dataDir, 'sessions_state.json');
}

export function getPendingHandoffsPath(dataDir) {
  return path.join(dataDir, 'pending_handoffs.json');
}

export const HANDOFF_INTERRUPT_TTL_MS = 10 * 60 * 1000;
export const PROTECTED_PLUGIN_DIRS = Object.freeze(['antigravity-ru-cockpit']);

export function createDefaultSessionState(defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct) {
  return {
    mode: 'auto',
    lastInjectedMode: '',
    effectiveThresholdPct: clampThresholdPct(defaultThreshold),
    lastPromptedAtPct: 0,
    handoffPromptPending: false,
    handoffInterruptAtMs: 0,
    handoffInterruptInjectedAtMs: 0,
    handoffCompletedAtMs: 0,
    lastAutoContinueUserStepIdx: -1,
    abortedPlanAtStepIdx: -1,
    cockpitAutoOpened: false,
    disabledPlugins: [],
    lastInjectedDisabledPluginsKey: '',
    pluginBlockedCounts: {},
    workspacePath: '',
    suggestedProjectPath: '',
    updatedAt: new Date().toISOString(),
  };
}

export function isHandoffInterruptActive(state, nowMs = Date.now()) {
  const ts = Number(state?.handoffInterruptAtMs || 0);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const age = nowMs - ts;
  return age >= -60_000 && age < HANDOFF_INTERRUPT_TTL_MS;
}

export function loadAllSessionsState(dataDir) {
  const data = readJsonSafe(getSessionsStatePath(dataDir), {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

export function getSessionState(dataDir, conversationId, defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct) {
  const defaults = createDefaultSessionState(defaultThreshold);
  if (!conversationId) return defaults;
  const all = loadAllSessionsState(dataDir);
  const raw = all[conversationId];
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    ...defaults,
    ...raw,
    mode: VALID_MODES.includes(raw.mode) ? raw.mode : 'auto',
    effectiveThresholdPct: clampThresholdPct(raw.effectiveThresholdPct, defaults.effectiveThresholdPct),
  };
}

export function updateSessionState(dataDir, conversationId, patch = {}, defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct) {
  if (!conversationId) {
    return createDefaultSessionState(defaultThreshold);
  }
  const all = loadAllSessionsState(dataDir);
  const current = getSessionState(dataDir, conversationId, defaultThreshold);
  const next = {
    ...current,
    ...patch,
    mode: patch.mode !== undefined && VALID_MODES.includes(patch.mode) ? patch.mode : current.mode,
    effectiveThresholdPct:
      patch.effectiveThresholdPct !== undefined
        ? clampThresholdPct(patch.effectiveThresholdPct, current.effectiveThresholdPct)
        : current.effectiveThresholdPct,
    updatedAt: new Date().toISOString(),
  };
  all[conversationId] = next;
  writeJsonAtomic(getSessionsStatePath(dataDir), all);
  return next;
}

export function setSessionMode(dataDir, conversationId, mode, defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct) {
  if (!VALID_MODES.includes(mode)) {
    throw new Error(`Недопустимый режим беседы: ${String(mode)}`);
  }
  return updateSessionState(dataDir, conversationId, { mode }, defaultThreshold);
}

export function isProtectedPlugin(dirOrName) {
  const norm = String(dirOrName || '').trim().toLowerCase();
  return PROTECTED_PLUGIN_DIRS.includes(norm);
}

export function toggleSessionPlugin(
  dataDir,
  conversationId,
  pluginInfo = {},
  disabled = true,
  defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct,
) {
  const dir = String(pluginInfo.dir || pluginInfo.name || '').trim();
  if (!dir) {
    throw new Error('Не указан идентификатор плагина.');
  }
  if (disabled && (isProtectedPlugin(dir) || isProtectedPlugin(pluginInfo.name))) {
    throw new Error('Нельзя отключить сам «Русский Командный Пульт» в текущей сессии.');
  }
  const current = getSessionState(dataDir, conversationId, defaultThreshold);
  const existingList = Array.isArray(current.disabledPlugins) ? current.disabledPlugins : [];
  const filtered = existingList.filter((item) => String(item?.dir || '').trim() !== dir);

  if (disabled) {
    filtered.push({
      dir,
      name: String(pluginInfo.name || dir).trim(),
      displayName: String(pluginInfo.displayName || pluginInfo.name || dir).trim(),
      localPath: String(pluginInfo.localPath || '').trim(),
      mcpServers: Array.isArray(pluginInfo.mcpServers)
        ? pluginInfo.mcpServers.map((s) => String(s || '').trim()).filter(Boolean)
        : [],
      skills: Array.isArray(pluginInfo.skills)
        ? pluginInfo.skills.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 40)
        : [],
      disabledAtMs: Date.now(),
    });
  }

  return updateSessionState(dataDir, conversationId, { disabledPlugins: filtered }, defaultThreshold);
}

export function incrementSessionPluginBlocked(
  dataDir,
  conversationId,
  pluginDir,
  defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct,
) {
  const dir = String(pluginDir || '').trim();
  if (!conversationId || !dir) return null;
  const current = getSessionState(dataDir, conversationId, defaultThreshold);
  const counts =
    current.pluginBlockedCounts && typeof current.pluginBlockedCounts === 'object'
      ? { ...current.pluginBlockedCounts }
      : {};
  counts[dir] = (Number(counts[dir]) || 0) + 1;
  return updateSessionState(dataDir, conversationId, { pluginBlockedCounts: counts }, defaultThreshold);
}

export function snoozeSessionHandoff(
  dataDir,
  conversationId,
  defaultThreshold = DEFAULT_SETTINGS.handoffThresholdPct,
  stepPct = DEFAULT_SETTINGS.snoozeStepPct,
) {
  const current = getSessionState(dataDir, conversationId, defaultThreshold);
  const nextThreshold = Math.min(MAX_THRESHOLD_PCT, current.effectiveThresholdPct + stepPct);
  return updateSessionState(
    dataDir,
    conversationId,
    {
      effectiveThresholdPct: nextThreshold,
      handoffPromptPending: false,
    },
    defaultThreshold,
  );
}

export function normalizeProjectRoot(projectRoot) {
  if (!projectRoot || typeof projectRoot !== 'string') return '';
  return path.resolve(projectRoot).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function loadPendingHandoffs(dataDir) {
  const data = readJsonSafe(getPendingHandoffsPath(dataDir), { items: [] });
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) {
    return { items: [] };
  }
  return data;
}

export function registerPendingHandoff(dataDir, { projectRoot = '', handoffPath = '', mode = 'auto', sourceConversationId = '' } = {}) {
  const store = loadPendingHandoffs(dataDir);
  const id = crypto.randomUUID();
  const item = {
    id,
    projectRoot: normalizeProjectRoot(projectRoot),
    handoffPath: String(handoffPath || ''),
    mode: VALID_MODES.includes(mode) ? mode : 'auto',
    sourceConversationId: String(sourceConversationId || ''),
    createdAtEpochMs: Date.now(),
    launchingByUiAtMs: 0,
    launchedConversationId: '',
    consumed: false,
  };
  // Оставляем максимум 50 свежих записей в очереди
  store.items = [item, ...store.items].slice(0, 50);
  writeJsonAtomic(getPendingHandoffsPath(dataDir), store);
  return item;
}

export function markPendingHandoffLaunchingByUi(dataDir, handoffId, launchedConversationId = '') {
  const store = loadPendingHandoffs(dataDir);
  let target = null;
  for (const item of store.items) {
    if (handoffId ? item.id === handoffId : !item.consumed) {
      item.launchingByUiAtMs = Date.now();
      if (launchedConversationId) {
        item.launchedConversationId = String(launchedConversationId);
        item.consumed = true;
      }
      target = item;
      break;
    }
  }
  if (target) {
    writeJsonAtomic(getPendingHandoffsPath(dataDir), store);
  }
  return target;
}

export function getActivePendingHandoff(dataDir, projectRoot = '', maxAgeMs = 12 * 3600 * 1000) {
  const store = loadPendingHandoffs(dataDir);
  const normRoot = normalizeProjectRoot(projectRoot);
  const now = Date.now();
  for (const item of store.items) {
    if (item.consumed) continue;
    if (now - Number(item.createdAtEpochMs || 0) > maxAgeMs) continue;
    if (normRoot && item.projectRoot && item.projectRoot !== normRoot) continue;
    return item;
  }
  return null;
}
