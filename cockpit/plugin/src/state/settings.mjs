import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './atomic-json.mjs';

export const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  handoffThresholdPct: 70,
  snoozeStepPct: 10,
  pollIntervalMs: 2000,
  autoOpenInNewSession: true,
});

export const MIN_THRESHOLD_PCT = 20;
export const MAX_THRESHOLD_PCT = 95;

export function clampThresholdPct(value, fallback = DEFAULT_SETTINGS.handoffThresholdPct) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(MIN_THRESHOLD_PCT, Math.min(MAX_THRESHOLD_PCT, Math.round(num)));
}

export function getSettingsPath(dataDir) {
  return path.join(dataDir, 'settings.json');
}

export function loadSettings(dataDir) {
  const stored = readJsonSafe(getSettingsPath(dataDir), {});
  const obj = stored && typeof stored === 'object' ? stored : {};
  const poll = Number(obj.pollIntervalMs);
  const snooze = Number(obj.snoozeStepPct);
  return {
    version: 1,
    handoffThresholdPct: clampThresholdPct(obj.handoffThresholdPct, DEFAULT_SETTINGS.handoffThresholdPct),
    snoozeStepPct: Number.isFinite(snooze) ? Math.max(5, Math.min(30, Math.round(snooze))) : DEFAULT_SETTINGS.snoozeStepPct,
    pollIntervalMs: Number.isFinite(poll) ? Math.max(1000, Math.min(15000, Math.round(poll))) : DEFAULT_SETTINGS.pollIntervalMs,
    autoOpenInNewSession: obj.autoOpenInNewSession !== false,
  };
}

export function saveSettings(dataDir, patch = {}) {
  const current = loadSettings(dataDir);
  const next = {
    version: 1,
    handoffThresholdPct:
      patch.handoffThresholdPct !== undefined
        ? clampThresholdPct(patch.handoffThresholdPct, current.handoffThresholdPct)
        : current.handoffThresholdPct,
    snoozeStepPct:
      patch.snoozeStepPct !== undefined && Number.isFinite(Number(patch.snoozeStepPct))
        ? Math.max(5, Math.min(30, Math.round(Number(patch.snoozeStepPct))))
        : current.snoozeStepPct,
    pollIntervalMs:
      patch.pollIntervalMs !== undefined && Number.isFinite(Number(patch.pollIntervalMs))
        ? Math.max(1000, Math.min(15000, Math.round(Number(patch.pollIntervalMs))))
        : current.pollIntervalMs,
    autoOpenInNewSession:
      patch.autoOpenInNewSession !== undefined ? Boolean(patch.autoOpenInNewSession) : current.autoOpenInNewSession,
  };
  writeJsonAtomic(getSettingsPath(dataDir), next);
  return next;
}
