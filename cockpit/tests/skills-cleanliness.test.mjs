import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const PLUGINS_ROOT = path.join(os.homedir(), '.gemini', 'config', 'plugins');

const SKILL_DIRS = [
  path.join(PLUGINS_ROOT, 'core-boosters', 'skills', 'context-save'),
  path.join(PLUGINS_ROOT, 'core-boosters', 'skills', 'context-restore'),
  path.join(PLUGINS_ROOT, 'product-architect', 'skills', 'office-hours'),
  path.join(PLUGINS_ROOT, 'product-architect', 'skills', 'plan-ceo-review'),
  path.join(PLUGINS_ROOT, 'product-architect', 'skills', 'design-consultation'),
  path.join(PLUGINS_ROOT, 'product-architect', 'skills', 'plan-design-review'),
  path.join(PLUGINS_ROOT, 'product-architect', 'skills', 'design-shotgun'),
  path.join(PLUGINS_ROOT, 'product-architect', 'skills', 'autoplan'),
];

const FORBIDDEN_PATTERN =
  /(gstack|aside\.com|aside repl|aside check|Web research runs in Aside|browse\/dist\/browse|browse\/bin\/remote-slug|design\/dist\/design|ETHOS\.md|\/dev\/urandom|ps -o lstart)/i;

const FORBIDDEN_PATTERN_GLOBAL = new RegExp(FORBIDDEN_PATTERN.source, 'gi');

function collectMarkdownFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      results.push(fullPath);
    }
  }
  return results;
}

test('Все 8 папок установленных навыков существуют и содержат .md файлы', () => {
  let totalFiles = 0;
  for (const dir of SKILL_DIRS) {
    assert.equal(fs.existsSync(dir), true, `Папка навыка не найдена: ${dir}`);
    const mdFiles = collectMarkdownFiles(dir);
    assert.ok(mdFiles.length > 0, `В папке навыка нет .md файлов: ${dir}`);
    totalFiles += mdFiles.length;
  }
  assert.ok(
    totalFiles >= 28,
    `Ожидалось не менее 28 .md файлов в 8 навыках, найдено: ${totalFiles}`
  );
});

test('Во всех .md файлах 8 навыков отсутствуют маковские обломки gstack и Aside (F-28)', () => {
  const violations = [];

  for (const dir of SKILL_DIRS) {
    const mdFiles = collectMarkdownFiles(dir);
    for (const filePath of mdFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, index) => {
        const matches = line.match(FORBIDDEN_PATTERN_GLOBAL);
        if (matches) {
          violations.push(
            `${path.relative(PLUGINS_ROOT, filePath)}:${index + 1} -> [${matches.join(', ')}]`
          );
        }
      });
    }
  }

  assert.equal(
    violations.length,
    0,
    `Найдены запрещённые фрагменты (${violations.length} строк):\n${violations.slice(0, 50).join('\n')}${violations.length > 50 ? `\n... и ещё ${violations.length - 50} строк` : ''}`
  );
});

