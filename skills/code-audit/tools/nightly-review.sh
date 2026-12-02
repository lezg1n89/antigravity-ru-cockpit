#!/usr/bin/env bash
# Ночной глубокий аудит дневного кода. Тратит «ночные» токены на code-audit (diff-режим).
# Запуск вручную:   bash nightly-review.sh /путь/к/проекту [/ещё/проект ...]
# Бюджет токенов:    NIGHTLY_BUDGET=500k bash nightly-review.sh ...
# Планировать:
#   macOS/Linux — launchd/cron; caffeinate держит мак бодрым.
#   Windows     — Планировщик заданий, запуск через обёртку nightly-review-windows.sh
#                 (регистрация: tools/win/install-schedule.ps1). Роль caffeinate играет
#                 tools/win/keep-awake.ps1 (SetThreadExecutionState), см. ниже.
#
# Что делает: для каждого проекта берёт код, изменённый со времени последнего аудита
# (маркер .claude/.last-audit или последние 16ч), и гоняет скил code-audit в nightly-режиме
# (Tier 0 → узкий состязательный workflow по изменённым хотспотам → спек docs/AUDIT-HOTSPOTS-<date>.md).
# REPORT-ONLY: ничего не чинит и не коммитит. Утром читаешь спек.
set -u

NIGHTLY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- Платформа -------------------------------------------------------------------------
# Ветвимся ТОЛЬКО там, где системный вызов реально другой (mtime, будильник сна, уведомление,
# поиск CLI). Логика аудита — общая, без форков файла.
case "${OSTYPE:-}" in
  cygwin*|msys*) NIGHTLY_OS=windows ;;
  darwin*)       NIGHTLY_OS=macos   ;;
  *)             NIGHTLY_OS=other   ;;
esac

