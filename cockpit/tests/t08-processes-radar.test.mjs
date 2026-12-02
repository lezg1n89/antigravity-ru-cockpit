import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { InMemoryTransport } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';

import {
  buildSessionBackgroundTasks,
  classifySystemProcesses,
  createProcessesProvider,
  openLocalDevUrl,
  readBackgroundTaskLog,
  STALLED_OUTPUT_MS,
} from '../plugin/src/processes/radar.mjs';
import { createCockpitServer } from '../plugin/src/server.mjs';
import { TranscriptReader } from '../plugin/src/telemetry/reader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(REPO_ROOT, 'plugin');

function makeTempDir(prefix = 'cockpit-t08-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTranscript(brainDir, convId, lines) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const tPath = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(tPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return tPath;
}

describe('Радар процессов (Уровень 3): фоновые задачи беседы и чтение журналов (radar.mjs + reader.mjs)', () => {
  it('отслеживает активные, зависшие (> 2 мин без вывода), завершённые, отменённые и остановленные после рестарта задачи', () => {
    const tmp = makeTempDir();
    try {
      const now = 1_796_120_000_000;
      const iso = (offsetMs) => new Date(now + offsetMs).toISOString();
      const convId = '90000000-0000-4000-8000-000000000001';

      const tasksDir = path.join(tmp, convId, '.system_generated', 'tasks');
      fs.mkdirSync(tasksDir, { recursive: true });

      const log10 = path.join(tasksDir, 'task-10.log');
      fs.writeFileSync(log10, 'Step 1...\nRendered 42/95 screens\n', 'utf8');
      fs.utimesSync(log10, new Date(now - 5_000), new Date(now - 5_000));

      const log11 = path.join(tasksDir, 'task-11.log');
      fs.writeFileSync(log11, 'Step 1: Creating Word.Application...\n', 'utf8');
      fs.utimesSync(log11, new Date(now - STALLED_OUTPUT_MS - 30_000), new Date(now - STALLED_OUTPUT_MS - 30_000));

      writeTranscript(tmp, convId, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: iso(-300_000), content: 'Собери макеты и PDF' },
        {
          step_index: 9,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-40_000),
          tool_calls: [{ name: 'run_command', args: { CommandLine: '"python render.py"', toolSummary: '"Рендер 95 макетов"' } }],
        },
        {
          step_index: 10,
          source: 'MODEL',
          type: 'GENERIC',
          status: 'RUNNING',
          created_at: iso(-35_000),
          content: `Tool is running as a background task with task id: ${convId}/task-10`,
        },
        {
          step_index: 11,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-200_000),
          tool_calls: [{ name: 'run_command', args: { CommandLine: '"powershell export.ps1"', toolSummary: '"Экспорт PDF через Word"' } }],
        },
        {
          step_index: 12,
          source: 'MODEL',
          type: 'GENERIC',
          status: 'RUNNING',
          created_at: iso(-190_000),
          content: `Tool is running as a background task with task id: ${convId}/task-11`,
        },
        {
          step_index: 13,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: iso(-120_000),
          tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"', toolSummary: '"Прогон тестов"' } }],
        },
        {
          step_index: 14,
          source: 'MODEL',
          type: 'GENERIC',
          status: 'RUNNING',
          created_at: iso(-115_000),
          content: `Tool is running as a background task with task id: ${convId}/task-14`,
        },
        {
          step_index: 15,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: iso(-90_000),
          content: `[Message] sender=${convId}/task-14 content=Command exited with code 0.`,
        },
        {
          step_index: 16,
          source: 'MODEL',
          type: 'GENERIC',
          status: 'RUNNING',
          created_at: iso(-80_000),
          content: `Tool is running as a background task with task id: ${convId}/task-16`,
        },
        {
          step_index: 17,
          source: 'MODEL',
          type: 'GENERIC',
          status: 'DONE',
          created_at: iso(-70_000),
          content: `Task "${convId}/task-16" cancelled.`,
        },
      ]);

      const reader = new TranscriptReader();
      const entry = reader.readIncremental(tmp, convId);
      const tasks = buildSessionBackgroundTasks(entry, { brainDir: tmp, conversationId: convId, nowMs: now });

      const t10 = tasks.find((t) => t.shortId === 'task-10');
      assert.equal(t10.status, 'running');
      assert.equal(t10.isStalledOutput, false);
      assert.equal(t10.title, 'Рендер 95 макетов');
      assert.match(t10.subtitle, /Rendered 42\/95 screens/);
      assert.equal(t10.hasLog, true);

      const t11 = tasks.find((t) => t.shortId === 'task-11');
      assert.equal(t11.status, 'running');
      assert.equal(t11.isStalledOutput, true);
      assert.equal(t11.tone, 'warn');
      assert.match(t11.statusShortLabel, /нет вывода/);

      const t14 = tasks.find((t) => t.shortId === 'task-14');
      assert.equal(t14.status, 'done');

      const t16 = tasks.find((t) => t.shortId === 'task-16');
      assert.equal(t16.status, 'stopped');

      // Безопасное чтение журнала + защита от path traversal
      const goodLog = readBackgroundTaskLog({ brainDir: tmp, conversationId: convId, taskId: `${convId}/task-10` });
      assert.equal(goodLog.ok, true);
      assert.match(goodLog.text, /Rendered 42\/95 screens/);

      const badTraversal = readBackgroundTaskLog({ brainDir: tmp, conversationId: convId, taskId: '../../etc/passwd' });
      assert.equal(badTraversal.ok, false);

      // Сигнал перезапуска сервера переводит все висящие задачи в stopped
      fs.appendFileSync(
        path.join(tmp, convId, '.system_generated', 'logs', 'transcript.jsonl'),
        JSON.stringify({
          step_index: 18,
          source: 'SYSTEM',
          type: 'SYSTEM_MESSAGE',
          created_at: iso(-1_000),
          content: '[Notice] All your subagents and background tasks have been stopped due to server restart.',
        }) + '\n',
        'utf8',
      );
      const entryAfterRestart = reader.readIncremental(tmp, convId);
      const tasksAfterRestart = buildSessionBackgroundTasks(entryAfterRestart, { brainDir: tmp, conversationId: convId, nowMs: now });
      assert.equal(tasksAfterRestart.filter((t) => t.status === 'running').length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Радар процессов (Уровень 3): классификация Windows-процессов, защита окон Office и безопасный стоп', () => {
  it('выделяет локальные серверы, процессы проекта и безоконный Word, но жёстко защищает открытые окна Word и процессы Antigravity', async () => {
    const ws = 'C:\\Projects\\my-app';
    const rawProcs = [
      { pid: 1001, name: 'node.exe', commandLine: 'node C:\\Projects\\my-app\\node_modules\\vite\\bin\\vite.js', workingSetBytes: 90 * 1024 * 1024, mainWindowHandle: 0, mainWindowTitle: '' },
      { pid: 1002, name: 'python.exe', commandLine: 'python C:\\Projects\\my-app\\scripts\\build.py', workingSetBytes: 45 * 1024 * 1024, mainWindowHandle: 0, mainWindowTitle: '' },
      { pid: 2001, name: 'WINWORD.EXE', commandLine: '"C:\\Program Files\\Microsoft Office\\WINWORD.EXE" /Automation -Embedding', workingSetBytes: 120 * 1024 * 1024, mainWindowHandle: 0, mainWindowTitle: '' },
      // Открытое окно Word с документом владельца — СТРОГО ЗАЩИЩЕНО!
      { pid: 2002, name: 'WINWORD.EXE', commandLine: '"C:\\Program Files\\Microsoft Office\\WINWORD.EXE" "Договор.docx"', workingSetBytes: 160 * 1024 * 1024, mainWindowHandle: 655432, mainWindowTitle: 'Договор.docx - Word' },
      // Служебные процессы Antigravity / Cockpit — СТРОГО ЗАЩИЩЕНЫ!
      { pid: 3001, name: 'node.exe', commandLine: 'node C:\\Users\\u\\.gemini\\config\\plugins\\antigravity-ru-cockpit\\sidecars\\cockpit\\main.mjs', workingSetBytes: 50 * 1024 * 1024, mainWindowHandle: 0, mainWindowTitle: '' },
      { pid: 3002, name: 'node.exe', commandLine: 'language_server_windows_x64.exe --csrf_token=abc', workingSetBytes: 200 * 1024 * 1024, mainWindowHandle: 0, mainWindowTitle: '' },
    ];
    const rawListeners = [
      { pid: 1001, port: 5173 },
      { pid: 3001, port: 54321 },
    ];

    const classified = classifySystemProcesses(rawProcs, rawListeners, { workspacePath: ws, ownPid: 99999, ownPpid: 99998 });
    assert.equal(classified.length, 3);

    const devSrv = classified.find((p) => p.pid === 1001);
    assert.equal(devSrv.kind, 'dev_server');
    assert.equal(devSrv.port, 5173);
    assert.equal(devSrv.openUrl, 'http://localhost:5173');
    assert.equal(devSrv.canStop, true);

    const projPy = classified.find((p) => p.pid === 1002);
    assert.equal(projPy.kind, 'project_proc');
    assert.equal(projPy.canStop, true);

    const ghostWord = classified.find((p) => p.pid === 2001);
    assert.equal(ghostWord.kind, 'office_ghost');
    assert.equal(ghostWord.tone, 'warn');
    assert.equal(ghostWord.stopButtonLabel, 'Освободить файл');
    assert.equal(ghostWord.canStop, true);

    // Открытое окно Word и Antigravity полностью исключены
    assert.equal(classified.some((p) => p.pid === 2002), false);
    assert.equal(classified.some((p) => p.pid === 3001), false);
    assert.equal(classified.some((p) => p.pid === 3002), false);

    // Проверка двойного барьера при остановке
    const killedPids = [];
    const provider = createProcessesProvider({
      systemScanner: async () => ({ processes: rawProcs, listeners: rawListeners }),
      processKiller: async (pid) => {
        killedPids.push(pid);
        return { ok: true };
      },
    });

    const denyVisibleWord = await provider.stopProcess({ pid: 2002, workspacePath: ws });
    assert.equal(denyVisibleWord.ok, false);
    assert.equal(killedPids.length, 0);

    const denyCockpit = await provider.stopProcess({ pid: 3001, workspacePath: ws });
    assert.equal(denyCockpit.ok, false);
    assert.equal(killedPids.length, 0);

    const okGhostWord = await provider.stopProcess({ pid: 2001, workspacePath: ws });
    assert.equal(okGhostWord.ok, true);
    assert.deepEqual(killedPids, [2001]);

    // Валидация открытия только http://localhost:PORT
    const opened = [];
    const okUrl = await openLocalDevUrl('http://localhost:5173', (u) => {
      opened.push(u);
      return { ok: true, openedUrl: u };
    });
    assert.equal(okUrl.ok, true);
    assert.deepEqual(opened, ['http://localhost:5173']);

    assert.equal((await openLocalDevUrl('https://evil.example.com')).ok, false);
    assert.equal((await openLocalDevUrl('file:///C:/Windows/System32/calc.exe')).ok, false);
    assert.equal((await openLocalDevUrl('http://localhost:5173 && calc')).ok, false);
  });
});

