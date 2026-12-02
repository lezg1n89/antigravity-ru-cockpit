---
name: bootstrap-project
description: Use when starting OR retrofitting a project/repo with the agentic-engineering harness — lean AGENTS.md, a .gitignore block that hides agent tooling from prod, a codebase-map skill stub, and a spec→code→test traceability skeleton. Triggers include "bootstrap project", "set up a new project", "set up the harness", "scaffold a new repo", "init project", "настрой новый проект", "поставь обвязку", "обвязка проекта".
user-invocable: true
---

# Bootstrap нового проекта (agentic-engineering harness)

Ставит в новый репозиторий per-project обвязку по правилам пользователя. Глобальные
правила (язык, выбор моделей субагентов, bash-дисциплина, communication, политика
spec→code→test) уже в `~/.Codex/AGENTS.md` и `~/.Codex/rules/*.md`; типы DoD-подтверждений — в
`~/.Codex/docs/traceability-dod.md`. Здесь НЕ дублируются. Скил `handoff`
тоже глобальный — копировать в проект НЕ нужно.

## Когда запускать (ответ для пользователя)

Как можно **раньше** — сразу после `git init` нового репо, **ДО или в самом начале
brainstorm**. Тогда verify-дисциплина и «чистый прод» работают с первого коммита, а
спека сразу пишется с прицелом на traceability.

Технически **безопасно запускать в любой момент**: скил создаёт только недостающие файлы
и дописывает `.gitignore` (существующее не перетирает). Но раньше = лучше.

Порядок в новом проекте:
`git init` → **bootstrap-project** → `brainstorm` (присваивать фичам ID F-01…) →
`writing-plans` (заполнять traceability-матрицу) → `subagent-driven-development`.

## Шаг 1 — три коротких вопроса (через AskUserQuestion, помечать recommended + почему)

1. **Стек/язык** (напр. Python+FastAPI / Node+React) — для шапки карты кода.
2. **Есть ли деплой на сервер/VM с операционными скриптами?**
   - Если ДА — эти скрипты НЕЛЬЗЯ прятать в `.gitignore`: прод/VM тянет их через `git pull`.
     Держи их в tracked-папке (`scripts/...`) ЛИБО, если они в `.Codex/skills/<ops>/`, добавь
     пошаговое `!`-исключение (см. комментарий в `gitignore-block.txt`). ВАЖНО: база должна быть
     `.Codex/*` со звёздочкой, иначе исключение молча не сработает (исключённую папку не вернуть).
3. **Есть ли фронтенд?** — влияет на traceability: визуальные фичи проверяются скриншотом, не pytest.

## Шаг 2 — сгенерировать файлы из `references/` (создавать ТОЛЬКО если ещё нет, не перетирать)

1. `AGENTS.md` (корень) — из `references/AGENTS.md.template`; подставить ОБА токена:
   `{PROJECT}` (человекочитаемое название) и `{slug}` (kebab-case имя).
   **Заполнить секцию «Команды: сборка / тесты / линт» РЕАЛЬНЫМИ командами, не оставлять
   `<команда>`:**
   - Если репо уже существует (retrofit) — прочитать манифест (`pyproject.toml`/`package.json`/
     `go.mod`/`Cargo.toml`/`Makefile`) и вытащить точные команды (раннер, скрипты, линтер).
   - Если репо новое/пустое — взять типовые для стека (из ответа Шага 1.1) и пометить `# TODO:
     подтвердить` рядом с теми, что не удалось проверить по файлам.
   - **Команда ОДНОГО теста обязательна** (это ключ к дешёвому TDD-циклу), а не только всего
     набора. Примеры: Python `pytest path::test_name -v`; Node `pnpm test -- path -t "name"`;
     Go `go test -run TestName ./pkg`.
   - Отметить, нужен ли venv/Docker/БД и путь к venv (это же читает `code-audit` при детекте среды).
