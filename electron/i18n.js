// Main-process language runtime.
//
// The language mode (`ru | en`) is an application-wide setting stored
// in `app_settings`. The main process is the single source of truth: it loads
// the catalogs from `client/locales`, keeps a synchronous translator for the
// main process itself and notifies every renderer when the locale changes.
//
// Translation rules live in the shared, DOM-free i18n core (stage 1); this file
// is only the Node/Electron adapter plus persistence and IPC.

const { app, ipcMain, webContents } = require('electron');
const fs = require('fs/promises');
const path = require('path');
const { pathToFileURL } = require('url');

const settings = require('./app-settings');
const {
  LANGUAGE_MODES,
  DEFAULT_LANGUAGE_MODE,
  FALLBACK_LOCALE,
  isLanguageMode,
  normalizeLanguageMode,
  initialLanguageFor
} = require('./i18n-locale');

const SETTING_KEY = 'language';
const STATE_CHANNEL = 'nexhub:lang:state';
const SET_CHANNEL = 'nexhub:lang:set-mode';
const CHANGED_CHANNEL = 'nexhub:lang:changed';

let initPromise = null;
let corePromise = null;
let localesDir = null;
let manifest = null;
let mode = DEFAULT_LANGUAGE_MODE;
let i18n = null;
let lastError = null;

// Language switches are serialized: a rapid second switch must not load and
// apply catalogs out of order.
let queue = Promise.resolve();
const listeners = new Set();

function resolveLocalesDir() {
  return path.join(app.getAppPath(), 'client', 'locales');
}

function loadCore() {
  if (!corePromise) {
    const base = app.getAppPath();
    corePromise = (async () => {
      const [nodeAdapter, catalog] = await Promise.all([
        import(pathToFileURL(path.join(base, 'client', 'js', 'i18n', 'node.mjs')).href),
        import(pathToFileURL(path.join(base, 'client', 'js', 'i18n', 'catalog.mjs')).href)
      ]);
      return { nodeAdapter, catalog };
    })().catch((error) => {
      corePromise = null;
      throw error;
    });
  }
  return corePromise;
}

async function readManifest(core) {
  const file = path.join(localesDir, 'manifest.json');
  const text = await fs.readFile(file, 'utf8');
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  return core.catalog.normalizeManifest(raw, file);
}

function translatorMode() {
  return app.isPackaged ? 'production' : 'development';
}

function missingHandler(info) {
  if (translatorMode() !== 'production' && typeof console !== 'undefined' && console.warn) {
    console.warn('[i18n:main] Missing key:', info && info.key);
  }
  // Returning the key keeps a missing message visible without throwing.
  return info && info.key ? String(info.key) : '';
}

function errorHandler(info) {
  if (typeof console !== 'undefined' && console.error) {
    console.error('[i18n:main] Message error:', info && info.type, info && info.key, info && info.error);
  }
  return info && info.key ? String(info.key) : '';
}

async function loadTranslator(locale) {
  const core = await loadCore();
  return core.nodeAdapter.loadI18nFromDisk({
    localesDir,
    locale: locale || FALLBACK_LOCALE,
    mode: translatorMode(),
    onMissing: missingHandler,
    onError: errorHandler
  });
}

function localeEntries() {
  if (!manifest || !Array.isArray(manifest.locales)) return [];
  return manifest.locales.map((item) => ({
    code: item.code,
    nativeName: item.nativeName,
    dir: item.dir || 'ltr'
  }));
}

function getState() {
  const translator = i18n;
  return {
    mode,
    locale: translator ? translator.locale : FALLBACK_LOCALE,
    dir: translator ? translator.dir : 'ltr',
    requestedLocale: mode,
    sourceLocale: translator ? translator.sourceLocale : FALLBACK_LOCALE,
    fallbackLocale: translator ? translator.fallbackLocale : FALLBACK_LOCALE,
    available: localeEntries(),
    dev: !app.isPackaged,
    error: lastError ? { code: lastError.code || 'LANG_ERROR', message: lastError.message } : null
  };
}

function notifyChange() {
  const state = getState();
  for (const listener of Array.from(listeners)) {
    try { listener(state); } catch (error) { console.error('i18n listener error:', error); }
  }

  let all = [];
  try {
    all = webContents.getAllWebContents() || [];
  } catch (error) {
    all = [];
  }
  for (const contents of all) {
    try {
      if (!contents || contents.isDestroyed()) continue;
      // Remote pages hosted in WebContentsView must not receive app events.
      const url = typeof contents.getURL === 'function' ? String(contents.getURL() || '') : '';
      if (!url.startsWith('app://nexhub/')) continue;
      contents.send(CHANGED_CHANNEL, state);
    } catch (error) {
      // A window can disappear between the check and send.
    }
  }
}

