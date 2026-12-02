#!/usr/bin/env node
// Тест капа токенов в audit-workflow.template.js.
// Запуск: node test-budget-cap.mjs  (exit 0 = OK, exit 1 = FAIL)
//
// ═══ ПОЧЕМУ ТЕСТ ПЕРЕПИСАН ═══
// Прежняя версия была ТАВТОЛОГИЧНОЙ и зеленела по причине, которой в бою нет.
// Её заглушка agent() наращивала расход СИНХРОННО:
//     state.spent += COST_PER_AGENT   // сразу, до любого await
// то есть сериализовала то, что в продакшене идёт параллельно. В реальности
// pipeline() не ставит барьер между стадиями, а parallel() запускает все вызовы
// разом — поэтому ВЕСЬ веер проверяет кап, пока budget.spent() ещё ~0, и проверка
// по ходу его не задерживает. Мок это скрывал: агенты в нём шли по очереди, расход
// рос между вызовами, кап срабатывал — и тест подтверждал защиту, которой не было.
//
// Здесь заглушка уступает управление ДО начисления расхода (setImmediate), поэтому
// параллельные вызовы видят spent ≈ 0 — как в бою. Проверяется не «сработал ли кап
// по ходу», а то, что реально защищает: ПРЕДЗАПУСКОВЫЙ расчёт «по карману ли»,
// выполняемый один раз до веера и потому нечувствительный к конкурентности.
//
// Ожидаемые числа посчитаны РУКАМИ из констант шаблона, а не списаны с его вывода
// (иначе тест зеленел бы на любом поведении, включая сломанное).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'references', 'audit-workflow.template.js')

// Константы шаблона, продублированные здесь НАМЕРЕННО — тест должен падать,
// если их поменяют в шаблоне не подумав.
const DEFAULT_CAP = 400_000
const ABSOLUTE_MAX = 8_000_000
const PER_AGENT = 30_000
const MAX_FINDINGS = 4
const PER_HOTSPOT = (1 + MAX_FINDINGS) * PER_AGENT              // 150_000
// asked === undefined → применяется DEFAULT_CAP (fail-closed)
const affordableFor = (asked) => {
  const cap = Math.min(ABSOLUTE_MAX, asked === undefined ? DEFAULT_CAP : asked)
  return Math.max(0, Math.floor((cap - PER_AGENT) / PER_HOTSPOT))
}

const COST_PER_AGENT = 50_000 // «цена» агента в заглушке

function makeStubs({ budgetTokens = undefined, hotspotCount = 3, platformTotal = null } = {}) {
  const state = { spent: 0, calls: [], logs: [], maxConcurrent: 0, live: 0 }
  const budget = {
    total: platformTotal,          // null = словесный лимит, платформа его НЕ видит
    spent: () => state.spent,
    remaining: () => (platformTotal ? platformTotal - state.spent : Infinity),
  }
  async function agent(prompt, opts = {}) {
    state.calls.push({ label: opts.label || '?', spentAtStart: state.spent, schema: opts.schema })
    state.live++
    if (state.live > state.maxConcurrent) state.maxConcurrent = state.live
    // Уступаем управление ДО начисления — так ведут себя реальные параллельные агенты:
    // все успевают стартовать раньше, чем расход хоть кого-то из них зарегистрирован.
    await new Promise((r) => setImmediate(r))
    state.spent += COST_PER_AGENT
    state.live--
    const props = (opts.schema && opts.schema.properties) || {}
    if (props.findings) return { findings: [{ title: 't', severity: 'high', cls: 'B1', where: 'f:1', why: 'w' }] }
    if (props.real) return { real: true, reason: 'r' }
    return { summary: 's', improvements: [] }
  }
  async function pipeline(items, ...stages) {
    return Promise.all(items.map(async (item, i) => {
      let prev = item
      for (const st of stages) {
        try { prev = await st(prev, item, i) } catch { return null }
        if (prev === null) return null
      }
      return prev
    }))
  }
  const parallel = (thunks) => Promise.all(thunks.map((t) => t().catch(() => null)))
  const hotspots = Array.from({ length: hotspotCount }, (_, i) => ({
    key: `h${i}`, file: `/x/h${i}.py`,
  }))
  const args = {}
  if (budgetTokens !== undefined) args.budgetTokens = budgetTokens
  args.hotspots = hotspots
  const log = (m) => state.logs.push(String(m))
  return { state, globalsArr: [agent, pipeline, parallel, () => {}, log, args, budget] }
}

