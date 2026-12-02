# Coverage-gate — структурный барьер против happy-path

Цель: CI/локальный прогон **падает**, если покрытие критичных модулей упало или новый код не покрыт.
Это рубит в корне проблему «фича есть, тест happy-path, края не проверены».

## Python (pytest + pytest-cov)
`pyproject.toml`:
```toml
[tool.coverage.run]
source = ["<пакет>"]
branch = true

[tool.coverage.report]
fail_under = 80          # подними планку под проект; для критичных модулей — отдельный жёсткий порог
show_missing = true
```
Прогон-гейт: `pytest --cov=<пакет> --cov-fail-under=80`
(для критичного модуля точечно: `pytest --cov=<пакет>/<critical> --cov-fail-under=95`).

## Node (jest / vitest)
`jest.config`: `coverageThreshold: { global: { branches: 80, lines: 80 }, './src/<critical>/': { lines: 95 } }`
`vitest`: `test.coverage.thresholds = { lines: 80, branches: 80 }`.

## CI (GitHub Actions — шаг)
```yaml
- name: tests + coverage gate
  run: <runner> --cov=<пакет> --cov-fail-under=80   # упадёт, если покрытие ниже
```

## Принцип
- Глобальный порог — мягкий «пол» (не давать съезжать вниз).
- **Жёсткий порог (90-95%) — точечно на критичные модули**: деньги, состояние, auth, пайплайн.
- PR, добавляющий непокрытый код в критичный модуль, должен **краснеть**.
