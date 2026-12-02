// ШАБЛОН Dynamic Workflow для code-audit. Адаптируй HOTSPOTS под результат Tier 0,
// при необходимости — формулировки focus. Запускать через Workflow tool.
// Линза находок — references/anti-patterns.md (классы A–F). Verify перепроверяет по коду.

export const meta = {
  name: 'code-audit',
  description: 'Узкий состязательный аудит хотспотов: ревью по anti-pattern линзе → adversarial verify → синтез',
  phases: [
    { title: 'Review', detail: 'по 1 ревьюеру на хотспот, прицел — непокрытые строки + A–F' },
    { title: 'Verify', detail: 'скептик опровергает каждую находку против реального кода' },
    { title: 'Synthesize', detail: 'opus сводит подтверждённое в TDD-спек' },
  ],
}

// === ЗАПОЛНИ из Tier 0 (file = абс.путь; uncovered = строки; tests/neighbors = абс.пути; focus = домен) ===
let HOTSPOTS = args && args.hotspots ? args.hotspots : [
  // { key:'foo', file:'/abs/foo.py', uncovered:'10-20, 55', tests:'/abs/test_foo.py', neighbors:'/abs/bar.py', focus:'оркестрация X' },
]

// ═══════════════════════════════════════════════════════════════════════════
//  КАП ТОКЕНОВ. Два уровня: расчёт ДО старта (главный) + добивка по ходу.
// ═══════════════════════════════════════════════════════════════════════════
//
// История. Инцидент 1: «просил 300k, съел 1.3M». Тогда завели capLeft() перед каждым
// дорогим вызовом. Инцидент 2: 1.5M → 3M, 181 агент — capLeft()
// не помог, потому что скрипт писали с нуля мимо этого шаблона. Разбор вскрыл ещё две
// дыры в самом capLeft(), которые чинятся здесь:
//
//   1. FAIL-OPEN. Было: нет args.budgetTokens и нет budget.total → Math.min(Infinity,
//      Infinity) → капа нет ВООБЩЕ, и молча. То есть предохранитель по умолчанию выключен —
//      ровно тот дефект, ради которого его писали. Стало: HARD_CAP зашит в код, args могут
//      только УЖЕСТОЧИТЬ его, никогда не поднять.
//   2. КОНКУРЕНТНОСТЬ. pipeline() не ставит барьер между стадиями, а parallel() запускает
//      всех разом — поэтому ВСЕ элементы веера проверяют capLeft(), пока budget.spent()
//      ещё ~0, и проверка их не задерживает. Проверка по ходу ограничивает только
//      ПОСЛЕДУЮЩИЕ стадии, но НЕ ширину веера. Значит защищать должен расчёт ДО старта.
//
// budget.total появляется ТОЛЬКО от директивы «+Nk» в сообщении пользователя. Лимит,
// названный словами («потолок миллион»), платформа НЕ видит — это проверено: в 680
// сохранённых прогонах budget.total ни разу не заполнен.
// # JUSTIFIED-BY: поведение budget.total в Claude Code. Если платформа научится понимать
// словесный лимит — предзапусковый расчёт останется полезным, но HARD_CAP можно ослабить.

// Два РАЗНЫХ числа, их нельзя путать:
//   DEFAULT_CAP  — что применяется, когда бюджет не назвали вовсе. Это и есть fail-closed.
//   ABSOLUTE_MAX — потолок, выше которого не поднимет даже явный аргумент. Защита от убегания.
// Одним числом обойтись нельзя: ночной аудит штатно ходит с бюджетом 6000k (см. nightly-review.sh),
// и единый низкий потолок молча зажал бы его в 15 раз — тихая деградация вместо защиты.
const DEFAULT_CAP  = 400_000
const ABSOLUTE_MAX = 8_000_000   // верх диапазона, объявленного для nightly в SKILL.md («~6-8M»)

// ВАЖНО про единицу: budget.spent() считает ВЫХОДНЫЕ токены, а не полный контекст.
// Замер по сохранённым прогонам: 7 706 / 12 422 / 28 689 выходных на агента.
// Берём 30k — с запасом над наблюдаемым максимумом, чтобы расчёт был консервативным.
const PER_AGENT = args && args.perAgentEstimate ? Number(args.perAgentEstimate) : 30_000
const MAX_FINDINGS = 4          // столько же зафиксировано в maxItems схемы — не только в промпте

