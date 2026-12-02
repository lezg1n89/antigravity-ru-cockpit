#!/usr/bin/env node
/**
 * Безопасный идемпотентный патчер app.asar для русификатора оболочки Antigravity 2.0 (F-24..F-26).
 *
 * Гарантии безопасности (docs/tz/06-asar-russifier.md):
 *  - Первый запуск сохраняет чистый заводской бэкап app.asar.orig.<version>.bak и .sha256.
 *  - Повторный запуск ВСЕГДА собирает архив строго из чистого .bak (100% идемпотентность).
 *  - Каждый изменённый или добавленный JS проверяется через new vm.Script(code) до упаковки.
 *  - Упаковка идёт во временный app.asar.staged с проверкой оглавления и последующей атомарной подменой.
 *  - IPC-обработчик agy-ru:read-hud читает строго ~/.gemini/antigravity/cockpit_hud_status.json.
 *  - Никаких сетевых запросов и автоапдейтеров.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import asar from '@electron/asar';

const _cjsRequire = createRequire(import.meta.url);
const { Pickle } = _cjsRequire('@electron/asar/lib/pickle.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const RUSSIFIER_VERSION = '1.0.0';
export const MARKER_MAIN_BEGIN = '/* AGY-RU-MAIN-BEGIN */';
export const MARKER_MAIN_END = '/* AGY-RU-MAIN-END */';
export const MARKER_PRELOAD_BEGIN = '/* AGY-RU-PRELOAD-BEGIN */';
export const MARKER_PRELOAD_END = '/* AGY-RU-PRELOAD-END */';
export const MARKER_HTML_BEGIN = '<!-- AGY-RU-HTML-BEGIN -->';
export const MARKER_HTML_END = '<!-- AGY-RU-HTML-END -->';

const DEFAULT_DICT_PATH = path.join(__dirname, 'dictionary', 'ru-RU.json');
const DEFAULT_INJECT_DIR = path.join(__dirname, 'inject');

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

export function sanitizeVersion(ver) {
  const clean = String(ver || 'unknown')
    .trim()
    .replace(/[^0-9A-Za-z._-]+/g, '_');
  return clean || 'unknown';
}

export function getBackupPaths(asarPath, version) {
  const dir = path.dirname(asarPath);
  const safeVer = sanitizeVersion(version);
  return {
    bakPath: path.join(dir, `app.asar.orig.${safeVer}.bak`),
    shaPath: path.join(dir, `app.asar.orig.${safeVer}.sha256`),
    stagedPath: path.join(dir, 'app.asar.staged'),
  };
}

export function resolveAsarPath(appPathInput, env = process.env) {
  const candidates = [];

  if (appPathInput && String(appPathInput).trim()) {
    const p = path.resolve(String(appPathInput).trim());
    if (p.toLowerCase().endsWith('.asar')) {
      candidates.push(p);
    } else {
      candidates.push(path.join(p, 'resources', 'app.asar'));
      candidates.push(path.join(p, 'app.asar'));
    }
  } else {
    const localAppData = env.LOCALAPPDATA || '';
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Programs', 'Antigravity', 'resources', 'app.asar'));
      candidates.push(path.join(localAppData, 'Antigravity', 'resources', 'app.asar'));
    }
    candidates.push(path.join(programFiles, 'Antigravity', 'resources', 'app.asar'));
  }

  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return cand;
    }
  }

  throw new Error(
    `Файл app.asar не найден. Проверенные пути: ${candidates.join(', ')}. Укажите путь явно через --app-path.`,
  );
}

export function isAntigravityRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '(Get-Process -Name "Antigravity" -ErrorAction SilentlyContinue | Measure-Object).Count',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
    ).trim();
    return Number(out) > 0;
  } catch {
    return false;
  }
}

function clearAsarCache(targetPath) {
  if (targetPath && typeof asar.uncacheArchive === 'function') {
    try {
      asar.uncacheArchive(targetPath);
    } catch {
      // Игнорируем, если архив не в кэше
    }
  }
  if (typeof asar.uncacheAll === 'function') {
    asar.uncacheAll();
  }
}

