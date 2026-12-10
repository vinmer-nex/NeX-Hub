const {
  BrowserWindow, WebContentsView, ipcMain, shell, clipboard, session, screen, app, net
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL, fileURLToPath } = require('url');
const browsers = require('./lib/browsers');
const store = require('./browser-store');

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
  { id: 'yandex', label: 'Яндекс', url: 'https://yandex.ru/search/?text=' },
  { id: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search?q=' }
];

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
  return 'системном браузере';
}

function safeOrigin(url) {
  try {
    const parsed = new URL(url);
    // У app:// собственный протокол: URL.origin для него всегда "null",
    // поэтому origin собираем вручную — иначе разрешения теряют адрес.
    if (parsed.protocol === 'app:') return parsed.protocol + '//' + parsed.host;
    return parsed.origin;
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

/* ============================== Масштаб ============================== */

const ZOOM_MIN = -3;
const ZOOM_MAX = 5;
const ZOOM_STEP = 0.5;
const ZOOM_STORAGE_LIMIT = 200;

function readZoomLevels() {
  const value = store.getState('zoomLevels');
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function savedZoomLevel(url) {
  if (!/^https?:/i.test(String(url || ''))) return 0;
  const origin = safeOrigin(url);
  if (!origin) return 0;
  const value = Number(readZoomLevels()[origin]);
  if (!Number.isFinite(value)) return 0;
  return clamp(value, ZOOM_MIN, ZOOM_MAX);
}

function saveZoomLevel(url, level) {
  if (!/^https?:/i.test(String(url || ''))) return;
  const origin = safeOrigin(url);
  if (!origin) return;

  const map = readZoomLevels();
  map[origin] = clamp(Math.round(level * 2) / 2, ZOOM_MIN, ZOOM_MAX);

  const keys = Object.keys(map);
  if (keys.length > ZOOM_STORAGE_LIMIT) {
    keys.slice(0, keys.length - ZOOM_STORAGE_LIMIT).forEach(function(key) {
      delete map[key];
    });
  }
  store.setState('zoomLevels', map);
}

function tabZoomLevel(tab) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return 0;
  try {
    const value = Number(tab.view.webContents.getZoomLevel());
    return Number.isFinite(value) ? value : 0;
  } catch (e) {
    return 0;
  }
}

function applyZoomLevel(tab, level) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  try { tab.view.webContents.setZoomLevel(level); } catch (e) {}
}

// Применяем запомненный для сайта масштаб после перехода: Chromium хранит
// свой уровень на host, но наша запись — источник истины между запусками.
function syncTabZoom(tab) {
  if (!tab) return;
  applyZoomLevel(tab, savedZoomLevel(tab.url));
}

function changeZoom(entry, tab, op) {
  if (!tab) return;
  // На служебных страницах (новая вкладка, ошибки) масштабировать нечего.
  if (!/^https?:/i.test(tab.url || '')) return;

  let level = tabZoomLevel(tab);
  if (op === 'reset') level = 0;
  else if (op === 'in') level = clamp(level + ZOOM_STEP, ZOOM_MIN, ZOOM_MAX);
  else if (op === 'out') level = clamp(level - ZOOM_STEP, ZOOM_MIN, ZOOM_MAX);
  else return;

  level = Math.round(level * 2) / 2;
  applyZoomLevel(tab, level);
  saveZoomLevel(tab.url, level);
  sendTabState(entry, tab);
}

/* ============================ Разрешения ============================= */

// Человеческие подписи для панели запроса разрешений.
const PERMISSION_LABELS = {
  media: 'Камера и микрофон',
  geolocation: 'Геолокация',
  notifications: 'Уведомления',
  midiSysex: 'MIDI-устройства',
  'clipboard-read': 'Чтение буфера обмена',
  pointerLock: 'Захват указателя мыши',
  'display-capture': 'Запись экрана',
  fullscreen: 'Полноэкранный режим',
  'clipboard-sanitized-write': 'Запись в буфер обмена'
};

// Без вопросов: это не раскрывает личные данные и нужно обычным сайтам.
const AUTO_ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
// Спрашиваем у пользователя и запоминаем решение для сайта.
const PROMPTED_PERMISSIONS = new Set(['media', 'geolocation', 'notifications', 'midiSysex', 'clipboard-read']);
const PERMISSION_STORAGE_LIMIT = 200;

let permissionsRegistered = false;
let permissionCache = null;

function isAppUrl(url) {
  return /^app:\/\//i.test(String(url || ''));
}

function readPermissionMap() {
  if (permissionCache) return permissionCache;
  const value = store.getState('permissionDecisions');
  permissionCache = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return permissionCache;
}

function writePermissionMap(map) {
  permissionCache = map;
  store.setState('permissionDecisions', map);
}

function permissionDecision(origin, permission) {
  if (!origin || !permission) return '';
  const row = readPermissionMap()[origin];
  return row && row[permission] ? row[permission] : '';
}

function setPermissionDecision(origin, permission, decision) {
  if (!origin || !permission) return;
  const map = Object.assign({}, readPermissionMap());
  const previous = map[origin] && typeof map[origin] === 'object' ? map[origin] : {};
  map[origin] = Object.assign({}, previous);
  map[origin][permission] = decision;

  const keys = Object.keys(map);
  if (keys.length > PERMISSION_STORAGE_LIMIT) {
    keys.slice(0, keys.length - PERMISSION_STORAGE_LIMIT).forEach(function(key) {
      delete map[key];
    });
  }
  writePermissionMap(map);
}

function clearOriginPermissions(origin) {
  if (!origin) return;
  const map = Object.assign({}, readPermissionMap());
  if (!map[origin]) return;
  delete map[origin];
  writePermissionMap(map);
}

function permissionLabel(permission, details) {
  if (permission === 'media') {
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    const audio = types.indexOf('audio') !== -1;
    const video = types.indexOf('video') !== -1;
    if (audio && video) return 'Камера и микрофон';
    if (video) return 'Камера';
    if (audio) return 'Микрофон';
    return 'Камера и микрофон';
  }
  return PERMISSION_LABELS[permission] || permission;
}

function findTabByContents(contentsId) {
  for (const entry of entries.values()) {
    for (const tab of entry.tabs) {
      try {
        if (tab.view && !tab.view.webContents.isDestroyed() && tab.view.webContents.id === contentsId) {
          return { entry: entry, tab: tab };
        }
      } catch (e) {}
    }
  }
  return null;
}

function updatePermissionState(entry) {
  if (!entry) return;
  const tab = getActiveTab(entry);
  if (tab) sendTabState(entry, tab);
}

// Запрос попадёт в очередь: одновременно показываем одну панель, остальные
// ждут. Повторный запрос того же сайта на то же разрешение не плодит панели.
function requestPermission(entry, tab, origin, permission, callback, details) {
  if (!origin) {
    callback(false);
    return;
  }

  const known = permissionDecision(origin, permission);
  if (known === 'allow') { callback(true); return; }
  if (known === 'deny') { callback(false); return; }

  const key = origin + '\n' + permission;
  const queue = entry.permissionQueue || (entry.permissionQueue = []);
  const current = entry.permissionCurrent;

  if (current && current.key === key) {
    current.callbacks.push(callback);
    return;
  }
  for (let i = 0; i < queue.length; i += 1) {
    if (queue[i].key === key) {
      queue[i].callbacks.push(callback);
      return;
    }
  }

  queue.push({
    key: key,
    origin: origin,
    permission: permission,
    label: permissionLabel(permission, details),
    mediaTypes: details && Array.isArray(details.mediaTypes) ? details.mediaTypes.slice() : [],
    callbacks: [callback]
  });

  if (!current) nextPermissionPrompt(entry);
}

function nextPermissionPrompt(entry) {
  if (!entry || entry.win.isDestroyed()) return;
  if (entry.permissionCurrent) return;

  const queue = entry.permissionQueue || [];
  if (!queue.length) {
    updatePermissionState(entry);
    return;
  }

  const request = queue.shift();
  entry.permissionCurrent = request;
  showPermissionPanel(entry, request);
}

function showPermissionPanel(entry, request) {
  if (!entry || entry.win.isDestroyed()) return;

  let size = [1200, 800];
  try { size = entry.win.getContentSize(); } catch (e) {}

  const width = Math.min(400, Math.max(300, size[0] - 24));
  const top = clamp(entry.chromeHeight || DEFAULT_CHROME_HEIGHT, MIN_CHROME_HEIGHT, size[1]);

  // anchor с нулевой высотой: панель встанет сразу под панелью инструментов.
  showPanel(entry, 'permissions', '', {
    x: Math.max(8, Math.round((size[0] - width) / 2)),
    y: Math.max(0, top - 20),
    w: width,
    h: 20
  }, {
    kind: 'permissions',
    mode: 'request',
    origin: request.origin,
    permission: request.permission,
    label: request.label,
    mediaTypes: request.mediaTypes
  });
}

function finishPermissionRequest(entry, allow, remember) {
  if (!entry) return;
  const request = entry.permissionCurrent;
  if (!request) return;

  entry.permissionCurrent = null;
  if (remember) setPermissionDecision(request.origin, request.permission, allow ? 'allow' : 'deny');

  request.callbacks.forEach(function(callback) {
    try { callback(!!allow); } catch (e) {}
  });

  hidePanel(entry);
  updatePermissionState(entry);

  setTimeout(function() {
    if (!entry.win.isDestroyed()) nextPermissionPrompt(entry);
  }, 0);
}

// Закрытие панели без ответа считается запретом: сайт не должен получать
// доступ к камере/микрофону только потому, что пользователь нажал Esc.
function denyPendingPermission(entry) {
  const request = entry.permissionCurrent;
  if (!request) return;
  entry.permissionCurrent = null;

  request.callbacks.forEach(function(callback) {
    try { callback(false); } catch (e) {}
  });
  updatePermissionState(entry);

  setTimeout(function() {
    if (!entry.win.isDestroyed()) nextPermissionPrompt(entry);
  }, 0);
}

function registerPermissions() {
  if (permissionsRegistered) return;
  permissionsRegistered = true;

  const ses = session.defaultSession;

  ses.setPermissionRequestHandler(function(contents, permission, callback, details) {
    let requester = (details && details.requestingUrl) || '';
    if (!requester && contents && !contents.isDestroyed()) {
      try { requester = contents.getURL(); } catch (e) {}
    }
    const origin = safeOrigin(requester);

    // Внутренние страницы приложения: только безопасный минимум, чтобы не
    // сломать копирование кода в заметках и скриптах.
    if (isAppUrl(requester)) {
      callback(AUTO_ALLOWED_PERMISSIONS.has(permission));
      return;
    }

    if (!/^https?:/i.test(requester) || !origin) {
      callback(false);
      return;
    }

    if (AUTO_ALLOWED_PERMISSIONS.has(permission)) {
      callback(true);
      return;
    }

    // Незнакомые и опасные разрешения молча не выдаём.
    if (!PROMPTED_PERMISSIONS.has(permission)) {
      callback(permissionDecision(origin, permission) === 'allow');
      return;
    }

    let found = null;
    if (contents && !contents.isDestroyed()) {
      try { found = findTabByContents(contents.id); } catch (e) {}
    }
    if (!found) {
      callback(false);
      return;
    }

    requestPermission(found.entry, found.tab, origin, permission, callback, details);
  });

  ses.setPermissionCheckHandler(function(contents, permission, requestingOrigin) {
    let origin = '';
    try { origin = safeOrigin(requestingOrigin || (contents && !contents.isDestroyed() ? contents.getURL() : '')); } catch (e) {}
    if (!origin) return false;
    // Внутренним страницам разрешаем только безопасный минимум (например,
    // запись в буфер обмена), иначе копирование в заметках перестанет работать.
    if (isAppUrl(origin)) return AUTO_ALLOWED_PERMISSIONS.has(permission);
    if (AUTO_ALLOWED_PERMISSIONS.has(permission)) return true;
    return permissionDecision(origin, permission) === 'allow';
  });
}

/* ======================= Доверие сертификатам ======================== */

function loadTrustedCerts() {
  const list = store.getState('trustedCertOrigins');
  if (!Array.isArray(list)) return;
  list.forEach(function(origin) {
    const value = text(origin);
    if (value) trustedCertOrigins.add(value);
  });
}

function saveTrustedCerts() {
  store.setState('trustedCertOrigins', Array.from(trustedCertOrigins).slice(-200));
}

/* =========================== Поиск на странице ======================= */

function openFindBar(entry) {
  if (!entry || entry.win.isDestroyed()) return;
  // Пока висит запрос доступа, поиск не должен перехватывать клавиатуру.
  if (entry.permissionCurrent) return;
  if (entry.panel) hidePanel(entry);
  try { entry.win.focus(); } catch (e) {}
  try { entry.win.webContents.focus(); } catch (e) {}
  send(entry, 'browser:command', { type: 'openFind' });
}

function stopFindInTab(tab) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  try { tab.view.webContents.stopFindInPage('clearSelection'); } catch (e) {}
}