describe('Радар процессов (Уровень 3): сквозная интеграция с MCP-сервером и dist/app.html', () => {
  it('cockpit_get_snapshot возвращает processes, сервисные инструменты работают, а dist/app.html содержит блок процессов без эмодзи', async () => {
    const tmp = makeTempDir('cockpit-t08-mcp-');
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const wsDir = path.join(tmp, 'demo-ws');
      fs.mkdirSync(wsDir, { recursive: true });

      const convId = '91000000-0000-4000-8000-000000000001';
      const tasksDir = path.join(brainDir, convId, '.system_generated', 'tasks');
      fs.mkdirSync(tasksDir, { recursive: true });
      fs.writeFileSync(path.join(tasksDir, 'task-5.log'), 'Server listening on http://localhost:3000\n', 'utf8');

      writeTranscript(brainDir, convId, [
        { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', workspace_paths: [wsDir], content: 'Подними локальный сервер' },
        { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"node server.js"', toolSummary: '"Локальный сервер"', IsDaemon: true } }] },
        { step_index: 5, source: 'MODEL', type: 'GENERIC', status: 'RUNNING', content: `Tool is running as a background task with task id: ${convId}/task-5` },
      ]);

      let activeProcs = [
        { pid: 4001, name: 'node.exe', commandLine: `node ${path.join(wsDir, 'server.js')}`, workingSetBytes: 64 * 1024 * 1024, mainWindowHandle: 0, mainWindowTitle: '' },
      ];
      let activeListeners = [{ pid: 4001, port: 3000 }];
      const openedUrls = [];

      const { server } = createCockpitServer({
        brainDir,
        dataDir,
        hudPath,
        lsClient: { callRpc: async () => ({ ok: false, errorCode: 'OFFLINE' }) },
        processScanner: async () => ({ processes: activeProcs, listeners: activeListeners }),
        processKiller: async (pid) => {
          activeProcs = activeProcs.filter((p) => p.pid !== pid);
          activeListeners = activeListeners.filter((l) => l.pid !== pid);
          return { ok: true };
        },
        openLocalUrl: (u) => {
          openedUrls.push(u);
          return { ok: true, openedUrl: u };
        },
      });

      const [cTr, sTr] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't08-client', version: '1.0.0' });
      await Promise.all([server.connect(sTr), client.connect(cTr)]);

      try {
        const snapRes = await client.callTool({ name: 'cockpit_get_snapshot', arguments: { conversationId: convId } });
        const sc = snapRes.structuredContent;
        assert.ok(sc.processes);
        assert.equal(sc.processes.activeCount, 2);
        assert.equal(sc.processes.devServerCount, 1);

        const logRes = await client.callTool({
          name: 'cockpit_get_process_log',
          arguments: { conversationId: convId, taskId: `${convId}/task-5` },
        });
        assert.equal(logRes.structuredContent.ok, true);
        assert.match(logRes.structuredContent.text, /localhost:3000/);

        const urlRes = await client.callTool({
          name: 'cockpit_open_local_url',
          arguments: { url: 'http://localhost:3000' },
        });
        assert.equal(urlRes.structuredContent.ok, true);
        assert.deepEqual(openedUrls, ['http://localhost:3000']);

        const stopRes = await client.callTool({
          name: 'cockpit_stop_process',
          arguments: { pid: 4001, conversationId: convId, workspacePath: wsDir },
        });
        assert.equal(stopRes.isError, false);
        assert.equal(stopRes.structuredContent.stopResult.ok, true);
        assert.equal(stopRes.structuredContent.processes.devServerCount, 0);
      } finally {
        await client.close();
        await server.close();
      }

      const appHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'ui', 'dist', 'app.html'), 'utf8');
      assert.ok(Buffer.byteLength(appHtml, 'utf8') < 512 * 1024);
      assert.doesNotMatch(appHtml, /\p{Extended_Pictographic}/u);
      assert.match(appHtml, /id="toggle-processes"/);
      assert.match(appHtml, /Процессы и фоновые задачи/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
