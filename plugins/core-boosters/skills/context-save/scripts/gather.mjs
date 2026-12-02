#!/usr/bin/env node
/**
 * Сборщик состояния для хэндоффа за ОДИН вызов (Windows 11 / кроссплатформенный Node.js, UTF-8).
 * Использование:
 *   node gather.mjs [chain_tag] [--root "<ProjectRoot>"] [--tag "<chain_tag>"]
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.stdout.setDefaultEncoding) {
  process.stdout.setDefaultEncoding('utf8');
}

function parseArgs(argv) {
  let rootArg = '';
  let tagArg = '';
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || '').trim();
    if (a === '--root' && argv[i + 1]) {
      rootArg = String(argv[++i]).trim();
    } else if (a === '--tag' && argv[i + 1]) {
      tagArg = String(argv[++i]).trim();
    } else if (!a.startsWith('--') && !tagArg) {
      tagArg = a;
    }
  }
  return { rootArg, tagArg };
}

function runGit(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  } catch {
    return '';
  }
}

function formatLocalNow() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const yyyy = now.getFullYear();
  const mm = pad(now.getMonth() + 1);
  const dd = pad(now.getDate());
  const hh = pad(now.getHours());
  const mi = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  const tzMin = -now.getTimezoneOffset();
  const sign = tzMin >= 0 ? '+' : '-';
  const tzH = pad(Math.floor(Math.abs(tzMin) / 60));
  const tzM = pad(Math.abs(tzMin) % 60);
  return {
    dateOnly: `${yyyy}-${mm}-${dd}`,
    tsPrefix: `${yyyy}${mm}${dd}-${hh}${mi}${ss}`,
    iso: `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}${sign}${tzH}:${tzM}`,
  };
}

function extractHandoffMeta(filePath) {
  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return { chainTag: '', seq: 0, status: '', branch: '', isAuto: false, body: '' };
  }

  let chainTag = '';
  let seq = 0;
  let status = '';
  let branch = '';
  let isAuto = false;

  const fmMatch = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch && fmMatch[1]) {
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/);
      if (!kv) continue;
      const k = kv[1].toLowerCase();
      const v = kv[2].replace(/^['"]|['"]$/g, '').trim();
      if (k === 'chain') chainTag = v;
      else if (k === 'seq') seq = Number(v) || 0;
      else if (k === 'status') status = v;
      else if (k === 'branch') branch = v;
      else if (k === 'auto' && v.toLowerCase() === 'true') isAuto = true;
    }
  }

  const mdChain = raw.match(/^\*\*Chain:\*\*\s*`?([^`\r\n]+?)`?(?:\s+seq\s+`?(\d+)`?)?\s*$/m);
  if (mdChain) {
    if (!chainTag) {
      const cleaned = mdChain[1].trim();
      const innerSeq = cleaned.match(/^(.+?)\s+seq\s+`?(\d+)/i);
      if (innerSeq) {
        chainTag = innerSeq[1].replace(/`/g, '').trim();
        if (!seq) seq = Number(innerSeq[2]) || 0;
      } else {
        chainTag = cleaned;
      }
    }
    if (!seq && mdChain[2]) seq = Number(mdChain[2]) || 0;
  }

  if (!status) {
    const mdStatus = raw.match(/^\*\*Status:\*\*\s*(.+)$/m);
    if (mdStatus) status = mdStatus[1].trim();
  }

  if (/^\*\*Auto:\*\*\s*true\b/im.test(raw)) {
    isAuto = true;
  }

  return { chainTag, seq, status, branch, isAuto, raw };
}

function extractNextStepsSection(rawText) {
  if (!rawText) return [];
  const lines = rawText.split(/\r?\n/);
  const headingRe = /^#{2,3}\s+(?:Where We['’]?re Going|Куда идём дальше|(?:\d+\.\s*)?План следующих шагов)/i;
  let inside = false;
  const out = [];
  for (const line of lines) {
    if (headingRe.test(line.trim())) {
      inside = true;
      continue;
    }
    if (inside && /^#{1,3}\s+/.test(line.trim())) {
      break;
    }
    if (inside && line.trim()) {
      out.push(line);
      if (out.length >= 15) break;
    }
  }
  return out;
}

function listHandoffFiles(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const tsRe = /^(\d{8}-\d{6})/;
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const name = ent.name;
    if (!name.toLowerCase().endsWith('.md')) continue;
    if (name.toUpperCase() === 'INDEX.MD') continue;
    const fullPath = path.join(dirPath, name);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(fullPath).mtimeMs;
    } catch {
      continue;
    }
    const tsMatch = name.match(tsRe);
    files.push({
      name,
      fullPath,
      tsKey: tsMatch ? tsMatch[1] : '',
      mtimeMs,
    });
  }
  files.sort((a, b) => {
    if (a.tsKey && b.tsKey && a.tsKey !== b.tsKey) return b.tsKey.localeCompare(a.tsKey);
    if (a.tsKey && !b.tsKey) return -1;
    if (!a.tsKey && b.tsKey) return 1;
    return b.mtimeMs - a.mtimeMs;
  });
  return files;
}

function main() {
  const { rootArg, tagArg } = parseArgs(process.argv.slice(2));
  const candidateDir = rootArg ? path.resolve(rootArg) : process.cwd();
  const gitTop = runGit(candidateDir, ['rev-parse', '--show-toplevel']);
  const timeInfo = formatLocalNow();

  let projectRoot = '';
  let handoffDir = '';

  if (gitTop) {
    projectRoot = path.resolve(gitTop);
    const branch = runGit(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'HEAD';
    const head = runGit(projectRoot, ['rev-parse', '--short', 'HEAD']) || 'none';
    const tagsRaw = runGit(projectRoot, ['tag', '--sort=-creatordate']);
    const latestVTag =
      tagsRaw
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => /^v\d/.test(s)) || '';

    console.log(`ROOT: ${projectRoot.replace(/\\/g, '/')}`);
    console.log(`BRANCH: ${branch}`);
    console.log(`HEAD: ${head}`);
    console.log(`LATEST_V_TAG: ${latestVTag}`);
    console.log('--- recent commits');
    const logOut = runGit(projectRoot, ['log', '--oneline', '-15']);
    if (logOut) console.log(logOut);
    console.log('--- uncommitted (first 30)');
    const statusOut = runGit(projectRoot, ['status', '-s']);
    if (statusOut) {
      console.log(statusOut.split(/\r?\n/).slice(0, 30).join('\n'));
    }
    console.log('--- diff stat');
    const diffUnstaged = runGit(projectRoot, ['diff', '--stat']);
    const diffStaged = runGit(projectRoot, ['diff', '--cached', '--stat']);
    const tailLine = (s) => (s ? s.split(/\r?\n/).slice(-1)[0] : '');
    if (diffUnstaged) console.log(`unstaged: ${tailLine(diffUnstaged)}`);
    if (diffStaged) console.log(`staged: ${tailLine(diffStaged)}`);

    handoffDir = path.join(projectRoot, 'docs', 'handoffs');
  } else {
    const localDocsHandoffs = path.join(candidateDir, 'docs', 'handoffs');
    if (rootArg && fs.existsSync(candidateDir)) {
      projectRoot = candidateDir;
      handoffDir = localDocsHandoffs;
      console.log(`ROOT: ${projectRoot.replace(/\\/g, '/')}`);
      console.log('NOT_GIT: yes (using workspace docs/handoffs)');
    } else {
      projectRoot = 'global';
      handoffDir = path.join(os.homedir(), '.gemini', 'antigravity', 'scratch', '_global-handoffs');
      console.log('ROOT: global');
      console.log('NOT_GIT: yes (using fallback _global-handoffs)');
    }
    console.log('BRANCH: none');
    console.log('HEAD: none');
  }

  const dirExists = fs.existsSync(handoffDir);
  console.log(
    `HANDOFF_DIR: ${handoffDir.replace(/\\/g, '/')}${dirExists ? '' : ' (does not exist yet - create on write)'}`,
  );
  console.log(`DATE_TODAY: ${timeInfo.dateOnly}`);
  console.log(`TIMESTAMP_PREFIX: ${timeInfo.tsPrefix}`);
  console.log(`ISO_TIMESTAMP: ${timeInfo.iso}`);
  console.log(`FRESH_STANDALONE_TAG: standalone-${crypto.randomBytes(4).toString('hex')}`);

  if (dirExists) {
    const files = listHandoffFiles(handoffDir);
    console.log('--- newest handoffs (max 5): file | chain | status | branch');
    for (const f of files.slice(0, 5)) {
      const meta = extractHandoffMeta(f.fullPath);
      const chainLabel = meta.chainTag
        ? `${meta.chainTag}${meta.seq ? ` seq ${meta.seq}` : ''}`
        : '-';
      console.log(`${f.name} | ${chainLabel} | ${meta.status || '-'} | ${meta.branch || '-'}`);
    }

    const indexPath = path.join(handoffDir, 'INDEX.md');
    if (fs.existsSync(indexPath)) {
      const idxRaw = fs.readFileSync(indexPath, 'utf8');
      const count = idxRaw.split(/\r?\n/).filter((l) => /^-\s+\[/.test(l)).length;
      console.log(`INDEX: ${indexPath.replace(/\\/g, '/')} (${count} entries)`);
    } else {
      console.log('INDEX: none');
    }

    if (tagArg) {
      console.log(`--- chain candidates for '${tagArg}' (auto-handoffs excluded), by seq ascending`);
      const candidates = [];
      for (const f of files) {
        const meta = extractHandoffMeta(f.fullPath);
        if (meta.isAuto) continue;
        if (meta.chainTag && meta.chainTag.toLowerCase() === tagArg.toLowerCase()) {
          candidates.push({ ...f, ...meta });
        }
      }
      candidates.sort((a, b) => (a.seq || 0) - (b.seq || 0));

      if (candidates.length === 0) {
        console.log('none');
      } else {
        for (const c of candidates) {
          console.log(`${c.name} | ${c.chainTag} seq ${c.seq || 1} | ${c.status || '-'}`);
        }
        const last = candidates[candidates.length - 1];
        console.log(`PARENT_SUGGESTED: ${last.name}`);
        console.log(`NEXT_SEQ_SUGGESTED: ${(last.seq || 1) + 1}`);
        console.log(`--- newest candidate next steps (max 15 lines): ${last.name}`);
        const excerpt = extractNextStepsSection(last.raw);
        if (excerpt.length > 0) {
          console.log(excerpt.join('\n'));
        }
      }
    }
  }
}

main();
