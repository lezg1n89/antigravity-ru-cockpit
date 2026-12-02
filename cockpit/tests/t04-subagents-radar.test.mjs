import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { InMemoryTransport } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';

import { buildSubagentsSnapshot } from '../plugin/src/providers.mjs';
import { createCockpitServer } from '../plugin/src/server.mjs';
import { calculateTokenAggregates } from '../plugin/src/telemetry/aggregates.mjs';
import {
  BURN_RATE_ALERT_THRESHOLD_PER_MIN,
  calculateSubagentMetrics,
  formatSubagentSpendLabel,
} from '../plugin/src/subagents/metrics.mjs';
import {
  isJuniorModel,
  JUNIOR_MODEL_RE,
  parseModelAndEffort,
} from '../plugin/src/subagents/models.mjs';
import {
  computeSubagentStatus,
  RUNNING_ACTIVITY_WINDOW_MS,
  sortSubagentCards,
  STUCK_TURN_MS,
  summarizeSubagentStatuses,
} from '../plugin/src/subagents/status.mjs';
import {
  buildSubagentTree,
  getDescendantConversationIds,
  MAX_DEPTH,
} from '../plugin/src/subagents/tree.mjs';
import { TranscriptReader } from '../plugin/src/telemetry/reader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugin');

function makeTempDir(prefix = 'cockpit-t04-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeNestedTranscript(brainDir, convId, lines, mtimeDate = null) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const tPath = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(
    tPath,
    lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n',
    'utf8',
  );
  if (mtimeDate) {
    fs.utimesSync(tPath, mtimeDate, mtimeDate);
  }
  return tPath;
}

describe('Тикет 04 (F-08): Парсер шкалы моделей конца 2026 года и эффорта (models.mjs)', () => {
  it('корректно разбирает все 3 ступени иерархии моделей, неизвестные модели и русский эффорт', () => {
    // 1. Первая секунда запуска (пустая строка модели)
    const startingInherit = parseModelAndEffort('', 'inherit', 'research');
    assert.equal(startingInherit.modelLabel, 'Наследует старшую');
    assert.equal(startingInherit.effortLabel, 'Старт...');
    assert.equal(startingInherit.tier, 'flagship');
    assert.equal(startingInherit.isJunior, false);

    const startingEmpty = parseModelAndEffort('', '', '');
    assert.equal(startingEmpty.modelLabel, 'Наследует старшую');
    assert.equal(startingEmpty.effortLabel, 'Старт...');

    const startingCustom = parseModelAndEffort('', 'Gemini 4 Carbon', '');
    assert.equal(startingCustom.modelLabel, 'Gemini 4 Carbon');
    assert.equal(startingCustom.effortLabel, 'Старт...');

    // 2. Ступень 1: старшие флагманы
    const carbonHigh = parseModelAndEffort('gemini-4-carbon-high');
    assert.equal(carbonHigh.modelLabel, 'Gemini 4 Carbon');
    assert.equal(carbonHigh.effortLabel, 'Высокий');
    assert.equal(carbonHigh.tier, 'flagship');
    assert.equal(carbonHigh.isJunior, false);

    const fableXhigh = parseModelAndEffort('claude-fable-5-2-xhigh');
    assert.equal(fableXhigh.modelLabel, 'Claude Fable 5.2');
    assert.equal(fableXhigh.effortLabel, 'Макс. (XHigh)');
    assert.equal(fableXhigh.tier, 'flagship');
    assert.equal(fableXhigh.isJunior, false);

    const opusMed = parseModelAndEffort('claude-opus-5-5-medium');
    assert.equal(opusMed.modelLabel, 'Claude Opus 5.5');
    assert.equal(opusMed.effortLabel, 'Средний');
    assert.equal(opusMed.tier, 'flagship');

    // 3. Ступень 2: сильные агентные кодеры (Neon, Argon, Sonnet 5.5)
    const neonXhigh = parseModelAndEffort('gemini-4-neon-xhigh');
    assert.equal(neonXhigh.modelLabel, 'Gemini 4 Neon');
    assert.equal(neonXhigh.effortLabel, 'Макс. (XHigh)');
    assert.equal(neonXhigh.tier, 'coder');
    assert.equal(neonXhigh.isJunior, false);

    const argonLow = parseModelAndEffort('gemini-4-argon-low');
    assert.equal(argonLow.modelLabel, 'Gemini 4 Argon');
    assert.equal(argonLow.effortLabel, 'Низкий');
    assert.equal(argonLow.tier, 'coder');
    assert.equal(argonLow.isJunior, false);

    const sonnetHigh = parseModelAndEffort('claude-sonnet-5-5-high');
    assert.equal(sonnetHigh.modelLabel, 'Claude Sonnet 5.5');
    assert.equal(sonnetHigh.effortLabel, 'Высокий');
    assert.equal(sonnetHigh.tier, 'coder');

    const neonDefault = parseModelAndEffort('gemini-4-neon');
    assert.equal(neonDefault.modelLabel, 'Gemini 4 Neon');
    assert.equal(neonDefault.effortLabel, 'Средний');

    // Разрешённый в Рое быстрый исполнитель: Gemini 4 Hydrogen (High / XHigh)
    const hydroHigh = parseModelAndEffort('gemini-4-hydrogen-high');
    assert.equal(hydroHigh.modelLabel, 'Gemini 4 Hydrogen');
    assert.equal(hydroHigh.effortLabel, 'Высокий');
    assert.equal(hydroHigh.tier, 'coder');
    assert.equal(hydroHigh.isJunior, false);
    assert.equal(isJuniorModel('gemini-4-hydrogen-high'), false);
    assert.equal(isJuniorModel('gemini-4-hydrogen-tiered-high'), false);
    assert.equal(isJuniorModel('gemini-4-hydrogen-xhigh'), false);
    assert.equal(isJuniorModel('gemini-4-hydrogen-low'), true);

    const hydroTieredHigh = parseModelAndEffort('gemini-4-hydrogen-tiered-high');
    assert.equal(hydroTieredHigh.modelLabel, 'Gemini 4 Hydrogen');
    assert.equal(hydroTieredHigh.effortLabel, 'Высокий');
    assert.equal(hydroTieredHigh.tier, 'coder');
    assert.equal(hydroTieredHigh.isJunior, false);

    // 4. Неизвестные будущие модели с заглавных букв
    const futureModel = parseModelAndEffort('gemini-5-ultra-high');
    assert.equal(futureModel.modelLabel, 'Gemini 5 Ultra');
    assert.equal(futureModel.effortLabel, 'Высокий');
    assert.equal(futureModel.isJunior, false);

    const futureBare = parseModelAndEffort('gemini-5-ultra');
    assert.equal(futureBare.modelLabel, 'Gemini 5 Ultra');
    assert.equal(futureBare.effortLabel, 'Средний');
  });

  it('распознаёт запрещённый младший уровень Haiku 5.5 и даёт исключение isAllowedJunior строго для browser', () => {
    const forbiddenInputs = [
      ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
      ['gemini-3-8-flash', 'Gemini 3.8 Flash'],
      ['claude-haiku-5-5', 'Claude Haiku 5.5'],
      ['flash', 'Flash'],
      ['flash_lite', 'Flash Lite'],
    ];

    for (const [raw, expectedLabel] of forbiddenInputs) {
      assert.equal(JUNIOR_MODEL_RE.test(raw), true);
      assert.equal(isJuniorModel(raw), true);

      const nonBrowser = parseModelAndEffort(raw, '', 'research');
      assert.equal(nonBrowser.modelLabel, expectedLabel);
      assert.equal(nonBrowser.tier, 'junior_forbidden');
      assert.equal(nonBrowser.isJunior, true);
      assert.equal(nonBrowser.isAllowedJunior, false);
      assert.equal(nonBrowser.juniorBadge, 'Уровень Haiku (запрещён)');

      const browserAllowed = parseModelAndEffort(raw, '', 'browser');
      assert.equal(browserAllowed.isJunior, true);
      assert.equal(browserAllowed.isAllowedJunior, true);
      assert.equal(browserAllowed.juniorBadge, 'Браузер: норма');
    }
  });
});