// Явный аргумент может поднять кап, но НЕ выше ABSOLUTE_MAX; платформенный budget.total
// (из директивы «+Nk») ужесточает всегда. Ветки, дающей Infinity, здесь быть не должно.
const CAP = Math.min(
  ABSOLUTE_MAX,
  args && args.budgetTokens ? Number(args.budgetTokens) : DEFAULT_CAP,
  budget.total ? budget.total : Infinity,
)

let truncated = 0 // сколько шагов пропущено — НЕ молчим об усечении (правило no silent caps)
const capHit = (what) => { truncated++; log(`⛔ Кап исчерпан (${budget.spent()} потрачено) — пропускаю: ${what}`); return true }
const capLeft = () => CAP - budget.spent()   // добивка: ловит перебор на ПОСЛЕДОВАТЕЛЬНЫХ стадиях

// ── ГЛАВНАЯ ЗАЩИТА: по карману ли конструкция ЦЕЛИКОМ, посчитано ДО первого агента ──
// Считается один раз, до веера, поэтому конкурентность на неё не влияет.
const perHotspot = (1 + MAX_FINDINGS) * PER_AGENT   // 1 ревью + до MAX_FINDINGS проверок
const affordable = Math.max(0, Math.floor((CAP - PER_AGENT) / perHotspot)) // PER_AGENT — резерв на синтез
const worstCase = (HOTSPOTS.length * perHotspot) + PER_AGENT

log(`Расчёт до старта: ${HOTSPOTS.length} хотспотов × ${1 + MAX_FINDINGS} агентов × ${PER_AGENT} ≈ ${worstCase} токенов при капе ${CAP}`)

if (affordable < HOTSPOTS.length) {
  const dropped = HOTSPOTS.slice(affordable).map((h) => h.key).join(', ')
  truncated += HOTSPOTS.length - affordable
  log(`⚠️ По карману ${affordable} из ${HOTSPOTS.length}. НЕ проверены: ${dropped}. ` +
      `Чтобы взять все — подними args.budgetTokens (потолок ${ABSOLUTE_MAX}) или сократи хотспоты.`)
  HOTSPOTS = HOTSPOTS.slice(0, affordable)
}

if (HOTSPOTS.length === 0) {
  log(`⛔ Не стартую: капа ${CAP} не хватает даже на один хотспот (нужно ${perHotspot + PER_AGENT}).`)
  return { confirmedCount: 0, synth: null, rawConfirmed: [],
    capped: true, truncatedSteps: truncated, tokensSpent: budget.spent(),
    refusedToStart: true, reason: `нужно ${perHotspot + PER_AGENT} на один хотспот, кап ${CAP}` }
}

const LENS = `Линза — универсальные классы багов (проверь КАЖДЫЙ применимо):
A. Состояние: ранний return/continue без перехода → застрял; пусто=успех vs пусто=сбой смешаны; нет терминального статуса.
B. Провал-как-успех: сбой сохранён/опубликован как success; частичный отказ батча = "успех".
C. Тихая потеря: except: pass глотает сбой; потерянный элемент не в failed_*; пометка "обработано" в finally при исключении.
D. Retry: без cap (жжёт ресурс); не идемпотентно (дубль/пропуск); хардкод version/id → коллизия UniqueConstraint.
E. Конкурентность/ресурсы: гонка двух воркеров; сессия/коннект не закрыт на error; внешний вызов без таймаута.
F. Тесты: happy-path-only; тест гоняет, но не проверяет; границы порогов не закреплены.`

const RULES = `Читай через Read tool. Не используй cd. Цель — РЕАЛЬНЫЕ дефекты (тихие потери, застревания, провал-как-успех, утечки), НЕ стиль.`

