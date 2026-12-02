#!/usr/bin/env node
/**
 * Утилита разработчика: замеряет реальную стоимость создания и чтения хэндоффов
 * по журналам Antigravity (~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl).
 * Навык в обычной работе эту утилиту НЕ вызывает.
 *
 * Использование:
 *   node measure-cost.mjs [--since YYYY-MM-DD] [--brain "<path>"]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function parseArgs(argv) {
  let since = '';
  let brainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--since' && argv[i + 1]) since = String(argv[++i]).trim();
    else if (argv[i] === '--brain' && argv[i + 1]) brainDir = path.resolve(argv[++i]);
  }
  return { since, brainDir };
}

function median(sorted) {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function showMetric(name, values) {
  const sorted = [...values].sort((a, b) => a - b);
  const med = Math.round(median(sorted)).toLocaleString('en-US');
  const p90 = Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))]).toLocaleString('en-US');
  const max = Math.round(sorted[sorted.length - 1]).toLocaleString('en-US');
  console.log(`  ${name.padEnd(16)} median ${med.padStart(12)}   p90 ${p90.padStart(12)}   max ${max.padStart(12)}`);
}

const HANDOFF_TRIGGER_RE = /(context-save|\/handoff|сделать хэндофф|сохрани контекст|сохранение контекста)/i;
const ONBOARD_TRIGGER_RE = /(context-restore|docs[\\/]handoffs[\\/]|_global-handoffs[\\/]|HANDOFF_)/i;

function main() {
  const { since, brainDir } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(brainDir)) {
    console.log(`Brain directory not found: ${brainDir}`);
    return;
  }

  const making = [];
  const onboard = [];

  for (const convDir of fs.readdirSync(brainDir, { withFileTypes: true })) {
    if (!convDir.isDirectory()) continue;
    const tf = path.join(brainDir, convDir.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;

    let lines = [];
    try {
      lines = fs.readFileSync(tf, 'utf8').split(/\r?\n/).filter(Boolean);
    } catch {
      continue;
    }

    const steps = [];
    let hasExplicitUser = false;
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        steps.push(obj);
        if (String(obj.source || '').toUpperCase() === 'USER_EXPLICIT') {
          hasExplicitUser = true;
        }
      } catch {
        // skip malformed line
      }
    }
    if (!hasExplicitUser || steps.length === 0) continue;

    // 1. MAKING: от запроса пользователя на хэндофф до следующего USER_EXPLICIT
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const isUser = String(s.source || '').toUpperCase() === 'USER_EXPLICIT' && String(s.type || '').toUpperCase() === 'USER_INPUT';
      if (!isUser) continue;
      if (since && String(s.created_at || '') < since) continue;
      if (!HANDOFF_TRIGGER_RE.test(String(s.content || ''))) continue;

      const planners = [];
      for (let j = i + 1; j < steps.length; j++) {
        const s2 = steps[j];
        if (String(s2.source || '').toUpperCase() === 'USER_EXPLICIT' && String(s2.type || '').toUpperCase() === 'USER_INPUT') {
          break;
        }
        if (String(s2.type || '').toUpperCase() === 'PLANNER_RESPONSE') {
          planners.push(s2);
        }
      }
      if (planners.length > 0) {
        const firstCtx =
          (Number(planners[0].input_tokens) || 0) +
          (Number(planners[0].cache_read_tokens) || 0) +
          (Number(planners[0].output_tokens) || 0);
        const outSum = planners.reduce((acc, p) => acc + (Number(p.output_tokens) || 0), 0);
        const cacheSum = planners.reduce((acc, p) => acc + (Number(p.cache_read_tokens) || 0), 0);
        making.push([firstCtx, planners.length, outSum, cacheSum]);
      }
    }

    // 2. ONBOARD: сессии, где первый запрос человека или SessionStart открывает эстафету
    const firstUserIdx = steps.findIndex(
      (s) => String(s.source || '').toUpperCase() === 'USER_EXPLICIT' && String(s.type || '').toUpperCase() === 'USER_INPUT',
    );
    if (firstUserIdx >= 0) {
      const headChunk = steps
        .slice(0, firstUserIdx + 1)
        .map((s) => String(s.content || ''))
        .join('\n');
      const ts = String(steps[firstUserIdx].created_at || '');
      if ((!since || ts >= since) && ONBOARD_TRIGGER_RE.test(headChunk)) {
        const planners = [];
        for (let j = firstUserIdx + 1; j < steps.length; j++) {
          const s2 = steps[j];
          if (String(s2.source || '').toUpperCase() === 'USER_EXPLICIT' && String(s2.type || '').toUpperCase() === 'USER_INPUT') {
            break;
          }
          if (String(s2.type || '').toUpperCase() === 'PLANNER_RESPONSE') {
            planners.push(s2);
          }
        }
        if (planners.length > 0) {
          const startCtx =
            (Number(planners[0].input_tokens) || 0) +
            (Number(planners[0].cache_read_tokens) || 0) +
            (Number(planners[0].output_tokens) || 0);
          const endLast = planners[planners.length - 1];
          const endCtx =
            (Number(endLast.input_tokens) || 0) +
            (Number(endLast.cache_read_tokens) || 0) +
            (Number(endLast.output_tokens) || 0);
          onboard.push([startCtx, endCtx]);
        }
      }
    }
  }

  console.log(`MAKING handoff: n=${making.length}${since ? ` since ${since}` : ''}`);
  if (making.length > 0) {
    ['ctx at start', 'turns', 'output tokens', 'cache_read sum'].forEach((label, idx) => {
      showMetric(label, making.map((m) => m[idx]));
    });
  }
  console.log(`ONBOARD after relay: n=${onboard.length}${since ? ` since ${since}` : ''}`);
  if (onboard.length > 0) {
    showMetric('ctx end', onboard.map((o) => o[1]));
    showMetric('growth', onboard.map((o) => o[1] - o[0]));
  }
}

main();
