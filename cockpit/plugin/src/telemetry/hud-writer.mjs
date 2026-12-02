import os from 'node:os';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../state/atomic-json.mjs';

export function resolveHudStatusPath(env = process.env) {
  if (env.ANTIGRAVITY_HUD_PATH && env.ANTIGRAVITY_HUD_PATH.trim()) {
    return path.resolve(env.ANTIGRAVITY_HUD_PATH.trim());
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'cockpit_hud_status.json');
}

/**
 * Определяет путь к cockpit_hud_status.json относительно dataDir плагина:
 * - в боевой среде (~/.gemini/antigravity/plugin_data/antigravity-ru-cockpit) -> ~/.gemini/antigravity/cockpit_hud_status.json;
 * - в изолированных автотестах (os.tmpdir) -> внутри тестового dataDir, не трогая живой файл владельца.
 */
export function resolveHudStatusPathFromDataDir(dataDir = '', env = process.env) {
  if (env.ANTIGRAVITY_HUD_PATH && env.ANTIGRAVITY_HUD_PATH.trim()) {
    return path.resolve(env.ANTIGRAVITY_HUD_PATH.trim());
  }
  if (dataDir) {
    const resolved = path.resolve(dataDir);
    const parent = path.dirname(resolved);
    if (path.basename(parent).toLowerCase() === 'plugin_data') {
      return path.join(path.dirname(parent), 'cockpit_hud_status.json');
    }
    return path.join(resolved, 'cockpit_hud_status.json');
  }
  return resolveHudStatusPath(env);
}

/**
 * Атомарно обновляет словарь компактных снимков по conversationId + указатель lastActiveId
 * в ~/.gemini/antigravity/cockpit_hud_status.json (или в переопределённом ANTIGRAVITY_HUD_PATH).
 */
export function writeHudStatus(conversationId, record, options = {}) {
  const hudPath = options.hudPath || resolveHudStatusPath(options.env || process.env);
  const nowMs = Date.now();
  const current = readJsonSafe(hudPath, {
    version: 1,
    lastActiveId: '',
    updatedAtMs: nowMs,
    sessions: {},
  });

  const sessions =
    current && typeof current.sessions === 'object' && !Array.isArray(current.sessions)
      ? { ...current.sessions }
      : {};

  const safeId = String(conversationId || 'default');
  const prevRec = sessions[safeId] || sessions[current?.lastActiveId] || {};

  sessions[safeId] = {
    activeModelFamily:
      record.activeModelFamily === 'claude_gpt'
        ? 'claude_gpt'
        : record.activeModelFamily === 'gemini'
          ? 'gemini'
          : prevRec.activeModelFamily || 'gemini',
    ctxLeftStr: String(record.ctxLeftStr || prevRec.ctxLeftStr || '512k'),
    ctxPct: Number.isFinite(Number(record.ctxPct)) ? Number(record.ctxPct) : Number(prevRec.ctxPct) || 0,
    thresholdPct: Number(record.thresholdPct) || Number(prevRec.thresholdPct) || 70,
    quota5hPct: record.quota5hPct !== undefined ? record.quota5hPct : (prevRec.quota5hPct ?? null),
    quota5hReset:
      record.quota5hReset !== undefined ? String(record.quota5hReset || '') : String(prevRec.quota5hReset || ''),
    quota7dPct: record.quota7dPct !== undefined ? record.quota7dPct : (prevRec.quota7dPct ?? null),
    agentsRunning:
      record.agentsRunning !== undefined ? Number(record.agentsRunning) || 0 : Number(prevRec.agentsRunning) || 0,
    agentsDone:
      record.agentsDone !== undefined ? Number(record.agentsDone) || 0 : Number(prevRec.agentsDone) || 0,
    drainAlert: record.drainAlert !== undefined ? Boolean(record.drainAlert) : Boolean(prevRec.drainAlert),
    modeLabel: String(record.modeLabel || prevRec.modeLabel || 'Авто'),
    updatedAtMs: nowMs,
  };

  // Ограничиваем словарь 50 самыми свежими записями
  const entries = Object.entries(sessions);
  if (entries.length > 50) {
    entries.sort((a, b) => (b[1]?.updatedAtMs || 0) - (a[1]?.updatedAtMs || 0));
    const trimmed = {};
    for (const [k, v] of entries.slice(0, 50)) {
      trimmed[k] = v;
    }
    Object.keys(sessions).forEach((k) => delete sessions[k]);
    Object.assign(sessions, trimmed);
  }

  let autoOpenConvId = current?.autoOpenConvId || '';
  let autoOpenRequestedAtMs = Number(current?.autoOpenRequestedAtMs) || 0;
  if (options.requestAutoOpen) {
    autoOpenConvId = safeId;
    autoOpenRequestedAtMs = nowMs;
  } else if (autoOpenRequestedAtMs > 0 && nowMs - autoOpenRequestedAtMs > 15_000) {
    autoOpenConvId = '';
    autoOpenRequestedAtMs = 0;
  }

  let openSidecarId = current?.openSidecarId || '';
  let openSidecarRequestedAtMs = Number(current?.openSidecarRequestedAtMs) || 0;
  if (options.openSidecarId) {
    openSidecarId = String(options.openSidecarId);
    openSidecarRequestedAtMs = nowMs;
  } else if (openSidecarRequestedAtMs > 0 && nowMs - openSidecarRequestedAtMs > 15_000) {
    openSidecarId = '';
    openSidecarRequestedAtMs = 0;
  }

  const next = {
    version: 1,
    lastActiveId: options.isActive === false && current.lastActiveId ? current.lastActiveId : safeId,
    autoOpenInNewSession:
      options.autoOpenInNewSession !== undefined
        ? Boolean(options.autoOpenInNewSession)
        : current?.autoOpenInNewSession !== false,
    ...(autoOpenConvId ? { autoOpenConvId, autoOpenRequestedAtMs } : {}),
    ...(openSidecarId ? { openSidecarId, openSidecarRequestedAtMs } : {}),
    updatedAtMs: nowMs,
    sessions,
  };

  writeJsonAtomic(hudPath, next);
  return { hudPath, data: next };
}
