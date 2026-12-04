# Antigravity 2.0: Русский Командный Пульт, русификатор и готовое окружение

Полный модульный набор для комфортной работы в **Google Antigravity 2.0** на русском языке (Windows 11). Можно поставить **всю сборку целиком одной командой** либо **забрать любой модуль отдельно** (только Пульт, только русификатор окна, только правила `AGENTS.md` или отдельные навыки).

> Готовый портативный архив со всеми зависимостями доступен во вкладке **[Releases](https://github.com/lezg1n89/antigravity-ru-cockpit/releases)**.

---

## Что внутри репозитория

| Папка | Что делает | Можно взять отдельно |
| :--- | :--- | :--- |
| `cockpit/plugin/` | **Русский Командный Пульт («Пульт Сессии»)**: боковая панель MCP App + Sidecar с контролем памяти, лимитов, плана работ, субагентов, процессов и тумблером плагинов за `0` токенов | Да (`-OnlyCockpit`) |
| `cockpit/shell-russifier/` | **Русификатор окна Antigravity 2.0 и Доски Роя (`swarm_board`)**: словарь на `4 680+` фраз + `85` шаблонов, переключатель `RU \| EN` в левой шапке у поиска (с синхронизацией Доски Роя), строка показателей над чатом, автооткрытие Пульта, безопасный бэкап и побайтовый откат `app.asar` | Да (`-OnlyRussifier`) |
| `plugins/core-boosters/` | Главные правила `rules/AGENTS.md` (трёхступенчатая схема экономии квоты `Carbon Medium / Neon High / Hydrogen High` и защита от `Model: "pro"`), `humanizer-ru`, `ui-ux-pro-max`, `unlazy`, `context-save` и `context-restore` под Windows 11 | Да (`-OnlyPlugins -PluginNames core-boosters`) |
| `plugins/project-harness/` | Стартовая инженерная обвязка репозиториев (`bootstrap-project` + 3 ленивых правила с `trigger: glob` — `0` фоновых токенов вне задач с кодом) | Да (`-OnlyPlugins -PluginNames project-harness`) |
| `plugins/product-architect/` | 15 навыков продуктового проектирования: `office-hours`, `plan-ceo-review`, `prd-development`, `autoplan`, `strategy-red-team`, `design-consultation`, `design-shotgun` и др. | Да |
| `plugins/matt-pocock/` | Инженерный цикл по тикетам: `grill-me`, `to-spec`, `to-tickets`, `implement`, `tdd`, `code-review`, `diagnosing-bugs` | Да |
| `plugins/superpowers/` | Повседневная разработка, отладка и верификация: `systematic-debugging`, `test-driven-development`, `subagent-driven-development`, `verification-before-completion` | Да |
| `plugins/research-and-office/` | Исследования, схемы и офисные документы: `deep-research`, `archify`, `ppt-master`, `pptx`, `docx`, `xlsx`, `pdf` | Да |
| `plugins/context7/` | Свежая документация библиотек и фреймворков через MCP | Да |
| `skills/` | Независимые навыки для `~/.agents/skills`: `graphify`, `code-audit`, `git-scrap`, `design-options`, `image-prompt`, `career`, `copywriting`, `marketing-psychology`, `offers`, `product-marketing`, `sales-enablement`, `handoff` | Да (`-OnlySkills`) |
| `config/config.example.json` | Эталон настроек разрешений и моделей Оркестратора (`Carbon Medium` + исполнитель `Neon High`) | Да |

---

## Возможности «Пульта Сессии» (`cockpit/plugin/`)

* **Память сессии из `512k` и Рентген контекста:** точный остаток памяти, предупреждение настраиваемого порога (по умолчанию `70%`), история сжатий и раскладка по 4 долям (Правила, Владелец, ИИ, Файлы и команды).
* **Лимиты Antigravity (`5ч` и `7д`):** живые полоски оставшейся квоты отдельно для семейств `Gemini` и `Claude/GPT` с точным временем сброса.
* **Затраты токенов (новые + кэш):** за текущую сессию (включая всех субагентов), за 5 часов и за 7 дней.
* **План работ (`update_steps`):** сворачиваемый пошаговый чек-лист прямо в Пульте с полосой прогресса, пульсирующим активным этапом и строкой текущего фокуса.
* **Субагенты и Рой:** сворачиваемый список с точными фазами (`работает`, `думает` с живым таймером, `ждёт Рой`, `ждёт вас`, `готов`, `сбой`), быстрым переходом на доску Роя и чистым русским отчётом.
* **Процессы и фоновые задачи (Уровень 3):** отслеживание фоновых команд с предупреждением о зависании (`> 2 мин`), просмотром логов до 32 КБ, локальных серверов `localhost:PORT` и скрытых копий Word/Excel/PowerPoint с защитой открытых окон.
* **Реальный тумблер плагинов в сессии и учёт навыков:** включение и выключение любого плагина строго в текущей беседе (реальная блокировка чтения `SKILL.md` и вызовов MCP через `hooks.json`), честные пометки (`правила в шапке`, `MCP в памяти`), поднятие использованных плагинов наверх списка и подробная карточка `Инфо` по каждому навыку.
* **5 рабочих режимов и Сторожа:** переключение режимов (`Авто`, `1. Продукт 10★`, `2. Тикеты`, `3. Кодинг`, `4. Чат / Доки`), предохранитель слива квоты, сторож моделей и сторож брошенного плана.
* **Автоэстафета (хэндофф):** сборка контекста в 1 клик с автозапуском новой сессии в том же проекте.

---

## Быстрая установка на Windows 11

### Что должно стоять заранее
1. Установленный **Antigravity 2.0** (запустите один раз и войдите в аккаунт).
2. **Node.js 20+** и **Git for Windows**.

### Вариант 1. Поставить всю сборку целиком (PowerShell)

Закройте окно Antigravity и выполните в **PowerShell**:

```powershell
git clone https://github.com/lezg1n89/antigravity-ru-cockpit.git "$env:TEMP\antigravity-ru-cockpit"
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force
& "$env:TEMP\antigravity-ru-cockpit\Setup.ps1" -ApplyRussifier
```

### Вариант 2. Поставить только нужный модуль

Только Русский Командный Пульт (без русификатора окна и других плагинов):
```powershell
& "$env:TEMP\antigravity-ru-cockpit\Setup.ps1" -OnlyCockpit
```

Только русификатор окна Antigravity (`RU | EN` + строка над чатом):
```powershell
& "$env:TEMP\antigravity-ru-cockpit\Setup.ps1" -OnlyRussifier
```

Только выбранные плагины (например, `core-boosters` и `research-and-office`):
```powershell
& "$env:TEMP\antigravity-ru-cockpit\Setup.ps1" -OnlyPlugins -PluginNames core-boosters,research-and-office
```

Только независимые навыки в `~/.agents/skills`:
```powershell
& "$env:TEMP\antigravity-ru-cockpit\Setup.ps1" -OnlySkills
```

### Откат русификатора окна к заводскому состоянию

```powershell
& "$env:USERPROFILE\.gemini\antigravity\scratch\antigravity-ru-cockpit\shell-russifier\Install-Russifier.ps1" -Restore
```

---

## Автотесты и разработка

Репозиторий покрыт `85` автотестами (`cockpit/tests/`):

```powershell
cd cockpit/plugin; npm install; cd ../shell-russifier; npm install; cd ..
node --test tests/*.test.mjs
```

## Лицензия и благодарности

Авторский код «Русского Командного Пульта», русификатора оболочки `shell-russifier/`, правил `core-boosters` и установщика распространяется под лицензией **MIT** (`LICENSE`). Сторонние открытые навыки и плагины в `plugins/` и `skills/` сохраняют авторство и лицензии своих оригинальных авторов.
