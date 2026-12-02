import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LS_SERVICE_PREFIX = '/exa.language_server_pb.LanguageServerService/';

/**
 * Извлекает значение флага --csrf_token из командной строки процесса language_server.
 */
export function parseCsrfFromCommandLine(commandLine) {
  if (typeof commandLine !== 'string' || !commandLine) return '';
  const match = commandLine.match(/--csrf_token(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i);
  return (match && (match[1] || match[2] || match[3]) || '').trim();
}

/**
 * Мгновенный поиск живого LanguageServerService по файлам ~/.gemini/antigravity/daemon/hub_*.json (занимает ~2 мс).
 */
export async function discoverFromDaemonFiles({ daemonDir, fetchFn = globalThis.fetch, pingTimeoutMs = 800 } = {}) {
  const dir = daemonDir || path.join(os.homedir(), '.gemini', 'antigravity', 'daemon');
  let entries;
  try {
    if (!fs.existsSync(dir)) return null;
    entries = fs
      .readdirSync(dir)
      .filter((name) => /^hub_\d+\.json$/i.test(name))
      .map((name) => {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        return { full, mtimeMs: st.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 8);
  } catch {
    return null;
  }

  for (const item of entries) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(item.full, 'utf8'));
    } catch {
      continue;
    }
    const port = Number(parsed?.httpPort || parsed?.port);
    const csrfToken = String(parsed?.csrfToken || '').trim();
    if (!Number.isInteger(port) || port <= 0 || port > 65535 || !csrfToken) {
      continue;
    }
    const address = `127.0.0.1:${port}`;
    try {
      const res = await fetchFn(`http://${address}/healthz`, {
        method: 'GET',
        headers: { 'x-codeium-csrf-token': csrfToken },
        signal: AbortSignal.timeout(pingTimeoutMs),
      });
      if (res && res.ok) {
        return {
          address,
          csrfToken,
          pid: Number(parsed?.pid) || 0,
          source: 'daemon_file',
        };
      }
    } catch {
      // проверяем следующий свежий файл hub_*.json
    }
  }

  return null;
}

/**
 * Дискавери локального LanguageServerService на Windows 11:
 * 1) сначала мгновенно проверяет ~/.gemini/antigravity/daemon/hub_*.json;
 * 2) затем (если не найдено) опрашивает Win32_Process через PowerShell -EncodedCommand
 *    (без потери двойных кавычек при передаче аргументов в Windows).
 */
export async function discoverWindowsLanguageServer(options = {}) {
  const execFn = options.execFileSync || execFileSync;
  const fetchFn = options.fetchFn || globalThis.fetch;
  const pingTimeoutMs = options.pingTimeoutMs || 800;

  // Если не передан тестовый перехватчик execFileSync (либо явно передан daemonDir), сначала читаем daemon/hub_*.json
  if (options.daemonDir || !options.execFileSync) {
    const fromDaemon = await discoverFromDaemonFiles({
      daemonDir: options.daemonDir,
      fetchFn,
      pingTimeoutMs,
    });
    if (fromDaemon) {
      return fromDaemon;
    }
  }

  if (process.platform !== 'win32' && !options.execFileSync) {
    return null;
  }

  const psScript = [
    '$me = $env:USERNAME',
    '$procs = Get-CimInstance Win32_Process -Filter "Name LIKE \'language_server%\'" -ErrorAction SilentlyContinue',
    '$out = @()',
    'foreach ($p in $procs) {',
    '  $ownerOk = $true',
    '  try {',
    '    $own = Invoke-CimMethod -InputObject $p -MethodName GetOwner -ErrorAction Stop',
    '    if ($own.User -and $me -and ($own.User -ne $me)) { $ownerOk = $false }',
    '  } catch {}',
    '  if (-not $ownerOk) { continue }',
    '  $ports = @(Get-NetTCPConnection -OwningProcess $p.ProcessId -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique)',
    '  $out += [PSCustomObject]@{ ProcessId = $p.ProcessId; Name = $p.Name; CommandLine = $p.CommandLine; Ports = $ports }',
    '}',
    '$out | ConvertTo-Json -Compress -Depth 4',
  ].join('; ');

  const encodedCommand = Buffer.from(psScript, 'utf16le').toString('base64');

  let stdout = '';
  try {
    stdout = execFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4500,
    });
  } catch {
    return null;
  }

  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const candidates = Array.isArray(parsed) ? parsed : [parsed];
  const fallbackEnvToken = String(options.env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  for (const proc of candidates) {
    if (!proc || typeof proc !== 'object') continue;
    const csrfToken = parseCsrfFromCommandLine(proc.CommandLine || '') || fallbackEnvToken;
    if (!csrfToken) continue;

    const rawPorts = Array.isArray(proc.Ports) ? proc.Ports : proc.Ports ? [proc.Ports] : [];
    const ports = rawPorts
      .map((p) => Number(p))
      .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535);

    for (const port of ports) {
      const address = `127.0.0.1:${port}`;
      try {
        const res = await fetchFn(`http://${address}/healthz`, {
          method: 'GET',
          headers: { 'x-codeium-csrf-token': csrfToken },
          signal: AbortSignal.timeout(pingTimeoutMs),
        });
        if (res && res.ok) {
          return {
            address,
            csrfToken,
            pid: Number(proc.ProcessId) || 0,
            source: 'discovery',
          };
        }
      } catch {
        // проверяем следующий Listen-порт
      }
    }
  }

  return null;
}