test('context-save/SKILL.md соответствует требованиям Windows 11, путям docs/handoffs, git -C, cockpit_register_handoff и 5 блокам ft/04 (F-17)', () => {
  const filePath = path.join(
    PLUGINS_ROOT,
    'core-boosters',
    'skills',
    'context-save',
    'SKILL.md'
  );
  const content = fs.readFileSync(filePath, 'utf8');

  assert.match(content, /docs\/handoffs\//, 'В context-save/SKILL.md должен быть указан путь docs/handoffs/');
  assert.match(content, /_global-handoffs/, 'В context-save/SKILL.md должен быть указан резервный путь _global-handoffs');
  assert.match(content, /git\s+-C\b/, 'В context-save/SKILL.md должен использоваться кроссплатформенный git -C');
  assert.match(content, /cockpit_register_handoff/, 'В context-save/SKILL.md должен быть прописан вызов cockpit_register_handoff');

  // Проверка 5 обязательных смысловых блоков из docs/ft/04-auto-handoff-and-relay.md п. 3
  assert.match(
    content,
    /(Главная цель|Goal|Режим работы|Текущий режим)/i,
    'В context-save/SKILL.md должен быть блок 1: главная цель и текущий режим работы'
  );
  assert.match(
    content,
    /(отброшенные варианты|принятые решения|Dead Ends|Decisions)/i,
    'В context-save/SKILL.md должен быть блок 2: принятые решения и отброшенные варианты'
  );
  assert.match(
    content,
    /(Что уже готово|созданных и изменённых файлов|Modified|Files)/i,
    'В context-save/SKILL.md должен быть блок 3: что уже готово (перечень файлов)'
  );
  assert.match(
    content,
    /(План следующих шагов|следующих шагов|Next Steps|проверен.*вживую|verified)/i,
    'В context-save/SKILL.md должен быть блок 4: план следующих шагов с пометкой проверки'
  );
  assert.match(
    content,
    /(Важные детали|открытые вопросы|Open Questions|Key Details)/i,
    'В context-save/SKILL.md должен быть блок 5: важные детали и открытые вопросы'
  );
});

test('context-restore/SKILL.md соответствует требованиям Windows 11, путям docs/handoffs, _global-handoffs, git -C и 5 блокам ft/04 (F-17)', () => {
  const filePath = path.join(
    PLUGINS_ROOT,
    'core-boosters',
    'skills',
    'context-restore',
    'SKILL.md'
  );
  const content = fs.readFileSync(filePath, 'utf8');

  assert.match(content, /docs\/handoffs\//, 'В context-restore/SKILL.md должен быть указан путь docs/handoffs/');
  assert.match(content, /_global-handoffs/, 'В context-restore/SKILL.md должен быть указан резервный путь _global-handoffs');
  assert.match(content, /git\s+-C\b/, 'В context-restore/SKILL.md должен использоваться кроссплатформенный git -C');
  assert.match(content, /cockpit_register_handoff/, 'В context-restore/SKILL.md должна учитываться регистрация через cockpit_register_handoff');

  // Проверка чтения всех 5 обязательных смысловых блоков хэндоффа
  assert.match(
    content,
    /(Главная цель|режим работы|Goal)/i,
    'В context-restore/SKILL.md должен проверяться блок 1: главная цель и режим работы'
  );
  assert.match(
    content,
    /(принятые решения|отброшенные варианты|Decisions|Dead Ends)/i,
    'В context-restore/SKILL.md должен проверяться блок 2: принятые решения и отброшенные варианты'
  );
  assert.match(
    content,
    /(Что уже готово|изменённых файлов|Files)/i,
    'В context-restore/SKILL.md должен проверяться блок 3: что уже готово'
  );
  assert.match(
    content,
    /(следующих шагов|Next Steps)/i,
    'В context-restore/SKILL.md должен проверяться блок 4: план следующих шагов'
  );
  assert.match(
    content,
    /(Важные детали|открытые вопросы|Open Questions)/i,
    'В context-restore/SKILL.md должен проверяться блок 5: важные детали и открытые вопросы'
  );
  assert.doesNotMatch(
    content,
    /продолжаю с шага N/i,
    'В context-restore/SKILL.md не должно быть шаблона автоматического старта без подтверждения владельца'
  );
  assert.doesNotMatch(
    content,
    /напиши краткую.*справку/i,
    'В context-restore/SKILL.md не должно остаться требования писать краткую справку по прошлой сессии'
  );
  assert.match(
    content,
    /НЕ пиши краткую справку/i,
    'В context-restore/SKILL.md должен быть зафиксирован запрет писать краткую справку по прошлой сессии'
  );
  assert.match(
    content,
    /не начинай.*работ/i,
    'В context-restore/SKILL.md должен быть зафиксирован запрет автоматически начинать работу после чтения хэндоффа'
  );
});

test('6 навыков product-architect переведены на проектные пути и штатные инструменты Antigravity (F-28)', () => {
  const productArchitectRoot = path.join(PLUGINS_ROOT, 'product-architect', 'skills');
  const readSkill = (relPath) =>
    fs.readFileSync(path.join(productArchitectRoot, relPath), 'utf8');

  // Проектные пути docs/ft/, docs/tz/, DESIGN.md, DECISIONS.md
  for (const rel of [
    'office-hours/SKILL.md',
    'plan-ceo-review/SKILL.md',
    'autoplan/SKILL.md',
  ]) {
    const text = readSkill(rel);
    assert.match(text, /docs\/ft\//, `${rel} должен ссылаться на docs/ft/`);
    assert.match(text, /docs\/tz\//, `${rel} должен ссылаться на docs/tz/`);
    assert.match(text, /DECISIONS\.md/, `${rel} должен ссылаться на DECISIONS.md`);
  }

  // Веб-исследование через search_web и browser
  for (const rel of [
    'office-hours/SKILL.md',
    'office-hours/sections/landscape.md',
    'plan-ceo-review/SKILL.md',
    'design-consultation/SKILL.md',
  ]) {
    const text = readSkill(rel);
    assert.match(text, /search_web/, `${rel} должен использовать search_web`);
  }

  // Визуальные навыки через generative_ui, ui-ux-pro-max, image-generator, browser, DESIGN.md
  for (const rel of [
    'office-hours/sections/visual-design.md',
    'design-consultation/SKILL.md',
    'plan-design-review/SKILL.md',
    'design-shotgun/SKILL.md',
  ]) {
    const text = readSkill(rel);
    assert.match(text, /generative_ui/, `${rel} должен использовать generative_ui`);
    assert.match(text, /ui-ux-pro-max/, `${rel} должен использовать ui-ux-pro-max`);
    assert.match(text, /image-generator/, `${rel} должен использовать image-generator`);
    assert.match(text, /browser/, `${rel} должен использовать browser`);
    assert.match(text, /DESIGN\.md/, `${rel} должен ссылаться на DESIGN.md`);
  }
});

test('Глобальный AGENTS.md весит строго не более 20 000 байт и не содержит уходящего Gemini 3.8 Flash / выдуманного Fable 5.2', () => {
  const agentsPath = path.join(PLUGINS_ROOT, 'core-boosters', 'rules', 'AGENTS.md');
  const buf = fs.readFileSync(agentsPath);
  assert.ok(
    buf.length <= 20_000,
    `Размер AGENTS.md (${buf.length} байт) превысил безопасный порог 20 000 байт (лимит платформы 24 000 байт)`,
  );
  const text = buf.toString('utf8');
  assert.doesNotMatch(text, /3\.8\s*Flash/i);
  assert.doesNotMatch(text, /Fable\s*5\.2/i);
  assert.match(text, /gemini-4-hydrogen-high/i);
});

test('Скиллы matt-pocock, product-architect и research-and-office очищены от вызовов инструментов Claude (Skill tool, WebFetch, subagent_type, TodoWrite, CLAUDE.md)', () => {
  const targetDirs = [
    path.join(PLUGINS_ROOT, 'matt-pocock', 'skills'),
    path.join(PLUGINS_ROOT, 'product-architect', 'skills'),
    path.join(PLUGINS_ROOT, 'research-and-office', 'skills'),
  ];
  const claudeLeftoverRe = /(Skill tool|WebFetch|subagent_type|TodoWrite|CLAUDE\.md)/gi;
  const violations = [];

  for (const dir of targetDirs) {
    for (const filePath of collectMarkdownFiles(dir)) {
      const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        const m = line.match(claudeLeftoverRe);
        if (m) {
          violations.push(`${path.relative(PLUGINS_ROOT, filePath)}:${idx + 1} -> [${m.join(', ')}]`);
        }
      });
    }
  }

  assert.equal(
    violations.length,
    0,
    `Найдены остатки инструментов Claude (${violations.length}):\n${violations.join('\n')}`,
  );
});

test('Скрипты context-save (gather.mjs, index.mjs, measure-cost.mjs) работают на Windows 11 с кириллицей, Chain/seq и лимитом <= 200 символов в INDEX.md', () => {
  const scriptsDir = path.join(PLUGINS_ROOT, 'core-boosters', 'skills', 'context-save', 'scripts');
  const gatherScript = path.join(scriptsDir, 'gather.mjs');
  const indexScript = path.join(scriptsDir, 'index.mjs');
  const costScript = path.join(scriptsDir, 'measure-cost.mjs');

  assert.equal(fs.existsSync(gatherScript), true);
  assert.equal(fs.existsSync(indexScript), true);
  assert.equal(fs.existsSync(costScript), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-win11-'));
  try {
    const handoffDir = path.join(tmp, 'docs', 'handoffs');
    fs.mkdirSync(handoffDir, { recursive: true });

    const hf1 = path.join(handoffDir, '20261125-120000-auth-flow-step1.md');
    fs.writeFileSync(
      hf1,
      [
        '---',
        'status: in-progress',
        'title: "Первый шаг цепочки"',
        'chain: "auth-flow"',
        'seq: 1',
        'branch: "main"',
        '---',
        '# Первый шаг цепочки',
        '**Chain:** `auth-flow` seq `1`',
        '## 4. План следующих шагов по порядку (Remaining Work)',
        '1. Open. Проверить токен обновления. (path read)',
        '## 5. Важные детали и открытые вопросы',
        'Нет',
      ].join('\n'),
      'utf8',
    );

    const longTopic =
      'Очень длинная русская тема эстафеты для проверки точной обрезки кодовых точек кириллицы без переполнения лимита индекса';
    const longNext =
      'Проверить перехватчик остановки текущей задачи и переключение в новую чистую сессию проекта без потери контекста';
    const idxOut = execFileSync(
      process.execPath,
      [indexScript, hf1, 'auth-flow', '1', '2026-11-25', 'IN PROGRESS', longTopic, longNext],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.match(idxOut, /HANDOFF_LINES: 13/);

    const indexPath = path.join(handoffDir, 'INDEX.md');
    assert.equal(fs.existsSync(indexPath), true);
    const indexLines = fs
      .readFileSync(indexPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.startsWith('- ['));
    assert.equal(indexLines.length, 1);
    assert.ok(Array.from(indexLines[0]).length <= 200, 'Строка INDEX.md обязана быть <= 200 символов');

    const gatherOut = execFileSync(
      process.execPath,
      [gatherScript, '--root', tmp, '--tag', 'auth-flow'],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.match(gatherOut, /INDEX: .* \(1 entries\)/);
    assert.match(gatherOut, /PARENT_SUGGESTED: 20261125-120000-auth-flow-step1\.md/);
    assert.match(gatherOut, /NEXT_SEQ_SUGGESTED: 2/);
    assert.match(gatherOut, /Проверить токен обновления/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Все активные SKILL.md помещаются в одиночный вызов read_file (<= 46 080 байт и <= 800 строк), а дубль humanizer-ru убран из .agents/skills', () => {
  const agentsSkillsRoot = path.join(os.homedir(), '.agents', 'skills');
  const roots = [PLUGINS_ROOT, agentsSkillsRoot].filter((d) => fs.existsSync(d));
  const oversized = [];

  function findSkillMdFiles(dir) {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'synced') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        out.push(...findSkillMdFiles(full));
      } else if (ent.isFile() && ent.name === 'SKILL.md') {
        out.push(full);
      }
    }
    return out;
  }

  for (const root of roots) {
    for (const skillMd of findSkillMdFiles(root)) {
      const buf = fs.readFileSync(skillMd);
      const linesCount = buf.toString('utf8').split(/\r?\n/).length;
      if (buf.length > 46_080 || linesCount > 800) {
        oversized.push(`${skillMd} (${buf.length} байт, ${linesCount} строк)`);
      }
    }
  }

  assert.equal(
    oversized.length,
    0,
    `Найдены SKILL.md, превышающие лимит одиночного чтения read_file (46 080 байт / 800 строк):\n${oversized.join('\n')}`,
  );

  assert.equal(
    fs.existsSync(path.join(agentsSkillsRoot, 'humanizer-ru', 'SKILL.md')),
    false,
    'Дублирующаяся копия humanizer-ru должна быть убрана из .agents/skills, чтобы оставался единый эталон в плагине core-boosters',
  );
  assert.equal(
    fs.existsSync(path.join(PLUGINS_ROOT, 'core-boosters', 'skills', 'humanizer-ru', 'SKILL.md')),
    true,
    'Эталонный humanizer-ru обязан присутствовать в плагине core-boosters',
  );
});
