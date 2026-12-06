import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { InMemoryTransport } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';

import { createCockpitServer } from '../plugin/src/server.mjs';
import { setSessionMode, updateSessionState } from '../plugin/src/state/sessions.mjs';
import { analyzeDrainRisk, readGuardSummary } from '../plugin/src/telemetry/drain-guard.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugin');
const HOOKS_DIR = path.join(PLUGIN_ROOT, 'hooks');

function makeTempDir(prefix = 'cockpit-t05-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runHookCli(scriptFile, payload, { dataDir, brainDir = '' } = {}) {
  const scriptPath = path.join(HOOKS_DIR, scriptFile);
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd: PLUGIN_ROOT,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      PLUGIN_ROOT,
      PLUGIN_DATA: dataDir,
      ANTIGRAVITY_CONVERSATION_ID: '',
      ANTIGRAVITY_AGENTAPI_EXE: '',
      ...(brainDir ? { ANTIGRAVITY_BRAIN_DIR: brainDir } : {}),
    },
    timeout: 5000,
    windowsHide: true,
  });
  assert.equal(res.status, 0, `Хук ${scriptFile} завершился с кодом ${res.status}: ${res.stderr}`);
  const out = String(res.stdout || '').trim();
  assert.ok(out.length > 0, `Хук ${scriptFile} вернул пустой stdout`);
  return JSON.parse(out);
}

function writeTranscriptFile(dir, fileName, steps) {
  const fullPath = path.join(dir, fileName);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  return fullPath;
}