/**
 * Клиент локального Connect/JSON API LanguageServerService Antigravity 2.0.
 */
export class LanguageServerClient {
  constructor(options = {}) {
    this.env = options.env || process.env;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.discoverFn = options.discoverFn || discoverWindowsLanguageServer;
    this.timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 2000;
    this.rediscoverCooldownMs =
      Number(options.rediscoverCooldownMs) >= 0 ? Number(options.rediscoverCooldownMs) : 15_000;
    this.nowFn = options.nowFn || (() => Date.now());

    this.cachedEndpoint = null;
    this.lastDiscoveryAttemptMs = 0;
    this.discoveryPromise = null;
  }

  invalidateEndpoint() {
    this.cachedEndpoint = null;
  }

  async resolveEndpoint() {
    if (this.cachedEndpoint) {
      return this.cachedEndpoint;
    }

    const envAddr = String(this.env.ANTIGRAVITY_LS_ADDRESS || '').trim();
    const envToken = String(this.env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
    if (envAddr && envToken) {
      this.cachedEndpoint = {
        address: envAddr.replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
        csrfToken: envToken,
        source: 'env',
      };
      return this.cachedEndpoint;
    }

    if (this.discoveryPromise) {
      return this.discoveryPromise;
    }

    const now = this.nowFn();
    if (this.lastDiscoveryAttemptMs > 0 && now - this.lastDiscoveryAttemptMs < this.rediscoverCooldownMs) {
      return null;
    }

    this.lastDiscoveryAttemptMs = now;
    this.discoveryPromise = (async () => {
      try {
        const discovered = await this.discoverFn({ fetchFn: this.fetchFn, env: this.env });
        if (discovered && discovered.address && discovered.csrfToken) {
          this.cachedEndpoint = {
            address: String(discovered.address).replace(/^https?:\/\//i, '').replace(/\/+$/, ''),
            csrfToken: String(discovered.csrfToken),
            source: discovered.source || 'discovery',
          };
          return this.cachedEndpoint;
        }
      } catch {
        // не выбрасываем исключение наружу
      } finally {
        this.discoveryPromise = null;
      }
      return null;
    })();

    return this.discoveryPromise;
  }

  async callRpc(methodName, body = {}, options = {}) {
    const endpoint = await this.resolveEndpoint();
    if (!endpoint) {
      return {
        ok: false,
        errorCode: 'LS_UNAVAILABLE',
        error: 'Локальный сервер Antigravity не обнаружен.',
      };
    }

    const url = `http://${endpoint.address}${LS_SERVICE_PREFIX}${methodName}`;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.timeoutMs;

    try {
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': endpoint.csrfToken,
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res || !res.ok) {
        if (endpoint.source !== 'env' || (res && (res.status === 401 || res.status === 403 || res.status >= 500))) {
          this.invalidateEndpoint();
        }
        return {
          ok: false,
          errorCode: 'HTTP_ERROR',
          status: res ? res.status : 0,
          error: `HTTP ${res ? res.status : 'unknown'} при вызове ${methodName}`,
        };
      }

      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      this.invalidateEndpoint();
      return {
        ok: false,
        errorCode: 'NETWORK_OR_TIMEOUT',
        error: err?.message || String(err),
      };
    }
  }
}