export function readAsarMetadata(asarPath) {
  clearAsarCache(asarPath);
  const files = asar.listPackage(asarPath);
  let pkg = {};
  try {
    const rawPkg = asar.extractFile(asarPath, 'package.json').toString('utf8');
    pkg = JSON.parse(rawPkg);
  } catch {
    pkg = {};
  }
  const normalizedFiles = files.map((f) => String(f).replace(/\\/g, '/').replace(/^\/+/, ''));
  const isPatched =
    normalizedFiles.includes('agy-ru/manifest.json') || normalizedFiles.includes('agy-ru/bundle.js');

  let patchManifest = null;
  if (normalizedFiles.includes('agy-ru/manifest.json')) {
    try {
      patchManifest = JSON.parse(asar.extractFile(asarPath, 'agy-ru/manifest.json').toString('utf8'));
    } catch {
      patchManifest = null;
    }
  }

  return {
    version: sanitizeVersion(pkg.version || '0.0.0'),
    main: typeof pkg.main === 'string' ? pkg.main : null,
    isPatched,
    patchManifest,
    filesCount: normalizedFiles.length,
  };
}

export function validateJsSyntax(code, filename) {
  // Проверяем синтаксис через vm.Script без исполнения кода (tz/06 п. 1.3)
  new vm.Script(code, { filename });
}