describe('Тикет 04 (F-07): Конечный автомат статусов, счётчики и сортировка (status.mjs)', () => {
  it('соблюдает строгий приоритет error -> done -> running -> waiting', () => {
    const nowMs = 1_795_445_000_000;

    // 1. error перебивает и done (killed), и running (свежий mtime)
    const errByStatus = computeSubagentStatus(
      {
        id: 'sub-err-1',
        source: 'swarm',
        swarmName: 'worker-1',
        isKilled: true,
        entry: {
          lastStatus: 'ERROR',
          lastMtimeMs: nowMs - 1000,
          consecutiveToolErrors: 0,
        },
      },
      { nowMs, killedSwarmNames: ['worker-1'] },
    );
    assert.equal(errByStatus.status, 'error');
    assert.equal(errByStatus.shortLabel, 'сбой');
    assert.equal(errByStatus.drainAlert, true);

    const errBy3Tools = computeSubagentStatus(
      {
        id: 'sub-err-2',
        source: 'invoke_subagent',
        hasParentDoneSignal: true,
        entry: {
          lastStatus: 'DONE',
          lastMtimeMs: nowMs - 1000,
          consecutiveToolErrors: 3,
        },
      },
      { nowMs },
    );
    assert.equal(errBy3Tools.status, 'error');

    const errByBurnRate = computeSubagentStatus(
      {
        id: 'sub-err-3',
        source: 'invoke_subagent',
        entry: { lastStatus: 'RUNNING', lastMtimeMs: nowMs - 1000, consecutiveToolErrors: 0 },
      },
      { nowMs, metrics: { drainByBurnRate: true, drainAlert: true, consecutiveToolErrors: 0 } },
    );
    assert.equal(errByBurnRate.status, 'error');

    // 2. done (убитый участник Роя и одиночный субагент с сигналом завершения) перебивает свежий mtime
    const doneSwarm = computeSubagentStatus(
      {
        id: 'sub-done-swarm',
        source: 'swarm',
        swarmName: 'coder-1',
        entry: { lastStatus: 'DONE', lastMtimeMs: nowMs - 2000, consecutiveToolErrors: 0 },
      },
      { nowMs, killedSwarmNames: ['coder-1'] },
    );
    assert.equal(doneSwarm.status, 'done');
    assert.equal(doneSwarm.shortLabel, 'готов');

    const doneSingle = computeSubagentStatus(
      {
        id: 'sub-done-single',
        source: 'invoke_subagent',
        hasParentDoneSignal: true,
        entry: { lastStatus: 'DONE', lastMtimeMs: nowMs - 2000, consecutiveToolErrors: 0 },
      },
      { nowMs },
    );
    assert.equal(doneSingle.status, 'done');

    // 3. running: по статусу IN_PROGRESS, по незакрытым tool_calls, по окну < 45с
    const runStatus = computeSubagentStatus(
      {
        id: 'sub-run-1',
        source: 'invoke_subagent',
        entry: { lastStatus: 'IN_PROGRESS', lastMtimeMs: nowMs - 120_000, consecutiveToolErrors: 0 },
      },
      { nowMs },
    );
    assert.equal(runStatus.status, 'running');
    assert.equal(runStatus.shortLabel, 'раб');

    const runPendingTools = computeSubagentStatus(
      {
        id: 'sub-run-2',
        source: 'swarm',
        swarmName: 'tester',
        entry: {
          lastStatus: 'DONE',
          lastMtimeMs: nowMs - 120_000,
          lastPlannerToolCallsCount: 2,
          toolResponsesSinceLastPlanner: 1,
          consecutiveToolErrors: 0,
        },
      },
      { nowMs },
    );
    assert.equal(runPendingTools.status, 'running');

    const runRecentMtime = computeSubagentStatus(
      {
        id: 'sub-run-3',
        source: 'swarm',
        swarmName: 'reviewer',
        entry: {
          lastStatus: 'DONE',
          lastMtimeMs: nowMs - (RUNNING_ACTIVITY_WINDOW_MS - 5000),
          lastPlannerToolCallsCount: 0,
          toolResponsesSinceLastPlanner: 0,
          consecutiveToolErrors: 0,
        },
      },
      { nowMs },
    );
    assert.equal(runRecentMtime.status, 'running');

    // 4. waiting: незакрытый узел старше 45с без ошибок и без ожидающих tool_calls
    const waitingNode = computeSubagentStatus(
      {
        id: 'sub-wait-1',
        source: 'swarm',
        swarmName: 'architect',
        entry: {
          lastStatus: 'DONE',
          lastMtimeMs: nowMs - (RUNNING_ACTIVITY_WINDOW_MS + 10_000),
          lastPlannerToolCallsCount: 1,
          toolResponsesSinceLastPlanner: 1,
          consecutiveToolErrors: 0,
        },
      },
      { nowMs },
    );
    assert.equal(waitingNode.status, 'waiting');
    assert.equal(waitingNode.shortLabel, 'ждёт');
  });

  it('сортирует карточки в порядке error -> running -> waiting -> done и считает сводку', () => {
    const sorted = sortSubagentCards([
      { id: 'd1', status: 'done', lastActivityMs: 100 },
      { id: 'w1', status: 'waiting', lastActivityMs: 200 },
      { id: 'r1', status: 'running', lastActivityMs: 300 },
      { id: 'e1', status: 'error', lastActivityMs: 50 },
      { id: 'd2', status: 'done', lastActivityMs: 500 },
    ]);
    assert.deepEqual(
      sorted.map((x) => x.id),
      ['e1', 'r1', 'w1', 'd2', 'd1'],
    );

    const summary = summarizeSubagentStatuses(sorted);
    assert.deepEqual(summary, { running: 1, waiting: 1, done: 2, error: 1, total: 5 });
  });
});

