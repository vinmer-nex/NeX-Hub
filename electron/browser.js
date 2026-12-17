const {
  BrowserWindow, WebContentsView, ipcMain, shell, clipboard, session, screen, app, net
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL, fileURLToPath } = require('url');
const browsers = require('./lib/browsers');
const store = require('./browser-store');
const backend = require('./lib/backend-i18n');
const i18n = require('./i18n');

// Высота панели вкладок + адресной строки. Реальное значение приходит из
// renderer (browser:chromeHeight), константа нужна только до первого сообщения.
const DEFAULT_CHROME_HEIGHT = 94;
const MIN_CHROME_HEIGHT = 40;
const MAX_TABS = 40;
const MAX_RESTORED_TABS = 20;
const PANEL_WIDTH = 400;
const PANEL_HEIGHT = 470;
const MENU_WIDTH = 280;
const MENU_HEIGHT = 360;
const SUGGESTION_ROW_HEIGHT = 54;
// Минимальная высота списка подсказок: даже если снизу мало места, панель
// не превращается в полоску и остаётся прокручиваемой.
const SUGGESTION_MIN_HEIGHT = 64;
const CONTEXT_WIDTH = 272;
const CONTEXT_ROW_HEIGHT = 30;
const CONTEXT_SEP_HEIGHT = 11;
const SUGGEST_TIMEOUT = 1500;
const SUGGEST_TTL = 10 * 60 * 1000;
const SUGGEST_CACHE_LIMIT = 300;
// Панель сначала измеряется высотой в один пиксель: так меню и подсказки
// появляются сразу правильного размера и не «прыгают» после первой отрисовки.
const PANEL_MEASURE_HEIGHT = 1;
const PANEL_REVEAL_FALLBACK = 260;
const PREVIEW_WIDTH = 300;
const PREVIEW_HEIGHT = 224;
const PREVIEW_MARGIN = 8;
const PREVIEW_MAX_AGE = 15 * 1000;
const PREVIEW_CAPTURE_DELAY = 120;

