# 00. Техническое задание: Архитектура, структура пакетов и контракты хранения (`antigravity-ru-cockpit`)

Инженерная спецификация реализации требований `F-01..F-28` из папки `docs/ft/`. Предназначена для этапа нарезки на рабочие тикеты (`to-tickets`) и написания кода с автотестами.

---

## 1. Стек технологий и отказ от лишних зависимостей

* **Среда исполнения Контура 1 (плагин и перехватчики):** штатный `Node.js 20+` (ESM-модули `.mjs`), уже установленный на рабочей машине Windows 11. Сервер протокола контекста моделей (`MCP Server`) использует официальный пакет `@modelcontextprotocol/sdk`, а интерфейс панели собирается из `@modelcontextprotocol/ext-apps` в один автономный HTML-файл с помощью `esbuild`.
* **Среда исполнения Контура 2 (русификатор оболочки):** скрипт `PowerShell 5.1+` в связке с локальным упаковщиком архивов Electron (`@electron/asar` на `Node.js`), работающий полностью офлайн без внешних сетевых запросов.
* **Кодировка и пути Windows 11:** все файловые операции чтения и записи явно задают кодировку `utf8`; пути с пробелами и кириллицей обрабатываются через `node:path` и двойные кавычки; запись всех файлов состояния выполняется атомарно (сначала во временный файл `*.tmp.<pid>`, затем переименование `fs.renameSync` поверх целевого файла, чтобы исключить чтение наполовину записанного JSON параллельным процессом).

---

## 2. Файловая структура репозитория и установленного плагина

```text
antigravity-ru-cockpit/                 (исходный репозиторий разработки)
├── AGENTS.md
├── DESIGN.md
├── DECISIONS.md
├── docs/
│   ├── _checklist.md
│   ├── traceability.md
│   ├── ft/                             (Функциональные требования 00..06)
│   ├── tz/                             (Техническое задание 00..06)
│   └── handoffs/
├── plugin/                             (исходники Контура 1; линкуются/ставятся в ~/.gemini/config/plugins/antigravity-ru-cockpit/)
│   ├── plugin.json                     (манифест плагина Antigravity)
│   ├── mcp_config.json                 (запуск Node.js MCP-сервера с передачей PLUGIN_ROOT и PLUGIN_DATA)
│   ├── hooks.json                      (регистрация SessionStart, PreInvocation, PostInvocation, PreToolUse, Stop)
│   ├── assets/logo.svg                 (квадратный логотип 128x128 с полем 10%)
│   ├── src/
│   │   ├── server.mjs                  (точка входа MCP-сервера и ресурсов ui://)
│   │   ├── telemetry/                  (reader.mjs, context.mjs, xray.mjs, aggregates.mjs, drain-guard.mjs, hud-writer.mjs)
│   │   ├── subagents/                  (tree.mjs, status.mjs, models.mjs, metrics.mjs)
│   │   ├── ls/                         (client.mjs, quotas.mjs, plugins.mjs)
│   │   ├── state/                      (settings.mjs, sessions.mjs, atomic-json.mjs, clipboard.mjs)
│   │   └── handoffs/                   (relay.mjs)
│   ├── hooks/                          (session-start.mjs, pre-invocation.mjs, post-invocation.mjs, pre-tool-guard.mjs, stop-plan-guard.mjs)
│   └── ui/                             (исходники TypeScript/CSS Варианта А и сборщик build.mjs -> dist/app.html)
├── shell-russifier/                    (исходники Контура 2: независимый русификатор окна)
│   ├── Install-Russifier.ps1           (установщик и откат -Restore для Windows 11)
│   ├── patcher.mjs                     (распаковка, сверка SHA-256, проверка синтаксиса JS и упаковка app.asar)
│   ├── dictionary/ru-RU.json           (структурированный словарь перевода оболочки)
│   └── inject/                         (i18n.js с переключателем RU|EN и chat-bar.js для строки над полем чата)
└── tests/                              (интеграционные и модульные автотесты на встроенном node:test)
```

---

## 3. Контракты файлов состояния в `PLUGIN_DATA`

Все изменяемые во время работы настройки и счётчики хранятся строго внутри выделенной платформой папки `PLUGIN_DATA` (не засоряя репозиторий и не трогая системный `config.json`):

1. **`settings.json`**:
   `{ "version": 1, "handoffThresholdPct": 80, "snoozeStepPct": 10, "pollIntervalMs": 2000 }`
2. **`sessions_state.json`** (ключ верхнего уровня: `conversationId`):
   `{ "<uuid>": { "mode": "auto|prod|tickets|code|chat_docs", "effectiveThresholdPct": 80, "lastPromptedAtPct": 0, "handoffPromptPending": false, "lastAutoContinueUserStepIdx": -1, "abortedPlanAtStepIdx": -1, "workspacePath": "C:/...", "suggestedProjectPath": "C:/...", "updatedAt": "ISO-8601" } }`
3. **`pending_handoffs.json`** (очередь автоподхвата для перехватчика `SessionStart` с защитой от гонки с панелью):
   `{ "items": [ { "id": "<uuid>", "projectRoot": "c:/...", "handoffPath": "C:/.../docs/handoffs/...", "mode": "prod", "createdAtEpochMs": 1795443000000, "launchingByUiAtMs": 0, "consumed": false } ] }`
4. **`guard_events.jsonl`** (дописываемый журнал срабатываний Сторожа младших моделей):
   по одной строке JSON на каждый перехват `{ "ts": "ISO-8601", "conversationId": "...", "tool": "invoke_subagent|swarm|run_workflow", "role": "...", "originalModel": "flash", "replacedWith": "inherit" }`.
5. **`plan_guard_events.jsonl`** (дописываемый журнал срабатываний Сторожа брошенного плана `F-27`):
   по одной строке JSON на каждый автовозврат `{ "ts": "ISO-8601", "conversationId": "...", "userStepIdx": 14, "openStepsCount": 3 }`.
6. **`cockpit_hud_status.json`** (словарь компактных снимков по ключу `conversationId` + указатель `lastActiveId` в `~/.gemini/antigravity/cockpit_hud_status.json` для безопасного чтения несколькими открытыми окнами из Контура 2):
   каждая запись содержит готовые поля `activeModelFamily` (`gemini | claude_gpt`), `ctxLeftStr`, `ctxPct`, `thresholdPct`, `quota5hPct`, `quota5hReset`, `quota7dPct`, `agentsRunning`, `agentsDone`, `drainAlert`, `modeLabel`, `updatedAtMs`.
