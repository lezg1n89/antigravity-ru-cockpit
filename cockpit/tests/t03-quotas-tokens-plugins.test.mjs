import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Client } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { InMemoryTransport } from '../plugin/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js';

import {
  discoverWindowsLanguageServer,
  LanguageServerClient,
  parseCsrfFromCommandLine,
} from '../plugin/src/ls/client.mjs';
import { handlePreInvocation } from '../plugin/hooks/pre-invocation.mjs';
import { handlePreToolGuard } from '../plugin/hooks/pre-tool-guard.mjs';
import {
  createPluginsProvider,
  enrichPluginsWithSessionState,
  extractPluginDir,
  normalizePluginsResponse,
} from '../plugin/src/ls/plugins.mjs';
import {
  createQuotasProvider,
  formatResetCountdown,
  parseUserStatusQuotas,
} from '../plugin/src/ls/quotas.mjs';
import { createCockpitServer } from '../plugin/src/server.mjs';
import { readJsonSafe } from '../plugin/src/state/atomic-json.mjs';
import { calculateTokenAggregates } from '../plugin/src/telemetry/aggregates.mjs';
import { TranscriptReader } from '../plugin/src/telemetry/reader.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SAMPLE_USER_STATUS = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'user-status.sample.json'), 'utf8'),
);

function makeTempDir(prefix = 'cockpit-t03-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeNestedTranscript(brainDir, convId, lines) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const tPath = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(tPath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return tPath;
}

