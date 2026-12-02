import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { InMemoryTransport } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';

import { createCockpitServer, APP_RESOURCE_URI, MAX_STRUCTURED_CONTENT_BYTES } from '../plugin/src/server.mjs';
import { writeJsonAtomic, readJsonSafe } from '../plugin/src/state/atomic-json.mjs';
import { copyPathToClipboard } from '../plugin/src/state/clipboard.mjs';
import { getSessionState, setSessionMode, snoozeSessionHandoff } from '../plugin/src/state/sessions.mjs';
import { loadSettings, saveSettings } from '../plugin/src/state/settings.mjs';
import { calculateContextMetrics, DEFAULT_CTX_MAX, detectActiveModelFamily } from '../plugin/src/telemetry/context.mjs';
import { writeHudStatus } from '../plugin/src/telemetry/hud-writer.mjs';
import {
  listRecentSessions,
  resolveTranscriptPath,
  TranscriptReader,
  unwrapToolArgs,
} from '../plugin/src/telemetry/reader.mjs';
import { calculateXray, hamiltonRound100 } from '../plugin/src/telemetry/xray.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugin');

function makeTempDir(prefix = 'cockpit-t02-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeNestedTranscript(brainDir, convId, lines, fullLines = null) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const tPath = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(tPath, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n', 'utf8');
  if (fullLines) {
    const fPath = path.join(logsDir, 'transcript_full.jsonl');
    fs.writeFileSync(
      fPath,
      fullLines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n',
      'utf8',
    );
  }
  return tPath;
}

describe('Тикет 02: Манифест плагина, ассеты и собранный однофайловый UI', () => {
  it('plugin.json, mcp_config.json и assets/logo.svg соответствуют официальному контракту плагина', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    const allowedKeys = new Set([
      'name',
      'displayName',
      'description',
      'logo',
      'suggestedPrompts',
      'version',
      'author',
      'homepage',
      'repository',
      'disabled',
    ]);
    for (const key of Object.keys(manifest)) {
      assert.ok(allowedKeys.has(key), `Обнаружено недопустимое поле верхнего уровня в plugin.json: ${key}`);
    }
    assert.equal(manifest.name, 'antigravity-ru-cockpit');
    assert.equal(manifest.displayName, 'Русский Командный Пульт');
    assert.equal(manifest.logo, 'assets/logo.svg');
    assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length === 3);

    const mcpConfig = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
    const serverKeys = Object.keys(mcpConfig.mcpServers || {});
    assert.equal(serverKeys.length, 1);
    const serverKey = serverKeys[0];
    assert.equal(serverKey, 'ui', 'Ключ MCP-сервера обязан быть коротким (ui), чтобы полное имя mcp_<plugin>_<srv>_<tool> укладывалось в 64 символа');
    const serverCfg = mcpConfig.mcpServers[serverKey];
    assert.equal(serverCfg.command, 'node');
    assert.ok(serverCfg.args.some((a) => a.includes('${PLUGIN_ROOT}/src/server.mjs')));
    assert.ok(serverCfg.args.some((a) => a.includes('${PLUGIN_DATA}')));
    assert.equal(serverCfg.env.PLUGIN_DATA, '${PLUGIN_DATA}');

    const logoSvg = fs.readFileSync(path.join(PLUGIN_ROOT, 'assets', 'logo.svg'), 'utf8');
    assert.match(logoSvg, /viewBox="0 0 128 128"/);
    assert.match(logoSvg, /width="128"/);
    assert.match(logoSvg, /height="128"/);
  });

  it('собранный plugin/ui/dist/app.html существует, меньше 512 КБ и не содержит внешних скриптов/стилей', () => {
    const appHtmlPath = path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html');
    assert.ok(fs.existsSync(appHtmlPath), 'Файл plugin/ui/dist/app.html не найден — выполните npm run build:ui');
    const html = fs.readFileSync(appHtmlPath, 'utf8');
    const byteSize = Buffer.byteLength(html, 'utf8');

    assert.ok(byteSize > 10_000, 'app.html подозрительно мал — похоже, SDK не вшит');
    assert.ok(byteSize < 512 * 1024, `app.html превышает 512 КБ: ${byteSize} байт`);
    assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i, 'В app.html не должно быть внешних <script src>');
    assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i, 'В app.html не должно быть внешних <link href>');
    assert.match(html, /@container\s+cockpit/, 'Ожидалась адаптивная сетка @container cockpit');
    assert.match(html, /scrollbar-color:/, 'Ожидалась стилизация тонкого скроллбара Windows 11');
    assert.match(html, /Режим просмотра другой сессии/);
    assert.match(html, /Память сессии \(512k\)/);
  });
});