// maxItems — не косметика: это ВЕРХНЯЯ ГРАНИЦА множителя в предзапусковом расчёте.
// Пока «до 4 находок» жило только в тексте промпта, множитель был открытым хвостом:
// модель могла вернуть 20 находок, и веер верификации разрастался вместе с ними.
const FINDINGS_SCHEMA = { type:'object', properties:{ findings:{ type:'array', maxItems: MAX_FINDINGS,
  items:{ type:'object',
  properties:{ title:{type:'string'}, severity:{type:'string',enum:['high','medium','low']},
  cls:{type:'string'}, where:{type:'string'}, why:{type:'string'} },
  required:['title','severity','where','why'] } } }, required:['findings'] }
const VERDICT_SCHEMA = { type:'object', properties:{ real:{type:'boolean'}, reason:{type:'string'} }, required:['real','reason'] }
const SYNTH_SCHEMA = { type:'object', properties:{ summary:{type:'string'}, improvements:{ type:'array',
  items:{ type:'object', properties:{ priority:{type:'integer'}, title:{type:'string'}, file:{type:'string'},
  action:{type:'string'}, test:{type:'string'} }, required:['priority','title','file','action'] } } },
  required:['summary','improvements'] }

phase('Review')
const reviewed = await pipeline(
  HOTSPOTS,
  (h) => {
    if (capLeft() <= 0) return capHit(`review:${h.key}`) && null
    return agent(
    `Глубоко проверь ОДИН файл:\n${h.file}\nКонтекст: ${h.focus||'—'}\nОСОБОЕ ВНИМАНИЕ непокрытым строкам (там скрытые баги): ${h.uncovered||'весь файл'}\nСверься с тестами: ${h.tests||'найди через grep'}\nСоседи для контракта: ${h.neighbors||'—'}\n\n${LENS}\n\n${RULES}\nВерни до ${MAX_FINDINGS} САМЫХ важных находок (приоритет A–D). Если чисто — пустой список. Каждая: title, severity, cls (A1/B2/...), where (файл:строка), why (конкретный сценарий поломки).`,
    { label:`review:${h.key}`, phase:'Review', schema:FINDINGS_SCHEMA })
  },
  (review, h) => {
    if (!review) return null // ревью пропущено капом — верифицировать нечего
    if (capLeft() <= 0) return capHit(`verify:${h.key} (${(review.findings||[]).length} находок БЕЗ проверки → отброшены, непроверенное не выдаём за подтверждённое)`) && null
    return parallel((review.findings||[]).map((f) => () =>
    agent(`Скептически проверь находку. Прочитай реальный код и ПОПЫТАЙСЯ ОПРОВЕРГНУТЬ.\nФайл: ${h.file}\nНаходка [${f.cls||'?'}]: "${f.title}" — ${f.why} (${f.where}).\n${RULES}\nНадумано / уже обработано / невозможный сценарий → real=false. Реально воспроизводится по коду → real=true. При сомнении real=false. Reason со ссылкой на строки.`,
      { label:`verify:${h.key}`, phase:'Verify', schema:VERDICT_SCHEMA })
      .then((v) => ({ ...f, file:h.file, verdict:v }))))
  })

const confirmed = reviewed.filter(Boolean).flat().filter(Boolean).filter((f) => f.verdict && f.verdict.real)
log(`Подтверждено: ${confirmed.length}`)

phase('Synthesize')
let synth = null
if (capLeft() > 0) {
  synth = await agent(
  `Подтверждённые находки (JSON):\n${JSON.stringify(confirmed, null, 2)}\n\nСведи в приоритизированный список (priority 1=важнейшее; title; file; action=что править; test=какой тест добавить). Особо выдели тихие потери/застревания/провал-как-успех. Summary 1-2 предложения. Если пусто — пустой improvements и summary "горячие точки чисты".`,
  { label:'synthesize', phase:'Synthesize', schema:SYNTH_SCHEMA, model:'opus' })
} else {
  capHit('synthesize (возвращаю сырые подтверждённые находки без синтеза)')
}

// capped=true → аудит УСЕЧЁН капом: покрыто не всё, «чисто» по непокрытому не гарантировано.
return { confirmedCount: confirmed.length, synth, rawConfirmed: confirmed,
  capped: truncated > 0, truncatedSteps: truncated, tokensSpent: budget.spent() }
