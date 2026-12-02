import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const SYSTEM_SCAN_TTL_MS = 10_000;
export const STALLED_OUTPUT_MS = 120_000;
export const MAX_LOG_TAIL_BYTES = 32_768;

const PROTECTED_CMD_RE =
  /(language_server|sidecar_sdk|sidecars[\\/]cockpit|plugins[\\/]antigravity-ru-cockpit|antigravity-ru-cockpit[\\/]plugin|mcp_config|\\antigravity\\antigravity\.exe|electron\.exe|\\windows\\system32\\)/i;

const OFFICE_NAMES = new Set(['winword.exe', 'excel.exe', 'powerpnt.exe']);
const DEV_RUNTIME_NAMES = new Set(['node.exe', 'python.exe', 'pythonw.exe', 'deno.exe', 'bun.exe', 'uvicorn.exe']);

export function formatDurationRu(ms) {
  const sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec} с`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins} мин ${remSec} с` : `${mins} мин`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs} ч ${remMins} мин` : `${hrs} ч`;
}

function normalizePathForMatch(p) {
  if (typeof p !== 'string' || !p.trim()) return '';
  return path.resolve(p.trim()).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function safeReadTailLines(filePath, maxBytes = 4096) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return { exists: true, size: stat.size || 0, mtimeMs: stat.mtimeMs || 0, tailPreview: '' };
    }
    const start = Math.max(0, stat.size - maxBytes);
    const len = stat.size - start;
    const fd = fs.openSync(filePath, 'r');
    let text = '';
    try {
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(fd, buf, 0, len, start);
      text = buf.subarray(0, n).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    const nonEmptyLines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lastLine = nonEmptyLines.length > 0 ? nonEmptyLines[nonEmptyLines.length - 1].slice(0, 140) : '';
    return { exists: true, size: stat.size, mtimeMs: stat.mtimeMs, tailPreview: lastLine };
  } catch {
    return { exists: false, size: 0, mtimeMs: 0, tailPreview: '' };
  }
}

/**
 * Извлекает фоновые задачи и таймеры текущей беседы Antigravity из кэша TranscriptReader
 * и сопоставляет их с живыми логами .system_generated/tasks/task-<N>.log.
 */
export function buildSessionBackgroundTasks(entry, { brainDir = '', conversationId = '', nowMs = Date.now() } = {}) {
  const rawTasks = Array.isArray(entry?.backgroundTasks) ? entry.backgroundTasks : [];
  if (rawTasks.length === 0) return [];

  const convId = String(conversationId || entry?.conversationId || '').trim();
  const tasksDir = brainDir && convId ? path.join(brainDir, convId, '.system_generated', 'tasks') : '';

  const items = [];
  for (const t of rawTasks) {
    const shortId = String(t.shortId || '').trim();
    const logPath = tasksDir && shortId ? path.join(tasksDir, `${shortId}.log`) : '';
    const logMeta = logPath ? safeReadTailLines(logPath, 2048) : { exists: false, size: 0, mtimeMs: 0, tailPreview: '' };

    const status = t.status || 'running';
    const startedAtMs = Number(t.startedAtMs) || 0;
    const finishedAtMs = Number(t.finishedAtMs) || 0;
    const lastActivityMs = Math.max(logMeta.mtimeMs || 0, startedAtMs);
    const elapsedMs = startedAtMs > 0 ? Math.max(0, (finishedAtMs || nowMs) - startedAtMs) : 0;
    const silenceMs = status === 'running' && lastActivityMs > 0 ? Math.max(0, nowMs - lastActivityMs) : 0;
    const isStalledOutput = status === 'running' && !t.isDaemon && silenceMs >= STALLED_OUTPUT_MS;

    let statusShortLabel = 'работает';
    let statusLabel = 'Выполняется в фоне';
    let tone = 'running';

    if (status === 'running') {
      if (isStalledOutput) {
        statusShortLabel = `нет вывода ${formatDurationRu(silenceMs)}`;
        statusLabel = `Нет новых строк в журнале уже ${formatDurationRu(silenceMs)} (возможно зависла или ждёт ввода)`;
        tone = 'warn';
      } else if (t.isDaemon) {
        statusShortLabel = 'служба';
        statusLabel = `Фоновая служба работает ${formatDurationRu(elapsedMs)}`;
        tone = 'running';
      } else {
        statusShortLabel = elapsedMs >= 5000 ? `в фоне · ${formatDurationRu(elapsedMs)}` : 'в фоне';
        statusLabel = `Выполняется в фоне (${formatDurationRu(elapsedMs)})`;
        tone = 'running';
      }
    } else if (status === 'error') {
      statusShortLabel = t.exitCode !== null && t.exitCode !== undefined ? `ошибка (${t.exitCode})` : 'ошибка';
      statusLabel = 'Завершилась с ошибкой';
      tone = 'error';
    } else if (status === 'stopped') {
      statusShortLabel = 'остановлена';
      statusLabel = t.stopNote || 'Остановлена';
      tone = 'done';
    } else {
      statusShortLabel = 'готово';
      statusLabel = 'Завершена успешно';
      tone = 'done';
    }

    items.push({
      id: `task:${shortId || t.taskId}`,
      kind: 'bg_task',
      taskId: t.taskId || shortId,
      shortId,
      title: t.title || (t.kind === 'schedule' ? 'Фоновый таймер' : `Фоновая задача ${shortId}`),
      subtitle: logMeta.tailPreview || t.commandPreview || '',
      status,
      tone,
      statusShortLabel,
      statusLabel,
      isStalledOutput,
      isDaemon: Boolean(t.isDaemon),
      hasLog: logMeta.exists,
      logSizeBytes: logMeta.size,
      canStop: false,
      pid: null,
      port: null,
      openUrl: '',
      startedAtMs,
      lastActivityMs: finishedAtMs || lastActivityMs,
    });
  }

  // Сначала активные/предупреждения, затем недавние завершённые (максимум 6 завершённых)
  const active = items.filter((it) => it.status === 'running').sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  const finished = items
    .filter((it) => it.status !== 'running')
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs)
    .slice(0, 6);

  return [...active, ...finished];
}

function extractReadableScriptName(procName, commandLine) {
  const cmd = String(commandLine || '').trim();
  const base = String(procName || '').replace(/\.exe$/i, '');
  if (!cmd) return base || 'Процесс';

  const scriptMatch = cmd.match(/([^\s"'\\\/]+\.(?:mjs|cjs|js|ts|py|ps1))/i);
  if (scriptMatch && scriptMatch[1]) {
    return `${base} · ${scriptMatch[1]}`;
  }
  if (/\b(?:vite|next|nuxt|webpack|esbuild|astro|remix|uvicorn|gunicorn|flask|http\.server)\b/i.test(cmd)) {
    const toolMatch = cmd.match(/\b(vite|next|nuxt|webpack|esbuild|astro|remix|uvicorn|gunicorn|flask|http\.server)\b/i);
    return `${base} · ${toolMatch[1]}`;
  }
  return base || 'Процесс';
}

/**
 * Чистая детерминированная классификация сырых системных процессов Windows 11 и TCP-портов.
 * Жёстко защищает Antigravity, системные службы и видимые окна Word/Excel/PowerPoint с открытыми документами.
 */
export function classifySystemProcesses(
  rawProcesses = [],
  rawListeners = [],
  { workspacePath = '', ownPid = process.pid, ownPpid = process.ppid } = {},
) {
  const normWs = normalizePathForMatch(workspacePath);
  const wsFolderName = normWs ? path.basename(normWs) : '';

  const portsByPid = new Map();
  for (const l of Array.isArray(rawListeners) ? rawListeners : []) {
    const pid = Number(l?.pid ?? l?.OwningProcess);
    const port = Number(l?.port ?? l?.LocalPort);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) continue;
    if (!portsByPid.has(pid)) portsByPid.set(pid, []);
    const arr = portsByPid.get(pid);
    if (!arr.includes(port)) arr.push(port);
  }

  const results = [];

  for (const proc of Array.isArray(rawProcesses) ? rawProcesses : []) {
    const pid = Number(proc?.pid ?? proc?.ProcessId);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (pid === ownPid || pid === ownPpid) continue;

    const nameRaw = String(proc?.name ?? proc?.Name ?? '').trim();
    const nameLower = nameRaw.toLowerCase();
    const cmdLine = String(proc?.commandLine ?? proc?.CommandLine ?? '').trim();
    const cmdNorm = cmdLine.replace(/\\/g, '/').toLowerCase();
    const memMb = Math.max(0, Math.round((Number(proc?.workingSetBytes ?? proc?.WorkingSet64 ?? 0) || 0) / (1024 * 1024)));

    // Абсолютная защита служебных процессов Antigravity, Cockpit и ОС
    if (PROTECTED_CMD_RE.test(cmdLine)) continue;

    // 1. Детектор зависших безоконных копий Word / Excel / PowerPoint
    if (OFFICE_NAMES.has(nameLower)) {
      const hwnd = Number(proc?.mainWindowHandle ?? proc?.MainWindowHandle ?? 0) || 0;
      const winTitle = String(proc?.mainWindowTitle ?? proc?.MainWindowTitle ?? '').trim();
      // Жёсткий запрет трогать обычные открытые окна с живыми документами!
      if (hwnd !== 0 || winTitle.length > 0) {
        continue;
      }

      const appRu =
        nameLower === 'winword.exe' ? 'Word' : nameLower === 'excel.exe' ? 'Excel' : 'PowerPoint';
      results.push({
        id: `pid:${pid}`,
        kind: 'office_ghost',
        pid,
        port: null,
        openUrl: '',
        title: `Фоновый ${appRu} без окна (PID ${pid})`,
        subtitle: `Невидимый процесс (${memMb} МБ) может держать .docx/.xlsx заблокированным`,
        status: 'running',
        tone: 'warn',
        statusShortLabel: 'блокирует файл?',
        statusLabel: `Фоновый процесс ${appRu} без окна (часто остаётся после сбоя экспорта PDF)`,
        stopButtonLabel: 'Освободить файл',
        canStop: true,
        hasLog: false,
        memMb,
        lastActivityMs: Date.now(),
      });
      continue;
    }

    // 2. Локальные серверы разработки и процессы текущего проекта (node / python / deno / bun)
    if (!DEV_RUNTIME_NAMES.has(nameLower)) continue;

    const pidPorts = (portsByPid.get(pid) || []).sort((a, b) => a - b);
    const belongsToWorkspace = Boolean(normWs && cmdNorm.includes(normWs));
    const readableName = extractReadableScriptName(nameRaw, cmdLine);

    if (pidPorts.length > 0) {
      const primaryPort = pidPorts[0];
      const openUrl = `http://localhost:${primaryPort}`;
      const portsStr = pidPorts.slice(0, 3).map((p) => `:${p}`).join(', ');
      results.push({
        id: `pid:${pid}`,
        kind: 'dev_server',
        pid,
        port: primaryPort,
        openUrl,
        title: `${readableName} (${portsStr})`,
        subtitle: belongsToWorkspace
          ? `Локальный сервер проекта «${wsFolderName}» · ${memMb} МБ · PID ${pid}`
          : `Локальный сервер на порту ${primaryPort} · ${memMb} МБ · PID ${pid}`,
        status: 'running',
        tone: 'running',
        statusShortLabel: `localhost:${primaryPort}`,
        statusLabel: `Локальный веб-сервер доступен по адресу ${openUrl}`,
        stopButtonLabel: 'Остановить',
        canStop: true,
        hasLog: false,
        memMb,
        lastActivityMs: Date.now(),
      });
      continue;
    }

    if (belongsToWorkspace) {
      results.push({
        id: `pid:${pid}`,
        kind: 'project_proc',
        pid,
        port: null,
        openUrl: '',
        title: readableName,
        subtitle: `Процесс в папке проекта · ${memMb} МБ · PID ${pid}`,
        status: 'running',
        tone: 'running',
        statusShortLabel: 'работает',
        statusLabel: `Активный процесс внутри папки проекта (PID ${pid})`,
        stopButtonLabel: 'Остановить',
        canStop: true,
        hasLog: false,
        memMb,
        lastActivityMs: Date.now(),
      });
    }
  }

  return results;
}

