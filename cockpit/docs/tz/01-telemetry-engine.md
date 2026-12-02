# 01. Техническое задание: Движок чтения журналов, расчёта памяти и лимитов (`F-01..F-05`)

Техническая реализация требований главы `docs/ft/01-memory-quotas-and-tokens.md`.

---

## 1. Инкрементальный парсер `transcript.jsonl` (`F-01`, `reader.mjs`)

* Корень журналов вычисляется в порядке приоритета: переменная окружения `ANTIGRAVITY_BRAIN_DIR` (для автотестов на временных папках) -> `path.join(os.homedir(), '.gemini', 'antigravity', 'brain')`.
* **Точный резолвер пути журнала `resolveTranscriptPath(brainDir, id)`:** сначала проверяется фактический системный путь Antigravity 2.0 `path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl')` (и `transcript_full.jsonl` в той же подпапке), а плоский путь `path.join(brainDir, id, 'transcript.jsonl')` поддерживается только вторым запасным шагом для коротких фикстур автотестов.
* **Единая распаковка двойной сериализации аргументов `unwrapToolArgs(rawArgs)`:** в компактном `transcript.jsonl` платформа сохраняет значения полей внутри `tool_calls[].args` как экранированные JSON-строки (например, `"steps": "[{\"status\":\"in_progress\"}]"` и `"Model": "\"inherit\""`). При разборе каждого нового шага функция `unwrapToolArgs` проходит по всем ключам `args` и, если строковое значение начинается с символов `[`, `{` или `"`, один раз безопасно пропускает его через `JSON.parse`, возвращая чистые массивы, числа и строки для всех остальных модулей.
* В памяти процесса `server.mjs` хранится `Map<conversationId, SessionCacheEntry>`:
  * `lastSize` (число байт), `lastMtimeMs` (метка модификации файла), `lastValidByteOffset` (позиция после последнего валидного перевода строки `\n`).
  * Накопленные агрегаты сессии: последний шаг `PLANNER_RESPONSE`, массив шагов с метками времени `(createdAtMs, inputTokens, outputTokens, cacheReadTokens, model)`, суммы длин символов по категориям Рентгена, список вызовов дочерних помощников и счётчик подряд идущих ошибок инструментов.
* **Алгоритм дочитывания (`readIncremental`):**
  1. Выполняется `fs.statSync(transcriptPath)`. Если `stat.size === entry.lastSize && stat.mtimeMs === entry.lastMtimeMs`, возвращается кэшированный объект за `O(1)`.
  2. Если `stat.size < entry.lastValidByteOffset` (произошла усечка файла ядром), кэш записи очищается и `lastValidByteOffset` сбрасывается в `0`.
  3. Открывается файловый дескриптор `fs.openSync(transcriptPath, 'r')`, выделяется буфер размером `stat.size - lastValidByteOffset` и читается строго новый хвост через `fs.readSync`.
  4. Хвост режется по байту `0x0A` (`\n`). Если последний фрагмент после финального `\n` непустой (агент прямо в эту миллисекунду пишет строку на диск), этот незавершённый фрагмент отбрасывается без сдвига `lastValidByteOffset`, чтобы быть прочитанным целиком на следующем такте.
  5. Каждая завершённая строка проходит `JSON.parse` в блоке `try/catch`: битая строка учитывается в `corruptedLinesCount`, не прерывая обработку остальных строк.

---

## 2. Математические формулы памяти и Рентгена контекста (`F-02`, `F-03`)

### Память сессии (`context.mjs`)
* Константа базового окна `DEFAULT_CTX_MAX = 1_000_000`.
* Из последнего объекта с `type === "PLANNER_RESPONSE"` берутся целочисленные поля (`Number(x) || 0`):
  * `ctxUsed = lastPlanner.input_tokens + lastPlanner.cache_read_tokens + lastPlanner.output_tokens`
  * `ctxLeft = Math.max(0, ctxMax - ctxUsed)`
  * `ctxUsedPct = Math.round((ctxUsed / ctxMax) * 1000) / 10` (точность до `0.1%`).
* При отсутствии шагов `PLANNER_RESPONSE` возвращается `{ ctxUsed: 0, ctxLeft: ctxMax, ctxUsedPct: 0, isEmpty: true }`.