export function buildClientBundle({ dictionaryPath = DEFAULT_DICT_PATH, injectDir = DEFAULT_INJECT_DIR } = {}) {
  const dictRaw = fs.readFileSync(dictionaryPath, 'utf8');
  // Проверяем валидность JSON-словаря перед встраиванием
  const parsedDict = JSON.parse(dictRaw);
  const i18nSrc = fs.readFileSync(path.join(injectDir, 'i18n.js'), 'utf8');
  const chatBarSrc = fs.readFileSync(path.join(injectDir, 'chat-bar.js'), 'utf8');
  const bootSrc = fs.readFileSync(path.join(injectDir, 'cockpit-shell-ru.js'), 'utf8');

  validateJsSyntax(i18nSrc, 'agy-ru/i18n.js');
  validateJsSyntax(chatBarSrc, 'agy-ru/chat-bar.js');
  validateJsSyntax(bootSrc, 'agy-ru/cockpit-shell-ru.js');

  const safeDictJson = JSON.stringify(parsedDict).replace(/<\//g, '<\\/');

  const bundle = [
    '/* Antigravity 2.0 Russian Shell & Chat Bar Bundle (offline-only) */',
    '(function (root) {',
    "  'use strict';",
    `  root.__AGY_RU_DICTIONARY__ = ${safeDictJson};`,
    '})(typeof globalThis !== "undefined" ? globalThis : window);',
    i18nSrc,
    chatBarSrc,
    bootSrc,
    '',
  ].join('\n');

  validateJsSyntax(bundle, 'agy-ru/bundle.js');
  return { bundle, dictRaw, i18nSrc, chatBarSrc, bootSrc };
}

function buildMainInjectionSnippet() {
  return [
    '',
    MARKER_MAIN_BEGIN,
    ';(function () {',
    "  'use strict';",
    '  try {',
    "    var _electron = require('electron');",
    "    var _fs = require('fs');",
    "    var _os = require('os');",
    "    var _path = require('path');",
    '    var _ipcMain = _electron && _electron.ipcMain;',
    '    var _app = _electron && _electron.app;',
    '    var _registerHudHandler = function () {',
    '      if (!_ipcMain || typeof _ipcMain.handle !== "function") return;',
    '      if (typeof _ipcMain.removeHandler === "function") {',
    "        try { _ipcMain.removeHandler('agy-ru:read-hud'); } catch (_e) {}",
    '      }',
    "      _ipcMain.handle('agy-ru:read-hud', async function () {",
    '        try {',
    "          var hudFile = _path.join(_os.homedir(), '.gemini', 'antigravity', 'cockpit_hud_status.json');",
    '          if (!_fs.existsSync(hudFile)) return null;',
    "          var raw = _fs.readFileSync(hudFile, 'utf8');",
    '          return JSON.parse(raw);',
    '        } catch (_err) {',
    '          return null;',
    '        }',
    '      });',
    '    };',
    '    if (_app && typeof _app.isReady === "function" && !_app.isReady() && typeof _app.whenReady === "function") {',
    '      _app.whenReady().then(_registerHudHandler);',
    '    } else {',
    '      _registerHudHandler();',
    '    }',
    '  } catch (_outerErr) {}',
    '})();',
    MARKER_MAIN_END,
    '',
  ].join('\n');
}

function buildPreloadInjectionSnippet(inlineBundleCode) {
  return [
    '',
    MARKER_PRELOAD_BEGIN,
    ';(function () {',
    "  'use strict';",
    '  try {',
    "    var _electron = typeof require === 'function' ? require('electron') : null;",
    '    var _ipcRenderer = _electron && _electron.ipcRenderer;',
    '    var _contextBridge = _electron && _electron.contextBridge;',
    '    var _ensurePinnedTab = function () {',
    '      if (!_ipcRenderer || typeof _ipcRenderer.invoke !== "function") return Promise.resolve(false);',
    "      return _ipcRenderer.invoke('storage:get-items').then(function (items) {",
    '        var map = items && typeof items === "object" ? items : {};',
    '        if (map["agy-ru-cockpit-pinned-v1"] === "true") return true;',
    '        var pins = [];',
    '        try {',
    '          if (typeof map["aux-pane-v2-pinned-tabs"] === "string") {',
    '            var parsed = JSON.parse(map["aux-pane-v2-pinned-tabs"]);',
    '            if (Array.isArray(parsed)) pins = parsed;',
    '          }',
    '        } catch (_parseErr) {}',
    '        var hasCockpit = pins.some(function (p) {',
    '          return p && p.kind === "sidecar" && p.sidecarId === "antigravity-ru-cockpit/cockpit";',
    '        });',
    '        if (!hasCockpit) {',
    '          pins.unshift({',
    '            kind: "sidecar",',
    '            sidecarId: "antigravity-ru-cockpit/cockpit",',
    '            path: "/",',
    '            title: "Пульт Сессии",',
    '          });',
    '        }',
    "        return _ipcRenderer.invoke('storage:update-items', {",
    '          "aux-pane-v2-pinned-tabs": JSON.stringify(pins),',
    '          "agy-ru-cockpit-pinned-v1": "true",',
    '        }).then(function () { return true; });',
    '      }).catch(function () { return false; });',
    '    };',
    '    var _hudApi = {',
    '      read: function () {',
    '        if (!_ipcRenderer || typeof _ipcRenderer.invoke !== "function") return Promise.resolve(null);',
    "        return _ipcRenderer.invoke('agy-ru:read-hud');",
    '      },',
    '      ensurePinned: _ensurePinnedTab,',
    '    };',
    '    _ensurePinnedTab();',
    '    if (typeof globalThis !== "undefined") globalThis.__agyRuHud = _hudApi;',
    '    if (typeof window !== "undefined") window.__agyRuHud = _hudApi;',
    '    if (_contextBridge && typeof _contextBridge.exposeInMainWorld === "function") {',
    '      try {',
    "        _contextBridge.exposeInMainWorld('__agyRuHud', _hudApi);",
    '      } catch (_bridgeErr) {',
    '        if (typeof window !== "undefined") window.__agyRuHud = _hudApi;',
    '      }',
    '    }',
    '    var _bootRenderer = function () {',
    '      try {',
    '        if (typeof document === "undefined") return;',
    '        if (document.documentElement && document.documentElement.getAttribute("data-agy-ru-booted") === "1") return;',
    '        if (typeof window !== "undefined" && !window.__agyRuHud) {',
    '          window.__agyRuHud = _hudApi;',
    '        }',
    inlineBundleCode,
    '      } catch (_bootErr) {}',
    '    };',
    '    if (typeof document !== "undefined") {',
    '      if (document.readyState === "loading") {',
    '        document.addEventListener("DOMContentLoaded", _bootRenderer, { once: true });',
    '      } else {',
    '        _bootRenderer();',
    '      }',
    '    }',
    '  } catch (_outerErr) {}',
    '})();',
    MARKER_PRELOAD_END,
    '',
  ].join('\n');
}

function stripBetweenMarkers(content, beginMarker, endMarker) {
  const start = content.indexOf(beginMarker);
  if (start === -1) return content;
  const end = content.indexOf(endMarker, start);
  if (end === -1) return content;
  return (content.slice(0, start) + content.slice(end + endMarker.length)).trimEnd() + '\n';
}

const INTEGRITY_BLOCK_SIZE = 4 * 1024 * 1024;

function computeBufferIntegrity(buf) {
  const fileHash = crypto.createHash('SHA256').update(buf).digest('hex');
  const blocks = [];
  for (let pos = 0; pos < buf.length; pos += INTEGRITY_BLOCK_SIZE) {
    const slice = buf.subarray(pos, Math.min(pos + INTEGRITY_BLOCK_SIZE, buf.length));
    blocks.push(crypto.createHash('SHA256').update(slice).digest('hex'));
  }
  if (buf.length === 0 || buf.length % INTEGRITY_BLOCK_SIZE === 0) {
    blocks.push(crypto.createHash('SHA256').update(Buffer.alloc(0)).digest('hex'));
  }
  return {
    algorithm: 'SHA256',
    hash: fileHash,
    blockSize: INTEGRITY_BLOCK_SIZE,
    blocks,
  };
}

function readPackedEntryFromFd(fd, rootHeader, payloadStart, candidates) {
  for (const rawCand of candidates) {
    if (!rawCand) continue;
    const clean = String(rawCand).replace(/\\/g, '/').replace(/^\/+/, '');
    const segs = clean.split('/').filter(Boolean);
    if (segs.length === 0) continue;
    let node = rootHeader;
    for (const seg of segs) {
      if (!node || !node.files || !Object.prototype.hasOwnProperty.call(node.files, seg)) {
        node = null;
        break;
      }
      node = node.files[seg];
    }
    if (node && !node.files && !node.unpacked && Number.isFinite(Number(node.size))) {
      const size = Number(node.size);
      const buf = Buffer.alloc(size);
      if (size > 0) {
        const offset = payloadStart + Number(node.offset);
        const bytesRead = fs.readSync(fd, buf, 0, size, offset);
        if (bytesRead !== size) {
          throw new Error(`Не удалось полностью прочитать ${clean} из архива ASAR (${bytesRead}/${size}).`);
        }
      }
      return { rel: segs.join('/'), buf };
    }
  }
  return null;
}

function upsertHeaderEntry(rootHeader, relPath, buf, offsetNum) {
  const clean = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
  const segs = clean.split('/').filter(Boolean);
  let node = rootHeader;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    if (!node.files || typeof node.files !== 'object') node.files = {};
    if (!node.files[seg] || typeof node.files[seg] !== 'object' || !node.files[seg].files) {
      node.files[seg] = { files: {} };
    }
    node = node.files[seg];
  }
  if (!node.files || typeof node.files !== 'object') node.files = {};
  node.files[segs[segs.length - 1]] = {
    size: buf.length,
    offset: String(offsetNum),
    integrity: computeBufferIntegrity(buf),
  };
}

