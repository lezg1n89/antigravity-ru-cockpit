# Русский Командный Пульт и Русификатор Antigravity (`antigravity-ru-cockpit`)

Двухконтурное решение для полной русификации и прозрачного контроля работы Antigravity 2.0 на Windows 11 (требования `F-01`..`F-28`).

## Из чего состоит проект

1. **`plugin/` (Контур 1, официальный плагин `antigravity-ru-cockpit`):**
   - Однофайловое приложение `MCP App` и родная боковая служба `Sidecar` по дизайн-системе Варианта А («Инженерная Bento-сетка», `DESIGN.md`).
   - Живой расчёт свободного контекста из рабочего потолка `512 000` токенов (`512k` до серверного автосжатия), счётчик сжатий памяти сессии, «Рентген памяти» на 4 категории, родные квоты `5 часов` / `7 дней` с точным временем сброса, расход реальных новых и кэшированных токенов в 3 разрезах, радар субагентов и участников Роя, переключатель 5 режимов беседы, список плагинов, бесшовный авто-хэндофф на `80%` (`~410k` из `512k`), «Книга Эстафет проекта» и три активных защитных перехватчика в `hooks.json`.
   - Устанавливается копированием содержимого `plugin/` в `C:\Users\<Имя>\.gemini\config\plugins\antigravity-ru-cockpit\` и никогда не сбрасывается при обновлениях Antigravity.

2. **`shell-russifier/` (Контур 2, независимый русификатор оболочки окна):**
   - Безопасный патчер `Install-Russifier.ps1` + `patcher.mjs` с проверкой контрольной суммы `SHA-256`, резервной копией `app.asar.orig.<версия>.bak` и полным откатом за 3 секунды (`-Restore`).
   - Гибридный локальный словарь `dictionary/ru-RU.json` (`4 466` строк из открытых словарей без единого внешнего сетевого вызова + термины Пульта), мгновенный переключатель `RU | EN` и компактная русская строка состояния над полем ввода чата (`chat-bar.js`).

3. **`docs/ft/` и `docs/tz/`:**
   - Разделённые функциональные требования человеческим языком для владельца (`docs/ft/00..06`) и инженерное техническое задание (`docs/tz/00..06`), связанные сквозной матрицей `docs/traceability.md`.

4. **`tests/`:**
   - Полный набор из 7 тестовых пакетов (`55` автотестов на встроенном `node --test`).

## Быстрая проверка автотестов

В PowerShell:

```powershell
Set-Location "$env:USERPROFILE\.gemini\antigravity\scratch\antigravity-ru-cockpit"
node --test tests/skills-cleanliness.test.mjs tests/t02-core-telemetry-and-mcp.test.mjs tests/t03-quotas-tokens-plugins.test.mjs tests/t04-subagents-radar.test.mjs tests/t05-modes-and-guards.test.mjs tests/t06-auto-handoff-and-relay.test.mjs tests/t07-shell-russifier.test.mjs
```

## Установка Русификатора оболочки и защитных разрешений (Контур 2)

Закройте окно Antigravity на 3 секунды и выполните в PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.gemini\antigravity\scratch\antigravity-ru-cockpit\shell-russifier\Install-Russifier.ps1"
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.gemini\antigravity\scratch\antigravity-ru-cockpit\shell-russifier\Apply-SafePermissions.ps1"
```

Для мгновенного возврата заводского английского архива выполните в PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\.gemini\antigravity\scratch\antigravity-ru-cockpit\shell-russifier\Install-Russifier.ps1" -Restore
```

> **Памятка по обновлениям и диагностике:**
> 1. Каждое обновление клиента Antigravity перезаписывает системный файл `app.asar` чистой заводской версией (официальный плагин Пульта в `~/.gemini/config/plugins/` при этом не затрагивается). После обновления программы просто запустите `Install-Russifier.ps1` повторно при закрытом окне.
> 2. Если вы заметили необычный сбой интерфейса окна и собираетесь отправить обращение в поддержку Google, обязательно сначала откатите `app.asar` до заводского состояния командой `Install-Russifier.ps1 -Restore` и перепроверьте поведение на чистом клиенте.
