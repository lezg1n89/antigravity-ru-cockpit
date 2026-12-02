---
name: {slug}-codebase-map
description: Use when starting any code task in {PROJECT}, before dispatching a subagent, or before touching a key boundary (schemas, API, deploy). Triggers include "where does X live", "codebase map", "before working on this repo", "dispatching a subagent". Establishes where things live, what to read before deciding, and the gotchas that have actually bitten.
user-invocable: true
---

# {PROJECT} — Codebase Map & Working Rules

Проект: {одно предложение — что это}. Стек: {стек}. Деплой: {как/куда, если есть}.

**Принцип:** механику и факты держим здесь, чтобы не инлайнить их в каждый
subagent-промпт заново и не пропускать грабли. Суждение остаётся за моделью.

**Bash/git дисциплина субагентов** — в глобальном `~/.claude/CLAUDE.md`, здесь НЕ дублируется.

---

## Карта «где что лежит»

(Заполнять по мере роста кода. Перед `Edit` — всегда `Read` точный фрагмент, не по памяти.)

| Путь | Что |
|---|---|
|  |  |

## Read-before-deciding (читать ПЕРЕД работой на границе)

| Собираешься трогать… | Сначала прочти |
|---|---|
|  |  |

## Грабли (наступали реально — не повторять)

(Самый ценный раздел. Каждый реальный баг → пункт: симптом + фикс. Пополняется постоянно.)

1.

## Что остаётся за моделью (НЕ автоматизировать)

- Архитектурные суждения; классификация падений CI (флейк vs регресс); контент-решения.

## Release-check

(Команды прогона тестов/билда/деплоя — по мере появления. Пример:)
```
# Локально перед PR:
#   <test cmd> && <build cmd>
# На сервере:
#   git pull && <deploy cmd>
```
