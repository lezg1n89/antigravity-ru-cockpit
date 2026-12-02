import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDirSync, readJsonSafe, writeJsonAtomic } from '../state/atomic-json.mjs';
import { resolveTranscriptPath } from './reader.mjs';

export const PARENT_ALERT_DEDUP_TTL_MS = 2 * 3600 * 1000;
export const PARENT_ALERT_MAX_AGE_MS = 12 * 3600 * 1000;
const LOCK_STALE_MS = 10_000;

export function getPendingParentAlertsPath(dataDir) {
  return path.join(dataDir, 'pending_parent_alerts.json');
}

export function getPendingParentAlertsLockPath(dataDir) {
  return path.join(dataDir, 'pending_parent_alerts.lock');
}

function sleepSyncMs(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback busy wait
    }
  }
}

function withParentAlertsLock(dataDir, fn) {
  const lockPath = getPendingParentAlertsLockPath(dataDir);
  ensureDirSync(dataDir);
  const startedAt = Date.now();
  let acquired = false;

  while (!acquired) {
    let fd = null;
    try {
      fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }), 0, 'utf8');
      acquired = true;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          try {
            fs.unlinkSync(lockPath);
          } catch {
            // ignore
          }
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - startedAt >= 2500) {
        break;
      }
      sleepSyncMs(15);
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }
}

function loadAlertsStoreUnlocked(dataDir) {
  const raw = readJsonSafe(getPendingParentAlertsPath(dataDir), { items: [] });
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) {
    return { items: [] };
  }
  return raw;
}

/**
 * Резервный поиск родительской беседы в brainDir, если в шапке субагента не оказалось sender=<uuid>.
 */
