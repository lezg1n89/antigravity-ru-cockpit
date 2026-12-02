---
name: context-restore
description: "Restore saved working context from a prior handoff / context-save file. Use when resuming work, starting a fresh session from a handoff, or when the user says 'восстанови контекст', 'продолжим с хэндоффа', 'context-restore', 'где мы остановились'."
---

> **Antigravity Handoff Rule (Windows 11):** Читай файлы хэндоффа из `<ProjectRoot>/docs/handoffs/` (а если рабочая папка проекта не открыта, то из резервного каталога `C:/Users/<User>/.gemini/antigravity/scratch/_global-handoffs/`), игнорируя служебный `INDEX.md` и подпапку `archive/`. При любом открытии хэндоффа (включая автоэстафету Пульта после `cockpit_register_handoff`, кнопку «Старт отсюда» и ручной вызов `/context-restore`) молча прочитай все смысловые разделы эстафеты целиком и открой **ТОЛЬКО файлы из `Must-read (<=3)`** раздела `Быстрый старт`, но **НЕ пиши краткую справку по прошлой сессии**: выведи одну строку-маячок (файл, цепочка `chain seq N`, папка проекта, ветка Git; предупреждение только при расхождении ветки или коммитов), затем выдай только **1. Незавершённые задачи и открытые вопросы** и **2. Предложение старта**. **СТРОГО НЕ начинай никакую работу автоматически, остановись и дождись подтверждения владельца.**

# /context-restore — Восстановление контекста эстафеты

Твоя задача на старте чистой сессии — быстро и экономно по токенам принять эстафету из файла хэндоффа, проверить состояние ветки `Git` и согласовать первый шаг с владельцем.

**HARD GATE:** НЕ меняй код проекта, НЕ запускай рабочие команды сборки/мутации и НЕ начинай выполнять задачи в первом ходе. Только чтение файла эстафеты, проверка `git -C` и чтение не более 3 файлов из `Must-read (<=3)`.

**Приоритет по умолчанию:** при вызове без точного пути выбирай самый свежий по префиксу `YYYYMMDD-HHMMSS` файл хэндоффа на **текущей ветке** (игнорируя `INDEX.md` и `archive/`); если на текущей ветке точек нет — самый свежий среди всех веток.

---

## Разделы по требованию

| Ситуация | Что прочитать |
|---|---|
| В `docs/handoffs/` и `_global-handoffs/` не найдено ни одного файла хэндоффа (`NO_CHECKPOINTS`) | `sections/transcripts.md` |

---

## Поток восстановления

### Шаг 1: Найти и прочитать файл эстафеты + проверить `Git` (в ОДНОМ параллельном ходе)

- **Если передан точный путь к файлу** (от автоэстафеты `cockpit_register_handoff`, кнопки «Старт отсюда» или пользователя): сразу читай этот файл через `read_file` И параллельно в том же ходе проверь текущую ветку и `HEAD` через `git -C "<ProjectRoot>"`.
- **Если вызван `/context-restore` без пути:** найди кандидатов в `<ProjectRoot>/docs/handoffs/` (или `C:/Users/<User>/.gemini/antigravity/scratch/_global-handoffs/`), исключая `INDEX.md` и папку `archive/`:

```powershell
$root = "<ProjectRoot>"
$handoffDir = if ($root -and (Test-Path (Join-Path $root "docs\handoffs"))) {
  Join-Path $root "docs\handoffs"
} else {
  Join-Path $env:USERPROFILE ".gemini\antigravity\scratch\_global-handoffs"
}
$currentBranch = if ($root) { (git -C $root rev-parse --abbrev-ref HEAD 2>$null) } else { "" }
$currentHead = if ($root) { (git -C $root rev-parse --short HEAD 2>$null) } else { "" }
Write-Output "HANDOFF_DIR=$handoffDir"
Write-Output "CURRENT_BRANCH=$currentBranch"
Write-Output "CURRENT_HEAD=$currentHead"
if (-not (Test-Path $handoffDir)) {
  Write-Output "NO_CHECKPOINTS"
} else {
  $files = Get-ChildItem -Path $handoffDir -Filter "*.md" -File |
    Where-Object { $_.Name -ne "INDEX.md" } |
    Sort-Object Name -Descending |
    Select-Object -First 30
  if (-not $files) { Write-Output "NO_CHECKPOINTS" }
  else { $files | ForEach-Object { Write-Output $_.FullName } }
}
```

Проверка сдвига ветки `Git` относительно `head:` из YAML-шапки эстафеты:

