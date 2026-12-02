import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { InMemoryTransport } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';

import {
  consumePendingHandoffForSession,
  getPendingHandoffsLockPath,
  markLaunchingByUi,
  MIN_HANDOFF_BYTES,
  parseHandoffHeader,
  readHandoffText,
  registerPendingHandoff,
  scanHandoffRelayBook,
} from '../plugin/src/handoffs/relay.mjs';
import {
  extractNewConversationId,
  resolveTargetProjectId,
} from '../plugin/src/handoffs/project-resolver.mjs';
import { APP_RESOURCE_URI, createCockpitServer } from '../plugin/src/server.mjs';
import { getSessionState, loadPendingHandoffs } from '../plugin/src/state/sessions.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugin');
const POST_INVOCATION_SCRIPT = path.join(PLUGIN_ROOT, 'hooks', 'post-invocation.mjs');
const SESSION_START_SCRIPT = path.join(PLUGIN_ROOT, 'hooks', 'session-start.mjs');

function makeTempDir(prefix = 'cockpit-t06-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeValidHandoffBody(title = 'Контрольная точка проекта', mode = 'prod') {
  return [
    '---',
    `title: ${title}`,
    `mode: ${mode}`,
    'branch: feat/demo',
    '---',
    `# ${title}`,
    '',
    '## 1. Главная цель и режим работы',
    'Собрать конвейер авто-хэндоффа на 50% и Книгу Эстафет под Windows 11 без маковских утилит.',
    '',
    '## 2. Принятые решения',
    '- Порог по умолчанию: 50% (500k из 1M), шаг откладывания +10% до 90%.',
    '- Защита от гонки между UI и SessionStart через pending_handoffs.lock и launchingByUiAtMs.',
    '',
    '## 3. Следующие шаги',
    '1. Продолжить реализацию оставшихся тикетов.',
    '',
  ].join('\n');
}

function writeTranscript(transcriptPath, lines) {
  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.writeFileSync(
    transcriptPath,
    lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n',
    'utf8',
  );
}

/**
 * Запускает реальный дочерний процесс хука с передачей JSON в stdin и чтением stdout.
 */
function runHookProcess(scriptPath, payload, { dataDir, brainDir = '', rawStdin = null } = {}) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      PLUGIN_DATA: dataDir,
      ...(brainDir ? { ANTIGRAVITY_BRAIN_DIR: brainDir } : {}),
    };
    const child = spawn(process.execPath, [scriptPath], {
      cwd: PLUGIN_ROOT,
      env,
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      let json = null;
      try {
        json = JSON.parse(stdout.trim());
      } catch {
        json = null;
      }
      resolve({ code, stdout, stderr, json });
    });

    const inputStr = rawStdin !== null ? rawStdin : JSON.stringify(payload);
    child.stdin.write(inputStr, 'utf8');
    child.stdin.end();
  });
}

describe('Тикет 06: Контракт hooks.json (SessionStart + PostInvocation)', () => {
  it('plugin/hooks.json валиден и регистрирует SessionStart и PostInvocation с timeout: 5', () => {
    const hooksPath = path.join(PLUGIN_ROOT, 'hooks.json');
    assert.ok(fs.existsSync(hooksPath), 'Ожидался файл plugin/hooks.json');
    const cfg = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
    const hookNames = Object.keys(cfg);
    assert.ok(hookNames.length >= 1, 'В hooks.json должен быть хотя бы один именованный блок');

    const allSessionStart = hookNames.flatMap((k) => cfg[k]?.SessionStart || []);
    const allPostInv = hookNames.flatMap((k) => cfg[k]?.PostInvocation || []);

    const ss = allSessionStart.find((h) => String(h.command || '').includes('session-start.mjs'));
    const pi = allPostInv.find((h) => String(h.command || '').includes('post-invocation.mjs'));

    assert.ok(ss, 'SessionStart -> session-start.mjs должен быть зарегистрирован в hooks.json');
    assert.ok(pi, 'PostInvocation -> post-invocation.mjs должен быть зарегистрирован в hooks.json');
    assert.equal(ss.timeout, 5);
    assert.equal(pi.timeout, 5);
    assert.ok(fs.existsSync(SESSION_START_SCRIPT));
    assert.ok(fs.existsSync(POST_INVOCATION_SCRIPT));
  });
});

