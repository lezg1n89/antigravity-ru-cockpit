import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendJsonlSafe } from '../src/state/atomic-json.mjs';
import {
  getSessionState,
  incrementSessionPluginBlocked,
  isHandoffInterruptActive,
  isProtectedPlugin,
} from '../src/state/sessions.mjs';
import { loadSettings } from '../src/state/settings.mjs';
import { unwrapToolArgs } from '../src/telemetry/reader.mjs';
import { runHookSafely } from './_common.mjs';

export const JUNIOR_RE = /(^flash$|^flash_lite$|hydrogen|flash|haiku)/i;
export const ALLOWED_HIGH_HYDROGEN_RE = /^gemini[-_\s]*4[-_\s]*hydrogen(?:[-_\s]*tiered)?[-_\s]*(high|xhigh)$/i;
export const ALLOWED_FLASH_ENUM_RE = /^flash$/i;
export const PRO_DOWNGRADE_TRAP_RE = /^pro$/i;
export const FALLBACK_SENIOR_MODEL = 'gemini-4-neon-high';

/**
 * Проверяет, что видимый пользователю заголовок шага плана или статуса (update_steps / update_focus)
 * написан исключительно латиницей без единой русской буквы (2+ латинских слова от 2 букв).
 * Короткие техметки вроде "TDD" или русские фразы с командами ("Прогнать npm test") пропускаются.
 */
export function isEnglishOnlyUiText(text, minLatinWords = 2) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (/[А-Яа-яЁё]/.test(s)) return false;
  const words = s.match(/[A-Za-z]{2,}/g) || [];
  return words.length >= minLatinWords;
}

export function isForbiddenJuniorModel(
  modelStr,
  { allowHighHydrogen = false, allowFlashTierEnum = false, blockProDowngrade = false } = {},
) {
  const s = String(modelStr || '').trim();
  if (!s) return false;
  if (blockProDowngrade && PRO_DOWNGRADE_TRAP_RE.test(s)) {
    return true;
  }
  if (allowFlashTierEnum && ALLOWED_FLASH_ENUM_RE.test(s)) {
    return false;
  }
  if (allowHighHydrogen && ALLOWED_HIGH_HYDROGEN_RE.test(s)) {
    return false;
  }
  return JUNIOR_RE.test(s);
}

const BROWSER_CTX_RE = /(?:type|type_name|typename|subagent|agent_type)\s*=\s*['"]browser['"]|['"]browser['"]/i;

/**
 * Выбирает старшую модель для swarm(action: "model"), сохраняя активное семейство квот беседы.
 */
export function resolveSeniorModelForSwarm(payloadModelName) {
  const candidate = String(payloadModelName || '').trim();
  if (!candidate || candidate.toLowerCase() === 'auto' || isForbiddenJuniorModel(candidate)) {
    return FALLBACK_SENIOR_MODEL;
  }
  return candidate;
}

/**
 * Возвращает фрагмент аргументов текущего вызова функции `(...)`, в котором находится позиция `offset`,
 * не пересекая границы соседних вызовов.
 */
function extractEnclosingCallSlice(src, offset) {
  let depth = 0;
  let openIdx = -1;
  for (let i = offset - 1; i >= 0; i--) {
    const ch = src[i];
    if (ch === ')') depth += 1;
    else if (ch === '(') {
      if (depth === 0) {
        openIdx = i;
        break;
      }
      depth -= 1;
    }
  }
  if (openIdx === -1) return '';

  depth = 0;
  let closeIdx = src.length;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) {
        closeIdx = i;
        break;
      }
      depth -= 1;
    }
  }
  return src.slice(openIdx, closeIdx + 1);
}

/**
 * Проверяет и санитизирует Python-сценарий run_workflow (args.Script или файл args.ScriptPath):
 * находит модели уровня Haiku/Flash вне явных вызовов агента "browser" и заменяет их на "inherit".
 */