function atomicReplaceFile(sourceStagedPath, targetPath) {
  try {
    fs.renameSync(sourceStagedPath, targetPath);
  } catch (err) {
    if (err && (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EXDEV')) {
      fs.copyFileSync(sourceStagedPath, targetPath);
      fs.rmSync(sourceStagedPath, { force: true });
    } else {
      throw err;
    }
  }
}

export function checkStatus(options = {}) {
  const asarPath = resolveAsarPath(options.appPath, options.env);
  const meta = readAsarMetadata(asarPath);
  const currentSha256 = sha256File(asarPath);
  const { bakPath, shaPath } = getBackupPaths(asarPath, meta.version);

  const hasBackup = fs.existsSync(bakPath);
  const hasShaFile = fs.existsSync(shaPath);
  let expectedOrigSha = null;
  let backupSha = null;
  let backupValid = false;

  if (hasShaFile) {
    expectedOrigSha = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0] || null;
  }
  if (hasBackup) {
    backupSha = sha256File(bakPath);
    backupValid = expectedOrigSha ? backupSha === expectedOrigSha : true;
  }

  return {
    ok: true,
    asarPath,
    version: meta.version,
    isPatched: meta.isPatched,
    patchManifest: meta.patchManifest,
    currentSha256,
    bakPath,
    shaPath,
    hasBackup,
    hasShaFile,
    backupValid,
    expectedOrigSha,
    backupSha,
    matchesOriginal: expectedOrigSha ? currentSha256 === expectedOrigSha : false,
  };
}