export function findParentConversationInBrain(brainDir, subagentId) {
  const normSub = String(subagentId || '').trim().toLowerCase();
  if (!brainDir || !normSub || !fs.existsSync(brainDir)) return '';

  let dirents = [];
  try {
    dirents = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return '';
  }

  const candidates = [];
  for (const d of dirents) {
    if (!d.isDirectory() || d.name.toLowerCase() === normSub) continue;
    const tPath = resolveTranscriptPath(brainDir, d.name);
    if (!tPath) continue;
    try {
      const stat = fs.statSync(tPath);
      candidates.push({ id: d.name.toLowerCase(), tPath, mtimeMs: stat.mtimeMs });
    } catch {
      // ignore
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const cand of candidates.slice(0, 20)) {
    try {
      const text = fs.readFileSync(cand.tPath, 'utf8');
      if (text.toLowerCase().includes(normSub)) {
        return cand.id;
      }
    } catch {
      // ignore
    }
  }
  return '';
}

export function buildParentStopAlertMessage({
  role = 'Фоновый помощник',
  subagentId = '',
  stopReasonRu = 'из-за серии повторяющихся ошибок',
  lastToolAction = '',
  lastErrorSample = '',
}) {
  const cleanRole = String(role || 'Фоновый помощник').trim();
  const idPart = subagentId ? ` (${subagentId})` : '';
  const actionLine = lastToolAction || 'не определено';
  const errLine = lastErrorSample || 'текст ошибки не зафиксирован';
  return [
    `[Предохранитель Пульта] Фоновый помощник «${cleanRole}»${idPart} принудительно остановлен ${stopReasonRu}, чтобы защитить лимит от зацикливания.`,
    `Последнее действие: ${actionLine}`,
    `Последняя ошибка: ${errLine}`,
    'Помощник остановлен и больше не пришлёт отчёт. Не жди его: разбери причину сбоя выше и выполни этот участок сам другим способом, либо перезапусти задачу с исправленными вводными (если сбой вызван нехваткой прав доступа или внешним блокером, сразу сообщи владельцу).',
  ].join('\n');
}

function trySendViaEnvAgentApi(parentId, messageText, env = process.env) {
  const exe = env?.ANTIGRAVITY_AGENTAPI_EXE;
  const lsAddr = env?.ANTIGRAVITY_LS_ADDRESS;
  const csrf = env?.ANTIGRAVITY_CSRF_TOKEN;
  if (!exe || !lsAddr || !csrf || !parentId) {
    return false;
  }
  try {
    execFileSync(
      exe,
      [
        'agentapi',
        'send-message',
        '--title',
        'Предохранитель Пульта: помощник остановлен',
        parentId,
        messageText,
      ],
      {
        encoding: 'utf8',
        env,
        timeout: 2500,
        windowsHide: true,
      },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Регистрирует уведомление для родительского агента об аварийной остановке субагента (с дедупликацией по subagentId)
 * и пытается сразу отправить его, если окружение agentapi активно.
 */
export function enqueueParentSubagentStopAlert(
  dataDir,
  {
    subagentId = '',
    parentId = '',
    brainDir = '',
    role = 'Фоновый помощник',
    stopReasonRu = 'из-за зацикливания на ошибках',
    lastErrorSample = '',
    lastToolAction = '',
    nowMs = Date.now(),
    env = process.env,
    sendMessageFn = null,
  } = {},
) {
  const normSubId = String(subagentId || '').trim().toLowerCase();
  if (!dataDir || !normSubId) {
    return { enqueued: false, deliveredImmediately: false, parentId: '' };
  }

  let resolvedParentId = String(parentId || '').trim().toLowerCase();
  if (!resolvedParentId && brainDir) {
    resolvedParentId = findParentConversationInBrain(brainDir, normSubId);
  }
  if (!resolvedParentId || resolvedParentId === normSubId) {
    return { enqueued: false, deliveredImmediately: false, parentId: '' };
  }

  const messageText = buildParentStopAlertMessage({
    role,
    subagentId: normSubId,
    stopReasonRu,
    lastToolAction,
    lastErrorSample,
  });
  const userMarkdown = `> **Предохранитель Пульта остановил помощника «${String(role || 'Фоновый помощник').trim()}» (${stopReasonRu}).** Детали сбоя переданы главному агенту для перехвата задачи.`;

  const created = withParentAlertsLock(dataDir, () => {
    const store = loadAlertsStoreUnlocked(dataDir);
    const duplicate = store.items.find(
      (it) =>
        it.subagentId === normSubId &&
        nowMs - Number(it.createdAtMs || 0) < PARENT_ALERT_DEDUP_TTL_MS,
    );
    if (duplicate) {
      return null;
    }

    const item = {
      id: crypto.randomUUID(),
      subagentId: normSubId,
      parentId: resolvedParentId,
      role: String(role || 'Фоновый помощник').trim(),
      stopReasonRu,
      lastErrorSample: String(lastErrorSample || ''),
      lastToolAction: String(lastToolAction || ''),
      messageText,
      userMarkdown,
      createdAtMs: nowMs,
      sendingBySidecarAtMs: 0,
      deliveredAtMs: 0,
      deliveryChannel: '',
    };

    store.items = [item, ...store.items].slice(0, 40);
    writeJsonAtomic(getPendingParentAlertsPath(dataDir), store);
    return item;
  });

  if (!created) {
    return { enqueued: false, deliveredImmediately: false, parentId: resolvedParentId };
  }

  // Попытка мгновенной отправки прямо из текущего процесса (если заданы ключи agentapi или передан sendMessageFn)
  let deliveredImmediately = false;
  let channel = '';
  if (typeof sendMessageFn === 'function') {
    try {
      sendMessageFn(resolvedParentId, messageText, {
        title: 'Предохранитель Пульта: помощник остановлен',
      });
      deliveredImmediately = true;
      channel = 'custom_sender';
    } catch {
      deliveredImmediately = false;
    }
  } else if (trySendViaEnvAgentApi(resolvedParentId, messageText, env)) {
    deliveredImmediately = true;
    channel = 'hook_agentapi';
  }

  if (deliveredImmediately) {
    withParentAlertsLock(dataDir, () => {
      const store = loadAlertsStoreUnlocked(dataDir);
      const target = store.items.find((it) => it.id === created.id);
      if (target && !target.deliveredAtMs) {
        target.deliveredAtMs = Date.now();
        target.deliveryChannel = channel;
        writeJsonAtomic(getPendingParentAlertsPath(dataDir), store);
      }
    });
  }

  return {
    enqueued: true,
    deliveredImmediately,
    parentId: resolvedParentId,
    alert: created,
  };
}

/**
 * Вызывается фоновым процессом sidecar каждые 1.5с: находит все недоставленные уведомления
 * и отправляет их через sidecar.sendMessage(parentId, messageText), реактивно пробуждая главного агента.
 */
export function flushPendingParentAlertsViaSidecar(dataDir, sendMessageFn, { nowMs = Date.now() } = {}) {
  if (!dataDir || typeof sendMessageFn !== 'function') return { deliveredCount: 0, remainingCount: 0 };
  const alertsPath = getPendingParentAlertsPath(dataDir);
  if (!fs.existsSync(alertsPath)) return { deliveredCount: 0, remainingCount: 0 };

  const toDeliver = withParentAlertsLock(dataDir, () => {
    const store = loadAlertsStoreUnlocked(dataDir);
    const batch = [];
    let mutated = false;
    for (const it of store.items) {
      if (it.deliveredAtMs > 0) continue;
      if (nowMs - Number(it.createdAtMs || 0) > PARENT_ALERT_MAX_AGE_MS) continue;
      if (it.sendingBySidecarAtMs > 0 && nowMs - it.sendingBySidecarAtMs < 10_000) continue;
      it.sendingBySidecarAtMs = nowMs;
      mutated = true;
      batch.push({ ...it });
    }
    if (mutated) {
      writeJsonAtomic(alertsPath, store);
    }
    return batch;
  });

  let deliveredCount = 0;
  for (const alert of toDeliver) {
    let ok = false;
    try {
      sendMessageFn(alert.parentId, alert.messageText, {
        title: 'Предохранитель Пульта: помощник остановлен',
      });
      ok = true;
    } catch {
      ok = false;
    }

    withParentAlertsLock(dataDir, () => {
      const store = loadAlertsStoreUnlocked(dataDir);
      const target = store.items.find((it) => it.id === alert.id);
      if (!target) return;
      if (ok) {
        target.deliveredAtMs = Date.now();
        target.deliveryChannel = 'sidecar_send_message';
        deliveredCount += 1;
      } else {
        target.sendingBySidecarAtMs = 0;
      }
      writeJsonAtomic(alertsPath, store);
    });
  }

  const remainingCount = loadAlertsStoreUnlocked(dataDir).items.filter(
    (it) => !it.deliveredAtMs && nowMs - Number(it.createdAtMs || 0) <= PARENT_ALERT_MAX_AGE_MS,
  ).length;

  return { deliveredCount, remainingCount };
}

/**
 * Резервный захват уведомлений прямо в перехватчиках PreInvocation / PostInvocation родительской беседы,
 * если родитель уже активен или если фоновый sidecar недоступен (например, в CLI).
 */
export function consumePendingParentAlertsForHook(dataDir, parentConversationId, { nowMs = Date.now() } = {}) {
  const normParent = String(parentConversationId || '').trim().toLowerCase();
  if (!dataDir || !normParent) return [];
  const alertsPath = getPendingParentAlertsPath(dataDir);
  if (!fs.existsSync(alertsPath)) return [];

  const claimed = withParentAlertsLock(dataDir, () => {
    const store = loadAlertsStoreUnlocked(dataDir);
    const matched = [];
    let mutated = false;
    for (const it of store.items) {
      if (it.deliveredAtMs > 0) continue;
      if (String(it.parentId || '').toLowerCase() !== normParent) continue;
      if (nowMs - Number(it.createdAtMs || 0) > PARENT_ALERT_MAX_AGE_MS) continue;
      if (it.sendingBySidecarAtMs > 0 && nowMs - it.sendingBySidecarAtMs < 5_000) continue;
      it.deliveredAtMs = nowMs;
      it.deliveryChannel = 'hook_inject';
      mutated = true;
      matched.push({ ...it });
    }
    if (mutated) {
      writeJsonAtomic(alertsPath, store);
    }
    return matched;
  });

  return claimed.map((it) => ({
    systemMessage: {
      systemMessage: it.messageText,
      metadata: {
        user_markdown: it.userMarkdown,
      },
    },
  }));
}