export function inspectAndSanitizeWorkflowScript(scriptSource) {
  if (typeof scriptSource !== 'string' || !scriptSource) {
    return { changed: false, sanitized: scriptSource || '', foundModels: [] };
  }

  const foundModels = [];
  let changed = false;

  // Проверяем строковые литералы внутри Python-кода, разрешая enum "flash" (= Hydrogen High) и явный Hydrogen High/XHigh, но блокируя pro (= ловушка Hydrogen XHigh), flash_lite/haiku/3.8-flash/слабый Hydrogen
  const sanitized = scriptSource.replace(/(['"])([^'"\r\n]+)\1/g, (fullMatch, quote, value, offset, src) => {
    const trimmed = value.trim();
    if (!isForbiddenJuniorModel(trimmed, { allowHighHydrogen: true, allowFlashTierEnum: true, blockProDowngrade: true })) {
      return fullMatch;
    }

    const lineStart = src.lastIndexOf('\n', offset) + 1;
    const lineEndRaw = src.indexOf('\n', offset);
    const lineEnd = lineEndRaw === -1 ? src.length : lineEndRaw;
    const currentLine = src.slice(lineStart, lineEnd);

    // Пропускаем комментарии
    if (/^\s*#/.test(currentLine)) {
      return fullMatch;
    }

    // Исключение browser действует только внутри ЭТОГО же вызова `(...)` или этой же строки
    const callSlice = extractEnclosingCallSlice(src, offset);
    if (
      BROWSER_CTX_RE.test(currentLine) ||
      (callSlice && /(?:type|type_name|typename|subagent|agent_type)\s*=\s*['"]browser['"]/i.test(callSlice))
    ) {
      return fullMatch;
    }

    // Подстраховка: не трогаем случайные слова в длинных человеческих фразах, только идентификаторы моделей / аргументы model=...
    const prefix = src.slice(Math.max(0, offset - 30), offset);
    const isModelAssign = /(?:model|Model)\s*[:=]\s*$/i.test(prefix);
    const looksLikeModelId = /^[a-z0-9._/-]+$/i.test(trimmed) && trimmed.length <= 64;
    if (!isModelAssign && !looksLikeModelId) {
      return fullMatch;
    }

    changed = true;
    foundModels.push(trimmed);
    return `${quote}inherit${quote}`;
  });

  return { changed, sanitized, foundModels };
}

function recordGuardHit(dataDir, { conversationId, tool, role, originalModel, replacedWith }) {
  appendJsonlSafe(path.join(dataDir, 'guard_events.jsonl'), {
    ts: new Date().toISOString(),
    conversationId: String(conversationId || ''),
    tool,
    role: String(role || ''),
    originalModel: String(originalModel || ''),
    replacedWith: String(replacedWith || ''),
  });
}

function normalizeSlashLower(p) {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function findDisabledPluginMatchForTool(toolName, args = {}, disabledPlugins = []) {
  if (!Array.isArray(disabledPlugins) || disabledPlugins.length === 0) return null;
  const tool = String(toolName || '').trim().toLowerCase();

  if (tool === 'read_file') {
    const rawPath = String(args.Path || args.path || args.TargetFile || args.filePath || '').trim();
    if (!rawPath) return null;
    const normFile = normalizeSlashLower(rawPath);
    for (const dp of disabledPlugins) {
      if (!dp || typeof dp !== 'object') continue;
      const dir = String(dp.dir || '').trim();
      const name = String(dp.name || '').trim();
      if (isProtectedPlugin(dir) || isProtectedPlugin(name)) continue;

      const normPluginPath = normalizeSlashLower(dp.localPath);
      if (normPluginPath && (normFile === normPluginPath || normFile.startsWith(`${normPluginPath}/`))) {
        return { plugin: dp, kind: 'skill_or_file', target: path.basename(rawPath) };
      }
      if (dir && normFile.includes(`/plugins/${dir.toLowerCase()}/`)) {
        return { plugin: dp, kind: 'skill_or_file', target: path.basename(rawPath) };
      }
      if (name && normFile.includes(`/plugins/${name.toLowerCase()}/`)) {
        return { plugin: dp, kind: 'skill_or_file', target: path.basename(rawPath) };
      }
    }
    return null;
  }

  if (tool === 'call_mcp_tool' || tool === 'read_resource' || tool === 'list_resources') {
    const serverName = String(args.ServerName || args.serverName || '').trim().toLowerCase();
    if (!serverName || serverName.includes('antigravity-ru-cockpit')) return null;
    for (const dp of disabledPlugins) {
      if (!dp || typeof dp !== 'object') continue;
      const dir = String(dp.dir || '').trim().toLowerCase();
      const name = String(dp.name || '').trim().toLowerCase();
      if (isProtectedPlugin(dir) || isProtectedPlugin(name)) continue;

      const mcpList = Array.isArray(dp.mcpServers)
        ? dp.mcpServers.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
        : [];
      const candidates = new Set([dir, name, ...mcpList].filter(Boolean));
      for (const s of mcpList) {
        if (dir) candidates.add(`${dir}_${s}`);
        if (name) candidates.add(`${name}_${s}`);
      }
      const matched =
        candidates.has(serverName) ||
        (dir && serverName.startsWith(`${dir}_`)) ||
        (name && serverName.startsWith(`${name}_`));
      if (matched) {
        return { plugin: dp, kind: 'mcp', target: String(args.ToolName || args.toolName || serverName) };
      }
    }
    return null;
  }

  if (tool.startsWith('mcp_')) {
    if (tool.startsWith('mcp_antigravity-ru-cockpit_')) return null;
    for (const dp of disabledPlugins) {
      if (!dp || typeof dp !== 'object') continue;
      const dir = String(dp.dir || '').trim().toLowerCase();
      const name = String(dp.name || '').trim().toLowerCase();
      if (isProtectedPlugin(dir) || isProtectedPlugin(name)) continue;
      if ((dir && tool.startsWith(`mcp_${dir}_`)) || (name && tool.startsWith(`mcp_${name}_`))) {
        return { plugin: dp, kind: 'mcp', target: tool };
      }
    }
  }

  return null;
}

/**
 * Обработчик PreToolUse «Сторож младших моделей» (F-22) и тумблера плагинов сессии:
 * 1) invoke_subagent / swarm / run_workflow (контроль моделей + стоп при экстренном хэндоффе);
 * 2) read_file / call_mcp_tool / read_resource / list_resources / mcp_* (блокировка отключённых в сессии плагинов).
 */
export function handlePreToolGuard(payload = {}, { dataDir } = {}) {
  const toolCall = payload.toolCall || {};
  const toolName = String(toolCall.name || '').trim().toLowerCase();
  const args = unwrapToolArgs(toolCall.args || {});
  const conversationId = String(payload.conversationId || '');
  const isDelegationTool =
    toolName === 'invoke_subagent' || toolName === 'swarm' || toolName === 'run_workflow';

  if (conversationId && dataDir) {
    const settings = loadSettings(dataDir);
    const state = getSessionState(dataDir, conversationId, settings.handoffThresholdPct);

    // При нажатой кнопке экстренного хэндоффа блокируем запуск новых фоновых помощников по инерции
    if (isDelegationTool && isHandoffInterruptActive(state)) {
      return {
        decision: 'deny',
        reason:
          'Владелец нажал кнопку хэндоффа: запуск новых помощников остановлен. Немедленно сохрани контекст по навыку context-save и вызови cockpit_register_handoff.',
      };
    }

    // Тумблер отключения плагинов в текущей сессии: блокируем чтение его навыков и вызовы его MCP
    if (!isDelegationTool && Array.isArray(state.disabledPlugins) && state.disabledPlugins.length > 0) {
      const hit = findDisabledPluginMatchForTool(toolName, args, state.disabledPlugins);
      if (hit) {
        incrementSessionPluginBlocked(dataDir, conversationId, hit.plugin.dir, settings.handoffThresholdPct);
        const label = hit.plugin.displayName || hit.plugin.name || hit.plugin.dir;
        return {
          decision: 'deny',
          reason: `Плагин «${label}» отключён владельцем в этой сессии через тумблер Пульта. Не читай его навыки и не вызывай его инструменты, пока владелец снова не включит его.`,
        };
      }
    }
  }

  // Канал 0: Сторож русского языка для видимых планов (update_steps) и статуса фокуса (update_focus)
  if (toolName === 'update_steps') {
    let rawSteps = args.steps;
    if (typeof rawSteps === 'string') {
      try {
        rawSteps = JSON.parse(rawSteps);
      } catch {
        rawSteps = null;
      }
    }
    if (Array.isArray(rawSteps)) {
      const badTitles = rawSteps
        .map((s) => (s && typeof s.title === 'string' ? s.title.trim() : ''))
        .filter((t) => isEnglishOnlyUiText(t, 2));
      if (badTitles.length > 0) {
        return {
          decision: 'deny',
          reason: `Пункты плана update_steps видны владельцу в чате и Пульте — перепиши их строго на русском языке (обнаружен английский: «${badTitles[0]}») и повтори вызов.`,
        };
      }
    }
    return { decision: 'allow' };
  }

  if (toolName === 'update_focus') {
    let focusText = typeof args.focus === 'string' ? args.focus.trim() : '';
    if (focusText.startsWith('"') && focusText.endsWith('"')) {
      try {
        const parsed = JSON.parse(focusText);
        if (typeof parsed === 'string') focusText = parsed.trim();
      } catch {
        // Оставляем исходную строку
      }
    }
    if (isEnglishOnlyUiText(focusText, 2)) {
      return {
        decision: 'deny',
        reason: `Статус update_focus виден владельцу в чате и Пульте — перепиши его строго на русском языке (обнаружен английский: «${focusText}») и повтори вызов.`,
      };
    }
    return { decision: 'allow' };
  }

  // Канал 1: invoke_subagent (разрешён Model: "flash" = Hydrogen High; перехватываются pro -> ловушка Hydrogen XHigh, flash_lite/haiku/3.8-flash/слабый Hydrogen)
  if (toolName === 'invoke_subagent') {
    const typeName = String(args.TypeName || args.typeName || '').trim();
    const model = String(args.Model || args.model || '').trim();

    if (typeName.toLowerCase() === 'browser') {
      return { decision: 'allow' };
    }

    if (
      model &&
      isForbiddenJuniorModel(model, {
        allowHighHydrogen: true,
        allowFlashTierEnum: true,
        blockProDowngrade: true,
      })
    ) {
      recordGuardHit(dataDir, {
        conversationId,
        tool: 'invoke_subagent',
        role: args.Role || typeName || 'subagent',
        originalModel: model,
        replacedWith: 'inherit',
      });
      return {
        decision: 'allow',
        overwrite: { Model: 'inherit' },
      };
    }

    return { decision: 'allow' };
  }

  // Канал 2: swarm (action: add и action: model — разрешён явный gemini-4-hydrogen-high / xhigh для механики)
  if (toolName === 'swarm') {
    const action = String(args.action || '').trim().toLowerCase();
    const model = String(args.model || '').trim();

    if (action === 'add' && model && isForbiddenJuniorModel(model, { allowHighHydrogen: true })) {
      recordGuardHit(dataDir, {
        conversationId,
        tool: 'swarm',
        role: args.name || 'swarm-worker',
        originalModel: model,
        replacedWith: 'inherit',
      });
      return {
        decision: 'allow',
        overwrite: { model: '' },
      };
    }

    if (action === 'model' && model && isForbiddenJuniorModel(model, { allowHighHydrogen: true })) {
      const seniorModel = resolveSeniorModelForSwarm(payload.modelName);
      recordGuardHit(dataDir, {
        conversationId,
        tool: 'swarm',
        role: args.name || 'swarm-member',
        originalModel: model,
        replacedWith: seniorModel,
      });
      return {
        decision: 'allow',
        overwrite: { model: seniorModel },
      };
    }

    return { decision: 'allow' };
  }

  // Канал 3: run_workflow (Script и ScriptPath)
  if (toolName === 'run_workflow') {
    const inlineScript = typeof args.Script === 'string' ? args.Script : '';
    if (inlineScript) {
      const res = inspectAndSanitizeWorkflowScript(inlineScript);
      if (res.changed) {
        recordGuardHit(dataDir, {
          conversationId,
          tool: 'run_workflow',
          role: args.Description || 'inline-workflow',
          originalModel: res.foundModels.join(', '),
          replacedWith: 'inherit',
        });
        return {
          decision: 'allow',
          overwrite: { Script: res.sanitized },
        };
      }
      return { decision: 'allow' };
    }

    const scriptPathRaw = typeof args.ScriptPath === 'string' ? args.ScriptPath.trim() : '';
    if (scriptPathRaw) {
      const baseDir = String(args.Cwd || payload.cwd || process.cwd());
      const resolvedPath = path.isAbsolute(scriptPathRaw)
        ? scriptPathRaw
        : path.resolve(baseDir, scriptPathRaw);
      if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()) {
        const content = fs.readFileSync(resolvedPath, 'utf8');
        const res = inspectAndSanitizeWorkflowScript(content);
        if (res.changed) {
          recordGuardHit(dataDir, {
            conversationId,
            tool: 'run_workflow',
            role: path.basename(resolvedPath),
            originalModel: res.foundModels.join(', '),
            replacedWith: 'DENY',
          });
          return {
            decision: 'deny',
            reason:
              'Сторож моделей заблокировал запуск workflow с младшей моделью уровня Haiku/Flash. Замени модель в файле скрипта на inherit или старшую модель.',
          };
        }
      }
    }

    return { decision: 'allow' };
  }

  return { decision: 'allow' };
}

const isDirect =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirect) {
  runHookSafely('pre-tool-guard', { decision: 'allow' }, handlePreToolGuard);
}