if [ "$NIGHTLY_OS" = windows ]; then
  # Две windows-грабли, каждая даёт «провал-как-успех», а не явную ошибку (подробнее —
  # в шапке ~/.claude/guards/run-all-windows.sh):
  #   PYTHONIOENCODING — stdout питона берёт кодировку системы (cp1251); аудит печатает
  #     кириллицу и ✅ → UnicodeEncodeError ещё до полезной работы.
  #   TMPDIR в windows-форме — mktemp в Git Bash отдаёт MSYS-путь /tmp/tmp.XXXX; вшитый
  #     ВНУТРЬ строки `python3 -c "...open('/tmp/...')..."` он не конвертируется, и нативный
  #     питон идёт искать несуществующий C:\tmp\...
  # Ставим их ЗДЕСЬ, а не только в обёртке: прямой запуск скрипта мимо обёртки не должен
  # тихо деградировать.
  export PYTHONIOENCODING="${PYTHONIOENCODING:-utf-8}"
  # Опасна не ПУСТОТА TMPDIR, а его MSYS-ФОРМА: интерактивный Git Bash обычно отдаёт
  # TMPDIR=/tmp, и это ломается точно так же, как пустой (нативный питон читает '/tmp/…'
  # буквально и идёт в несуществующий C:\tmp\…). Поэтому нормализуем ЛЮБОЙ путь, начинающийся
  # с '/', в windows-форму того же каталога; уже windows-форму не трогаем.
  if command -v cygpath >/dev/null 2>&1; then
    case "${TMPDIR:-}" in
      /*) _t="$(cygpath -m "$TMPDIR" 2>/dev/null || true)" ;;
      '') _t="$(cygpath -m "${LOCALAPPDATA:-$HOME/AppData/Local}/Temp" 2>/dev/null || true)" ;;
      *)  _t="" ;;
    esac
    [ -n "${_t:-}" ] && [ -d "$_t" ] && export TMPDIR="$_t"
    unset _t
  fi
fi

# mtime файла в unix-секундах. GNU stat (Linux, Git Bash) и BSD stat (macOS) несовместимы по
# флагам — выбираем тот, что реально работает, а не по имени ОС.
# Живая грабля: под Git Bash `stat -f %m` — это GNU `--file-system`, он НЕ падает молча, а
# печатает блок про файловую систему. Строка уходила в `sort -rn`, guard «активная сессия»
# получал мусор вместо времени и переставал срабатывать — тихо, класс C.
if stat -c %Y . >/dev/null 2>&1; then
  _mtime() { stat -c %Y "$1" 2>/dev/null; }
else
  _mtime() { stat -f %m "$1" 2>/dev/null; }
fi

# slug каталога транскриптов: Claude Code лепит его из АБСОЛЮТНОГО пути проекта, заменяя на '-'
# КАЖДЫЙ символ вне [A-Za-z0-9-] — не только ' ', '/', '\', ':' и '.', но и любую не-ASCII букву.
# На Windows исходник — путь в WINDOWS-форме (C:\Users\…), поэтому MSYS-путь /c/Users/… сначала
# конвертируем: иначе slug не совпал бы ни с одним реальным каталогом и guard «не мешать активной
# сессии» не сработал бы НИКОГДА.
#
# ЗАМЕНА ОБЯЗАНА БЫТЬ ПОСИМВОЛЬНОЙ, А НЕ ПОБАЙТОВОЙ. Эталон, снятый с каталога, который создал
# сам Claude Code:
#   %USERPROFILE%\Desktop\Проекты\Проект BD  →  C--Users-<USER>-Desktop----------------BD
# Между «Desktop» и «BD» ровно 16 дефисов = 1 разделитель + 7 («Проекты») + 1 + 6 («Проект») + 1
# (пробел). То есть один дефис на СИМВОЛ. `sed` в MSYS работает с БАЙТАМИ, и кириллица в UTF-8
# заняла бы по два дефиса на букву — slug снова не совпал бы. Поэтому основная ветка — python3.
#
# JUSTIFIED-BY: правило именования каталогов проектов в Claude Code. Изменится оно — эталон выше
#   перестанет сходиться, и это надо будет заметить тестом, а не по тихому отказу guard'а.
_slug() {
  local p="$1"
  if [ "$NIGHTLY_OS" = windows ] && command -v cygpath >/dev/null 2>&1; then
    p="$(cygpath -w "$p" 2>/dev/null || printf '%s' "$1")"
  fi
  if command -v python3 >/dev/null 2>&1; then
    # Путь передаём переменной окружения, а не аргументом: MSYS конвертирует аргументы,
    # похожие на пути, и может подменить уже готовую windows-форму.
    SLUG_IN="$p" PYTHONIOENCODING=utf-8 python3 -c \
      'import os,re,sys; sys.stdout.write(re.sub(r"[^A-Za-z0-9-]","-",os.environ["SLUG_IN"]))'
  else
    # Запасная ветка без python3: для ASCII-путей верна, на не-ASCII даст лишние дефисы.
    # Это осознанная деградация — лучше неверный slug, чем падение всего прогона.
    printf '%s' "$p" | sed 's#[^A-Za-z0-9-]#-#g'
  fi
}

# ~6M ≈ полное 5-часовое окно тарифа MAX (ночные токены всё равно сгорают — тратим их на аудит)
BUDGET="${NIGHTLY_BUDGET:-6000k}"
# Таймаут ОДНОЙ попытки аудита проекта (защита от вечного зависания «жду фоновый workflow»,
# живой случай). 3 часа по умолчанию; настраивается NIGHTLY_TIMEOUT (в секундах).
TIMEOUT_SECS="${NIGHTLY_TIMEOUT:-10800}"
# Пауза между повторами при временном сбое API (529/socket/refused), в секундах.
RETRY_SLEEP="${NIGHTLY_RETRY_SLEEP:-300}"
# Утренний бриф: один файл со списком «проект → спека → готовый фикс-промпт» (паст-реди утром).
# Путь задаётся переменной MORNING_BRIEFING; ниже — нейтральный дефолт, если она не задана.
BRIEF="${MORNING_BRIEFING:-$HOME/morning-briefing.md}"
brief() { printf '%s\n' "$*" >> "$BRIEF"; }
# Самая свежая версия CLI в каталоге вида <root>/<версия>/claude.exe.
# Перебираем версии от новой к старой и берём ПЕРВУЮ, где бинарь реально исполняем: недокачанный
# каталог новой версии не должен увести раннер в «claude CLI не найден» посреди ночи.
# sort -V (версионная), а не лексикографическая: иначе 2.1.99 «новее» 2.1.219.
_latest_win_cli() {
  local root="$1" d
  [ -d "$root" ] || return 1
  for d in $(ls -1 "$root" 2>/dev/null | sort -Vr); do
    [ -x "$root/$d/claude.exe" ] && { printf '%s' "$root/$d/claude.exe"; return 0; }
  done
  return 1
}

find_claude_bin() {
  local c
  c="$(command -v claude 2>/dev/null)"; [ -n "$c" ] && { printf '%s' "$c"; return 0; }
  for c in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" "/opt/homebrew/bin/claude" "/usr/local/bin/claude"; do
    [ -x "$c" ] && { printf '%s' "$c"; return 0; }
  done
  # Windows: настоящий CLI лежит в каталоге С НОМЕРОМ ВЕРСИИ внутри AppData, и версия меняется
  # при каждом обновлении приложения — хардкод пути протух бы на первом же апдейте.
  # Каталоги перечисляем в MSYS-форме: путь потом уходит в [ -x ] и в exec.
  if [ "$NIGHTLY_OS" = windows ]; then
    local root
    for root in ${NIGHTLY_WIN_CLI_ROOTS:-}; do
      c="$(_latest_win_cli "$root")" && { printf '%s' "$c"; return 0; }
    done
  fi
  return 1
}

if [ "$NIGHTLY_OS" = windows ] && [ -z "${NIGHTLY_WIN_CLI_ROOTS:-}" ]; then
  _appdata=""
  command -v cygpath >/dev/null 2>&1 && [ -n "${APPDATA:-}" ] && _appdata="$(cygpath -u "$APPDATA" 2>/dev/null || true)"
  # $APPDATA и $HOME/AppData/Roaming обычно указывают на одно и то же — дубль в списке
  # безвреден, но заставляет искать дважды и мусорит в диагностике. Второй путь добавляем,
  # только если он ДРУГОЙ (перемещённый профиль, APPDATA не задан).
  NIGHTLY_WIN_CLI_ROOTS="${_appdata:+$_appdata/Claude/claude-code}"
  if [ "$_appdata" != "$HOME/AppData/Roaming" ]; then
    NIGHTLY_WIN_CLI_ROOTS="${NIGHTLY_WIN_CLI_ROOTS:+$NIGHTLY_WIN_CLI_ROOTS }$HOME/AppData/Roaming/Claude/claude-code"
  fi
  unset _appdata
fi

CLAUDE_BIN="$(find_claude_bin || true)"

# --- Отказоустойчивость раннера: громкий алерт + preflight логина + retry + таймаут ---

# Громкий алерт: строка в лог + macOS-уведомление (остаётся в Центре уведомлений до утра).
# Смысл: «упал и не докричался» — дефект необслуживаемой ночной системы; живой случай —
# 3 ночи подряд «Not logged in» (истёкшая подписка) заметили только через несколько дней.
alarm() {
  echo "🔔 $*"
  local msg="${1//\"/}"
  if command -v osascript >/dev/null 2>&1; then
    osascript -e "display notification \"$msg\" with title \"Ночной code-audit\" sound name \"Basso\"" 2>/dev/null || true
  elif [ "$NIGHTLY_OS" = windows ] && [ -f "$NIGHTLY_DIR/win/toast.ps1" ] && command -v powershell >/dev/null 2>&1; then
    # Windows-аналог: toast оседает в Центре уведомлений и доживает до утра.
    # Текст передаём base64, а НЕ строкой в командной строке: PowerShell 5.1 читает и аргументы,
    # и сам .ps1 в ANSI (cp1251) — кириллица иначе приезжает мусором и валит парсер.
    # Клик по уведомлению открывает утренний бриф. Без действия toast инертен: нажатие просто
    # закрывает его, и это читается как «уведомление сломано». URI строим из windows-формы пути
    # с прямыми слэшами — file:// другого не понимает.
    # Обратные слэши → прямые: file:// других не понимает. Именно `tr`, а не подстановка
    # ${v//\\//} и не sed: под MSYS первая молча не срабатывает, второй спотыкается на
    # экранировании (проверено обеими формами). stderr гасим — tr на этом шаблоне печатает
    # предупреждение о переносимости, которое осело бы в ночном логе ложным признаком проблемы.
    # Клик открывает сам бриф (.md) — канонический файл, без копий и дублей.
    # Проверено 29.07.2026 пользователем в ОБОИХ путях активации: всплывающее окно и запись
    # в Центре уведомлений. Для ночного аудита важен второй — в 03:00 всплывашку никто не видит,
    # до утра доживает именно запись в Центре.
    #
    # JUSTIFIED-BY: у расширения .md ЗАРЕГИСТРИРОВАН обработчик (здесь Notepad++ через HKCU
    #   UserChoice). Обоснование живёт ВНЕ кода: снесут ассоциацию — протокольная активация
    #   перестанет открывать что-либо И НЕ СООБЩИТ об этом, окно просто закроется.
    #   Симптом «клик ничего не делает» → проверить `cmd /c assoc .md` и ключ
    #   HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.md\UserChoice.
    #   Лечение: восстановить ассоциацию, либо вести клик на .txt-копию брифа (у .txt машинная
    #   запись есть всегда). ВАЖНО при отладке: записи в Центре уведомлений хранят URI на момент
    #   СОЗДАНИЯ — старое уведомление будет вести себя по-старому даже после починки ассоциации.
    #   Проверять только на свежеотправленном.
    local _uri='' _win=''
    if [ -f "$BRIEF" ] && command -v cygpath >/dev/null 2>&1; then
      _win="$(cygpath -w "$BRIEF" 2>/dev/null | tr '\\' '/' 2>/dev/null)"
      [ -n "$_win" ] && _uri="file:///$_win"
    fi
    powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$NIGHTLY_DIR/win/toast.ps1")" \
      -TitleB64 "$(printf '%s' 'Ночной code-audit' | base64 -w0)" \
      -MessageB64 "$(printf '%s' "$msg" | base64 -w0)" \
      ${_uri:+-LaunchUriB64 "$(printf '%s' "$_uri" | base64 -w0)"} >/dev/null 2>&1 || true
  fi
}

# Детект «нет логина/доступа» в выводе claude (это НЕ временный сбой — ретраить бессмысленно,
# нужен человек: claude → /login).
is_auth_error() { grep -qiE 'not logged in|please run /login|invalid api key|unauthorized|authentication[ _]?(error|failed)' "$1"; }

# Детект ВРЕМЕННОГО сбоя API/сети (эти лечатся повтором): наблюдавшиеся живьём формулировки —
# «529 Overloaded», «socket connection closed unexpectedly», «Unable to connect (ConnectionRefused)»,
# «Request timed out».
is_transient() { grep -qiE 'overloaded|socket (hang up|connection closed)|connection ?refused|unable to connect|timed? ?out|econn|network error|API Error: (5[0-9][0-9]|Request)' "$1"; }

# Портируемый таймаут (в macOS нет GNU timeout): команда в фоне + сторож; по истечении — TERM.
# exec в subshell гарантирует, что убиваем именно claude, а не обёртку.
run_with_timeout() {
  local secs="$1"; shift
  "$@" &
  local pid=$!
  ( sleep "$secs" && kill -TERM "$pid" 2>/dev/null ) &
  local wpid=$!
  local rc
  wait "$pid"; rc=$?
  kill "$wpid" 2>/dev/null; wait "$wpid" 2>/dev/null
  return "$rc"
}

# Preflight: дешёвая проба доступа к API ПЕРЕД первым дорогим аудитом (лениво — только если
# этой ночью реально есть что аудировать; тихие ночи не жгут ни токена). Нет логина → громкий
# алерт «нужен /login» в ПЕРВОЕ ЖЕ утро, а не через 3 ночи. Временный сбой → 3 попытки.
AUTH_OK=""
AUTH_FAILED=""
ensure_auth() {
  [ -n "$AUTH_OK" ] && return 0
  [ -n "$AUTH_FAILED" ] && return 1
  local pf a rc
  pf="$(mktemp)"
  for a in 1 2 3; do
    run_with_timeout 180 "$CLAUDE_BIN" -p "Ответь ровно одним словом: OK" >"$pf" 2>&1
    rc=$?
    if [ "$rc" -eq 0 ] && ! is_auth_error "$pf"; then AUTH_OK=1; rm -f "$pf"; return 0; fi
    if is_auth_error "$pf"; then
      alarm "АУДИТ НЕ СТАРТОВАЛ: Claude Code не залогинен. Открой терминал → claude → /login"
      brief "# ⚠️⚠️ АУДИТ НЕ СТАРТОВАЛ: Claude Code НЕ ЗАЛОГИНЕН (истёкший токен/подписка). Запусти \`claude\` и выполни \`/login\`. Проекты этой ночью НЕ проверены."
      AUTH_FAILED=1; rm -f "$pf"; return 1
    fi
    [ "$a" -lt 3 ] && { echo "preflight: временный сбой API (попытка $a/3), повтор через 2 мин"; sleep 120; }
  done
  alarm "АУДИТ НЕ СТАРТОВАЛ: Claude API недоступен (3 попытки preflight не прошли)"
  brief "# ⚠️⚠️ АУДИТ НЕ СТАРТОВАЛ: Claude API недоступен после 3 попыток preflight (сеть/сервис). Проекты этой ночью НЕ проверены."
  AUTH_FAILED=1; rm -f "$pf"; return 1
}

# Для юнит-тестов хелперов (tools/tests/test-nightly-runner.sh): source с NIGHTLY_SOURCE_ONLY=1
# останавливается здесь — ниже начинаются побочные действия (caffeinate, запись брифа, прогон).
if [ -n "${NIGHTLY_SOURCE_ONLY:-}" ]; then return 0 2>/dev/null || exit 0; fi

# Отсутствие CLI — фатально, но проверяем это ПОСЛЕ source-only гейта: иначе юнит-тесты
# хелперов невозможно прогнать на машине, где claude не в PATH (source падал с exit 1 ещё
# до объявления функций — тесты были красными не по делу).
[ -x "$CLAUDE_BIN" ] || { echo "claude CLI не найден (PATH=$PATH)"; exit 1; }

# Держим мак бодрым весь прогон. ВАЖНО: НЕ делаем exec-self под caffeinate —
# иначе процесс становится caffeinate/системным bash, и грант Full Disk Access,
# выданный нашему ОТДЕЛЬНОМУ bash, теряется (macOS TCC привязывает доступ к
# бинарю процесса). Поэтому запускаем caffeinate ФОНОВО как ассерт «не засыпай»,
# привязанный к нашему PID ($$): он сам завершится вместе со скриптом, а процесс
# остаётся нашим bash → грант доступа сохраняется на весь прогон.
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -i -w "$$" &
elif [ "$NIGHTLY_OS" = windows ]; then
  # Windows-аналог по той же схеме «фоновый ассерт, привязанный к нашему PID».
  # Планировщик заданий умеет только РАЗБУДИТЬ машину к старту (WakeToRun) — «не засыпай
  # ВО ВРЕМЯ прогона» он не умеет вообще; это делает SetThreadExecutionState.
  # $$ — MSYS-pid, PowerShell о нём не знает; настоящий Windows-PID лежит в /proc/$$/winpid.
  if [ -f "$NIGHTLY_DIR/win/keep-awake.ps1" ] && command -v powershell >/dev/null 2>&1; then
    _winpid="$(cat "/proc/$$/winpid" 2>/dev/null || true)"
    if [ -n "$_winpid" ]; then
      powershell -NoProfile -ExecutionPolicy Bypass \
        -File "$(cygpath -w "$NIGHTLY_DIR/win/keep-awake.ps1")" -TargetPid "$_winpid" >/dev/null 2>&1 &
    else
      # Громко, а не молча: без этого машина может уснуть на середине и аудит оборвётся,
      # а утренний бриф покажет «не завершился» без внятной причины.
      echo "⚠️  keep-awake: не удалось определить Windows-PID (/proc/$$/winpid) — машина может уснуть посреди прогона"
    fi
  else
    echo "⚠️  keep-awake: win/keep-awake.ps1 или powershell недоступны — машина может уснуть посреди прогона"
  fi
fi

# Флаг «аудит ослеп»: если хоть один проект не удалось прочитать (нет прав/TCC) —
# в конце громко предупреждаем и выходим с ошибкой, а НЕ молчим «всё чисто».
AUDIT_BLIND=0

run_one() {
  local proj="$1"
  # Путь приводим к MSYS-форме и к АБСОЛЮТНОМУ виду: на Windows проект удобно передавать
  # как C:\proj или C:/proj, но дальше он идёт в cd/find/[ -d ], а slug строится только из
  # абсолютного пути — относительный дал бы несуществующий slug и тихо снял guard сессии.
  if [ "$NIGHTLY_OS" = windows ] && command -v cygpath >/dev/null 2>&1; then
    proj="$(cygpath -u "$proj" 2>/dev/null || printf '%s' "$proj")"
  fi
  [ -d "$proj" ] && proj="$(cd "$proj" && pwd)"
  local pname; pname="$(basename "$proj")"
  [ -d "$proj/.git" ] || { echo "[$proj] не git-репо — пропуск"; brief "- **$pname** — не git-репо, пропуск"; return; }
  # guard: не мешать ночной работе — пропустить, если сессия проекта активна < 90 мин назад
  local slug; slug="$(_slug "$proj")"
  local tdir="$HOME/.claude/projects/$slug"
  # В промпт кладём ВЫЧИСЛЕННЫЙ путь, а не формулу его вывода: формула '/',' ','.'→'-' верна
  # только для unix-путей, и на Windows агент ушёл бы в несуществующий каталог — молча, просто
  # потеряв контекст намерения дня (ради которого транскрипты и читаются).
  local tdir_note=" (каталога нет — читай только дифф)."
  [ -d "$tdir" ] && tdir_note=" —"
  if [ -d "$tdir" ]; then
    local newest
    newest="$(find "$tdir" -name '*.jsonl' -print 2>/dev/null | while IFS= read -r f; do _mtime "$f"; done | sort -rn | head -1)"
    # Мусор вместо времени НЕ должен молча проходить как «сессий нет»: было ровно так —
    # `stat -f %m` под Git Bash отдавал текст про ФС, арифметика падала, guard не срабатывал.
    case "$newest" in ''|*[!0-9]*) newest="" ;; esac
    if [ -n "$newest" ] && [ $(( $(date +%s) - newest )) -lt 5400 ]; then
      echo "[$proj] активная сессия < 90 мин — пропуск (не мешаю ночной работе)"
      brief "- **$pname** — активная сессия <90 мин, пропуск"; return
    fi
  fi
  # PREFLIGHT (защита от «провал-как-успех», класс C): убеждаемся, что git ВООБЩЕ
  # может прочитать репозиторий. Под launchd без прав на папку (macOS TCC) все
  # git-команды падают с «Operation not permitted», выдают ПУСТО — и пустой diff
  # неотличим от «0 изменений». Если git слеп — это ГРОМКИЙ фейл «АУДИТ ОСЛЕП»,
  # а НЕ тихое «нет изменений кода».
  local gerr grc
  gerr="$(git -C "$proj" rev-parse HEAD 2>&1 >/dev/null)"; grc=$?
  if [ "$grc" -ne 0 ]; then
    echo "[$proj] ⚠️ git недоступен (rc=$grc): $gerr"
    brief "- ⚠️ **$pname** — АУДИТ ОСЛЕП: git не смог прочитать репозиторий → \`$gerr\`. Это НЕ «чисто»! Проверь доступ агента к папке (Full Disk Access / TCC)."
    AUDIT_BLIND=1
    return
  fi
  local marker="$proj/.claude/.last-audit"
  local since; since="$(cat "$marker" 2>/dev/null || true)"
  local range
  if [ -n "$since" ] && git -C "$proj" cat-file -e "$since" 2>/dev/null; then
    range="$since..HEAD"
  else
    range="$(git -C "$proj" log --since='16 hours ago' --format=%H | tail -1)..HEAD"
  fi
  # wc -l (а не grep -c) — grep при 0 совпадений выдаёт код 1, что ломало счётчик и
  # запускало аудит на проекте без изменений (сжигая бюджет впустую).
  local n; n="$(git -C "$proj" diff --name-only "$range" 2>/dev/null | grep -E '\.(py|ts|js|tsx|jsx)$' | wc -l | tr -d ' ')"
  if [ "${n:-0}" -eq 0 ]; then echo "[$proj] нет изменений кода — пропуск"; brief "- **$pname** — нет изменений кода, пропуск"; return; fi

  echo "[$proj] аудит $n изменённых файлов (range $range, budget $BUDGET)…"
  # DRY-RUN: только проверяем, что ДЕТЕКТ изменений работает (claude НЕ зовём,
  # токены НЕ тратим, маркер НЕ двигаем). Включается NIGHTLY_DRYRUN=1 — для теста
  # починки доступа под launchd без сжигания бюджета.
  if [ -n "${NIGHTLY_DRYRUN:-}" ]; then
    echo "[$proj] DRY-RUN: детект РАБОТАЕТ — $n код-файлов (range $range). claude НЕ вызываю, маркер НЕ двигаю."
    brief "- ✅ **$pname** — DRY-RUN: детект РАБОТАЕТ, $n изменённых код-файлов (range \`$range\`)."
    return
  fi
  # preflight логина/API — ПЕРЕД тратой бюджета; нет доступа → громкий алерт и пропуск
  if ! ensure_auth; then
    brief "- ⚠️ **$pname** — пропущен: нет доступа к Claude API (см. алерт выше). Маркер НЕ сдвинут."
    AUDIT_BLIND=1
    return
  fi
  # маркер времени до прогона — чтобы найти ИМЕННО сегодня написанные спеку/промпт
  local stamp; stamp="$(mktemp)"
  # Числовой кап для guard'а в самом workflow-шаблоне (500k → 500000): второй, кодовый
  # пояс защиты вдобавок к платформенной директиве «+Nk» в начале промпта.
  local budget_num; budget_num="$(printf '%s' "$BUDGET" | sed 's/[kK]$/000/')"
  local prompt="+${BUDGET} Инвокни скил code-audit в режиме nightly. Бюджет ${BUDGET} — это ПОТОЛОК (safety-cap, защита от убегания), НЕ цель потратить. Трать ПРОПОРЦИОНАЛЬНО риску дня: мало/чистых изменений — мало токенов и СТОП; большой/рискованный дифф — глубже, вплоть до потолка. При запуске Dynamic Workflow ОБЯЗАТЕЛЬНО передай жёсткий кап кодом: args.budgetTokens=${budget_num} (Шаг 3 скила — guard в шаблоне сам остановит вызовы при переборе).
ДИСЦИПЛИНА (как в интерактивном аудите): Tier 0 (покрытие+git, бесплатно) → таргетный состязательный аудит ТОЛЬКО хотспотов диффа → стоп, когда хотспоты покрыты. НЕ доводить до whole-repo и НЕ перепроверять одно и то же ради траты бюджета.
КОНТЕКСТ ДНЯ (оба источника):
1) Дифф за сутки: git-диапазон ${range} — ЧТО менялось.
2) Транскрипты сессий дня: ${tdir}${tdir_note} СКИМ (не дамп) для понимания намерения — ловить spec-drift.
Сохрани спек docs/AUDIT-HOTSPOTS-<date>.md. САМОЙ ПЕРВОЙ строкой спека ОБЯЗАТЕЛЬНО напиши машинно-читаемый маркер ровно вида «FINDINGS: N» (N = число ПОДТВЕРЖДЁННЫХ находок, 0 если чисто) — по нему утренний бриф считает находки точно, а не угадывает по заголовкам. ЕСЛИ нашлось >0 находок — дополнительно сохрани docs/FIX-PROMPT-<date>.md (Шаг 4b скила): готовый к копипасту промпт для фикса по TDD, с РЕАЛЬНЫМИ pre-task observations (точные file:line, форма кода, фикстуры, раннер тестов), которые ты добыл при аудите. REPORT-ONLY: сам ничего не чинить и не коммитить. В конце: путь к спеку, путь к фикс-промпту, число находок, ~потрачено токенов."
  # промпт уходит в sh-обёртку таймаута через окружение (позиционные аргументы — для путей)
  NIGHTLY_PROMPT="$prompt"; export NIGHTLY_PROMPT

  # Аудит запускает Dynamic Workflow ФОНОМ, а CLI по умолчанию ждёт фоновые задачи лишь ~600 с,
  # после чего печатает «Background tasks still running after 600s; terminating», УБИВАЕТ их
  # и выходит с кодом 0. Снаружи это неотличимо от успешного прогона: rc=0, спеки нет.
  # Замерено в ночь 29.07.2026 — workflow на 12 хотспотов был прибит на 600-й секунде,
  # маркер сдвинулся, 40 файлов оказались «проаудированы» без единой проверки.
  # 0 = ждать сколько нужно. От вечного зависания защищает ВНЕШНИЙ run_with_timeout
  # ($TIMEOUT_SECS, по умолчанию 3 ч) — он убивает процесс и даёт rc>=128, который ниже
  # корректно трактуется как «маркер НЕ двигать».
  # JUSTIFIED-BY: у CLI есть ограничение ожидания фоновых задач по умолчанию. Исчезнет оно —
  #   переменная станет безвредным no-op, удалять не обязательно.
  export CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0
  # read-only аудит + запись спека → автономно, без интерактивных промптов.
  # Если аудит НЕ завершился — НЕ двигаем маркер, иначе сегодняшний диапазон считался бы
  # «проаудированным» и эти изменения не проверил бы никто (класс B/C: провал-как-успех +
  # тихая потеря дня). Обвязка отказоустойчивости:
  # - таймаут $TIMEOUT_SECS на попытку — против вечного зависания (rc=143 от TERM сторожа);
  # - ВРЕМЕННЫЙ сбой API (is_transient) → до 3 попыток с паузой $RETRY_SLEEP (retry с cap, класс D);
  # - пропажа логина ПОСРЕДИ ночи (is_auth_error) → без ретрая, громкий алерт «нужен /login».
  local arc attempt out_log timed_out=""
  out_log="$(mktemp)"
  for attempt in 1 2 3; do
    run_with_timeout "$TIMEOUT_SECS" /bin/sh -c 'cd "$1" && exec "$2" -p "$NIGHTLY_PROMPT" --permission-mode bypassPermissions' _ "$proj" "$CLAUDE_BIN" >"$out_log" 2>&1
    arc=$?
    tail -20 "$out_log"
    [ "$arc" -eq 0 ] && break
    if [ "$arc" -ge 128 ]; then
      timed_out=1
      break # убит сторожем по таймауту — ретраить не имеет смысла (следующая попытка = ещё $TIMEOUT_SECS)
    fi
    if is_auth_error "$out_log"; then
      alarm "Аудит $pname упал: пропал логин Claude Code. Открой терминал → claude → /login"
      AUTH_FAILED=1
      break
    fi
    if is_transient "$out_log" && [ "$attempt" -lt 3 ]; then
      echo "[$proj] временный сбой API (попытка $attempt/3) — повтор через $((RETRY_SLEEP/60)) мин"
      sleep "$RETRY_SLEEP"
      continue
    fi
    break # постоянная ошибка — ретрай не поможет
  done
  rm -f "$out_log"
  if [ "$arc" -ne 0 ]; then
    if [ -n "$timed_out" ]; then
      echo "[$proj] ⚠️ аудит убит по таймауту ${TIMEOUT_SECS}s (висел — вероятно, вечное ожидание фонового workflow); маркер НЕ двигаю"
      brief "- ⚠️ **$pname** — аудит УБИТ ПО ТАЙМАУТУ (${TIMEOUT_SECS}s, завис). Маркер НЕ сдвинут → изменения переаудируются. НЕ считать «чисто»!"
      alarm "Аудит $pname завис и убит по таймауту — см. утренний бриф"
    else
      echo "[$proj] ⚠️ claude вышел с кодом $arc — аудит НЕ завершён; маркер НЕ двигаю (range повторится)"
      brief "- ⚠️ **$pname** — аудит НЕ завершился (claude rc=$arc, после $attempt попыт.). Маркер НЕ сдвинут → изменения переаудируются следующим прогоном. НЕ считать «чисто»!"
      alarm "Аудит $pname НЕ завершился (rc=$arc) — см. утренний бриф"
    fi
    AUDIT_BLIND=1
    return
  fi
  # собрать строку брифа: что написал аудит (только файлы новее stamp = за этот прогон)
  local spec fp cnt
  spec="$(find "$proj/docs" -name 'AUDIT-HOTSPOTS-*.md' -newer "$stamp" 2>/dev/null | head -1)"
  fp="$(find "$proj/docs" -name 'FIX-PROMPT-*.md' -newer "$stamp" 2>/dev/null | head -1)"
  rm -f "$stamp"

  # ВТОРОЙ РУБЕЖ: rc=0 сам по себе НЕ доказывает, что аудит состоялся.
  # Живой случай 29.07.2026: CLI прибил фоновый workflow по своему внутреннему лимиту ожидания
  # и вышел с кодом 0 — маркер сдвинулся, спеки не появилось, 40 файлов молча выпали из проверки.
  # Отсутствие спеки — надёжный признак несостоявшегося аудита: чистый прогон ТОЖЕ пишет спеку,
  # просто с «FINDINGS: 0» (см. промпт выше — он это требует явно). Значит «спеки нет» никогда
  # не означает «чисто» и обязано трактоваться как сбой, а не как успех.
  if [ -z "$spec" ]; then
    echo "[$proj] ⚠️ claude вышел с кодом 0, но спека НЕ создана — аудит не состоялся; маркер НЕ двигаю"
    brief "- ⚠️ **$pname** — аудит НЕ состоялся: процесс завершился успешно, но спеки нет. Маркер НЕ сдвинут → изменения переаудируются. НЕ считать «чисто»!"
    alarm "Аудит $pname не создал спеку (rc=0) — см. утренний бриф"
    AUDIT_BLIND=1
    return
  fi

  mkdir -p "$(dirname "$marker")"             # .claude/ может ещё не быть — иначе маркер не запишется
  git -C "$proj" rev-parse HEAD > "$marker"   # сдвигаем маркер ТОЛЬКО когда спека реально написана

  # Сюда попадаем, только если спека есть — случай «спеки нет» перехвачен выше и НЕ доходит
  # до сдвига маркера. Отдельной ветки else здесь намеренно нет: раньше она печатала
  # «0 находок или сбой», то есть смешивала успех со сбоем в одной строке брифа.
  # Счётчик находок. СНАЧАЛА — машинно-читаемый маркер «FINDINGS: N» (его пишет аудит
  # первой строкой): точно, без угадывания. Если маркера нет (старый аудит) — fallback:
  # считаем ТОЛЬКО заголовки-находки вида «## P1 / N1 / H3…», а НЕ все подзаголовки «###»
  # (старый баг: «### percent branch» считались за находки → инструмент показывал «≈7» при 0).
  local approx=""
  cnt="$(grep -m1 -iE '^[[:space:]]*(<!--[[:space:]]*)?FINDINGS:[[:space:]]*[0-9]+' "$spec" 2>/dev/null | grep -oE '[0-9]+' | head -1)"
  if [ -z "$cnt" ]; then
    # маркера нет (старый аудит). Эвристика по заголовкам ненадёжна (форматы разнятся),
    # поэтому подстраховываемся НАДЁЖНЫМ сигналом: фикс-промпт создаётся ТОЛЬКО при >0
    # находок. Никогда не говорим «0/чисто», если фикс-промпт есть.
    local h; h="$(grep -cE '^##[[:space:]]+[A-Z][A-Z]?-?[0-9]' "$spec" 2>/dev/null)"; [ -z "$h" ] && h=0
    if [ -n "$fp" ]; then
      if [ "$h" -gt 0 ]; then cnt="$h"; approx="≈"; else cnt="≥1"; fi
    else
      cnt="$h"; [ "$h" -gt 0 ] && approx="≈"
    fi
  fi
  [ -z "$cnt" ] && { cnt='?'; approx=''; }
  brief ""
  brief "## $pname — находок: ${approx}${cnt}"
  brief "- спека: \`$spec\`"
  if [ -n "$fp" ]; then
    brief "- 👉 фикс-промпт (вставь в сессию Claude Code этого проекта): \`$fp\`"
  elif [ "$cnt" = "0" ]; then
    brief "- фикс-промпт не создан — находок нет, горячие точки чисты ✅"
  else
    brief "- ⚠️ фикс-промпт НЕ создан, хотя находок ${approx}${cnt} — глянь спеку (возможно, все LOW и чинить нечего, либо сбой записи)"
  fi

  # Уведомление о НАХОДКАХ, а не только о сбоях. Перекос был такой: падение аудита давало toast,
  # доживающий в Центре уведомлений до утра, а найденные баги — только строку в файле, который
  # никто не открывает. Самый ценный исход имел самую слабую доставку.
  # Чистая ночь (0 находок) НЕ уведомляет: иначе toast каждое утро превращается в шум и его
  # начинают смахивать не читая — ровно тем же способом, каким умирают слишком болтливые стражи.
  if [ "$cnt" != "0" ]; then
    alarm "$pname: находок ${approx}${cnt} — открой утренний бриф"
  fi

  echo "[$proj] готово, маркер обновлён."
}

# инициализируем утренний бриф (один раз на прогон)
mkdir -p "$(dirname "$BRIEF")" 2>/dev/null || true
: > "$BRIEF"
brief "# Утренний бриф аудита — $(date '+%Y-%m-%d %H:%M')"
brief ""
brief "Ночной аудит отработал (report-only — код НЕ менялся). По проектам с находками ниже —"
brief "путь к спеке и **готовому фикс-промпту**: открой Claude Code в папке проекта и вставь FIX-PROMPT."
brief ""

for p in "$@"; do run_one "$p"; done

brief ""
brief "_Раскидай промпты по сессиям проектов. Фиксы — по TDD; прод не пушить без проверки._"
if [ "${AUDIT_BLIND:-0}" -ne 0 ]; then
  brief ""
  brief "## ⚠️⚠️ ВНИМАНИЕ: аудит НЕ смог корректно отработать на одном или нескольких проектах (см. строки ⚠️ выше: «АУДИТ ОСЛЕП» — нет доступа к репо, либо «аудит НЕ завершился» — claude упал). Там «чисто» НЕ гарантировано."
  alarm "Ночной аудит завершился С ОШИБКАМИ — открой утренний бриф (см. \$MORNING_BRIEFING)"
  echo "Ночной аудит завершён С ОШИБКАМИ ДОСТУПА (AUDIT_BLIND=1). Бриф: $BRIEF"
  exit 3
fi
echo "Ночной аудит завершён. Утренний бриф: $BRIEF"