2. Дописать в `.gitignore` блок из `references/gitignore-block.txt` — ИДЕМПОТЕНТНО:
   сначала `grep`-проверь, что строк блока (`.Codex/*`, `/AGENTS.md`, `.superpowers/`, `~$*`)
   ещё нет, добавляй только отсутствующие (повторный запуск не должен дублировать).
   Если на шаге 1 деплой-скрипты есть — добавить пошаговое `!`-исключение для их пути.
3. `.Codex/skills/{slug}-codebase-map/SKILL.md` — из `references/codebase-map.template.md`;
   заменить ВСЕ токены: `{slug}` (в т.ч. в `name:` frontmatter!), `{PROJECT}`, `{одно
   предложение}`, `{стек}`, `{как/куда деплой}`. НЕ оставляй `{slug}` в `name:` — иначе инвок
   из `AGENTS.md` («Инвокай скил `{slug}-codebase-map`») не совпадёт с именем скила.
4. `docs/traceability.md` — из `references/traceability.template.md`.
5. `.Codex/settings.json` — из `references/settings.json.template` (project-specific guardrails).
   Универсальные guardrails (deny на секреты/.env, ask на `rm -rf`/force-push, звук по
   завершению) уже глобально в `~/.Codex/settings.json` — здесь НЕ дублировать.
   Если в проекте есть **деструктивные/деплой-скилы** — пометить их во frontmatter
   `disable-model-invocation: true` (запуск только по явному вызову, не авто-триггером).
6. `.Codex/quality.md` — из `references/rules-quality.md.template` (операционный чек-лист:
   тесты-не-happy-path + инвариант-тесты; линза A–F НЕ дублируется — она глобальна).
   Подставить `{PROJECT}`. Грузится через `@.Codex/quality.md` из корневого `AGENTS.md`
   (шаг 1 уже кладёт импорт) — НЕ через `.Codex/rules/`+`paths:` (тот автозагруз глючный:
   игнорит `paths:` и не срабатывает на Write).
7. `docs/coverage-gate.md` — из `references/coverage-gate.md` (структурный барьер покрытия).
   Предложить настроить порог (`--cov-fail-under` / coverageThreshold) в pyproject/jest под проект.

**Оборона в глубину:** новый проект сразу получает quality-rule + coverage-gate. Скил `code-audit`
(глобальный) — для периодического/ночного состязательного аудита хотспотов. См. секцию
«Оборона в глубину» в `~/.Codex/AGENTS.md` и `~/.Codex/rules/bug-defense.md`.

**Токены в шаблонах:** `{PROJECT}` — человекочитаемое название проекта; `{slug}` — короткое
kebab-case имя. Заменить ОБА во всех созданных файлах (особенно в `name:` frontmatter карты кода,
иначе скил зарегистрируется с буквальным `{slug}` и не вызовется по ссылке из AGENTS.md).

## Шаг 3 — отчёт пользователю

Кратко: какие файлы создал, что дописал в `.gitignore`. Напомнить:
- **codebase-map заполняется по мере роста кода** (карта + read-before-deciding + грабли);
  каждый пойманный баг → строка-правило в раздел «Грабли».
- при `brainstorm` присваивать фичам **ID (F-01…)**, в `writing-plans` вести **traceability-матрицу**.
- `handoff` доступен глобально — вызывать при ~75% контекста / конце дня.

## Что этот скил переносит (полнота — проверено)

AGENTS.md → verify-дисциплина (Read перед Edit; факты через find/grep; grep-check после
критичных правок; git show перед «готово»; evidence before assertions) + секция команд
сборка/тесты/линт (с обязательной командой ОДНОГО теста) + указатель на
codebase-map + traceability-напоминание. gitignore → прячет `.Codex/`, `AGENTS.md`, `~$*`,
`.superpowers/` (+ исключение для ops-скриптов). codebase-map → полный скелет atlas. 
traceability → матрица фича→код→тест. Глобальное (модели, bash, communication, handoff)
не дублируется — оно и так применяется везде.