```powershell
$root = "<ProjectRoot>"
$savedHead = "<head из YAML-шапки>"
$currentBranch = git -C $root rev-parse --abbrev-ref HEAD 2>$null
$currentHead = git -C $root rev-parse --short HEAD 2>$null
Write-Output "CURRENT_BRANCH=$currentBranch"
if (-not $savedHead -or $savedHead -eq "none") {
  Write-Output "HEAD_UNTRACKED"
} elseif (-not $currentHead) {
  Write-Output "HEAD_NOT_CHECKED"
} elseif ($currentHead.StartsWith($savedHead) -or $savedHead.StartsWith($currentHead)) {
  Write-Output "HEAD_UNCHANGED"
} else {
  git -C $root merge-base --is-ancestor $savedHead HEAD 2>$null
  if ($LASTEXITCODE -eq 0) {
    $count = git -C $root rev-list --count "$savedHead..HEAD"
    Write-Output "HEAD_MOVED $count"
    git -C $root log --oneline -10 "$savedHead..HEAD"
  } else {
    Write-Output "HEAD_DIVERGED $savedHead"
  }
}
```

### Шаг 2: Усвоить все разделы эстафеты и прочитать ТОЛЬКО `Must-read (<=3)`

Прочитай и держи в уме все **5 обязательных смысловых блоков** (и подразделы цепочки):
- `1. Главная цель и текущий режим работы` + метку цепочки `Chain` и номер `seq` (чтобы следующий хэндофф продолжил цепочку как `seq + 1`);
- `2. Все принятые решения и отброшенные варианты` (**никогда не предлагай заново отброшенные варианты**);
- `3. Что уже готово и где мы сейчас` (включая `Что пробовали, включая неудачи`, `Замеры и данные`, `Созданные и изменённые файлы` и `Правки и предпочтения владельца`);
- `4. План следующих шагов по порядку (Remaining Work)` — рассортируй шаги по маркерам проверенности:
  - Если `HEAD_MOVED` или `HEAD_DIVERGED` — все шаги помечаются для предварительной проверки чтением (`Verify first`).
  - Иначе к `Verify first` относятся шаги с `(path assumed)`, `(code read)`, неуспешным `(path run)`, нестандартной скобочной пометкой или шаги записи/команд без маркера. Остальные (`(path run)` с `exit 0`, `(path read)`, `(target state checked)` и концептуальные шаги) идут как обычные следующие шаги.
- `5. Важные детали и открытые вопросы` + `Быстрый старт (Quick Start)`.

**Экономия стартового контекста:** если в разделе `Быстрый старт` указаны файлы **`Must-read (<=3)`**, прочитай через `read_file` **ТОЛЬКО их** (если они нужны для точной оценки первого шага). Остальные файлы репозитория НЕ открывай заранее — прочитаешь их позже, когда дойдёт очередь до конкретной задачи.

### Шаг 3: Выдать лаконичный ответ владельцу и остановиться

> **Формат ответа владельцу (при автоэстафете `cockpit_register_handoff`, кнопке «Старт отсюда» и ручном вызове `/context-restore`):**
> **НЕ пиши краткую справку или пересказ в 5–8 строк по предыдущей сессии** (разделы 1..3 держи в голове; выводи их в чат только если владелец прямо попросил показать полный текст эстафеты). Выдай только:
> - **Строка-маячок вверху:** какой файл эстафеты открыт (кликабельной ссылкой), цепочка `chain seq N` (если указана), папка проекта и ветка `Git`. Предупреждение добавляй **только** при `HEAD_MOVED`, `HEAD_DIVERGED`, смене ветки (`Этот хэндофф сохранён на ветке {branch}, а сейчас открыта {current branch}`) или `PROJECT MISMATCH`.
> - **1. Незавершённые задачи и открытые вопросы:** оставшиеся шаги из раздела 4 (с короткой пометкой, что нужно проверить сначала из `Verify first`) и риски / открытые вопросы из раздела 5.
> - **2. Предложение старта:** рекомендуемое первое действие из `Next action` раздела `Быстрый старт` (с коротким объяснением почему этот старт сильнее альтернатив) и прямой вопрос владельцу в конце.
>
> **СТРОГИЙ ЗАПРЕТ:** НЕ пиши краткую справку по прошлой сессии и НЕ начинай автоматически выполнять задачи, менять файлы или запускать рабочие правки в первом же ходе — обязательно остановись и дождись ответа владельца.

---

## Если сохранённых точек эстафеты нет (`NO_CHECKPOINTS`)

Сообщи в одну строку, что сохранённых файлов в `docs/handoffs/` (и `_global-handoffs/`) не найдено, затем прочитай `~/.gemini/config/plugins/core-boosters/skills/context-restore/sections/transcripts.md` через `read_file` и восстанови контекст по журналам сессий.
