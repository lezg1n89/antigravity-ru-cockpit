#!/usr/bin/env bash
#
# Windows-обёртка над nightly-review.sh — то же по смыслу, что guards/run-all-windows.sh
# для стражей: ставит окружение, без которого прогон молча деградирует, и зовёт штатный
# скрипт. Аргументы (пути проектов) прокидываются как есть.
#
# ЗАЧЕМ ОТДЕЛЬНЫЙ ФАЙЛ, а не всё внутри nightly-review.sh:
# здесь живут МАШИНОЗАВИСИМЫЕ вещи (каталог питона, файл лога), а сам nightly-review.sh
# остаётся портируемым и одинаковым на macOS и Windows. Переносимые мелочи —
# PYTHONIOENCODING и TMPDIR — выставляет уже сам скрипт, чтобы прямой запуск мимо обёртки
# не ломался тихо.
#
#   1) python3 — установщик Python для Windows кладёт только python.exe, а в PATH висит
#      заглушка Microsoft Store python3.exe (0 байт). Без явного каталога в начале PATH
#      Tier 0 не посчитает покрытие — и риск-карта аудита обеднеет молча.
#
#   2) Лог — Task Scheduler выбрасывает stdout/stderr задания в никуда. Утром разбираться
#      было бы не по чему, поэтому при неинтерактивном запуске всё уходит в файл.
#      Ручной запуск остаётся ровно таким же интерактивным, как был.
#
# JUSTIFIED-BY: Windows + Git Bash + нативный (не MSYS) Python. На macOS/Linux обёртка не
#   нужна — там nightly-review.sh вызывается напрямую (launchd/cron).
#
# Запуск вручную:  bash nightly-review-windows.sh /c/путь/к/проекту [ещё ...]
# Планировщик:     win/install-schedule.ps1 (регистрирует задание на эту обёртку)
set -u

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

PYTHON_DIR="${NIGHTLY_PYTHON_DIR:-$HOME/AppData/Local/Programs/Python/Python313}"
[ -x "$PYTHON_DIR/python3.exe" ] && PATH="$PYTHON_DIR:$PATH"
export PATH

# Путь можно задавать и в MSYS-форме, и в windows-форме с обратными слэшами: перенаправление
# bash под MSYS резолвит и то и другое (проверено тестом в tests/test-nightly-runner.sh),
# конвертировать вручную не нужно.
LOG="${NIGHTLY_LOG:-$HOME/nightly-review.log}"
# Логируем, когда это ЯВНО запрошено (NIGHTLY_LOG задан — так делает задание планировщика),
# либо когда вывод заведомо некуда девать. Опираться ТОЛЬКО на `! -t 1` нельзя: запуск со
# скрытой консолью (а Планировщик даёт именно такую) оставляет stdout терминалом, предикат
# ложно говорит «интерактивно», и ночной вывод пропадает целиком. Проверено живьём через
# Start-Process -WindowStyle Hidden: лог не создавался.
if [ -n "${NIGHTLY_LOG:-}" ] || [ ! -t 1 ]; then
  mkdir -p "$(dirname "$LOG")" 2>/dev/null || true
  exec >>"$LOG" 2>&1
  echo "════ $(date '+%Y-%m-%d %H:%M:%S') старт nightly-review: $* ════"
fi

# Громкий фейл вместо тихой деградации: без рабочего python3 покрытие в Tier 0 не посчитается,
# аудит не упадёт, а просто увидит меньше рисков — и это утонет в логе без предупреждения.
if ! python3 --version >/dev/null 2>&1; then
  echo "⚠️  nightly: рабочий python3 не найден ($PYTHON_DIR) — Tier 0 посчитает покрытие не для всех проектов." >&2
fi

exec bash "$DIR/nightly-review.sh" "$@"