async function applyMode(nextMode, options) {
  const opts = options || {};
  const next = normalizeLanguageMode(nextMode);
  const requested = opts.requestedLocale || next;

  const translator = await loadTranslator(requested);

  // Persist only after the new catalogs are known to load; if either step
  // fails, the previous language stays active.
  if (opts.persist) settings.set(SETTING_KEY, next);

  mode = next;
  i18n = translator;
  lastError = null;
  if (opts.notify !== false) notifyChange();
  return getState();
}

function enqueue(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

async function initialize() {
  localesDir = resolveLocalesDir();
  const core = await loadCore();
  manifest = await readManifest(core);

  let rawStored;
  try {
    rawStored = settings.get(SETTING_KEY);
  } catch (error) {
    rawStored = undefined;
  }
  // Missing, legacy `system` or invalid stored values are resolved once from
  // the OS locale and persisted as an explicit `ru`/`en` choice.
  const needsMigration = !isLanguageMode(rawStored);
  let stored = rawStored;
  if (needsMigration) {
    let systemLocale = '';
    try {
      systemLocale = typeof app.getLocale === 'function' ? app.getLocale() : '';
    } catch (error) {
      systemLocale = '';
    }
    stored = initialLanguageFor(systemLocale);
  }

  try {
    await applyMode(stored, { persist: needsMigration, notify: false });
    return getState();
  } catch (error) {
    console.error('[i18n:main] Failed to load locale, falling back to', FALLBACK_LOCALE, error);
    try {
      // Safe fallback: keep the requested mode, but show the reserve language.
      await applyMode(stored, {
        persist: needsMigration,
        notify: false,
        requestedLocale: FALLBACK_LOCALE
      });
    } catch (fallbackError) {
      console.error('[i18n:main] Fallback locale failed to load:', fallbackError);
    }
    lastError = error;
    return getState();
  }
}

function changeLanguage(nextMode) {
  return enqueue(async () => {
    if (!isLanguageMode(nextMode)) {
      return {
        ok: false,
        error: { code: 'INVALID_LANGUAGE_MODE', message: 'Unknown language mode: ' + String(nextMode) },
        state: getState()
      };
    }

    const current = getState();
    // A same-mode request is a no-op only while the last change has not left
    // an error behind; otherwise retry so the user can recover after a failure.
    if (nextMode === current.mode && !lastError) return { ok: true, state: current };

    try {
      const state = await applyMode(nextMode, { persist: true });
      return { ok: true, state };
    } catch (error) {
      lastError = error;
      console.error('[i18n:main] Language change failed:', error);
      return {
        ok: false,
        error: {
          code: error && error.code ? error.code : 'LANGUAGE_CHANGE_FAILED',
          message: error && error.message ? error.message : String(error)
        },
        state: getState()
      };
    }
  });
}

function init() {
  if (initPromise) return initPromise;

  ipcMain.handle(STATE_CHANNEL, async () => {
    await initPromise;
    return getState();
  });

  ipcMain.handle(SET_CHANNEL, async (event, nextMode) => {
    await initPromise;
    return changeLanguage(nextMode);
  });

  initPromise = initialize().catch((error) => {
    // Even a broken manifest must not leave the app without a language state.
    lastError = error;
    console.error('[i18n:main] Initialization failed:', error);
    return getState();
  });

  return initPromise;
}

function whenReady() {
  return initPromise || init();
}

// Main-process consumers (tray, dialogs, updater) use the same translator.
function t(key, params) {
  if (!i18n) return String(key);
  return i18n.t(key, params);
}

function has(key) {
  return Boolean(i18n && i18n.has(key));
}

function getI18n() {
  return i18n;
}

function getFormat() {
  return i18n ? i18n.format : null;
}

function onChange(callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function getMode() {
  return mode;
}

function getLocale() {
  return i18n ? i18n.locale : FALLBACK_LOCALE;
}

module.exports = {
  LANGUAGE_MODES,
  SETTING_KEY,
  CHANGED_CHANNEL,
  init,
  whenReady,
  getState,
  getMode,
  getLocale,
  setMode: (nextMode) => changeLanguage(nextMode),
  t,
  has,
  getI18n,
  getFormat,
  onChange
};
