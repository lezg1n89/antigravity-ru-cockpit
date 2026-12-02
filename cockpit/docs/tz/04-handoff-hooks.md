# 04. Техническое задание: Конвейер авто-хэндоффа, перехватчиков и зачистки 8 навыков (`F-14..F-19`, `F-28`)

Техническая реализация требований главы `docs/ft/04-auto-handoff-and-relay.md`.

---

## 1. Контракт `hooks.json` для всех перехватчиков жизненного цикла (`F-15`, `F-18`, `F-22`, `F-27`)

В корне плагина `hooks.json` регистрирует 5 обработчиков со строгим ограничением времени выполнения `timeout: 5`:
* `SessionStart` -> `node "./hooks/session-start.mjs"`
* `PreInvocation` -> `node "./hooks/pre-invocation.mjs"`
* `PostInvocation` -> `node "./hooks/post-invocation.mjs"`
* `PreToolUse` (`matcher: "invoke_subagent|swarm|run_workflow"`) -> `node "./hooks/pre-tool-guard.mjs"`
* `Stop` -> `node "./hooks/stop-plan-guard.mjs"`

На Windows 11 команда запуска в `hooks.json` вызывается ядром через `cmd /c` с рабочей папкой внутри корня плагина, поэтому относительные пути `./hooks/*.mjs` работают стабильно, а путь хранения читается скриптом из переменной окружения `process.env.PLUGIN_DATA`. Любое необработанное исключение внутри любого хука перехватывается на верхнем уровне `try/catch`, логируется в `PLUGIN_DATA/hooks_errors.log` и завершается кодом `0` с выдачей безопасного ответа по контракту события (`{"decision": "allow"}` для `PreToolUse`, `{"decision": "stop"}` для `Stop` и пустой `{}` для `SessionStart` / `PreInvocation` / `PostInvocation`), чтобы ошибка мониторинга никогда не заблокировала чат владельца.

---

## 2. Логика `post-invocation.mjs` при переходе порога 50% (`F-15`, `F-16`)

1. Из `stdin` читается JSON `{ conversationId, transcriptPath, workspacePaths }`.
2. Вычисляется текущий `ctxUsedPct` по последнему шагу `PLANNER_RESPONSE` файла `transcriptPath`.
3. Читается порог `effectiveThresholdPct` для этого `conversationId` из `sessions_state.json` (если записи ещё нет, берётся `handoffThresholdPct` из `settings.json`, равный `50`).
4. Если `ctxUsedPct >= effectiveThresholdPct && state.lastPromptedAtPct < effectiveThresholdPct`:
   * Атомарно записывается `state.lastPromptedAtPct = effectiveThresholdPct` и `state.handoffPromptPending = true`.
   * На `stdout` возвращается объект `injectSteps` с системным указанием модели и видимой пользователю русской плашкой `metadata.user_markdown`:
     ```json
     {
       "injectSteps": [
         {
           "systemMessage": {
             "systemMessage": "ДОСТИГНУТ ПОРОГ ПАМЯТИ СЕССИИ (50%+). Заверши текущую реплику и сразу предложи пользователю выбор из 2 вариантов: 1) Собрать хэндофф через context-save, вызвать cockpit_register_handoff и перейти в новую сессию проекта; 2) Продолжить здесь (отложить порог на +10%).",
             "metadata": {
               "user_markdown": "> **Память сессии достигла порога хэндоффа.** По окончании этого шага выбери: передать контекст в новую чистую сессию проекта или отложить напоминание на +10%."
             }
           }
         }
       ]
     }
     ```
5. Если пользователь ответил в чате согласием продолжить в текущей сессии (распознаётся либо вызовом инструмента откладывания, либо анализом `lastUserInput` при активном `handoffPromptPending`), `effectiveThresholdPct` увеличивается на `10` (до единого потолка шкалы `90`), а `handoffPromptPending` сбрасывается в `false`.

---

## 3. Адаптация `context-save` и `context-restore` под Windows 11 (`F-17`)

В файлах `C:/Users/<User>/.gemini/config/plugins/core-boosters/skills/context-save/SKILL.md` и `context-restore/SKILL.md`:
1. Полностью вырезаются обращения к отсутствующим на Windows скриптам `bin/gstack-paths`, `bin/gstack-slug`, `/dev/urandom` и `ps -o lstart`.
2. Каталог сохранения определяется простым правилом:
   * при наличии корня проекта: `<ProjectRoot>/docs/handoffs/YYYYMMDD-HHMMSS-<slug>.md`;
   * без открытого проекта: `C:/Users/<User>/.gemini/antigravity/scratch/_global-handoffs/YYYYMMDD-HHMMSS-<slug>.md`.
3. Сбор состояния Git выполняется кроссплатформенными вызовами `git -C "<ProjectRoot>" rev-parse --abbrev-ref HEAD`, `git -C "<ProjectRoot>" status --short` и `git -C "<ProjectRoot>" rev-parse --short HEAD`.
4. В финальный шаг `context-save` добавляется обязательный вызов инструмента `cockpit_register_handoff`, который регистрирует готовый файл для мгновенного запуска новой сессии.

---

## 4. Двухслойный запуск новой сессии и защита от гонок (`F-18`, `F-19`)

