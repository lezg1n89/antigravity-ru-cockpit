#!/usr/bin/env node
/**
 * Дописывает одну строку эстафеты в INDEX.md (строго <= 200 символов с учётом кириллицы)
 * без загрузки INDEX.md в память модели и печатает число строк файла хэндоффа.
 *
 * Использование:
 *   node index.mjs "<HANDOFF_PATH>" "<CHAIN_TAG>" <SEQ> "<YYYY-MM-DD>" "<STATUS>" "<TOPIC>" "<NEXT>"
 */
import fs from 'node:fs';
import path from 'node:path';

const LIMIT = 200;

function toChars(str) {
  return Array.from(String(str || ''));
}

function clip(str, maxChars) {
  const normalized = String(str || '').replace(/\s+/g, ' ').trim();
  const chars = toChars(normalized);
  if (chars.length <= maxChars) return normalized;
  if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join('');
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 7) {
    console.error(
      'Usage: node index.mjs "<HANDOFF_PATH>" "<CHAIN_TAG>" <SEQ> "<YYYY-MM-DD>" "<STATUS>" "<TOPIC>" "<NEXT>"',
    );
    process.exit(1);
  }

  const [handoffPathRaw, tag, seq, date, status, topic, nextAction] = args;
  const handoffPath = path.resolve(handoffPathRaw);
  if (!fs.existsSync(handoffPath) || !fs.statSync(handoffPath).isFile()) {
    console.error(`ERROR: handoff file not found: ${handoffPath}`);
    process.exit(1);
  }

  const fileName = path.basename(handoffPath);
  const indexPath = path.join(path.dirname(handoffPath), 'INDEX.md');

  const buildLine = (t, nx) =>
    `- [${tag} seq ${seq} · ${t}](${fileName}) · ${date}; ${status}; далее: ${nx}`;

  const fixedLen = toChars(buildLine('', '')).length;
  const room = Math.max(LIMIT - fixedLen, 20);
  const topicCharsLen = toChars(String(topic || '').replace(/\s+/g, ' ').trim()).length;
  const nextCharsLen = toChars(String(nextAction || '').replace(/\s+/g, ' ').trim()).length;

  const tBudget = Math.min(topicCharsLen, Math.max(Math.floor(room / 2), room - nextCharsLen));
  const clippedTopic = clip(topic, tBudget);
  const clippedNext = clip(nextAction, room - toChars(clippedTopic).length);
  const line = buildLine(clippedTopic, clippedNext);

  const isNew = !fs.existsSync(indexPath);
  const prefix = isNew ? '# Индекс эстафет (Handoff Index)\n\n' : '';
  fs.appendFileSync(indexPath, `${prefix}${line}\n`, 'utf8');

  const rawHandoff = fs.readFileSync(handoffPath, 'utf8');
  const lineCount = rawHandoff === '' ? 0 : rawHandoff.replace(/\r?\n$/, '').split(/\r?\n/).length;
  const charCount = toChars(line).length;

  console.log(`INDEX: ${isNew ? 'created ' : ''}${indexPath.replace(/\\/g, '/')}`);
  console.log(`APPENDED (${charCount} chars): ${line}`);
  console.log(`HANDOFF_LINES: ${lineCount}`);
  if (lineCount > 250) {
    console.log(`WARNING: handoff exceeds 250-line ceiling (${lineCount} lines).`);
  }
}

main();
