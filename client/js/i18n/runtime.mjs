/**
 * Renderer language runtime (stage 2).
 *
 * - Asks the main process for the current language mode/effective locale.
 * - Loads every catalog of that locale through the stage 1 browser adapter
 *   before the first paint of the working UI.
 * - Applies `lang`/`dir` on <html>.
 * - Swaps the translator without `location.reload()` and notifies screens so
 *   they can re-render while keeping their state.
 *
 * The main process stays the single source of truth: this module never picks a
 * language on its own except for the safe `ru` fallback when catalogs cannot be
 * loaded at all.
 */

import IntlMessageFormat from '../../vendor/formatjs/intl-messageformat.mjs';
import { loadBrowserI18n } from './browser.mjs';
import { createI18n } from './core.mjs';

const DEFAULT_STATE = Object.freeze({
  mode: 'ru',
  locale: 'ru',
  dir: 'ltr',
  requestedLocale: 'ru',
  sourceLocale: 'ru',
  fallbackLocale: 'ru',
  available: [],
  dev: false,
  error: null
});

const listeners = new Set();

let bridge = null;
let state = { ...DEFAULT_STATE };
let i18n = null;
let initPromise = null;
let switchQueue = Promise.resolve();

function detectBridge() {
  if (typeof window === 'undefined') return null;
  const candidates = [
    window.nexhub,
    window.nexhubQuickCapture,
    window.nexhubBrowser,
    window.nexhubPanel,
    window.nexhubPreview
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.lang && typeof candidate.lang.getState === 'function') {
      return candidate.lang;
    }
  }
  return null;
}

function normalizeError(value) {
  if (!value || typeof value !== 'object') return null;
  const code = typeof value.code === 'string' && value.code ? value.code : 'LANG_ERROR';
  const message = typeof value.message === 'string' ? value.message : '';
  return { code, message };
}

function normalizeState(next) {
  const source = next && typeof next === 'object' ? next : {};
  const available = Array.isArray(source.available)
    ? source.available
        .filter((item) => item && typeof item.code === 'string' && item.code)
        .map((item) => ({
          code: item.code,
          nativeName: typeof item.nativeName === 'string' ? item.nativeName : item.code,
          dir: item.dir === 'rtl' ? 'rtl' : 'ltr'
        }))
    : [];

  return {
    ...DEFAULT_STATE,
    ...source,
    available,
    dir: source.dir === 'rtl' ? 'rtl' : 'ltr',
    locale: typeof source.locale === 'string' && source.locale ? source.locale : DEFAULT_STATE.locale,
    mode: typeof source.mode === 'string' && source.mode ? source.mode : DEFAULT_STATE.mode,
    requestedLocale: typeof source.requestedLocale === 'string' && source.requestedLocale
      ? source.requestedLocale
      : DEFAULT_STATE.requestedLocale,
    sourceLocale: typeof source.sourceLocale === 'string' && source.sourceLocale
      ? source.sourceLocale
      : DEFAULT_STATE.sourceLocale,
    fallbackLocale: typeof source.fallbackLocale === 'string' && source.fallbackLocale
      ? source.fallbackLocale
      : DEFAULT_STATE.fallbackLocale,
    dev: Boolean(source.dev),
    error: normalizeError(source.error)
  };
}

function sameAvailable(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].code !== b[i].code ||
        a[i].nativeName !== b[i].nativeName ||
        a[i].dir !== b[i].dir) {
      return false;
    }
  }
  return true;
}

function sameError(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.code === b.code && a.message === b.message;
}

function currentSnapshotsEqual(next) {
  return state.mode === next.mode &&
    state.locale === next.locale &&
    state.dir === next.dir &&
    state.requestedLocale === next.requestedLocale &&
    state.sourceLocale === next.sourceLocale &&
    state.fallbackLocale === next.fallbackLocale &&
    state.dev === next.dev &&
    sameError(state.error, next.error) &&
    sameAvailable(state.available, next.available);
}

function onMissing(info) {
  if (state.dev && typeof console !== 'undefined' && console.warn) {
    console.warn('[i18n] Missing key:', info && info.key, 'locale:', state.locale);
  }
  return info && info.key ? String(info.key) : '';
}

