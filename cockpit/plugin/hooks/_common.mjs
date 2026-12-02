import fs from 'node:fs';
import path from 'node:path';
import { ensureDirSync, resolveDataDir } from '../src/state/atomic-json.mjs';
import { resolveBrainDir, resolveTranscriptPath } from '../src/telemetry/reader.mjs';

/**
 * Синхронно читает и парсит JSON-полезную нагрузку хука из stdin.
 */
export function readHookStdin() {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    if (!raw || !raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Выводит JSON-ответ хука в stdout.
 */
export function writeHookStdout(obj) {
  process.stdout.write(`${JSON.stringify(obj ?? {})}\n`);
}

/**
 * Пишет необработанную ошибку хука в PLUGIN_DATA/hooks_errors.log без прерывания ответа.
 */
export function logHookError(dataDir, hookName, err) {
  try {
    ensureDirSync(dataDir);
    const logPath = path.join(dataDir, 'hooks_errors.log');
    const msg = err instanceof Error ? `${err.message}\n${err.stack || ''}` : String(err);
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [${hookName}] ${msg}\n`, 'utf8');
  } catch {
    // ошибка логирования никогда не должна ронять хук
  }
}

/**
 * Определяет путь к transcript.jsonl из payload.transcriptPath или brainDir + conversationId.
 */
export function resolveHookTranscriptPath(payload, env = process.env) {
  const direct = String(payload?.transcriptPath || '').trim();
  if (direct && fs.existsSync(direct)) {
    return direct;
  }
  const convId = String(payload?.conversationId || '').trim();
  if (!convId) return null;
  return resolveTranscriptPath(resolveBrainDir(env), convId);
}

/**
 * Читает все валидные JSON-строки журнала (для быстрых одноразовых проверок в хуках).
 */
export function readTranscriptLinesRaw(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }
  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const steps = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') {
        steps.push({ lineIdx: i, step: obj });
      }
    } catch {
      // битые строки игнорируются
    }
  }
  return steps;
}

/**
 * Безопасный запуск хука с гарантированным exit code 0 и валидным JSON-ответом при любых сбоях.
 */
export function runHookSafely(hookName, fallbackOutput, handler) {
  const dataDir = resolveDataDir([], process.env);
  try {
    const payload = readHookStdin();
    const result = handler(payload, { dataDir, env: process.env });
    writeHookStdout(result && typeof result === 'object' ? result : fallbackOutput);
  } catch (err) {
    logHookError(dataDir, hookName, err);
    writeHookStdout(fallbackOutput);
  }
}