const SEARCH_ENGINES = [
  { id: 'google', label: 'Google', url: 'https://www.google.com/search?q=' },
  { id: 'yandex', labelKey: 'native:browser.engine.yandex', url: 'https://yandex.ru/search/?text=' },
  { id: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=' }
];

function engineLabel(engine) {
  if (!engine) return '';
  if (!engine.labelKey) return engine.label || '';
  return i18n.t(engine.labelKey);
}

// id окна с панелью инструментов -> { win, tabs, activeId, ... }
const entries = new Map();
// id загрузки -> { item, data }
const downloads = new Map();
// Источники, для которых пользователь разрешил недействительный сертификат.
const trustedCertOrigins = new Set();

let registered = false;
let tabSeq = 0;
let downloadSeq = 0;
let downloadTimer = null;
let lastDownloadsBroadcast = 0;
// Кэш и «дедупликация» запросов подсказок поисковой системы.
const suggestCache = new Map();
const suggestPending = new Map();

/* ============================== Утилиты ============================== */

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function send(entry, channel, payload) {
  if (!entry || !entry.win || entry.win.isDestroyed()) return;
  try {
    entry.win.webContents.send(channel, payload);
  } catch (e) {
    // Окно могло закрыться между проверкой и отправкой.
  }
}

function getLinkTarget() {
  try {
    return require('./session').getLinkTarget();
  } catch (e) {
    return 'internal';
  }
}

function getTargetLabel() {
  const target = getLinkTarget();
  if (target && target !== 'internal' && target !== 'system') {
    const browser = browsers.getBrowser(target);
    if (browser) return browser.label;
  }
  return i18n.t('native:browser.target.system');
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch (e) {
    return '';
  }
}

function text(value) {
  return String(value == null ? '' : value).trim();
}

// Сравнение адресов без учёта якоря: переходы по #section не должны
// создавать отдельные записи в истории.
function sameUrlWithoutHash(a, b) {
  return String(a || '').split('#')[0] === String(b || '').split('#')[0];
}

function safeFileName(name) {
  let value = String(name || 'download')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  if (!value) value = 'download';
  return value.slice(0, 180);
}

function uniqueFilePath(dir, name) {
  const file = safeFileName(name);
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  let candidate = path.join(dir, file);
  let index = 1;
  while (fs.existsSync(candidate) && index < 1000) {
    candidate = path.join(dir, base + ' (' + index + ')' + ext);
    index += 1;
  }
  return candidate;
}

function searchEngine() {
  const id = store.getState('searchEngine');
  return SEARCH_ENGINES.find(function(engine) { return engine.id === id; }) || SEARCH_ENGINES[0];
}

function buildSearchUrl(query) {
  return searchEngine().url + encodeURIComponent(query);
}

// Похоже ли введённое на адрес сайта (а не на поисковый запрос).
function directAddress(value) {
  const raw = text(value);
  if (!raw || /\s/.test(raw)) return '';

  if (/^https?:\/\//i.test(raw)) {
    try { return new URL(raw).toString(); } catch (e) { return ''; }
  }

  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#].*)?$/i.test(raw)) {
    return 'http://' + raw;
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:[/?#].*)?$/.test(raw)) {
    return 'http://' + raw;
  }

  if (/^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i.test(raw)) {
    return 'https://' + raw;
  }

  return '';
}

function suggestEndpoint(engine, query) {
  const q = encodeURIComponent(query);
  switch (engine.id) {
    case 'google':
      return 'https://suggestqueries.google.com/complete/search?client=firefox&hl=ru&q=' + q;
    case 'yandex':
      return 'https://suggest.yandex.ru/suggest-ff.cgi?part=' + q + '&uil=ru&v=4&sn=8';
    case 'duckduckgo':
      return 'https://duckduckgo.com/ac/?type=list&q=' + q;
    case 'bing':
      return 'https://api.bing.com/osjson.aspx?query=' + q + '&market=ru-RU';
    default:
      return '';
  }
}

function parseSuggestList(raw) {
  let data = null;
  try { data = JSON.parse(String(raw || '')); } catch (e) { return []; }
  if (!Array.isArray(data) || !Array.isArray(data[1])) return [];

  const items = [];
  data[1].forEach(function(entry) {
    const value = Array.isArray(entry) ? entry[0] : entry;
    if (typeof value === 'string' && value.trim()) items.push(value.trim());
  });
  return items;
}

function fetchRemoteSuggestions(query) {
  const q = text(query);
  if (q.length < 2) return Promise.resolve([]);

  const engine = searchEngine();
  const url = suggestEndpoint(engine, q);
  if (!url) return Promise.resolve([]);

  const key = engine.id + '\n' + q.toLowerCase();
  const cached = suggestCache.get(key);
  if (cached && Date.now() - cached.time < SUGGEST_TTL) return Promise.resolve(cached.items);
  if (suggestPending.has(key)) return suggestPending.get(key);

  const request = (async function() {
    const controller = new AbortController();
    const timer = setTimeout(function() {
      try { controller.abort(); } catch (e) {}
    }, SUGGEST_TIMEOUT);

    try {
      const response = await net.fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json, text/javascript, */*' }
      });
      if (!response.ok) return [];
      const items = parseSuggestList(await response.text()).slice(0, 6);

      suggestCache.set(key, { time: Date.now(), items: items });
      while (suggestCache.size > SUGGEST_CACHE_LIMIT) {
        suggestCache.delete(suggestCache.keys().next().value);
      }
      return items;
    } catch (e) {
      return [];
    } finally {
      clearTimeout(timer);
      suggestPending.delete(key);
    }
  })();

  suggestPending.set(key, request);
  return request;
}

// Локальный файл можно открыть по абсолютному пути (C:\..., C:/..., \\server\...)
// или по готовому file:// URL.
function localFileUrl(value) {
  if (/^file:\/\//i.test(value)) {
    try {
      return new URL(value).toString();
    } catch (e) {
      return null;
    }
  }

  if (!/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(value)) return null;

  try {
    const abs = path.resolve(value);
    if (!fs.statSync(abs).isFile()) return null;
    return pathToFileURL(abs).toString();
  } catch (e) {
    return null;
  }
}

function normalizeUrl(input) {
  let value = String(input == null ? '' : input).trim();
  if (!value) return null;

  // Убираем обрамляющие кавычки/скобки, которые часто попадают из логов.
  value = value.replace(/^[<("'`]+/, '').replace(/[>"'`,]+$/, '');

  if (/^https?:\/\//i.test(value)) {
    try {
      return new URL(value).toString();
    } catch (e) {
      return null;
    }
  }

  const fileUrl = localFileUrl(value);
  if (fileUrl) return fileUrl;

  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#].*)?$/i.test(value)) {
    return 'http://' + value;
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    // Остальные схемы (javascript:, mailto: и т. п.) в мини-браузере не открываем.
    return null;
  }

  if (/^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#].*)?$/.test(value)) {
    return 'https://' + value;
  }

  return buildSearchUrl(value);
}

function isAllowedPageUrl(url) {
  return /^(https?|file):\/\//i.test(url) || /^about:/i.test(url);
}

function isFileUrl(url) {
  return /^file:\/\//i.test(url);
}

function canOpenFileFrom(tab) {
  const current = tab && tab.url ? tab.url : '';
  return !current || /^(file|app):\/\//i.test(current);
}

function canGoBack(contents) {
  try {
    return contents.navigationHistory.canGoBack();
  } catch (e) {
    if (typeof contents.canGoBack === 'function') return contents.canGoBack();
    return false;
  }
}

function canGoForward(contents) {
  try {
    return contents.navigationHistory.canGoForward();
  } catch (e) {
    if (typeof contents.canGoForward === 'function') return contents.canGoForward();
    return false;
  }
}

function goBack(contents) {
  try {
    contents.navigationHistory.goBack();
  } catch (e) {
    if (typeof contents.goBack === 'function') contents.goBack();
  }
}

function goForward(contents) {
  try {
    contents.navigationHistory.goForward();
  } catch (e) {
    if (typeof contents.goForward === 'function') contents.goForward();
  }
}

function openInSystem(url) {
  if (!url) return false;
  if (/^file:\/\//i.test(url)) {
    try {
      shell.openPath(fileURLToPath(url));
      return true;
    } catch (e) {
      return false;
    }
  }
  try {
    shell.openExternal(url);
  } catch (e) {}
  return true;
}

// Открывает ссылку в браузере, выбранном в настройках. Если выбран мини-браузер
// или браузер не найден — используем системный браузер по умолчанию.
function openInSelectedTarget(url) {
  const target = getLinkTarget();
  if (target && target !== 'internal' && target !== 'system') {
    if (browsers.openInBrowser(target, url)) return true;
  }
  return openInSystem(url);
}

/* =========================== Ошибки загрузки ========================== */

function describeLoadError(errorCode, errorDescription) {
  const detail = String(errorDescription || '');
  const code = Number(errorCode) || 0;
  if (/ERR_CERT/i.test(detail)) {
    return backend.browserCertificateError(detail);
  }
  const localized = backend.browserLoadError(code);
  return {
    code: localized.code,
    params: localized.params,
    title: localized.title,
    message: localized.message,
    detail: detail
  };
}

/* ============================== Вкладки ============================== */

function nextTabId() {
  tabSeq += 1;
  return 'tab' + tabSeq;
}

function getActiveTab(entry) {
  if (!entry) return null;
  return entry.tabs.find(function(tab) { return tab.id === entry.activeId; }) || null;
}

function tabSummary(tab) {
  return {
    id: tab.id,
    title: tab.title || '',
    url: tab.url || '',
    favicon: tab.favicon || '',
    loading: !!tab.loading,
    crashed: !!tab.crashed,
    hasError: !!(tab.error || tab.certError || tab.crashed)
  };
}

function hasTabError(tab) {
  return !!(tab && (tab.error || tab.certError || tab.crashed));
}

function isBlankTabUrl(url) {
  return !url || url === 'about:blank';
}

function updateTabVisibility(entry, tab) {
  if (!entry || !tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const active = entry.activeId === tab.id;
  const target = tab.pendingUrl || tab.url;
  // Пустую вкладку не показываем: вместо about:blank рисуем стартовую
  // страницу с поиском внутри панели инструментов.
  const visible = !!(active && !hasTabError(tab) && !isBlankTabUrl(target));
  if (tab.visible === visible) return;
  tab.visible = visible;
  try {
    tab.view.setVisible(visible);
  } catch (e) {}
}

function layout(entry) {
  if (!entry || entry.win.isDestroyed()) return;
  const size = entry.win.getContentSize();
  const width = Math.max(0, size[0]);
  const y = clamp(entry.chromeHeight || DEFAULT_CHROME_HEIGHT, MIN_CHROME_HEIGHT, size[1]);
  const height = Math.max(0, size[1] - y);
  const tab = getActiveTab(entry);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const bounds = { x: 0, y: y, width: width, height: height };
  const last = tab.bounds;
  if (last && last.x === bounds.x && last.y === bounds.y &&
      last.width === bounds.width && last.height === bounds.height) return;
  tab.bounds = bounds;
  try {
    tab.view.setBounds(bounds);
  } catch (e) {}
}

function sendTabs(entry) {
  if (!entry || entry.win.isDestroyed()) return;

  const active = getActiveTab(entry);
  const activeDownloads = Array.from(downloads.values()).filter(function(entryItem) {
    return !entryItem.data.done;
  });

  send(entry, 'browser:tabs', {
    tabs: entry.tabs.map(tabSummary),
    activeId: entry.activeId,
    downloads: {
      count: activeDownloads.length,
      progress: overallDownloadProgress(activeDownloads)
    }
  });

  updateWindowTitle(entry);

  scheduleSessionSave(entry);
}

function updateWindowTitle(entry) {
  if (!entry || !entry.win || entry.win.isDestroyed()) return;
  const active = getActiveTab(entry);
  const title = active && active.title
    ? i18n.t('native:browser.window.tabTitle', { title: active.title })
    : i18n.t('native:browser.window.title');
  try {
    entry.win.setTitle(title);
  } catch (e) {}
}

let languageListenerRegistered = false;

// Смена языка в главном окне не должна требовать перезапуска мини-браузера:
// обновляем заголовок и подпись цели открытия у каждого открытого окна,
// перерисовываем открытые меню/подсказки. Контекстное меню закрываем — его
// пункты и действия собраны под старый язык, новое откроется по ПКМ.
function refreshLanguage() {
  entries.forEach(function(entry) {
    if (!entry || !entry.win || entry.win.isDestroyed()) return;
    updateWindowTitle(entry);
    const active = getActiveTab(entry);
    if (active) sendTabState(entry, active);
    if (!entry.panel) return;
    if (entry.panel.kind === 'context') {
      hidePanel(entry);
      return;
    }
    const kind = entry.panel.kind;
    const query = entry.panel.query;
    refreshPanel(entry);
    if (kind === 'suggestions' && entry.panel && entry.panel.kind === 'suggestions') {
      const data = buildPanelData(entry, 'suggestions', query);
      if (data) send(entry, 'browser:suggestions:update', { query: query, items: data.items || [] });
    }
  });
}

function registerLanguageListener() {
  if (languageListenerRegistered) return;
  languageListenerRegistered = true;
  i18n.onChange(refreshLanguage);
  if (typeof i18n.whenReady === 'function') {
    i18n.whenReady().then(refreshLanguage).catch(function() {});
  }
}

function sendTabState(entry, tab) {
  if (!entry || !tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const contents = tab.view.webContents;

  let loading = false;
  try { loading = contents.isLoading(); } catch (e) {}
  tab.loading = loading;

  let devTools = false;
  try { devTools = contents.isDevToolsOpened(); } catch (e) {}

  let url = tab.url || '';
  try {
    const current = contents.getURL();
    if (current && !/^chrome-error:/i.test(current)) url = current;
  } catch (e) {}
  if (tab.pendingUrl && loading) url = tab.pendingUrl;

  const secure = /^https:/i.test(url)
    ? 'secure'
    : /^http:/i.test(url)
      ? 'insecure'
      : /^file:/i.test(url) || /^app:/i.test(url)
        ? 'local'
        : 'none';

  send(entry, 'browser:state', {
    tabId: tab.id,
    url: url,
    title: tab.title || '',
    loading: loading,
    canGoBack: canGoBack(contents),
    canGoForward: canGoForward(contents),
    devTools: devTools,
    targetLabel: getTargetLabel(),
    secure: secure,
    bookmarked: /^https?:/i.test(url) ? store.isBookmarked(url) : false,
    favicon: tab.favicon || '',
    crashed: !!tab.crashed,
    error: tab.error || null,
    certError: tab.certError || null
  });

  updateTabVisibility(entry, tab);
  layout(entry);
}

function navigateTab(entry, tab, input) {
  if (!tab || !entry) return false;

  const raw = text(input);
  if (/^(mailto|tel):/i.test(raw)) {
    try { shell.openExternal(raw); } catch (e) {}
    return false;
  }

  const url = normalizeUrl(raw);
  if (!url) return false;

  tab.error = null;
  tab.certError = null;
  tab.crashed = false;
  tab.pendingUrl = url;

  try {
    tab.view.webContents.loadURL(url);
    return true;
  } catch (e) {
    tab.pendingUrl = null;
    return false;
  }
}

function reloadTab(entry, tab, ignoreCache) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  tab.error = null;
  tab.certError = null;
  tab.crashed = false;
  try {
    if (ignoreCache && typeof tab.view.webContents.reloadIgnoringCache === 'function') {
      tab.view.webContents.reloadIgnoringCache();
    } else {
      tab.view.webContents.reload();
    }
  } catch (e) {}
  sendTabState(entry, tab);
}

function activateTab(entry, tabId) {
  if (!entry) return;
  const tab = entry.tabs.find(function(item) { return item.id === tabId; });
  if (!tab) return;

  hideTabPreview(entry);
  entry.activeId = tab.id;
  entry.tabs.forEach(function(item) {
    updateTabVisibility(entry, item);
  });

  layout(entry);
  sendTabs(entry);
  sendTabState(entry, tab);
  hidePanel(entry);

  try {
    if (!hasTabError(tab)) tab.view.webContents.focus();
  } catch (e) {}
}

function createTab(entry, url, options) {
  if (!entry || entry.win.isDestroyed()) return null;
  if (entry.tabs.length >= MAX_TABS) {
    notice(entry, 'BROWSER_TAB_LIMIT');
    return null;
  }

  hideTabPreview(entry);

  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  if (typeof view.setBackgroundColor === 'function') {
    try { view.setBackgroundColor('#ffffff'); } catch (e) {}
  }

  try {
    entry.win.contentView.addChildView(view);
    view.setVisible(false);
  } catch (e) {}

  const tab = {
    id: nextTabId(),
    view: view,
    title: '',
    url: '',
    favicon: '',
    loading: false,
    crashed: false,
    error: null,
    certError: null,
    pendingUrl: null,
    visible: false,
    bounds: null,
    thumb: '',
    thumbAt: 0,
    thumbBusy: false,
    thumbPromise: null
  };

  entry.tabs.push(tab);
  wireTab(entry, tab);

  if (url) navigateTab(entry, tab, url);
  else {
    try { view.webContents.loadURL('about:blank'); } catch (e) {}
  }

  if (!options || options.activate !== false) activateTab(entry, tab.id);
  else sendTabs(entry);

  return tab;
}

function disposeTab(entry, tab) {
  if (!entry || !tab) return;
  try {
    entry.win.contentView.removeChildView(tab.view);
  } catch (e) {}
  try {
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  } catch (e) {}
}

function closeTab(entry, tabId) {
  if (!entry) return;
  const index = entry.tabs.findIndex(function(tab) { return tab.id === tabId; });
  if (index === -1) return;

  hideTabPreview(entry);
  hidePanel(entry);
  const tab = entry.tabs[index];
  entry.tabs.splice(index, 1);
  disposeTab(entry, tab);

  if (!entry.tabs.length) {
    // Пользователь закрыл последнюю вкладку — это осознанный конец сессии.
    entry.sessionCleared = true;
    try { entry.win.close(); } catch (e) {}
    return;
  }

  if (entry.activeId === tabId) {
    const next = entry.tabs[Math.min(index, entry.tabs.length - 1)];
    activateTab(entry, next.id);
  } else {
    sendTabs(entry);
  }
}

// Массовое закрытие вкладок (через меню вкладки): убираем представления
// одним проходом и активируем нужную вкладку один раз, без серии переключений.
function closeTabSet(entry, ids, activateId) {
  if (!entry) return;
  const remove = new Set(Array.isArray(ids) ? ids : []);
  if (!remove.size) return;

  hideTabPreview(entry);
  hidePanel(entry);

  const activeBefore = entry.activeId;
  const indexBefore = entry.tabs.findIndex(function(tab) { return tab.id === activeBefore; });
  const removedActive = remove.has(activeBefore);

  const removed = entry.tabs.filter(function(tab) { return remove.has(tab.id); });
  if (!removed.length) return;

  entry.tabs = entry.tabs.filter(function(tab) { return !remove.has(tab.id); });
  removed.forEach(function(tab) { disposeTab(entry, tab); });

  if (!entry.tabs.length) {
    // Все вкладки закрыты пользователем — сессию можно очистить.
    entry.sessionCleared = true;
    try { entry.win.close(); } catch (e) {}
    return;
  }

  let nextId = null;

  // Переключаемся только если закрыли активную вкладку: иначе текущая
  // страница должна остаться активной (как в обычном браузере).
  if (removedActive && activateId && entry.tabs.some(function(tab) { return tab.id === activateId; })) {
    nextId = activateId;
  }

  if (!nextId && removedActive) {
    const fallback = entry.tabs[Math.min(Math.max(indexBefore, 0), entry.tabs.length - 1)];
    nextId = fallback ? fallback.id : entry.tabs[0].id;
  }

  if (nextId) activateTab(entry, nextId);
  else sendTabs(entry);
}

function duplicateTab(entry, tabId) {
  if (!entry) return;
  const index = entry.tabs.findIndex(function(tab) { return tab.id === tabId; });
  if (index === -1) return;

  const tab = entry.tabs[index];
  const created = createTab(entry, tab.url || null, { activate: true });
  if (created) moveTab(entry, created.id, tab.id, true);
}

function cycleTab(entry, delta) {
  if (!entry || entry.tabs.length < 2) return;
  const index = entry.tabs.findIndex(function(tab) { return tab.id === entry.activeId; });
  if (index === -1) return;
  const next = (index + delta + entry.tabs.length) % entry.tabs.length;
  activateTab(entry, entry.tabs[next].id);
}

function moveTab(entry, fromId, toId, after) {
  if (!entry) return;
  const from = entry.tabs.findIndex(function(tab) { return tab.id === fromId; });
  if (from === -1 || fromId === toId) return;

  hideTabPreview(entry);
  const moved = entry.tabs.splice(from, 1)[0];
  let insert = entry.tabs.findIndex(function(tab) { return tab.id === toId; });
  if (insert === -1) insert = entry.tabs.length;
  else if (after) insert += 1;

  entry.tabs.splice(insert, 0, moved);
  sendTabs(entry);
}

function notice(entry, code, params) {
  const payload = backend.browserNotice(code, params);
  send(entry, 'browser:notice', payload);
  return payload;
}

function focusAddress(entry) {
  if (!entry || entry.win.isDestroyed()) return;
  try { entry.win.focus(); } catch (e) {}
  send(entry, 'browser:command', { type: 'focusAddress' });
}

function toggleBookmarkForTab(entry, tab) {
  if (!tab) return;
  const url = tab.url;
  if (!/^https?:\/\//i.test(url)) {
    notice(entry, 'BROWSER_BOOKMARK_UNSUPPORTED');
    return;
  }
  const result = store.toggleBookmark(url, tab.title, tab.favicon);
  if (result.changed) {
    notice(entry, result.bookmarked ? 'BROWSER_BOOKMARK_ADDED' : 'BROWSER_BOOKMARK_REMOVED');
  }
  sendTabState(entry, tab);
  if (entry.panel && entry.panel.kind === 'bookmarks') refreshPanel(entry);
}

/* ============================ События вкладки ========================= */

function wireTab(entry, tab) {
  const contents = tab.view.webContents;

  contents.setWindowOpenHandler(function(details) {
    const url = details.url;

    if (/^(mailto|tel):/i.test(url)) {
      try { shell.openExternal(url); } catch (e) {}
      return { action: 'deny' };
    }

    const fileAllowed = !isFileUrl(url) || canOpenFileFrom(tab);
    if (isAllowedPageUrl(url) && fileAllowed) {
      createTab(entry, url, { activate: details.disposition !== 'background-tab' });
    }
    return { action: 'deny' };
  });

  // Страница не должна уводить вкладку на file:// (если сама не локальная)
  // и на внутренние схемы приложения.
  contents.on('will-navigate', function(event, url) {
    if (isAllowedPageUrl(url) && (!isFileUrl(url) || canOpenFileFrom(tab))) return;
    event.preventDefault();
  });

  contents.on('did-start-loading', function() {
    tab.loading = true;
    tab.error = null;
    tab.crashed = false;
    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('did-stop-loading', function() {
    tab.loading = false;
    tab.pendingUrl = null;
    sendTabs(entry);
    sendTabState(entry, tab);

    // Заранее снимаем кадр активной вкладки: тогда мини-превью при
    // наведении появляется мгновенно, без ожидания capturePage.
    if (entry.activeId === tab.id && !hasTabError(tab) && !isBlankTabUrl(tab.url)) {
      ensureTabThumb(entry, tab).catch(function() {});
    }
  });

  contents.on('did-navigate', function(event, url) {
    tab.pendingUrl = null;
    tab.url = url;
    tab.certError = null;
    tab.error = null;
    tab.crashed = false;
    // Адрес сменился — старый снимок больше не соответствует странице.
    tab.thumb = '';
    tab.thumbAt = 0;

    let title = '';
    try { title = contents.getTitle(); } catch (e) {}
    tab.title = isBlankTabUrl(url) ? '' : (title || '');

    store.recordVisit(tab.url, tab.title, tab.favicon);
    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('did-navigate-in-page', function(event, url, isMainFrame) {
    if (isMainFrame === false) return;

    const previous = tab.url;
    tab.url = url;

    // Переходы внутри страницы (History API, якоря) тоже попадают в историю,
    // но чистая смена якоря на той же странице — нет.
    if (/^https?:/i.test(url) && !sameUrlWithoutHash(url, previous)) {
      store.recordVisit(tab.url, tab.title, tab.favicon);
    }

    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('page-title-updated', function(event, title) {
    tab.title = isBlankTabUrl(tab.url) ? '' : text(title);
    if (/^https?:/i.test(tab.url)) store.updateVisitMeta(tab.url, tab.title, tab.favicon);
    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('page-favicon-updated', function(event, favicons) {
    if (!Array.isArray(favicons) || !favicons.length) return;
    tab.favicon = favicons[0];
    if (/^https?:/i.test(tab.url)) store.updateVisitMeta(tab.url, tab.title, tab.favicon);
    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('did-fail-load', function(event, errorCode, errorDescription, validatedURL, isMainFrame) {
    if (isMainFrame === false) return;
    if (errorCode === -3) return; // ERR_ABORTED — пользователь сам прервал загрузку

    const failedUrl = validatedURL || tab.pendingUrl || tab.url;
    tab.pendingUrl = null;
    tab.loading = false;

    if (failedUrl && isAllowedPageUrl(failedUrl)) tab.url = failedUrl;

    // Для ошибок сертификата подробности уже собраны в certificate-error.
    if (!/ERR_CERT/i.test(String(errorDescription || ''))) {
      tab.error = describeLoadError(errorCode, errorDescription);
    }

    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('certificate-error', function(event, url, error, certificate, callback, isMainFrame) {
    event.preventDefault();
    if (isMainFrame === false) {
      callback(false);
      return;
    }

    const origin = safeOrigin(url);

    if (origin && trustedCertOrigins.has(origin)) {
      callback(true);
      return;
    }

    callback(false);
    if (url) tab.url = url;
    tab.pendingUrl = null;
    tab.error = null;
    tab.certError = {
      url: url,
      error: String(error || ''),
      host: (function() {
        try { return new URL(url).host; } catch (e) { return url; }
      })()
    };
    sendTabState(entry, tab);
  });

  contents.on('render-process-gone', function() {
    tab.loading = false;
    tab.crashed = true;
    sendTabs(entry);
    sendTabState(entry, tab);
  });

  contents.on('context-menu', function(event, params) {
    showContextMenu(entry, tab, params);
  });

  // Клик или прокрутка страницы закрывают кастомное контекстное меню.
  contents.on('before-mouse-event', function(event, mouse) {
    if (!entry.panel || entry.panel.kind !== 'context') return;
    if (mouse.type === 'mouseDown' || mouse.type === 'mouseWheel') hidePanel(entry);
  });

  contents.on('before-input-event', function(event, input) {
    handlePageKey(entry, tab, event, input);
  });

  contents.on('devtools-opened', function() { sendTabState(entry, tab); });
  contents.on('devtools-closed', function() { sendTabState(entry, tab); });

  contents.on('focus', function() {
    hideTabPreview(entry);
    if (!entry.panel) return;
    // Правый клик по нефокусированной странице сам вызывает focus: меню,
    // открытое этим же кликом, не должно тут же закрываться.
    if (entry.panel.kind === 'context' && Date.now() - (entry.panel.openedAt || 0) < 300) return;
    hidePanel(entry);
    // Возвращаем в адресную строку настоящий адрес вкладки, а не набранный текст.
    send(entry, 'browser:command', { type: 'syncAddress' });
  });
}

function retryTab(entry, tab) {
  if (!tab) return;

  // Для ошибки сертификата просто повторяем переход: доверие выдаётся только
  // кнопкой «Перейти всё равно».
  const target = tab.certError ? tab.certError.url : tab.url;
  tab.error = null;
  tab.certError = null;
  tab.crashed = false;

  if (target) navigateTab(entry, tab, target);
  else reloadTab(entry, tab);
}

function handlePageKey(entry, tab, event, input) {
  if (input.type !== 'keyDown') return;

  if (input.key === 'Escape' && entry.panel) {
    event.preventDefault();
    hidePanel(entry);
    return;
  }

  const mod = input.control || input.meta;
  // input.code не зависит от раскладки — Ctrl+L/Ctrl+T работают и в русской.
  const code = input.code || '';

  if (input.key === 'F12' || (mod && input.shift && code === 'KeyI')) {
    event.preventDefault();
    toggleDevTools(entry);
    return;
  }

  if (mod && code === 'KeyL') {
    event.preventDefault();
    focusAddress(entry);
    return;
  }

  if (mod && code === 'KeyT') {
    event.preventDefault();
    createTab(entry, null, { activate: true });
    focusAddress(entry);
    return;
  }

  if (mod && code === 'KeyW') {
    event.preventDefault();
    closeTab(entry, tab.id);
    return;
  }

  if (mod && code === 'KeyR') {
    event.preventDefault();
    if (hasTabError(tab)) retryTab(entry, tab);
    else reloadTab(entry, tab, !!input.shift);
    return;
  }

  if (input.key === 'F5') {
    event.preventDefault();
    if (hasTabError(tab)) retryTab(entry, tab);
    else reloadTab(entry, tab, !!input.shift);
    return;
  }

  if (mod && code === 'KeyD') {
    event.preventDefault();
    toggleBookmarkForTab(entry, tab);
    return;
  }

  if (mod && input.key === 'Tab') {
    event.preventDefault();
    cycleTab(entry, input.shift ? -1 : 1);
    return;
  }

  if (mod && /^Digit[1-9]$/.test(code)) {
    event.preventDefault();
    const number = Number(code.slice(5));
    const index = number === 9 ? entry.tabs.length - 1 : number - 1;
    if (entry.tabs[index]) activateTab(entry, entry.tabs[index].id);
    return;
  }

  if (input.alt && input.key === 'ArrowLeft') {
    event.preventDefault();
    if (canGoBack(tab.view.webContents)) goBack(tab.view.webContents);
    return;
  }

  if (input.alt && input.key === 'ArrowRight') {
    event.preventDefault();
    if (canGoForward(tab.view.webContents)) goForward(tab.view.webContents);
    return;
  }

  if (input.key === 'Escape' && tab.loading) {
    try { tab.view.webContents.stop(); } catch (e) {}
  }
}

/* ============================ Контекстное меню ======================== */

function showContextMenu(entry, tab, params) {
  const contents = tab.view.webContents;
  const targetLabel = getTargetLabel();
  const editFlags = params.editFlags || {};
  const items = [];
  const actions = new Map();
  let seq = 0;

  function add(label, options, run) {
    const opts = options || {};
    const id = 'ctx' + (++seq);
    items.push({
      id: id,
      label: label,
      hint: opts.hint || '',
      enabled: opts.enabled !== false,
      danger: !!opts.danger
    });
    if (typeof run === 'function') actions.set(id, run);
  }

  function sep() {
    const last = items[items.length - 1];
    if (!last || last.separator) return;
    items.push({ separator: true });
  }

  function copy(value) {
    const str = String(value || '');
    if (!str) return;
    try { clipboard.writeText(str); } catch (e) {}
  }

  function openInNewTab(url) {
    if (!url) return;
    createTab(entry, url, { activate: true });
  }

  if (params.linkURL) {
    add(i18n.t('native:browser.context.openLinkNewTab'), {}, function() { openInNewTab(params.linkURL); });
    add(i18n.t('native:browser.context.openLinkIn', { target: targetLabel }), {}, function() { openInSelectedTarget(params.linkURL); });
    add(i18n.t('native:browser.context.copyLinkAddress'), {}, function() { copy(params.linkURL); });
    if (params.linkText) {
      add(i18n.t('native:browser.context.copyLinkText'), {}, function() { copy(params.linkText); });
    }
    sep();
  }

  if (params.mediaType === 'image' && params.srcURL) {
    add(i18n.t('native:browser.context.openImageNewTab'), {}, function() { openInNewTab(params.srcURL); });
    add(i18n.t('native:browser.context.downloadImage'), {}, function() {
      try { contents.downloadURL(params.srcURL); } catch (e) {}
    });
    add(i18n.t('native:browser.context.copyImage'), {}, function() {
      try { contents.copyImageAt(params.x, params.y); } catch (e) {}
    });
    sep();
  }

  if (params.isEditable) {
    add(i18n.t('native:browser.context.undo'), { hint: 'Ctrl+Z', enabled: editFlags.canUndo !== false }, function() {
      try { contents.undo(); } catch (e) {}
    });
    add(i18n.t('native:browser.context.redo'), { hint: 'Ctrl+Shift+Z', enabled: editFlags.canRedo !== false }, function() {
      try { contents.redo(); } catch (e) {}
    });
    sep();
    add(i18n.t('native:browser.context.cut'), { hint: 'Ctrl+X', enabled: editFlags.canCut !== false }, function() {
      try { contents.cut(); } catch (e) {}
    });
    add(i18n.t('native:browser.context.copy'), { hint: 'Ctrl+C', enabled: editFlags.canCopy !== false }, function() {
      try { contents.copy(); } catch (e) {}
    });
    add(i18n.t('native:browser.context.paste'), { hint: 'Ctrl+V', enabled: editFlags.canPaste !== false }, function() {
      try { contents.paste(); } catch (e) {}
    });
    add(i18n.t('native:browser.context.selectAll'), { hint: 'Ctrl+A' }, function() {
      try { contents.selectAll(); } catch (e) {}
    });
    sep();
  } else if (params.selectionText) {
    add(i18n.t('native:browser.context.copy'), { hint: 'Ctrl+C' }, function() { copy(params.selectionText); });
    const selectionTail = params.selectionText.slice(0, 28) + (params.selectionText.length > 28 ? '…' : '');
    add(i18n.t('native:browser.context.searchSelection', { text: selectionTail }), {}, function() {
      openInNewTab(buildSearchUrl(params.selectionText));
    });
    sep();
  }

  add(i18n.t('native:browser.menu.back'), { hint: 'Alt+←', enabled: canGoBack(contents) }, function() { goBack(contents); });
  add(i18n.t('native:browser.menu.forward'), { hint: 'Alt+→', enabled: canGoForward(contents) }, function() { goForward(contents); });
  add(i18n.t('native:browser.menu.reload'), { hint: 'Ctrl+R' }, function() { reloadTab(entry, tab); });
  sep();
  add(i18n.t('native:browser.menu.copyPageAddress'), { enabled: !!tab.url }, function() { copy(tab.url); });
  add(i18n.t('native:browser.context.openPageIn', { target: targetLabel }), { enabled: !!tab.url }, function() { openInSelectedTarget(tab.url); });
  sep();
  add(i18n.t('native:browser.context.inspectElement'), { hint: 'F12' }, function() {
    try { contents.inspectElement(params.x, params.y); } catch (e) {}
  });

  // Убираем хвостовые разделители, чтобы меню не заканчивалось полосой.
  while (items.length && items[items.length - 1].separator) items.pop();
  if (!items.length) return;

  entry.contextActions = actions;
  showPanel(entry, 'context', '', {
    x: params.x,
    y: params.y + (entry.chromeHeight || 0),
    w: 0,
    h: 0
  }, { kind: 'context', items: items });
}

/* =============================== Панель =============================== */

function panelAnchor(entry) {
  if (entry.panel && entry.panel.anchor) return entry.panel.anchor;
  let width = 34;
  try {
    const size = entry.win.getContentSize();
    width = Math.min(360, Math.max(240, size[0] / 3));
  } catch (e) {}
  return { x: 0, y: 0, w: width, h: 34 };
}

function sanitizeAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') return { x: 0, y: 0, w: 320, h: 36 };
  const num = function(value, fallback) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  return {
    x: Math.max(0, Math.round(num(anchor.x, 0))),
    y: Math.max(0, Math.round(num(anchor.y, 0))),
    w: clamp(Math.round(num(anchor.w, 320)), 40, 4000),
    h: clamp(Math.round(num(anchor.h, 36)), 20, 400)
  };
}

function createPanelView(entry) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'browser-panel-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  entry.win.contentView.addChildView(view);
  view.setVisible(false);
  // Скругляем саму view: панель висит поверх страницы, и прямые углы
  // выглядят чужеродно на фоне остального интерфейса.
  if (typeof view.setBorderRadius === 'function') {
    try { view.setBorderRadius(10); } catch (e) {}
  }
  entry.panelView = view;

  // Контекстное меню должно закрываться при уходе из окна.
  entry.win.on('blur', function() {
    if (entry.panel && entry.panel.kind === 'context') hidePanel(entry);
  });
  entry.panelReady = new Promise(function(resolve) {
    const done = function() { resolve(); };
    view.webContents.once('did-finish-load', done);
    view.webContents.once('did-fail-load', done);
  });

  try {
    view.webContents.loadURL('app://nexhub/mini-browser-panel.html');
  } catch (e) {}

  return view;
}

function buildPanelData(entry, kind, query, remoteSuggestions) {
  const q = text(query);

  if (kind === 'menu') {
    const tab = getActiveTab(entry);
    return {
      kind: 'menu',
      engines: SEARCH_ENGINES.map(function(engine) {
        return { id: engine.id, label: engineLabel(engine) };
      }),
      searchEngine: searchEngine().id,
      bookmarks: store.bookmarkCount(),
      history: store.historyCount(),
      downloads: Array.from(downloads.values()).filter(function(item) { return !item.data.done; }).length,
      currentUrl: tab ? tab.url : '',
      targetLabel: getTargetLabel()
    };
  }

  if (kind === 'history') {
    return { kind: 'history', query: q, items: store.listHistory(q, 120) };
  }

  if (kind === 'bookmarks') {
    return { kind: 'bookmarks', query: q, items: store.listBookmarks(q) };
  }

  if (kind === 'downloads') {
    return { kind: 'downloads', items: downloadPayload() };
  }

  if (kind === 'suggestions') {
    return { kind: 'suggestions', query: q, items: buildSuggestions(entry, q, remoteSuggestions) };
  }

  return null;
}

function buildSuggestions(entry, query, remoteSuggestions) {
  const raw = text(query);
  const q = raw.toLowerCase();
  const items = [];
  const seen = new Set();
  const engine = searchEngine();

  function push(item) {
    if (!item || !item.url || items.length >= 10) return;
    const key = item.url;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  }

  function matches(url, title) {
    if (!q) return true;
    return String(url || '').toLowerCase().indexOf(q) !== -1 ||
      String(title || '').toLowerCase().indexOf(q) !== -1;
  }

  // Как в браузерах: первая строка — поиск введённого текста в выбранной
  // системе, затем прямой переход (если это похоже на адрес) и подсказки
  // поисковика, а после них — свои вкладки, закладки и история.
  if (q) {
    const suggestionSubtitle = i18n.t('native:browser.suggest.searchIn', { engine: engineLabel(engine) });
    push({
      kind: 'search',
      title: raw,
      subtitle: suggestionSubtitle,
      url: engine.url + encodeURIComponent(raw)
    });

    const direct = directAddress(raw);
    if (direct) {
      push({
        kind: 'url',
        title: i18n.t('native:browser.suggest.directTitle'),
        subtitle: direct,
        url: direct
      });
    }

    (Array.isArray(remoteSuggestions) ? remoteSuggestions : []).forEach(function(value) {
      const suggestion = text(value);
      if (!suggestion || suggestion.toLowerCase() === q) return;
      push({
        kind: 'search-query',
        title: suggestion,
        subtitle: suggestionSubtitle,
        url: engine.url + encodeURIComponent(suggestion)
      });
    });
  }

  if (entry) {
    entry.tabs.forEach(function(tab) {
      if (!tab.url || !matches(tab.url, tab.title)) return;
      push({
        kind: 'tab',
        tabId: tab.id,
        url: tab.url,
        title: tab.title || tab.url,
        favicon: tab.favicon || ''
      });
    });
  }

  if (!q) {
    store.listHistory('', 6).forEach(function(row) {
      push({ kind: 'history', url: row.url, title: row.title, favicon: row.favicon });
    });
    return items;
  }

  store.searchBookmarks(q, 4).forEach(function(row) {
    push({ kind: 'bookmark', url: row.url, title: row.title, favicon: row.favicon });
  });

  store.listHistory(q, 6).forEach(function(row) {
    push({ kind: 'history', url: row.url, title: row.title, favicon: row.favicon });
  });

  return items;
}

function positionPanel(entry, kind, itemCount, options) {
  if (!entry || !entry.panelView || !entry.panel) return;

  const measuring = !!(options && options.measuring);

  let winWidth = 1200;
  let winHeight = 800;
  try {
    const size = entry.win.getContentSize();
    winWidth = size[0];
    winHeight = size[1];
  } catch (e) {}

  const pad = 8;
  const anchor = entry.panel.anchor || panelAnchor(entry);
  const measured = entry.panel.height > 0 ? entry.panel.height : 0;

  let width;
  let height;
  let suggestionCap = 0;

  if (kind === 'suggestions') {
    width = clamp(anchor.w, 320, Math.max(320, winWidth - pad * 2));
    height = measured || clamp(itemCount * SUGGESTION_ROW_HEIGHT + 12, 64, 380);
    // Подсказки всегда раскрываются вниз. Если снизу не хватает места,
    // панель ужимается по высоте, а список прокручивается внутри — так она
    // не перескакивает над полем при каждом изменении количества строк.
    const top = anchor.y + anchor.h + 6;
    const room = winHeight - pad - top;
    suggestionCap = clamp(room, SUGGESTION_MIN_HEIGHT, 380);
    height = Math.min(height, suggestionCap);
  } else if (kind === 'menu') {
    width = MENU_WIDTH;
    height = measured || MENU_HEIGHT;
  } else if (kind === 'context') {
    width = CONTEXT_WIDTH;
    height = measured || clamp(itemCount * CONTEXT_ROW_HEIGHT + 12, 40, winHeight - pad * 2);
  } else {
    width = PANEL_WIDTH;
    height = measured || PANEL_HEIGHT;
  }

  width = Math.min(width, winWidth - pad * 2);
  if (measuring) height = PANEL_MEASURE_HEIGHT;
  else height = clamp(height, 56, winHeight - pad * 2);

  let x;
  let y;
  if (kind === 'context') {
    // Меню открывается в точке клика, а не под кнопкой панели инструментов.
    x = anchor.x;
    y = anchor.y;
  } else if (kind === 'suggestions') {
    // Всегда под полем: даже если панель высокая, она не «перепрыгивает»
    // наверх, как это было при автоматическом выборе стороны.
    x = anchor.x;
    y = anchor.y + anchor.h + 6;
  } else {
    x = anchor.x + anchor.w - width;
    y = anchor.y + anchor.h + 6;
  }

  x = clamp(x, pad, Math.max(pad, winWidth - width - pad));
  if (measuring) {
    // При измерении высота минимальна — раскрывать вверх ещё нечего.
  } else if (kind === 'context' && y + height > winHeight - pad) {
    y = Math.max(pad, winHeight - height - pad);
  } else if (kind === 'suggestions') {
    // Только вниз: при нехватке места сдвигаем вверх лишь настолько,
    // чтобы панель целиком поместилась в окне.
    if (y + height > winHeight - pad) {
      y = Math.max(pad, winHeight - height - pad);
    }
  } else if (y + height > winHeight - pad) {
    y = Math.max(pad, anchor.y - height - 6);
  }

  if (kind === 'suggestions' && entry.panel) {
    entry.panel.maxHeight = Math.round(suggestionCap);
  }

  const next = {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height)
  };

  // Повторные одинаковые setBounds (например, при обновлении прогресса
  // загрузок) заставляют view перерисовываться — пропускаем их.
  const lastBounds = entry.panelBounds;
  if (lastBounds && lastBounds.x === next.x && lastBounds.y === next.y &&
      lastBounds.width === next.width && lastBounds.height === next.height) {
    return;
  }
  entry.panelBounds = next;

  try {
    entry.panelView.setBounds(next);
  } catch (e) {}
}

// Панель уже измерена и может быть показана в окончательном размере.
function revealPanel(entry, token) {
  if (!entry || !entry.panel || !entry.panelView) return;
  if (token != null && entry.panelToken !== token) return;

  clearTimeout(entry.panel.revealTimer);
  entry.panel.revealTimer = null;
  if (entry.panel.shown) return;
  entry.panel.shown = true;

  const kind = entry.panel.kind;
  positionPanel(entry, kind, entry.panel.itemCount || 0);

  try {
    entry.panelView.setVisible(true);
    if (kind !== 'suggestions' && kind !== 'context') entry.panelView.webContents.focus();
  } catch (e) {}
}

function showPanel(entry, kind, query, anchor, dataOverride) {
  if (!entry || entry.win.isDestroyed()) return { items: [] };

  const view = entry.panelView || createPanelView(entry);
  const data = dataOverride || buildPanelData(entry, kind, query);

  if (!data || (kind === 'suggestions' && !data.items.length)) {
    hidePanel(entry);
    return { items: [] };
  }

  hideTabPreview(entry);

  const token = (entry.panelToken || 0) + 1;
  entry.panelToken = token;

  // Если панель того же типа уже открыта и измерена, не схлопываем её до
  // одного пикселя на каждый ввод символа: сохраняем текущую высоту, а
  // точный размер придёт из нового отчёта содержимого.
  const previous = entry.panel;
  const reuse = !!(previous && previous.shown && previous.kind === kind && previous.height > 0);

  entry.panel = {
    kind: kind,
    query: text(query),
    anchor: sanitizeAnchor(anchor),
    height: reuse ? previous.height : 0,
    itemCount: data.items ? data.items.length : 0,
    shown: reuse,
    revealTimer: null,
    openedAt: Date.now()
  };

  try {
    // Повторное добавление поднимает панель над остальными view.
    entry.win.contentView.addChildView(view);
  } catch (e) {}

  if (reuse) {
    positionPanel(entry, kind, entry.panel.itemCount);
  } else {
    // Панель показываем высотой в один пиксель: страница панели сразу считает
    // фактическую высоту и сообщает её, после чего view раскрывается целиком.
    // Без этого меню и подсказки сначала рисуются размером по умолчанию, а
    // потом резко уменьшаются до реального.
    positionPanel(entry, kind, entry.panel.itemCount, { measuring: true });
  }

  const ready = entry.panelReady || Promise.resolve();
  ready.then(function() {
    if (entry.panelToken !== token || !entry.panel || entry.panel.kind !== kind) return;
    if (entry.win.isDestroyed()) return;
    try {
      // Видимая (пусть и высотой в пиксель) страница не откладывает кадры,
      // поэтому измерение приходит сразу.
      if (!reuse) view.setVisible(true);
    } catch (e) {}
    sendToPanel(entry, 'browser:panel:data', data);

    if (!reuse) {
      // Страховка: если страница панели почему-то не сообщила высоту,
      // показываем её в размере по умолчанию.
      entry.panel.revealTimer = setTimeout(function() {
        revealPanel(entry, token);
      }, PANEL_REVEAL_FALLBACK);
    }

    if (kind === 'suggestions') scheduleRemoteSuggestions(entry, token, text(query));
  }).catch(function() {});

  const items = kind === 'suggestions' && Array.isArray(data.items) ? data.items : [];
  return { items: items };
}

// Подсказки поисковика приходят асинхронно: сначала показываем локальные
// варианты, затем дополняем список, если панель всё ещё открыта с тем же
// запросом. Список синхронно уходит и в панель, и в адресную строку, чтобы
// стрелки/Enter в поле выбирали те же строки.
function scheduleRemoteSuggestions(entry, token, query) {
  if (!query || query.length < 2) return;

  fetchRemoteSuggestions(query).then(function(remote) {
    if (!remote || !remote.length) return;
    if (entry.win.isDestroyed()) return;
    if (entry.panelToken !== token) return;
    if (!entry.panel || entry.panel.kind !== 'suggestions') return;
    if (entry.panel.query !== query) return;

    const data = buildPanelData(entry, 'suggestions', query, remote);
    sendToPanel(entry, 'browser:panel:data', data);
    send(entry, 'browser:suggestions:update', { query: query, items: data.items || [] });
  }).catch(function() {});
}

function sendToPanel(entry, channel, payload) {
  if (!entry || !entry.panelView || entry.panelView.webContents.isDestroyed()) return;

  let data = payload;
  // Список подсказок ограничен свободным местом под полем: передаём предел
  // вместе с данными, чтобы панель сразу включила внутреннюю прокрутку и не
  // отчитывалась о высоте больше доступной.
  if (channel === 'browser:panel:data' && payload && payload.kind === 'suggestions') {
    const cap = entry.panel && entry.panel.maxHeight;
    if (cap > 0) data = Object.assign({}, payload, { maxHeight: cap });
  }

  try {
    entry.panelView.webContents.send(channel, data);
  } catch (e) {}
}

function refreshPanel(entry) {
  if (!entry || !entry.panel) return;
  const data = buildPanelData(entry, entry.panel.kind, entry.panel.query);
  if (!data || (entry.panel.kind === 'suggestions' && !data.items.length)) {
    hidePanel(entry);
    return;
  }
  entry.panel.itemCount = data.items ? data.items.length : 0;
  positionPanel(entry, entry.panel.kind, entry.panel.itemCount);
  sendToPanel(entry, 'browser:panel:data', data);
}

function hidePanel(entry) {
  if (!entry || !entry.panelView) return;
  const wasOpen = !!entry.panel;
  let hadFocus = false;

  try {
    hadFocus = !entry.panelView.webContents.isDestroyed() && entry.panelView.webContents.isFocused();
  } catch (e) {}

  if (entry.panel) {
    clearTimeout(entry.panel.revealTimer);
    entry.panel.revealTimer = null;
  }

  entry.panel = null;
  entry.contextActions = null;
  entry.panelToken = (entry.panelToken || 0) + 1;
  try {
    entry.panelView.setVisible(false);
  } catch (e) {}
  if (wasOpen) send(entry, 'browser:panel:closed');

  // Если фокус был в панели, возвращаем его странице — иначе клавиатура
  // «проваливается» в скрытый view.
  if (hadFocus) {
    const tab = getActiveTab(entry);
    try {
      if (tab && !hasTabError(tab) && !entry.win.isDestroyed() && entry.win.isFocused()) {
        tab.view.webContents.focus();
      }
    } catch (e) {}
  }
}

function isPanelContents(entry, senderId) {
  return !!(entry.panelView && !entry.panelView.webContents.isDestroyed() &&
    entry.panelView.webContents.id === senderId);
}

function findEntryByPanel(senderId) {
  for (const entry of entries.values()) {
    if (isPanelContents(entry, senderId)) return entry;
  }
  return null;
}

function handlePanelAction(entry, action) {
  if (!entry || !action || typeof action !== 'object') return;

  const active = getActiveTab(entry);

  switch (action.type) {
    case 'close':
      hidePanel(entry);
      return;

    case 'context': {
      const actions = entry.contextActions;
      const run = actions && actions.get(String(action.id));
      hidePanel(entry);
      if (typeof run === 'function') {
        try { run(); } catch (e) {}
      }
      return;
    }

    case 'navigate':
      if (action.tabId) {
        activateTab(entry, action.tabId);
      } else if (action.url) {
        if (active) navigateTab(entry, active, action.url);
      }
      hidePanel(entry);
      return;

    case 'open-kind':
      if (action.kind) showPanel(entry, action.kind, '', panelAnchor(entry));
      return;

    case 'query':
      if (entry.panel) {
        entry.panel.query = text(action.query);
        refreshPanel(entry);
      }
      return;

    case 'history-remove':
      store.removeHistory(action.id);
      refreshPanel(entry);
      return;

    case 'history-clear':
      store.clearHistory();
      notice(entry, 'BROWSER_HISTORY_CLEARED');
      refreshPanel(entry);
      sendTabs(entry);
      return;

    case 'bookmark-remove':
      store.removeBookmark(action.id);
      refreshPanel(entry);
      if (active) sendTabState(entry, active);
      return;

    case 'download':
      handleDownloadAction(action.id, action.op);
      refreshPanel(entry);
      return;

    case 'search-engine':
      if (SEARCH_ENGINES.some(function(engine) { return engine.id === action.id; })) {
        store.setState('searchEngine', action.id);
        refreshPanel(entry);
      }
      return;

    case 'open-external':
      if (action.url) openInSelectedTarget(action.url);
      hidePanel(entry);
      return;

    case 'copy-url':
      if (action.url) {
        try { clipboard.writeText(String(action.url)); } catch (e) {}
        notice(entry, 'BROWSER_ADDRESS_COPIED');
      }
      return;

    default:
      return;
  }
}

/* ======================= Контекстное меню вкладки ===================== */

function showTabContextMenu(entry, tabId, anchor) {
  if (!entry || entry.win.isDestroyed()) return;
  const tab = entry.tabs.find(function(item) { return item.id === tabId; }) || getActiveTab(entry);
  if (!tab) return;

  hideTabPreview(entry);

  const index = entry.tabs.indexOf(tab);
  const targetLabel = getTargetLabel();
  const openable = /^(https?|file):\/\//i.test(tab.url || '');
  const items = [];
  const actions = new Map();
  let seq = 0;

  function add(label, options, run) {
    const opts = options || {};
    const id = 'tabctx' + (++seq);
    items.push({
      id: id,
      label: label,
      hint: opts.hint || '',
      enabled: opts.enabled !== false,
      danger: !!opts.danger
    });
    if (typeof run === 'function') actions.set(id, run);
  }

  function sep() {
    const last = items[items.length - 1];
    if (!last || last.separator) return;
    items.push({ separator: true });
  }

  add(i18n.t('native:browser.menu.newTab'), { hint: 'Ctrl+T' }, function() {
    createTab(entry, null, { activate: true });
    focusAddress(entry);
  });

  add(i18n.t('native:browser.menu.reload'), { hint: 'Ctrl+R' }, function() {
    if (hasTabError(tab)) retryTab(entry, tab);
    else reloadTab(entry, tab);
  });

  add(i18n.t('native:browser.menu.duplicateTab'), {}, function() { duplicateTab(entry, tab.id); });
  sep();

  add(i18n.t('native:browser.menu.copyPageAddress'), { enabled: !!tab.url }, function() {
    try { clipboard.writeText(tab.url); } catch (e) {}
    notice(entry, 'BROWSER_ADDRESS_COPIED');
  });

  add(i18n.t('native:browser.menu.openIn', { target: targetLabel }), { enabled: openable }, function() {
    openInSelectedTarget(tab.url);
  });
  sep();

  add(i18n.t('native:browser.menu.closeTab'), { hint: 'Ctrl+W', danger: true }, function() {
    closeTab(entry, tab.id);
  });

  add(i18n.t('native:browser.menu.closeOtherTabs'), { enabled: entry.tabs.length > 1 }, function() {
    const ids = entry.tabs
      .filter(function(item) { return item.id !== tab.id; })
      .map(function(item) { return item.id; });
    closeTabSet(entry, ids, tab.id);
  });

  add(i18n.t('native:browser.menu.closeTabsRight'), {
    enabled: index >= 0 && index < entry.tabs.length - 1
  }, function() {
    const ids = entry.tabs.slice(index + 1).map(function(item) { return item.id; });
    closeTabSet(entry, ids, tab.id);
  });

  // Меню вкладки рисуется той же панелью и стилями, что и ПКМ по странице.
  entry.contextActions = actions;
  const x = anchor && Number.isFinite(Number(anchor.x)) ? Math.round(Number(anchor.x)) : 24;
  const y = anchor && Number.isFinite(Number(anchor.y)) ? Math.round(Number(anchor.y)) : 40;

  showPanel(entry, 'context', '', { x: x, y: y, w: 0, h: 0 }, {
    kind: 'context',
    items: items
  });
}

/* ======================== Мини-превью вкладки ========================= */

function createPreviewView(entry) {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'browser-preview-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  try {
    entry.win.contentView.addChildView(view);
    view.setVisible(false);
    if (typeof view.setBorderRadius === 'function') view.setBorderRadius(10);
  } catch (e) {}

  entry.previewView = view;
  entry.previewReady = new Promise(function(resolve) {
    const done = function() { resolve(); };
    view.webContents.once('did-finish-load', done);
    view.webContents.once('did-fail-load', done);
  });

  try {
    view.webContents.loadURL('app://nexhub/browser-preview.html');
  } catch (e) {}

  return view;
}

function hideTabPreview(entry) {
  if (!entry) return;
  entry.previewTabId = null;
  if (!entry.previewView) return;
  try {
    entry.previewView.setVisible(false);
  } catch (e) {}
}

function previewPayload(tab) {
  return {
    title: tab.title || '',
    url: tab.url || '',
    favicon: tab.favicon || '',
    thumb: tab.thumb || '',
    loading: !!tab.loading
  };
}

function sendToPreview(entry, channel, payload) {
  if (!entry || !entry.previewView || entry.previewView.webContents.isDestroyed()) return;
  try {
    entry.previewView.webContents.send(channel, payload);
  } catch (e) {}
}

// Снимок видимой вкладки. Если вкладка не активна, её представление
// временно ставим под активную страницу: так Chromium отрисовывает кадр
// (скрытые view не рисуются), но пользователь ничего не видит.
function captureTabImage(tab) {
  return tab.view.webContents.capturePage().then(function(image) {
    if (!image || image.isEmpty()) return '';
    const size = image.getSize();
    if (!size.width || !size.height) return '';
    const resized = size.width > 560 ? image.resize({ width: 560, quality: 'good' }) : image;
    const buffer = resized.toJPEG(72);
    if (!buffer || !buffer.length) return '';
    return 'data:image/jpeg;base64,' + buffer.toString('base64');
  }).catch(function() { return ''; });
}

function canCaptureBehind(entry, tab) {
  if (!entry || !tab) return false;
  if (entry.activeId === tab.id) return false;
  const activeTab = getActiveTab(entry);
  if (!activeTab || !activeTab.view || activeTab.view.webContents.isDestroyed()) return false;
  if (activeTab.visible !== true) return false;
  if (hasTabError(activeTab)) return false;
  if (isBlankTabUrl(activeTab.pendingUrl || activeTab.url)) return false;
  return true;
}

function ensureTabThumb(entry, tab, options) {
  if (!entry || !tab || !tab.view || tab.view.webContents.isDestroyed()) {
    return Promise.resolve(tab ? tab.thumb || '' : '');
  }

  const force = !!(options && options.force);
  const fresh = tab.thumb && Date.now() - (tab.thumbAt || 0) < PREVIEW_MAX_AGE;
  if (fresh && !force) return Promise.resolve(tab.thumb);
  if (tab.thumbBusy && tab.thumbPromise) return tab.thumbPromise;

  const behind = canCaptureBehind(entry, tab);
  tab.thumbBusy = true;

  const run = function() {
    if (behind) {
      try {
        const size = entry.win.getContentSize();
        const y = clamp(entry.chromeHeight || DEFAULT_CHROME_HEIGHT, MIN_CHROME_HEIGHT, size[1]);
        const bounds = {
          x: 0,
          y: y,
          width: Math.max(0, size[0]),
          height: Math.max(0, size[1] - y)
        };
        tab.bounds = bounds;
        tab.view.setBounds(bounds);
        entry.win.contentView.addChildView(tab.view, 0);
        tab.view.setVisible(true);
      } catch (e) {}
    }

    return captureTabImage(tab).then(function(url) {
      if (url) {
        tab.thumb = url;
        tab.thumbAt = Date.now();
      }
      return url || tab.thumb || '';
    });
  };

  const started = behind
    ? new Promise(function(resolve) {
        // Даём странице один кадр на отрисовку перед снимком.
        setTimeout(function() {
          try {
            resolve(run());
          } catch (e) {
            resolve('');
          }
        }, PREVIEW_CAPTURE_DELAY);
      })
    : run();

  const finish = function(url) {
    if (behind) {
      try {
        if (entry.activeId !== tab.id && !tab.view.webContents.isDestroyed()) tab.view.setVisible(false);
      } catch (e) {}
    }
    tab.thumbBusy = false;
    tab.thumbPromise = null;
    return url;
  };

  const promise = started.then(finish, function() {
    finish(tab.thumb || '');
    return tab.thumb || '';
  });

  tab.thumbPromise = promise;
  return promise;
}

function showTabPreview(entry, payload) {
  if (!entry || entry.win.isDestroyed()) return;

  const tabId = payload && payload.tabId;
  if (!tabId || entry.panel) {
    hideTabPreview(entry);
    return;
  }

  const tab = entry.tabs.find(function(item) { return item.id === tabId; });
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) {
    hideTabPreview(entry);
    return;
  }

  const view = entry.previewView || createPreviewView(entry);
  const anchor = sanitizeAnchor(payload.anchor);

  let winWidth = 1200;
  let winHeight = 800;
  try {
    const size = entry.win.getContentSize();
    winWidth = size[0];
    winHeight = size[1];
  } catch (e) {}

  const pad = PREVIEW_MARGIN;
  const width = Math.min(PREVIEW_WIDTH, Math.max(160, winWidth - pad * 2));
  const height = Math.min(PREVIEW_HEIGHT, Math.max(120, winHeight - pad * 2));

  let x = Math.round(anchor.x + anchor.w / 2 - width / 2);
  x = clamp(x, pad, Math.max(pad, winWidth - width - pad));
  let y = Math.round(anchor.y + anchor.h + 6);
  if (y + height > winHeight - pad) y = Math.max(pad, winHeight - height - pad);

  entry.previewTabId = tab.id;

  const ready = entry.previewReady || Promise.resolve();
  ready.then(function() {
    if (!entry.previewView || entry.previewTabId !== tab.id || entry.win.isDestroyed()) return;
    if (entry.panel) return;

    try {
      // Поднимаем превью над страницей и панелью.
      entry.win.contentView.addChildView(view);
      view.setBounds({ x: x, y: y, width: width, height: height });
    } catch (e) {}

    sendToPreview(entry, 'browser:preview:data', previewPayload(tab));
    try { view.setVisible(true); } catch (e) {}

    ensureTabThumb(entry, tab).then(function() {
      if (!entry.previewView || entry.previewTabId !== tab.id) return;
      if (entry.win.isDestroyed()) return;
      sendToPreview(entry, 'browser:preview:data', previewPayload(tab));
    }).catch(function() {});
  }).catch(function() {});
}

/* ============================== Загрузки ============================= */

function downloadPayload() {
  return Array.from(downloads.values())
    .map(function(entry) { return entry.data; })
    .sort(function(a, b) { return b.startedAt - a.startedAt; });
}

function overallDownloadProgress(list) {
  let received = 0;
  let total = 0;
  list.forEach(function(entry) {
    received += entry.data.receivedBytes || 0;
    total += entry.data.totalBytes || 0;
  });
  if (!total) return 0;
  return Math.min(1, received / total);
}

function broadcastDownloads(force) {
  const now = Date.now();
  if (!force) {
    const wait = 300 - (now - lastDownloadsBroadcast);
    if (wait > 0) {
      if (!downloadTimer) {
        downloadTimer = setTimeout(function() {
          downloadTimer = null;
          broadcastDownloads(true);
        }, wait);
      }
      return;
    }
  } else if (downloadTimer) {
    clearTimeout(downloadTimer);
    downloadTimer = null;
  }

  lastDownloadsBroadcast = Date.now();
  const items = downloadPayload();
  entries.forEach(function(entry) {
    send(entry, 'browser:downloads', { items: items });
    if (entry.panel && entry.panel.kind === 'downloads') refreshPanel(entry);
  });
}

function handleDownloadAction(id, op) {
  const entry = downloads.get(String(id));
  if (!entry) return;
  const item = entry.item;
  const data = entry.data;

  try {
    if (op === 'pause' && !data.done) item.pause();
    else if (op === 'resume' && !data.done) item.resume();
    else if (op === 'cancel' && !data.done) item.cancel();
    else if (op === 'open' && data.savePath) shell.openPath(data.savePath);
    else if (op === 'show' && data.savePath) shell.showItemInFolder(data.savePath);
  } catch (e) {}

  broadcastDownloads(true);
}

function pruneDownloads() {
  if (downloads.size <= 40) return;
  const done = Array.from(downloads.entries())
    .filter(function(entry) { return entry[1].data.done; })
    .sort(function(a, b) { return a[1].data.startedAt - b[1].data.startedAt; });
  while (downloads.size > 40 && done.length) {
    const next = done.shift();
    downloads.delete(next[0]);
  }
}

function registerDownloads() {
  session.defaultSession.on('will-download', function(event, item) {
    downloadSeq += 1;
    const id = 'dl' + downloadSeq;

    let savePath = '';
    try {
      const dir = app.getPath('downloads');
      savePath = uniqueFilePath(dir, item.getFilename());
      item.setSavePath(savePath);
    } catch (e) {
      savePath = '';
    }

    const data = {
      id: id,
      filename: item.getFilename() || 'download',
      url: item.getURL() || '',
      totalBytes: item.getTotalBytes() || 0,
      receivedBytes: item.getReceivedBytes() || 0,
      state: 'progressing',
      done: false,
      paused: false,
      canResume: false,
      savePath: savePath,
      speed: 0,
      startedAt: Date.now()
    };

    downloads.set(id, { item: item, data: data });
    broadcastDownloads(true);
    entries.forEach(function(entry) {
      notice(entry, 'BROWSER_DOWNLOAD_STARTED', { filename: data.filename });
    });

    item.on('updated', function(event2, state) {
      data.receivedBytes = item.getReceivedBytes() || 0;
      data.totalBytes = item.getTotalBytes() || 0;
      data.paused = item.isPaused();
      data.canResume = item.canResume();
      data.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      try { data.speed = item.getCurrentBytesPerSecond() || 0; } catch (e) { data.speed = 0; }
      const currentPath = item.getSavePath();
      if (currentPath) data.savePath = currentPath;
      broadcastDownloads(false);
    });

    item.once('done', function(event2, state) {
      data.done = true;
      data.state = state;
      data.receivedBytes = item.getReceivedBytes() || 0;
      data.totalBytes = item.getTotalBytes() || data.totalBytes;
      data.paused = false;
      data.canResume = item.canResume();
      const currentPath = item.getSavePath();
      if (currentPath) data.savePath = currentPath;
      pruneDownloads();
      broadcastDownloads(true);
      if (state === 'completed') {
        entries.forEach(function(entry) {
          notice(entry, 'BROWSER_DOWNLOAD_FINISHED', { filename: data.filename });
        });
      }
    });
  });
}

/* ============================ Сохранение ============================= */

function scheduleSessionSave(entry) {
  if (!entry || entry.closing) return;
  clearTimeout(entry.sessionTimer);
  entry.sessionTimer = setTimeout(function() {
    saveSession(entry);
  }, 700);
}

// Адрес вкладки для сохранения: пока страница грузится, tab.url ещё пуст,
// но переход уже известен через pendingUrl.
function tabSessionUrl(tab) {
  if (!tab) return '';
  if (/^https?:\/\//i.test(tab.url || '')) return tab.url;
  if (/^https?:\/\//i.test(tab.pendingUrl || '')) return tab.pendingUrl;
  return '';
}

function saveSession(entry) {
  if (!entry || entry.closing) return;

  const tabs = [];
  let activeIndex = 0;

  entry.tabs.forEach(function(tab) {
    const url = tabSessionUrl(tab);
    if (!url) return;
    if (tab.id === entry.activeId) activeIndex = tabs.length;
    tabs.push(url);
  });

  // Пустым списком не затираем сохранённую сессию: окно могли закрыть до
  // того, как вкладки успели сообщить адрес. Пустую сессию сохраняем только
  // когда пользователь сам закрыл все вкладки (sessionCleared).
  if (!tabs.length && !entry.sessionCleared) return;

  store.setSessionTabs(tabs, activeIndex);
}

function saveWindowBounds(entry) {
  if (!entry || entry.win.isDestroyed()) return;
  try {
    const bounds = entry.win.isMaximized() || entry.win.isFullScreen()
      ? entry.win.getNormalBounds()
      : entry.win.getBounds();
    store.setWindowBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: entry.win.isMaximized()
    });
  } catch (e) {}
}

function sanitizeBounds(saved) {
  const fallback = { width: 1180, height: 820 };
  if (!saved || typeof saved !== 'object') return fallback;

  const width = clamp(Math.round(Number(saved.width) || fallback.width), 640, 4000);
  const height = clamp(Math.round(Number(saved.height) || fallback.height), 420, 3000);
  const maximized = !!saved.maximized;
  const hasPosition = Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y));

  if (!hasPosition) return { width: width, height: height, maximized: maximized };

  const x = Math.round(Number(saved.x));
  const y = Math.round(Number(saved.y));

  let visible = false;
  try {
    visible = screen.getAllDisplays().some(function(display) {
      const area = display.workArea;
      return x < area.x + area.width - 60 &&
        x + width > area.x + 60 &&
        y < area.y + area.height - 40 &&
        y + height > area.y + 40;
    });
  } catch (e) {
    visible = false;
  }

  if (!visible) return { width: width, height: height, maximized: maximized };
  return { x: x, y: y, width: width, height: height, maximized: maximized };
}

/* ============================ Окно браузера ========================== */

function restoreSessionTabs(entry, initialUrl) {
  // Сессию читаем при каждом открытии окна, а не только в первый раз за
  // запуск приложения: мини-браузер можно закрыть и открыть снова.
  const saved = store.getSessionTabs();

  const urls = saved.tabs
    .filter(function(url) { return /^https?:\/\//i.test(url); })
    .slice(0, MAX_RESTORED_TABS);

  urls.forEach(function(url) {
    createTab(entry, url, { activate: false });
  });

  if (initialUrl) {
    createTab(entry, initialUrl, { activate: true });
  } else if (urls.length) {
    const index = clamp(saved.activeIndex, 0, urls.length - 1);
    const tab = entry.tabs[index];
    if (tab) activateTab(entry, tab.id);
  } else {
    createTab(entry, null, { activate: true });
  }
}

function findOpenBrowser() {
  for (const entry of entries.values()) {
    try {
      if (!entry.win.isDestroyed() && !entry.closing) return entry;
    } catch (e) {}
  }
  return null;
}

function openMiniBrowser(rawUrl) {
  const initialUrl = rawUrl ? normalizeUrl(rawUrl) : null;

  // Мини-браузер живёт в одном окне: повторное открытие ссылки добавляет
  // вкладку в существующее окно, а не создаёт копию с той же сессией.
  const existing = findOpenBrowser();
  if (existing) {
    try {
      if (existing.win.isMinimized()) existing.win.restore();
      existing.win.show();
      existing.win.focus();
    } catch (e) {}

    if (initialUrl) {
      const tab = getActiveTab(existing);
      if (tab && !tab.url) navigateTab(existing, tab, initialUrl);
      else createTab(existing, initialUrl, { activate: true });
    }

    return existing.win;
  }

  const bounds = sanitizeBounds(store.getWindowBounds());

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x != null ? { x: bounds.x, y: bounds.y } : {}),
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: i18n.t('native:browser.window.title'),
    backgroundColor: '#0d1117',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'browser-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // Убираем меню Electron, иначе Ctrl+W закроет всё окно вместо вкладки.
  try { win.setMenu(null); } catch (e) {}

  const entry = {
    win: win,
    toolbarId: win.webContents.id,
    tabs: [],
    activeId: null,
    chromeHeight: DEFAULT_CHROME_HEIGHT,
    panel: null,
    panelView: null,
    panelReady: null,
    panelToken: 0,
    previewView: null,
    previewReady: null,
    previewTabId: null,
    sessionTimer: null,
    boundsTimer: null,
    closing: false,
    sessionCleared: false
  };

  entries.set(entry.toolbarId, entry);

  win.webContents.once('did-finish-load', function() {
    restoreSessionTabs(entry, initialUrl);
    if (bounds.maximized) {
      try { win.maximize(); } catch (e) {}
    }
    layout(entry);
    sendTabs(entry);
  });

  win.webContents.on('did-finish-load', function() {
    sendTabs(entry);
    const tab = getActiveTab(entry);
    if (tab) sendTabState(entry, tab);
  });

  // Горячие клавиши, когда фокус в панели инструментов.
  win.webContents.on('before-input-event', function(event, input) {
    if (input.type !== 'keyDown') return;
    const mod = input.control || input.meta;
    const code = input.code || '';
    const tab = getActiveTab(entry);
    if (!tab) return;

    if (input.key === 'F12' || (mod && input.shift && code === 'KeyI')) {
      event.preventDefault();
      toggleDevTools(entry);
      return;
    }

    if (mod && code === 'KeyL') {
      event.preventDefault();
      focusAddress(entry);
      return;
    }

    if (mod && code === 'KeyT') {
      event.preventDefault();
      createTab(entry, null, { activate: true });
      focusAddress(entry);
      return;
    }

    if (mod && code === 'KeyW') {
      event.preventDefault();
      closeTab(entry, tab.id);
      return;
    }

    if (mod && code === 'KeyR') {
      event.preventDefault();
      if (hasTabError(tab)) retryTab(entry, tab);
      else reloadTab(entry, tab, !!input.shift);
      return;
    }

    if (input.key === 'F5') {
      event.preventDefault();
      if (hasTabError(tab)) retryTab(entry, tab);
      else reloadTab(entry, tab, !!input.shift);
      return;
    }

    if (mod && code === 'KeyD') {
      event.preventDefault();
      toggleBookmarkForTab(entry, tab);
      return;
    }

    if (mod && input.key === 'Tab') {
      event.preventDefault();
      cycleTab(entry, input.shift ? -1 : 1);
      return;
    }

    if (mod && /^Digit[1-9]$/.test(code)) {
      event.preventDefault();
      const number = Number(code.slice(5));
      const index = number === 9 ? entry.tabs.length - 1 : number - 1;
      if (entry.tabs[index]) activateTab(entry, entry.tabs[index].id);
      return;
    }

    if (input.alt && input.key === 'ArrowLeft') {
      event.preventDefault();
      if (canGoBack(tab.view.webContents)) goBack(tab.view.webContents);
      return;
    }

    if (input.alt && input.key === 'ArrowRight') {
      event.preventDefault();
      if (canGoForward(tab.view.webContents)) goForward(tab.view.webContents);
      return;
    }
  });

  win.on('resize', function() {
    layout(entry);
    hidePanel(entry);
    hideTabPreview(entry);
    clearTimeout(entry.boundsTimer);
    entry.boundsTimer = setTimeout(function() { saveWindowBounds(entry); }, 400);
  });

  win.on('move', function() {
    clearTimeout(entry.boundsTimer);
    entry.boundsTimer = setTimeout(function() { saveWindowBounds(entry); }, 400);
  });

  win.on('maximize', function() { layout(entry); saveWindowBounds(entry); });
  win.on('unmaximize', function() { layout(entry); saveWindowBounds(entry); });
  win.on('enter-full-screen', function() { layout(entry); });
  win.on('leave-full-screen', function() { layout(entry); });
  win.on('blur', function() {
    hidePanel(entry);
    hideTabPreview(entry);
  });

  // Клик по панели инструментов закрывает контекстное меню страницы.
  // Свежеоткрытое меню не трогаем: событие фокуса может прийти следом за
  // запросом на его открытие.
  win.webContents.on('focus', function() {
    if (!entry.panel || entry.panel.kind !== 'context') return;
    if (Date.now() - (entry.panel.openedAt || 0) < 300) return;
    hidePanel(entry);
  });

  win.on('close', function() {
    clearTimeout(entry.sessionTimer);
    saveWindowBounds(entry);
    saveSession(entry);
    // Дальше окно разбирается: поздние события вкладок не должны
    // перезаписывать только что сохранённую сессию.
    entry.closing = true;
  });

  win.once('ready-to-show', function() {
    try { win.show(); } catch (e) {}
  });

  win.on('closed', function() {
    entries.delete(entry.toolbarId);
    clearTimeout(entry.sessionTimer);
    clearTimeout(entry.boundsTimer);
    entry.previewTabId = null;

    entry.tabs.forEach(function(tab) {
      try {
        if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
      } catch (e) {}
    });
    entry.tabs = [];

    if (entry.panelView) {
      try {
        if (!entry.panelView.webContents.isDestroyed()) entry.panelView.webContents.close();
      } catch (e) {}
      entry.panelView = null;
    }

    if (entry.previewView) {
      try {
        if (!entry.previewView.webContents.isDestroyed()) entry.previewView.webContents.close();
      } catch (e) {}
      entry.previewView = null;
    }
  });

  win.loadURL('app://nexhub/mini-browser.html');

  return win;
}

function toggleDevTools(entry) {
  const tab = getActiveTab(entry);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  const contents = tab.view.webContents;

  try {
    if (contents.isDevToolsOpened()) contents.closeDevTools();
    else contents.openDevTools({ mode: 'detach', activate: true });
  } catch (e) {}
}

/* ================================ IPC ================================ */

function withEntry(event, handler) {
  const entry = entries.get(event.sender.id);
  if (!entry) return undefined;
  return handler(entry);
}

function activeTabOf(entry) {
  return getActiveTab(entry);
}

function register() {
  if (registered) return;
  registered = true;

  registerLanguageListener();
  registerDownloads();

  ipcMain.on('browser:navigate', function(event, input) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab) return;
      if (!navigateTab(entry, tab, input)) {
        notice(entry, 'BROWSER_ADDRESS_INVALID');
        return;
      }
      // Как в настоящем браузере: после Enter в адресной строке клавиатура
      // работает уже со страницей, а не остаётся в панели инструментов.
      try {
        if (!hasTabError(tab) && !entry.win.isDestroyed()) tab.view.webContents.focus();
      } catch (e) {}
    });
  });

  ipcMain.on('browser:back', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (tab && canGoBack(tab.view.webContents)) goBack(tab.view.webContents);
    });
  });

  ipcMain.on('browser:forward', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (tab && canGoForward(tab.view.webContents)) goForward(tab.view.webContents);
    });
  });

  ipcMain.on('browser:reload', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab) return;
      if (hasTabError(tab)) retryTab(entry, tab);
      else reloadTab(entry, tab);
    });
  });

  ipcMain.on('browser:stop', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab) return;
      try { tab.view.webContents.stop(); } catch (e) {}
    });
  });

  ipcMain.on('browser:retry', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab) return;
      retryTab(entry, tab);
    });
  });

  ipcMain.on('browser:proceedUnsafe', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab || !tab.certError) return;
      const origin = safeOrigin(tab.certError.url);
      if (origin) trustedCertOrigins.add(origin);
      const url = tab.certError.url;
      tab.certError = null;
      tab.error = null;
      navigateTab(entry, tab, url);
    });
  });

  ipcMain.on('browser:copyUrl', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab || !tab.url) return;
      try { clipboard.writeText(tab.url); } catch (e) {}
      notice(entry, 'BROWSER_ADDRESS_COPIED');
    });
  });

  ipcMain.on('browser:openExternal', function(event) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      const url = tab && tab.url ? tab.url : '';
      if (/^(https?|file):\/\//i.test(url)) openInSelectedTarget(url);
    });
  });

  ipcMain.on('browser:toggleDevTools', function(event) {
    withEntry(event, function(entry) {
      toggleDevTools(entry);
    });
  });

  ipcMain.on('browser:newTab', function(event) {
    withEntry(event, function(entry) {
      createTab(entry, null, { activate: true });
      focusAddress(entry);
    });
  });

  ipcMain.on('browser:closeTab', function(event, tabId) {
    withEntry(event, function(entry) {
      closeTab(entry, tabId || entry.activeId);
    });
  });

  ipcMain.on('browser:activateTab', function(event, tabId) {
    withEntry(event, function(entry) {
      if (tabId) activateTab(entry, tabId);
    });
  });

  ipcMain.on('browser:moveTab', function(event, fromId, toId, after) {
    withEntry(event, function(entry) {
      moveTab(entry, fromId, toId, !!after);
    });
  });

  ipcMain.on('browser:chromeHeight', function(event, height) {
    withEntry(event, function(entry) {
      const value = clamp(Math.round(Number(height) || DEFAULT_CHROME_HEIGHT), MIN_CHROME_HEIGHT, 260);
      if (Math.abs(value - entry.chromeHeight) < 1) return;
      entry.chromeHeight = value;
      hidePanel(entry);
      hideTabPreview(entry);
      layout(entry);
    });
  });

  ipcMain.handle('browser:panel:open', function(event, kind, query, anchor) {
    return withEntry(event, function(entry) {
      return showPanel(entry, String(kind || ''), query, anchor);
    }) || { items: [] };
  });

  ipcMain.on('browser:panel:close', function(event) {
    withEntry(event, function(entry) {
      hidePanel(entry);
    });
  });

  ipcMain.on('browser:panel:highlight', function(event, index) {
    withEntry(event, function(entry) {
      sendToPanel(entry, 'browser:panel:highlight', { index: Number(index) || 0 });
    });
  });

  ipcMain.on('browser:panel:action', function(event, action) {
    const entry = findEntryByPanel(event.sender.id);
    if (entry) handlePanelAction(entry, action);
  });

  ipcMain.on('browser:tab:context', function(event, tabId, anchor) {
    withEntry(event, function(entry) {
      showTabContextMenu(entry, tabId, anchor);
    });
  });

  ipcMain.on('browser:tab:preview', function(event, payload) {
    withEntry(event, function(entry) {
      showTabPreview(entry, payload || {});
    });
  });

  // Панель сообщает фактическую высоту содержимого — раскрываем view уже
  // в окончательном размере, поэтому меню не «дёргается» после открытия.
  ipcMain.on('browser:panel:resize', function(event, height) {
    const entry = findEntryByPanel(event.sender.id);
    if (!entry || !entry.panel) return;

    const value = clamp(Math.round(Number(height) || 0), 40, 2000);
    const changed = Math.abs(value - entry.panel.height) >= 2;

    if (changed) entry.panel.height = value;

    if (!entry.panel.shown) {
      if (changed) revealPanel(entry);
      return;
    }

    if (changed) positionPanel(entry, entry.panel.kind, entry.panel.itemCount || 0);
  });

  ipcMain.handle('browser:bookmarks:list', function(event, query) {
    return store.listBookmarks(query);
  });

  ipcMain.handle('browser:bookmarks:toggle', function(event, payload) {
    return withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      const url = text(payload && payload.url) || (tab ? tab.url : '');
      if (!/^https?:\/\//i.test(url)) {
        const info = backend.browserNotice('BROWSER_BOOKMARK_UNSUPPORTED');
        return { bookmarked: false, list: store.listBookmarks(''), error: info.text, code: info.code, params: info.params };
      }
      const result = store.toggleBookmark(
        url,
        text(payload && payload.title) || (tab ? tab.title : ''),
        text(payload && payload.favicon) || (tab ? tab.favicon : '')
      );
      if (tab) sendTabState(entry, tab);
      if (entry.panel && entry.panel.kind === 'bookmarks') refreshPanel(entry);
      return { bookmarked: result.bookmarked, list: store.listBookmarks('') };
    }) || { bookmarked: false, list: store.listBookmarks('') };
  });

  ipcMain.handle('browser:bookmarks:remove', function(event, id) {
    const removed = store.removeBookmark(id);
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (tab) sendTabState(entry, tab);
      if (entry.panel && entry.panel.kind === 'bookmarks') refreshPanel(entry);
    });
    return { removed: removed, list: store.listBookmarks('') };
  });

  ipcMain.handle('browser:history:list', function(event, query) {
    return store.listHistory(query, 120);
  });

  ipcMain.handle('browser:history:remove', function(event, id) {
    return { removed: store.removeHistory(id) };
  });

  ipcMain.handle('browser:history:clear', function(event) {
    const cleared = store.clearHistory();
    withEntry(event, function(entry) {
      if (entry.panel && entry.panel.kind === 'history') refreshPanel(entry);
    });
    return { cleared: cleared };
  });

  ipcMain.handle('browser:prefs:get', function(event) {
    return {
      searchEngine: searchEngine().id,
      engines: SEARCH_ENGINES.map(function(engine) { return { id: engine.id, label: engineLabel(engine) }; })
    };
  });

  ipcMain.handle('browser:prefs:set', function(event, prefs) {
    if (prefs && SEARCH_ENGINES.some(function(engine) { return engine.id === prefs.searchEngine; })) {
      store.setState('searchEngine', prefs.searchEngine);
    }
    return { searchEngine: searchEngine().id };
  });

  ipcMain.handle('browser:downloads:list', function() {
    return downloadPayload();
  });

  ipcMain.handle('browser:downloads:action', function(event, payload) {
    const id = payload && payload.id;
    const op = payload && payload.op;
    handleDownloadAction(id, op);
    return downloadPayload();
  });
}

function openLink(rawUrl) {
  const url = normalizeUrl(rawUrl);
  if (!url) return false;

  if (getLinkTarget() === 'internal') {
    openMiniBrowser(url);
    return true;
  }

  if (openInSelectedTarget(url)) return true;

  // Браузер мог быть удалён — открываем во встроенном мини-браузере.
  openMiniBrowser(url);
  return true;
}

function closeAll() {
  for (const entry of Array.from(entries.values())) {
    try {
      if (!entry.win.isDestroyed()) entry.win.close();
    } catch (e) {}
  }
  entries.clear();

  downloads.forEach(function(entry) {
    try {
      if (!entry.data.done) entry.item.cancel();
    } catch (e) {}
  });
  downloads.clear();
}

module.exports = {
  register,
  openLink,
  openMiniBrowser,
  closeAll,
  normalizeUrl
};