const WIN_SCAN_PS_SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$cim = @(Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='python.exe' OR Name='pythonw.exe' OR Name='deno.exe' OR Name='bun.exe' OR Name='uvicorn.exe' OR Name='WINWORD.EXE' OR Name='EXCEL.EXE' OR Name='POWERPNT.EXE'" | Select-Object ProcessId, Name, CommandLine, WorkingSetSize)
$gpMap = @{}
foreach ($p in @(Get-Process -Name WINWORD, EXCEL, POWERPNT -ErrorAction SilentlyContinue)) {
  $gpMap[$p.Id] = @{ h = [int64]$p.MainWindowHandle; t = [string]$p.MainWindowTitle }
}
$procs = @()
foreach ($c in $cim) {
  $id = [int]$c.ProcessId
  $info = $gpMap[$id]
  $procs += [PSCustomObject]@{
    pid = $id
    name = [string]$c.Name
    commandLine = [string]$c.CommandLine
    workingSetBytes = [int64]$c.WorkingSetSize
    mainWindowHandle = if ($info) { $info.h } else { 0 }
    mainWindowTitle = if ($info) { $info.t } else { '' }
  }
}
$listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 1024 -and $_.LocalPort -le 65535 } | Select-Object @{N='port';E={[int]$_.LocalPort}}, @{N='pid';E={[int]$_.OwningProcess}})
@{ processes = $procs; listeners = $listeners } | ConvertTo-Json -Depth 4 -Compress
`;

/**
 * Асинхронный лёгкий сканер процессов и портов Windows 11 (не блокирует событийный цикл Node.js).
 */
export function scanWindowsProcessesRaw({ timeoutMs = 4000 } = {}) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ processes: [], listeners: [] });
  }
  return new Promise((resolve) => {
    const encoded = Buffer.from(WIN_SCAN_PS_SCRIPT, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) {
          resolve({ processes: [], listeners: [] });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          resolve({
            processes: Array.isArray(parsed?.processes) ? parsed.processes : [],
            listeners: Array.isArray(parsed?.listeners) ? parsed.listeners : [],
          });
        } catch {
          resolve({ processes: [], listeners: [] });
        }
      },
    );
  });
}

function killWindowsPidDefault(pid) {
  return new Promise((resolve) => {
    execFile(
      'taskkill.exe',
      ['/F', '/PID', String(pid)],
      { encoding: 'utf8', timeout: 5000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, error: (stderr || stdout || err.message || 'Не удалось остановить процесс').trim() });
          return;
        }
        resolve({ ok: true });
      },
    );
  });
}

/**
 * Безопасно читает хвост журнала фоновой задачи .system_generated/tasks/task-<N>.log.
 */
export function readBackgroundTaskLog({ brainDir = '', conversationId = '', taskId = '', maxBytes = MAX_LOG_TAIL_BYTES } = {}) {
  const m = String(taskId || '').trim().match(/(?:^|\/)(task-\d+)$/i);
  if (!m || !brainDir || !conversationId) {
    return { ok: false, text: 'Некорректный идентификатор фоновой задачи.', truncated: false };
  }
  const shortId = m[1].toLowerCase();
  const safeConv = path.basename(String(conversationId).trim());
  const logPath = path.join(brainDir, safeConv, '.system_generated', 'tasks', `${shortId}.log`);

  if (!fs.existsSync(logPath)) {
    return {
      ok: false,
      text: `Журнал задачи ${shortId} пока пуст или уже очищен системой.`,
      truncated: false,
      logPath,
    };
  }

  try {
    const stat = fs.statSync(logPath);
    const start = Math.max(0, stat.size - maxBytes);
    const len = stat.size - start;
    const fd = fs.openSync(logPath, 'r');
    let text = '';
    try {
      const buf = Buffer.allocUnsafe(len);
      const n = fs.readSync(fd, buf, 0, len, start);
      text = buf.subarray(0, n).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
    const truncated = start > 0;
    const header = truncated
      ? `[Показаны последние ${Math.round(maxBytes / 1024)} КБ из ${Math.round(stat.size / 1024)} КБ журнала ${shortId}.log]\n\n`
      : '';
    return {
      ok: true,
      text: `${header}${text.trim() || '(Журнал пока не содержит текстовых строк)'}`,
      truncated,
      sizeBytes: stat.size,
      logPath,
    };
  } catch (err) {
    return {
      ok: false,
      text: `Не удалось прочитать журнал задачи ${shortId}: ${err?.message || 'ошибка диска'}`,
      truncated: false,
      logPath,
    };
  }
}

/**
 * Безопасно открывает только локальный адрес http://localhost:PORT в браузере Windows.
 */
export function openLocalDevUrl(url, opener = null) {
  const cleaned = String(url || '').trim();
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{2,5}(?:\/[^\s"<>]*)?$/i.test(cleaned)) {
    return Promise.resolve({ ok: false, error: 'Разрешено открывать только локальные адреса http://localhost:PORT.' });
  }
  if (typeof opener === 'function') {
    return Promise.resolve(opener(cleaned));
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: 'Открытие локального адреса поддержано только на Windows.' });
  }
  return new Promise((resolve) => {
    execFile('explorer.exe', [cleaned], { windowsHide: true }, () => {
      resolve({ ok: true, openedUrl: cleaned });
    });
  });
}

/**
 * Создаёт кэширующий провайдер радара процессов (кэш системного скана 10с + мгновенное чтение фоновых задач чата).
 */
export function createProcessesProvider({
  systemScanner = scanWindowsProcessesRaw,
  processKiller = killWindowsPidDefault,
  cacheTtlMs = SYSTEM_SCAN_TTL_MS,
  nowFn = () => Date.now(),
} = {}) {
  let cachedRaw = { processes: [], listeners: [] };
  let cachedAtMs = 0;
  let inflightScan = null;

  async function getFreshSystemRaw({ forceRefresh = false } = {}) {
    const nowMs = nowFn();
    const isFresh = !forceRefresh && cachedAtMs > 0 && nowMs - cachedAtMs < cacheTtlMs;
    if (isFresh) {
      return cachedRaw;
    }
    if (!inflightScan) {
      inflightScan = Promise.resolve()
        .then(() => systemScanner())
        .then((res) => {
          cachedRaw = {
            processes: Array.isArray(res?.processes) ? res.processes : [],
            listeners: Array.isArray(res?.listeners) ? res.listeners : [],
          };
          cachedAtMs = nowFn();
          return cachedRaw;
        })
        .catch(() => cachedRaw)
        .finally(() => {
          inflightScan = null;
        });
    }
    return inflightScan;
  }

  function invalidateCache() {
    cachedAtMs = 0;
  }

  async function getProcesses({
    brainDir = '',
    conversationId = '',
    sessionEntry = null,
    workspacePath = '',
    forceRefresh = false,
    nowMs = nowFn(),
  } = {}) {
    const bgTasks = buildSessionBackgroundTasks(sessionEntry, {
      brainDir,
      conversationId,
      nowMs,
    });
    const sysRaw = await getFreshSystemRaw({ forceRefresh });
    const sysItems = classifySystemProcesses(sysRaw.processes, sysRaw.listeners, {
      workspacePath,
    });

    const activeBg = bgTasks.filter((t) => t.status === 'running');
    const finishedBg = bgTasks.filter((t) => t.status !== 'running');

    // Порядок карточек: зависшие/предупреждения -> локальные серверы -> активные фоновые задачи и процессы -> завершённые задачи
    const warnings = [
      ...sysItems.filter((it) => it.kind === 'office_ghost'),
      ...activeBg.filter((it) => it.isStalledOutput),
    ];
    const runningNormal = [
      ...sysItems.filter((it) => it.kind === 'dev_server'),
      ...activeBg.filter((it) => !it.isStalledOutput),
      ...sysItems.filter((it) => it.kind === 'project_proc'),
    ];

    const items = [...warnings, ...runningNormal, ...finishedBg];
    const activeCount = activeBg.length + sysItems.length;
    const warningCount = warnings.length;
    const devServerCount = sysItems.filter((it) => it.kind === 'dev_server').length;
    const officeGhostCount = sysItems.filter((it) => it.kind === 'office_ghost').length;

    return {
      activeCount,
      warningCount,
      devServerCount,
      officeGhostCount,
      bgRunningCount: activeBg.length,
      bgFinishedCount: finishedBg.length,
      total: items.length,
      updatedAtMs: cachedAtMs || nowMs,
      items,
    };
  }

  async function stopProcess({ pid, workspacePath = '' } = {}) {
    const numPid = Number(pid);
    if (!Number.isInteger(numPid) || numPid <= 0) {
      return { ok: false, error: 'Некорректный идентификатор процесса (PID).' };
    }
    if (numPid === process.pid || numPid === process.ppid) {
      return { ok: false, error: 'Запрещено останавливать служебный процесс самого Пульта.' };
    }

    // Всегда перепроверяем свежий снимок процессов прямо перед остановкой (оборона в глубину!)
    const freshRaw = await getFreshSystemRaw({ forceRefresh: true });
    const allowedItems = classifySystemProcesses(freshRaw.processes, freshRaw.listeners, { workspacePath });
    const target = allowedItems.find((it) => it.pid === numPid && it.canStop);

    if (!target) {
      return {
        ok: false,
        error:
          'Процесс не найден среди разрешённых задач проекта или защищён (например, открытое окно Word/Excel с документом или системная служба).',
      };
    }

    const res = await processKiller(numPid);
    invalidateCache();
    if (!res?.ok) {
      return { ok: false, error: res?.error || `Не удалось остановить процесс PID ${numPid}.` };
    }
    return {
      ok: true,
      stoppedPid: numPid,
      stoppedTitle: target.title,
      kind: target.kind,
    };
  }

  return {
    getProcesses,
    stopProcess,
    invalidateCache,
  };
}
