#!/usr/bin/env bash
# Тесты хелперов отказоустойчивости nightly-review.sh.
# Проверяют КОНКРЕТНОЕ поведение на живых формулировках ошибок из инцидентов
# (Not logged in ×3 ночи; 529/socket/refused 12-13.06; вечное зависание фонового workflow).
# Запуск: bash test-nightly-runner.sh  (exit 0 = OK, exit 1 = FAIL)
set -u
TOOLS="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$TOOLS/nightly-review.sh"
pass=0; fail=0
t() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then echo "✅ PASS  $name"; pass=$((pass+1)); else echo "❌ FAIL  $name"; fail=$((fail+1)); fi; }
not() { ! "$@"; }
bad() { local name="$1"; shift; echo "❌ FAIL  $name — $*"; fail=$((fail+1)); }
is_num() { case "${1:-}" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac; }
# строго ASCII: PowerShell 5.1 читает .ps1 без BOM в системной ANSI (здесь cp1251), поэтому
# любой не-ASCII байт в хелпере ломает ПАРСЕР ещё до запуска — тихо и в 3 часа ночи.
ascii_only() { [ "$(LC_ALL=C tr -d '\000-\177' < "$1" | wc -c | tr -d ' ')" = "0" ]; }

# source в режиме «только функции» — побочные действия (caffeinate, бриф, прогон) не стартуют
export NIGHTLY_SOURCE_ONLY=1
source "$SCRIPT"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
printf 'Not logged in · Please run /login\n' > "$tmp/auth1"
printf 'Invalid API key\n' > "$tmp/auth2"
printf 'API Error: 529 Overloaded\n' > "$tmp/t529"
printf 'socket connection closed unexpectedly\n' > "$tmp/tsock"
printf 'API Error: Unable to connect (ConnectionRefused)\n' > "$tmp/tconn"
printf 'Request timed out\n' > "$tmp/ttime"
printf 'FINDINGS: 3\nаудит отработал, спека сохранена\n' > "$tmp/clean"

# --- детект auth-ошибок (не ретраятся, нужен /login)
t "auth: ловит «Not logged in · Please run /login»" is_auth_error "$tmp/auth1"
t "auth: ловит «Invalid API key»" is_auth_error "$tmp/auth2"
t "auth: НЕ путает 529 с логином" not is_auth_error "$tmp/t529"
t "auth: чистый вывод — не auth-ошибка" not is_auth_error "$tmp/clean"

# --- детект временных сбоев (ретраятся с cap)
t "transient: 529 Overloaded" is_transient "$tmp/t529"
t "transient: socket connection closed" is_transient "$tmp/tsock"
t "transient: ConnectionRefused" is_transient "$tmp/tconn"
t "transient: Request timed out" is_transient "$tmp/ttime"
t "transient: «Not logged in» — НЕ временный (ретрай бессмыслен)" not is_transient "$tmp/auth1"
t "transient: чистый вывод — не сбой" not is_transient "$tmp/clean"

# --- run_with_timeout: успевает — rc 0; висит — убит, rc>=128, ждём не дольше лимита
t "timeout: быстрая команда проходит (rc=0)" run_with_timeout 10 true

start=$(date +%s)
run_with_timeout 2 sleep 60; rc=$?
elapsed=$(( $(date +%s) - start ))
t "timeout: зависшая команда убита (rc=$rc >= 128)" [ "$rc" -ge 128 ]
t "timeout: убита ЗА ~лимит, не ждали 60с (elapsed=${elapsed}s < 10)" [ "$elapsed" -lt 10 ]

# --- source-only гейт: пара тестов, а не один.
# Регрессия: фатальная проверка «claude CLI не найден» стояла ВЫШЕ гейта, поэтому source
# падал с exit 1 ещё до объявления функций — весь этот файл был красным на любой машине,
# где claude не в PATH. Второй тест — граница: без гейта отсутствие CLI обязано остаться
# ФАТАЛЬНЫМ. Без него первый тест зеленел бы и от простого удаления проверки.
minpath="/usr/bin:/bin"
if PATH="$minpath" command -v claude >/dev/null 2>&1; then
  bad "предусловие source-only тестов" "claude нашёлся в минимальном PATH — проверка была бы вакуумной"