describe('Тикет 04 (F-06): Рекурсивное дерево потомков до 5 уровней и защита от циклов (tree.mjs)', () => {
  it('связывает invoke_subagent, swarm (add/kill + окно времени) и run_workflow, возвращая nodes и descendantIds', () => {
    const tmp = makeTempDir();
    try {
      const rootId = '10000000-0000-4000-8000-000000000000';
      const subInvokeId = '10000000-0000-4000-8000-000000000001';
      const swarmDirectId = '10000000-0000-4000-8000-000000000002';
      const swarmWindowId = '10000000-0000-4000-8000-000000000003';
      const workflowChildId = '10000000-0000-4000-8000-000000000004';
      const unrelatedRootId = '99999999-0000-4000-8000-000000000009';

      writeNestedTranscript(tmp, rootId, [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-11-23T20:00:00Z',
          content: 'Собери весь проект силами Роя',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-23T20:00:05Z',
          model: 'gemini-4-carbon-high',
          input_tokens: 10000,
          cache_read_tokens: 20000,
          output_tokens: 1000,
          tool_calls: [
            {
              name: 'invoke_subagent',
              args: {
                Role: '"Исследователь API"',
                TypeName: '"research"',
                Model: '"inherit"',
              },
            },
          ],
        },
        {
          step_index: 2,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-23T20:00:06Z',
          content: `Subagent started with conversationId=${subInvokeId}`,
        },
        {
          step_index: 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-23T20:01:00Z',
          model: 'gemini-4-carbon-high',
          input_tokens: 12000,
          cache_read_tokens: 22000,
          output_tokens: 800,
          tool_calls: [
            {
              name: 'swarm',
              args: {
                action: '"add"',
                name: '"coder-a"',
                model: '"gemini-4-neon-xhigh"',
                brief: '"Собери модуль A"',
              },
            },
          ],
        },
        {
          step_index: 4,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-23T20:01:02Z',
          content: `Spawned swarm worker coder-a (${swarmDirectId})`,
        },
        {
          step_index: 5,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-23T20:02:00Z',
          model: 'gemini-4-carbon-high',
          input_tokens: 13000,
          cache_read_tokens: 25000,
          output_tokens: 700,
          tool_calls: [
            {
              name: 'swarm',
              args: {
                action: '"add"',
                name: '"verifier-b"',
                brief: '"Проверь модуль A"',
              },
            },
          ],
        },
        {
          step_index: 6,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-23T20:05:00Z',
          model: 'gemini-4-carbon-high',
          input_tokens: 14000,
          cache_read_tokens: 26000,
          output_tokens: 500,
          tool_calls: [
            {
              name: 'run_workflow',
              args: {
                Description: '"Аудит безопасности"',
              },
            },
          ],
        },
        {
          step_index: 7,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-23T20:05:40Z',
          content: 'Workflow completed successfully.',
        },
        {
          step_index: 8,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          created_at: '2026-11-23T20:06:00Z',
          content: `[Message] sender=${subInvokeId} content=Subagent finished task with result`,
        },
        {
          step_index: 9,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-11-23T20:06:10Z',
          tool_calls: [
            {
              name: 'swarm',
              args: { action: '"kill"', name: '"coder-a"' },
            },
          ],
        },
      ]);

      writeNestedTranscript(tmp, subInvokeId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: '2026-11-23T20:00:07Z', content: 'You are research subagent' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-23T20:00:10Z', model: 'gemini-4-carbon-high', input_tokens: 5000, cache_read_tokens: 10000, output_tokens: 1000, content: 'API изучен.' },
      ]);

      writeNestedTranscript(tmp, swarmDirectId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: '2026-11-23T20:01:03Z', content: 'recorded on the board as #1 for @coder-a' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-23T20:01:20Z', model: 'gemini-4-neon-xhigh', input_tokens: 15000, cache_read_tokens: 30000, output_tokens: 2000, content: 'Модуль A готов.' },
      ]);

      // Этот участник Роя НЕ вернул UUID в GENERIC — находится через brain/<id> по SYSTEM_MESSAGE и окну времени
      writeNestedTranscript(tmp, swarmWindowId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: '2026-11-23T20:02:05Z', content: 'You are verifier-b, one agent in a swarm. Assignment recorded on the board as #2 for @verifier-b' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-23T20:02:20Z', model: 'claude-opus-5-5-high', input_tokens: 8000, cache_read_tokens: 12000, output_tokens: 1500, content: 'Проверяю...' },
      ]);

      // Дочерний агент run_workflow без USER_EXPLICIT, созданный в окне 20:05:00..20:05:40
      writeNestedTranscript(tmp, workflowChildId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: '2026-11-23T20:05:10Z', content: 'Workflow worker step' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-11-23T20:05:25Z', model: 'gemini-4-argon-medium', input_tokens: 4000, cache_read_tokens: 6000, output_tokens: 500, content: 'Аудит пройден.' },
      ]);

      // Чужая корневая беседа человека в том же окне времени — НЕ должна попасть в дерево!
      writeNestedTranscript(tmp, unrelatedRootId, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-11-23T20:05:12Z', content: 'Совсем другая беседа пользователя' },
      ]);

      const reader = new TranscriptReader();
      const tree = buildSubagentTree({ brainDir: tmp, rootConversationId: rootId, reader });

      assert.equal(tree.nodes.length, 4);
      assert.deepEqual(
        new Set(tree.descendantIds),
        new Set([subInvokeId, swarmDirectId, swarmWindowId, workflowChildId]),
      );
      assert.equal(tree.descendantIds.includes(unrelatedRootId), false);
      assert.deepEqual(tree.killedSwarmNames, ['coder-a']);

      const invokeNode = tree.nodes.find((n) => n.id === subInvokeId);
      assert.equal(invokeNode.source, 'invoke_subagent');
      assert.equal(invokeNode.role, 'Исследователь API');
      assert.equal(invokeNode.hasParentDoneSignal, true);
      assert.equal(invokeNode.depth, 1);

      const swarmNodeA = tree.nodes.find((n) => n.id === swarmDirectId);
      assert.equal(swarmNodeA.source, 'swarm');
      assert.equal(swarmNodeA.isKilled, true);

      const swarmNodeB = tree.nodes.find((n) => n.id === swarmWindowId);
      assert.equal(swarmNodeB.source, 'swarm');
      assert.equal(swarmNodeB.role, 'verifier-b');
      assert.equal(swarmNodeB.isKilled, false);

      const wfNode = tree.nodes.find((n) => n.id === workflowChildId);
      assert.equal(wfNode.source, 'run_workflow');
      assert.equal(wfNode.workflowCompleted, true);

      // Удобный помощник getDescendantConversationIds возвращает тот же плоский список
      const flatIds = getDescendantConversationIds(tmp, rootId, reader);
      assert.deepEqual(new Set(flatIds), new Set(tree.descendantIds));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('ограничивает глубину дерева строго MAX_DEPTH = 5 и защищён от циклов visited', () => {
    const tmp = makeTempDir();
    try {
      // Цепочка из 7 узлов: root(0) -> L1 -> L2 -> L3 -> L4 -> L5 -> L6, плюс цикл L2 -> root и L3 -> L1!
      const ids = [
        '20000000-0000-4000-8000-000000000000', // root (depth 0)
        '20000000-0000-4000-8000-000000000001', // L1
        '20000000-0000-4000-8000-000000000002', // L2
        '20000000-0000-4000-8000-000000000003', // L3
        '20000000-0000-4000-8000-000000000004', // L4
        '20000000-0000-4000-8000-000000000005', // L5
        '20000000-0000-4000-8000-000000000006', // L6 (должен быть отсечён!)
      ];

      for (let i = 0; i < ids.length; i++) {
        const steps = [];
        if (i === 0) {
          steps.push({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Глубокое дерево' });
        } else {
          steps.push({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `Помощник уровня ${i}` });
        }

        if (i + 1 < ids.length) {
          steps.push({
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            tool_calls: [{ name: 'invoke_subagent', args: { Role: `"Агент ур.${i + 1}"` } }],
          });
          // Добавляем перекрёстные циклические ссылки на root и L1 внутри ответа / SYSTEM_MESSAGE!
          const extraCycle = i === 2 ? ` backlink=${ids[0]}` : i === 3 ? ` sender=${ids[1]}` : '';
          steps.push({
            step_index: 2,
            source: 'SYSTEM',
            type: 'GENERIC',
            content: `spawned ${ids[i + 1]}${extraCycle}`,
          });
        }
        writeNestedTranscript(tmp, ids[i], steps);
      }

      const reader = new TranscriptReader();
      const tree = buildSubagentTree({ brainDir: tmp, rootConversationId: ids[0], reader });

      assert.equal(MAX_DEPTH, 5);
      assert.equal(tree.maxDepthReached, 5);
      assert.equal(tree.nodes.length, 5);
      assert.deepEqual(
        tree.nodes.map((n) => ({ id: n.id, depth: n.depth })),
        [
          { id: ids[1], depth: 1 },
          { id: ids[2], depth: 2 },
          { id: ids[3], depth: 3 },
          { id: ids[4], depth: 4 },
          { id: ids[5], depth: 5 },
        ],
      );
      assert.equal(tree.descendantIds.includes(ids[6]), false, 'Узел 6-го уровня обязан быть отсечён MAX_DEPTH = 5');
      assert.equal(tree.descendantIds.includes(ids[0]), false, 'Корневой узел не должен попадать в descendantIds');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 04 (F-09): Личные метрики памяти 512k, расход и темп помощника (metrics.mjs)', () => {
  it('переиспользует формулы context.mjs, определяет пороги полоски и ловит слив по темпу/ошибкам', () => {
    const nowMs = 1_795_445_000_000;

    // 1. Спокойный помощник (< 80% памяти, умеренный темп 8k/м)
    const calmEntry = {
      lastPlanner: {
        inputTokens: 18_000,
        cacheReadTokens: 130_000,
        outputTokens: 10_000,
        model: 'gemini-4-neon-high',
      },
      plannerSteps: [
        { createdAtMs: nowMs - 60_000, inputTokens: 18_000, cacheReadTokens: 130_000, outputTokens: 6_000 },
      ],
      consecutiveToolErrors: 0,
    };
    const mCalm = calculateSubagentMetrics(calmEntry, { nowMs, role: 'Кодер' });
    assert.equal(mCalm.ctxUsed, 158_000);
    assert.equal(mCalm.ctxLeft, 354_000);
    assert.equal(mCalm.ctxLeftStr, '354k');
    assert.equal(mCalm.memoryLevel, 'ok');
    assert.equal(mCalm.spentTokens, 154_000);
    assert.equal(mCalm.burnRatePerMin, 8_000);
    assert.equal(mCalm.drainAlert, false);
    assert.equal(formatSubagentSpendLabel(mCalm, 'running'), 'расход 154k (8k/м)');
    assert.equal(formatSubagentSpendLabel(mCalm, 'done'), 'расход 154k (Готов)');

    // 2. Нагруженный помощник (85% от 512k = 435.2k -> warn)
    const warnEntry = {
      lastPlanner: { inputTokens: 50_000, cacheReadTokens: 365_200, outputTokens: 20_000 },
      plannerSteps: [],
      consecutiveToolErrors: 0,
    };
    const mWarn = calculateSubagentMetrics(warnEntry, { nowMs });
    assert.equal(mWarn.ctxUsedPct, 85);
    assert.equal(mWarn.memoryLevel, 'warn');

    // 3. Близкий к потолку и сжигающий лимит (95% от 512k = 486.4k >= 90% -> danger, >= 50k/мин -> drainAlert)
    const hotEntry = {
      lastPlanner: { inputTokens: 120_000, cacheReadTokens: 336_400, outputTokens: 30_000 },
      plannerSteps: [
        { createdAtMs: nowMs - 30_000, inputTokens: 120_000, cacheReadTokens: 336_400, outputTokens: 60_000 },
      ],
      consecutiveToolErrors: 0,
    };
    const mHot = calculateSubagentMetrics(hotEntry, { nowMs, role: 'Зацикленный' });
    assert.equal(mHot.ctxUsedPct, 95);
    assert.equal(mHot.memoryLevel, 'danger');
    assert.ok(mHot.burnRatePerMin >= BURN_RATE_ALERT_THRESHOLD_PER_MIN);
    assert.equal(mHot.drainByBurnRate, true);
    assert.equal(mHot.drainAlert, true);
    assert.match(mHot.drainReason, /Зацикленный/);
  });
});

describe('Тикет 04 (F-06..F-10): Сквозная интеграция с MCP-сервером, агрегацией токенов и UI', () => {
  it('cockpit_get_snapshot включает токены потомков в «За сессию», собирает радар, а cockpit_get_agent_report отдаёт русскую сводку и временный файл', async () => {
    const tmp = makeTempDir();
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const wsDir = path.join(tmp, 'project-ws');
      fs.mkdirSync(wsDir, { recursive: true });

      const now = Date.now();
      const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

      const rootId = '30000000-0000-4000-8000-000000000000';
      const errSubId = '30000000-0000-4000-8000-000000000001';
      const runSubId = '30000000-0000-4000-8000-000000000002';
      const deepSubId = '30000000-0000-4000-8000-000000000003';
      const browserSubId = '30000000-0000-4000-8000-000000000004';
      const doneIds = Array.from({ length: 6 }, (_, idx) => `30000000-0000-4000-8000-00000000001${idx}`);

      const rootSteps = [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: iso(-120_000),
          workspace_paths: [wsDir],
          content: 'Запусти полный радар субагентов',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-100_000),
          model: 'gemini-4-carbon-high',
          input_tokens: 10_000,
          cache_read_tokens: 40_000,
          output_tokens: 2_000,
          tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Агент с ошибкой"', TypeName: '"coder"' } }],
        },
        { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-99_000), content: `id=${errSubId}` },
        {
          step_index: 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-90_000),
          tool_calls: [{ name: 'swarm', args: { action: '"add"', name: '"neon-coder"', model: '"gemini-4-neon-xhigh"' } }],
        },
        { step_index: 4, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-89_000), content: `id=${runSubId}` },
        {
          step_index: 5,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-80_000),
          tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Браузер-кликер"', TypeName: '"browser"', Model: '"flash"' } }],
        },
        { step_index: 6, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-79_000), content: `id=${browserSubId}` },
      ];

      let nextIdx = 7;
      for (let i = 0; i < doneIds.length; i++) {
        const dId = doneIds[i];
        rootSteps.push({
          step_index: nextIdx++,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-70_000 + i * 2000),
          tool_calls: [{ name: 'swarm', args: { action: '"add"', name: `"done-worker-${i + 1}"` } }],
        });
        rootSteps.push({
          step_index: nextIdx++,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: iso(-69_500 + i * 2000),
          content: `spawned ${dId}`,
        });
        rootSteps.push({
          step_index: nextIdx++,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-69_000 + i * 2000),
          tool_calls: [{ name: 'swarm', args: { action: '"kill"', name: `"done-worker-${i + 1}"` } }],
        });
      }

      writeNestedTranscript(tmp ? brainDir : '', rootId, rootSteps);

      // 1. Помощник с 3 ошибками инструментов подряд -> status: error, drainAlert: true
      writeNestedTranscript(brainDir, errSubId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-98_000), content: 'Start' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: iso(-95_000), model: 'claude-haiku-5-5', input_tokens: 5000, cache_read_tokens: 5000, output_tokens: 1000, content: 'Пытаюсь...' },
        { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'ERROR', created_at: iso(-94_000), content: 'Ошибка 1' },
        { step_index: 3, source: 'SYSTEM', type: 'GENERIC', status: 'ERROR', created_at: iso(-93_000), content: 'Ошибка 2' },
        { step_index: 4, source: 'SYSTEM', type: 'GENERIC', status: 'ERROR', created_at: iso(-92_000), content: 'Ошибка 3' },
      ]);

      // 2. Работающий участник Роя, который сам породил вложенного помощника 2-го уровня
      writeNestedTranscript(brainDir, runSubId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-88_000), content: 'You are neon-coder' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: iso(-5_000),
          model: 'gemini-4-neon-xhigh',
          input_tokens: 30_000,
          cache_read_tokens: 100_000,
          output_tokens: 5_000,
          content: 'Собрал основную логику и делегировал проверку вложенному агенту.',
          tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Вложенный проверяющий"' } }],
        },
        { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-4_000), content: `sub=${deepSubId}` },
      ]);

      // 3. Вложенный помощник 2-го уровня (running по свежему mtime)
      writeNestedTranscript(brainDir, deepSubId, [
        { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-3_000), content: 'Nested helper' },
        { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'RUNNING', created_at: iso(-2_000), model: 'claude-sonnet-5-5-high', input_tokens: 4_000, cache_read_tokens: 6_000, output_tokens: 500, content: 'Проверяю тесты...' },
      ]);

      // 4. Браузерный агент на flash (older than 45s -> waiting, isAllowedJunior: true)
      writeNestedTranscript(
        brainDir,
        browserSubId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-78_000), content: 'Browser helper' },
          { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(-75_000), model: 'gemini-3-8-flash', input_tokens: 2_000, cache_read_tokens: 3_000, output_tokens: 200, content: 'Жду входа владельца.' },
        ],
        new Date(now - 90_000),
      );

      // 5. Шесть завершённых (killed) участников Роя
      for (let i = 0; i < doneIds.length; i++) {
        writeNestedTranscript(
          brainDir,
          doneIds[i],
          [
            { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-68_000 + i * 2000), content: `done-worker-${i + 1}` },
            { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(-65_000 + i * 2000), model: 'gemini-4-argon-medium', input_tokens: 1_000, cache_read_tokens: 2_000, output_tokens: 500, content: `Готово #${i + 1}` },
          ],
          new Date(now - 65_000 + i * 2000),
        );
      }

      const { server } = createCockpitServer({ brainDir, dataDir, hudPath });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't04-test-client', version: '1.0.0' });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      try {
        const snapRes = await client.callTool({
          name: 'cockpit_get_snapshot',
          arguments: { conversationId: rootId },
        });
        const sc = snapRes.structuredContent;

        // Проверка сводки статусов и порядка карточек
        assert.equal(sc.subagents.error, 1);
        assert.equal(sc.subagents.running, 2);
        assert.equal(sc.subagents.waiting, 1);
        assert.equal(sc.subagents.done, 6);
        assert.equal(sc.subagents.total, 10);
        assert.equal(sc.subagents.drainAlert, true);
        assert.match(sc.subagents.drainBanner, /Агент с ошибкой/);
        assert.equal(sc.subagents.maxDepthReached, 2);
        assert.equal(sc.guards.drainGuardCount, 1);

        // Первая карточка — error, затем running (2 шт), затем waiting (1 шт), затем 6 done
        assert.equal(sc.subagents.items[0].id, errSubId);
        assert.equal(sc.subagents.items[0].status, 'error');
        assert.equal(sc.subagents.items[0].isJunior, true);
        assert.equal(sc.subagents.items[0].isAllowedJunior, false);

        const nestedItem = sc.subagents.items.find((it) => it.id === deepSubId);
        assert.equal(nestedItem.depth, 2);
        assert.equal(nestedItem.modelLabel, 'Claude Sonnet 5.5');
        assert.equal(nestedItem.effortLabel, 'Высокий');

        const browserItem = sc.subagents.items.find((it) => it.id === browserSubId);
        assert.equal(browserItem.status, 'waiting');
        assert.equal(browserItem.isJunior, true);
        assert.equal(browserItem.isAllowedJunior, true);
        assert.equal(browserItem.juniorBadge, 'Браузер: норма');

        // Проверка включения токенов потомков в разрез «За сессию» (F-05 / F-06)
        // Корень: 10k + 40k + 2k = 52k. Потомки добавляют минимум 135k + 11k + 10.5k + 5.2k + 6*3.5k = 182.7k -> всего 234.7k
        assert.ok(
          sc.tokens.session.total > 200_000,
          `Ожидалась агрегация токенов корня и потомков в tokens.session.total (> 200k), получили ${sc.tokens.session.total}`,
        );
        assert.equal(sc.tokens.isPartialAggregate, false);

        // Проверка cockpit_get_agent_report (F-10) с записью временного файла для toggle-aux-pane
        const repRes = await client.callTool({
          name: 'cockpit_get_agent_report',
          arguments: {
            conversationId: runSubId,
            role: 'neon-coder',
            writeTempFile: true,
          },
        });
        const rep = repRes.structuredContent;
        assert.equal(rep.found, true);
        assert.equal(rep.modelLabel, 'Gemini 4 Neon');
        assert.equal(rep.effortLabel, 'Макс. (XHigh)');
        assert.match(rep.text, /Отчёт помощника: neon-coder/);
        assert.match(rep.text, /Финальный ответ помощника/);
        assert.match(rep.text, /Собрал основную логику и делегировал проверку вложенному агенту/);
        assert.ok(rep.reportFilePath && fs.existsSync(rep.reportFilePath), 'Ожидался созданный временный файл отчёта');
        assert.match(rep.reportFileUri, /^file:\/\//);
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('регресс #16: не создаёт фантомов из read_board request_id, не путает параллельные swarm add, отсекает чужие Рои и не ставит ложный done спящим воркерам', () => {
    const tmp = makeTempDir();
    try {
      const now = Date.now();
      const iso = (offsetMs) => new Date(now + offsetMs).toISOString();
      const oldDate = new Date(now - 120_000);

      const coordId = '40000000-0000-4000-8000-000000000000';
      const otherCoordId = '50000000-0000-4000-8000-000000000000';
      const workerAId = '40000000-0000-4000-8000-000000000001';
      const workerBId = '40000000-0000-4000-8000-000000000002';
      const foreignWorkerId = '50000000-0000-4000-8000-000000000099';
      const fakeReqId1 = '60000000-0000-4000-8000-000000000011';
      const fakeReqId2 = '60000000-0000-4000-8000-000000000012';

      writeNestedTranscript(tmp, coordId, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(-200_000), content: 'Запусти Рой из двух параллельных воркеров' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-180_000),
          // Два параллельных swarm add в ОДНОМ шаге PLANNER_RESPONSE!
          tool_calls: [
            { name: 'swarm', args: { action: '"add"', name: '"alpha-dev"', brief: '"Делай А"' } },
            { name: 'swarm', args: { action: '"add"', name: '"beta-rev"', brief: '"Проверяй А"' } },
          ],
        },
        { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-179_000), content: '{"status":"added","name":"alpha-dev"}' },
        { step_index: 3, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-179_000), content: '{"status":"added","name":"beta-rev"}' },
        {
          step_index: 4,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-140_000),
          tool_calls: [{ name: 'read_board', args: {} }],
        },
        // Ответ read_board с request_id UUID — не должен плодить фантомы!
        {
          step_index: 5,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: iso(-139_000),
          content: JSON.stringify({
            messages: [
              { seq: 1, agent: 'alpha-dev', text: 'Отчёт', request_id: fakeReqId1 },
              { seq: 2, agent: 'beta-rev', text: 'Ревью', request_id: fakeReqId2 },
            ],
            head: 2,
          }),
        },
        // Входящие уведомления доски со статусом шага DONE — НЕ должны делать живых воркеров done!
        {
          step_index: 6,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          created_at: iso(-130_000),
          content: `[Message] timestamp=${iso(-130_000)} sender=${workerBId} priority=MESSAGE_PRIORITY_HIGH content=[swarm] new board message #2`,
        },
        {
          step_index: 7,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          created_at: iso(-125_000),
          content: `[Message] timestamp=${iso(-125_000)} sender=${workerAId} priority=MESSAGE_PRIORITY_HIGH content=[swarm] new board message #3`,
        },
      ]);

      // Воркер alpha-dev (получил широковещательное уведомление от соседа beta-rev — НЕ вложенный!)
      writeNestedTranscript(
        tmp,
        workerAId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: iso(-178_000), content: `[Message] sender=${coordId} content=You have just started. Your assignment (recorded on the board as #1 for @alpha-dev): Делай А` },
          { step_index: 1, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: iso(-130_000), content: `[Message] sender=${workerBId} content=[swarm] new board message #2` },
          { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(-125_000), model: 'gemini-4-neon-high', input_tokens: 5000, cache_read_tokens: 10000, output_tokens: 500, content: 'Сплю на доске' },
        ],
        oldDate,
      );

      // Воркер beta-rev (спит на доске -> должен быть waiting, НЕ done!)
      writeNestedTranscript(
        tmp,
        workerBId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: iso(-177_000), content: `[Message] sender=${coordId} content=You have just started. Your assignment (recorded on the board as #2 for @beta-rev): Проверяй А` },
          { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(-130_000), model: 'gemini-4-carbon-high', input_tokens: 6000, cache_read_tokens: 12000, output_tokens: 600, content: 'Жду исправлений' },
        ],
        oldDate,
      );

      // Чужой воркер ДРУГОГО Роя в том же окне времени — НЕ должен попасть в дерево coordId!
      writeNestedTranscript(
        tmp,
        foreignWorkerId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: iso(-176_000), content: `[Message] sender=${otherCoordId} content=You have just started. Your assignment (recorded on the board as #1 for @foreign-worker): Чужая задача` },
        ],
        oldDate,
      );

      const snap = buildSubagentsSnapshot({
        brainDir: tmp,
        conversationId: coordId,
        reader: new TranscriptReader(),
        nowMs: now,
      });

      assert.equal(snap.total, 2, `Ожидались ровно 2 реальных воркера, получили ${snap.total}: ${JSON.stringify(snap.items.map((i) => ({ id: i.id, role: i.role, status: i.status })))}`);
      assert.equal(snap.waiting, 2);
      assert.equal(snap.done, 0);
      assert.equal(snap.maxDepthReached, 1);
      assert.equal(snap.descendantIds.includes(fakeReqId1), false);
      assert.equal(snap.descendantIds.includes(fakeReqId2), false);
      assert.equal(snap.descendantIds.includes(foreignWorkerId), false);

      const alpha = snap.items.find((i) => i.id === workerAId);
      const beta = snap.items.find((i) => i.id === workerBId);
      assert.equal(alpha.role, 'alpha-dev');
      assert.equal(alpha.status, 'waiting');
      assert.equal(beta.role, 'beta-rev');
      assert.equal(beta.status, 'waiting');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('собранный plugin/ui/dist/app.html укладывается в 512 КБ, не содержит эмодзи и включает все элементы радара Тикета 04', () => {
    const appHtmlPath = path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html');
    const html = fs.readFileSync(appHtmlPath, 'utf8');
    const mainJs = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'src', 'main.js'), 'utf8');
    const byteSize = Buffer.byteLength(html, 'utf8');

    assert.ok(byteSize < 512 * 1024, `app.html превышает 512 КБ: ${byteSize} байт`);
    assert.doesNotMatch(html, /\p{Extended_Pictographic}/u, 'В собранном dist/app.html не должно быть эмодзи/пиктограмм');
    assert.match(html, /com\.google\.antigravity\/toggle-aux-pane/);
    assert.match(mainJs, /Показать ещё/);
    assert.match(mainJs, /завершённых/);
    assert.match(mainJs, /Уровень Haiku \(запрещён\)/);
    assert.match(mainJs, /Браузер: норма/);
    assert.match(mainJs, /В работе:/);
    assert.match(html, /Чат агента/);
    assert.doesNotMatch(html, /Ссылка в чат/);
    assert.doesNotMatch(html, /btn-drawer-send-link/);
  });

  it('buildSubagentsSnapshot и calculateTokenAggregates безопасно работают на пустой сессии', () => {
    const emptySub = buildSubagentsSnapshot({ brainDir: '', conversationId: 'empty-session' });
    assert.deepEqual(emptySub.items, []);
    assert.deepEqual(emptySub.descendantIds, []);
    assert.equal(emptySub.total, 0);

    const emptyTok = calculateTokenAggregates({ brainDir: '', conversationId: 'empty-session' });
    assert.equal(emptyTok.session.total, 0);
  });

  it('cockpit_get_agent_report для участника Роя достаёт русский доклад с доски board.jsonl / post_message и полностью очищает английский системный шум шагов', async () => {
    const tmp = makeTempDir('cockpit-clean-report-');
    try {
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const coordId = '70000000-0000-4000-8000-000000000000';
      const opusId = '70000000-0000-4000-8000-000000000001';

      // Доска Роя координатора с русским архитектурным докладом opus-architect
      const swarmDir = path.join(tmp, coordId, '.system_generated', 'swarm');
      fs.mkdirSync(swarmDir, { recursive: true });
      fs.writeFileSync(
        path.join(swarmDir, 'board.jsonl'),
        [
          JSON.stringify({ seq: 1, agent: 'coordinator', text: '@opus-architect проверь единицы измерения в ТЗ', time: '2026-11-24T15:30:00+03:00' }),
          JSON.stringify({
            seq: 2,
            agent: 'opus-architect',
            text: '## Итог архитектурной сверки\n- Все единицы в главе 07 приведены к мПа·с и атм.\n- Расхождений между ФТ и ТЗ не осталось.',
            time: '2026-11-24T15:34:56+03:00',
          }),
        ].join('\n') + '\n',
        'utf8',
      );

      // Журнал самого opus-architect с типичным сырым английским шумом инструментов
      writeNestedTranscript(tmp, opusId, [
        {
          step_index: 0,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          created_at: '2026-11-24T15:30:01+03:00',
          content: `[Message] sender=${coordId} content=You have just started. Your assignment (recorded on the board as #1 for @opus-architect): проверь единицы измерения`,
        },
        {
          step_index: 76,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-24T15:31:19+03:00',
          model: 'claude-opus-5-5-high',
          input_tokens: 46_000,
          cache_read_tokens: 190_000,
          output_tokens: 10_000,
          tool_calls: [
            {
              name: 'run_command',
              args: {
                CommandLine: '"Get-ChildItem docs"',
                toolSummary: '"Проверка файлов документации"',
              },
            },
          ],
        },
        {
          step_index: 77,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-24T15:31:21+03:00',
          content: 'Created At: 2026-11-24T15:31:19+03:00\nCompleted At: 2026-11-24T15:31:21+03:00\nCommand exited with code 0.\n\nCommand output:\n07-качество-и-оплата.md',
        },
        {
          step_index: 78,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-24T15:31:25+03:00',
          model: 'claude-opus-5-5-high',
          input_tokens: 47_000,
          cache_read_tokens: 190_000,
          output_tokens: 9_000,
          tool_calls: [
            {
              name: 'read_file',
              args: { Path: '"C:/Proj/docs/07-качество-и-оплата.md"' },
            },
          ],
        },
        {
          step_index: 79,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-24T15:31:26+03:00',
          content: 'Created At: 2026-11-24T15:31:25+03:00\nCompleted At: 2026-11-24T15:31:26+03:00\nShowing lines 1-18 of 18\n1: # Замечания',
        },
        {
          step_index: 83,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-24T15:34:55+03:00',
          model: 'claude-opus-5-5-high',
          input_tokens: 48_000,
          cache_read_tokens: 190_000,
          output_tokens: 8_000,
          content: '',
          tool_calls: [
            {
              name: 'post_message',
              args: {
                message: '"## Итог архитектурной сверки\\n- Все единицы в главе 07 приведены к мПа·с и атм.\\n- Расхождений между ФТ и ТЗ не осталось."',
              },
            },
          ],
        },
        {
          step_index: 84,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-24T15:34:57+03:00',
          content: 'Created At: 2026-11-24T15:34:55+03:00\nCompleted At: 2026-11-24T15:34:57+03:00\n{"status":"posted","seq":2}',
        },
        {
          step_index: 85,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-11-24T15:35:01+03:00',
          model: 'claude-opus-5-5-high',
          input_tokens: 48_000,
          cache_read_tokens: 190_000,
          output_tokens: 8_000,
          content: '',
          tool_calls: [{ name: 'swarm_wait', args: {} }],
        },
        {
          step_index: 86,
          source: 'SYSTEM',
          type: 'GENERIC',
          status: 'DONE',
          created_at: '2026-11-24T15:35:01+03:00',
          content: 'Created At: 2026-11-24T15:35:01+03:00\nCompleted At: 2026-11-24T15:35:01+03:00\nWaiting for a message that calls on you by name, or on @all posted after #2.',
        },
      ]);

      const { server } = createCockpitServer({ brainDir: tmp, dataDir, hudPath });
      const [cTr, sTr] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't04-clean-report', version: '1.0.0' });
      await Promise.all([server.connect(sTr), client.connect(cTr)]);

      try {
        const repRes = await client.callTool({
          name: 'cockpit_get_agent_report',
          arguments: {
            conversationId: opusId,
            role: 'opus-architect',
            agentTypeName: 'swarm',
          },
        });
        const rep = repRes.structuredContent;
        assert.equal(rep.found, true);
        assert.equal(rep.isSwarm, true);
        assert.ok(Array.isArray(rep.swarmPosts) && rep.swarmPosts.length >= 1, 'Должен быть извлечён пост участника с доски Роя');
        assert.match(rep.swarmPosts[0].text, /Итог архитектурной сверки/);
        assert.ok(Array.isArray(rep.cleanTimeline) && rep.cleanTimeline.length >= 3, 'Должна быть сформирована чистая русская хроника действий');

        // Полное отсутствие сырого английского системного мусора в текстовом отчёте
        assert.doesNotMatch(rep.text, /Created At:/);
        assert.doesNotMatch(rep.text, /Completed At:/);
        assert.doesNotMatch(rep.text, /Command exited with code 0/);
        assert.doesNotMatch(rep.text, /Showing lines \d+/);
        assert.doesNotMatch(rep.text, /Waiting for a message that calls on you by name/);
        assert.doesNotMatch(rep.text, /\[run_command\]|\[post_message\]|\[swarm_wait\]/);

        // Наличие понятных русских подписей и доклада с доски Роя
        assert.match(rep.text, /Итог архитектурной сверки/);
        assert.match(rep.text, /Чтение файла.*07-качество-и-оплата\.md/);
        assert.match(rep.text, /Ожидание вызова в Рое|Ждёт нового сообщения в Рое/);
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('интерфейс Пульта рисует полноценные полоски лимитов для обоих семейств (Gemini и Claude), кнопку перехода в Рой и убирает устаревшую подсказку Ctrl+O', () => {
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html'), 'utf8');
    const mainJs = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'src', 'main.js'), 'utf8');

    assert.doesNotMatch(html, /Ctrl\+O/i, 'В шапке Пульта не должно быть устаревшей подсказки Ctrl+O');
    assert.doesNotMatch(mainJs, /quota-secondary/, 'Второй пул моделей (Claude / Gemini) должен рисоваться полноценными полосками, а не урезанной строкой quota-secondary');
    assert.match(mainJs, /renderPoolBlock/, 'Оба пула моделей должны рендериться единым блоком с полосками 5ч и 7д');
    assert.match(mainJs, /swarm\/swarm_board/, 'В Пульте должно быть прямое переключение на доску Роя swarm/swarm_board');
    assert.match(mainJs, /В Рой ↗|Доска Роя ↗/, 'В Пульте должна быть русская кнопка быстрого перехода в Рой');
  });

  it('регресс #17: точно различает фазы «работает» (инструмент), «думает» (старшая модель размышляет > 45с после read_file), «ждёт Рой» (swarm_wait), «ждёт вас» (ask_question) и потолок зависания 10 минут', () => {
    const tmp = makeTempDir('cockpit-thinking-vs-waiting-');
    try {
      const now = 1_795_786_500_000;
      const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

      const rootId = '80000000-0000-4000-8000-000000000000';
      const thinkingSubId = '80000000-0000-4000-8000-000000000001';
      const toolSubId = '80000000-0000-4000-8000-000000000002';
      const swarmWaitId = '80000000-0000-4000-8000-000000000003';
      const askUserSubId = '80000000-0000-4000-8000-000000000004';
      const stuckSubId = '80000000-0000-4000-8000-000000000005';

      writeNestedTranscript(tmp, rootId, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(-700_000), content: 'Проверь разделы ТЗ' },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-690_000),
          tool_calls: [
            { name: 'invoke_subagent', args: { Role: '"Аудитор автоматизации и ИИ разделов 09-13 большого ТЗ"', TypeName: '"research"', Model: '"inherit"' } },
            { name: 'invoke_subagent', args: { Role: '"Исполнитель тестов"', TypeName: '"self"', Model: '"inherit"' } },
            { name: 'swarm', args: { action: '"add"', name: '"swarm-reviewer"', brief: '"Жди команду"' } },
            { name: 'invoke_subagent', args: { Role: '"Интервьюер владельца"', TypeName: '"self"', Model: '"inherit"' } },
            { name: 'invoke_subagent', args: { Role: '"Зависший после рестарта"', TypeName: '"self"', Model: '"inherit"' } },
          ],
        },
        { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-689_000), content: `conversationId=${thinkingSubId}` },
        { step_index: 3, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-689_000), content: `conversationId=${toolSubId}` },
        { step_index: 4, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-689_000), content: `conversationId=${swarmWaitId}` },
        { step_index: 5, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-689_000), content: `conversationId=${askUserSubId}` },
        { step_index: 6, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-689_000), content: `conversationId=${stuckSubId}` },
      ]);

      // 1. Старшая модель (Gemini 4 Carbon High) прочитала 2 файла 110 секунд назад и размышляет над аудитом:
      // раньше из-за > 45с ошибочно падала в «ждёт», теперь обязана быть running + «думает»!
      writeNestedTranscript(
        tmp,
        thinkingSubId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-200_000), content: 'Task prompt' },
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: iso(-115_000),
            model: 'gemini-4-carbon-high',
            input_tokens: 40_000,
            cache_read_tokens: 80_000,
            output_tokens: 2_000,
            tool_calls: [
              { name: 'read_file', args: { Path: '"C:/Proj/docs/tz/09-automation.md"' } },
              { name: 'read_file', args: { Path: '"C:/Proj/docs/tz/13-ai.md"' } },
            ],
          },
          { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-110_000), content: 'Showing lines 1-200' },
          { step_index: 3, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-110_000), content: 'Showing lines 1-180' },
        ],
        new Date(now - 110_000),
      );

      // 2. Помощник прямо сейчас выполняет команду (25с в процессе, ответа GENERIC ещё нет) -> running + «работает»
      writeNestedTranscript(
        tmp,
        toolSubId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-60_000), content: 'Run tests' },
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: iso(-25_000),
            model: 'gemini-4-neon-high',
            input_tokens: 15_000,
            cache_read_tokens: 20_000,
            output_tokens: 1_000,
            tool_calls: [
              { name: 'run_command', args: { CommandLine: '"npm test"', toolSummary: '"Прогон автотестов"' } },
            ],
          },
        ],
        new Date(now - 25_000),
      );

      // 3. Участник Роя только что (3 секунды назад!) вызвал swarm_wait -> МГНОВЕННО waiting + «ждёт Рой» (не висит 45с в running!)
      writeNestedTranscript(
        tmp,
        swarmWaitId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-40_000), content: `[Message] sender=${rootId} content=recorded on the board as #1 for @swarm-reviewer` },
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: iso(-3_000),
            model: 'claude-opus-5-5-high',
            input_tokens: 12_000,
            cache_read_tokens: 18_000,
            output_tokens: 900,
            tool_calls: [{ name: 'swarm_wait', args: {} }],
          },
          { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-3_000), content: 'Waiting for a message that calls on you by name.' },
        ],
        new Date(now - 3_000),
      );

      // 4. Помощник вызвал ask_question и ждёт клика владельца -> МГНОВЕННО waiting + «ждёт вас»
      writeNestedTranscript(
        tmp,
        askUserSubId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-30_000), content: 'Clarify scope' },
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: iso(-5_000),
            model: 'gemini-4-carbon-high',
            input_tokens: 10_000,
            cache_read_tokens: 10_000,
            output_tokens: 500,
            tool_calls: [{ name: 'ask_question', args: { questions: [] } }],
          },
        ],
        new Date(now - 5_000),
      );

      // 5. Брошенный после перезапуска сеанс посреди хода старше 10 минут (STUCK_TURN_MS) -> безопасно уходит в waiting
      writeNestedTranscript(
        tmp,
        stuckSubId,
        [
          { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', created_at: iso(-STUCK_TURN_MS - 60_000), content: 'Old task' },
          {
            step_index: 1,
            source: 'MODEL',
            type: 'PLANNER_RESPONSE',
            status: 'DONE',
            created_at: iso(-STUCK_TURN_MS - 30_000),
            model: 'gemini-4-neon-high',
            tool_calls: [{ name: 'read_file', args: { Path: '"C:/Proj/README.md"' } }],
          },
          { step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: iso(-STUCK_TURN_MS - 25_000), content: 'Showing lines 1-10' },
        ],
        new Date(now - STUCK_TURN_MS - 25_000),
      );

      const reader = new TranscriptReader();
      const snap = buildSubagentsSnapshot({
        brainDir: tmp,
        conversationId: rootId,
        reader,
        nowMs: now,
      });

      assert.equal(snap.total, 5);
      assert.equal(snap.running, 2, 'В работе должны быть ровно думающий Carbon и выполняющий команду Neon');
      assert.equal(snap.thinkingCount, 1);
      assert.equal(snap.waiting, 3, 'В ожидании должны быть swarm_wait, ask_question и зависший > 10 мин');

      const thinkingCard = snap.items.find((it) => it.id === thinkingSubId);
      assert.equal(thinkingCard.status, 'running');
      assert.equal(thinkingCard.phase, 'thinking');
      assert.equal(thinkingCard.statusShortLabel, 'думает');
      assert.match(thinkingCard.activityHint, /Размышляет и пишет ответ · 1 мин 50 с/);

      const toolCard = snap.items.find((it) => it.id === toolSubId);
      assert.equal(toolCard.status, 'running');
      assert.equal(toolCard.phase, 'tool');
      assert.equal(toolCard.statusShortLabel, 'работает');
      assert.match(toolCard.activityHint, /Выполняет команду: Прогон автотестов · 25 с/);

      const swarmCard = snap.items.find((it) => it.id === swarmWaitId);
      assert.equal(swarmCard.status, 'waiting');
      assert.equal(swarmCard.phase, 'waiting_swarm');
      assert.equal(swarmCard.statusShortLabel, 'ждёт Рой');
      assert.equal(swarmCard.activityHint, 'Ждёт сообщения на доске Роя');

      const askCard = snap.items.find((it) => it.id === askUserSubId);
      assert.equal(askCard.status, 'waiting');
      assert.equal(askCard.phase, 'waiting_user');
      assert.equal(askCard.statusShortLabel, 'ждёт вас');
      assert.equal(askCard.activityHint, 'Ждёт вашего ответа на вопрос');

      const stuckCard = snap.items.find((it) => it.id === stuckSubId);
      assert.equal(stuckCard.status, 'waiting');
      assert.equal(stuckCard.phase, 'waiting_stuck');
      assert.equal(stuckCard.statusShortLabel, 'ждёт');
      assert.match(stuckCard.activityHint, /10 мин/);

      // Дополнительно проверим пробуждение уснувшего участника Роя новым сообщением доски:
      fs.appendFileSync(
        path.join(tmp, swarmWaitId, '.system_generated', 'logs', 'transcript.jsonl'),
        JSON.stringify({
          step_index: 3,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          created_at: iso(-1_000),
          content: `[Message] sender=${rootId} content=[swarm] new board message #4`,
        }) + '\n',
        'utf8',
      );
      fs.utimesSync(
        path.join(tmp, swarmWaitId, '.system_generated', 'logs', 'transcript.jsonl'),
        new Date(now - 1_000),
        new Date(now - 1_000),
      );

      const snapAfterWake = buildSubagentsSnapshot({
        brainDir: tmp,
        conversationId: rootId,
        reader,
        nowMs: now,
      });
      const wokenSwarmCard = snapAfterWake.items.find((it) => it.id === swarmWaitId);
      assert.equal(wokenSwarmCard.status, 'running');
      assert.equal(wokenSwarmCard.phase, 'thinking');
      assert.equal(wokenSwarmCard.statusShortLabel, 'думает');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