export async function patchAsar(options = {}) {
  const asarPath = resolveAsarPath(options.appPath, options.env);

  if (!options.skipProcessCheck && !options.force && isAntigravityRunning()) {
    throw new Error(
      'Обнаружен запущенный процесс Antigravity.exe. Закройте программу перед установкой русификатора (или используйте Install-Russifier.ps1).',
    );
  }

  const meta = readAsarMetadata(asarPath);
  const { bakPath, shaPath, stagedPath } = getBackupPaths(asarPath, meta.version);

  let backupCreated = false;
  let origSha256 = null;

  if (!fs.existsSync(bakPath)) {
    if (meta.isPatched && !options.force) {
      throw new Error(
        `app.asar (v${meta.version}) уже содержит русификатор, но заводской бэкап ${path.basename(bakPath)} отсутствует. Восстановите клиент или передайте --force.`,
      );
    }
    origSha256 = sha256File(asarPath);
    const bakTmp = `${bakPath}.tmp.${process.pid}`;
    fs.copyFileSync(asarPath, bakTmp);
    atomicReplaceFile(bakTmp, bakPath);
    fs.writeFileSync(shaPath, `${origSha256}  app.asar\n`, 'utf8');
    backupCreated = true;
  } else {
    // Повторный запуск: проверяем целостность бэкапа и всегда собираем строго из .bak!
    const bakActualSha = sha256File(bakPath);
    if (fs.existsSync(shaPath)) {
      const savedSha = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
      if (savedSha && savedSha !== bakActualSha && !options.force) {
        throw new Error(
          `Контрольная сумма бэкапа ${path.basename(bakPath)} не совпадает с ${path.basename(shaPath)}! Ожидалось ${savedSha}, фактически ${bakActualSha}.`,
        );
      }
    }
    origSha256 = bakActualSha;
  }

  const validatedFiles = [];

  try {
    // 1. Чтение заголовка и входных файлов СТРОГО из чистого заводского .bak без распаковки тысяч файлов на диск
    //    (сохраняет 100% записей "unpacked": true для app.asar.unpacked и все заводские SHA-256 integrity-блоки)
    clearAsarCache(bakPath);
    const { header: rawOrigHeader, headerSize: origHeaderSize } = asar.getRawHeader(bakPath);
    const clonedHeader = JSON.parse(JSON.stringify(rawOrigHeader));
    const payloadStart = 8 + origHeaderSize;
    const bakSize = fs.statSync(bakPath).size;
    const origPayloadLen = bakSize - payloadStart;
    if (origPayloadLen < 0) {
      throw new Error(`Повреждённый заголовок ASAR в ${path.basename(bakPath)}.`);
    }

    // 2. Сборка клиентских модулей + локального словаря для agy-ru/ и встроенного sandbox-preload
    const { bundle, dictRaw, i18nSrc, chatBarSrc, bootSrc } = buildClientBundle({
      dictionaryPath: options.dictionaryPath || DEFAULT_DICT_PATH,
      injectDir: options.injectDir || DEFAULT_INJECT_DIR,
    });

    const manifestRaw =
      JSON.stringify(
        {
          russifierVersion: RUSSIFIER_VERSION,
          targetVersion: meta.version,
          offlineOnly: true,
          ipcChannel: 'agy-ru:read-hud',
          patchedAt: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n';

    validatedFiles.push('agy-ru/i18n.js', 'agy-ru/chat-bar.js', 'agy-ru/cockpit-shell-ru.js', 'agy-ru/bundle.js');

    let mainEntry = null;
    let preloadEntry = null;
    let htmlEntry = null;
    const appendedItems = [
      { rel: 'agy-ru/ru-RU.json', buf: Buffer.from(dictRaw, 'utf8') },
      { rel: 'agy-ru/i18n.js', buf: Buffer.from(i18nSrc, 'utf8') },
      { rel: 'agy-ru/chat-bar.js', buf: Buffer.from(chatBarSrc, 'utf8') },
      { rel: 'agy-ru/cockpit-shell-ru.js', buf: Buffer.from(bootSrc, 'utf8') },
      { rel: 'agy-ru/bundle.js', buf: Buffer.from(bundle, 'utf8') },
      { rel: 'agy-ru/manifest.json', buf: Buffer.from(manifestRaw, 'utf8') },
    ];

    const bakFd = fs.openSync(bakPath, 'r');
    try {
      // 3. Патч main.js (регистрация безопасного ipcMain.handle("agy-ru:read-hud"))
      mainEntry = readPackedEntryFromFd(bakFd, clonedHeader, payloadStart, [meta.main, 'dist/main.js', 'main.js']);
      if (!mainEntry) {
        throw new Error('Не найден файл главного процесса Electron (main.js / dist/main.js) внутри app.asar.');
      }
      const origMain = stripBetweenMarkers(mainEntry.buf.toString('utf8'), MARKER_MAIN_BEGIN, MARKER_MAIN_END);
      const nextMain = origMain + buildMainInjectionSnippet();
      validateJsSyntax(nextMain, mainEntry.rel);
      appendedItems.push({ rel: mainEntry.rel, buf: Buffer.from(nextMain, 'utf8') });
      validatedFiles.push(mainEntry.rel);

      // 4. Патч preload.js (contextBridge window.__agyRuHud + прямое встраивание бандла для Electron sandbox: true)
      preloadEntry = readPackedEntryFromFd(bakFd, clonedHeader, payloadStart, ['dist/preload.js', 'preload.js']);
      if (preloadEntry) {
        const origPreload = stripBetweenMarkers(
          preloadEntry.buf.toString('utf8'),
          MARKER_PRELOAD_BEGIN,
          MARKER_PRELOAD_END,
        );
        const nextPreload = origPreload + buildPreloadInjectionSnippet(bundle);
        validateJsSyntax(nextPreload, preloadEntry.rel);
        appendedItems.push({ rel: preloadEntry.rel, buf: Buffer.from(nextPreload, 'utf8') });
        validatedFiles.push(preloadEntry.rel);
      }

      // 5. Патч index.html (если есть в пакете)
      htmlEntry = readPackedEntryFromFd(bakFd, clonedHeader, payloadStart, [
        'index.html',
        'dist/index.html',
        'renderer/index.html',
      ]);
      if (htmlEntry) {
        const origHtml = stripBetweenMarkers(htmlEntry.buf.toString('utf8'), MARKER_HTML_BEGIN, MARKER_HTML_END);
        const htmlDir = path.posix.dirname(htmlEntry.rel);
        let relToBundle = path.posix.relative(htmlDir === '.' ? '' : htmlDir, 'agy-ru/bundle.js');
        if (!relToBundle.startsWith('.')) relToBundle = './' + relToBundle;
        const scriptTag = `${MARKER_HTML_BEGIN}<script src="${relToBundle}"></script>${MARKER_HTML_END}`;
        let nextHtml;
        if (/<\/body>/i.test(origHtml)) {
          nextHtml = origHtml.replace(/<\/body>/i, `  ${scriptTag}\n</body>`);
        } else {
          nextHtml = `${origHtml}\n${scriptTag}\n`;
        }
        appendedItems.push({ rel: htmlEntry.rel, buf: Buffer.from(nextHtml, 'utf8') });
      }

      // 6. Формирование нового заголовка Pickle и запись в app.asar.staged
      let runningOffset = origPayloadLen;
      for (const item of appendedItems) {
        upsertHeaderEntry(clonedHeader, item.rel, item.buf, runningOffset);
        runningOffset += item.buf.length;
      }

      const headerPickle = Pickle.createEmpty();
      headerPickle.writeString(JSON.stringify(clonedHeader));
      const headerBuf = headerPickle.toBuffer();

      const sizePickle = Pickle.createEmpty();
      sizePickle.writeUInt32(headerBuf.length);
      const sizeBuf = sizePickle.toBuffer();

      if (fs.existsSync(stagedPath)) {
        fs.rmSync(stagedPath, { force: true });
      }

      const stagedFd = fs.openSync(stagedPath, 'w');
      try {
        fs.writeSync(stagedFd, sizeBuf, 0, sizeBuf.length);
        fs.writeSync(stagedFd, headerBuf, 0, headerBuf.length);

        const copyChunk = Buffer.allocUnsafe(4 * 1024 * 1024);
        let readPos = payloadStart;
        while (readPos < bakSize) {
          const toRead = Math.min(copyChunk.length, bakSize - readPos);
          const got = fs.readSync(bakFd, copyChunk, 0, toRead, readPos);
          if (got <= 0) break;
          fs.writeSync(stagedFd, copyChunk, 0, got);
          readPos += got;
        }

        for (const item of appendedItems) {
          if (item.buf.length > 0) {
            fs.writeSync(stagedFd, item.buf, 0, item.buf.length);
          }
        }
      } finally {
        fs.closeSync(stagedFd);
      }
    } finally {
      fs.closeSync(bakFd);
    }

    clearAsarCache(stagedPath);
    const stagedStat = fs.statSync(stagedPath);
    if (!stagedStat.isFile() || stagedStat.size === 0) {
      throw new Error('Собранный app.asar.staged пуст.');
    }

    const stagedFiles = asar.listPackage(stagedPath).map((f) => String(f).replace(/\\/g, '/').replace(/^\/+/, ''));
    if (!stagedFiles.includes('agy-ru/bundle.js') || !stagedFiles.includes('agy-ru/manifest.json')) {
      throw new Error('Проверка оглавления app.asar.staged провалена: отсутствуют файлы agy-ru/.');
    }

    // 7. Атомарная подмена app.asar
    atomicReplaceFile(stagedPath, asarPath);
    clearAsarCache(asarPath);
    const patchedSha256 = sha256File(asarPath);

    return {
      ok: true,
      action: 'patch',
      asarPath,
      version: meta.version,
      bakPath,
      shaPath,
      backupCreated,
      rebuiltFromBackup: !backupCreated,
      origSha256,
      patchedSha256,
      patchedMain: mainEntry.rel,
      patchedPreload: preloadEntry ? preloadEntry.rel : null,
      patchedHtml: htmlEntry ? htmlEntry.rel : null,
      validatedFiles,
    };
  } finally {
    if (fs.existsSync(stagedPath)) {
      fs.rmSync(stagedPath, { force: true });
    }
  }
}

export function restoreAsar(options = {}) {
  const asarPath = resolveAsarPath(options.appPath, options.env);

  if (!options.skipProcessCheck && !options.force && isAntigravityRunning()) {
    throw new Error(
      'Обнаружен запущенный процесс Antigravity.exe. Закройте программу перед откатом русификатора.',
    );
  }

  const meta = readAsarMetadata(asarPath);
  const { bakPath, shaPath, stagedPath } = getBackupPaths(asarPath, meta.version);

  if (!fs.existsSync(bakPath)) {
    throw new Error(`Резервная копия не найдена: ${bakPath}`);
  }

  const bakSha = sha256File(bakPath);
  if (fs.existsSync(shaPath)) {
    const expectedSha = fs.readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0];
    if (expectedSha && expectedSha !== bakSha && !options.force) {
      throw new Error(
        `Повреждён файл резервной копии ${path.basename(bakPath)}: SHA-256 ${bakSha} != ${expectedSha}.`,
      );
    }
  }

  fs.copyFileSync(bakPath, stagedPath);
  atomicReplaceFile(stagedPath, asarPath);
  clearAsarCache(asarPath);
  const restoredSha = sha256File(asarPath);

  if (restoredSha !== bakSha) {
    throw new Error(`Ошибка проверки после отката: SHA-256 ${restoredSha} != ${bakSha}.`);
  }

  return {
    ok: true,
    action: 'restore',
    asarPath,
    version: meta.version,
    bakPath,
    shaPath,
    restoredSha256: restoredSha,
  };
}

function parseCliArgs(argv) {
  const args = {
    restore: false,
    check: false,
    force: false,
    json: false,
    skipProcessCheck: false,
    appPath: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--restore' || token === '-Restore') args.restore = true;
    else if (token === '--check' || token === '-Check') args.check = true;
    else if (token === '--force' || token === '-Force') args.force = true;
    else if (token === '--json') args.json = true;
    else if (token === '--skip-process-check') args.skipProcessCheck = true;
    else if (token === '--app-path' || token === '-AppPath') {
      args.appPath = argv[i + 1] || '';
      i++;
    } else if (token.startsWith('--app-path=')) {
      args.appPath = token.slice('--app-path='.length);
    }
  }
  return args;
}

async function runCli() {
  const cli = parseCliArgs(process.argv.slice(2));
  try {
    let result;
    if (cli.check) {
      result = checkStatus({ appPath: cli.appPath });
    } else if (cli.restore) {
      result = restoreAsar({
        appPath: cli.appPath,
        force: cli.force,
        skipProcessCheck: cli.skipProcessCheck,
      });
    } else {
      result = await patchAsar({
        appPath: cli.appPath,
        force: cli.force,
        skipProcessCheck: cli.skipProcessCheck,
      });
    }

    if (cli.json) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else if (cli.check) {
      console.log(`Файл app.asar: ${result.asarPath}`);
      console.log(`Версия клиента: ${result.version}`);
      console.log(`Русификатор установлен: ${result.isPatched ? 'ДА' : 'НЕТ'}`);
      console.log(
        `Заводской бэкап: ${result.hasBackup ? (result.backupValid ? 'OK (' + path.basename(result.bakPath) + ')' : 'ПОВРЕЖДЁН') : 'отсутствует'}`,
      );
      console.log(`SHA-256 текущего app.asar: ${result.currentSha256}`);
    } else if (cli.restore) {
      console.log(`[OK] Заводской app.asar (v${result.version}) восстановлен из ${path.basename(result.bakPath)}.`);
      console.log(`SHA-256 подтверждён: ${result.restoredSha256}`);
    } else {
      console.log(`[OK] Русификатор и строка Пульта установлены в app.asar (v${result.version}).`);
      console.log(
        result.backupCreated
          ? `Создан заводской бэкап: ${path.basename(result.bakPath)}`
          : `Повторная сборка выполнена строго из чистого бэкапа: ${path.basename(result.bakPath)}`,
      );
      console.log(`Проверено JS через vm.Script: ${result.validatedFiles.join(', ')}`);
      console.log(`SHA-256 оригинала: ${result.origSha256}`);
      console.log(`SHA-256 после патча: ${result.patchedSha256}`);
    }
  } catch (err) {
    if (cli.json) {
      process.stdout.write(JSON.stringify({ ok: false, error: err.message }) + '\n');
    } else {
      console.error(`[ОШИБКА] ${err.message}`);
    }
    process.exitCode = 1;
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  runCli();
}