else
  norc=0
  PATH="$minpath" HOME="$tmp/nohome" NIGHTLY_WIN_CLI_ROOTS="$tmp/no-cli" NIGHTLY_SOURCE_ONLY=1 \
    bash "$SCRIPT" >/dev/null 2>&1 || norc=$?
  t "source-only: без claude CLI гейт отдаёт rc=0 (иначе хелперы нечем тестировать)" [ "$norc" -eq 0 ]

  fatalrc=0
  # NIGHTLY_SOURCE_ONLY экспортирован выше на весь файл — здесь его надо СНЯТЬ, иначе
  # проверяли бы тот же гейт второй раз и получили вечно зелёную тавтологию.
  PATH="$minpath" HOME="$tmp/nohome" NIGHTLY_WIN_CLI_ROOTS="$tmp/no-cli" NIGHTLY_SOURCE_ONLY= \
    bash "$SCRIPT" "$tmp/nonexistent-project" >/dev/null 2>&1 || fatalrc=$?
  t "граница: БЕЗ гейта отсутствие CLI по-прежнему фатально (rc=$fatalrc = 1)" [ "$fatalrc" -eq 1 ]
fi

# --- _mtime: время файла числом, а не текстом.
# Живой отказ: `stat -f %m` под Git Bash — это GNU --file-system; он печатал блок про ФС,
# строка уходила в sort -rn, и guard «активная сессия <90 мин» тихо переставал работать.
# Эталон берём из НЕЗАВИСИМОГО источника (date +%s), а не из второго вызова _mtime.
touch "$tmp/mtimeprobe"
now="$(date +%s)"; mt="$(_mtime "$tmp/mtimeprobe")"
t "_mtime: возвращает ЧИСЛО, а не текст про файловую систему" is_num "$mt"
if is_num "$mt"; then
  t "_mtime: сходится с date +%s (|$mt-$now| <= 5с)" [ "$(( mt > now ? mt - now : now - mt ))" -le 5 ]
else
  bad "_mtime: сходится с date +%s" "получено «$mt» — не число, сравнивать нечего"
fi

# --- _slug: имя каталога транскриптов.
# Эталон посчитан РУКАМИ по правилу «' ', '/', '\', ':', '.' → '-'», а не повторением формулы.
if [ "$NIGHTLY_OS" = windows ]; then
  # /c/Temp/my proj.v2 → windows-форма C:\Temp\my proj.v2 → C--Temp-my-proj-v2
  t "_slug: MSYS-путь считается через windows-форму (C--Temp-my-proj-v2)" \
    [ "$(_slug '/c/Temp/my proj.v2')" = "C--Temp-my-proj-v2" ]
  t "_slug: windows-путь на входе даёт тот же slug (идемпотентность формы)" \
    [ "$(_slug 'C:\Temp\my proj.v2')" = "C--Temp-my-proj-v2" ]
else
  t "_slug: unix-путь (-Users-a-my-proj-v2)" \
    [ "$(_slug '/Users/a/my proj.v2')" = "-Users-a-my-proj-v2" ]
fi
# Перекрёстная сверка с РЕАЛЬНЫМ каталогом, который создал сам Claude Code, — независимее
# любой нашей формулы: ошибись _slug, и каталога просто не окажется.
if [ -d "$HOME/.claude/projects" ] && [ -n "$(ls -A "$HOME/.claude/projects" 2>/dev/null)" ]; then
  t "_slug: совпадает с реальным каталогом транскриптов ~/.claude" \
    [ -d "$HOME/.claude/projects/$(_slug "$HOME/.claude")" ]
else
  bad "_slug: сверка с реальным каталогом транскриптов" "~/.claude/projects пуст — проверить не на чем"
fi