1. **Активный запуск через `MCP App` без гонки двойного впрыска:**
   Когда `cockpit_get_snapshot` возвращает свежую запись с флагом `readyToLaunchNewSession: true` (причём шторка гарантированно открыта за счёт `ui.resourceUri` на `cockpit_register_handoff`), клиентский код панели сначала вызывает `cockpit_mark_launching_ui` (выставляя `launchingByUiAtMs = Date.now()`), а затем вызывает:
   `await app.sendMessage({ role: "user", content: { type: "text", text: restorePrompt }, _meta: { "com.google.antigravity/message": { target: "new" } } })`.
   Полученный из ответа `_meta["com.google.antigravity/message"].conversationId` сохраняется в запись эстафеты (`launchedConversationId`), помечая `consumed: true`.
2. **Атомарный захват в `session-start.mjs` (резервный слой и синхронизация с панелью):**
   * При старте любой новой сессии скрипт под файловой блокировкой `pending_handoffs.lock` (`fs.openSync(lockPath, 'wx')` с очисткой устаревшего лока старше 10 секунд) проверяет самую свежую запись с `consumed === false`, совпадающим нормализованным `projectRoot` и возрастом не старше `12` часов (`conversationId !== sourceConversationId`).
   * **Защита от дублирования:** если `Date.now() - item.launchingByUiAtMs < 15_000` (сессия только что запущена панелью через `target: "new"`, которая уже передала `restorePrompt`), `session-start.mjs` только переносит сохранённый `mode` в `sessions_state.json` для новой `conversationId`, помечает `consumed = true` и возвращает пустой `{}` без повторного `injectSteps`! Если же `launchingByUiAtMs === 0` (владелец открыл новый диалог вручную кнопкой `New Conversation`), скрипт ставит `consumed = true`, переносит `mode` и впрыскивает команду чтения файла хэндоффа через `injectSteps`.
3. **Книга Эстафет (`relay.mjs`, `F-19`):** сканирует `docs/handoffs/*.md` (сортировка по убыванию префикса `YYYYMMDD-HHMMSS`), разбирает YAML-шапку и заголовок `## ` без чтения всего тела длинных файлов, отдавая список контрольных точек в `CockpitSnapshot.handoffChain`.
4. **Определение новой папки проекта для кнопки буфера обмена (`F-13`, `F-18`):** если `workspacePaths` текущей беседы пуст, сервер проверяет в `transcript.jsonl` шаги `write_file` / `run_command`, создавшие подпапку проекта внутри `~/.gemini/antigravity/scratch/<slug>`, сохраняет её в `suggestedProjectPath` и передаёт в `CockpitSnapshot`, чтобы Пульт сразу вывел кнопку копирования пути в буфер обмена с подсказкой `Ctrl+O -> Ctrl+V -> Enter`.

---

## 5. Полная очистка 8 установленных навыков от маковских обломков `gstack` (`F-28`)

Инспекция выявила ровно **28 файлов в 8 навыках**, содержащих нерабочие на Windows 11 вызовы отсутствующих утилит `gstack` и браузера `Aside`:

### Полный перечень очищаемых файлов
1. Плагин `core-boosters` (`~/.gemini/config/plugins/core-boosters/skills/`):
   * `context-save/SKILL.md`;
   * `context-restore/SKILL.md` и `context-restore/sections/transcripts.md`.
2. Плагин `product-architect` (`~/.gemini/config/plugins/product-architect/skills/`):
   * `office-hours/SKILL.md` и 5 файлов в `office-hours/sections/` (`design-and-handoff.md`, `landscape.md`, `phase-2a-startup-diagnostic.md`, `second-opinion.md`, `visual-design.md`);
   * `plan-ceo-review/SKILL.md` и 2 файла в `plan-ceo-review/sections/` (`checklist.md`, `review-sections.md`);
   * `design-consultation/SKILL.md` и `design-consultation/sections/proposal-and-preview.md`;
   * `plan-design-review/SKILL.md` и 2 файла в `plan-design-review/sections/` (`checklist.md`, `review-sections.md`);
   * `design-shotgun/SKILL.md`;
   * `autoplan/SKILL.md`, `autoplan/DRIVER.md` и 8 файлов в `autoplan/sections/` (`ceo-only.md`, `ceo-phase.md`, `design-phase.md`, `dx-phase.md`, `eng-phase.md`, `phase-close.md`, `tasks-aggregator.md`, `unattended.md`).

### Правила замены при очистке
* Все вызовы `bin/gstack-*`, `GSTACK_STATE_ROOT`, `.gstack/tmp`, `skills/browse/bin/remote-slug`, `/dev/urandom`, `ps -o lstart`, ссылки на `ETHOS.md`, `~/.gstack` и `~/.claude/skills/gstack` вычищаются и заменяются прямыми правилами записи проектных документов в `docs/ft/`, `docs/tz/`, `docs/handoffs/`, `DESIGN.md` и `DECISIONS.md` текущего рабочего каталога.
* Блоки проверки внешнего маковского браузера `aside repl`, `Aside check`, `aside.com` и бинарников `browse/dist/browse` заменяются штатными вызовами субагента `browser` и инструмента `search_web` платформы Antigravity.
* Блоки бинарника `design/dist/design` в `design-shotgun`, `design-consultation`, `plan-design-review` и `office-hours/sections/visual-design.md` заменяются штатной генерацией живых HTML-артефактов через навык `generative_ui`, локальный поиск стилей `ui-ux-pro-max` и субагент `image-generator`.
* Автотест приёмки `tests/skills-cleanliness.test.mjs` рекурсивно сканирует все `.md` файлы внутри указанных 8 папок и обязан возвращать `0` совпадений по регистронезависимому регулярному выражению `/(gstack|aside\.com|aside repl|aside check|Web research runs in Aside|browse\/dist\/browse|browse\/bin\/remote-slug|design\/dist\/design|ETHOS\.md|\/dev\/urandom|ps -o lstart)/i`.