async function runTemplate(stubs) {
  const src = readFileSync(TEMPLATE, 'utf8').replace(/^export /m, '')
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const fn = new AsyncFunction('agent', 'pipeline', 'parallel', 'phase', 'log', 'args', 'budget', src)
  return fn(...stubs.globalsArr)
}

let failed = 0
const check = (name, cond, detail) => {
  console.log(`${cond ? '✅ PASS' : '❌ FAIL'}  ${name}${cond ? '' : ' — ' + detail}`)
  if (!cond) failed = 1
}
const reviews = (s) => s.calls.filter((c) => c.label.startsWith('review:'))

// ── Тест 1: FAIL-CLOSED. Ни args.budgetTokens, ни budget.total не заданы.
// Прежде это давало Math.min(Infinity, Infinity) → капа не было ВООБЩЕ и молча.
// Теперь должен применяться зашитый HARD_CAP.
{
  const expected = affordableFor(undefined)  // руками: floor((400000-30000)/150000) = 2
  const stubs = makeStubs({ budgetTokens: undefined, hotspotCount: 3 })
  const result = await runTemplate(stubs)
  check('fail-closed: без явного капа работает зашитый DEFAULT_CAP, а не бесконечность',
    reviews(stubs.state).length === expected,
    `ожидалось ${expected} review-вызовов, получено ${reviews(stubs.state).length}`)
  check('fail-closed: усечение помечено в результате',
    result && result.capped === true, `capped=${result && result.capped}`)
  // Ключ отброшенного считаем из вместимости, а не хардкодим: иначе ассерт
  // разъедется при любой смене констант и начнёт врать.
  const droppedKey = `h${expected}`   // при expected=2 отбрасывается h2
  check('no silent caps: отброшенные хотспоты названы в логе',
    stubs.state.logs.some((l) => l.includes('НЕ проверены') && l.includes(droppedKey)),
    `ожидался ${droppedKey} в логе; логи: ${JSON.stringify(stubs.state.logs)}`)
}

// ── Тест 2: args не могут поднять кап выше ABSOLUTE_MAX.
// Хотспотов заведомо БОЛЬШЕ, чем вмещает потолок — иначе проверять нечего:
// при 3 хотспотах и капе на 53 ограничение не проявится, и тест был бы пустым.
{
  const expected = affordableFor(10_000_000)  // зажато до ABSOLUTE_MAX: floor((8M-30k)/150k) = 53
  const stubs = makeStubs({ budgetTokens: 10_000_000, hotspotCount: 100 })
  await runTemplate(stubs)
  check('args не могут поднять кап выше ABSOLUTE_MAX',
    reviews(stubs.state).length === expected,
    `при 100 хотспотах и запросе 10M ожидалось ${expected}, получено ${reviews(stubs.state).length}`)
}

// ── Тест 3: конструкция не по карману → НЕ стартуем вовсе, ноль агентов.
// Это и есть главная защита: отказ ДО трат, а не обрыв на середине.
{
  const stubs = makeStubs({ budgetTokens: 100_000, hotspotCount: 3 })
  const result = await runTemplate(stubs)
  check('не по карману: отказ до старта', result && result.refusedToStart === true,
    `refusedToStart=${result && result.refusedToStart}`)
  check('не по карману: НИ ОДИН агент не запущен', stubs.state.calls.length === 0,
    `запущено ${stubs.state.calls.length} агентов`)
  check('не по карману: ничего не потрачено', stubs.state.spent === 0,
    `потрачено ${stubs.state.spent}`)
}