# --- _latest_win_cli: путь к claude.exe в каталоге с НОМЕРОМ ВЕРСИИ (версия меняется при
# каждом обновлении приложения, хардкод протух бы на первом же апдейте).
cli="$tmp/cli"
mkdir -p "$cli/2.1.99" "$cli/2.1.219" "$cli/3.0.0-broken"
touch "$cli/2.1.99/claude.exe" "$cli/2.1.219/claude.exe"; chmod +x "$cli/2.1.99/claude.exe" "$cli/2.1.219/claude.exe"
t "_latest_win_cli: 2.1.219 новее 2.1.99 (версионная сортировка, не лексикографическая)" \
  [ "$(_latest_win_cli "$cli")" = "$cli/2.1.219/claude.exe" ]
mkdir -p "$cli/9.9.9"   # каталог новейшей версии есть, а бинаря в нём нет (недокачан)
t "_latest_win_cli: недокачанная новейшая версия пропускается, а не роняет поиск" \
  [ "$(_latest_win_cli "$cli")" = "$cli/2.1.219/claude.exe" ]
t "_latest_win_cli: пустой/несуществующий корень — честный ненулевой код" \
  not _latest_win_cli "$tmp/no-such-root"

# --- Windows-специфика: сторож таймаута и .ps1-хелперы
if [ "$NIGHTLY_OS" = windows ]; then
  # Главное, что могло молча отвалиться: kill -TERM из MSYS до НАТИВНОГО windows-процесса.
  # Тест выше гоняет MSYS-овый sleep; зависает же в бою claude.exe — нативный.
  if command -v powershell >/dev/null 2>&1; then
    start=$(date +%s)
    run_with_timeout 3 powershell -NoProfile -Command "Start-Sleep -Seconds 60"; nrc=$?
    nelapsed=$(( $(date +%s) - start ))
    t "timeout: НАТИВНЫЙ windows-процесс тоже убит (rc=$nrc >= 128)" [ "$nrc" -ge 128 ]
    t "timeout: нативный убит за ~лимит (elapsed=${nelapsed}s < 20)" [ "$nelapsed" -lt 20 ]
  else
    bad "timeout на нативном процессе" "powershell недоступен — сторож не проверен"
  fi

  for ps1 in toast.ps1 keep-awake.ps1 install-schedule.ps1; do
    f="$TOOLS/win/$ps1"
    t "win/$ps1: файл на месте" [ -f "$f" ]
    [ -f "$f" ] || continue
    t "win/$ps1: строго ASCII (иначе cp1251 ломает парсер PowerShell 5.1)" ascii_only "$f"
    if command -v powershell >/dev/null 2>&1; then
      # Парсим ровно так, как это сделает PowerShell при запуске: битая кодировка или
      # синтаксис всплывут ЗДЕСЬ, а не ночью в момент алерта.
      t "win/$ps1: парсится PowerShell без ошибок" \
        powershell -NoProfile -ExecutionPolicy Bypass -Command \
          "\$e=\$null; [void][System.Management.Automation.Language.Parser]::ParseFile('$(cygpath -w "$f")',[ref]\$null,[ref]\$e); if(\$e.Count -gt 0){ \$e | Out-String | Write-Output; exit 1 }"
    fi
  done

  # --- TMPDIR: интерактивный Git Bash отдаёт MSYS-форму /tmp, и нативный питон читает её
  # буквально (C:\tmp\… — не существует). Проверяем не «похоже на windows-путь», а что
  # сконвертированный путь указывает на ТОТ ЖЕ каталог: кладём файл через MSYS-форму и
  # ищем его через полученную — round-trip, который не позеленеет на неверной конверсии.
  touch /tmp/nightly-tmpdir-probe.$$
  conv="$(TMPDIR=/tmp NIGHTLY_SOURCE_ONLY=1 bash -c 'source "$1" >/dev/null 2>&1; printf "%s" "${TMPDIR:-}"' _ "$SCRIPT")"
  t "TMPDIR: MSYS-форма /tmp нормализована в windows-форму (получено «$conv»)" \
    [ -n "$(printf '%s' "$conv" | sed -n 's#^[A-Za-z]:/.*#ok#p')" ]
  t "TMPDIR: сконвертированный путь ведёт в ТОТ ЖЕ каталог, что и /tmp" \
    [ -f "$conv/nightly-tmpdir-probe.$$" ]
  rm -f "/tmp/nightly-tmpdir-probe.$$"
  t "TMPDIR: уже windows-форму не трогаем" \
    [ "$(TMPDIR='C:/Windows/Temp' NIGHTLY_SOURCE_ONLY=1 bash -c 'source "$1" >/dev/null 2>&1; printf "%s" "$TMPDIR"' _ "$SCRIPT")" = "C:/Windows/Temp" ]

  # --- Обёртка: лог обязан появиться в ОБЕИХ формах пути.
  # Настоящий отказ был не в форме пути, а в предикате «писать ли лог»: под скрытой консолью
  # (её даёт Планировщик) `! -t 1` ложно говорит «интерактивно», и ночной вывод пропадал
  # целиком. Тесты фиксируют ПОВЕДЕНИЕ — лог есть и непуст, — а не способ его достижения.
  # Заглушка claude нужна только чтобы пройти фатальную проверку наличия CLI; сам аудит не
  # вызывается — целевой каталог намеренно не git-репо.
  mkdir -p "$tmp/stub" "$tmp/not-a-repo" "$tmp/logs"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$tmp/stub/claude"; chmod +x "$tmp/stub/claude"
  for form in win msys; do
    rm -f "$tmp/logs/$form.log"
    if [ "$form" = win ]; then lg="$(cygpath -w "$tmp/logs/$form.log")"; else lg="$tmp/logs/$form.log"; fi
    PATH="$tmp/stub:$PATH" NIGHTLY_LOG="$lg" MORNING_BRIEFING="$tmp/logs/brief.md" \
      bash "$TOOLS/nightly-review-windows.sh" "$tmp/not-a-repo" >/dev/null 2>&1
    t "обёртка: NIGHTLY_LOG в форме «$form» — лог реально записан" [ -s "$tmp/logs/$form.log" ]
  done
  # Содержимое, а не только факт файла: пустой лог тоже был бы «создан».
  t "обёртка: в логе есть строка старта, а не пустышка" \
    grep -q 'старт nightly-review' "$tmp/logs/msys.log"
  t "обёртка: мусорных файлов с '\\' в имени не появилось" \
    [ -z "$(ls -1 "$tmp/logs" | grep -F '\')" ]

  # Канал алерта: кириллица должна дойти до toast'а целой. Проверяем round-trip base64,
  # которым скрипт обходит cp1251, — без показа уведомления на каждый прогон тестов.
  probe='Аудит НЕ стартовал: нужен /login'
  t "alarm: base64 round-trip не портит кириллицу (обход cp1251 в аргументах)" \
    [ "$(printf '%s' "$probe" | base64 -w0 | base64 -d)" = "$probe" ]