### Рентген памяти (`xray.mjs`)
1. На первом шаге `PLANNER_RESPONSE` сессии вычисляется стартовый системный фундамент:
   * `firstPromptTokensEst = Math.ceil(firstUserChars / 3.5)`
   * `firstStepPrompt = firstPlanner.input_tokens + firstPlanner.cache_read_tokens`
   * `baseSystemTokens = Math.max(0, firstStepPrompt - firstPromptTokensEst)`
2. Для шагов с полем `truncated_fields` в компактном `transcript.jsonl` реальная длина строки в байтах уточняется по размеру соответствующей строки в соседнем файле `transcript_full.jsonl` (индексируется один раз для новых строк).
3. Прирост контекста `dialogTokens = Math.max(0, ctxUsed - baseSystemTokens)` делится пропорционально накопленным весам символов `userChars`, `modelChars` (включая `content`, `thinking` и сериализованный `tool_calls`), `toolChars` (шаги `GENERIC` и `SYSTEM_MESSAGE`).
4. Округление до целых процентов выполняется алгоритмом наибольшего остатка (метод Гамильтона), гарантирующим точное тождество `rulesPct + userPct + modelPct + toolsPct === 100` на любых входных числах.

---

## 3. Клиент квот локального `LanguageServerService` (`F-04`, `quotas.mjs`)

* Базовый адрес и ключ безопасности читаются из переменных окружения `ANTIGRAVITY_LS_ADDRESS` и `ANTIGRAVITY_CSRF_TOKEN`. Если в `env` дочернего MCP-сервера они отсутствуют, резервный дискавери на Windows 11 находит `ProcessId` и флаг `--csrf_token` процесса `language_server_windows_x64.exe` текущей учётной записи через `Get-CimInstance Win32_Process`, а динамический порт `--random_port` определяет через `Get-NetTCPConnection -OwningProcess $pid -State Listen` с проверочным пингом `/healthz`. При любой сетевой ошибке соединения закэшированный порт сбрасывается и переоткрывается (не чаще 1 раза в 15 секунд), чтобы переживать перезапуски языкового сервера.
* Запрос отправляется методом `POST` на локальный адрес `http://${address}/exa.language_server_pb.LanguageServerService/GetUserStatus` с заголовками `Content-Type: application/json`, `x-codeium-csrf-token: ${token}`, телом `{}` и жёстким тайм-аутом `AbortSignal.timeout(2000)`. В первом тикете разработки обезличенный слепок реального ответа `GetUserStatus` фиксируется в `tests/fixtures/user-status.sample.json`.
* Кэш ответа удерживается `30 000 мс` (при ручном нажатии кнопки `Обновить` на Пульте кэш сбрасывается принудительно).
* Нормализатор ответа извлекает пулы квот по семействам моделей (`gemini` и `claude_gpt`), вычисляя процент остатка `remainingPct` (`0..100`), точную метку сброса `resetAtEpochMs` и поле `activeModelFamily` (`"claude_gpt"` при выборе модели Claude/GPT в текущем чате, иначе `"gemini"`, для автоперестановки карточек на Пульте и вывода нужного лимита в строку над чатом). Если сервер вернул HTTP-ошибку, истёк тайм-аут или схема ответа не совпала ни с одним известным полем, функция возвращает `{ available: false, reasonCode: "LS_UNAVAILABLE_OR_SCHEMA_CHANGED" }` без выброса необработанного исключения.

---

## 4. Агрегатор расхода токенов в 3 разрезах (`F-05`, `aggregates.mjs`)

* Для фильтрации по времени вычисляются две границы: `cutoff5h = nowMs - 5 * 3600 * 1000` и `cutoff7d = nowMs - 168 * 3600 * 1000`.
* При сканировании каталога `brain/` папки, чей `transcript.jsonl` имеет `stat.mtimeMs < cutoff7d` и не входит в дерево текущей активной сессии, пропускаются целиком без открытия файла.
* По каждому шагу `PLANNER_RESPONSE` с распарсенным `Date.parse(step.created_at)`:
  * `heavy = input_tokens + output_tokens`
  * `cache = cache_read_tokens`
  * Шаг прибавляется в корзину `d7` при `ts >= cutoff7d`, в корзину `h5` при `ts >= cutoff5h`, и в корзину `session` при принадлежности `conversationId` множеству `{rootSessionId, ...allDescendantSubagentIds}`.
* Скорость сжигания `burnRatePerMin` считается как сумма `heavy` токенов текущей сессии и её помощников за окно `nowMs - 180_000`, делённая на `3`.