function onError(info) {
  if (typeof console !== 'undefined' && console.error) {
    console.error('[i18n] Message error:', info && info.type, info && info.key, info && info.error);
  }
  return info && info.key ? String(info.key) : '';
}

async function loadTranslator(locale, dev) {
  return loadBrowserI18n({
    locale,
    baseUrl: '/locales',
    mode: dev ? 'development' : 'production',
    onMissing,
    onError
  });
}

// Minimal translator used only when catalogs cannot be fetched at all. It keeps
// the window usable (formatting falls back to Intl defaults) instead of blank.
function createFallbackI18n(locale) {
  return createI18n({
    manifest: {
      sourceLocale: 'ru',
      fallbackLocale: 'ru',
      locales: [{ code: 'ru', nativeName: 'ru', dir: 'ltr' }],
      namespaces: []
    },
    catalogs: { ru: {} },
    chain: ['ru'],
    locale: locale || 'ru',
    IntlMessageFormat,
    mode: 'production',
    onMissing: (info) => (info && info.key ? String(info.key) : ''),
    onError: (info) => (info && info.key ? String(info.key) : '')
  });
}

function applyDocumentLanguage() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  try {
    document.documentElement.lang = state.locale || 'ru';
    document.documentElement.dir = state.dir || 'ltr';
  } catch (error) {
    // A detached document is not a reason to break rendering.
  }
}

function notify() {
  const snapshot = getLanguageState();
  for (const listener of Array.from(listeners)) {
    try {
      listener(snapshot);
    } catch (error) {
      console.error('[i18n] language listener error:', error);
    }
  }
}

async function applyState(nextState, options) {
  const opts = options || {};
  const next = normalizeState(nextState);
  const same = currentSnapshotsEqual(next) && i18n;

  if (same) {
    applyDocumentLanguage();
    return;
  }

  const localeChanged = !i18n || next.locale !== state.locale;

  let nextI18n = i18n;
  if (localeChanged) {
    nextI18n = await loadTranslator(next.locale, next.dev);
  }

  state = next;
  i18n = nextI18n;
  applyDocumentLanguage();

  // The very first load happens before any screen exists, so it must not ask
  // the UI to re-render: every window renders itself after `initI18n()`.
  if (!opts.silent) notify();
}

function enqueue(task) {
  const run = switchQueue.then(task);
  switchQueue = run.catch(() => {});
  return run;
}

async function handleMainChange(nextState) {
  try {
    await enqueue(() => applyState(nextState));
  } catch (error) {
    console.error('[i18n] Failed to apply language change from main:', error);
  }
}

export function initI18n() {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    bridge = detectBridge();

    let next = { ...DEFAULT_STATE };
    if (bridge) {
      try {
        next = normalizeState(await bridge.getState());
      } catch (error) {
        console.error('[i18n] Failed to read language state:', error);
      }
    }

    try {
      await applyState(next, { silent: true });
    } catch (error) {
      console.error('[i18n] Failed to load catalogs for', next.locale, error);
      try {
        await applyState({ ...next, locale: 'ru', dir: 'ltr' }, { silent: true });
      } catch (fallbackError) {
        console.error('[i18n] Failed to load fallback catalogs:', fallbackError);
        state = normalizeState({ ...next, locale: 'ru', dir: 'ltr' });
        i18n = createFallbackI18n(state.locale);
        applyDocumentLanguage();
      }
    }

    if (bridge && typeof bridge.onChanged === 'function') {
      try {
        bridge.onChanged(handleMainChange);
      } catch (error) {
        console.error('[i18n] Failed to subscribe to language changes:', error);
      }
    }

    return api;
  })();

  return initPromise;
}

export function getI18n() {
  return i18n;
}

export function getLanguageState() {
  return {
    mode: state.mode,
    locale: state.locale,
    dir: state.dir,
    requestedLocale: state.requestedLocale,
    sourceLocale: state.sourceLocale,
    fallbackLocale: state.fallbackLocale,
    available: state.available.map((item) => ({ ...item })),
    dev: state.dev,
    error: state.error ? { ...state.error } : null
  };
}

export function t(key, params) {
  if (!i18n) return String(key);
  return i18n.t(key, params);
}

export function has(key) {
  return Boolean(i18n && i18n.has(key));
}

