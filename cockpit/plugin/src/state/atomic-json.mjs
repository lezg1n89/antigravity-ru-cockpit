import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Создаёт каталог рекурсивно, если он ещё не существует.
 */
export function ensureDirSync(dirPath) {
  if (!dirPath) return;
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * Безопасное чтение JSON-файла в кодировке UTF-8.
 * При отсутствии файла или повреждении JSON возвращает копию fallback.
 */
export function readJsonSafe(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw || !raw.trim()) {
      return structuredClone(fallback);
    }
    return JSON.parse(raw);
  } catch {
    return structuredClone(fallback);
  }
}

/**
 * Короткая синхронная пауза для повторной попытки rename на Windows при кратковременной блокировке файла.
 */
function sleepSyncMs(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.wait(view, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback busy wait
    }
  }
}

/**
 * Атомарная запись JSON: сначала во временный файл *.tmp.<pid>..., затем fs.renameSync.
 * Исключает чтение полузаписанного JSON параллельным процессом.
 */
export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  ensureDirSync(dir);

  const unique = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${filePath}.tmp.${unique}`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;

  fs.writeFileSync(tmpPath, serialized, 'utf8');

  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
        sleepSyncMs(15 * (attempt + 1));
        continue;
      }
      break;
    }
  }

  try {
    fs.unlinkSync(tmpPath);
  } catch {
    // ignore cleanup error
  }
  throw lastErr;
}

/**
 * Безопасная дозапись одной JSON-строки в конец .jsonl файла.
 */
export function appendJsonlSafe(filePath, record) {
  ensureDirSync(path.dirname(filePath));
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}

/**
 * Подсчёт событий в .jsonl файле (с опциональной фильтрацией по conversationId).
 */
export function readJsonlEventsSafe(filePath, conversationId = null) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    const items = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (!conversationId || parsed.conversationId === conversationId) {
          items.push(parsed);
        }
      } catch {
        // пропускаем битые строки журнала
      }
    }
    return items;
  } catch {
    return [];
  }
}

/**
 * Определение каталога хранения PLUGIN_DATA.
 */
export function resolveDataDir(argv = process.argv, env = process.env) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) return path.resolve(val);
    } else if (arg.startsWith('--data_dir=')) {
      const val = arg.slice('--data_dir='.length).trim();
      if (val) return path.resolve(val);
    } else if ((arg === '--data-dir' || arg === '--data_dir') && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
  }
  if (env.PLUGIN_DATA && env.PLUGIN_DATA.trim()) {
    return path.resolve(env.PLUGIN_DATA.trim());
  }
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'antigravity-ru-cockpit');
}