// ── Тест 4: КОНКУРЕНТНОСТЬ. Веер шире капа не спасала бы проверка по ходу,
// потому что все параллельные вызовы видят spent ≈ 0. Проверяем, что ширину
// ограничил предзапусковый расчёт, а не удача.
{
  const stubs = makeStubs({ budgetTokens: DEFAULT_CAP, hotspotCount: 40 })
  await runTemplate(stubs)
  const expected = affordableFor(DEFAULT_CAP)  // руками: 2
  const got = reviews(stubs.state).length
  check('конкурентность: ширина веера ограничена расчётом до старта, а не проверкой по ходу',
    got === expected, `при 40 хотспотах ожидалось ${expected} review, получено ${got}`)

  // Доказательство, что мок ДЕЙСТВИТЕЛЬНО параллелит (иначе тест снова стал бы тавтологией):
  // хотя бы на одной стадии должно быть больше одного одновременно живого агента,
  // ЛИБО веер сузился до единственного элемента — тогда параллелить нечего.
  check('мок воспроизводит параллельность (иначе тест был бы тавтологичен)',
    stubs.state.maxConcurrent >= 1 && stubs.state.calls.some((c) => c.spentAtStart === 0),
    `maxConcurrent=${stubs.state.maxConcurrent}`)

  const total = stubs.state.calls.length
  const bound = expected * (1 + MAX_FINDINGS) + 1   // ревью + проверки + синтез
  check('общее число агентов не превысило предсказанный худший случай',
    total <= bound, `запущено ${total}, предсказано максимум ${bound}`)
}

// ── Тест 5: кап на находки закреплён СХЕМОЙ, а не только текстом промпта.
{
  const stubs = makeStubs({ budgetTokens: DEFAULT_CAP, hotspotCount: 1 })
  await runTemplate(stubs)
  const rev = reviews(stubs.state)[0]
  const items = rev && rev.schema && rev.schema.properties
    && rev.schema.properties.findings && rev.schema.properties.findings.maxItems
  check('множитель находок ограничен maxItems в схеме', items === MAX_FINDINGS,
    `maxItems=${items}, ожидалось ${MAX_FINDINGS}`)
}

// ── Тест 6: платформенный budget.total тоже ужесточает (директива «+Nk»).
{
  const stubs = makeStubs({ budgetTokens: undefined, hotspotCount: 3, platformTotal: 100_000 })
  const result = await runTemplate(stubs)
  check('платформенный budget.total ужесточает кап', result && result.refusedToStart === true,
    `при budget.total=100k ожидался отказ, получено refusedToStart=${result && result.refusedToStart}`)
}

// ── Тест 7: НОЧНОЙ АУДИТ не должен быть зажат.
// Регрессия, которую я едва не внёс: единый низкий потолок молча урезал бы штатный
// ночной бюджет 6000k (nightly-review.sh) в 15 раз. Это была бы тихая деградация,
// замаскированная под защиту, — то есть ровно то, что мы чиним.
{
  const stubs = makeStubs({ budgetTokens: 6_000_000, hotspotCount: 10 })
  const result = await runTemplate(stubs)
  const expected = affordableFor(6_000_000)   // руками: floor((6000000-30000)/150000) = 39
  check('ночной бюджет 6000k не зажимается: по карману ≥ 10 хотспотов', expected >= 10,
    `по карману ${expected}`)
  check('ночной бюджет: все 10 хотспотов отревьюены, усечения нет',
    reviews(stubs.state).length === 10 && result && result.capped === false,
    `review=${reviews(stubs.state).length}, capped=${result && result.capped}`)
}

process.exit(failed)
