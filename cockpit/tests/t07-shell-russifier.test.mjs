import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { writeHudStatus } from '../plugin/src/telemetry/hud-writer.mjs';
import {
  checkStatus,
  MARKER_HTML_BEGIN,
  MARKER_MAIN_BEGIN,
  MARKER_PRELOAD_BEGIN,
  patchAsar,
  restoreAsar,
  sha256File,
} from '../shell-russifier/patcher.mjs';

const require = createRequire(import.meta.url);
const asar = require('../shell-russifier/node_modules/@electron/asar');
const i18nMod = require('../shell-russifier/inject/i18n.js');
const chatBarMod = require('../shell-russifier/inject/chat-bar.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SHELL_ROOT = path.join(REPO_ROOT, 'shell-russifier');
const DICT_PATH = path.join(SHELL_ROOT, 'dictionary', 'ru-RU.json');
const PATCHER_PATH = path.join(SHELL_ROOT, 'patcher.mjs');
const INSTALLER_PS1 = path.join(SHELL_ROOT, 'Install-Russifier.ps1');

function makeTempDir(prefix = 'cockpit-t07-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

/**
 * Лёгкий автономный FakeDOM для модульных тестов i18n.js и chat-bar.js
 * (без внешних зависимостей вроде jsdom).
 */
function createFakeDom({ href = 'app://antigravity/' } = {}) {
  const observers = new Set();

  function notifyObservers(mutation) {
    for (const obs of observers) {
      obs._deliver(mutation);
    }
  }

  class FakeNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
      this.childNodes = [];
    }

    get firstChild() {
      return this.childNodes[0] || null;
    }

    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      notifyObservers({ type: 'childList', target: this, addedNodes: [child] });
      return child;
    }

    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) {
        newNode.parentNode.removeChild(newNode);
      }
      const idx = this.childNodes.indexOf(refNode);
      newNode.parentNode = this;
      if (idx === -1) {
        this.childNodes.push(newNode);
      } else {
        this.childNodes.splice(idx, 0, newNode);
      }
      notifyObservers({ type: 'childList', target: this, addedNodes: [newNode] });
      return newNode;
    }

    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
  }

  class FakeTextNode extends FakeNode {
    constructor(value) {
      super(3);
      this._value = String(value);
    }

    get nodeValue() {
      return this._value;
    }

    set nodeValue(val) {
      this._value = String(val);
      notifyObservers({ type: 'characterData', target: this });
    }

    get textContent() {
      return this._value;
    }

    set textContent(val) {
      this.nodeValue = val;
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName) {
      super(1);
      this.tagName = String(tagName).toUpperCase();
      this.attributes = new Map();
      this.style = {};
      this.listeners = new Map();
      this.offsetWidth = 720;
    }

    get id() {
      return this.attributes.get('id') || '';
    }

    set id(val) {
      this.attributes.set('id', String(val));
    }

    get className() {
      return this.attributes.get('class') || '';
    }

    set className(val) {
      this.attributes.set('class', String(val));
    }

    get type() {
      return this.attributes.get('type') || '';
    }

    set type(val) {
      this.attributes.set('type', String(val));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
      notifyObservers({ type: 'attributes', target: this, attributeName: name });
    }

    removeAttribute(name) {
      this.attributes.delete(name);
    }

    get textContent() {
      return this.childNodes.map((n) => n.textContent).join('');
    }

    set textContent(val) {
      this.childNodes = [];
      if (val !== '') {
        this.appendChild(new FakeTextNode(val));
      }
    }

    addEventListener(event, fn) {
      if (!this.listeners.has(event)) this.listeners.set(event, []);
      this.listeners.get(event).push(fn);
    }

    click() {
      const handlers = this.listeners.get('click') || [];
      for (const h of handlers) h({ target: this });
    }

    getBoundingClientRect() {
      return { width: this.offsetWidth, height: 28 };
    }

    matches(selector) {
      const sel = selector.trim();
      if (sel.startsWith('#')) return this.id === sel.slice(1);
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this.className.split(/\s+/).includes(cls);
      }
      const attrEq = sel.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
      if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
      const attrContains = sel.match(/^\[([a-zA-Z0-9_-]+)\*="([^"]*)"\]$/);
      if (attrContains) {
        const v = this.getAttribute(attrContains[1]);
        return v !== null && v.includes(attrContains[2]);
      }
      const attrHas = sel.match(/^\[([a-zA-Z0-9_-]+)\]$/);
      if (attrHas) return this.getAttribute(attrHas[1]) !== null;
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }

    querySelectorAll(selectorList) {
      const parts = selectorList.split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const ch of node.childNodes) {
          if (ch.nodeType === 1) {
            if (parts.some((p) => ch.matches(p))) out.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return out;
    }

    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] || null;
    }
  }

  class FakeMutationObserver {
    constructor(callback) {
      this._cb = callback;
      this._active = false;
      this._opts = null;
    }

    observe(_target, opts) {
      this._active = true;
      this._opts = opts || {};
      observers.add(this);
    }

    disconnect() {
      this._active = false;
      observers.delete(this);
    }

    _deliver(mutation) {
      if (!this._active) return;
      if (mutation.type === 'attributes' && this._opts.attributeFilter) {
        if (!this._opts.attributeFilter.includes(mutation.attributeName)) return;
      }
      this._cb([mutation]);
    }
  }

  const documentElement = new FakeElement('html');
  const body = new FakeElement('body');
  documentElement.appendChild(body);

  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  const doc = {
    documentElement,
    body,
    readyState: 'complete',
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (text) => new FakeTextNode(text),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    getElementById: (id) => documentElement.querySelector(`#${id}`),
  };

  const dispatched = [];
  const winListeners = new Map();
  const win = {
    document: doc,
    localStorage,
    location: { href },
    innerWidth: 1200,
    MutationObserver: FakeMutationObserver,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
    postMessage: (data) => {
      const arr = winListeners.get('message') || [];
      for (const fn of arr) fn({ data });
    },
    dispatchEvent: (ev) => dispatched.push(ev),
    dispatched,
  };

  return { doc, win, FakeMutationObserver };
}

/**
 * Создаёт синтетический Electron-пакет и упаковывает его в app.asar во временной папке.
 */
