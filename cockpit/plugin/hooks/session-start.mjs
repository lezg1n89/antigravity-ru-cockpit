import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { consumePendingHandoffForSession } from '../src/handoffs/relay.mjs';
import { ensureDirSync, resolveDataDir } from '../src/state/atomic-json.mjs';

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
 * Основной обработчик перехватчика SessionStart (F-18):
 * - атомарно под файловым локом pending_handoffs.lock захватывает свежую (< 12ч) эстафету проекта;
 * - переносит сохранённый режим беседы (mode) в sessions_state.json новой сессии;
 * - если сессию только что запустила панель через target: "new" (launchingByUiAtMs < 15с),
 *   возвращает {} без повторного впрыска (skipInject: true);
 * - при ручном открытии новой беседы впрыскивает команду чтения файла по context-restore.
 */
export function handleSessionStart(payload = {}, options = {}) {
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : resolveDataDir(process.argv, options.env || process.env);

  const conversationId = String(payload.conversationId || '').trim();
  const workspacePaths = Array.isArray(payload.workspacePaths) ? payload.workspacePaths : [];
  const cwd = String(payload.cwd || '').trim();
  const projectRoot = workspacePaths[0] || cwd || '';

  if (!conversationId) {
    return {};
  }

  const grabbed = consumePendingHandoffForSession(dataDir, {
    conversationId,
    projectRoot,
    workspacePaths,
    nowMs: options.nowMs,
  });

  if (!grabbed.found || grabbed.skipInject) {
    return {};
  }

  const fileName = path.basename(grabbed.handoffPath);

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: `ОБНАРУЖЕНА СВЕЖАЯ ЭСТАФЕТА ХЭНДОФФА ПРОЕКТА: ${grabbed.handoffPath}. Прочитай этот файл по навыку context-restore (все 5 разделов про себя, запомни принятые решения и отброшенные варианты), но НЕ пиши краткую справку по прошлой сессии: выведи одну строку-маячок (файл, папка проекта, ветка Git; предупреждение только при расхождении ветки или коммитов), затем перечисли только незавершённые задачи с открытыми вопросами и дай предложение старта. СТРОГИЙ ЗАПРЕТ: не начинай никакую работу и не меняй файлы автоматически, остановись и дождись ответа владельца.`,
          metadata: {
            user_markdown: `> **Автоподхват эстафеты хэндоффа:** загружаю контекст из \`${fileName}\` по навыку \`context-restore\`...`,
          },
        },
      },
    ],
  };
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const dataDir = resolveDataDir(process.argv, process.env);
  try {
    const payload = await readStdinJson();
    const out = handleSessionStart(payload, { dataDir });
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (err) {
    logHookError(dataDir, 'session-start.mjs', err);
    process.stdout.write('{}\n');
  }
}
