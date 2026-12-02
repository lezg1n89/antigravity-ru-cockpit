import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp } from 'sidecar_sdk';
import {
  extractNewConversationId,
  fileUriToLocalPath,
  resolveTargetProjectId,
} from '../../src/handoffs/project-resolver.mjs';
import { parseHandoffHeader, readHandoffText } from '../../src/handoffs/relay.mjs';
import { createCockpitServer } from '../../src/server.mjs';
import {
  flushPendingParentAlertsViaSidecar,
  getPendingParentAlertsPath,
} from '../../src/telemetry/parent-alerts.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Определяет корневую папку данных Antigravity (~/.gemini/antigravity) из окружения sidecar.
 */
function resolveAppDataDir() {
  const execData = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '';
  if (execData) {
    for (let dir = execData; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (path.basename(dir) === 'sidecar_data') {
        return path.dirname(dir);
      }
    }
  }
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

/**
 * Запускает новую беседу через agentapi с поддержкой русского заголовка (--title)
 * и строгой очисткой служебного ANTIGRAVITY_PROJECT_ID сайдкара при отсутствии проекта.
 */
function invokeNewConversation(sidecar, message, { model, projectId, title }) {
  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
  if (exe) {
    const env = { ...process.env };
    if (projectId) {
      env.ANTIGRAVITY_PROJECT_ID = projectId;
    } else {
      // Никогда не наследуем служебный projectId самого сайдкара (antigravity-ru-cockpit/cockpit)!
      delete env.ANTIGRAVITY_PROJECT_ID;
    }
    const args = ['agentapi', 'new-conversation', '--model', model];
    if (title) {
      args.push('--title', String(title).slice(0, 80));
    }
    args.push(message);
    const out = execFileSync(exe, args, { encoding: 'utf8', env });
    return out.trim() ? JSON.parse(out) : {};
  }
  return sidecar.startConversation(message, { model, projectId: projectId || undefined });
}

const appDataDir = resolveAppDataDir();
const dataDir = path.join(appDataDir, 'plugin_data', 'antigravity-ru-cockpit');
const brainDir = path.join(appDataDir, 'brain');
const hudPath = path.join(appDataDir, 'cockpit_hud_status.json');
const appHtmlPath = path.resolve(__dirname, '..', '..', 'ui', 'dist', 'app.html');

const cockpit = createCockpitServer({
  dataDir,
  brainDir,
  hudPath,
  appHtmlPath,
  env: process.env,
});

const sidecar = new SidecarApp();

/**
 * Отдаёт собранный однофайловый app.html со встроенным мостом /preload.js от sidecar_sdk,
 * который пробрасывает точный window.sidecar.conversationId каждой вкладки чата.
 */
sidecar.page('/', () => {
  const rawHtml = fs.readFileSync(appHtmlPath, 'utf8');
  return rawHtml.replace('<head>', '<head>\n  <script src="/preload.js"></script>');
});

/**
 * Единая точка вызова всех действий Пульта из боковой панели конкретной сессии.
 */
sidecar.api('/api/tool', async (data = {}) => {
  const toolName = String(data.name || 'cockpit_get_snapshot');
  const rawArgs = data.arguments && typeof data.arguments === 'object' ? { ...data.arguments } : {};
  const wsUris = Array.isArray(data.workspaceUris) ? data.workspaceUris : [];
  if (!rawArgs.workspacePath && wsUris.length > 0) {
    const wsLocal = fileUriToLocalPath(wsUris[0]);
    if (wsLocal) rawArgs.workspacePath = wsLocal;
  }
  return cockpit.executeTool(toolName, rawArgs);
});

/**
 * Безопасный запуск новой сессии СТРОГО в текущем проекте владельца и на старшей модели.
 */
sidecar.api('/api/start-conversation', async (data = {}) => {
  const message = String(data.message || '').trim();
  if (!message) {
    return { isError: true, error: 'Пустое сообщение старта новой сессии.' };
  }
  const model = String(data.model || 'gemini-4-neon-high');
  const handoffPath = String(data.handoffPath || '').trim();
  const resolvedProjectId = await resolveTargetProjectId({
    explicitProjectId: data.projectId ? String(data.projectId) : '',
    sourceConversationId: data.sourceConversationId ? String(data.sourceConversationId) : '',
    workspaceUris: Array.isArray(data.workspaceUris) ? data.workspaceUris : [],
    handoffPath,
    getConversationMetadata: (cid) => sidecar.getConversationMetadata(cid),
  });

  let title = String(data.title || '').trim();
  if (!title && handoffPath) {
    const readRes = readHandoffText(handoffPath, 4096);
    if (readRes?.ok && readRes.title) {
      title = readRes.title;
    } else {
      const parsed = parseHandoffHeader('', path.basename(handoffPath));
      title = parsed.title || '';
    }
  }

  const started = invokeNewConversation(sidecar, message, {
    model,
    projectId: resolvedProjectId,
    title,
  });
  const newConvId = extractNewConversationId(started);

  return {
    ok: true,
    conversationId: newConvId,
    projectId: resolvedProjectId,
    _meta: {
      'com.google.antigravity/message': {
        conversationId: newConvId,
      },
    },
  };
});

// Фоновая реактивная доставка уведомлений главному агенту об аварийно остановленных субагентах (0 токенов в покое)
let lastCleanAlertsMtimeMs = 0;
const parentAlertWatcher = setInterval(() => {
  try {
    const alertsFile = getPendingParentAlertsPath(dataDir);
    if (!fs.existsSync(alertsFile)) return;
    const st = fs.statSync(alertsFile);
    if (st.mtimeMs === lastCleanAlertsMtimeMs) return;
    const res = flushPendingParentAlertsViaSidecar(dataDir, (parentConvId, text, opts) =>
      sidecar.sendMessage(parentConvId, text, opts),
    );
    if (res.remainingCount === 0) {
      const afterSt = fs.statSync(alertsFile);
      lastCleanAlertsMtimeMs = afterSt.mtimeMs;
    }
  } catch {
    // ошибка разовой доставки повторится на следующем тике или уйдёт через резервный хук
  }
}, 1500);
if (typeof parentAlertWatcher.unref === 'function') {
  parentAlertWatcher.unref();
}

await sidecar.run();