async function createSyntheticElectronAsar(baseDir, version = '2.25.0-test') {
  const srcDir = path.join(baseDir, 'synthetic-src');
  const resourcesDir = path.join(baseDir, 'resources');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  fs.writeFileSync(
    path.join(srcDir, 'package.json'),
    JSON.stringify(
      {
        name: 'synthetic-antigravity',
        version,
        main: 'main.js',
      },
      null,
      2,
    ),
    'utf8',
  );

  fs.writeFileSync(
    path.join(srcDir, 'main.js'),
    [
      "const { app, BrowserWindow } = require('electron');",
      'function createWindow() {',
      '  return { title: "Synthetic Antigravity" };',
      '}',
      'module.exports = { createWindow };',
      '',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(srcDir, 'preload.js'),
    [
      "const { contextBridge } = require('electron');",
      "contextBridge.exposeInMainWorld('syntheticApp', { ready: true });",
      '',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(srcDir, 'renderer.js'),
    'console.log("synthetic renderer ready");\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(srcDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '<head><meta charset="utf-8"><title>Synthetic Antigravity</title></head>',
      '<body>',
      '  <div id="root">New Conversation</div>',
      '  <script src="./renderer.js"></script>',
      '</body>',
      '</html>',
      '',
    ].join('\n'),
    'utf8',
  );

  const asarPath = path.join(resourcesDir, 'app.asar');
  await asar.createPackage(srcDir, asarPath);
  return { asarPath, resourcesDir, srcDir };
}

describe('Тикет 07 (F-25): Целостность и чистота гибридного словаря ru-RU.json', () => {
  it('содержит все канонические разделы, переводы View Usage и 0 сторонних сетевых вызовов/защищённых ключей', () => {
    const raw = fs.readFileSync(DICT_PATH, 'utf8');
    const dict = JSON.parse(raw);

    assert.equal(dict.meta.locale, 'ru-RU');
    assert.equal(dict.meta.offlineOnly, true);

    // Проверка отсутствия любых сторонних URL, телеметрии и автоапдейтеров
    assert.doesNotMatch(
      raw,
      /https?:\/\/|github\.com|t\.me|telegram|discord\.gg|spidiksy|wiseyaroslav|hot-reload/i,
      'В ru-RU.json не должно быть сторонних URL, автоапдейтеров или упоминаний внешних ресурсов',
    );

    // Канонические переводы View Usage и левого меню
    assert.equal(dict.sections.usageAndQuotas['View Usage'], 'Лимиты и расход');
    assert.equal(dict.sections.usageAndQuotas['Weekly limit'], 'Недельный лимит');
    assert.equal(dict.sections.usageAndQuotas['5h limit'], 'Лимит на 5ч');
    assert.equal(dict.sections.usageAndQuotas['Resets in'], 'Сброс через');
    assert.equal(dict.sections.usageAndQuotas['remaining'], 'ост.');
    assert.equal(dict.sections.sidebar['New Conversation'], 'Новый диалог');
    assert.equal(dict.sections.sidebar['Settings'], 'Настройки');
    assert.equal(dict.sections.agentAndAuxPane['Subagents'], 'Субагенты');
    assert.equal(dict.sections.agentAndAuxPane['Allow'], 'Разрешить');
    assert.equal(dict.sections.agentAndAuxPane['Always Allow'], 'Всегда разрешать');

    // Общий объём гибридного словаря (из открытых баз + канонические секции)
    let totalEntries = 0;
    for (const [secName, secObj] of Object.entries(dict.sections)) {
      for (const key of Object.keys(secObj)) {
        totalEntries++;
        assert.ok(!key.startsWith('/'), `Слэш-команда не должна попадать в словарь: ${secName}.${key}`);
        assert.ok(!key.startsWith('@'), `Упоминание @ не должно попадать в словарь: ${secName}.${key}`);
        assert.doesNotMatch(
          key,
          /^[a-z]+_[a-z0-9_]+$/,
          `Внутренний snake_case ключ не должен переводиться: ${secName}.${key}`,
        );
      }
    }
    assert.ok(totalEntries > 1000, `Ожидался полный гибридный словарь (> 1000 строк), получено ${totalEntries}`);
    assert.ok(Array.isArray(dict.patterns) && dict.patterns.length >= 10);
  });
});

describe('Тикет 07 (F-24): Полный цикл patcher.mjs на синтетическом app.asar и проверка Install-Russifier.ps1', () => {
  it('выполняет первичный патч, проверку vm.Script, IPC agy-ru:read-hud, идемпотентный повторный патч и побайтовый --restore', async () => {
    const tmp = makeTempDir();
    try {
      const { asarPath, resourcesDir } = await createSyntheticElectronAsar(tmp, '2.25.0-test');
      const origSha = sha256File(asarPath);

      // 1. Проверка статуса ДО патча
      const beforeCheck = checkStatus({ appPath: asarPath });
      assert.equal(beforeCheck.isPatched, false);
      assert.equal(beforeCheck.hasBackup, false);
      assert.equal(beforeCheck.version, '2.25.0-test');

      // 2. Первичный патч
      const patch1 = await patchAsar({ appPath: asarPath, skipProcessCheck: true });
      assert.equal(patch1.ok, true);
      assert.equal(patch1.backupCreated, true);
      assert.equal(patch1.rebuiltFromBackup, false);
      assert.equal(patch1.origSha256, origSha);
      assert.notEqual(patch1.patchedSha256, origSha);
      assert.ok(fs.existsSync(patch1.bakPath), 'Ожидался заводской .bak');
      assert.ok(fs.existsSync(patch1.shaPath), 'Ожидался .sha256');
      assert.equal(sha256File(patch1.bakPath), origSha);
      assert.equal(fs.existsSync(path.join(resourcesDir, 'app.asar.staged')), false, 'Не должно оставаться app.asar.staged');

      // Проверяем содержимое пропатченного app.asar и валидность всех JS через vm.Script
      const mainCode1 = asar.extractFile(asarPath, 'main.js').toString('utf8');
      const preloadCode1 = asar.extractFile(asarPath, 'preload.js').toString('utf8');
      const htmlCode1 = asar.extractFile(asarPath, 'index.html').toString('utf8');
      const bundleCode1 = asar.extractFile(asarPath, 'agy-ru/bundle.js').toString('utf8');

      assert.doesNotThrow(() => new vm.Script(mainCode1, { filename: 'main.js' }));
      assert.doesNotThrow(() => new vm.Script(preloadCode1, { filename: 'preload.js' }));
      assert.doesNotThrow(() => new vm.Script(bundleCode1, { filename: 'agy-ru/bundle.js' }));

      assert.equal(countOccurrences(mainCode1, MARKER_MAIN_BEGIN), 1);
      assert.match(mainCode1, /ipcMain\.handle\('agy-ru:read-hud'/);
      assert.match(mainCode1, /cockpit_hud_status\.json/);
      assert.equal(countOccurrences(preloadCode1, MARKER_PRELOAD_BEGIN), 1);
      assert.match(preloadCode1, /exposeInMainWorld\('__agyRuHud'/);
      assert.equal(countOccurrences(htmlCode1, MARKER_HTML_BEGIN), 1);
      assert.match(htmlCode1, /<script src="\.\/agy-ru\/bundle\.js"><\/script>/);

      // Проверяем реальное выполнение зарегистрированного IPC-обработчика agy-ru:read-hud
      const fakeHome = path.join(tmp, 'fake-home');
      const hudFile = path.join(fakeHome, '.gemini', 'antigravity', 'cockpit_hud_status.json');
      writeHudStatus(
        'conv-ipc-1',
        {
          activeModelFamily: 'gemini',
          ctxLeftStr: '616k',
          ctxPct: 38.4,
          thresholdPct: 50,
          quota5hPct: 97,
          quota5hReset: '4ч 54м',
          quota7dPct: 92,
          agentsRunning: 2,
          agentsDone: 3,
          modeLabel: 'Продукт 10★',
        },
        { hudPath: hudFile },
      );

      const registeredHandlers = new Map();
      const fakeRequire = (modName) => {
        if (modName === 'electron') {
          return {
            app: { isReady: () => true, whenReady: () => Promise.resolve() },
            BrowserWindow: function BrowserWindow() {},
            ipcMain: {
              removeHandler: (ch) => registeredHandlers.delete(ch),
              handle: (ch, fn) => registeredHandlers.set(ch, fn),
            },
          };
        }
        if (modName === 'os') {
          return { homedir: () => fakeHome };
        }
        if (modName === 'fs') return fs;
        if (modName === 'path') return path;
        throw new Error(`Unexpected require: ${modName}`);
      };

      const mainSandbox = { require: fakeRequire, module: { exports: {} }, exports: {}, console };
      new vm.Script(mainCode1, { filename: 'main.js' }).runInNewContext(mainSandbox);

      assert.ok(registeredHandlers.has('agy-ru:read-hud'), 'Обработчик agy-ru:read-hud должен быть зарегистрирован');
      const ipcResult = await registeredHandlers.get('agy-ru:read-hud')();
      assert.equal(ipcResult.lastActiveId, 'conv-ipc-1');
      assert.equal(ipcResult.sessions['conv-ipc-1'].ctxLeftStr, '616k');

      // 3. Повторный патч — проверка 100% идемпотентности (сборка строго из .bak, без двойной вставки!)
      const patch2 = await patchAsar({ appPath: asarPath, skipProcessCheck: true });
      assert.equal(patch2.ok, true);
      assert.equal(patch2.backupCreated, false);
      assert.equal(patch2.rebuiltFromBackup, true);
      assert.equal(sha256File(patch2.bakPath), origSha);

      const mainCode2 = asar.extractFile(asarPath, 'main.js').toString('utf8');
      const preloadCode2 = asar.extractFile(asarPath, 'preload.js').toString('utf8');
      const htmlCode2 = asar.extractFile(asarPath, 'index.html').toString('utf8');
      assert.equal(countOccurrences(mainCode2, MARKER_MAIN_BEGIN), 1, 'Повторный патч не должен дублировать блок в main.js');
      assert.equal(countOccurrences(preloadCode2, MARKER_PRELOAD_BEGIN), 1, 'Повторный патч не должен дублировать блок в preload.js');
      assert.equal(countOccurrences(htmlCode2, MARKER_HTML_BEGIN), 1, 'Повторный патч не должен дублировать <script> в index.html');

      const midCheck = checkStatus({ appPath: asarPath });
      assert.equal(midCheck.isPatched, true);
      assert.equal(midCheck.hasBackup, true);
      assert.equal(midCheck.backupValid, true);

      // 4. Откат через CLI --restore и сверка SHA-256 байт в байт с оригиналом
      const cliOut = execFileSync(
        process.execPath,
        [PATCHER_PATH, '--restore', '--skip-process-check', '--json', '--app-path', asarPath],
        { encoding: 'utf8' },
      );
      const cliJson = JSON.parse(cliOut);
      assert.equal(cliJson.ok, true);
      assert.equal(cliJson.restoredSha256, origSha);
      assert.equal(sha256File(asarPath), origSha, 'SHA-256 после --restore должен совпадать с оригиналом байт в байт');

      const afterCheck = checkStatus({ appPath: asarPath });
      assert.equal(afterCheck.isPatched, false);
      assert.equal(afterCheck.matchesOriginal, true);

      // Проверка программного restoreAsar повторно (идемпотентность отката)
      const rest2 = restoreAsar({ appPath: asarPath, skipProcessCheck: true });
      assert.equal(rest2.restoredSha256, origSha);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Install-Russifier.ps1 синтаксически валиден в PowerShell и поддерживает -Restore, -Check, -AppPath, -Force', () => {
    const psCheck = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$errors = $null; $tokens = $null; $ast = [System.Management.Automation.Language.Parser]::ParseFile('${INSTALLER_PS1.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { $_.Message }; exit 1 }; $params = $ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath }; Write-Output ($params -join ',')`,
      ],
      { encoding: 'utf8', windowsHide: true },
    ).trim();

    const params = psCheck.split(',').map((s) => s.trim());
    assert.ok(params.includes('Restore'), 'Ожидался параметр -Restore');
    assert.ok(params.includes('Check'), 'Ожидался параметр -Check');
    assert.ok(params.includes('AppPath'), 'Ожидался параметр -AppPath');
    assert.ok(params.includes('Force'), 'Ожидался параметр -Force');
  });
});

describe('Тикет 07 (F-25): Модульные тесты DOM-переводчика i18n.js', () => {
  it('переводит UI и атрибуты, мгновенно переключает RU <-> EN и строго игнорирует <code>, <pre>, .monaco-editor, .xterm и реплики чата', () => {
    const dict = JSON.parse(fs.readFileSync(DICT_PATH, 'utf8'));
    const { doc, win } = createFakeDom();

    const titlebar = doc.createElement('header');
    titlebar.className = 'titlebar';
    doc.body.appendChild(titlebar);

    const sidebarBtn = doc.createElement('button');
    sidebarBtn.textContent = 'New Conversation';
    sidebarBtn.setAttribute('title', 'View Usage');
    sidebarBtn.setAttribute('aria-label', 'Settings');
    doc.body.appendChild(sidebarBtn);

    const inputEl = doc.createElement('input');
    inputEl.setAttribute('placeholder', 'Ask anything...');
    doc.body.appendChild(inputEl);

    const resetEl = doc.createElement('span');
    resetEl.textContent = 'Resets in 4h 54m';
    doc.body.appendChild(resetEl);

    const pctEl = doc.createElement('span');
    pctEl.textContent = '97% remaining';
    doc.body.appendChild(pctEl);

    // Защищённые строки (модели и слэш-команды)
    const slashEl = doc.createElement('span');
    slashEl.textContent = '/compact';
    doc.body.appendChild(slashEl);

    const modelEl = doc.createElement('span');
    modelEl.textContent = 'Gemini 4 Carbon';
    doc.body.appendChild(modelEl);

    // Игнорируемые контейнеры
    const codeEl = doc.createElement('code');
    codeEl.textContent = 'View Usage';
    doc.body.appendChild(codeEl);

    const preEl = doc.createElement('pre');
    preEl.textContent = 'Settings';
    doc.body.appendChild(preEl);

    const monaco = doc.createElement('div');
    monaco.className = 'monaco-editor';
    const monacoSpan = doc.createElement('span');
    monacoSpan.textContent = 'Thinking';
    monaco.appendChild(monacoSpan);
    doc.body.appendChild(monaco);

    const xterm = doc.createElement('div');
    xterm.className = 'xterm';
    const xtermSpan = doc.createElement('span');
    xtermSpan.textContent = 'Running';
    xterm.appendChild(xtermSpan);
    doc.body.appendChild(xterm);

    const chatBubble = doc.createElement('div');
    chatBubble.className = 'chat-message';
    chatBubble.setAttribute('data-role', 'user');
    const chatP = doc.createElement('p');
    chatP.textContent = 'View Usage';
    chatBubble.appendChild(chatP);
    doc.body.appendChild(chatBubble);

    const engine = i18nMod.createI18nEngine({
      document: doc,
      window: win,
      dictionary: dict,
      initialLang: 'ru',
    });
    engine.start();

    // Проверка перевода UI и паттернов
    assert.equal(sidebarBtn.textContent, 'Новый диалог');
    assert.equal(sidebarBtn.getAttribute('title'), 'Лимиты и расход');
    assert.equal(sidebarBtn.getAttribute('aria-label'), 'Настройки');
    assert.equal(inputEl.getAttribute('placeholder'), 'Спросите о чём угодно...');
    assert.equal(resetEl.textContent, 'Сброс через 4ч 54м');
    assert.equal(pctEl.textContent, '97% ост.');

    // Проверка нетронутых защищённых узлов и строк
    assert.equal(slashEl.textContent, '/compact');
    assert.equal(modelEl.textContent, 'Gemini 4 Carbon');
    assert.equal(codeEl.textContent, 'View Usage');
    assert.equal(preEl.textContent, 'Settings');
    assert.equal(monacoSpan.textContent, 'Thinking');
    assert.equal(xtermSpan.textContent, 'Running');
    assert.equal(chatP.textContent, 'View Usage');

    // Проверка MutationObserver: динамически добавленный элемент переводится автоматически
    const dynamicTab = doc.createElement('span');
    dynamicTab.textContent = 'Subagents';
    doc.body.appendChild(dynamicTab);
    assert.equal(dynamicTab.textContent, 'Субагенты');

    // Проверка кнопки переключателя RU | EN
    const toggleBtn = engine.getToggleButton();
    assert.ok(toggleBtn, 'Кнопка RU | EN должна быть встроена');
    assert.equal(toggleBtn.id, 'agy-ru-lang-toggle');
    assert.equal(toggleBtn.getAttribute('data-lang'), 'ru');

    // Клик переключает на EN мгновенно из WeakMap
    toggleBtn.click();
    assert.equal(engine.getLanguage(), 'en');
    assert.equal(sidebarBtn.textContent, 'New Conversation');
    assert.equal(sidebarBtn.getAttribute('title'), 'View Usage');
    assert.equal(inputEl.getAttribute('placeholder'), 'Ask anything...');
    assert.equal(resetEl.textContent, 'Resets in 4h 54m');
    assert.equal(dynamicTab.textContent, 'Subagents');

    // Повторный клик возвращает RU
    toggleBtn.click();
    assert.equal(engine.getLanguage(), 'ru');
    assert.equal(sidebarBtn.textContent, 'Новый диалог');
    assert.equal(inputEl.getAttribute('placeholder'), 'Спросите о чём угодно...');
    assert.equal(resetEl.textContent, 'Сброс через 4ч 54м');

    engine.destroy();
  });
});

describe('Тикет 07 (F-26): Модульные тесты строки над полем чата chat-bar.js', () => {
  it('изолирует два окна по conversationId, поддерживает сжатый режим < 560px, янтарь/красный слив, запасной режим > 15с и клик открытия Пульта', async () => {
    const tmp = makeTempDir();
    try {
      const hudPath = path.join(tmp, 'cockpit_hud_status.json');

      // Записываем две разные сессии через реальный hud-writer.mjs из Тикета 02
      writeHudStatus(
        'conv-win-A',
        {
          activeModelFamily: 'gemini',
          ctxLeftStr: '616k',
          ctxPct: 38.4,
          thresholdPct: 50,
          quota5hPct: 97,
          quota5hReset: '4ч 54м',
          quota7dPct: 92,
          agentsRunning: 2,
          agentsDone: 3,
          drainAlert: false,
          modeLabel: 'Продукт 10★',
        },
        { hudPath },
      );

      const { data: hudSnapshot } = writeHudStatus(
        'conv-win-B',
        {
          activeModelFamily: 'claude_gpt',
          ctxLeftStr: '450k',
          ctxPct: 55,
          thresholdPct: 50,
          quota5hPct: 24,
          quota5hReset: '1ч 10м',
          quota7dPct: 81,
          agentsRunning: 1,
          agentsDone: 4,
          drainAlert: true,
          modeLabel: 'Кодинг',
        },
        { hudPath },
      );

      const baseNow = hudSnapshot.updatedAtMs + 1000;

      // --- Окно A: широкая колонка (720px), conversationId = conv-win-A ---
      const domA = createFakeDom({ href: 'app://antigravity/conversation/conv-win-A' });
      const composerWrapA = domA.doc.createElement('div');
      const composerA = domA.doc.createElement('div');
      composerA.setAttribute('data-testid', 'chat-input-container');
      composerWrapA.appendChild(composerA);
      domA.doc.body.appendChild(composerWrapA);

      // Вкладка «Пульт Сессии» в правой шторке aux_pane
      let cockpitTabClicks = 0;
      const auxTab = domA.doc.createElement('button');
      auxTab.setAttribute('role', 'tab');
      auxTab.textContent = 'Пульт Сессии';
      auxTab.addEventListener('click', () => {
        cockpitTabClicks++;
      });
      domA.doc.body.appendChild(auxTab);

      let widthA = 720;
      let nowA = baseNow;
      const barA = chatBarMod.createChatBarController({
        document: domA.doc,
        window: domA.win,
        pollIntervalMs: 0,
        now: () => nowA,
        getWidth: () => widthA,
        readHud: async () => hudSnapshot,
      });

      barA.mount();
      await barA.refresh();

      const btnA = barA.getButton();
      assert.ok(btnA, 'Кнопка agy-ru-chat-bar должна быть смонтирована');
      assert.equal(btnA.id, 'agy-ru-chat-bar');
      assert.equal(btnA.type, 'button');
      assert.equal(btnA.style.height, '28px');
      assert.equal(btnA.style.borderRadius, '8px');
      assert.equal(composerWrapA.childNodes[0], btnA, 'Строка должна вставляться строго перед контейнером поля ввода чата');
      assert.equal(btnA.getAttribute('data-conversation-id'), 'conv-win-A');
      assert.equal(btnA.getAttribute('data-compact'), 'false');
      assert.equal(btnA.getAttribute('data-status'), 'online');
      assert.equal(
        barA.getLastModel().text,
        'Память: 616k ост. (38.4% / порог 50%) · 5ч: 97% (4ч 54м) · 7д: 92% · Агенты: 2 раб / 3 гот · Продукт 10★',
      );

      // Клик по строке открывает вкладку «Пульт Сессии»
      btnA.click();
      assert.equal(cockpitTabClicks, 1, 'Клик по строке должен активировать вкладку «Пульт Сессии»');
      assert.equal(domA.win.dispatched.length, 1);
      assert.equal(domA.win.dispatched[0].type, 'agy-ru:toggle-cockpit');

      // Сжатый режим < 560px (например, 420px при открытой правой шторке)
      widthA = 420;
      await barA.refresh();
      assert.equal(btnA.getAttribute('data-compact'), 'true');
      assert.equal(barA.getLastModel().text, 'Пам: 616k (38%) · 5ч: 97% · 7д: 92% · Аг: 2/3 · 10★');

      // --- Окно B: изоляция по conv-win-B (порог памяти >= 50% + drainAlert = true) ---
      const domB = createFakeDom({ href: 'app://antigravity/?conversationId=conv-win-B' });
      const composerWrapB = domB.doc.createElement('div');
      const composerB = domB.doc.createElement('div');
      composerB.className = 'chat-input-container';
      composerWrapB.appendChild(composerB);
      domB.doc.body.appendChild(composerWrapB);

      const barB = chatBarMod.createChatBarController({
        document: domB.doc,
        window: domB.win,
        pollIntervalMs: 0,
        now: () => baseNow,
        getWidth: () => 700,
        readHud: async () => hudSnapshot,
      });

      barB.mount();
      await barB.refresh();

      const btnB = barB.getButton();
      assert.equal(btnB.getAttribute('data-conversation-id'), 'conv-win-B');
      assert.equal(btnB.getAttribute('data-memory-state'), 'warning');
      assert.equal(btnB.getAttribute('data-drain-alert'), 'true');
      assert.match(barB.getLastModel().text, /Память: 450k ост\. \(55% \/ порог 50%\) · Хэндофф ↗/);
      assert.match(barB.getLastModel().text, /Слив: 1 сбой!/);
      assert.match(barB.getLastModel().text, /Кодинг/);

      // --- Запасной режим при устаревании > 15с ---
      const nativeQ5 = domA.doc.createElement('span');
      nativeQ5.setAttribute('data-agy-quota-5h', '88');
      const nativeQ7 = domA.doc.createElement('span');
      nativeQ7.setAttribute('data-agy-quota-7d', '75');
      domA.doc.body.appendChild(nativeQ5);
      domA.doc.body.appendChild(nativeQ7);

      nowA = hudSnapshot.updatedAtMs + 16_500;
      widthA = 720;
      await barA.refresh();
      assert.equal(btnA.getAttribute('data-status'), 'offline');
      assert.equal(barA.getLastModel().offline, true);
      assert.equal(barA.getLastModel().text, '5ч: 88% · 7д: 75% · Пульт выключен');

      barA.destroy();
      barB.destroy();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('собранный agy-ru/bundle.js автономно запускается в окне, переводит UI, монтирует chat-bar и защищён от двойного запуска; Install-Russifier.ps1 -Check работает на синтетическом .asar', async () => {
    const tmp = makeTempDir();
    try {
      const { asarPath } = await createSyntheticElectronAsar(tmp, '2.25.0-bundle');
      await patchAsar({ appPath: asarPath, skipProcessCheck: true });

      const bundleCode = asar.extractFile(asarPath, 'agy-ru/bundle.js').toString('utf8');
      const { doc, win } = createFakeDom({ href: 'app://antigravity/conversation/conv-bundle-1' });

      const menuBtn = doc.createElement('button');
      menuBtn.textContent = 'View Usage';
      doc.body.appendChild(menuBtn);

      const inputWrap = doc.createElement('div');
      const composer = doc.createElement('div');
      composer.setAttribute('data-testid', 'chat-input-container');
      inputWrap.appendChild(composer);
      doc.body.appendChild(inputWrap);

      const now = Date.now();
      win.__agyRuHud = {
        read: async () => ({
          version: 1,
          lastActiveId: 'conv-bundle-1',
          updatedAtMs: now,
          sessions: {
            'conv-bundle-1': {
              activeModelFamily: 'gemini',
              ctxLeftStr: '700k',
              ctxPct: 30,
              thresholdPct: 50,
              quota5hPct: 95,
              quota5hReset: '4ч 10м',
              quota7dPct: 90,
              agentsRunning: 0,
              agentsDone: 1,
              drainAlert: false,
              modeLabel: 'Авто',
              updatedAtMs: now,
            },
          },
        }),
      };

      const sandbox = {
        window: win,
        document: doc,
        globalThis: win,
        MutationObserver: win.MutationObserver,
        setInterval: () => 1,
        clearInterval: () => {},
        console,
      };
      new vm.Script(bundleCode, { filename: 'agy-ru/bundle.js' }).runInNewContext(sandbox);
      // Даём промису readHud завершиться
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(menuBtn.textContent, 'Лимиты и расход');
      assert.ok(doc.getElementById('agy-ru-lang-toggle'), 'Кнопка RU | EN должна быть смонтирована из bundle.js');
      assert.ok(doc.getElementById('agy-ru-chat-bar'), 'Строка chat-bar должна быть смонтирована из bundle.js');
      assert.match(doc.getElementById('agy-ru-chat-bar').textContent, /Память: 700k ост\./);

      // Повторный запуск bundle.js не создаёт дубликатов
      new vm.Script(bundleCode, { filename: 'agy-ru/bundle.js' }).runInNewContext(sandbox);
      assert.equal(doc.querySelectorAll('#agy-ru-chat-bar').length, 1);

      // Проверяем реальный запуск Install-Russifier.ps1 -Check на синтетическом .asar
      const psOut = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', INSTALLER_PS1, '-Check', '-AppPath', asarPath],
        { encoding: 'utf8', windowsHide: true },
      );
      assert.match(psOut, /2\.25\.0-bundle/);

      if (win.__agyRuRuntime) win.__agyRuRuntime.destroy();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('сохраняет записи unpacked: true без .bak.unpacked и запускает бандл внутри sandboxed preload без файлового require', async () => {
    const tmp = makeTempDir('cockpit-t07-sandbox-');
    try {
      const srcDir = path.join(tmp, 'src');
      const resourcesDir = path.join(tmp, 'resources');
      fs.mkdirSync(path.join(srcDir, 'dist'), { recursive: true });
      fs.mkdirSync(path.join(srcDir, 'native'), { recursive: true });
      fs.mkdirSync(resourcesDir, { recursive: true });

      fs.writeFileSync(
        path.join(srcDir, 'package.json'),
        JSON.stringify({ name: 'antigravity', version: '2.34.0-sandbox', main: 'dist/main.js' }),
        'utf8',
      );
      fs.writeFileSync(path.join(srcDir, 'dist', 'main.js'), '"use strict";\nmodule.exports = {};\n', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'dist', 'preload.js'), '"use strict";\n', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'native', 'addon.node'), 'FAKE_NATIVE_BINARY', 'utf8');

      const asarPath = path.join(resourcesDir, 'app.asar');
      await asar.createPackageWithOptions(srcDir, asarPath, { unpack: '*.node' });

      // Повторный патч без папки app.asar.orig.2.34.0-sandbox.bak.unpacked обязан пройти без ENOENT
      const p1 = await patchAsar({ appPath: asarPath, skipProcessCheck: true });
      const p2 = await patchAsar({ appPath: asarPath, skipProcessCheck: true });
      assert.equal(p1.ok, true);
      assert.equal(p2.rebuiltFromBackup, true);

      const rawHeader = asar.getRawHeader(asarPath);
      assert.equal(rawHeader.header.files.native.files['addon.node'].unpacked, true);

      // Эмуляция Electron sandbox: true в preload.js (разрешён ТОЛЬКО require('electron'))
      const preloadCode = asar.extractFile(asarPath, 'dist/preload.js').toString('utf8');
      const { doc, win } = createFakeDom({ href: 'app://antigravity/conversation/conv-sbx-1' });
      const menuBtn = doc.createElement('button');
      menuBtn.textContent = 'View Usage';
      doc.body.appendChild(menuBtn);
      const inputWrap = doc.createElement('div');
      const composer = doc.createElement('div');
      composer.setAttribute('data-testid', 'chat-input-container');
      inputWrap.appendChild(composer);
      doc.body.appendChild(inputWrap);

      const now = Date.now();
      const sandboxRequire = (mod) => {
        if (mod === 'electron') {
          return {
            ipcRenderer: {
              invoke: async (ch) => {
                if (ch === 'agy-ru:read-hud') {
                  return {
                    version: 1,
                    updatedAtMs: now,
                    lastActiveId: 'conv-sbx-1',
                    sessions: {
                      'conv-sbx-1': {
                        ctxLeftStr: '850k',
                        ctxPct: 15,
                        thresholdPct: 50,
                        quota5hPct: 88,
                        quota5hReset: '3ч 10м',
                        quota7dPct: null,
                        agentsRunning: 1,
                        agentsDone: 2,
                        modeLabel: 'Авто',
                        updatedAtMs: now,
                      },
                    },
                  };
                }
                return null;
              },
            },
            contextBridge: {
              exposeInMainWorld: (key, api) => {
                win[key] = api;
              },
            },
          };
        }
        throw new Error(`Sandboxed preload forbids filesystem require: ${mod}`);
      };

      new vm.Script(preloadCode, { filename: 'dist/preload.js' }).runInNewContext({
        require: sandboxRequire,
        module: { exports: {} },
        exports: {},
        window: win,
        document: doc,
        globalThis: win,
        MutationObserver: win.MutationObserver,
        setInterval: () => 1,
        clearInterval: () => {},
        console,
      });

      await new Promise((r) => setTimeout(r, 25));
      assert.equal(menuBtn.textContent, 'Лимиты и расход');
      assert.ok(doc.getElementById('agy-ru-chat-bar'), 'chat-bar должен смонтироваться внутри sandboxed preload');
      assert.match(doc.getElementById('agy-ru-chat-bar').textContent, /Память: 850k ост\./);

      if (win.__agyRuRuntime) win.__agyRuRuntime.destroy();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('автоматически раскрывает «Пульт Сессии» ровно 1 раз в новой беседе (0 токенов) и не мешает ручному сворачиванию', async () => {
    const dom = createFakeDom({ href: 'app://antigravity/conversation/conv-auto-open-1' });
    const wrap = dom.doc.createElement('div');
    const composer = dom.doc.createElement('div');
    composer.setAttribute('data-testid', 'chat-input-container');
    wrap.appendChild(composer);
    dom.doc.body.appendChild(wrap);

    let tabClicks = 0;
    const auxTab = dom.doc.createElement('button');
    auxTab.setAttribute('role', 'tab');
    auxTab.setAttribute('aria-selected', 'false');
    auxTab.textContent = 'Пульт Сессии';
    auxTab.addEventListener('click', () => {
      tabClicks += 1;
      auxTab.setAttribute('aria-selected', 'true');
    });
    dom.doc.body.appendChild(auxTab);

    const now = Date.now();
    const ctrl = chatBarMod.createChatBarController({
      document: dom.doc,
      window: dom.win,
      pollIntervalMs: 0,
      autoOpenNewSession: true,
      now: () => now,
      readHud: async () => ({
        version: 1,
        autoOpenInNewSession: true,
        updatedAtMs: now,
        sessions: {},
      }),
    });

    ctrl.mount();
    await ctrl.refresh();
    assert.equal(tabClicks, 1, 'Первая отрисовка новой беседы должна однократно раскрыть Пульт Сессии');

    // Владелец вручную свернул шторку — повторные опросы НЕ должны открывать её снова в этой же беседе!
    auxTab.setAttribute('aria-selected', 'false');
    await ctrl.refresh();
    await ctrl.refresh();
    assert.equal(tabClicks, 1, 'Повторные циклы опроса не должны навязчиво переоткрывать свернутый Пульт');

    ctrl.destroy();
  });

  it('Apply-SafePermissions.ps1 создаёт бэкап config.json.orig.bak, очищает changelog из allow, ставит deny/ask и откатывается по -Restore', () => {
    const tmp = makeTempDir('cockpit-safe-perms-');
    try {
      const cfgPath = path.join(tmp, 'config.json');
      const initialObj = {
        userSettings: {
          permissionPreset: 'AGENT_PERMISSION_PRESET_TURBO',
          enableTerminalSandbox: false,
          globalPermissionGrants: {
            allow: [
              'command($cl = (Invoke-WebRequest -Uri "https://antigravity.google/docs/changelog.md" -UseBasicParsing).Content)',
              'command(git status)',
            ],
          },
        },
      };
      const initialRaw = JSON.stringify(initialObj, null, 2) + '\n';
      fs.writeFileSync(cfgPath, initialRaw, 'utf8');

      const scriptPath = path.join(REPO_ROOT, 'shell-russifier', 'Apply-SafePermissions.ps1');
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-ConfigPath',
          cfgPath,
          '-UserProfileOverride',
          'C:\\Users\\testuser',
          '-Force',
        ],
        { encoding: 'utf8', windowsHide: true },
      );

      assert.equal(fs.existsSync(`${cfgPath}.orig.bak`), true);
      const updated = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      const grants = updated.userSettings.globalPermissionGrants;

      // Одноразовый changelog удалён, но пользовательский git status сохранён!
      assert.deepEqual(grants.allow, ['command(git status)']);
      assert.equal(grants.deny.includes('read_file(/Users/testuser/.hh)'), true);
      assert.equal(grants.deny.includes('read_file(/Users/testuser/.ssh)'), true);
      assert.equal(grants.deny.includes('write_file(.git/)'), true);
      assert.equal(grants.ask.includes('command(git push --force)'), true);
      assert.equal(grants.ask.includes('command(rm -rf)'), true);
      // Шумных правил на Invoke-RestMethod / curl нет
      assert.equal(grants.ask.some((r) => /Invoke-RestMethod|curl/i.test(r)), false);

      // Проверка -Check
      const checkOut = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ConfigPath', cfgPath, '-Check'],
        { encoding: 'utf8', windowsHide: true },
      );
      assert.match(checkOut, /Проверка завершена без изменения файлов/);

      // Проверка полного отката -Restore
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ConfigPath', cfgPath, '-Restore', '-Force'],
        { encoding: 'utf8', windowsHide: true },
      );
      assert.equal(fs.readFileSync(cfgPath, 'utf8'), initialRaw);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('при отправке первого сообщения владельца в любой сессии (сигнал autoOpenConvId из PreInvocation или новый convId) раскрывает [data-testid="toggle-aux-sidebar"] и активирует закреплённую вкладку Пульта', async () => {
    // В момент отправки первого сообщения срабатывает PreInvocation и присылает свежий autoOpenConvId в HUD
    const dom = createFakeDom({ href: 'http://127.0.0.1:5387/?project=59adb88f' });
    dom.win.location.pathname = '/';
    dom.win.location.search = '?project=59adb88f';
    dom.win.sessionStorage = {
      _m: new Map([['agy_ru_auto_opened_convs', JSON.stringify(['old-finished-conv-1'])]]),
      getItem(k) { return this._m.get(k) || null; },
      setItem(k, v) { this._m.set(k, String(v)); },
    };

    const inputBox = dom.doc.createElement('div');
    inputBox.setAttribute('data-testid', 'agent-input-box');
    dom.doc.body.appendChild(inputBox);

    // Свёрнутая правая шторка Antigravity 2.34.0
    let sidebarExpanded = false;
    const toggleSidebarBtn = dom.doc.createElement('button');
    toggleSidebarBtn.setAttribute('data-testid', 'toggle-aux-sidebar');
    toggleSidebarBtn.setAttribute('aria-expanded', 'false');
    toggleSidebarBtn.addEventListener('click', () => {
      sidebarExpanded = !sidebarExpanded;
      toggleSidebarBtn.setAttribute('aria-expanded', sidebarExpanded ? 'true' : 'false');
    });
    dom.doc.body.appendChild(toggleSidebarBtn);

    // Полоска вкладок sidePanelV2 с закреплённой вкладкой Пульта (но активна пока пустая newTab__empty)
    const strip = dom.doc.createElement('div');
    strip.setAttribute('data-side-panel-strip', 'true');
    strip.setAttribute('data-active-tab-id', 'newTab__empty');
    const pinnedCockpitTab = dom.doc.createElement('button');
    pinnedCockpitTab.setAttribute('data-tab-id', 'sidecar__antigravity-ru-cockpit/cockpit__/');
    pinnedCockpitTab.textContent = 'Пульт Сессии';
    let tabClicked = 0;
    pinnedCockpitTab.addEventListener('click', () => {
      tabClicked += 1;
      strip.setAttribute('data-active-tab-id', 'sidecar__antigravity-ru-cockpit/cockpit__/');
    });
    strip.appendChild(pinnedCockpitTab);
    dom.doc.body.appendChild(strip);

    const now = Date.now();
    let hudSnapshot = {
      version: 1,
      autoOpenInNewSession: true,
      updatedAtMs: now,
      lastActiveId: 'old-finished-conv-1',
      sessions: {
        'old-finished-conv-1': {
          ctxLeftStr: '400k',
          ctxPct: 22,
          thresholdPct: 80,
          quota5hPct: 90,
          quota7dPct: 85,
          agentsRunning: 0,
          agentsDone: 1,
          modeLabel: 'Авто',
          updatedAtMs: now,
        },
      },
    };

    const ctrl = chatBarMod.createChatBarController({
      document: dom.doc,
      window: dom.win,
      pollIntervalMs: 0,
      autoOpenNewSession: true,
      now: () => now,
      readHud: async () => hudSnapshot,
    });

    // 1. Пока на пустом стартовом экране ещё не отправлено первое сообщение — не мигаем шторкой вхолостую
    ctrl.mount();
    await ctrl.refresh();
    assert.equal(sidebarExpanded, false, 'Пустой экран до первого сообщения не должен дёргать шторку');

    // 2. Владелец отправил первое сообщение -> PreInvocation записал autoOpenConvId = 'first-msg-conv-2'
    hudSnapshot = {
      ...hudSnapshot,
      lastActiveId: 'first-msg-conv-2',
      autoOpenConvId: 'first-msg-conv-2',
      autoOpenRequestedAtMs: now,
      sessions: {
        ...hudSnapshot.sessions,
        'first-msg-conv-2': {
          ctxLeftStr: '512k',
          ctxPct: 0,
          thresholdPct: 80,
          quota5hPct: 90,
          quota7dPct: 85,
          agentsRunning: 0,
          agentsDone: 0,
          modeLabel: 'Авто',
          updatedAtMs: now,
        },
      },
    };
    await ctrl.refresh();

    assert.equal(sidebarExpanded, true, 'При первом сообщении владельца правая шторка автоматически раскрывается');
    assert.equal(tabClicked, 1, 'Закреплённая вкладка Пульта активируется');
    assert.equal(strip.getAttribute('data-active-tab-id'), 'sidecar__antigravity-ru-cockpit/cockpit__/');

    ctrl.destroy();
  });

  it('preload-инжекция patcher.mjs однократно закрепляет вкладку Пульта в aux-pane-v2-pinned-tabs, а Install-Russifier.ps1 заодно применяет защитные правила разрешений', async () => {
    const tmp = makeTempDir('cockpit-pin-and-perms-');
    try {
      const srcDir = path.join(tmp, 'src');
      const resourcesDir = path.join(tmp, 'resources');
      const cfgPath = path.join(tmp, 'config.json');
      fs.mkdirSync(path.join(srcDir, 'dist'), { recursive: true });
      fs.mkdirSync(resourcesDir, { recursive: true });

      fs.writeFileSync(
        path.join(srcDir, 'package.json'),
        JSON.stringify({ name: 'antigravity', version: '2.34.0-pin', main: 'dist/main.js' }),
        'utf8',
      );
      fs.writeFileSync(path.join(srcDir, 'dist', 'main.js'), '"use strict";\nmodule.exports = {};\n', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'dist', 'preload.js'), '"use strict";\n', 'utf8');
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({ userSettings: { globalPermissionGrants: { allow: [] } } }, null, 2) + '\n',
        'utf8',
      );

      const asarPath = path.join(resourcesDir, 'app.asar');
      await asar.createPackage(srcDir, asarPath);

      // Единый запуск Install-Russifier.ps1 обновляет И app.asar, И config.json за один вызов!
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          INSTALLER_PS1,
          '-AppPath',
          asarPath,
          '-PermissionsConfigPath',
          cfgPath,
          '-Force',
        ],
        { encoding: 'utf8', windowsHide: true },
      );

      const updatedCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      assert.equal(updatedCfg.userSettings.globalPermissionGrants.deny.length, 5);
      assert.equal(updatedCfg.userSettings.globalPermissionGrants.ask.length, 23);
      assert.equal(fs.existsSync(`${cfgPath}.orig.bak`), true);

      // Проверяем авто-закрепление вкладки Пульта через storage:get-items / storage:update-items в preload.js
      const preloadCode = asar.extractFile(asarPath, 'dist/preload.js').toString('utf8');
      const { doc, win } = createFakeDom({ href: 'http://127.0.0.1:5387/' });
      const storedItems = {
        'aux-pane-v2-pinned-tabs': JSON.stringify([{ kind: 'review' }]),
      };
      const sandboxRequire = (mod) => {
        if (mod === 'electron') {
          return {
            ipcRenderer: {
              invoke: async (ch, payload) => {
                if (ch === 'storage:get-items') return { ...storedItems };
                if (ch === 'storage:update-items' && payload) {
                  Object.assign(storedItems, payload);
                  return null;
                }
                return null;
              },
            },
            contextBridge: {
              exposeInMainWorld: (key, api) => { win[key] = api; },
            },
          };
        }
        throw new Error(`Unexpected require: ${mod}`);
      };

      new vm.Script(preloadCode, { filename: 'dist/preload.js' }).runInNewContext({
        require: sandboxRequire,
        module: { exports: {} },
        exports: {},
        window: win,
        document: doc,
        globalThis: win,
        MutationObserver: win.MutationObserver,
        setInterval: () => 1,
        clearInterval: () => {},
        console,
      });

      await new Promise((r) => setTimeout(r, 30));
      const pinnedAfter = JSON.parse(storedItems['aux-pane-v2-pinned-tabs']);
      assert.equal(
        pinnedAfter.some((p) => p.kind === 'sidecar' && p.sidecarId === 'antigravity-ru-cockpit/cockpit'),
        true,
        'Вкладка Пульт Сессии должна быть автоматически добавлена в aux-pane-v2-pinned-tabs',
      );
      assert.equal(
        pinnedAfter.some((p) => p.kind === 'review'),
        true,
        'Существующие закреплённые вкладки владельца (review) обязаны сохраняться',
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('chat-bar.js мгновенно переключает правую шторку на доску Роя (swarm/swarm_board) по postMessage из Пульта или сигналу openSidecarId в HUD', async () => {
    const { doc, win } = createFakeDom({ href: 'http://127.0.0.1:5387/?cascadeId=swarm-conv-1' });
    const composerWrap = doc.createElement('div');
    const composer = doc.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    composerWrap.appendChild(composer);
    doc.body.appendChild(composerWrap);

    let sidebarExpanded = false;
    const toggleBtn = doc.createElement('button');
    toggleBtn.setAttribute('data-testid', 'toggle-aux-sidebar');
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.addEventListener('click', () => {
      sidebarExpanded = !sidebarExpanded;
      toggleBtn.setAttribute('aria-expanded', sidebarExpanded ? 'true' : 'false');
    });
    doc.body.appendChild(toggleBtn);

    const strip = doc.createElement('div');
    strip.setAttribute('data-side-panel-strip', 'true');
    strip.setAttribute('data-active-tab-id', 'sidecar__antigravity-ru-cockpit/cockpit__/');
    doc.body.appendChild(strip);

    let swarmClicks = 0;
    const swarmMenuItem = doc.createElement('button');
    swarmMenuItem.setAttribute('data-testid', 'plugins-submenu-item');
    swarmMenuItem.setAttribute('data-sidecar-id', 'swarm/swarm_board');
    swarmMenuItem.addEventListener('click', () => {
      swarmClicks++;
      strip.setAttribute('data-active-tab-id', 'sidecar__swarm/swarm_board__/');
    });
    doc.body.appendChild(swarmMenuItem);

    const ctrl = chatBarMod.createChatBarController({
      document: doc,
      window: win,
      pollIntervalMs: 0,
      readHud: async () => null,
    });
    ctrl.mount();

    // 1. Мгновенное переключение по postMessage из iframe Пульта
    win.postMessage({ type: 'agy-ru:open-sidecar-tab', sidecarId: 'swarm/swarm_board' });
    assert.equal(sidebarExpanded, true, 'Правая шторка должна раскрыться при переходе в Рой');
    assert.equal(swarmClicks, 1, 'Должна активироваться вкладка/пункт плагина swarm/swarm_board');
    assert.equal(strip.getAttribute('data-active-tab-id'), 'sidecar__swarm/swarm_board__/');

    ctrl.destroy();
  });

  it('chat-bar.js дожидается асинхронной отрисовки React (новая вкладка -> Расширения -> Рой), не кликает Файлы/папку и подавляет дубль HUD', async () => {
    const { doc, win } = createFakeDom({ href: 'http://127.0.0.1:5387/?cascadeId=swarm-async-1' });

    const strip = doc.createElement('div');
    strip.setAttribute('data-side-panel-strip', 'true');
    strip.setAttribute('data-active-tab-id', 'sidecar__antigravity-ru-cockpit/cockpit__/');
    doc.body.appendChild(strip);

    let folderClicks = 0;
    const fakeFolderBtn = doc.createElement('button');
    fakeFolderBtn.setAttribute('data-testid', 'file-tree-folder');
    fakeFolderBtn.textContent = 'swarm';
    fakeFolderBtn.addEventListener('click', () => {
      folderClicks++;
    });
    doc.body.appendChild(fakeFolderBtn);

    let newTabClicks = 0;
    let filesCardClicks = 0;
    let extCardClicks = 0;
    let swarmClicks = 0;

    const newTabBtn = doc.createElement('button');
    newTabBtn.setAttribute('data-testid', 'side-panel-new-tab-button');
    newTabBtn.addEventListener('click', () => {
      newTabClicks++;
      setTimeout(() => {
        const view = doc.createElement('div');
        view.setAttribute('data-testid', 'side-panel-new-tab-view');

        const filesCard = doc.createElement('button');
        filesCard.setAttribute('data-testid', 'new-tab-card-files');
        filesCard.textContent = 'Файлы';
        filesCard.addEventListener('click', () => {
          filesCardClicks++;
        });
        view.appendChild(filesCard);

        const extCard = doc.createElement('button');
        extCard.setAttribute('data-testid', 'new-tab-card-extensions');
        extCard.setAttribute('aria-expanded', 'false');
        extCard.textContent = 'Расширения';
        extCard.addEventListener('click', () => {
          extCardClicks++;
          extCard.setAttribute('aria-expanded', 'true');
          setTimeout(() => {
            const swarmItem = doc.createElement('button');
            swarmItem.setAttribute('data-testid', 'plugins-submenu-item');
            swarmItem.setAttribute('data-sidecar-id', 'swarm/swarm_board');
            swarmItem.textContent = 'Рой';
            swarmItem.addEventListener('click', () => {
              swarmClicks++;
              strip.setAttribute('data-active-tab-id', 'sidecar__swarm/swarm_board__/');
            });
            view.appendChild(swarmItem);
          }, 25);
        });
        view.appendChild(extCard);

        doc.body.appendChild(view);
      }, 25);
    });
    strip.appendChild(newTabBtn);

    let nowMs = 1_700_000_000_000;
    const ctrl = chatBarMod.createChatBarController({
      document: doc,
      window: win,
      pollIntervalMs: 0,
      now: () => nowMs,
      readHud: async () => null,
    });
    // Вызываем start() БЕЗ поля ввода чата — слушатель message должен быть привязан сразу
    ctrl.start();

    win.postMessage({ type: 'agy-ru:open-sidecar-tab', sidecarId: 'swarm/swarm_board' });
    await new Promise((resolve) => setTimeout(resolve, 260));

    assert.equal(folderClicks, 0, 'Запрещено нажимать кнопку папки в дереве файлов');
    assert.equal(filesCardClicks, 0, 'Запрещено нажимать карточку Файлы на экране новой вкладки');
    assert.equal(newTabClicks, 1, 'Кнопка новой вкладки должна нажаться ровно 1 раз');
    assert.equal(extCardClicks, 1, 'Карточка Расширения должна раскрыться после асинхронного рендера');
    assert.equal(swarmClicks, 1, 'Пункт swarm/swarm_board должен кликнуться после рендера подменю');
    assert.equal(strip.getAttribute('data-active-tab-id'), 'sidecar__swarm/swarm_board__/');

    // Повторный дублирующий сигнал из HUD через 1 секунду не должен повторно открывать "+"
    nowMs += 1000;
    ctrl.applyHudSnapshot({
      version: 1,
      lastActiveId: 'swarm-async-1',
      updatedAtMs: nowMs,
      openSidecarId: 'swarm/swarm_board',
      openSidecarRequestedAtMs: nowMs,
      sessions: {
        'swarm-async-1': { ctxLeftStr: '400k', ctxPct: 20, updatedAtMs: nowMs },
      },
    });
    assert.equal(newTabClicks, 1, 'Дублирующий сигнал HUD в пределах 5с не должен повторно нажимать "+"');

    ctrl.destroy();
  });

  it('chat-bar.js находит уже открытую вкладку Роя со счётчиком (например «Рой 3») внутри полосы шторки', () => {
    const { doc, win } = createFakeDom({ href: 'http://127.0.0.1:5387/?cascadeId=swarm-badge-1' });
    const strip = doc.createElement('div');
    strip.setAttribute('data-side-panel-strip', 'true');
    strip.setAttribute('data-active-tab-id', 'sidecar__antigravity-ru-cockpit/cockpit__/');

    let tabClicks = 0;
    const swarmTab = doc.createElement('button');
    swarmTab.setAttribute('role', 'tab');
    swarmTab.textContent = 'Рой 3';
    swarmTab.addEventListener('click', () => {
      tabClicks++;
      strip.setAttribute('data-active-tab-id', 'sidecar__swarm/swarm_board__/');
    });
    strip.appendChild(swarmTab);
    doc.body.appendChild(strip);

    const opened = chatBarMod.ensureSidecarTabOpen(doc, win, 'swarm/swarm_board');
    assert.equal(opened, true);
    assert.equal(tabClicks, 1, 'Должна активироваться вкладка «Рой 3» внутри полосы шторки');
  });
});

describe('Доска Роя (swarm_board): перевод изолированного plugin:// фрейма, защита контента и синхронизация RU <-> EN', () => {
  it('agy-ru/swarm-board-bundle.js переводит UI Доски Роя, защищает посты/Raw/имена, пропускает чужие плагины и переключается RU <-> EN', async () => {
    const tmp = makeTempDir('cockpit-t07-swarm-');
    try {
      const { asarPath } = await createSyntheticElectronAsar(tmp, '2.37.0-test');
      const res = await patchAsar({ appPath: asarPath, skipProcessCheck: true });
      assert.equal(res.ok, true);
      assert.ok(res.validatedFiles.includes('agy-ru/swarm-board-ru.js'));
      assert.ok(res.validatedFiles.includes('agy-ru/swarm-board-bundle.js'));

      const manifest = JSON.parse(asar.extractFile(asarPath, 'agy-ru/manifest.json').toString('utf8'));
      assert.equal(manifest.swarmBoardTranslation, true);
      assert.ok(Array.isArray(manifest.ipcChannels) && manifest.ipcChannels.includes('agy-ru:set-lang'));

      const swarmBundleCode = asar.extractFile(asarPath, 'agy-ru/swarm-board-bundle.js').toString('utf8');
      assert.doesNotThrow(() => new vm.Script(swarmBundleCode, { filename: 'agy-ru/swarm-board-bundle.js' }));

      // 1. Чужой plugin:// фрейм (например наш Пульт Сессии) без маркеров Доски Роя должен быть проигнорирован
      const otherDom = createFakeDom({ href: 'plugin://cockpit-ui/' });
      const otherBtn = otherDom.doc.createElement('button');
      otherBtn.textContent = 'Board';
      otherDom.doc.body.appendChild(otherBtn);
      const otherSandbox = {
        window: otherDom.win,
        document: otherDom.doc,
        localStorage: otherDom.win.localStorage,
        MutationObserver: otherDom.FakeMutationObserver,
        console,
      };
      otherSandbox.globalThis = otherSandbox;
      new vm.Script(swarmBundleCode, { filename: 'agy-ru/swarm-board-bundle.js' }).runInNewContext(otherSandbox);
      const otherEngine = otherSandbox.__agyRuSwarmBoard.bootSwarmBoardRu({
        document: otherDom.doc,
        window: otherDom.win,
        initialLang: 'ru',
      });
      assert.equal(otherEngine, null, 'Чужой sidecar без маркеров Доски Роя не должен переводиться');
      assert.equal(otherBtn.textContent, 'Board');

      // 2. Настоящая Доска Роя: проверяем статический и динамический перевод + защищённые зоны контента
      const { doc, win, FakeMutationObserver } = createFakeDom({ href: 'plugin://swarm-board/' });
      doc.title = 'Swarm';

      const board = doc.createElement('div');
      board.id = 'board';
      board.setAttribute('data-testid', 'swarm-board');

      const tabOverview = doc.createElement('button');
      tabOverview.textContent = 'Overview';
      const tabBoard = doc.createElement('button');
      tabBoard.textContent = 'Board';
      const tabMembers = doc.createElement('button');
      tabMembers.textContent = 'Members';
      const tabGraph = doc.createElement('button');
      tabGraph.textContent = 'Graph';
      const tabRaw = doc.createElement('button');
      tabRaw.textContent = 'Raw';
      const liveBadge = doc.createElement('span');
      liveBadge.setAttribute('title', 'Updates automatically');
      liveBadge.textContent = 'Live';

      const searchInput = doc.createElement('input');
      searchInput.setAttribute('placeholder', 'Search');
      searchInput.setAttribute('aria-label', 'Search posts');

      const filterSelect = doc.createElement('select');
      const optFromAny = doc.createElement('option');
      optFromAny.textContent = 'From anyone';
      const optFromWorker = doc.createElement('option');
      optFromWorker.textContent = 'From architect';
      filterSelect.appendChild(optFromAny);
      filterSelect.appendChild(optFromWorker);

      const divider = doc.createElement('div');
      divider.textContent = 'New';

      const legendMention = doc.createElement('span');
      legendMention.textContent = '@mention, width = count';
      const legendAll = doc.createElement('span');
      legendAll.textContent = '@all posts, drawn by Expand @all';

      const progressWrap = doc.createElement('div');
      const progBold = doc.createElement('b');
      progBold.textContent = '3 of 5';
      progressWrap.appendChild(progBold);
      progressWrap.appendChild(doc.createTextNode(' tasks done'));

      const statusBadge = doc.createElement('span');
      statusBadge.textContent = 'Waiting on @coordinator';

      const emptyTitle = doc.createElement('h2');
      emptyTitle.setAttribute('data-testid', 'swarm-empty-title');
      emptyTitle.textContent = 'No swarm in this conversation';

      // Защищённые зоны контента (содержат слова из словаря, но НЕ должны переводиться!)
      const msgBody = doc.createElement('div');
      msgBody.className = 'msg-body md';
      const msgP = doc.createElement('p');
      msgP.textContent = 'Done';
      msgBody.appendChild(msgP);

      const msgAuthor = doc.createElement('span');
      msgAuthor.className = 'msg-author';
      msgAuthor.textContent = 'Board';

      const rawPre = doc.createElement('pre');
      rawPre.id = 'raw';
      rawPre.setAttribute('data-testid', 'swarm-raw');
      rawPre.textContent = 'Active';

      const memberNow = doc.createElement('div');
      memberNow.className = 'o2-mnow';
      memberNow.textContent = 'Running';

      for (const el of [
        tabOverview,
        tabBoard,
        tabMembers,
        tabGraph,
        tabRaw,
        liveBadge,
        searchInput,
        filterSelect,
        divider,
        legendMention,
        legendAll,
        progressWrap,
        statusBadge,
        emptyTitle,
        msgBody,
        msgAuthor,
        rawPre,
        memberNow,
      ]) {
        board.appendChild(el);
      }
      doc.body.appendChild(board);

      const swarmSandbox = {
        window: win,
        document: doc,
        localStorage: win.localStorage,
        MutationObserver: FakeMutationObserver,
        console,
      };
      swarmSandbox.globalThis = swarmSandbox;
      new vm.Script(swarmBundleCode, { filename: 'agy-ru/swarm-board-bundle.js' }).runInNewContext(swarmSandbox);
      const engine = swarmSandbox.__agyRuSwarmBoard.bootSwarmBoardRu({
        document: doc,
        window: win,
        initialLang: 'ru',
      });
      assert.ok(engine, 'Движок перевода Доски Роя должен запуститься');

      // Проверяем переводы UI
      assert.equal(doc.title, 'Рой');
      assert.equal(tabOverview.textContent, 'Обзор');
      assert.equal(tabBoard.textContent, 'Доска');
      assert.equal(tabMembers.textContent, 'Участники');
      assert.equal(tabGraph.textContent, 'Граф');
      assert.equal(tabRaw.textContent, 'Исходник');
      assert.equal(liveBadge.textContent, 'В эфире');
      assert.equal(liveBadge.getAttribute('title'), 'Обновляется автоматически');
      assert.equal(searchInput.getAttribute('placeholder'), 'Поиск');
      assert.equal(searchInput.getAttribute('aria-label'), 'Поиск по сообщениям');
      assert.equal(optFromAny.textContent, 'От любого');
      assert.equal(optFromWorker.textContent, 'От architect');
      assert.equal(divider.textContent, 'Новые');
      assert.equal(legendMention.textContent, '@упоминание, толщина = кол-во');
      assert.equal(legendAll.textContent, 'посты @all (видны при «Раскрыть @all»)');
      assert.equal(progressWrap.textContent, '3 из 5 задач выполнено');
      assert.equal(statusBadge.textContent, 'Ждёт @coordinator');
      assert.equal(emptyTitle.textContent, 'В этой беседе нет Роя');

      // Проверяем динамическую вставку нового элемента через MutationObserver
      const dynBtn = doc.createElement('button');
      dynBtn.textContent = 'Show 20 earlier posts (40 older)';
      board.appendChild(dynBtn);
      assert.equal(dynBtn.textContent, 'Показать ранние посты: 20 (ещё 40)');

      const dynAgo = doc.createElement('span');
      dynAgo.textContent = 'last seen 5m ago';
      board.appendChild(dynAgo);
      assert.equal(dynAgo.textContent, 'был(а) 5 мин назад');

      // Проверяем строгую защиту контента агентов и Raw
      assert.equal(msgP.textContent, 'Done', 'Текст сообщения агента в .msg-body не должен переводиться');
      assert.equal(msgAuthor.textContent, 'Board', 'Имя автора в .msg-author не должно переводиться');
      assert.equal(rawPre.textContent, 'Active', 'Содержимое вкладки #raw не должно переводиться');
      assert.equal(memberNow.textContent, 'Running', 'Последний пост участника в .o2-mnow не должен переводиться');

      // Проверяем обратное переключение RU -> EN -> RU
      engine.setLanguage('en');
      assert.equal(doc.title, 'Swarm');
      assert.equal(tabBoard.textContent, 'Board');
      assert.equal(divider.textContent, 'New');
      assert.equal(statusBadge.textContent, 'Waiting on @coordinator');
      assert.equal(dynBtn.textContent, 'Show 20 earlier posts (40 older)');

      engine.setLanguage('ru');
      assert.equal(doc.title, 'Рой');
      assert.equal(tabBoard.textContent, 'Доска');
      assert.equal(divider.textContent, 'Новые');
      assert.equal(statusBadge.textContent, 'Ждёт @coordinator');
      assert.equal(dynBtn.textContent, 'Показать ранние посты: 20 (ещё 40)');

      engine.destroy();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('патченный main.js автоматически внедряет перевод в дочерний plugin:// фрейм и рассылает смену языка agy-ru:set-lang', async () => {
    const tmp = makeTempDir('cockpit-t07-main-swarm-');
    try {
      const { asarPath } = await createSyntheticElectronAsar(tmp, '2.37.0-test');
      await patchAsar({ appPath: asarPath, skipProcessCheck: true });

      const appDir = path.join(tmp, 'unpacked-app');
      fs.mkdirSync(path.join(appDir, 'agy-ru'), { recursive: true });
      const patchedMain = asar.extractFile(asarPath, 'main.js').toString('utf8');
      const swarmBundle = asar.extractFile(asarPath, 'agy-ru/swarm-board-bundle.js').toString('utf8');
      fs.writeFileSync(path.join(appDir, 'agy-ru', 'swarm-board-bundle.js'), swarmBundle, 'utf8');

      const ipcHandlers = new Map();
      const appListeners = new Map();
      const wcListeners = new Map();
      const executedOnSwarm = [];
      const executedOnHttps = [];

      const swarmFrame = {
        url: 'plugin://abc123swarm/',
        executeJavaScript: async (code) => {
          executedOnSwarm.push(code);
          return true;
        },
      };
      const httpsFrame = {
        url: 'https://example.com/',
        executeJavaScript: async (code) => {
          executedOnHttps.push(code);
          return true;
        },
      };
      const fakeMainFrame = {
        url: 'http://127.0.0.1:5387/',
        framesInSubtree: [swarmFrame, httpsFrame],
      };
      fakeMainFrame.framesInSubtree.unshift(fakeMainFrame);

      const fakeWebContents = {
        mainFrame: fakeMainFrame,
        on: (ev, fn) => {
          if (!wcListeners.has(ev)) wcListeners.set(ev, []);
          wcListeners.get(ev).push(fn);
        },
      };

      const fakeElectron = {
        app: {
          isReady: () => true,
          getAppPath: () => appDir,
          on: (ev, fn) => {
            if (!appListeners.has(ev)) appListeners.set(ev, []);
            appListeners.get(ev).push(fn);
          },
        },
        ipcMain: {
          handle: (ch, fn) => ipcHandlers.set(ch, fn),
          removeHandler: (ch) => ipcHandlers.delete(ch),
        },
        webFrameMain: {
          fromId: (pid, rid) => {
            if (pid === 10 && rid === 1) return swarmFrame;
            if (pid === 10 && rid === 2) return httpsFrame;
            return null;
          },
        },
        webContents: {
          getAllWebContents: () => [],
        },
        BrowserWindow: {
          getAllWindows: () => [{ webContents: fakeWebContents }],
        },
      };

      const fakeHome = path.join(tmp, 'fake-home');
      fs.mkdirSync(fakeHome, { recursive: true });
      const fakeOs = { ...os, homedir: () => fakeHome };

      const sandbox = {
        module: { exports: {} },
        exports: {},
        __dirname: appDir,
        require: (name) => {
          if (name === 'electron') return fakeElectron;
          if (name === 'fs') return fs;
          if (name === 'os') return fakeOs;
          if (name === 'path') return path;
          throw new Error('Unexpected require: ' + name);
        },
        console,
        Promise,
        WeakSet,
      };
      new vm.Script(patchedMain, { filename: 'main.js' }).runInNewContext(sandbox);

      assert.ok(ipcHandlers.has('agy-ru:get-lang'), 'Должен зарегистрироваться IPC agy-ru:get-lang');
      assert.ok(ipcHandlers.has('agy-ru:set-lang'), 'Должен зарегистрироваться IPC agy-ru:set-lang');
      assert.equal(await ipcHandlers.get('agy-ru:get-lang')(), 'ru');

      // Эмулируем появление окна и загрузку фреймов
      for (const fn of appListeners.get('web-contents-created') || []) {
        fn({}, fakeWebContents);
      }
      for (const fn of wcListeners.get('did-frame-finish-load') || []) {
        fn({}, true, 10, 0); // mainFrame — пропускаем
        fn({}, false, 10, 2); // https:// — пропускаем
        fn({}, false, 10, 1); // plugin:// — внедряем бандл
      }

      assert.equal(executedOnHttps.length, 0, 'Внешние https-фреймы не должны получать инъекцию');
      assert.equal(executedOnSwarm.length, 1, 'Дочерний plugin:// фрейм должен получить бандл Доски Роя');
      assert.match(executedOnSwarm[0], /bootSwarmBoardRu\(\{initialLang:"ru"\}\)/);

      // Переключение языка на EN должно разослаться во все plugin:// фреймы
      const nextLang = await ipcHandlers.get('agy-ru:set-lang')({}, 'en');
      assert.equal(nextLang, 'en');
      assert.equal(executedOnSwarm.length, 2);
      assert.match(executedOnSwarm[1], /__agyRuSwarmI18n\.setLanguage\("en"\)/);
      assert.equal(executedOnHttps.length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('кнопка [RU] | EN встаёт слева в шапке сразу справа от кнопки поиска (и не уезжает к правым системным кнопкам)', () => {
    const { doc, win } = createFakeDom({ href: 'http://127.0.0.1:5387/' });
    const dict = JSON.parse(fs.readFileSync(DICT_PATH, 'utf8'));

    const engine = i18nMod.createI18nEngine({
      document: doc,
      window: win,
      dictionary: dict,
    });
    engine.start();

    const toggleBtn = engine.getToggleButton();
    assert.ok(toggleBtn);
    assert.equal(toggleBtn.getAttribute('data-agy-ru-docked'), 'fallback');
    assert.equal(toggleBtn.style.position, 'fixed');
    assert.equal(toggleBtn.style.left, '196px', 'Запасная позиция должна быть в левой части шапки');
    assert.equal(toggleBtn.style.right, '', 'Кнопка не должна прилипать к правому краю под кнопками Windows');

    // Эмулируем асинхронный рендер верхней шапки Antigravity: слева [Сайдбар][←][→][🔍], справа [Шторка]
    const topBar = doc.createElement('header');
    const leftGroup = doc.createElement('div');
    leftGroup.className = 'left-nav-group';
    const sidebarBtn = doc.createElement('button');
    sidebarBtn.setAttribute('aria-label', 'Toggle Sidebar');
    const backBtn = doc.createElement('button');
    backBtn.setAttribute('aria-label', 'Go Back');
    const fwdBtn = doc.createElement('button');
    fwdBtn.setAttribute('aria-label', 'Go Forward');
    const searchWrap = doc.createElement('div');
    const searchBtn = doc.createElement('button');
    searchBtn.setAttribute('aria-label', 'Open Search');
    searchWrap.appendChild(searchBtn);

    leftGroup.appendChild(sidebarBtn);
    leftGroup.appendChild(backBtn);
    leftGroup.appendChild(fwdBtn);
    leftGroup.appendChild(searchWrap);

    const rightGroup = doc.createElement('div');
    const auxBtn = doc.createElement('button');
    auxBtn.setAttribute('data-testid', 'toggle-aux-sidebar');
    rightGroup.appendChild(auxBtn);

    topBar.appendChild(leftGroup);
    topBar.appendChild(rightGroup);
    doc.body.appendChild(topBar);

    // MutationObserver должен пересадить кнопку в левую группу сразу после обёртки кнопки поиска
    assert.equal(toggleBtn.getAttribute('data-agy-ru-docked'), 'left-toolbar');
    assert.equal(toggleBtn.parentNode, leftGroup);
    assert.equal(
      leftGroup.childNodes[leftGroup.childNodes.length - 1],
      toggleBtn,
      'Кнопка RU | EN должна встать сразу справа от кнопки поиска в левой группе',
    );
    assert.equal(toggleBtn.style.position, 'static');
    assert.equal(toggleBtn.style.marginLeft, '6px');

    engine.destroy();
  });
});

describe('Antigravity 2.39.0 (v1.2.0): закрытие пропусков движка, атрибутов, слотов анимаций и нативных меню Electron', () => {
  it('переводит кнопку Stop, Gemini API Key, слоты data-slot-out, динамическую смену атрибутов и кнопки с data-message-id, защищая пузыри сообщений 2.39.0', () => {
    const dict = JSON.parse(fs.readFileSync(DICT_PATH, 'utf8'));
    const { doc, win } = createFakeDom();

    // 1. Кнопка Stop и Gemini API Key больше не блокируются protectedPatterns, но модели и хуки защищены
    const stopBtn = doc.createElement('button');
    stopBtn.textContent = 'Stop';
    stopBtn.setAttribute('aria-label', 'Stop');
    doc.body.appendChild(stopBtn);

    const apiKeyTitle = doc.createElement('h3');
    apiKeyTitle.textContent = 'Gemini API Key';
    doc.body.appendChild(apiKeyTitle);

    const hookLabel = doc.createElement('span');
    hookLabel.textContent = 'PreToolUse';
    doc.body.appendChild(hookLabel);

    const modelLabel = doc.createElement('span');
    modelLabel.textContent = 'Gemini 4 Carbon (High)';
    doc.body.appendChild(modelLabel);

    // 2. Разбитые слоты анимации Yvb ("Thinking for " + data-slot-out + "Worked for ") и типографское многоточие "…"
    const animWrap = doc.createElement('span');
    animWrap.appendChild(doc.createTextNode('Thinking for '));
    const slotOut = doc.createElement('span');
    slotOut.setAttribute('data-slot-out', 'Thought for');
    animWrap.appendChild(slotOut);
    doc.body.appendChild(animWrap);

    const ellipsisNode = doc.createElement('span');
    ellipsisNode.textContent = 'Loading preview\u2026';
    doc.body.appendChild(ellipsisNode);

    // 3. Плашка шагов плана и карточки инструментов 2.39.0
    const planChip = doc.createElement('button');
    planChip.textContent = '3/6 steps';
    planChip.setAttribute('aria-label', '3/6 steps. Show plan');
    doc.body.appendChild(planChip);

    const stepCard = doc.createElement('span');
    stepCard.textContent = 'Viewed package.json:1-40';
    doc.body.appendChild(stepCard);

    // 3b. Карточки и даты экрана «Расписание задач» (Automations / Scheduled Tasks)
    const schedFreq = doc.createElement('span');
    schedFreq.textContent = 'Daily at 9:00 AM';
    doc.body.appendChild(schedFreq);

    const schedNext = doc.createElement('span');
    schedNext.textContent = 'Next run tomorrow around 9:00 AM';
    doc.body.appendChild(schedNext);

    const schedHost = doc.createElement('span');
    schedHost.textContent = '· This computer · Same conversation';
    doc.body.appendChild(schedHost);

    const schedBacklog = doc.createElement('span');
    schedBacklog.textContent = 'Automation backlog (3)';
    doc.body.appendChild(schedBacklog);

    // 4. Кнопка действия у сообщения с data-message-id переводится, а пузырь agent-message-bubble — строго защищён
    const msgActionBtn = doc.createElement('button');
    msgActionBtn.setAttribute('data-testid', 'session-message-more-actions');
    msgActionBtn.setAttribute('data-message-id', 'msg-42');
    msgActionBtn.setAttribute('aria-label', 'Pin This Conversation');
    msgActionBtn.textContent = 'Reply';
    doc.body.appendChild(msgActionBtn);

    const agentBubble = doc.createElement('div');
    agentBubble.setAttribute('data-testid', 'agent-message-bubble');
    const agentText = doc.createElement('p');
    agentText.textContent = 'Approve & run';
    agentBubble.appendChild(agentText);
    doc.body.appendChild(agentBubble);

    const userContent = doc.createElement('div');
    userContent.setAttribute('data-testid', 'user-message-content');
    userContent.textContent = 'Banked Resets';
    doc.body.appendChild(userContent);

    const engine = i18nMod.createI18nEngine({
      document: doc,
      window: win,
      dictionary: dict,
      initialLang: 'ru',
    });
    engine.start();

    assert.equal(stopBtn.textContent, 'Остановить');
    assert.equal(stopBtn.getAttribute('aria-label'), 'Остановить');
    assert.equal(apiKeyTitle.textContent, 'Ключ Gemini API');
    assert.equal(hookLabel.textContent, 'PreToolUse');
    assert.equal(modelLabel.textContent, 'Gemini 4 Carbon (High)');

    assert.equal(animWrap.firstChild.nodeValue, 'Размышляет ');
    assert.equal(slotOut.getAttribute('data-slot-out'), 'Размышлял');
    assert.equal(ellipsisNode.textContent, 'Загрузка предпросмотра...');

    assert.equal(planChip.textContent, 'Шаги: 3/6');
    assert.equal(planChip.getAttribute('aria-label'), 'Шаги: 3/6. Показать план');
    assert.equal(stepCard.textContent, 'Просмотрен package.json:1-40');

    assert.equal(schedFreq.textContent, 'Ежедневно в 9:00 AM');
    assert.equal(schedNext.textContent, 'Следующий запуск завтра около 9:00 AM');
    assert.equal(schedHost.textContent, '· Этот компьютер · Тот же диалог');
    assert.equal(schedBacklog.textContent, 'Очередь расписания задач (3)');

    assert.equal(msgActionBtn.textContent, 'Ответить');
    assert.equal(msgActionBtn.getAttribute('aria-label'), 'Закрепить этот диалог');
    assert.equal(agentText.textContent, 'Approve & run', 'Текст ответа модели в agent-message-bubble не должен переводиться');
    assert.equal(userContent.textContent, 'Banked Resets', 'Текст пользователя в user-message-content не должен переводиться');

    // 5. Динамическое обновление атрибута React-ом (Pin -> Unpin) не залипает на старом переводе
    msgActionBtn.setAttribute('aria-label', 'Unpin This Conversation');
    assert.equal(msgActionBtn.getAttribute('aria-label'), 'Открепить этот диалог');

    // При переключении на EN возвращается именно новое актуальное английское значение
    engine.setLanguage('en');
    assert.equal(msgActionBtn.getAttribute('aria-label'), 'Unpin This Conversation');
    assert.equal(stopBtn.textContent, 'Stop');

    // Обратно на RU, а затем смена атрибута на произвольное имя файла, которого нет в словаре
    engine.setLanguage('ru');
    assert.equal(msgActionBtn.getAttribute('aria-label'), 'Открепить этот диалог');
    msgActionBtn.setAttribute('aria-label', 'custom-file-notes.md');
    assert.equal(msgActionBtn.getAttribute('aria-label'), 'custom-file-notes.md');

    engine.destroy();
  });

  it('патченный main.js переводит нативные меню Electron, трей и диалоги без мутации rawMenu, поддерживает WebContentsView и переключает RU <-> EN', async () => {
    const tmp = makeTempDir('cockpit-t07-native-menu-');
    try {
      const { asarPath } = await createSyntheticElectronAsar(tmp, '2.39.0-test');
      await patchAsar({ appPath: asarPath, skipProcessCheck: true });

      const patchedMain = asar.extractFile(asarPath, 'main.js').toString('utf8');
      const ipcHandlers = new Map();
      let appliedAppMenu = null;
      let appliedTrayMenu = null;
      let lastDialogOpts = null;
      const wcvExecuted = [];

      // Отдельный WebContentsView (hubWcv), которого нет в BrowserWindow.getAllWindows()
      const wcvPluginFrame = {
        url: 'plugin://swarm-wcv/',
        executeJavaScript: async (code) => {
          wcvExecuted.push(code);
          return true;
        },
      };
      const wcvMainFrame = { url: 'https://127.0.0.1:54321/' };
      wcvMainFrame.framesInSubtree = [wcvMainFrame, wcvPluginFrame];
      const hubWcvContents = {
        mainFrame: wcvMainFrame,
        on: () => {},
      };

      function FakeTray() {}
      FakeTray.prototype.setContextMenu = function (menu) {
        appliedTrayMenu = menu;
      };
      FakeTray.prototype.isDestroyed = function () {
        return false;
      };

      function FakeMenu(items) {
        this.items = items;
      }
      FakeMenu.buildFromTemplate = (tpl) =>
        new FakeMenu(
          tpl.map((it) => ({
            ...it,
            submenu: Array.isArray(it.submenu) ? FakeMenu.buildFromTemplate(it.submenu) : it.submenu,
          })),
        );
      FakeMenu.setApplicationMenu = (m) => {
        appliedAppMenu = m;
      };
      FakeMenu.getApplicationMenu = () => null;
      FakeMenu.prototype.popup = function () {};

      const fakeHome = path.join(tmp, 'fake-home');
      fs.mkdirSync(fakeHome, { recursive: true });

      const fakeElectron = {
        app: {
          isReady: () => true,
          getAppPath: () => tmp,
          on: () => {},
        },
        ipcMain: {
          handle: (ch, fn) => ipcHandlers.set(ch, fn),
          removeHandler: (ch) => ipcHandlers.delete(ch),
        },
        Menu: FakeMenu,
        Tray: FakeTray,
        dialog: {
          showMessageBox: async (opts) => {
            lastDialogOpts = opts;
            return { response: 0 };
          },
        },
        webContents: {
          getAllWebContents: () => [hubWcvContents],
        },
        BrowserWindow: {
          getAllWindows: () => [],
        },
      };

      new vm.Script(patchedMain, { filename: 'main.js' }).runInNewContext({
        module: { exports: {} },
        exports: {},
        __dirname: tmp,
        require: (name) => {
          if (name === 'electron') return fakeElectron;
          if (name === 'fs') return fs;
          if (name === 'os') return { ...os, homedir: () => fakeHome };
          if (name === 'path') return path;
          throw new Error('Unexpected require: ' + name);
        },
        console,
        Promise,
        WeakSet,
      });

      // Эмулируем setupApplicationMenu из dist/menu.js (ищет 'File' в исходном меню при асинхронной вставке WSL!)
      let clickedOrigLabel = null;
      const rawAppMenu = FakeMenu.buildFromTemplate([
        {
          label: 'File',
          submenu: [
            { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N' },
            {
              label: 'Check for Updates',
              click: (menuItem) => {
                clickedOrigLabel = menuItem.label;
              },
            },
          ],
        },
        {
          label: 'Help',
          submenu: [{ label: 'Docs' }],
        },
      ]);

      FakeMenu.setApplicationMenu(rawAppMenu);
      assert.equal(rawAppMenu.items[0].label, 'File', 'Оригинальный объект rawAppMenu не должен мутироваться');
      assert.equal(appliedAppMenu.items[0].label, 'Файл');
      assert.equal(appliedAppMenu.items[0].submenu.items[0].label, 'Новое окно');
      assert.equal(appliedAppMenu.items[0].submenu.items[1].label, 'Проверить обновления');
      assert.equal(appliedAppMenu.items[1].label, 'Справка');
      assert.equal(appliedAppMenu.items[1].submenu.items[0].label, 'Документация');

      // Клик по переведённому пункту передаёт оригинальный английский menuItem в обработчик updater.js
      appliedAppMenu.items[0].submenu.items[1].click({}, null, {});
      assert.equal(clickedOrigLabel, 'Check for Updates');

      // Трей и системный диалог выхода
      const tray = new FakeTray();
      const rawTrayMenu = FakeMenu.buildFromTemplate([
        { label: '2 agents running', enabled: false },
        { label: 'Open Antigravity' },
        { label: 'Quit' },
      ]);
      tray.setContextMenu(rawTrayMenu);
      assert.equal(appliedTrayMenu.items[0].label, 'Запущено агентов: 2');
      assert.equal(appliedTrayMenu.items[1].label, 'Открыть Antigravity');
      assert.equal(appliedTrayMenu.items[2].label, 'Выход');

      await fakeElectron.dialog.showMessageBox({
        title: 'Confirm Quit',
        message: 'Are you sure you want to quit?',
        detail: 'There may be agents or background tasks running.',
        buttons: ['Cancel', 'Quit'],
      });
      assert.equal(lastDialogOpts.title, 'Подтверждение выхода');
      assert.equal(lastDialogOpts.message, 'Вы действительно хотите выйти?');
      assert.equal(lastDialogOpts.detail, 'Возможно, сейчас выполняются агенты или фоновые задачи.');
      assert.deepEqual(lastDialogOpts.buttons, ['Отмена', 'Выход']);

      // Смена языка на EN мгновенно откатывает нативные меню и доходит до WebContentsView (hubWcv)
      await ipcHandlers.get('agy-ru:set-lang')({}, 'en');
      assert.equal(appliedAppMenu.items[0].label, 'File');
      assert.equal(appliedTrayMenu.items[2].label, 'Quit');
      assert.equal(wcvExecuted.length, 1);
      assert.match(wcvExecuted[0], /setLanguage\("en"\)/);

      // Возврат на RU снова включает русский перевод меню и трея
      await ipcHandlers.get('agy-ru:set-lang')({}, 'ru');
      assert.equal(appliedAppMenu.items[0].label, 'Файл');
      assert.equal(appliedTrayMenu.items[2].label, 'Выход');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
