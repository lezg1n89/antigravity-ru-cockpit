import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CLIPBOARD_LOCKED_RE =
  /(openclipboard|clipbrd_e_cant_open|access\s+is\s+denied|access\s+denied|отказано\s+в\s+доступе|0x800401d0|0x80070005|externalexception)/i;

/**
 * Копирует проверенный локальный путь каталога в системный буфер обмена Windows 11.
 * Передаёт значение строго через переменную окружения AGY_CLIP_PATH для защиты от инъекций
 * и сохранения кириллицы и пробелов в UTF-16LE.
 * При заблокированном экране Windows (LogonUI.exe / Access denied в OpenClipboard)
 * возвращает безопасный код причины CLIPBOARD_LOCKED без падения сервера.
 */
export function copyPathToClipboard(targetPath, options = {}) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    return {
      ok: false,
      reasonCode: 'EMPTY_PATH',
      error: 'Не указан путь к папке проекта.',
    };
  }

  const resolved = path.resolve(targetPath.trim());
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return {
      ok: false,
      reasonCode: 'PATH_NOT_FOUND',
      error: `Путь не найден на диске: ${resolved}`,
    };
  }

  if (!stat.isDirectory()) {
    return {
      ok: false,
      reasonCode: 'NOT_A_DIRECTORY',
      error: `Указанный путь не является каталогом: ${resolved}`,
    };
  }

  const execFn = options.execFileSync || execFileSync;
  try {
    execFn(
      'powershell.exe',
      ['-NoProfile', '-Command', 'Set-Clipboard -Value $env:AGY_CLIP_PATH'],
      {
        env: {
          ...process.env,
          AGY_CLIP_PATH: resolved,
        },
        windowsHide: true,
        timeout: 5000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    return {
      ok: true,
      copiedPath: resolved,
    };
  } catch (err) {
    const rawDetail = `${err?.stderr || ''}\n${err?.message || String(err)}`;
    if (CLIPBOARD_LOCKED_RE.test(rawDetail)) {
      return {
        ok: false,
        reasonCode: 'CLIPBOARD_LOCKED',
        targetPath: resolved,
        error:
          'Буфер обмена временно недоступен (экран Windows заблокирован или буфер занят другим приложением). Разблокируйте экран и повторите копирование.',
      };
    }
    return {
      ok: false,
      reasonCode: 'CLIPBOARD_ERROR',
      targetPath: resolved,
      error: `Не удалось скопировать путь в буфер обмена: ${err?.message || String(err)}`,
    };
  }
}