function findInTab(entry, tab, query, options) {
  if (!entry || !tab || !tab.view || tab.view.webContents.isDestroyed()) return;

  const q = String(query == null ? '' : query);
  if (!q) {
    stopFindInTab(tab);
    entry.findTabId = null;
    return;
  }

  entry.findTabId = tab.id;
  const opts = {
    findNext: !!(options && options.findNext),
    forward: !(options && options.forward === false),
    matchCase: !!(options && options.matchCase)
  };

  try {
    tab.view.webContents.findInPage(q, opts);
  } catch (e) {}
}

function closeFindBar(entry) {
  if (!entry) return;
  const tab = entry.tabs.find(function(item) { return item.id === entry.findTabId; });
  if (tab) stopFindInTab(tab);
  entry.findTabId = null;
  send(entry, 'browser:find:closed');
}

/* ============================== Звук ================================= */

function updateTabAudio(entry, tab) {
  if (!entry || !tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  let audible = false;
  try { audible = tab.view.webContents.isCurrentlyAudible(); } catch (e) {}
  if (!!tab.audible === audible) return;
  tab.audible = audible;
  sendTabs(entry);
}

function setTabMuted(entry, tab, muted) {
  if (!entry || !tab) return;
  tab.muted = !!muted;
  try { tab.view.webContents.setAudioMuted(tab.muted); } catch (e) {}
  sendTabs(entry);
  if (entry.activeId === tab.id) sendTabState(entry, tab);
}

/* ====================== Закрытые вкладки (Ctrl+Shift+T) ============== */

const CLOSED_TABS_LIMIT = 20;

function rememberClosedTab(entry, tab) {
  if (!entry || !tab) return;
  let url = '';
  if (/^https?:\/\//i.test(tab.url || '')) url = tab.url;
  else if (/^https?:\/\//i.test(tab.pendingUrl || '')) url = tab.pendingUrl;
  if (!url) return;

  entry.closedTabs = entry.closedTabs || [];
  entry.closedTabs.push({ url: url, title: tab.title || '' });
  if (entry.closedTabs.length > CLOSED_TABS_LIMIT) entry.closedTabs.shift();
}

function reopenClosedTab(entry) {
  const stack = entry && entry.closedTabs ? entry.closedTabs : [];
  if (!stack.length) {
    notice(entry, 'Нет закрытых вкладок');
    return;
  }
  if (entry.tabs.length >= MAX_TABS) {
    notice(entry, 'Достигнут лимит вкладок');
    return;
  }

  // Восстанавливаем адрес как есть: normalizeUrl пересобрал бы поиск.
  const item = stack.pop();
  const tab = createTab(entry, null, { activate: true });
  if (!tab) return;
  tab.error = null;
  tab.certError = null;
  tab.crashed = false;
  tab.pendingUrl = item.url;
  try { tab.view.webContents.loadURL(item.url); } catch (e) {}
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

  const map = {
    '-105': { title: 'Не удалось найти сайт', message: 'Проверьте адрес и подключение к сети.' },
    '-106': { title: 'Нет подключения к интернету', message: 'Проверьте сеть и повторите попытку.' },
    '-102': { title: 'Соединение отклонено', message: 'Сервер по этому адресу не принимает подключения. Возможно, локальный сервер не запущен.' },
    '-118': { title: 'Сервер не отвечает', message: 'Превышено время ожидания ответа.' },
    '-101': { title: 'Соединение сброшено', message: 'Сервер разорвал соединение.' },
    '-109': { title: 'Адрес недоступен', message: 'Компьютер или сервер по этому адресу недоступен.' },
    '-107': { title: 'Ошибка защищённого соединения', message: 'Не удалось установить HTTPS-соединение с сервером.' },
    '-310': { title: 'Слишком много перенаправлений', message: 'Сайт перенаправляет запрос по кругу.' },
    '-6': { title: 'Файл не найден', message: 'Проверьте путь к локальному файлу.' },
    '-2': { title: 'Не удалось загрузить страницу', message: 'Сайт вернул ошибку или соединение было прервано.' },
    '-20': { title: 'Запрос заблокирован', message: 'Загрузка была заблокирована браузером.' }
  };

  if (/ERR_CERT/i.test(detail)) {
    return { title: 'Сертификат сайта недействителен', message: 'Соединение с этим сайтом не защищено. Не вводите здесь пароли и данные карт.', detail: detail };
  }

  const found = map[String(code)];
  if (found) return { title: found.title, message: found.message, detail: detail };
  return {
    title: 'Не удалось загрузить страницу',
    message: 'Проверьте адрес и подключение к сети, затем повторите попытку.',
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
    title: tab.title || 'Новая вкладка',
    url: tab.url || '',
    favicon: tab.favicon || '',
    loading: !!tab.loading,
    crashed: !!tab.crashed,
    audible: !!(tab.audible && !tab.muted),
    muted: !!tab.muted,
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

  const title = active && active.title ? active.title + ' — NeX Browser' : 'NeX Browser';
  try {
    entry.win.setTitle(title);
  } catch (e) {}

  scheduleSessionSave(entry);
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

  const origin = safeOrigin(url);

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
    zoomPercent: Math.round(Math.pow(1.2, tabZoomLevel(tab)) * 100),
    mediaGranted: !!(origin && permissionDecision(origin, 'media') === 'allow'),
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

  // Поиск привязан к вкладке: при переключении закрываем строку поиска,
  // иначе подсветка останется на прошлой странице.
  if (entry.findTabId && entry.findTabId !== tab.id) closeFindBar(entry);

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
    notice(entry, 'Достигнут лимит вкладок');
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
    audible: false,
    muted: false,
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
  rememberClosedTab(entry, tab);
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
  removed.forEach(function(tab) {
    rememberClosedTab(entry, tab);
    disposeTab(entry, tab);
  });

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

function notice(entry, message) {
  send(entry, 'browser:notice', { text: String(message || '') });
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
    notice(entry, 'Эту страницу нельзя добавить в закладки');
    return;
  }
  const result = store.toggleBookmark(url, tab.title, tab.favicon);
  if (result.changed) {
    notice(entry, result.bookmarked ? 'Добавлено в закладки' : 'Удалено из закладок');
  }
  sendTabState(entry, tab);
  if (entry.panel && entry.panel.kind === 'bookmarks') refreshPanel(entry);
}

/* ============================ События вкладки ========================= */

function wireTab(entry, tab) {
  const contents = tab.view.webContents;

  contents.on('audio-state-changed', function() {
    updateTabAudio(entry, tab);
  });
  contents.on('media-started-playing', function() {
    updateTabAudio(entry, tab);
  });
  contents.on('media-paused', function() {
    updateTabAudio(entry, tab);
  });

  contents.on('found-in-page', function(event, result) {
    if (!result) return;
    send(entry, 'browser:find:result', {
      tabId: tab.id,
      matches: Number(result.matches) || 0,
      activeMatchOrdinal: Number(result.activeMatchOrdinal) || 0,
      finalUpdate: !!result.finalUpdate
    });
  });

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

    // У сайта может быть сохранённый масштаб, а поиск по прошлой странице
    // больше не актуален.
    syncTabZoom(tab);
    if (entry.findTabId === tab.id) {
      entry.findTabId = null;
      send(entry, 'browser:find:closed');
    }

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

  // Ctrl + колесо мыши. Chromium сообщает о намерении изменить масштаб,
  // а применяем его сами, чтобы уровень запоминался для сайта. Небольшой
  // троттлинг гасит серию событий от одного прокрута колеса.
  contents.on('zoom-changed', function(event, direction) {
    const now = Date.now();
    if (now - (tab.zoomWheelAt || 0) < 80) return;
    tab.zoomWheelAt = now;
    changeZoom(entry, tab, direction === 'in' ? 'in' : 'out');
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

  if (input.key === 'Escape') {
    if (entry.panel) {
      event.preventDefault();
      hidePanel(entry);
      return;
    }
    // Esc закрывает строку поиска, но не отменяет обработку страницей.
    if (entry.findTabId) closeFindBar(entry);
  }

  const mod = input.control || input.meta;
  // input.code не зависит от раскладки — Ctrl+L/Ctrl+T работают и в русской.
  const code = input.code || '';

  // Ctrl+Shift+T проверяем раньше Ctrl+T: иначе откроется пустая вкладка.
  if (mod && input.shift && code === 'KeyT') {
    event.preventDefault();
    reopenClosedTab(entry);
    return;
  }

  if (mod && code === 'KeyF') {
    event.preventDefault();
    openFindBar(entry);
    return;
  }

  if (mod && (code === 'Equal' || code === 'NumpadAdd')) {
    event.preventDefault();
    changeZoom(entry, tab, 'in');
    return;
  }

  if (mod && (code === 'Minus' || code === 'NumpadSubtract')) {
    event.preventDefault();
    changeZoom(entry, tab, 'out');
    return;
  }

  if (mod && (code === 'Digit0' || code === 'Numpad0')) {
    event.preventDefault();
    changeZoom(entry, tab, 'reset');
    return;
  }

  if (mod && code === 'KeyM') {
    event.preventDefault();
    setTabMuted(entry, tab, !tab.muted);
    return;
  }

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
    add('Открыть ссылку в новой вкладке', {}, function() { openInNewTab(params.linkURL); });
    add('Открыть ссылку в ' + targetLabel, {}, function() { openInSelectedTarget(params.linkURL); });
    add('Копировать адрес ссылки', {}, function() { copy(params.linkURL); });
    if (params.linkText) {
      add('Копировать текст ссылки', {}, function() { copy(params.linkText); });
    }
    sep();
  }

  if (params.mediaType === 'image' && params.srcURL) {
    add('Открыть изображение в новой вкладке', {}, function() { openInNewTab(params.srcURL); });
    add('Скачать изображение', {}, function() {
      try { contents.downloadURL(params.srcURL); } catch (e) {}
    });
    add('Копировать изображение', {}, function() {
      try { contents.copyImageAt(params.x, params.y); } catch (e) {}
    });
    sep();
  }

  if (params.isEditable) {
    add('Отменить', { hint: 'Ctrl+Z', enabled: editFlags.canUndo !== false }, function() {
      try { contents.undo(); } catch (e) {}
    });
    add('Повторить', { hint: 'Ctrl+Shift+Z', enabled: editFlags.canRedo !== false }, function() {
      try { contents.redo(); } catch (e) {}
    });
    sep();
    add('Вырезать', { hint: 'Ctrl+X', enabled: editFlags.canCut !== false }, function() {
      try { contents.cut(); } catch (e) {}
    });
    add('Копировать', { hint: 'Ctrl+C', enabled: editFlags.canCopy !== false }, function() {
      try { contents.copy(); } catch (e) {}
    });
    add('Вставить', { hint: 'Ctrl+V', enabled: editFlags.canPaste !== false }, function() {
      try { contents.paste(); } catch (e) {}
    });
    add('Выделить всё', { hint: 'Ctrl+A' }, function() {
      try { contents.selectAll(); } catch (e) {}
    });
    sep();
  } else if (params.selectionText) {
    add('Копировать', { hint: 'Ctrl+C' }, function() { copy(params.selectionText); });
    add('Искать «' + params.selectionText.slice(0, 28) + (params.selectionText.length > 28 ? '…' : '') + '»', {}, function() {
      openInNewTab(buildSearchUrl(params.selectionText));
    });
    sep();
  }

  add('Назад', { hint: 'Alt+←', enabled: canGoBack(contents) }, function() { goBack(contents); });
  add('Вперёд', { hint: 'Alt+→', enabled: canGoForward(contents) }, function() { goForward(contents); });
  add('Перезагрузить', { hint: 'Ctrl+R' }, function() { reloadTab(entry, tab); });
  sep();
  add('Копировать адрес страницы', { enabled: !!tab.url }, function() { copy(tab.url); });
  add('Открыть страницу в ' + targetLabel, { enabled: !!tab.url }, function() { openInSelectedTarget(tab.url); });
  sep();
  add('Инспектировать элемент', { hint: 'F12' }, function() {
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
        return { id: engine.id, label: engine.label };
      }),
      searchEngine: searchEngine().id,
      bookmarks: store.bookmarkCount(),
      history: store.historyCount(),
      downloads: Array.from(downloads.values()).filter(function(item) { return !item.data.done; }).length,
      trustedCerts: trustedCertOrigins.size,
      currentUrl: tab ? tab.url : '',
      siteOrigin: tab && /^https?:/i.test(tab.url || '') ? safeOrigin(tab.url) : '',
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

  if (kind === 'permissions') {
    // Управление доступами открывается кликом по индикатору камеры/микрофона
    // или из меню. Показываем только решения текущего сайта.
    const tab = getActiveTab(entry);
    const origin = tab ? safeOrigin(tab.url) : '';
    if (!origin || !/^https?:/i.test(tab.url || '')) return null;
    const saved = readPermissionMap()[origin];
    return {
      kind: 'permissions',
      mode: 'manage',
      origin: origin,
      decisions: saved && typeof saved === 'object' ? Object.assign({}, saved) : {},
      labels: PERMISSION_LABELS
    };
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
    push({
      kind: 'search',
      title: raw,
      subtitle: 'Поиск в ' + engine.label,
      url: engine.url + encodeURIComponent(raw)
    });

    const direct = directAddress(raw);
    if (direct) {
      push({
        kind: 'url',
        title: 'Перейти на сайт',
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
        subtitle: 'Поиск в ' + engine.label,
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

  // Запрос разрешения важнее меню: если поверх него открывают другую панель,
  // сначала закрываем запрос отказом (молчаливого согласия быть не должно).
  if (entry.permissionCurrent && kind !== 'permissions') {
    denyPendingPermission(entry);
  }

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

  // Запрос разрешения, закрытый без ответа (Esc, клик мимо, потеря фокуса),
  // отклоняем: молчаливого согласия на камеру/микрофон быть не должно.
  const deniedPermission = !!(wasOpen && entry.panel && entry.panel.kind === 'permissions' &&
    entry.permissionCurrent);

  entry.panel = null;
  entry.contextActions = null;
  entry.panelToken = (entry.panelToken || 0) + 1;
  try {
    entry.panelView.setVisible(false);
  } catch (e) {}
  if (wasOpen) send(entry, 'browser:panel:closed');

  if (deniedPermission) denyPendingPermission(entry);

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

    case 'permission-answer':
      finishPermissionRequest(entry, !!action.allow, action.remember !== false);
      return;

    case 'permission-forget': {
      const origin = text(action.origin);
      if (origin) clearOriginPermissions(origin);
      const tab = activeTabOf(entry);
      if (tab && safeOrigin(tab.url) === origin) reloadTab(entry, tab);
      hidePanel(entry);
      notice(entry, 'Доступ для сайта закрыт');
      return;
    }

    case 'certs-reset':
      trustedCertOrigins.clear();
      saveTrustedCerts();
      notice(entry, 'Доверие к сертификатам сброшено');
      refreshPanel(entry);
      if (active) sendTabState(entry, active);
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

    case 'site-permissions':
      if (active && /^https?:/i.test(active.url || '')) {
        showPanel(entry, 'permissions', '', panelAnchor(entry));
      }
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
      notice(entry, 'История очищена');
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
        notice(entry, 'Адрес скопирован');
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

  add('Новая вкладка', { hint: 'Ctrl+T' }, function() {
    createTab(entry, null, { activate: true });
    focusAddress(entry);
  });

  add('Восстановить закрытую вкладку', {
    hint: 'Ctrl+Shift+T',
    enabled: !!(entry.closedTabs && entry.closedTabs.length)
  }, function() {
    reopenClosedTab(entry);
  });

  add('Перезагрузить', { hint: 'Ctrl+R' }, function() {
    if (hasTabError(tab)) retryTab(entry, tab);
    else reloadTab(entry, tab);
  });

  add(tab.muted ? 'Включить звук вкладки' : 'Выключить звук вкладки', {
    hint: 'Ctrl+M',
    enabled: !!tab.url
  }, function() {
    setTabMuted(entry, tab, !tab.muted);
  });

  add('Дублировать вкладку', {}, function() { duplicateTab(entry, tab.id); });
  sep();

  add('Копировать адрес страницы', { enabled: !!tab.url }, function() {
    try { clipboard.writeText(tab.url); } catch (e) {}
    notice(entry, 'Адрес скопирован');
  });

  add('Открыть в ' + targetLabel, { enabled: openable }, function() {
    openInSelectedTarget(tab.url);
  });
  sep();

  add('Закрыть вкладку', { hint: 'Ctrl+W', danger: true }, function() {
    closeTab(entry, tab.id);
  });

  add('Закрыть другие вкладки', { enabled: entry.tabs.length > 1 }, function() {
    const ids = entry.tabs
      .filter(function(item) { return item.id !== tab.id; })
      .map(function(item) { return item.id; });
    closeTabSet(entry, ids, tab.id);
  });

  add('Закрыть вкладки справа', {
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
      notice(entry, 'Загрузка: ' + data.filename);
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
          notice(entry, 'Загружено: ' + data.filename);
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
    title: 'NeX Browser',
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
    closedTabs: [],
    findTabId: null,
    permissionQueue: [],
    permissionCurrent: null,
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

    if (mod && input.shift && code === 'KeyT') {
      event.preventDefault();
      reopenClosedTab(entry);
      return;
    }

    if (mod && code === 'KeyF') {
      event.preventDefault();
      openFindBar(entry);
      return;
    }

    if (mod && (code === 'Equal' || code === 'NumpadAdd')) {
      event.preventDefault();
      changeZoom(entry, tab, 'in');
      return;
    }

    if (mod && (code === 'Minus' || code === 'NumpadSubtract')) {
      event.preventDefault();
      changeZoom(entry, tab, 'out');
      return;
    }

    if (mod && (code === 'Digit0' || code === 'Numpad0')) {
      event.preventDefault();
      changeZoom(entry, tab, 'reset');
      return;
    }

    if (mod && code === 'KeyM') {
      event.preventDefault();
      setTabMuted(entry, tab, !tab.muted);
      return;
    }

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

  registerDownloads();

  loadTrustedCerts();
  registerPermissions();

  ipcMain.on('browser:navigate', function(event, input) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (!tab) return;
      if (!navigateTab(entry, tab, input)) {
        notice(entry, 'Не удалось распознать адрес');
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
      saveTrustedCerts();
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
      notice(entry, 'Адрес скопирован');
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

  ipcMain.on('browser:reopenTab', function(event) {
    withEntry(event, function(entry) {
      reopenClosedTab(entry);
    });
  });

  ipcMain.on('browser:tab:setMuted', function(event, tabId, muted) {
    withEntry(event, function(entry) {
      const tab = tabId
        ? entry.tabs.find(function(item) { return item.id === tabId; })
        : activeTabOf(entry);
      if (tab) setTabMuted(entry, tab, !!muted);
    });
  });

  ipcMain.on('browser:zoom', function(event, op) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (tab) changeZoom(entry, tab, String(op || ''));
    });
  });

  ipcMain.on('browser:find', function(event, query, options) {
    withEntry(event, function(entry) {
      const tab = activeTabOf(entry);
      if (tab) findInTab(entry, tab, query, options);
    });
  });

  ipcMain.on('browser:find:stop', function(event) {
    withEntry(event, function(entry) {
      if (entry.findTabId) closeFindBar(entry);
      else send(entry, 'browser:find:closed');
      const tab = activeTabOf(entry);
      try {
        if (tab && !hasTabError(tab)) tab.view.webContents.focus();
      } catch (e) {}
    });
  });

  ipcMain.handle('browser:newtab:data', function() {
    return {
      top: store.topSites(8),
      bookmarks: store.listBookmarks('').slice(0, 6),
      engine: searchEngine().label
    };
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
        return { bookmarked: false, list: store.listBookmarks(''), error: 'Эту страницу нельзя добавить в закладки' };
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
      engines: SEARCH_ENGINES.map(function(engine) { return { id: engine.id, label: engine.label }; })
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
