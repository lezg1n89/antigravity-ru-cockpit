/**
 * Парсер трёхуровневой шкалы моделей конца 2026 года и уровней эффорта по-русски (F-08).
 *
 * Ступень 1 (flagship): Gemini 4 Carbon, Claude Fable 5.2, Claude Opus 5.5
 * Ступень 2 (coder): Gemini 4 Neon, Gemini 4 Argon, Claude Sonnet 5.5
 * Ступень 3 (junior_forbidden): уровень Haiku 5.5 (Hydrogen / Flash / Flash Lite / Haiku),
 *           исключение isAllowedJunior === true только для встроенного браузерного агента browser.
 */

export const JUNIOR_MODEL_RE = /(^flash$|^flash_lite$|hydrogen|flash|haiku)/i;
export const ALLOWED_HIGH_HYDROGEN_RE = /^gemini[-_\s]*4[-_\s]*hydrogen(?:[-_\s]*tiered)?[-_\s]*(high|xhigh)$/i;

export const EFFORT_LABELS = {
  xhigh: 'Макс. (XHigh)',
  high: 'Высокий',
  medium: 'Средний',
  low: 'Низкий',
  standard: 'Стандарт',
  starting: 'Старт...',
};

export function isJuniorModel(modelName) {
  const s = String(modelName || '').trim();
  if (ALLOWED_HIGH_HYDROGEN_RE.test(s)) {
    return false;
  }
  return JUNIOR_MODEL_RE.test(s);
}

/**
 * Форматирует неизвестную будущую модель разбиением по дефису/подчёркиванию с заглавных букв
 * (например: "gemini-5-ultra" -> "Gemini 5 Ultra").
 */
export function formatUnknownModelName(baseName) {
  const cleaned = String(baseName || '').trim();
  if (!cleaned) return 'Неизвестная модель';
  return cleaned
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^\d+(?:\.\d+)*$/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join(' ');
}

function extractEffortSuffix(rawLower) {
  const patterns = [
    { re: /(?:[-_\s]+|\()xhigh\)?$/i, key: 'xhigh', label: EFFORT_LABELS.xhigh },
    { re: /(?:[-_\s]+|\()high\)?$/i, key: 'high', label: EFFORT_LABELS.high },
    { re: /(?:[-_\s]+|\()medium\)?$/i, key: 'medium', label: EFFORT_LABELS.medium },
    { re: /(?:[-_\s]+|\()low\)?$/i, key: 'low', label: EFFORT_LABELS.low },
  ];

  for (const { re, key, label } of patterns) {
    if (re.test(rawLower)) {
      const base = rawLower.replace(re, '').replace(/[-_\s]+$/, '');
      return { base, effortKey: key, effortLabel: label, hasExplicitEffort: true };
    }
  }
  return { base: rawLower, effortKey: '', effortLabel: '', hasExplicitEffort: false };
}

function classifyModelBase(baseLower) {
  // Ступень 3: запрещённый младший уровень (Haiku 5.5 / Hydrogen / Flash)
  if (JUNIOR_MODEL_RE.test(baseLower)) {
    if (/^gemini[-_\s]*4[-_\s]*hydrogen/i.test(baseLower)) {
      return { modelLabel: 'Gemini 4 Hydrogen', tier: 'junior_forbidden', isJunior: true };
    }
    if (/^gemini[-_\s]*3[-._\s]*8[-_\s]*flash/i.test(baseLower)) {
      return { modelLabel: 'Gemini 3.8 Flash', tier: 'junior_forbidden', isJunior: true };
    }
    if (/^claude[-_\s]*haiku[-_\s]*5[-._\s]*5/i.test(baseLower)) {
      return { modelLabel: 'Claude Haiku 5.5', tier: 'junior_forbidden', isJunior: true };
    }
    if (/^flash_lite$/i.test(baseLower)) {
      return { modelLabel: 'Flash Lite', tier: 'junior_forbidden', isJunior: true };
    }
    if (/^flash$/i.test(baseLower)) {
      return { modelLabel: 'Flash', tier: 'junior_forbidden', isJunior: true };
    }
    return { modelLabel: formatUnknownModelName(baseLower), tier: 'junior_forbidden', isJunior: true };
  }

  // Ступень 1: старшие архитектурные флагманы
  if (/^gemini[-_\s]*4[-_\s]*carbon/i.test(baseLower)) {
    return { modelLabel: 'Gemini 4 Carbon', tier: 'flagship', isJunior: false };
  }
  if (/^claude[-_\s]*fable[-_\s]*5[-._\s]*2/i.test(baseLower)) {
    return { modelLabel: 'Claude Fable 5.2', tier: 'flagship', isJunior: false };
  }
  if (/^claude[-_\s]*opus[-_\s]*5[-._\s]*5/i.test(baseLower)) {
    return { modelLabel: 'Claude Opus 5.5', tier: 'flagship', isJunior: false };
  }
  if (/^claude[-_\s]*(fable|opus)\b/i.test(baseLower)) {
    return { modelLabel: formatUnknownModelName(baseLower), tier: 'flagship', isJunior: false };
  }

  // Ступень 2: сильные агентные кодеры
  if (/^gemini[-_\s]*4[-_\s]*neon/i.test(baseLower)) {
    return { modelLabel: 'Gemini 4 Neon', tier: 'coder', isJunior: false };
  }
  if (/^gemini[-_\s]*4[-_\s]*argon/i.test(baseLower)) {
    return { modelLabel: 'Gemini 4 Argon', tier: 'coder', isJunior: false };
  }
  if (/^claude[-_\s]*sonnet[-_\s]*5[-._\s]*5/i.test(baseLower)) {
    return { modelLabel: 'Claude Sonnet 5.5', tier: 'coder', isJunior: false };
  }
  if (/^claude[-_\s]*sonnet\b/i.test(baseLower)) {
    return { modelLabel: formatUnknownModelName(baseLower), tier: 'coder', isJunior: false };
  }

  // Неизвестные будущие модели
  return {
    modelLabel: formatUnknownModelName(baseLower),
    tier: 'unknown',
    isJunior: false,
  };
}