describe('Тикет 03: Клиент локального LanguageServerService (client.mjs)', () => {
  it('извлекает --csrf_token из командной строки и находит живой порт через дискавери + /healthz', async () => {
    assert.equal(parseCsrfFromCommandLine('language_server_windows_x64.exe --csrf_token=tok_123 --random_port'), 'tok_123');
    assert.equal(parseCsrfFromCommandLine('ls.exe --csrf_token "tok-quoted-99" --port 1234'), 'tok-quoted-99');
    assert.equal(parseCsrfFromCommandLine('ls.exe --other-flag'), '');

    const fakePsOutput = JSON.stringify({
      ProcessId: 4242,
      Name: 'language_server_windows_x64.exe',
      CommandLine: 'language_server_windows_x64.exe --csrf_token secret-xyz --random_port',
      Ports: [51001, 51002],
    });

    const probedUrls = [];
    const found = await discoverWindowsLanguageServer({
      execFileSync: () => fakePsOutput,
      fetchFn: async (url) => {
        probedUrls.push(url);
        if (url.includes('51002')) return { ok: true, status: 200 };
        throw new Error('ECONNREFUSED');
      },
    });

    assert.deepEqual(probedUrls, ['http://127.0.0.1:51001/healthz', 'http://127.0.0.1:51002/healthz']);
    assert.equal(found.address, '127.0.0.1:51002');
    assert.equal(found.csrfToken, 'secret-xyz');
    assert.equal(found.pid, 4242);

    // Проверка мгновенного чтения ~/.gemini/antigravity/daemon/hub_*.json без PowerShell
    const tmpDaemon = makeTempDir('cockpit-daemon-');
    try {
      fs.writeFileSync(
        path.join(tmpDaemon, 'hub_52647.json'),
        JSON.stringify({ pid: 9999, httpPort: 52647, csrfToken: 'daemon-tok-777' }),
        'utf8',
      );
      const fromDaemon = await discoverWindowsLanguageServer({
        daemonDir: tmpDaemon,
        fetchFn: async (url, init) => {
          if (url === 'http://127.0.0.1:52647/healthz' && init?.headers?.['x-codeium-csrf-token'] === 'daemon-tok-777') {
            return { ok: true, status: 200 };
          }
          throw new Error('ECONNREFUSED');
        },
      });
      assert.equal(fromDaemon.address, '127.0.0.1:52647');
      assert.equal(fromDaemon.csrfToken, 'daemon-tok-777');
      assert.equal(fromDaemon.source, 'daemon_file');
    } finally {
      fs.rmSync(tmpDaemon, { recursive: true, force: true });
    }
  });

  it('сбрасывает кэш порта при сетевом сбое и соблюдает кулдаун переоткрытия 15с', async () => {
    let nowMs = 100_000;
    let discoverCalls = 0;
    let currentPort = 60001;

    const client = new LanguageServerClient({
      env: {},
      nowFn: () => nowMs,
      rediscoverCooldownMs: 15_000,
      discoverFn: async () => {
        discoverCalls += 1;
        return { address: `127.0.0.1:${currentPort}`, csrfToken: 'tok-a', source: 'discovery' };
      },
      fetchFn: async (url) => {
        if (url.includes('60001')) {
          throw new Error('socket hang up');
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    });

    // Первый вызов находит 60001 и падает по сети -> кэш порта сброшен
    const r1 = await client.callRpc('GetUserStatus', {});
    assert.equal(r1.ok, false);
    assert.equal(r1.errorCode, 'NETWORK_OR_TIMEOUT');
    assert.equal(discoverCalls, 1);

    // Через 5 секунд (меньше 15с) повторный дискавери не дёргается
    nowMs += 5_000;
    currentPort = 60002;
    const r2 = await client.callRpc('GetUserStatus', {});
    assert.equal(r2.ok, false);
    assert.equal(discoverCalls, 1);

    // Через 16 секунд (больше 15с) дискавери находит новый порт 60002 и вызов успешен
    nowMs += 11_000;
    const r3 = await client.callRpc('GetUserStatus', {});
    assert.equal(r3.ok, true);
    assert.equal(discoverCalls, 2);
  });
});

describe('Тикет 03: Парсер и кэш квот 5ч/7д (F-04, quotas.mjs)', () => {
  it('разбирает обезличенный слепок GetUserStatus с 5ч/7д окнами и таймерами сброса', () => {
    const fixedNow = Date.parse('2026-11-23T21:00:00Z');
    const parsed = parseUserStatusQuotas(SAMPLE_USER_STATUS, {
      activeModelFamily: 'gemini',
      nowMs: fixedNow,
    });

    assert.equal(parsed.available, true);
    assert.equal(parsed.activeModelFamily, 'gemini');
    assert.equal(parsed.gemini.h5.remainingPct, 85);
    assert.equal(parsed.gemini.h5.resetInStr, '4ч 9м');
    assert.equal(parsed.gemini.d7.remainingPct, 92);
    assert.equal(parsed.gemini.d7.resetInStr, '6д 21ч');
    assert.equal(parsed.claude_gpt.h5.remainingPct, 100);
    assert.equal(parsed.claude_gpt.h5.resetInStr, '5ч');
    assert.equal(parsed.claude_gpt.d7.remainingPct, 98);

    assert.equal(formatResetCountdown(fixedNow + 30_000, fixedNow), '< 1м');
    assert.equal(formatResetCountdown(fixedNow + 42 * 60_000, fixedNow), '42м');

    // Реальный ответ RetrieveUserQuotaSummary (Antigravity 2.34+) с недельными бакетами и proto3 omitempty (0%)
    const quotaSummaryRaw = {
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-weekly',
                window: 'weekly',
                remainingFraction: 0.7954,
                resetTime: '2026-11-30T20:09:22Z',
              },
              {
                bucketId: 'gemini-5h',
                window: '5h',
                remainingFraction: 0.6701,
                resetTime: '2026-11-24T01:09:00Z',
              },
            ],
          },
          {
            displayName: 'Claude and GPT models',
            buckets: [
              {
                bucketId: '3p-weekly',
                window: 'weekly',
                remainingFraction: 0.8913,
                resetTime: '2026-12-01T07:12:56Z',
              },
              {
                bucketId: '3p-5h',
                window: '5h',
                // remainingFraction опущен proto3 omitempty при 0%!
                resetTime: '2026-11-24T00:30:00Z',
              },
            ],
          },
        ],
      },
    };
    const parsedSummary = parseUserStatusQuotas(quotaSummaryRaw, {
      activeModelFamily: 'gemini',
      nowMs: fixedNow,
    });
    assert.equal(parsedSummary.available, true);
    assert.equal(parsedSummary.gemini.h5.remainingPct, 67);
    assert.equal(parsedSummary.gemini.d7.remainingPct, 80);
    assert.equal(parsedSummary.claude_gpt.d7.remainingPct, 89);
    assert.equal(parsedSummary.claude_gpt.h5.remainingPct, 0);
  });

  it('кэширует ответ на 30с, сбрасывает кэш при forceRefresh и безопасно деградирует при сбое LS или смене схемы', async () => {
    let nowMs = Date.parse('2026-11-23T21:00:00Z');
    let rpcCalls = 0;
    let mode = 'ok';

    const getQuotas = createQuotasProvider({
      cacheTtlMs: 30_000,
      nowFn: () => nowMs,
      lsClient: {
        callRpc: async () => {
          rpcCalls += 1;
          if (mode === 'timeout') {
            return { ok: false, errorCode: 'NETWORK_OR_TIMEOUT' };
          }
          if (mode === 'bad_schema') {
            return { ok: true, data: { unexpected: { foo: 'bar' } } };
          }
          return { ok: true, data: SAMPLE_USER_STATUS };
        },
      },
    });

    const q1 = await getQuotas({ activeModelFamily: 'gemini' });
    assert.equal(q1.available, true);
    assert.equal(rpcCalls, 1);

    // В пределах 30с повторного RPC нет, но activeModelFamily обновляется динамически
    nowMs += 10_000;
    const q2 = await getQuotas({ activeModelFamily: 'claude_gpt' });
    assert.equal(q2.available, true);
    assert.equal(q2.activeModelFamily, 'claude_gpt');
    assert.equal(rpcCalls, 1);

    // Принудительное обновление сбрасывает кэш
    const q3 = await getQuotas({ activeModelFamily: 'claude_gpt', forceRefresh: true });
    assert.equal(q3.available, true);
    assert.equal(rpcCalls, 2);

    // При тайм-ауте LS честно возвращает available: false без падения и фейковых 100%
    mode = 'timeout';
    const qTimeout = await getQuotas({ activeModelFamily: 'gemini', forceRefresh: true });
    assert.equal(qTimeout.available, false);
    assert.equal(qTimeout.reasonCode, 'LS_UNAVAILABLE_OR_SCHEMA_CHANGED');
    assert.equal(qTimeout.gemini, null);

    // При неизвестной схеме ответа — тоже честный available: false
    mode = 'bad_schema';
    const qBad = await getQuotas({ activeModelFamily: 'gemini', forceRefresh: true });
    assert.equal(qBad.available, false);
    assert.equal(qBad.reasonCode, 'LS_UNAVAILABLE_OR_SCHEMA_CHANGED');
  });
});