export function getDescription(key) {
  return i18n ? i18n.getDescription(key) : null;
}

function callFormat(name, args) {
  if (!i18n) return name === 'formatList' ? '' : '—';
  return i18n.format[name].apply(null, args);
}

export const format = {
  get locale() {
    return i18n ? i18n.format.locale : state.locale;
  },
  get collator() {
    return i18n ? i18n.format.collator : null;
  },
  get firstDayOfWeek() {
    return i18n ? i18n.format.firstDayOfWeek : 1;
  },
  get weekInfo() {
    return i18n ? i18n.format.weekInfo : null;
  },
  formatDate: (...args) => callFormat('formatDate', args),
  formatDateOnly: (...args) => callFormat('formatDateOnly', args),
  formatTime: (...args) => callFormat('formatTime', args),
  formatDateTime: (...args) => callFormat('formatDateTime', args),
  formatRelativeTime: (...args) => callFormat('formatRelativeTime', args),
  formatNumber: (...args) => callFormat('formatNumber', args),
  formatPercent: (...args) => callFormat('formatPercent', args),
  formatList: (...args) => callFormat('formatList', args),
  compare: (a, b, options) => (i18n ? i18n.format.compare(a, b, options) : String(a).localeCompare(String(b))),
  sort: (items, options) => (i18n ? i18n.format.sort(items, options) : (Array.isArray(items) ? items.slice() : [])),
  getWeekInfo: () => (i18n ? i18n.format.getWeekInfo() : null)
};

/**
 * Ask main to change the language mode. Resolves to
 * `{ ok: true, state }` or `{ ok: false, error }`. The catalog swap is applied
 * before this promise resolves (the broadcast may already have applied it).
 */
export async function setLanguageMode(mode) {
  if (!bridge) {
    return {
      ok: false,
      error: { code: 'NO_LANGUAGE_BRIDGE', message: 'Language IPC is not available' },
      state: getLanguageState()
    };
  }

  // The whole switch (IPC call, catalog swap and rollback) is one queued
  // operation, so a main-broadcast applyState cannot interleave between them.
  return enqueue(async () => {
    const previousMode = state.mode;

    let result;
    try {
      result = await bridge.setMode(mode);
    } catch (error) {
      const failure = {
        code: error && error.code ? error.code : 'LANGUAGE_CHANGE_FAILED',
        message: error && error.message ? error.message : String(error)
      };
      return { ok: false, error: failure, state: getLanguageState() };
    }

    if (!result || result.ok !== true) {
      if (result && result.state) {
        try {
          await applyState(result.state);
        } catch (applyError) {
          console.error('[i18n] Failed to apply failed language state:', applyError);
        }
      }
      return {
        ok: false,
        error: (result && result.error) || {
          code: 'LANGUAGE_CHANGE_FAILED',
          message: 'The language was not changed'
        },
        state: getLanguageState()
      };
    }

    let applied = result.state;
    if (!applied && typeof bridge.getState === 'function') {
      try {
        applied = await bridge.getState();
      } catch (error) {
        applied = null;
      }
    }

    if (applied) {
      try {
        await applyState(applied);
      } catch (error) {
        console.error('[i18n] Main changed the language but catalogs failed to load:', error);
        // Main already persisted the new mode, so restore the previous one to
        // keep every window on the same language ("stay on the previous locale
        // on error").
        try {
          const rollback = await bridge.setMode(previousMode);
          if (rollback && rollback.state) await applyState(rollback.state);
        } catch (rollbackError) {
          console.error('[i18n] Failed to roll the language back:', rollbackError);
        }
        return {
          ok: false,
          error: {
            code: error && error.code ? error.code : 'CATALOG_LOAD_FAILED',
            message: error && error.message ? error.message : String(error)
          },
          state: getLanguageState()
        };
      }
    }

    return { ok: true, state: getLanguageState() };
  });
}

export function onLanguageChanged(callback) {
  if (typeof callback !== 'function') return () => {};
  listeners.add(callback);
  return () => listeners.delete(callback);
}

const api = {
  initI18n,
  getI18n,
  getLanguageState,
  setLanguageMode,
  onLanguageChanged,
  t,
  has,
  getDescription,
  format
};

export default api;