fi

# --- маркер последнего аудита сдвигается ТОЛЬКО при доказанном результате.
# Инцидент 29.07.2026: CLI прибил фоновый workflow по своему лимиту ожидания и вышел с кодом 0.
# Спеки не появилось, но маркер сдвинулся — 40 файлов молча выпали из проверки (класс B).
# rc=0 сам по себе НЕ доказательство. Доказательство — записанная спека: чистый прогон тоже её
# пишет, просто с «FINDINGS: 0» (промпт требует этого явно). Значит «спеки нет» никогда не
# означает «чисто».
#
# Оба направления — на ОДНОМ стенде, меняется только поведение заглушки. Три грабли стенда,
# каждая давала ложный зелёный, все замерены:
#   1) NIGHTLY_SOURCE_ONLY экспортирован на весь файл (стр. 19) — раннер вышел бы сразу,
#      маркер не двигался бы «сам собой», и проверка зеленела бы, ничего не запустив;
#   2) каталог заглушки в PATH обязан быть в POSIX-форме: разделитель PATH — двоеточие,
#      поэтому «C:/…» разбирается как ДВА элемента и заглушка в PATH не попадает вовсе —
#      command -v тихо находит боевой CLI;
#   3) NIGHTLY_WIN_CLI_ROOTS нужно увести в никуда: на Windows раннер ищет CLI в каталогах
#      приложения РАНЬШЕ, чем в PATH.
mk_repo() {   # $1=каталог; печатает исходный (старый) коммит
  local r="$1" old
  mkdir -p "$r/docs" "$r/.claude"
  git -C "$r" init -q 2>/dev/null
  git -C "$r" config user.email t@t; git -C "$r" config user.name t
  printf 'v1\n' > "$r/code.py"; git -C "$r" add -A >/dev/null 2>&1
  git -C "$r" commit -qm base >/dev/null 2>&1
  old="$(git -C "$r" rev-parse HEAD)"
  printf 'v2\n' > "$r/code.py"; git -C "$r" add -A >/dev/null 2>&1
  git -C "$r" commit -qm change >/dev/null 2>&1
  printf '%s\n' "$old" > "$r/.claude/.last-audit"
  printf '%s' "$old"
}
run_night() {   # $1=репо $2=каталог заглушки $3=рабочий каталог прогона
  local sp; sp="$(cygpath -u "$2" 2>/dev/null || printf '%s' "$2")"
  PATH="$sp:$PATH" HOME="$3/home" NIGHTLY_LOG="$3/n.log" MORNING_BRIEFING="$3/brief.md" \
    NIGHTLY_WIN_CLI_ROOTS="$3/no-cli" NIGHTLY_TIMEOUT=60 NIGHTLY_SOURCE_ONLY= \
    bash "$SCRIPT" "$1" >/dev/null 2>&1
}