describe('Тикет 02: Парсер transcript.jsonl (reader.mjs)', () => {
  it('resolveTranscriptPath сначала выбирает .system_generated/logs/transcript.jsonl, а затем плоский fallback', () => {
    const tmp = makeTempDir();
    try {
      const convBoth = '11111111-1111-4111-8111-111111111111';
      const nestedPath = writeNestedTranscript(tmp, convBoth, [{ type: 'USER_INPUT', content: 'hi' }]);
      fs.writeFileSync(path.join(tmp, convBoth, 'transcript.jsonl'), '{}\n', 'utf8');
      assert.equal(resolveTranscriptPath(tmp, convBoth), nestedPath);

      const convFlat = '22222222-2222-4222-8222-222222222222';
      fs.mkdirSync(path.join(tmp, convFlat), { recursive: true });
      const flatPath = path.join(tmp, convFlat, 'transcript.jsonl');
      fs.writeFileSync(flatPath, '{}\n', 'utf8');
      assert.equal(resolveTranscriptPath(tmp, convFlat), flatPath);

      assert.equal(resolveTranscriptPath(tmp, 'non-existent-id'), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('unwrapToolArgs корректно распаковывает двойную сериализацию JSON в tool_calls[].args', () => {
    const rawArgs = {
      steps: '[{"title":"Шаг 1","status":"in_progress"},{"title":"Шаг 2","status":"pending"}]',
      Model: '"inherit"',
      nestedObj: '{"foo":42,"bar":"привет"}',
      plainText: 'Обычная русская строка без JSON',
      brokenJson: '[невалидный json',
      count: 7,
    };
    const unwrapped = unwrapToolArgs(rawArgs);
    assert.ok(Array.isArray(unwrapped.steps));
    assert.equal(unwrapped.steps.length, 2);
    assert.equal(unwrapped.steps[0].status, 'in_progress');
    assert.equal(unwrapped.Model, 'inherit');
    assert.deepEqual(unwrapped.nestedObj, { foo: 42, bar: 'привет' });
    assert.equal(unwrapped.plainText, 'Обычная русская строка без JSON');
    assert.equal(unwrapped.brokenJson, '[невалидный json');
    assert.equal(unwrapped.count, 7);
  });

  it('readIncremental: дочитывает хвост, отбрасывает оборванную строку без \\n, переживает битую строку и сброс /compact', () => {
    const tmp = makeTempDir();
    try {
      const convId = '33333333-3333-4333-8333-333333333333';
      const scratchRoot = path.join(tmp, 'scratch');
      const createdProjDir = path.join(scratchRoot, 'demo-project-ru');
      fs.mkdirSync(createdProjDir, { recursive: true });

      const step1 = {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-11-23T18:00:00Z',
        content: 'Собери новый проект',
      };
      const step2 = {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-11-23T18:00:05Z',
        model: 'gemini-4-carbon-high',
        input_tokens: 150000,
        cache_read_tokens: 200000,
        output_tokens: 34000,
        content: 'Создаю файл проекта.',
        tool_calls: [
          {
            name: 'write_file',
            args: {
              Path: JSON.stringify(path.join(createdProjDir, 'README.md')),
            },
          },
        ],
      };

      const tPath = writeNestedTranscript(tmp, convId, [step1, '{broken_json_line', step2]);
      // Допишем оборванную строку БЕЗ перевода строки \n
      const partialLine = JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-11-23T18:00:10Z',
        input_tokens: 100000,
        cache_read_tokens: 300000,
        output_tokens: 10000,
        content: 'Второй шаг',
      });
      const halfA = partialLine.slice(0, 45);
      const halfB = partialLine.slice(45) + '\n';
      fs.appendFileSync(tPath, halfA, 'utf8');

      const reader = new TranscriptReader({ scratchRoot });
      const e1 = reader.readIncremental(tmp, convId);
      assert.equal(e1.corruptedLinesCount, 1);
      assert.equal(e1.totalStepsCount, 2);
      assert.equal(e1.lastPlanner.inputTokens, 150000);
      assert.equal(e1.suggestedProjectPath, path.resolve(createdProjDir));
      const offsetBeforeComplete = e1.lastValidByteOffset;

      // Завершаем запись оборванной строки символом \n
      fs.appendFileSync(tPath, halfB, 'utf8');
      const e2 = reader.readIncremental(tmp, convId);
      assert.ok(e2.lastValidByteOffset > offsetBeforeComplete);
      assert.equal(e2.totalStepsCount, 3);
      assert.equal(e2.corruptedLinesCount, 1);
      assert.equal(e2.lastPlanner.cacheReadTokens, 300000);

      // Имитация /compact: файл уменьшился и переписан с меньшим объёмом контекста
      const compactedStep = {
        step_index: 0,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-11-23T18:05:00Z',
        input_tokens: 20000,
        cache_read_tokens: 45000,
        output_tokens: 5000,
        content: 'После сжатия',
      };
      fs.writeFileSync(tPath, JSON.stringify(compactedStep) + '\n', 'utf8');
      const e3 = reader.readIncremental(tmp, convId);
      assert.equal(e3.totalStepsCount, 1);
      assert.equal(e3.corruptedLinesCount, 0);
      const ctxAfterCompact = calculateContextMetrics(e3);
      assert.equal(ctxAfterCompact.ctxUsed, 70000);
      assert.equal(ctxAfterCompact.ctxLeft, 442000);
      assert.equal(ctxAfterCompact.ctxUsedPct, 13.7);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 02: Расчёт контекста 512k (context.mjs) и Рентгена (xray.mjs)', () => {
  it('корректно считает пустую и заполненную сессии из 512 000 токенов', () => {
    const empty = calculateContextMetrics(null);
    assert.equal(empty.isEmpty, true);
    assert.equal(empty.ctxUsed, 0);
    assert.equal(empty.ctxLeft, DEFAULT_CTX_MAX);
    assert.equal(empty.ctxUsedPct, 0);
    assert.equal(empty.ctxLeftStr, '512k');
    assert.equal(empty.ctxMaxStr, '512k');

    const filled = calculateContextMetrics({
      lastPlanner: {
        inputTokens: 44000,
        cacheReadTokens: 320000,
        outputTokens: 20000,
        model: 'claude-opus-5-5-high',
      },
    });
    assert.equal(filled.isEmpty, false);
    assert.equal(filled.ctxUsed, 384000);
    assert.equal(filled.ctxLeft, 128000);
    assert.equal(filled.ctxUsedPct, 75);
    assert.equal(filled.ctxLeftStr, '128k');
    assert.equal(filled.ctxMaxStr, '512k');
    assert.equal(detectActiveModelFamily(filled.model), 'claude_gpt');
    assert.equal(detectActiveModelFamily('gemini-4-carbon-high'), 'gemini');

    const withCompactions = calculateContextMetrics({
      plannerSteps: [
        { stepIndex: 10, inputTokens: 120000, cacheReadTokens: 0 },
        { stepIndex: 20, inputTokens: 12000, cacheReadTokens: 500093 },
        { stepIndex: 21, inputTokens: 34028, cacheReadTokens: 0 },
      ],
      lastPlanner: { inputTokens: 34028, cacheReadTokens: 0, outputTokens: 1000, model: 'gemini-4-carbon-high' },
    });
    assert.equal(withCompactions.compactionsCount, 1);
    assert.equal(withCompactions.lastCompaction.fromStr, '512k');
    assert.equal(withCompactions.lastCompaction.toStr, '34k');
  });

  it('hamiltonRound100 и calculateXray всегда дают сумму строго 100% и уточняют усечённые строки по transcript_full.jsonl', () => {
    const cases = [
      [1, 1, 1, 0],
      [1, 1, 1, 1],
      [0, 0, 0, 0],
      [33.33, 33.33, 33.33, 0.01],
      [100000, 1234, 56789, 234567],
      [0, 1, 2, 3],
    ];
    for (const weights of cases) {
      const rounded = hamiltonRound100(weights);
      const sum = rounded.reduce((a, b) => a + b, 0);
      assert.equal(sum, 100, `Сумма Гамильтона не равна 100 для ${JSON.stringify(weights)}: ${JSON.stringify(rounded)}`);
    }

    // Проверка уточнения длины усечённой строки по transcript_full.jsonl
    const tmp = makeTempDir();
    try {
      const convId = '44444444-4444-4444-8444-444444444444';
      const userStep = {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: 'Прочитай большой лог',
      };
      const planner1 = {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        input_tokens: 15000,
        cache_read_tokens: 0,
        output_tokens: 1000,
        content: 'Читаю лог',
      };
      const toolStepCompact = {
        step_index: 2,
        source: 'SYSTEM',
        type: 'GENERIC',
        content: 'короткое превью...',
        truncated_fields: ['content'],
      };
      const toolStepFull = {
        step_index: 2,
        source: 'SYSTEM',
        type: 'GENERIC',
        content: 'ЛОГ_ТЕРМИНАЛА_'.repeat(5000),
      };
      const planner2 = {
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        input_tokens: 100000,
        cache_read_tokens: 200000,
        output_tokens: 5000,
        content: 'Готово',
      };

      writeNestedTranscript(
        tmp,
        convId,
        [userStep, planner1, toolStepCompact, planner2],
        [userStep, planner1, toolStepFull, planner2],
      );

      const reader = new TranscriptReader();
      const entry = reader.readIncremental(tmp, convId);
      const ctx = calculateContextMetrics(entry);
      const xray = calculateXray(entry, ctx);

      assert.equal(xray.rulesPct + xray.userPct + xray.modelPct + xray.toolsPct, 100);
      assert.ok(xray.toolsPct >= 80, `Ожидалась преобладающая доля toolsPct после учёта transcript_full.jsonl, получили ${xray.toolsPct}%`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 02: Состояние, HUD и копирование русского пути с пробелами (clipboard.mjs)', () => {
  it('атомарно хранит настройки, режимы, snooze и HUD-словарь без временных файлов', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'plugin-data');
      const saved = saveSettings(dataDir, { handoffThresholdPct: 65 });
      assert.equal(saved.handoffThresholdPct, 65);
      assert.equal(loadSettings(dataDir).handoffThresholdPct, 65);

      // Защита границ 20..95
      assert.equal(saveSettings(dataDir, { handoffThresholdPct: 5 }).handoffThresholdPct, 20);
      assert.equal(saveSettings(dataDir, { handoffThresholdPct: 99 }).handoffThresholdPct, 95);

      setSessionMode(dataDir, 'sess-1', 'chat_docs', 50);
      assert.equal(getSessionState(dataDir, 'sess-1', 50).mode, 'chat_docs');

      const snoozed1 = snoozeSessionHandoff(dataDir, 'sess-1', 50, 10);
      assert.equal(snoozed1.effectiveThresholdPct, 60);

      const hudPath = path.join(tmp, 'cockpit_hud_status.json');
      writeHudStatus(
        'sess-1',
        {
          activeModelFamily: 'gemini',
          ctxLeftStr: '616k',
          ctxPct: 38.4,
          thresholdPct: 60,
          modeLabel: 'Чат / Доки',
        },
        { hudPath },
      );
      const hud = readJsonSafe(hudPath, null);
      assert.equal(hud.lastActiveId, 'sess-1');
      assert.equal(hud.sessions['sess-1'].ctxLeftStr, '616k');
      assert.equal(hud.sessions['sess-1'].modeLabel, 'Чат / Доки');

      // Проверяем отсутствие остаточных *.tmp.* файлов
      const leftover = fs.readdirSync(dataDir).filter((f) => f.includes('.tmp.'));
      assert.equal(leftover.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('copyPathToClipboard копирует локальный путь с кириллицей и пробелами в буфер обмена Windows', () => {
    const tmp = makeTempDir();
    try {
      const ruDir = path.join(tmp, 'Проект Тест с пробелами 2026');
      fs.mkdirSync(ruDir, { recursive: true });

      // Проверяем точность вызова PowerShell с AGY_CLIP_PATH независимо от блокировки экрана
      let capturedCall = null;
      const mockRes = copyPathToClipboard(ruDir, {
        execFileSync: (file, args, opts) => {
          capturedCall = { file, args, envPath: opts?.env?.AGY_CLIP_PATH };
          return '';
        },
      });
      assert.equal(mockRes.ok, true);
      assert.equal(mockRes.copiedPath, path.resolve(ruDir));
      assert.equal(capturedCall.file, 'powershell.exe');
      assert.equal(capturedCall.envPath, path.resolve(ruDir));
      assert.ok(capturedCall.args.some((a) => a.includes('Set-Clipboard')));

      // Проверяем, заблокирован ли сейчас рабочий стол Windows (LogonUI.exe закрывает OpenClipboard)
      let isDesktopLocked = false;
      try {
        const lockCheck = execFileSync(
          'powershell.exe',
          ['-NoProfile', '-Command', "if (Get-Process -Name LogonUI -ErrorAction SilentlyContinue) { 'LOCKED' } else { 'UNLOCKED' }"],
          { encoding: 'utf8', windowsHide: true, timeout: 4000 },
        ).trim();
        isDesktopLocked = lockCheck === 'LOCKED';
      } catch {
        isDesktopLocked = false;
      }

      const res = copyPathToClipboard(ruDir);
      if (isDesktopLocked && !res.ok) {
        // На заблокированном рабочем столе Windows (LogonUI.exe) ОС возвращает Access denied в OpenClipboard —
        // функция обязана вернуть безопасный ответ без выброса исключения
        assert.equal(res.ok, false);
        assert.ok(res.reasonCode === 'CLIPBOARD_LOCKED' || res.reasonCode === 'CLIPBOARD_ERROR');
        assert.ok(typeof res.error === 'string' && res.error.length > 0);
      } else {
        assert.equal(res.ok, true, res.error || 'Ожидался успех копирования');
        assert.equal(res.copiedPath, path.resolve(ruDir));

        // Проверяем реальное содержимое буфера обмена Windows через PowerShell (вывод в Base64 UTF-8)
        const clipB64 = execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-Command',
            '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes((Get-Clipboard -Raw).Trim()))',
          ],
          { encoding: 'utf8', windowsHide: true },
        ).trim();
        const clipValue = Buffer.from(clipB64, 'base64').toString('utf8');
        assert.equal(clipValue, path.resolve(ruDir));
      }

      // Проверка безопасного ответа при имитации блокировки OpenClipboard
      const lockedMock = copyPathToClipboard(ruDir, {
        execFileSync: () => {
          const e = new Error('Requested Clipboard operation did not succeed. Access is denied (OpenClipboard)');
          throw e;
        },
      });
      assert.equal(lockedMock.ok, false);
      assert.equal(lockedMock.reasonCode, 'CLIPBOARD_LOCKED');

      // Отказ для несуществующего пути
      const bad = copyPathToClipboard(path.join(tmp, 'does-not-exist-dir'));
      assert.equal(bad.ok, false);
      assert.equal(bad.reasonCode, 'PATH_NOT_FOUND');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 02: Сквозной интеграционный тест MCP-сервера (server.mjs)', () => {
  it('обслуживает listResources, readResource (MIME text/html;profile=mcp-app), open_cockpit и сервисные app-only инструменты', async () => {
    const tmp = makeTempDir();
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const scratchRoot = path.join(tmp, 'scratch');
      const demoProj = path.join(scratchRoot, 'новый-проект-пульт');
      fs.mkdirSync(demoProj, { recursive: true });

      const convId = '55555555-5555-4555-8555-555555555555';
      writeNestedTranscript(brainDir, convId, [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-11-23T19:00:00Z',
          content: 'Запусти тестирование Пульта',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-23T19:00:04Z',
          model: 'gemini-4-neon-high',
          input_tokens: 80000,
          cache_read_tokens: 291200,
          output_tokens: 12800,
          content: 'Проверяю структуру проекта.',
          tool_calls: [
            {
              name: 'write_file',
              args: { Path: JSON.stringify(path.join(demoProj, 'index.js')) },
            },
          ],
        },
      ]);

      const { server } = createCockpitServer({
        brainDir,
        dataDir,
        hudPath,
        scratchRoot,
        lsClient: {
          callRpc: async () => ({ ok: false, errorCode: 'LS_UNAVAILABLE' }),
        },
      });

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't02-test-client', version: '1.0.0' });

      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      try {
        // 1. Проверка ресурсов и MIME-типа
        const resList = await client.listResources();
        const uiRes = resList.resources.find((r) => r.uri === APP_RESOURCE_URI);
        assert.ok(uiRes, 'Ресурс ui://cockpit/app.html не найден в listResources');
        assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

        const readRes = await client.readResource({ uri: APP_RESOURCE_URI });
        assert.equal(readRes.contents[0].mimeType, 'text/html;profile=mcp-app');
        assert.match(readRes.contents[0].text, /<!doctype html>/i);

        // 2. Проверка метаданных инструментов (entrypoints, visibility и жёсткий лимит 64 символа полного имени)
        const manifestForNames = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
        const mcpCfgForNames = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'mcp_config.json'), 'utf8'));
        const srvKeyForNames = Object.keys(mcpCfgForNames.mcpServers)[0];
        const toolsList = await client.listTools();
        for (const t of toolsList.tools) {
          const fullPrefixed = `mcp_${manifestForNames.name}_${srvKeyForNames}_${t.name}`;
          assert.match(
            fullPrefixed,
            /^[a-zA-Z0-9_-]{1,64}$/,
            `Полное имя инструмента ${fullPrefixed} (${fullPrefixed.length} симв.) нарушает лимит 64 символов Antigravity`,
          );
        }
        const openTool = toolsList.tools.find((t) => t.name === 'open_cockpit');
        assert.ok(openTool, 'Инструмент open_cockpit не зарегистрирован');
        assert.equal(openTool._meta?.ui?.resourceUri, APP_RESOURCE_URI);
        const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints;
        assert.deepEqual(entrypoints, [{ type: 'global', title: 'Командный Пульт' }]);

        const sidecarJsonPath = path.join(PLUGIN_ROOT, 'sidecars', 'cockpit', 'sidecar.json');
        assert.ok(fs.existsSync(sidecarJsonPath), 'Ожидался sidecar.json для привязанного к сессии Пульта Сессии');
        const sidecarCfg = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8'));
        assert.equal(sidecarCfg.has_web_ui, true);
        assert.equal(sidecarCfg.ui_config.views[0].entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
        assert.equal(sidecarCfg.ui_config.views[0].title, 'Пульт Сессии');

        const snapTool = toolsList.tools.find((t) => t.name === 'cockpit_get_snapshot');
        assert.deepEqual(snapTool._meta?.ui?.visibility, ['app']);

        // 3. Вызов open_cockpit с пустым {} (как из меню "+")
        const openRes = await client.callTool({ name: 'open_cockpit', arguments: {} });
        assert.ok(openRes.content[0].text.includes('Русский Командный Пульт'));
        const sc = openRes.structuredContent;
        assert.ok(sc, 'open_cockpit обязан возвращать structuredContent');
        assert.ok(Buffer.byteLength(JSON.stringify(sc), 'utf8') <= MAX_STRUCTURED_CONTENT_BYTES);
        assert.equal(sc.conversationId, convId);
        assert.equal(sc.context.ctxUsed, 384000);
        assert.equal(sc.context.ctxLeft, 128000);
        assert.equal(sc.context.ctxUsedPct, 75);
        assert.equal(sc.thresholdPct, 70);
        assert.equal(sc.handoffAlert, true); // 75.0% >= 70%
        assert.equal(sc.suggestedProjectPath, path.resolve(demoProj));
        assert.equal(sc.quotas.available, false); // Состояние 4 без фейковых 100%
        assert.equal(sc.xray.rulesPct + sc.xray.userPct + sc.xray.modelPct + sc.xray.toolsPct, 100);

        // 4. Проверка обновления HUD-файла на диске
        const hudData = readJsonSafe(hudPath, null);
        assert.equal(hudData.lastActiveId, convId);
        assert.equal(hudData.sessions[convId].ctxLeftStr, '128k');

        // 5. Сервисные инструменты: snooze +10%, смена режима, порог, отчёт
        const snoozeRes = await client.callTool({
          name: 'cockpit_snooze_handoff',
          arguments: { conversationId: convId },
        });
        assert.equal(snoozeRes.structuredContent.thresholdPct, 80);
        assert.equal(snoozeRes.structuredContent.handoffAlert, false);

        const modeRes = await client.callTool({
          name: 'cockpit_set_session_mode',
          arguments: { conversationId: convId, mode: 'prod' },
        });
        assert.equal(modeRes.structuredContent.mode, 'prod');

        const reportRes = await client.callTool({
          name: 'cockpit_get_agent_report',
          arguments: { conversationId: convId },
        });
        assert.equal(reportRes.structuredContent.found, true);
        assert.match(reportRes.structuredContent.text, /Запусти тестирование Пульта/);

        const snapRes = await client.callTool({
          name: 'cockpit_get_snapshot',
          arguments: { conversationId: convId },
        });
        assert.equal(snapRes.structuredContent.mode, 'prod');
        assert.equal(snapRes.structuredContent.thresholdPct, 80);

        // 6. Регистрация хэндоффа и защита от двойного впрыска (cockpit_mark_launching_ui)
        const handoffFile = path.join(demoProj, 'docs', 'handoffs', '20261123-190000-test.md');
        fs.mkdirSync(path.dirname(handoffFile), { recursive: true });
        fs.writeFileSync(
          handoffFile,
          [
            '---',
            'title: Эстафета теста',
            'mode: prod',
            '---',
            '# Эстафета теста',
            '',
            '## Главная цель',
            'Проверить сквозную регистрацию хэндоффа и защиту от двойного впрыска.',
            '',
            '## Следующий шаг',
            'Продолжить сборку и прогон автотестов.',
            '',
          ].join('\n'),
          'utf8',
        );

        const regRes = await client.callTool({
          name: 'cockpit_register_handoff',
          arguments: {
            handoffPath: handoffFile,
            projectRoot: demoProj,
            conversationId: convId,
            mode: 'prod',
          },
        });
        assert.equal(regRes.structuredContent.readyToLaunchNewSession, true);
        const pendingId = regRes.structuredContent.pendingHandoff?.id;
        assert.ok(pendingId, 'Ожидался pendingHandoff.id');

        const markRes = await client.callTool({
          name: 'cockpit_mark_launching_ui',
          arguments: { handoffId: pendingId, launchedConversationId: '66666666-6666-4666-8666-666666666666' },
        });
        assert.equal(markRes.structuredContent.ok, true);

        const afterMark = await client.callTool({
          name: 'cockpit_get_snapshot',
          arguments: { conversationId: convId },
        });
        assert.equal(afterMark.structuredContent.readyToLaunchNewSession, false);

        // 7. Чтение текста хэндоффа для встроенного drawer
        const handoffTextRes = await client.callTool({
          name: 'cockpit_get_handoff_text',
          arguments: { handoffPath: handoffFile },
        });
        assert.equal(handoffTextRes.structuredContent.ok, true);
        assert.match(handoffTextRes.structuredContent.text, /Эстафета теста/);

        // 8. Проверка режима просмотра другой сессии (isViewingOtherSession)
        const otherRes = await client.callTool({
          name: 'cockpit_get_snapshot',
          arguments: {
            conversationId: '77777777-7777-4777-8777-777777777777',
            hostConversationId: convId,
          },
        });
        assert.equal(otherRes.structuredContent.isViewingOtherSession, true);
        assert.equal(otherRes.structuredContent.context.isEmpty, true);
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('listRecentSessions возвращает до 10 свежих корневых сессий и отфильтровывает фоновых субагентов', () => {
    const tmp = makeTempDir();
    try {
      for (let i = 1; i <= 12; i++) {
        const id = `root-session-${String(i).padStart(2, '0')}`;
        const tPath = writeNestedTranscript(tmp, id, [
          {
            step_index: 0,
            source: 'USER_EXPLICIT',
            type: 'USER_INPUT',
            content: `Корневая задача #${i}`,
          },
        ]);
        const t = new Date(Date.now() - (20 - i) * 1000);
        fs.utimesSync(tPath, t, t);
      }

      // Добавляем фонового субагента без USER_EXPLICIT, но с самой свежей меткой времени
      const subPath = writeNestedTranscript(tmp, 'background-subagent-99', [
        {
          step_index: 0,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          content: 'You are a background helper',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          input_tokens: 5000,
          cache_read_tokens: 0,
          output_tokens: 500,
          content: 'Готово',
        },
      ]);
      const future = new Date(Date.now() + 5000);
      fs.utimesSync(subPath, future, future);

      const recent = listRecentSessions(tmp, new TranscriptReader(), 10);
      assert.equal(recent.length, 10);
      assert.ok(recent.every((s) => s.id.startsWith('root-session-')));
      assert.equal(recent[0].id, 'root-session-12');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('парсит шаги update_steps и update_focus в snapshot.workPlan, а dist/app.html содержит План работ и сворачиваемых субагентов без эмодзи', async () => {
    const tmp = makeTempDir();
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const convId = '66666666-6666-4666-8666-666666666666';

      writeNestedTranscript(brainDir, convId, [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-12-01T12:00:00Z',
          content: 'Сделай план работ и субагентов',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-01T12:00:05Z',
          model: 'gemini-4-neon-high',
          input_tokens: 12000,
          cache_read_tokens: 0,
          output_tokens: 400,
          tool_calls: [
            {
              name: 'update_steps',
              args: {
                steps: JSON.stringify([
                  { title: 'Собрать данные из журнала', status: 'in_progress' },
                  { title: 'Показать план в Пульте', status: 'pending' },
                  { title: 'Прогнать автотесты', status: 'pending' },
                ]),
              },
            },
            {
              name: 'update_focus',
              args: { focus: 'Читаю формат update_steps' },
            },
          ],
        },
        {
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-01T12:01:00Z',
          model: 'gemini-4-neon-high',
          input_tokens: 15000,
          cache_read_tokens: 10000,
          output_tokens: 500,
          tool_calls: [
            {
              name: 'update_steps',
              args: {
                steps: [
                  { title: 'Собрать данные из журнала', status: 'done' },
                  { title: 'Показать план в Пульте', status: 'in_progress' },
                  { title: 'Прогнать автотесты', status: 'pending' },
                ],
              },
            },
            {
              name: 'update_focus',
              args: { focus: 'Собираю интерфейс Пульта' },
            },
          ],
        },
      ]);

      const { executeTool } = createCockpitServer({
        brainDir,
        dataDir,
        hudPath,
        lsClient: {
          callRpc: async () => ({ ok: false, errorCode: 'LS_UNAVAILABLE' }),
        },
      });

      const res = await executeTool('cockpit_get_snapshot', { conversationId: convId });
      const wp = res.structuredContent?.workPlan;
      assert.ok(wp, 'snapshot обязан содержать поле workPlan');
      assert.equal(wp.total, 3);
      assert.equal(wp.doneCount, 1);
      assert.equal(wp.inProgressCount, 1);
      assert.equal(wp.failedCount, 0);
      assert.equal(wp.focus, 'Собираю интерфейс Пульта');
      assert.deepEqual(
        wp.steps.map((s) => `${s.status}:${s.title}`),
        [
          'done:Собрать данные из журнала',
          'in_progress:Показать план в Пульте',
          'pending:Прогнать автотесты',
        ],
      );

      const appHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html'), 'utf8');
      assert.ok(appHtml.includes('id="card-workplan"'), 'app.html должен содержать блок Плана работ');
      assert.ok(appHtml.includes('id="toggle-workplan"'), 'app.html должен содержать кнопку сворачивания Плана работ');
      assert.ok(appHtml.includes('id="toggle-subagents"'), 'app.html должен содержать кнопку сворачивания Субагентов');
      assert.ok(appHtml.includes('id="swarm-jump-hint"'), 'app.html должен содержать блок подсказки перехода в Рой');
      assert.equal(/\p{Extended_Pictographic}/u.test(appHtml), false, 'В app.html не должно быть эмодзи');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