describe('Тикет 03: Список плагинов GetAllPlugins (F-21, plugins.mjs)', () => {
  it('обрезает тяжёлые тексты SKILL.md, берёт dir из .path и кэширует на 60с', async () => {
    assert.equal(
      extractPluginDir('file:///C:/Users/Test/.gemini/config/plugins/-1870732469', 'some-name'),
      '-1870732469',
    );
    assert.equal(
      extractPluginDir('C:\\Users\\Test\\.gemini\\config\\plugins\\research-and-office\\', 'ignored'),
      'research-and-office',
    );

    const hugeSkillBody = 'ОГРОМНЫЙ_ТЕКСТ_НАВЫКА_'.repeat(4000);
    const rawResponse = {
      plugins: [
        {
          name: 'research-and-office',
          displayName: 'Research & Office Studio (Режим 4)',
          path: 'file:///C:/Users/Test/.gemini/config/plugins/research-and-office',
          disabled: false,
          isGlobal: true,
          skills: [{ name: 'deep-research', content: hugeSkillBody }, { name: 'pptx', content: hugeSkillBody }],
          rules: [],
          hooksJson: '',
          mcpServers: [],
        },
        {
          name: 'legacy-market-plugin',
          displayName: 'Marketplace Plugin',
          path: 'file:///C:/Users/Test/.gemini/config/plugins/-1870732469',
          disabled: true,
          isGlobal: true,
          skills: [{ name: 's1', content: hugeSkillBody }],
          rules: [{ absolutePath: 'a.md' }],
          hooksJson: '{"PreToolUse":[]}',
          mcpServers: [{ name: 'srv' }],
        },
      ],
    };

    const normalized = normalizePluginsResponse(rawResponse);
    assert.equal(normalized.available, true);
    assert.equal(normalized.items.length, 2);
    // Убеждаемся, что тяжёлый текст SKILL.md полностью отброшен
    assert.ok(Buffer.byteLength(JSON.stringify(normalized), 'utf8') < 2000);

    const ro = normalized.items.find((p) => p.name === 'research-and-office');
    assert.ok(ro);
    assert.equal(ro.dir, 'research-and-office');
    assert.equal(ro.skillsCount, 2);
    assert.equal(ro.customizationUri, 'customization://research-and-office');

    const legacy = normalized.items.find((p) => p.name === 'legacy-market-plugin');
    assert.equal(legacy.dir, '-1870732469');
    assert.equal(legacy.customizationUri, 'customization://-1870732469');
    assert.equal(legacy.hasHooks, true);
    assert.equal(legacy.hasMcp, true);
    assert.equal(legacy.disabled, true);

    // Проверка кэша 60с
    let nowMs = 500_000;
    let calls = 0;
    const getPlugins = createPluginsProvider({
      cacheTtlMs: 60_000,
      nowFn: () => nowMs,
      lsClient: {
        callRpc: async () => {
          calls += 1;
          return { ok: true, data: rawResponse };
        },
      },
    });
    await getPlugins({ workspacePath: 'C:/proj' });
    nowMs += 30_000;
    await getPlugins({ workspacePath: 'C:/proj' });
    assert.equal(calls, 1);
    nowMs += 35_000;
    await getPlugins({ workspacePath: 'C:/proj' });
    assert.equal(calls, 2);
  });
});