mkdir -p "$tmp/mkA/stub" "$tmp/mkA/out/home" "$tmp/mkB/stub" "$tmp/mkB/out/home"

# Заглушка A — оборванный workflow: код 0, спеки нет. «OK» обязательно: раннер сперва гоняет
# preflight живости CLI, и молчащая заглушка завалила бы прогон до проверяемой логики.
printf '#!/usr/bin/env bash\necho OK\nexit 0\n' > "$tmp/mkA/stub/claude"
chmod +x "$tmp/mkA/stub/claude"
repoA="$tmp/mkA/repo"; oldA="$(mk_repo "$repoA")"
run_night "$repoA" "$tmp/mkA/stub" "$tmp/mkA/out"

t "маркер: rc=0 без спеки — маркер НЕ сдвинут (провал не выдан за успех)" \
  [ "$(cat "$repoA/.claude/.last-audit")" = "$oldA" ]
# Анти-ложный-зелёный: «маркер не сдвинут» верно и тогда, когда скрипт вообще не запускался
# (гейт NIGHTLY_SOURCE_ONLY). Независимый признак реального прогона — шапка утреннего брифа:
# её пишет инициализация, до которой гейт не пускает. Строку «старт nightly-review» здесь брать
# нельзя — её печатает ОБЁРТКА nightly-review-windows.sh, а тест зовёт сам раннер.
t "маркер: прогон реально состоялся, а не вышел по гейту (бриф инициализирован)" \
  grep -q 'Утренний бриф аудита' "$tmp/mkA/out/brief.md"
t "маркер: в бриф попало предупреждение, а не «чисто»" \
  grep -q 'НЕ состоялся' "$tmp/mkA/out/brief.md"

# Заглушка B — законный успех: тот же код 0, но спека записана. Пишет её только при наличии
# docs/ в текущем каталоге: так вызов аудита (раннер делает cd в репо) отличается от preflight.
cat > "$tmp/mkB/stub/claude" <<'STUB'
#!/usr/bin/env bash
echo OK
[ -d "$PWD/docs" ] && printf 'FINDINGS: 0\nchisto\n' > "$PWD/docs/AUDIT-HOTSPOTS-test.md"
exit 0
STUB
chmod +x "$tmp/mkB/stub/claude"
repoB="$tmp/mkB/repo"; oldB="$(mk_repo "$repoB")"
run_night "$repoB" "$tmp/mkB/stub" "$tmp/mkB/out"

t "маркер: rc=0 СО спекой — маркер сдвинут на HEAD (успех не съеден защитой)" \
  [ "$(cat "$repoB/.claude/.last-audit")" = "$(git -C "$repoB" rev-parse HEAD)" ]
t "маркер: он действительно изменился относительно исходного" \
  [ "$(cat "$repoB/.claude/.last-audit")" != "$oldB" ]

echo "──────────────"
echo "Итог: $pass прошло, $fail упало"
[ "$fail" -eq 0 ]