/**
 * Разбирает строку модели и эффорт по спецификации tz/02 (F-08).
 */
export function parseModelAndEffort(rawModelString, fallbackRequestedModel = '', agentTypeName = '') {
  const raw = String(rawModelString || '').trim();
  const isBrowser = String(agentTypeName || '').trim().toLowerCase() === 'browser';

  if (!raw) {
    const fb = String(fallbackRequestedModel || '').trim();
    const isInherit = !fb || fb.toLowerCase() === 'inherit';
    if (isInherit) {
      return {
        modelLabel: 'Наследует старшую',
        effortLabel: EFFORT_LABELS.starting,
        effortKey: 'starting',
        tier: 'flagship',
        isJunior: false,
        isAllowedJunior: false,
        juniorBadge: '',
        rawModel: '',
      };
    }

    const fbJunior = isJuniorModel(fb);
    const fbAllowed = fbJunior && isBrowser;
    const fbClassified = classifyModelBase(extractEffortSuffix(fb.toLowerCase()).base);
    return {
      modelLabel: fb,
      effortLabel: EFFORT_LABELS.starting,
      effortKey: 'starting',
      tier: fbJunior ? 'junior_forbidden' : fbClassified.tier === 'unknown' ? 'flagship' : fbClassified.tier,
      isJunior: fbJunior,
      isAllowedJunior: fbAllowed,
      juniorBadge: fbJunior ? (fbAllowed ? 'Браузер: норма' : 'Уровень Haiku (запрещён)') : '',
      rawModel: '',
    };
  }

  const lower = raw.toLowerCase();
  const { base, effortKey, effortLabel, hasExplicitEffort } = extractEffortSuffix(lower);

  // Явно разрешённый в Рое исполнитель для механики: Gemini 4 Hydrogen (High / XHigh)
  if (ALLOWED_HIGH_HYDROGEN_RE.test(lower)) {
    return {
      modelLabel: 'Gemini 4 Hydrogen',
      effortLabel: effortLabel || EFFORT_LABELS.high,
      effortKey: effortKey || 'high',
      tier: 'coder',
      isJunior: false,
      isAllowedJunior: true,
      juniorBadge: '',
      rawModel: raw,
    };
  }

  const classified = classifyModelBase(base || lower);

  const isJunior = classified.isJunior || JUNIOR_MODEL_RE.test(lower);
  const isAllowedJunior = isJunior && isBrowser;
  const finalEffortLabel = hasExplicitEffort
    ? effortLabel
    : isJunior
      ? EFFORT_LABELS.standard
      : EFFORT_LABELS.medium;
  const finalEffortKey = hasExplicitEffort
    ? effortKey
    : isJunior
      ? 'standard'
      : 'medium';

  return {
    modelLabel: classified.modelLabel,
    effortLabel: finalEffortLabel,
    effortKey: finalEffortKey,
    tier: isJunior ? 'junior_forbidden' : classified.tier,
    isJunior,
    isAllowedJunior,
    juniorBadge: isJunior ? (isAllowedJunior ? 'Браузер: норма' : 'Уровень Haiku (запрещён)') : '',
    rawModel: raw,
  };
}