describe('Тикет 03: Агрегатор токенов в 3 разрезах (F-05, aggregates.mjs)', () => {
  it('точно делит Сессию (+помощников), 5 часов, 7 дней, heavy/cache, темп 3м и пропускает старые папки > 7д', () => {
    const tmp = makeTempDir();
    try {
      const nowMs = Date.parse('2026-11-24T00:00:00Z');
      const isoAgo = (msAgo) => new Date(nowMs - msAgo).toISOString();

      // 1. Главная сессия: 1 шаг 6 часов назад (входит в session и d7, но НЕ в h5) + 1 шаг 1 минуту назад (входит везде и в темп 3м)
      const rootId = 'root-sess-1';
      writeNestedTranscript(tmp, rootId, [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: isoAgo(6 * 3600 * 1000),
          input_tokens: 10_000,
          output_tokens: 2_000,
          cache_read_tokens: 50_000,
        },
        {
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: isoAgo(60 * 1000),
          input_tokens: 20_000,
          output_tokens: 4_000,
          cache_read_tokens: 100_000,
        },
      ]);

      // 2. Субагент текущей сессии: 1 шаг 2 минуты назад (входит в session, h5, d7 и темп 3м)
      const subId = 'sub-sess-1';
      writeNestedTranscript(tmp, subId, [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: isoAgo(120 * 1000),
          input_tokens: 9_000,
          output_tokens: 3_000,
          cache_read_tokens: 30_000,
        },
      ]);

      // 3. Другой проект 2 часа назад (входит в h5 и d7, НЕ в session)
      writeNestedTranscript(tmp, 'other-recent-5h', [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: isoAgo(2 * 3600 * 1000),
          input_tokens: 5_000,
          output_tokens: 1_000,
          cache_read_tokens: 20_000,
        },
      ]);

      // 4. Другой проект 3 дня назад (входит только в d7)
      writeNestedTranscript(tmp, 'other-3d', [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: isoAgo(72 * 3600 * 1000),
          input_tokens: 7_000,
          output_tokens: 3_000,
          cache_read_tokens: 40_000,
        },
      ]);

      // 5. Очень старый проект 10 дней назад (должен быть пропущен по stat.mtimeMs БЕЗ открытия файла!)
      const oldId = 'ancient-10d';
      const oldPath = writeNestedTranscript(tmp, oldId, [
        {
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          created_at: isoAgo(240 * 3600 * 1000),
          input_tokens: 999_000,
          output_tokens: 1_000,
          cache_read_tokens: 999_000,
        },
      ]);
      const oldDate = new Date(nowMs - 240 * 3600 * 1000);
      fs.utimesSync(oldPath, oldDate, oldDate);

      const reader = new TranscriptReader();
      const agg = calculateTokenAggregates({
        brainDir: tmp,
        conversationId: rootId,
        descendantIds: [subId],
        reader,
        nowMs,
      });

      // Сессия (root + sub): heavy = (12k + 24k) + 12k = 48k, cache = 50k + 100k + 30k = 180k
      assert.equal(agg.session.heavy, 48_000);
      assert.equal(agg.session.cache, 180_000);
      assert.equal(agg.session.total, 228_000);

      // 5 часов (root step1 + sub + other-recent-5h): heavy = 24k + 12k + 6k = 42k, cache = 100k + 30k + 20k = 150k
      assert.equal(agg.h5.heavy, 42_000);
      assert.equal(agg.h5.cache, 150_000);

      // 7 дней (root all + sub + other-recent-5h + other-3d): heavy = 48k + 6k + 10k = 64k, cache = 180k + 20k + 40k = 240k
      assert.equal(agg.d7.heavy, 64_000);
      assert.equal(agg.d7.cache, 240_000);

      // Темп за последние 3 минуты (root step1: 24k + sub: 12k = 36k / 3 = 12k/мин)
      assert.equal(agg.burnRatePerMin, 12_000);
      assert.equal(agg.burnRateStr, '12k/мин');

      // Старая папка старше 7 суток не открывалась вообще!
      assert.equal(agg.skippedOldSessionsCount, 1);
      assert.equal(reader.getCached(oldId), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Тикет 03: Сквозная интеграция квот, токенов и плагинов в MCP-сервере', () => {
  it('подставляет активное семейство Claude/GPT в снимок и HUD, суммирует потомков и отдаёт плагины', async () => {
    const tmp = makeTempDir();
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const nowIso = new Date().toISOString();

      const rootId = '88888888-8888-4888-8888-888888888888';
      const subId = '99999999-9999-4999-8999-999999999999';

      writeNestedTranscript(brainDir, rootId, [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: nowIso,
          content: 'Проверь квоты Claude и плагины',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: nowIso,
          model: 'claude-opus-5-5-high',
          input_tokens: 30_000,
          output_tokens: 5_000,
          cache_read_tokens: 100_000,
          content: 'Готово',
        },
      ]);

      writeNestedTranscript(brainDir, subId, [
        {
          step_index: 0,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: nowIso,
          model: 'claude-sonnet-5-5-high',
          input_tokens: 15_000,
          output_tokens: 5_000,
          cache_read_tokens: 50_000,
          content: 'Ответ помощника',
        },
      ]);

      let statusCalls = 0;
      const mockLsClient = {
        callRpc: async (method) => {
          if (method === 'GetUserStatus') {
            statusCalls += 1;
            return { ok: true, data: SAMPLE_USER_STATUS };
          }
          if (method === 'GetAllPlugins') {
            return {
              ok: true,
              data: {
                plugins: [
                  {
                    name: 'research-and-office',
                    displayName: 'Research & Office Studio (Режим 4)',
                    path: 'file:///C:/Users/Test/.gemini/config/plugins/research-and-office',
                    disabled: false,
                    skills: [{ name: 'deep-research', content: 'HUGE'.repeat(500) }],
                    rules: [],
                  },
                ],
              },
            };
          }
          return { ok: false, errorCode: 'UNKNOWN' };
        },
      };

      const { server } = createCockpitServer({
        brainDir,
        dataDir,
        hudPath,
        lsClient: mockLsClient,
        providers: {
          getSubagents: async () => ({
            running: 0,
            waiting: 0,
            done: 1,
            error: 0,
            drainAlert: false,
            drainBanner: null,
            descendantIds: [subId],
            items: [{ id: subId, role: 'Исследователь', status: 'done', depth: 1 }],
          }),
        },
      });

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 't03-test-client', version: '1.0.0' });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      try {
        const res = await client.callTool({ name: 'open_cockpit', arguments: {} });
        const sc = res.structuredContent;

        assert.equal(sc.activeModelFamily, 'claude_gpt');
        assert.equal(sc.quotas.available, true);
        assert.equal(sc.quotas.claude_gpt.h5.remainingPct, 100);
        assert.equal(sc.quotas.claude_gpt.d7.remainingPct, 98);
        assert.equal(sc.quotas.gemini.h5.remainingPct, 85);

        // Сессия включает и rootId (35k heavy / 100k cache), и subId (20k heavy / 50k cache)
        assert.equal(sc.tokens.session.heavy, 55_000);
        assert.equal(sc.tokens.session.cache, 150_000);
        assert.equal(sc.tokens.isPartialAggregate, false);

        // Плагины очищены и содержат research-and-office
        assert.equal(sc.plugins.available, true);
        assert.equal(sc.plugins.items[0].dir, 'research-and-office');
        assert.equal(sc.plugins.items[0].customizationUri, 'customization://research-and-office');

        // HUD получил активный лимит именно семейства claude_gpt (100% / 98%)
        const hud = readJsonSafe(hudPath, null);
        assert.equal(hud.sessions[rootId].activeModelFamily, 'claude_gpt');
        assert.equal(hud.sessions[rootId].quota5hPct, 100);
        assert.equal(hud.sessions[rootId].quota7dPct, 98);

        // Принудительный сброс кэша по forceRefreshQuotas: true
        assert.equal(statusCalls, 1);
        await client.callTool({
          name: 'cockpit_get_snapshot',
          arguments: { conversationId: rootId, forceRefreshQuotas: true },
        });
        assert.equal(statusCalls, 2);
      } finally {
        await client.close();
        await server.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('тумблер сессии (cockpit_toggle_plugin) блокирует навыки/MCP только в этой сессии, впрыскивает директиву, считает применённые скиллы и защищает Пульт', async () => {
    const tmp = makeTempDir();
    try {
      const brainDir = path.join(tmp, 'brain');
      const dataDir = path.join(tmp, 'data');
      const hudPath = path.join(tmp, 'hud.json');
      const convA = 'aaaa1111-1111-4111-8111-111111111111';
      const convB = 'bbbb2222-2222-4222-8222-222222222222';

      writeNestedTranscript(brainDir, convA, [
        {
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          created_at: '2026-12-01T14:00:00Z',
          content: 'Собери презентацию и посмотри доку по React',
        },
        {
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-01T14:00:10Z',
          model: 'gemini-4-neon-high',
          input_tokens: 10_000,
          output_tokens: 500,
          tool_calls: [
            {
              name: 'read_file',
              args: { Path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\research-and-office\\skills\\pptx\\SKILL.md' },
            },
            {
              name: 'read_file',
              args: { Path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\research-and-office\\skills\\pptx\\SKILL.md' },
            },
            {
              name: 'call_mcp_tool',
              args: { ServerName: 'context7_context7', ToolName: 'query-docs', Arguments: {} },
            },
          ],
        },
      ]);

      const rawPluginsPayload = {
        plugins: [
          {
            name: 'core-boosters',
            displayName: 'core-boosters',
            path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\core-boosters',
            disabled: false,
            isGlobal: true,
            skills: [{ name: 'humanizer-ru' }],
            rules: [{ absolutePath: 'C:\\Users\\demo\\.gemini\\config\\plugins\\core-boosters\\rules\\AGENTS.md' }],
          },
          {
            name: 'research-and-office',
            displayName: 'research-and-office',
            path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\research-and-office',
            disabled: false,
            isGlobal: true,
            skills: [{ name: 'pptx' }, { name: 'docx' }],
          },
          {
            name: 'context7',
            displayName: 'context7',
            path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\context7',
            disabled: false,
            isGlobal: true,
            skills: [{ name: 'context7-mcp' }],
            mcpServers: [{ name: 'context7' }],
          },
          {
            name: 'antigravity-ru-cockpit',
            displayName: 'Русский Командный Пульт',
            path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\antigravity-ru-cockpit',
            disabled: false,
            isGlobal: true,
            mcpServers: [{ name: 'ui' }],
          },
        ],
      };

      const { executeTool } = createCockpitServer({
        brainDir,
        dataDir,
        hudPath,
        lsClient: {
          callRpc: async (method) => {
            if (method === 'GetAllPlugins') return { ok: true, data: rawPluginsPayload };
            return { ok: false, errorCode: 'LS_UNAVAILABLE' };
          },
        },
      });

      // 1. Проверяем подсчёт применённых скиллов/MCP и поднятие использованных плагинов наверх списка
      const snap0 = (await executeTool('cockpit_get_snapshot', { conversationId: convA })).structuredContent;
      assert.equal(snap0.plugins.usedInSessionCount, 2);
      const topDirs = snap0.plugins.items.slice(0, 2).map((p) => p.dir);
      assert.ok(topDirs.includes('research-and-office'));
      assert.ok(topDirs.includes('context7'));
      const roItem = snap0.plugins.items.find((p) => p.dir === 'research-and-office');
      assert.equal(roItem.usedSkillsCount, 1);
      assert.equal(roItem.usedSkills[0].name, 'pptx');
      assert.equal(roItem.usedSkills[0].count, 2);
      assert.deepEqual(roItem.skills, ['pptx', 'docx']);
      const c7Item = snap0.plugins.items.find((p) => p.dir === 'context7');
      assert.equal(c7Item.usedMcpCount, 1);
      assert.equal(c7Item.usedMcpTools[0].name, 'query-docs');

      // 2. Защита Пульта от самоотключения
      const selfOff = await executeTool('cockpit_toggle_plugin', {
        conversationId: convA,
        dir: 'antigravity-ru-cockpit',
        disabled: true,
      });
      assert.equal(selfOff.structuredContent.ok, false);

      // 3. Отключаем core-boosters (с правилами AGENTS.md) и context7 (с MCP) в convA
      const offCore = await executeTool('cockpit_toggle_plugin', {
        conversationId: convA,
        dir: 'core-boosters',
        name: 'core-boosters',
        displayName: 'core-boosters',
        localPath: 'C:\\Users\\demo\\.gemini\\config\\plugins\\core-boosters',
        disabled: true,
      });
      assert.equal(offCore.structuredContent.ok, true);
      const coreSnap = offCore.structuredContent.snapshot.plugins.items.find((p) => p.dir === 'core-boosters');
      assert.equal(coreSnap.sessionDisabled, true);
      assert.ok(coreSnap.sessionCaveats.includes('rules_in_prompt'));

      const offC7 = await executeTool('cockpit_toggle_plugin', {
        conversationId: convA,
        dir: 'context7',
        name: 'context7',
        displayName: 'context7',
        localPath: 'C:\\Users\\demo\\.gemini\\config\\plugins\\context7',
        mcpServers: ['context7'],
        disabled: true,
      });
      assert.equal(offC7.structuredContent.ok, true);
      const c7Snap = offC7.structuredContent.snapshot.plugins.items.find((p) => p.dir === 'context7');
      assert.equal(c7Snap.sessionDisabled, true);
      assert.ok(c7Snap.sessionCaveats.includes('mcp_in_memory'));

      // 4. PreToolUse реально блокирует чтение SKILL.md и вызов MCP в convA, но разрешает в convB
      const blockSkill = handlePreToolGuard(
        {
          conversationId: convA,
          toolCall: {
            name: 'read_file',
            args: { Path: 'C:\\Users\\demo\\.gemini\\config\\plugins\\core-boosters\\skills\\humanizer-ru\\SKILL.md' },
          },
        },
        { dataDir },
      );
      assert.equal(blockSkill.decision, 'deny');
      assert.match(blockSkill.reason, /core-boosters/);

      const blockMcp = handlePreToolGuard(
        {
          conversationId: convA,
          toolCall: {
            name: 'call_mcp_tool',
            args: { ServerName: 'context7_context7', ToolName: 'query-docs' },
          },
        },
        { dataDir },
      );
      assert.equal(blockMcp.decision, 'deny');

      // В соседней сессии convB те же плагины остаются разрешены!
      const allowOtherSession = handlePreToolGuard(
        {
          conversationId: convB,
          toolCall: {
            name: 'call_mcp_tool',
            args: { ServerName: 'context7_context7', ToolName: 'query-docs' },
          },
        },
        { dataDir },
      );
      assert.equal(allowOtherSession.decision, 'allow');

      // 5. PreInvocation впрыскивает директиву ровно 1 раз при смене набора отключённых плагинов
      const pre1 = handlePreInvocation({ conversationId: convA }, { dataDir });
      assert.ok(
        (pre1.injectSteps || []).some((s) => String(s?.systemMessage?.systemMessage || '').includes('отключены плагины')),
      );
      const pre2 = handlePreInvocation({ conversationId: convA }, { dataDir });
      assert.equal(
        (pre2.injectSteps || []).some((s) => String(s?.systemMessage?.systemMessage || '').includes('отключены плагины')),
        false,
        'Повторный ход без смены набора плагинов не должен дублировать директиву',
      );

      // 6. Проверяем счётчик перехватов и наличие элементов в собранном app.html без эмодзи
      const snapAfter = (await executeTool('cockpit_get_snapshot', { conversationId: convA })).structuredContent;
      assert.equal(snapAfter.plugins.items.find((p) => p.dir === 'core-boosters').blockedCallsCount, 1);
      assert.equal(snapAfter.plugins.items.find((p) => p.dir === 'context7').blockedCallsCount, 1);

      const appHtml = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'ui', 'dist', 'app.html'), 'utf8');
      assert.ok(appHtml.includes('plugin-switch'), 'app.html должен содержать реальный тумблер плагина');
      assert.ok(appHtml.includes('cockpit_toggle_plugin'), 'app.html должен вызывать cockpit_toggle_plugin');
      assert.equal(/\p{Extended_Pictographic}/u.test(appHtml), false, 'В app.html не должно быть эмодзи');

      // 7. Обратное включение плагинов снимает блокировку и впрыскивает директиву снятия
      await executeTool('cockpit_toggle_plugin', { conversationId: convA, dir: 'core-boosters', disabled: false });
      await executeTool('cockpit_toggle_plugin', { conversationId: convA, dir: 'context7', disabled: false });
      const allowAfterReenable = handlePreToolGuard(
        {
          conversationId: convA,
          toolCall: {
            name: 'call_mcp_tool',
            args: { ServerName: 'context7_context7', ToolName: 'query-docs' },
          },
        },
        { dataDir },
      );
      assert.equal(allowAfterReenable.decision, 'allow');
      const pre3 = handlePreInvocation({ conversationId: convA }, { dataDir });
      assert.ok(
        (pre3.injectSteps || []).some((s) => String(s?.systemMessage?.systemMessage || '').includes('снова включил')),
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