describe('Тикет 05: Манифест hooks.json и безопасные заглушки', () => {
  it('hooks.json строго соответствует контракту hooks.md и ссылается на существующие скрипты с timeout: 5', () => {
    const hooksJson = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks.json'), 'utf8'));
    const cfg = hooksJson['antigravity-ru-cockpit'];
    assert.ok(cfg && cfg.enabled === true);

    assert.equal(cfg.SessionStart[0].timeout, 5);
    assert.equal(cfg.PreInvocation[0].timeout, 5);
    assert.equal(cfg.PostInvocation[0].timeout, 5);
    assert.equal(cfg.Stop[0].timeout, 5);

    assert.equal(cfg.PreToolUse[0].matcher, 'invoke_subagent|swarm|run_workflow');
    assert.equal(cfg.PreToolUse[0].hooks[0].timeout, 5);

    for (const file of [
      'session-start.mjs',
      'pre-invocation.mjs',
      'post-invocation.mjs',
      'pre-tool-guard.mjs',
      'stop-plan-guard.mjs',
    ]) {
      assert.ok(fs.existsSync(path.join(HOOKS_DIR, file)), `Отсутствует скрипт хука ${file}`);
    }

    const tmp = makeTempDir();
    try {
      assert.deepEqual(runHookCli('session-start.mjs', { conversationId: 'c1' }, { dataDir: tmp }), {});
      assert.deepEqual(runHookCli('post-invocation.mjs', { conversationId: 'c1' }, { dataDir: tmp }), {});
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 05: Пять изолированных режимов беседы в PreInvocation (F-20)', () => {
  it('впрыскивает директиву строго при смене режима, изолирует conversationId и защищает режим 4 (chat_docs)', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');

      // 1. В режиме auto (по умолчанию) ничего не впрыскивается
      const resAuto = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'sess-A', workspacePaths: ['C:/proj'] },
        { dataDir },
      );
      assert.deepEqual(resAuto, {});

      // 2. Переключаем sess-A в 4-й режим chat_docs -> директива впрыскивается с обязательными правилами
      setSessionMode(dataDir, 'sess-A', 'chat_docs', 50);
      const resChatDocs = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'sess-A', workspacePaths: ['C:/proj'] },
        { dataDir },
      );
      const injectedText = resChatDocs.injectSteps?.[0]?.systemMessage?.systemMessage || '';
      assert.match(injectedText, /Режим 4/);
      assert.match(injectedText, /research-and-office/);
      assert.match(injectedText, /self \(Model: "inherit"\)/);
      assert.match(injectedText, /НЕ меняй код проекта и НЕ создавай файлы ФТ\/ТЗ/);

      // 3. Повторный вызов в sess-A без смены режима не дублирует директиву
      const resRepeat = runHookCli('pre-invocation.mjs', { conversationId: 'sess-A' }, { dataDir });
      assert.deepEqual(resRepeat, {});

      // 4. Соседняя сессия sess-B не затронута (остаётся в auto)
      const resOther = runHookCli('pre-invocation.mjs', { conversationId: 'sess-B' }, { dataDir });
      assert.deepEqual(resOther, {});

      // 5. Смена режима sess-A на prod -> снова впрыскивает ровно 1 раз
      setSessionMode(dataDir, 'sess-A', 'prod', 50);
      const resProd = runHookCli('pre-invocation.mjs', { conversationId: 'sess-A' }, { dataDir });
      assert.match(resProd.injectSteps?.[0]?.systemMessage?.systemMessage || '', /Режим 1 \(Продукт 10★/);

      // 6. Переключение на tickets и code также работает
      setSessionMode(dataDir, 'sess-A', 'tickets', 50);
      const resTickets = runHookCli('pre-invocation.mjs', { conversationId: 'sess-A' }, { dataDir });
      assert.match(resTickets.injectSteps?.[0]?.systemMessage?.systemMessage || '', /Режим 2 \(Тикеты/);

      setSessionMode(dataDir, 'sess-A', 'code', 50);
      const resCode = runHookCli('pre-invocation.mjs', { conversationId: 'sess-A' }, { dataDir });
      assert.match(resCode.injectSteps?.[0]?.systemMessage?.systemMessage || '', /Режим 3 \(Кодинг/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 05: Сторож младших моделей во всех 3 каналах PreToolUse (F-22)', () => {
  it('перехватывает Haiku/Flash/Hydrogen в invoke_subagent (кроме browser), swarm (add/model) и run_workflow (Script/ScriptPath)', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const convId = 'guard-conv-1';

      // 1a. invoke_subagent с flash_lite -> overwrite Model: "inherit", а Model: "flash" (= серверный Hydrogen High в 2.35+) разрешён для умной разведки!
      const rSubFlashLite = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: 'coder', Role: 'Кодер', Model: 'flash_lite' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSubFlashLite, { decision: 'allow', overwrite: { Model: 'inherit' } });

      const rSubSmartFlash = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: 'research', Role: 'Разведчик файлов', Model: 'flash' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSubSmartFlash, { decision: 'allow' });

      // 1b. invoke_subagent с browser и flash -> исключение (allow без overwrite)
      const rSubBrowser = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: 'browser', Role: 'Кликер', Model: 'flash' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSubBrowser, { decision: 'allow' });

      // 2a. swarm add с gemini-4-hydrogen-low -> перехват и overwrite model: "", а gemini-4-hydrogen-high / xhigh разрешены!
      const rSwarmAddLow = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'swarm',
            args: { action: 'add', name: 'helper-1', model: 'gemini-4-hydrogen-low' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSwarmAddLow, { decision: 'allow', overwrite: { model: '' } });

      const rSwarmAddHigh = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'swarm',
            args: { action: 'add', name: 'mech-search', model: 'gemini-4-hydrogen-high' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSwarmAddHigh, { decision: 'allow' });

      // 2b. swarm model с claude-haiku-5-5 при старшей модели Claude Opus 5.5 -> сохраняет семейство Claude
      const rSwarmModelClaude = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          modelName: 'claude-opus-5-5-high',
          toolCall: {
            name: 'swarm',
            args: { action: 'model', name: 'helper-1', model: 'claude-haiku-5-5' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSwarmModelClaude, {
        decision: 'allow',
        overwrite: { model: 'claude-opus-5-5-high' },
      });

      // 2c. swarm model с flash_lite при modelName: "auto" -> fallback gemini-4-neon-high
      const rSwarmModelAuto = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          modelName: 'auto',
          toolCall: {
            name: 'swarm',
            args: { action: 'model', name: 'helper-2', model: 'flash_lite' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rSwarmModelAuto, {
        decision: 'allow',
        overwrite: { model: 'gemini-4-neon-high' },
      });

      // 3a. run_workflow с инлайновым Script: меняет flash_lite на inherit, но НЕ трогает browser
      const inlinePy = [
        'a1 = agent("coder", model="flash_lite")',
        'b1 = agent("clicker", type="browser", model="flash")',
      ].join('\n');
      const rWfInline = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'run_workflow',
            args: { Description: 'Веерная сборка', Script: inlinePy },
          },
        },
        { dataDir },
      );
      assert.equal(rWfInline.decision, 'allow');
      assert.match(rWfInline.overwrite.Script, /agent\("coder", model="inherit"\)/);
      assert.match(rWfInline.overwrite.Script, /type="browser", model="flash"/);

      // 3b. run_workflow с внешним ScriptPath, содержащим gemini-3.8-flash-high -> deny
      const badPyPath = path.join(tmp, 'bad_workflow.py');
      fs.writeFileSync(badPyPath, 'run(agent("rev", model="gemini-3.8-flash-high"))\n', 'utf8');
      const rWfFileBad = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'run_workflow',
            args: { ScriptPath: badPyPath },
          },
        },
        { dataDir },
      );
      assert.equal(rWfFileBad.decision, 'deny');
      assert.match(rWfFileBad.reason, /Сторож моделей заблокировал запуск workflow/);

      // 3c. Чистый внешний ScriptPath с gemini-4-neon-high -> allow
      const goodPyPath = path.join(tmp, 'good_workflow.py');
      fs.writeFileSync(goodPyPath, 'run(agent("coder", model="gemini-4-neon-high"))\n', 'utf8');
      const rWfFileGood = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: {
            name: 'run_workflow',
            args: { ScriptPath: goodPyPath },
          },
        },
        { dataDir },
      );
      assert.deepEqual(rWfFileGood, { decision: 'allow' });

      // Проверяем журнал guard_events.jsonl: ровно 6 перехватов (browser и goodPy не попали)
      const summary = readGuardSummary(dataDir, convId);
      assert.equal(summary.modelGuardCount, 6);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 05: Предохранитель слива лимита (F-23, drain-guard.mjs + pre-invocation.mjs)', () => {
  it('детектирует 3 ошибки подряд и темп >= 50k/мин, и останавливает фонового помощника на 5-й ошибке (не трогая чат человека)', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const nowMs = Date.now();
      const recentIso = new Date(nowMs - 30_000).toISOString();

      // 1. 3 ошибки подряд в фоне -> ранняя тревога, но ещё не стоп-кран
      const steps3Err = [
        { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'You are a subagent' },
        { type: 'GENERIC', status: 'ERROR', error: 'exit 1' },
        { type: 'GENERIC', status: 'ERROR', error: 'exit 1' },
        { type: 'GENERIC', status: 'ERROR', error: 'exit 1' },
      ];
      const r3 = analyzeDrainRisk(steps3Err, { nowMs, role: 'Парсер' });
      assert.equal(r3.consecutiveToolErrors, 3);
      assert.equal(r3.drainAlert, true);
      assert.equal(r3.shouldTerminateBackground, false);

      // 2. Успешный шаг сбрасывает счётчик ошибок; всплеск >= 50k/мин поднимает drainByBurnRate
      const stepsBurn = [
        { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'sub' },
        { type: 'GENERIC', status: 'ERROR', error: 'e1' },
        { type: 'GENERIC', status: 'DONE', content: 'ok' },
        {
          type: 'PLANNER_RESPONSE',
          created_at: recentIso,
          input_tokens: 150_000,
          output_tokens: 15_000,
          cache_read_tokens: 0,
        },
      ];
      const rBurn = analyzeDrainRisk(stepsBurn, { nowMs, role: 'Сжигатель' });
      assert.equal(rBurn.consecutiveToolErrors, 0);
      assert.equal(rBurn.drainByBurnRate, true);
      assert.equal(rBurn.burnRatePerMin, 55_000);
      assert.equal(rBurn.drainAlert, true);

      // 3. 5 ошибок подряд в фоновом помощнике -> pre-invocation возвращает terminationBehavior: "terminate"
      const bgTranscript = writeTranscriptFile(tmp, 'bg-subagent.jsonl', [
        { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'background worker' },
        { type: 'GENERIC', status: 'ERROR', error: 'e1' },
        { type: 'GENERIC', status: 'ERROR', error: 'e2' },
        { type: 'GENERIC', status: 'ERROR', error: 'e3' },
        { type: 'GENERIC', status: 'ERROR', error: 'e4' },
        { type: 'GENERIC', status: 'ERROR', error: 'e5' },
      ]);
      const resTerm = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'sub-loop-1', transcriptPath: bgTranscript },
        { dataDir },
      );
      assert.equal(resTerm.terminationBehavior, 'terminate');
      assert.match(
        resTerm.injectSteps?.[0]?.errorMessage?.userMessage || '',
        /Предохранитель слива лимита остановил фонового помощника после 5 ошибок подряд/,
      );

      // 4. 5 ошибок подряд в корневом чате ЧЕЛОВЕКА (есть USER_EXPLICIT) -> НЕ терминируется
      const humanTranscript = writeTranscriptFile(tmp, 'human-chat.jsonl', [
        { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Починим сборку' },
        { type: 'GENERIC', status: 'ERROR', error: 'e1' },
        { type: 'GENERIC', status: 'ERROR', error: 'e2' },
        { type: 'GENERIC', status: 'ERROR', error: 'e3' },
        { type: 'GENERIC', status: 'ERROR', error: 'e4' },
        { type: 'GENERIC', status: 'ERROR', error: 'e5' },
      ]);
      const resHuman = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'human-1', transcriptPath: humanTranscript },
        { dataDir },
      );
      assert.notEqual(resHuman.terminationBehavior, 'terminate');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ловит не-подряд-идущие ошибки (6 из 12 и 4 одинаковые из 15), не трогает длинного здорового кодера и будит главного агента сводкой сбоя ровно 1 раз', async () => {
    const { flushPendingParentAlertsViaSidecar } = await import('../plugin/src/telemetry/parent-alerts.mjs');
    const tmp = makeTempDir('cockpit-sliding-drain-');
    try {
      const dataDir = path.join(tmp, 'data');
      const parentId = 'eba5e106-915e-4f59-8297-faa418723ba2';
      const subInterleavedId = '11111111-2222-4333-8444-555555555501';
      const subRepeatedId = '11111111-2222-4333-8444-555555555502';

      // 1. Чередование «ошибка -> успешное чтение файла -> ошибка» (6 разных ошибок за 12 действий, подряд максимум 1!)
      const interleavedSteps = [
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] sender=${parentId} content=You have just started. recorded on the board as #2 for @db-migrator`,
        },
        { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm run migrate' } }] },
        { type: 'GENERIC', status: 'ERROR', error: 'Err A: connection refused' },
        { type: 'GENERIC', status: 'DONE', content: 'read config.js ok' },
        { type: 'GENERIC', status: 'ERROR', error: 'Err B: missing env' },
        { type: 'GENERIC', status: 'DONE', content: 'read .env.example ok' },
        { type: 'GENERIC', status: 'ERROR', error: 'Err C: syntax token' },
        { type: 'GENERIC', status: 'DONE', content: 'read schema.sql ok' },
        { type: 'GENERIC', status: 'ERROR', error: 'Err D: permission denied' },
        { type: 'GENERIC', status: 'DONE', content: 'read Makefile ok' },
        { type: 'GENERIC', status: 'ERROR', error: 'Err E: lock timeout' },
        { type: 'GENERIC', status: 'DONE', content: 'read README ok' },
        { type: 'GENERIC', status: 'ERROR', error: 'Err F: migration failed' },
      ];
      const tInterleaved = writeTranscriptFile(tmp, 'interleaved.jsonl', interleavedSteps);
      const resInterleaved = runHookCli(
        'pre-invocation.mjs',
        { conversationId: subInterleavedId, transcriptPath: tInterleaved },
        { dataDir },
      );
      assert.equal(resInterleaved.terminationBehavior, 'terminate');
      assert.match(
        resInterleaved.injectSteps?.[0]?.errorMessage?.userMessage || '',
        /после 6 ошибок за последние 11 действий|после 6 ошибок за последние 12 действий/,
      );

      // Проверяем доставку уведомления главному агенту через sidecar.sendMessage (реактивное пробуждение) ровно 1 раз
      const sentMessages = [];
      const flush1 = flushPendingParentAlertsViaSidecar(dataDir, (toId, msg, opts) => {
        sentMessages.push({ toId, msg, opts });
      });
      assert.equal(flush1.deliveredCount, 1);
      assert.equal(flush1.remainingCount, 0);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].toId, parentId);
      assert.match(sentMessages[0].msg, /db-migrator/);
      assert.match(sentMessages[0].msg, /run_command \(npm run migrate\)/);
      assert.match(sentMessages[0].msg, /Err F: migration failed/);
      assert.match(sentMessages[0].msg, /Не жди его/);

      // Повторный вызов сайдкара И следующий хук родителя НЕ шлют дублей!
      const flush2 = flushPendingParentAlertsViaSidecar(dataDir, () => {
        throw new Error('Не должен вызываться повторно');
      });
      assert.equal(flush2.deliveredCount, 0);

      const parentTranscript = writeTranscriptFile(tmp, 'parent.jsonl', [
        { step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Жду миграцию' },
      ]);
      // Первый вызов родителя получит только одноразовый auto-open Пульта, но НЕ дубль уже доставленного алерта
      const parentPreAfterSidecar = runHookCli(
        'pre-invocation.mjs',
        { conversationId: parentId, transcriptPath: parentTranscript },
        { dataDir },
      );
      const allSysTexts = (parentPreAfterSidecar.injectSteps || []).map(
        (s) => s.systemMessage?.systemMessage || '',
      );
      assert.equal(allSysTexts.some((t) => t.includes('db-migrator')), false);

      // 2. 4 одинаковые по смыслу ошибки (разные номера строк!) за 15 действий + резервная доставка через хук родителя без сайдкара
      const repeatedSteps = [
        {
          type: 'SYSTEM_MESSAGE',
          source: 'SYSTEM',
          content: `[Message] sender=${parentId} content=Role: API Builder`,
        },
        { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'edit_file', args: { Path: 'src/api.ts' } }] },
        { type: 'GENERIC', status: 'ERROR', error: 'TypeError at src/api.ts:14:5 - Cannot read properties of undefined' },
        { type: 'GENERIC', status: 'DONE', content: 'ok 1' },
        { type: 'GENERIC', status: 'DONE', content: 'ok 2' },
        { type: 'GENERIC', status: 'ERROR', error: 'TypeError at src/api.ts:29:8 - Cannot read properties of undefined' },
        { type: 'GENERIC', status: 'DONE', content: 'ok 3' },
        { type: 'GENERIC', status: 'DONE', content: 'ok 4' },
        { type: 'GENERIC', status: 'ERROR', error: 'TypeError at src/api.ts:52:2 - Cannot read properties of undefined' },
        { type: 'GENERIC', status: 'DONE', content: 'ok 5' },
        { type: 'GENERIC', status: 'DONE', content: 'ok 6' },
        { type: 'GENERIC', status: 'ERROR', error: 'TypeError at src/api.ts:88:1 - Cannot read properties of undefined' },
      ];
      const tRepeated = writeTranscriptFile(tmp, 'repeated.jsonl', repeatedSteps);
      const resRepeated = runHookCli(
        'pre-invocation.mjs',
        { conversationId: subRepeatedId, transcriptPath: tRepeated },
        { dataDir },
      );
      assert.equal(resRepeated.terminationBehavior, 'terminate');
      assert.match(
        resRepeated.injectSteps?.[0]?.errorMessage?.userMessage || '',
        /после 4 повторов одной и той же ошибки/,
      );

      // Сайдкар не вызываем -> родитель сам забирает сводку на ближайшем PreInvocation!
      const parentFallback = runHookCli(
        'pre-invocation.mjs',
        { conversationId: parentId, transcriptPath: parentTranscript },
        { dataDir },
      );
      const fallbackMsg = parentFallback.injectSteps?.[0]?.systemMessage?.systemMessage || '';
      assert.match(fallbackMsg, /API Builder/);
      assert.match(fallbackMsg, /Cannot read properties of undefined/);

      // 3. Здоровый длинный помощник: 5 РАЗНЫХ ошибок, разнесённых на десятки успешных шагов -> НЕ останавливается!
      const healthySteps = [{ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'worker' }];
      for (let round = 1; round <= 5; round++) {
        healthySteps.push({ type: 'GENERIC', status: 'ERROR', error: `Unique transient issue kind_${round}_${'x'.repeat(round)}` });
        for (let ok = 0; ok < 6; ok++) {
          healthySteps.push({ type: 'GENERIC', status: 'DONE', content: 'ok' });
        }
      }
      const healthyCheck = analyzeDrainRisk(healthySteps, { role: 'Opus Auditor' });
      assert.equal(healthyCheck.shouldTerminateBackground, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 05: Сторож брошенного плана в Stop-хуке (F-27, stop-plan-guard.mjs)', () => {
  it('покрывает все 8 сценариев: попутный вопрос, повтор, continuationActive, зомби-план после «стоп», субагент, активный помощник, ask_question и не-NO_TOOL_CALL', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const openStepsJson = JSON.stringify([
        { title: 'Шаг 1', status: 'done' },
        { title: 'Шаг 2', status: 'in_progress' },
        { title: 'Шаг 3', status: 'pending' },
      ]);

      // Кейс 1: Попутный вопрос владельца при свежем незакрытом update_steps -> continue!
      const tMain = writeTranscriptFile(tmp, 'plan-main.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Собери модуль' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'Начинаю работу.',
          tool_calls: [{ name: 'update_steps', args: { steps: openStepsJson } }],
        },
        { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'А какой порт используется?' },
        { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Используется динамический локальный порт.' },
      ]);

      const r1 = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-sess-1',
          transcriptPath: tMain,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'А какой порт используется?',
        },
        { dataDir },
      );
      assert.equal(r1.decision, 'continue');
      assert.match(r1.reason, /Сторож брошенного плана/);

      // Кейс 2: Повторная остановка на ТОМ ЖЕ шаге владельца (lastAutoContinueUserStepIdx) -> stop!
      const r2 = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-sess-1',
          transcriptPath: tMain,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'А какой порт используется?',
        },
        { dataDir },
      );
      assert.deepEqual(r2, { decision: 'stop' });

      // Кейс 3: continuationActive === true -> stop!
      const r3 = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-sess-fresh-3',
          transcriptPath: tMain,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: true,
          lastUserInput: 'А какой порт используется?',
        },
        { dataDir },
      );
      assert.deepEqual(r3, { decision: 'stop' });

      // Кейс 4: Стоп-слово «подожди, пауза» -> записывает abortedPlanAtStepIdx, а на СЛЕДУЮЩЕМ обычном вопросе зомби-план НЕ оживает!
      const tZombie = writeTranscriptFile(tmp, 'plan-zombie.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Начинай сборку' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'update_steps', args: { steps: openStepsJson } }],
        },
        { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Подожди, сделаем паузу' },
        { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Хорошо, остановился.' },
      ]);
      const rStopWord = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-zombie-1',
          transcriptPath: tZombie,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Подожди, сделаем паузу',
        },
        { dataDir },
      );
      assert.deepEqual(rStopWord, { decision: 'stop' });

      // Добавляем обычное сообщение владельца ПОСЛЕ стоп-слова (без нового update_steps)
      fs.appendFileSync(
        tZombie,
        JSON.stringify({ step_index: 4, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Расскажи про архитектуру' }) +
          '\n' +
          JSON.stringify({ step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Архитектура состоит из двух контуров.' }) +
          '\n',
        'utf8',
      );
      const rAfterZombie = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-zombie-1',
          transcriptPath: tZombie,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Расскажи про архитектуру',
        },
        { dataDir },
      );
      assert.deepEqual(rAfterZombie, { decision: 'stop' });

      // Кейс 5: Вызов внутри фонового субагента (нет USER_EXPLICIT) -> stop!
      const tSub = writeTranscriptFile(tmp, 'plan-sub.jsonl', [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Task brief' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'update_steps', args: { steps: openStepsJson } }],
        },
        { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Done' },
      ]);
      const rSub = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-sub-1',
          transcriptPath: tSub,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rSub, { decision: 'stop' });

      // Кейс 6: Активный фоновый помощник (запущен в текущем ходе без ответа) или fullyIdle: false -> stop!
      const tActiveHelper = writeTranscriptFile(tmp, 'plan-helper.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Запусти ревьюера' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'update_steps', args: { steps: openStepsJson } },
            { name: 'invoke_subagent', args: { Role: 'Ревьюер' } },
          ],
        },
        { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Жду отчёт ревьюера.' },
      ]);
      const rHelper = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-helper-1',
          transcriptPath: tActiveHelper,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rHelper, { decision: 'stop' });

      const rNotIdle = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-not-idle',
          transcriptPath: tMain,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: false,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rNotIdle, { decision: 'stop' });

      // Кейс 7: ask_question или развилка выбора «Вариант А / Вариант Б?» или handoffPromptPending -> stop!
      const tAsk = writeTranscriptFile(tmp, 'plan-ask.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Продолжай' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'update_steps', args: { steps: openStepsJson } },
            { name: 'ask_question', args: { questions: [] } },
          ],
        },
        { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Жду ответ.' },
      ]);
      const rAsk = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-ask-1',
          transcriptPath: tAsk,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rAsk, { decision: 'stop' });

      const tChoice = writeTranscriptFile(tmp, 'plan-choice.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Как лучше?' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'update_steps', args: { steps: openStepsJson } }],
        },
        {
          step_index: 2,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'Выбери вариант: Вариант А (быстро) или Вариант Б (с миграцией)?',
        },
      ]);
      const rChoice = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-choice-1',
          transcriptPath: tChoice,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rChoice, { decision: 'stop' });

      updateSessionState(dataDir, 'plan-handoff-1', { handoffPromptPending: true }, 50);
      const rHandoff = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-handoff-1',
          transcriptPath: tMain,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rHandoff, { decision: 'stop' });

      // Кейс 8: terminationReason === USER_CANCELED -> stop + записывает abortedPlanAtStepIdx (не будит отменённую задачу на следующем ходе!)
      const tCanceled = writeTranscriptFile(tmp, 'plan-canceled.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Сделай рефакторинг' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'update_steps', args: { steps: openStepsJson } }],
        },
      ]);
      const rReason = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-reason-1',
          transcriptPath: tCanceled,
          terminationReason: 'USER_CANCELED',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rReason, { decision: 'stop' });

      fs.appendFileSync(
        tCanceled,
        JSON.stringify({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Понял, а где конфиг?' }) +
          '\n' +
          JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Конфиг в корне.' }) +
          '\n',
        'utf8',
      );
      const rAfterCancel = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-reason-1',
          transcriptPath: tCanceled,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Понял, а где конфиг?',
        },
        { dataDir },
      );
      assert.deepEqual(rAfterCancel, { decision: 'stop' });

      // Кейс 9: Живой регресс из аудита (беседа 59939332): обычный вопрос агента со знаком «?» и прошлый ход с ask_question -> строго stop!
      const tAudit599 = writeTranscriptFile(tmp, 'plan-audit-599.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Разверни модуль' },
        {
          step_index: 14,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'ask_question', args: { questions: [] } }],
        },
        { step_index: 16, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Кодекс прошёл по верхам' },
        {
          step_index: 17,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'Сделаем? И скажи сразу: прошивку `deep-product-architect` ставим тебе глобально на все проекты?',
        },
      ]);
      const rAudit599 = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'audit-599',
          transcriptPath: tAudit599,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
        },
        { dataDir },
      );
      assert.deepEqual(rAudit599, { decision: 'stop' });

      // Кейс 10: Технический знак «?» внутри ссылки sidecar://...?auto_open=true или блока кода НЕ мешает автовозврату незакрытого плана!
      const tUrlQ = writeTranscriptFile(tmp, 'plan-url-q.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Собери модуль' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'update_steps', args: { steps: openStepsJson } }],
        },
        { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Дай ссылку на панель' },
        {
          step_index: 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: 'Вот ссылка: [Пульт](sidecar://antigravity-ru-cockpit/cockpit/?auto_open=true) и код `a ? b : c`.',
        },
      ]);
      const rUrlQ = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'plan-url-q-1',
          transcriptPath: tUrlQ,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'Дай ссылку на панель',
        },
        { dataDir },
      );
      assert.equal(rUrlQ.decision, 'continue');

      // Итоговый счётчик в plan_guard_events.jsonl — ровно 1 срабатывание (кейс 1)
      const summary = readGuardSummary(dataDir, 'plan-sess-1');
      assert.equal(summary.planGuardCount, 1);
      assert.equal(summary.planGuardEvents[0].openStepsCount, 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 05: Сквозная интеграция счётчиков сторожей в MCP-сервере и UI', () => {
  it('CockpitSnapshot отдаёт modelGuardEvents и planGuardEvents, а dist/app.html содержит кликабельные плашки сторожей и 5 режимов', async () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const brainDir = path.join(tmp, 'brain');
      const hudPath = path.join(tmp, 'hud.json');
      const convId = '77777777-1111-4111-8111-777777777777';

      const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
      fs.mkdirSync(logsDir, { recursive: true });
      const tPath = path.join(logsDir, 'transcript.jsonl');
      fs.writeFileSync(
        tPath,
        [
          { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Сделай фичу' },
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            input_tokens: 50_000,
            cache_read_tokens: 100_000,
            output_tokens: 5_000,
            tool_calls: [
              {
                name: 'update_steps',
                args: { steps: '[{"title":"Шаг","status":"in_progress"}]' },
              },
            ],
          },
          { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'А тесты есть?' },
          { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Да, тесты есть.' },
        ]
          .map((s) => JSON.stringify(s))
          .join('\n') + '\n',
        'utf8',
      );

      // Вызываем оба сторожа вживую
      runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: convId,
          toolCall: { name: 'invoke_subagent', args: { TypeName: 'coder', Model: 'flash_lite' } },
        },
        { dataDir },
      );
      runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: convId,
          transcriptPath: tPath,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'А тесты есть?',
        },
        { dataDir },
      );

      const { server } = createCockpitServer({
        brainDir,
        dataDir,
        hudPath,
        lsClient: { callRpc: async () => ({ ok: false, errorCode: 'OFFLINE' }) },
      });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't05-client', version: '1.0.0' });
      await Promise.all([server.connect(st), client.connect(ct)]);

      try {
        const res = await client.callTool({
          name: 'cockpit_get_snapshot',
          arguments: { conversationId: convId },
        });
        const sc = res.structuredContent;
        assert.equal(sc.guards.modelGuardCount, 1);
        assert.equal(sc.guards.planGuardCount, 1);
        assert.equal(sc.guards.modelGuardEvents[0].originalModel, 'flash_lite');
        assert.equal(sc.guards.planGuardEvents[0].openStepsCount, 1);
      } finally {
        await client.close();
        await server.close();
      }

      const appHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html'), 'utf8');
      assert.match(appHtml, /id="btn-guard-model"/);
      assert.match(appHtml, /id="btn-guard-plan"/);
      assert.match(appHtml, /4\. Чат \/ Доки/);
      assert.match(appHtml, /Чат\/Доки/);
      assert.match(appHtml, /id="drain-alert-banner"/);
      assert.match(appHtml, /id="handoff-alert-compact"/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('автоматически открывает Пульт Сессии 1 раз в новой беседе человека и возвращает прерванную на полпути задачу без update_steps', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');

      // 1. Автооткрытие Пульта Сессии в новой сессии человека (ровно 1 раз, субагентов не трогает)
      const humanTPath = writeTranscriptFile(tmp, 'human-new/transcript.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Привет, начнём работу' },
      ]);
      const firstPre = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'human-1', transcriptPath: humanTPath, workspacePaths: ['C:/proj'] },
        { dataDir },
      );
      assert.equal(firstPre.injectSteps?.length, 1);
      assert.equal(
        firstPre.injectSteps[0].systemMessage.metadata?.user_markdown,
        '[Пульт Сессии](sidecar://antigravity-ru-cockpit/cockpit/?auto_open=true)',
      );

      const secondPre = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'human-1', transcriptPath: humanTPath, workspacePaths: ['C:/proj'] },
        { dataDir },
      );
      assert.deepEqual(secondPre, {}, 'Повторный ход не должен дублировать автооткрытие Пульта');

      const subTPath = writeTranscriptFile(tmp, 'sub-new/transcript.jsonl', [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: 'Subagent started' },
      ]);
      const subPre = runHookCli(
        'pre-invocation.mjs',
        { conversationId: 'sub-1', transcriptPath: subTPath },
        { dataDir },
      );
      assert.deepEqual(subPre, {}, 'Фоновый субагент не должен получать автооткрытие Пульта');

      // 2. Задача прервана попутным вопросом посреди инструментов (даже БЕЗ вызова update_steps)
      const midTPath = writeTranscriptFile(tmp, 'mid-interrupt/transcript.jsonl', [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Почини квоты и связь Пульта' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          content: '',
          tool_calls: [{ name: 'read_file', args: { Path: 'C:/a.js' } }],
        },
        { step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'А можно автооткрытие в каждой сессии?' },
        { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'Да, конечно можно сделать.' },
      ]);

      const stopRes = runHookCli(
        'stop-plan-guard.mjs',
        {
          conversationId: 'mid-1',
          transcriptPath: midTPath,
          terminationReason: 'NO_TOOL_CALL',
          fullyIdle: true,
          continuationActive: false,
          lastUserInput: 'А можно автооткрытие в каждой сессии?',
        },
        { dataDir },
      );
      assert.equal(stopRes.decision, 'continue');
      assert.match(stopRes.reason, /попутный вопрос посреди выполнения предыдущей задачи/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('перехватывает ловушку Model: "pro" в invoke_subagent и run_workflow (даёт Hydrogen XHigh в Antigravity 2.36-2.37) и заменяет на "inherit"', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');

      const subPro = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'pro-trap-1',
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: 'research', Model: 'pro', Role: 'Spec Reviewer' },
          },
        },
        { dataDir },
      );
      assert.equal(subPro.decision, 'allow');
      assert.deepEqual(subPro.overwrite, { Model: 'inherit' });

      const subFlash = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'pro-trap-1',
          toolCall: {
            name: 'invoke_subagent',
            args: { TypeName: 'research', Model: 'flash', Role: 'File Recon' },
          },
        },
        { dataDir },
      );
      assert.equal(subFlash.decision, 'allow');
      assert.equal(subFlash.overwrite, undefined, 'Model: "flash" для разведки должен оставаться разрешённым');

      const wfPro = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'pro-trap-1',
          toolCall: {
            name: 'run_workflow',
            args: {
              Description: 'Audit',
              Script: 'res = agent("review", model="pro")',
            },
          },
        },
        { dataDir },
      );
      assert.equal(wfPro.decision, 'allow');
      assert.equal(wfPro.overwrite?.Script, 'res = agent("review", model="inherit")');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Сторож языка в PreToolUse[2] блокирует английские update_steps / update_focus и пропускает русские планы с техтерминами', () => {
    const tmp = makeTempDir();
    try {
      const dataDir = path.join(tmp, 'data');
      const hooksCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin', 'hooks.json'), 'utf8'));
      const preToolArr = hooksCfg['antigravity-ru-cockpit'].PreToolUse;
      assert.ok(
        preToolArr.some((item) => item.matcher === 'update_steps|update_focus'),
        'В hooks.json должен быть перехватчик update_steps|update_focus',
      );

      // Английский план (как в живой беседе 8325eb1e) -> deny
      const engSteps = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'lang-guard-1',
          toolCall: {
            name: 'update_steps',
            args: {
              steps: JSON.stringify([
                { status: 'in_progress', title: 'Run Neon High code review on Tickets 03-05' },
                { status: 'pending', title: 'Update traceability and commit Tickets 03-05' },
              ]),
            },
          },
        },
        { dataDir },
      );
      assert.equal(engSteps.decision, 'deny');
      assert.match(engSteps.reason, /строго на русском языке/i);

      // Английский статус фокуса -> deny
      const engFocus = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'lang-guard-1',
          toolCall: {
            name: 'update_focus',
            args: { focus: 'Inspecting auth token refresh flow' },
          },
        },
        { dataDir },
      );
      assert.equal(engFocus.decision, 'deny');
      assert.match(engFocus.reason, /строго на русском языке/i);

      // Русский план со смешанными техтерминами и командами -> allow
      const ruSteps = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'lang-guard-1',
          toolCall: {
            name: 'update_steps',
            args: {
              steps: [
                { status: 'in_progress', title: 'Прогнать npm test и git status (TDD)' },
                { status: 'pending', title: 'Обновить traceability.md и закоммитить' },
              ],
            },
          },
        },
        { dataDir },
      );
      assert.deepEqual(ruSteps, { decision: 'allow' });

      // Русский фокус с техтерминами -> allow
      const ruFocus = runHookCli(
        'pre-tool-guard.mjs',
        {
          conversationId: 'lang-guard-1',
          toolCall: {
            name: 'update_focus',
            args: { focus: 'Проверяю pre-tool-guard.mjs и hooks.json' },
          },
        },
        { dataDir },
      );
      assert.deepEqual(ruFocus, { decision: 'allow' });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