describe('Тикет 06 (F-15, F-16): Реальный вызов post-invocation.mjs (порог 70% от 512k и сдвиг +10% с изоляцией)', () => {
  it('молчит ниже 70% (355k), срабатывает ровно 1 раз на 70%+ (360k) с user_markdown, сдвигает +10% только текущей беседе и переживает битый stdin', async () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const brainDir = path.join(tmp, 'brain');
      const convA = 'a0000000-0000-4000-8000-000000000001';
      const convB = 'b0000000-0000-4000-8000-000000000002';
      const tPathA = path.join(brainDir, convA, '.system_generated', 'logs', 'transcript.jsonl');
      const tPathB = path.join(brainDir, convB, '.system_generated', 'logs', 'transcript.jsonl');

      // 1. 355k токенов из 512k (69.3% < 70%) — НЕ срабатывает
      writeTranscript(tPathA, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Работаем над фичей' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', input_tokens: 45_000, cache_read_tokens: 300_000, output_tokens: 10_000 },
      ]);
      const r355 = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convA, transcriptPath: tPathA, lastUserInput: 'Работаем над фичей' },
        { dataDir, brainDir },
      );
      assert.equal(r355.code, 0);
      assert.deepEqual(r355.json, {});

      // 2. 360k токенов из 512k (70.3% >= 70%) — срабатывает ровно 1 раз с injectSteps и user_markdown
      writeTranscript(tPathA, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Работаем над фичей' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', input_tokens: 50_000, cache_read_tokens: 300_000, output_tokens: 10_000 },
      ]);
      const r360 = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convA, transcriptPath: tPathA, lastUserInput: 'Работаем над фичей' },
        { dataDir, brainDir },
      );
      assert.equal(r360.code, 0);
      assert.ok(Array.isArray(r360.json?.injectSteps) && r360.json.injectSteps.length === 1);
      const sm = r360.json.injectSteps[0].systemMessage;
      assert.match(sm.systemMessage, /ДОСТИГНУТ ПОРОГ ПАМЯТИ СЕССИИ/);
      assert.match(sm.systemMessage, /410k/);
      assert.match(sm.metadata.user_markdown, /Память сессии достигла порога хэндоффа/);
      assert.equal(getSessionState(dataDir, convA, 70).handoffPromptPending, true);
      assert.equal(getSessionState(dataDir, convA, 70).lastPromptedAtPct, 70);

      // 3. Повторный вызов на том же ходу и том же пороге — молчит (никакого спама)
      const r360Repeat = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convA, transcriptPath: tPathA, lastUserInput: 'Работаем над фичей' },
        { dataDir, brainDir },
      );
      assert.equal(r360Repeat.code, 0);
      assert.deepEqual(r360Repeat.json, {});

      // 4. Владелец ответил «Продолжить в этой сессии» (без слов хэндоффа) при 384k (75%) — сдвиг на +10% до 80%,
      // при этом соседняя беседа convB остаётся на базовых 70%!
      writeTranscript(tPathA, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Продолжить в этой сессии' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', input_tokens: 74_000, cache_read_tokens: 300_000, output_tokens: 10_000 },
      ]);
      const r384 = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convA, transcriptPath: tPathA, lastUserInput: 'Продолжить в этой сессии' },
        { dataDir, brainDir },
      );
      assert.equal(r384.code, 0);
      assert.deepEqual(r384.json, {});
      assert.equal(getSessionState(dataDir, convA, 70).effectiveThresholdPct, 80);
      assert.equal(getSessionState(dataDir, convA, 70).handoffPromptPending, false);

      // Соседняя беседа convB при 360k (70.3%) всё ещё срабатывает на базовом пороге 70%!
      writeTranscript(tPathB, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Другая беседа' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', input_tokens: 50_000, cache_read_tokens: 300_000, output_tokens: 10_000 },
      ]);
      const rConvB = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convB, transcriptPath: tPathB, lastUserInput: 'Другая беседа' },
        { dataDir, brainDir },
      );
      assert.ok(Array.isArray(rConvB.json?.injectSteps) && rConvB.json.injectSteps.length === 1);
      assert.equal(getSessionState(dataDir, convB, 70).effectiveThresholdPct, 70);

      // 5. На отметке 412k (80.5%) convA снова получает предложение
      writeTranscript(tPathA, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Делай следующий шаг' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', input_tokens: 102_000, cache_read_tokens: 300_000, output_tokens: 10_000 },
      ]);
      const r412 = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convA, transcriptPath: tPathA, lastUserInput: 'Делай следующий шаг' },
        { dataDir, brainDir },
      );
      assert.equal(r412.code, 0);
      assert.ok(Array.isArray(r412.json?.injectSteps) && r412.json.injectSteps.length === 1);
      assert.match(r412.json.injectSteps[0].systemMessage.systemMessage, /80%\+/);

      // 6. Аварийный битый stdin — возврат {} с кодом 0 и запись в hooks_errors.log
      const rBroken = await runHookProcess(POST_INVOCATION_SCRIPT, null, {
        dataDir,
        rawStdin: '{not-valid-json',
      });
      assert.equal(rBroken.code, 0);
      assert.deepEqual(rBroken.json, {});
      assert.ok(fs.existsSync(path.join(dataDir, 'hooks_errors.log')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 06 (F-18): Атомарный лок pending_handoffs.lock, гонка двух SessionStart, launchingByUiAtMs и обрыв < 200 байт', () => {
  it('конкурентный запуск двух реальных процессов session-start.mjs отдаёт эстафету строго ОДНОМУ процессу и переносит mode', async () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const projectDir = path.join(tmp, 'my-project');
      const handoffPath = path.join(projectDir, 'docs', 'handoffs', '20261124-004500-race-test.md');
      fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
      fs.writeFileSync(handoffPath, makeValidHandoffBody('Эстафета проверки гонки', 'tickets'), 'utf8');

      const reg = registerPendingHandoff(dataDir, {
        projectRoot: projectDir,
        handoffPath,
        mode: 'tickets',
        sourceConversationId: 'src-conv-000',
      });
      assert.equal(reg.ok, true);

      // Запускаем два независимых Node-процесса session-start.mjs одновременно!
      const [res1, res2] = await Promise.all([
        runHookProcess(
          SESSION_START_SCRIPT,
          { conversationId: 'new-conv-111', workspacePaths: [projectDir] },
          { dataDir },
        ),
        runHookProcess(
          SESSION_START_SCRIPT,
          { conversationId: 'new-conv-222', workspacePaths: [projectDir] },
          { dataDir },
        ),
      ]);

      assert.equal(res1.code, 0);
      assert.equal(res2.code, 0);

      const injected = [res1, res2].filter((r) => Array.isArray(r.json?.injectSteps) && r.json.injectSteps.length > 0);
      const empty = [res1, res2].filter((r) => !r.json?.injectSteps);

      assert.equal(injected.length, 1, 'Ровно ОДИН из двух параллельных SessionStart должен захватить хэндофф');
      assert.equal(empty.length, 1, 'Второй параллельный SessionStart обязан получить пустой {}');
      assert.match(injected[0].json.injectSteps[0].systemMessage.systemMessage, /context-restore/);
      assert.ok(injected[0].json.injectSteps[0].systemMessage.systemMessage.includes(path.resolve(handoffPath)));

      // Проверяем перенос режима tickets победителю и отсутствие зависшего лока
      const winnerId = res1.json?.injectSteps ? 'new-conv-111' : 'new-conv-222';
      assert.equal(getSessionState(dataDir, winnerId, 50).mode, 'tickets');
      assert.equal(fs.existsSync(getPendingHandoffsLockPath(dataDir)), false, 'Файл pending_handoffs.lock обязан быть снят');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('launchingByUiAtMs (< 15с) предотвращает двойной впрыск в SessionStart, перенося только mode и ставя consumed = true', async () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const projectDir = path.join(tmp, 'proj-dedup');
      const handoffPath = path.join(projectDir, 'docs', 'handoffs', '20261124-004600-ui-launch.md');
      fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
      fs.writeFileSync(handoffPath, makeValidHandoffBody('Запуск из Пульта', 'prod'), 'utf8');

      const reg = registerPendingHandoff(dataDir, {
        projectRoot: projectDir,
        handoffPath,
        mode: 'prod',
        sourceConversationId: 'old-conv-1',
      });
      assert.equal(reg.ok, true);

      // Панель ставит метку launchingByUiAtMs перед target: "new"
      const marked = markLaunchingByUi(dataDir, reg.item.id);
      assert.ok(marked && marked.launchingByUiAtMs > 0);

      // Новая сессия стартует через 100мс — SessionStart переносит mode, ставит consumed = true, но НЕ впрыскивает дубль!
      const res = await runHookProcess(
        SESSION_START_SCRIPT,
        { conversationId: 'ui-launched-conv-2', workspacePaths: [projectDir] },
        { dataDir },
      );
      assert.equal(res.code, 0);
      assert.deepEqual(res.json, {}, 'При недавнем launchingByUiAtMs (< 15с) SessionStart не должен впрыскивать повторный промпт');
      assert.equal(getSessionState(dataDir, 'ui-launched-conv-2', 50).mode, 'prod');

      const store = loadPendingHandoffs(dataDir);
      assert.equal(store.items[0].consumed, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('очищает устаревший pending_handoffs.lock (> 10с) и игнорирует чужой проект / исходную сессию / запись > 12ч', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const projA = path.join(tmp, 'proj-a');
      const projB = path.join(tmp, 'proj-b');
      const handoffPath = path.join(projA, 'docs', 'handoffs', '20261124-004700-lock.md');
      fs.mkdirSync(path.dirname(handoffPath), { recursive: true });
      fs.writeFileSync(handoffPath, makeValidHandoffBody('Тест устаревшего лока', 'code'), 'utf8');

      const reg = registerPendingHandoff(dataDir, {
        projectRoot: projA,
        handoffPath,
        mode: 'code',
        sourceConversationId: 'orig-session',
      });
      assert.equal(reg.ok, true);

      // Кладём «зависший» лок возрастом 30 секунд
      const lockPath = getPendingHandoffsLockPath(dataDir);
      fs.writeFileSync(lockPath, '{"pid":999999}', 'utf8');
      const staleTime = new Date(Date.now() - 30_000);
      fs.utimesSync(lockPath, staleTime, staleTime);

      // Та же исходная сессия НЕ должна захватить собственный хэндофф
      const sameConv = consumePendingHandoffForSession(dataDir, {
        conversationId: 'orig-session',
        projectRoot: projA,
      });
      assert.equal(sameConv.found, false);

      // Чужой проект НЕ должен захватить хэндофф projA
      const otherProj = consumePendingHandoffForSession(dataDir, {
        conversationId: 'new-conv-b',
        projectRoot: projB,
      });
      assert.equal(otherProj.found, false);

      // Запись старше 12 часов не захватывается
      const tooOld = consumePendingHandoffForSession(dataDir, {
        conversationId: 'new-conv-old',
        projectRoot: projA,
        nowMs: Date.now() + 13 * 3600 * 1000,
      });
      assert.equal(tooOld.found, false);

      // Свежая новая сессия в projA успешно чистит устаревший лок и забирает эстафету
      const ok = consumePendingHandoffForSession(dataDir, {
        conversationId: 'new-conv-a',
        projectRoot: projA,
      });
      assert.equal(ok.found, true);
      assert.equal(ok.skipInject, false);
      assert.equal(ok.mode, 'code');
      assert.equal(fs.existsSync(lockPath), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('отказывает в регистрации при отсутствии файла или обрыве файла <= 200 байт (как в relay.mjs, так и в MCP cockpit_register_handoff)', async () => {
    const tmp = makeTempDir();
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const projDir = path.join(tmp, 'proj-abort');
      const shortFile = path.join(projDir, 'docs', 'handoffs', '20261124-004800-truncated.md');
      fs.mkdirSync(path.dirname(shortFile), { recursive: true });
      fs.writeFileSync(shortFile, '# Оборванный файл\nНе успел дописать...', 'utf8');
      assert.ok(fs.statSync(shortFile).size <= MIN_HANDOFF_BYTES);

      // 1. Прямая проверка registerPendingHandoff
      const missingRes = registerPendingHandoff(dataDir, {
        projectRoot: projDir,
        handoffPath: path.join(projDir, 'docs', 'handoffs', 'missing.md'),
      });
      assert.equal(missingRes.ok, false);
      assert.equal(missingRes.reason, 'HANDOFF_FILE_NOT_FOUND');

      const shortRes = registerPendingHandoff(dataDir, {
        projectRoot: projDir,
        handoffPath: shortFile,
      });
      assert.equal(shortRes.ok, false);
      assert.equal(shortRes.reason, 'HANDOFF_FILE_TOO_SMALL');

      // 2. Через MCP-инструмент cockpit_register_handoff + проверка его метаданных автооткрытия шторки
      const { server } = createCockpitServer({ brainDir, dataDir, hudPath });
      const [cTr, sTr] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't06-mcp-client', version: '1.0.0' });
      await Promise.all([server.connect(sTr), client.connect(cTr)]);

      try {
        const tools = await client.listTools();
        const regTool = tools.tools.find((t) => t.name === 'cockpit_register_handoff');
        assert.ok(regTool);
        assert.equal(regTool._meta?.ui?.resourceUri, APP_RESOURCE_URI);
        assert.equal(
          regTool._meta?.['com.google.antigravity/ui'],
          undefined,
          'cockpit_register_handoff не должен дублировать пункт Пульт Сессии в меню Плагины',
        );

        const mcpShort = await client.callTool({
          name: 'cockpit_register_handoff',
          arguments: { handoffPath: shortFile, projectRoot: projDir },
        });
        assert.equal(mcpShort.isError, true);
        assert.equal(mcpShort.structuredContent.readyToLaunchNewSession, false);
        assert.equal(mcpShort.structuredContent.handoffRegisterOk, false);
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 06 (F-19): Парсер Книги Эстафет проекта (relay.mjs) и собранный UI', () => {
  it('сортирует docs/handoffs/*.md по убыванию YYYYMMDD-HHMMSS, читает YAML + ## без загрузки мегабайтных тел и поддерживает _global-handoffs', () => {
    const tmp = makeTempDir();
    try {
      const projDir = path.join(tmp, 'proj-relay');
      const handoffsDir = path.join(projDir, 'docs', 'handoffs');
      const scratchRoot = path.join(tmp, 'scratch');
      const globalDir = path.join(scratchRoot, '_global-handoffs');
      fs.mkdirSync(handoffsDir, { recursive: true });
      fs.mkdirSync(globalDir, { recursive: true });

      // Ложная подпапка с расширением .md и служебный INDEX.md — должны быть пропущены!
      fs.mkdirSync(path.join(handoffsDir, '20261124-999999-fake-dir.md'));
      fs.writeFileSync(path.join(handoffsDir, 'INDEX.md'), '# Индекс эстафет\n\n- [tag seq 1](x.md)\n', 'utf8');

      // 1. Старый файл с заголовком ## (без YAML)
      fs.writeFileSync(
        path.join(handoffsDir, '20261122-093000-stage1.md'),
        '## Этап 1: Базовая разведка\nДетали этапа 1.\n',
        'utf8',
      );
      // 2. Свежий файл > 1.2 МБ с YAML-шапкой — читается только первые 4 КБ
      const hugeBody =
        makeValidHandoffBody('Этап 2: Полная сборка', 'code') +
        '\n' +
        'БОЛЬШОЙ_ЛОГ_'.repeat(100_000);
      const latestPath = path.join(handoffsDir, '20261124-001500-stage2.md');
      fs.writeFileSync(latestPath, hugeBody, 'utf8');
      assert.ok(fs.statSync(latestPath).size > 1_000_000);

      // 3. Резервный файл в _global-handoffs
      fs.writeFileSync(
        path.join(globalDir, '20261123-180000-global-note.md'),
        makeValidHandoffBody('Свободная заметка без папки', 'chat_docs'),
        'utf8',
      );

      const list = scanHandoffRelayBook({ workspacePath: projDir, scratchRoot });
      assert.equal(list.length, 2);
      assert.equal(list[0].fileName, '20261124-001500-stage2.md');
      assert.equal(list[0].title, 'Этап 2: Полная сборка');
      assert.equal(list[0].mode, 'code');
      assert.equal(list[0].dateStr, '24.11.2026 00:15');
      assert.match(list[0].fileUri, /^file:\/\//);

      assert.equal(list[1].fileName, '20261122-093000-stage1.md');
      assert.equal(list[1].title, 'Этап 1: Базовая разведка');

      // Чтение полного текста безопасно усекает мегабайтный файл до 60 КБ
      const readRes = readHandoffText(latestPath);
      assert.equal(readRes.ok, true);
      assert.ok(readRes.text.length < 62_000);
      assert.match(readRes.text, /текст усечён/);

      // При отсутствии workspacePath подхватывается _global-handoffs
      const globalList = scanHandoffRelayBook({ workspacePath: '', scratchRoot });
      assert.equal(globalList.length, 1);
      assert.equal(globalList[0].scope, 'global');
      assert.equal(globalList[0].title, 'Свободная заметка без папки');

      // Проверка parseHandoffHeader
      const parsed = parseHandoffHeader('---\ntitle: "Проверка YAML"\nmode: tickets\n---\n# Игнор\n## Подзаголовок\n', '20261124-120000-x.md');
      assert.equal(parsed.title, 'Проверка YAML');
      assert.equal(parsed.subtitle, 'Подзаголовок');
      assert.equal(parsed.mode, 'tickets');
      assert.equal(parsed.dateStr, '24.11.2026 12:00');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('собранный plugin/ui/dist/app.html (< 512 КБ, 0 эмодзи) и исходники UI включают Книгу Эстафет, защиту от двойного клика и запуск новой сессии', () => {
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'src', 'main.js'), 'utf8');

    assert.ok(Buffer.byteLength(html, 'utf8') < 512 * 1024);
    assert.doesNotMatch(html, /\p{Extended_Pictographic}/u);
    assert.match(html, /Книга Эстафет проекта/);
    assert.match(html, /new-session-ready-banner/);
    assert.match(html, /btn-open-new-session/);
    assert.match(mainJs, /Собираю хэндофф\.\.\./);
    assert.match(mainJs, /Прочитать/);
    assert.match(mainJs, /Старт отсюда ↗/);
    assert.match(mainJs, /target:\s*'new'/);
    assert.match(mainJs, /toggleConversation/);
  });

  it('resolveTargetProjectId защищает от создания сессии в служебном sidecar-проекте и находит настоящий проект владельца, а extractNewConversationId разбирает NewConversationEvent', async () => {
    const tmp = makeTempDir('cockpit-proj-res-');
    try {
      const projectsDir = path.join(tmp, 'projects');
      const realRepoDir = path.join(tmp, 'scratch', 'antigravity-ru-cockpit');
      const handoffFile = path.join(realRepoDir, 'docs', 'handoffs', '20261124-120615-ready.md');
      fs.mkdirSync(projectsDir, { recursive: true });
      fs.mkdirSync(path.dirname(handoffFile), { recursive: true });

      // 1. Служебный sidecar-проект (тот самый дубль с кубиком на скриншоте)
      fs.writeFileSync(
        path.join(projectsDir, 'aa851c28-sidecar.json'),
        JSON.stringify({
          id: 'aa851c28-sidecar',
          name: 'antigravity-ru-cockpit/cockpit',
          projectResources: {},
          sidecar: { sidecarId: 'antigravity-ru-cockpit/cockpit' },
        }),
        'utf8',
      );

      // 2. Настоящий рабочий проект владельца
      const realUri = `file:///${realRepoDir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `${d.toLowerCase()}%3A`)}`;
      fs.writeFileSync(
        path.join(projectsDir, '59adb88f-real.json'),
        JSON.stringify({
          id: '59adb88f-real',
          name: 'antigravity-ru-cockpit',
          projectResources: {
            resources: [{ gitFolder: { folderUri: realUri, defaultBranch: 'main' } }],
          },
        }),
        'utf8',
      );

      fs.writeFileSync(
        handoffFile,
        [
          '---',
          'title: "Чистая сессия проекта"',
          `project_root: "${realRepoDir.replace(/\\/g, '/')}"`,
          'mode: "auto"',
          '---',
          '## Чистая сессия проекта',
        ].join('\n'),
        'utf8',
      );

      // Случай А: getConversationMetadata вернул настоящий проект — берём его напрямую
      const fromMeta = await resolveTargetProjectId({
        sourceConversationId: 'conv-in-real-proj',
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: '59adb88f-real' } } },
        }),
      });
      assert.equal(fromMeta, '59adb88f-real');

      // Случай Б: getConversationMetadata вернул служебный sidecar-проект aa851c28-sidecar — отвергаем его и находим 59adb88f-real по handoffPath!
      const rejectedSidecar = await resolveTargetProjectId({
        sourceConversationId: 'conv-in-sidecar-proj',
        handoffPath: handoffFile,
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'aa851c28-sidecar' } } },
        }),
      });
      assert.equal(rejectedSidecar, '59adb88f-real');

      // Случай В: пустая беседа без sourceConversationId, но передан workspaceUris
      const fromWorkspace = await resolveTargetProjectId({
        sourceConversationId: '',
        workspaceUris: [realUri],
        projectsDir,
      });
      assert.equal(fromWorkspace, '59adb88f-real');

      // Проверка разбора реального протобуф-ответа agentapi new-conversation (SidecarEventPayload.newConversation)
      assert.equal(
        extractNewConversationId({
          response: { newConversation: { prompt: 'hi', conversationId: 'conv-new-777' } },
        }),
        'conv-new-777',
      );
      assert.equal(
        extractNewConversationId({
          response: { new_conversation: { conversation_id: 'conv-new-888' } },
        }),
        'conv-new-888',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('resolveTargetProjectId отвергает псевдо-ID outside-of-project и неизвестные ID, находя настоящий проект по workspaceUris или handoffPath', async () => {
    const tmp = makeTempDir('cockpit-outside-proj-');
    try {
      const projectsDir = path.join(tmp, 'projects');
      const realRepoDir = path.join(tmp, 'scratch', 'antigravity-ru-cockpit');
      const handoffFile = path.join(realRepoDir, 'docs', 'handoffs', '20261124-153533-relay.md');
      fs.mkdirSync(projectsDir, { recursive: true });
      fs.mkdirSync(path.dirname(handoffFile), { recursive: true });

      const realUri = `file:///${realRepoDir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `${d.toLowerCase()}%3A`)}`;
      fs.writeFileSync(
        path.join(projectsDir, '59adb88f-real.json'),
        JSON.stringify({
          id: '59adb88f-real',
          name: 'antigravity-ru-cockpit',
          projectResources: {
            resources: [{ gitFolder: { folderUri: realUri, defaultBranch: 'main' } }],
          },
        }),
        'utf8',
      );
      fs.writeFileSync(
        handoffFile,
        [
          '---',
          'title: "Проверка отсева outside-of-project"',
          `project_root: "${realRepoDir.replace(/\\/g, '/')}"`,
          '---',
          '## Проверка',
        ].join('\n'),
        'utf8',
      );

      // Беседа была вне проекта (projectId === "outside-of-project"), но передан handoffFile / workspaceUris
      const resolvedFromOutsideWithWs = await resolveTargetProjectId({
        sourceConversationId: 'conv-outside-1',
        workspaceUris: [realUri],
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'outside-of-project' } } },
        }),
      });
      assert.equal(resolvedFromOutsideWithWs, '59adb88f-real');

      const resolvedFromOutsideWithHandoff = await resolveTargetProjectId({
        sourceConversationId: 'conv-outside-2',
        handoffPath: handoffFile,
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'outside-of-project' } } },
        }),
      });
      assert.equal(resolvedFromOutsideWithHandoff, '59adb88f-real');

      // Если ни папки, ни хэндоффа нет, не должен возвращать псевдо-строку outside-of-project
      const resolvedEmpty = await resolveTargetProjectId({
        sourceConversationId: 'conv-outside-3',
        projectsDir,
        getConversationMetadata: () => ({
          response: { conversationMetadata: { metadata: { projectId: 'outside-of-project' } } },
        }),
      });
      assert.equal(resolvedEmpty, '');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('buildSnapshot отдаёт readyToLaunchNewSession только исходной вкладке sourceConversationId в первые 15с, защищая от угона фоновой вкладкой', async () => {
    const tmp = makeTempDir('cockpit-tab-race-');
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const projDir = path.join(tmp, 'proj-race');
      const handoffFile = path.join(projDir, 'docs', 'handoffs', '20261124-153533-tab-race.md');
      fs.mkdirSync(path.dirname(handoffFile), { recursive: true });
      fs.writeFileSync(handoffFile, makeValidHandoffBody('Защита от гонки вкладок', 'auto'), 'utf8');

      const reg = registerPendingHandoff(dataDir, {
        projectRoot: projDir,
        handoffPath: handoffFile,
        mode: 'auto',
        sourceConversationId: 'active-tab-5753',
      });
      assert.equal(reg.ok, true);

      const { buildSnapshot } = createCockpitServer({ brainDir, dataDir, hudPath });

      // Фоновая старая вкладка того же проекта НЕ должна угнать запуск новой сессии
      const bgSnap = await buildSnapshot({
        conversationId: 'bg-tab-ebea',
        hostConversationId: 'bg-tab-ebea',
        workspacePath: projDir,
        strictHostSession: true,
      });
      assert.equal(bgSnap.readyToLaunchNewSession, false);

      // Родная вкладка active-tab-5753 сразу получает право запуска
      const activeSnap = await buildSnapshot({
        conversationId: 'active-tab-5753',
        hostConversationId: 'active-tab-5753',
        workspacePath: projDir,
        strictHostSession: true,
      });
      assert.equal(activeSnap.readyToLaunchNewSession, true);
      assert.equal(activeSnap.pendingHandoff?.id, reg.item.id);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('промпты эстафеты в main.js, собранный app.html и хук session-start.mjs запрещают краткую справку и автостарт, оставляя незавершённые задачи и предложение старта', async () => {
    const mainJs = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'src', 'main.js'), 'utf8');
    const rawAppHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html'), 'utf8');
    const decodedAppHtml = rawAppHtml.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    const sessionStartSrc = fs.readFileSync(SESSION_START_SCRIPT, 'utf8');

    // Старые приказы немедленного автостарта и написания краткой справки удалены отовсюду
    assert.doesNotMatch(mainJs, /продолжи работу с первой незавершённой задачи/i);
    assert.doesNotMatch(mainJs, /продолжи работу с контрольной точки/i);
    assert.doesNotMatch(mainJs, /напиши краткую.*справку/i);
    assert.doesNotMatch(decodedAppHtml, /напиши краткую.*справку/i);
    assert.doesNotMatch(sessionStartSrc, /перед продолжением работы/i);
    assert.doesNotMatch(sessionStartSrc, /напиши краткую.*справку/i);

    // Промпт UI и собранный бандл требуют только незавершённые задачи + предложение старта, запрещая справку и автостарт
    assert.match(mainJs, /не пиши краткую справку/i);
    assert.match(decodedAppHtml, /не пиши краткую справку/i);
    assert.match(mainJs, /незавершённые задачи/i);
    assert.match(decodedAppHtml, /незавершённые задачи/i);
    assert.match(mainJs, /предложение старта/i);
    assert.match(decodedAppHtml, /предложение старта/i);
    assert.match(mainJs, /не начинай.*работу/i);

    // Резервный хук SessionStart возвращает такую же директиву без справки и без автостарта
    const tmp = makeTempDir('cockpit-ss-noauto-');
    try {
      const dataDir = path.join(tmp, 'data');
      const projDir = path.join(tmp, 'proj');
      const hf = path.join(projDir, 'docs', 'handoffs', '20261124-171000-check.md');
      fs.mkdirSync(path.dirname(hf), { recursive: true });
      fs.writeFileSync(hf, makeValidHandoffBody('Проверка ожидания владельца', 'auto'), 'utf8');
      registerPendingHandoff(dataDir, { projectRoot: projDir, handoffPath: hf, sourceConversationId: 'old-1' });

      const res = await runHookProcess(
        SESSION_START_SCRIPT,
        { conversationId: 'new-2', workspacePaths: [projDir] },
        { dataDir },
      );
      const sysMsg = res.json?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
      assert.doesNotMatch(sysMsg, /напиши краткую.*справку/i);
      assert.match(sysMsg, /НЕ пиши краткую справку/i);
      assert.match(sysMsg, /незавершённые задачи/i);
      assert.match(sysMsg, /предложение старта/i);
      assert.match(sysMsg, /не начинай/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('кнопка экстренного хэндоффа (cockpit_request_handoff_now) мгновенно останавливает идущую задачу в PostInvocation, блокирует помощников, не будит старый план в Stop и гасит дубль из очереди в PreInvocation', async () => {
    const tmp = makeTempDir('cockpit-stop-on-handoff-');
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const projDir = path.join(tmp, 'proj-stop');
      const convId = 'c0000000-0000-4000-8000-000000000999';
      const tPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      const hfPath = path.join(projDir, 'docs', 'handoffs', '20261125-125000-stop-work.md');
      fs.mkdirSync(path.dirname(hfPath), { recursive: true });

      // Сессия в разгаре многошагового плана update_steps (шаг 1 in_progress, шаг 2 pending)
      writeTranscript(tPath, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Сделай большой рефакторинг в 3 шага' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          input_tokens: 50_000,
          cache_read_tokens: 150_000,
          output_tokens: 2_000,
          tool_calls: [
            {
              name: 'update_steps',
              args: {
                steps: [
                  { title: 'Шаг 1 рефакторинга', status: 'in_progress' },
                  { title: 'Шаг 2 тестов', status: 'pending' },
                ],
              },
            },
          ],
        },
      ]);

      const { executeTool } = createCockpitServer({ brainDir, dataDir, hudPath });

      // 1. Владелец нажимает кнопку «Сделать хэндофф сейчас» -> взводится флаг экстренной остановки
      const reqRes = await executeTool('cockpit_request_handoff_now', { conversationId: convId });
      assert.equal(reqRes.structuredContent.ok, true);

      // 2. Попытка запустить субагента по инерции блокируется в pre-tool-guard.mjs
      const preToolScript = path.join(PLUGIN_ROOT, 'hooks', 'pre-tool-guard.mjs');
      const blockedSub = await runHookProcess(
        preToolScript,
        {
          conversationId: convId,
          toolCall: { name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Helper', Prompt: 'test' } },
        },
        { dataDir, brainDir },
      );
      assert.equal(blockedSub.json?.decision, 'deny');
      assert.match(blockedSub.json?.reason || '', /кнопку хэндоффа/);

      // 3. Ближайший PostInvocation посреди старого хода мгновенно впрыскивает приказ остановки работы и сборки хэндоффа
      const midTurnInterrupt = await runHookProcess(
        POST_INVOCATION_SCRIPT,
        { conversationId: convId, transcriptPath: tPath, lastUserInput: 'Сделай большой рефакторинг в 3 шага' },
        { dataDir, brainDir },
      );
      const interruptMsg = midTurnInterrupt.json?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
      assert.match(interruptMsg, /ЭКСТРЕННАЯ ОСТАНОВКА ПО КНОПКЕ ХЭНДОФФА/);
      assert.match(interruptMsg, /context-save/);

      // 4. Агент записывает файл хэндоффа и вызывает cockpit_register_handoff (даже без передачи conversationId!)
      fs.writeFileSync(hfPath, makeValidHandoffBody('Экстренный перенос задачи', 'code'), 'utf8');
      const regRes = await executeTool('cockpit_register_handoff', {
        handoffPath: hfPath,
        projectRoot: projDir,
        title: 'Экстренный перенос задачи',
        mode: 'code',
      });
      assert.equal(regRes.structuredContent.handoffRegisterOk, true);

      // 5. Сторож брошенного плана (stop-plan-guard.mjs) НЕ возвращает старую сессию в работу, несмотря на открытый update_steps!
      const stopGuardScript = path.join(PLUGIN_ROOT, 'hooks', 'stop-plan-guard.mjs');
      const stopRes = await runHookProcess(
        stopGuardScript,
        {
          conversationId: convId,
          transcriptPath: tPath,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Сделай большой рефакторинг в 3 шага',
        },
        { dataDir, brainDir },
      );
      assert.deepEqual(stopRes.json, { decision: 'stop' });

      // 6. Дошедшее следом из очереди сообщение кнопки «СТОП ТЕКУЩЕЙ РАБОТЫ...» гасится в PreInvocation за 0 токенов!
      const preInvScript = path.join(PLUGIN_ROOT, 'hooks', 'pre-invocation.mjs');
      const preInvRes = await runHookProcess(
        preInvScript,
        {
          conversationId: convId,
          transcriptPath: tPath,
          lastUserInput: 'СТОП ТЕКУЩЕЙ РАБОТЫ. Немедленно останови выполнение текущей задачи...',
        },
        { dataDir, brainDir },
      );
      assert.equal(preInvRes.json?.terminationBehavior, 'terminate');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
