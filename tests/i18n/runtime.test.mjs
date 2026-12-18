import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { REAL_LOCALES_DIR, ROOT } from './helpers.mjs';

// The renderer runtime talks to main through window.nexhub.lang and fetches
// catalogs from /locales. Both are replaced with in-process fakes so the
// startup, fallback and live-switch behaviour can be checked without Electron.
function installEnvironment(options = {}) {
  const initialMode = options.mode || 'ru';
  const state = {
    mode: initialMode,
    locale: initialMode,
    dir: 'ltr',
    requestedLocale: initialMode,
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    available: [
      { code: 'ru', nativeName: 'Русский', dir: 'ltr' },
      { code: 'en', nativeName: 'English', dir: 'ltr' }
    ],
    dev: true,
    error: null
  };

  let changed = null;
  const setModeCalls = [];

  const emit = () => {
    if (changed) changed({ ...state });
  };

  const defaultBehavior = async (mode, current, notify) => {
    if (mode !== 'ru' && mode !== 'en') {
      const error = { code: 'INVALID_LANGUAGE_MODE', message: 'Unknown language mode: ' + String(mode) };
      current.error = error;
      return { ok: false, error, state: { ...current } };
    }
    current.mode = mode;
    current.locale = mode;
    current.requestedLocale = mode;
    current.error = null;
    notify();
    return { ok: true, state: { ...current } };
  };

  const behavior = options.behavior || defaultBehavior;
  const lang = {
    getState: async () => ({ ...state }),
    setMode: async (mode) => {
      setModeCalls.push(mode);
      return behavior(mode, state, emit);
    },
    onChanged: (callback) => {
      changed = callback;
      return () => { changed = null; };
    }
  };

  globalThis.window = { nexhub: { lang } };
  globalThis.document = { documentElement: { lang: '', dir: '' } };

  globalThis.fetch = options.fetch || (async (url) => {
    const rel = String(url).replace(/^\/locales\//, '');
    const file = path.join(REAL_LOCALES_DIR, rel);
    try {
      const text = await fs.readFile(file, 'utf8');
      return { ok: true, status: 200, text: async () => text };
    } catch (error) {
      return { ok: false, status: 404, text: async () => '' };
    }
  });

  return { state, setModeCalls, emit };
}

let runtimeCase = 0;

async function importRuntime() {
  runtimeCase += 1;
  const runtimeUrl = pathToFileURL(path.join(ROOT, 'client', 'js', 'i18n', 'runtime.mjs')).href +
    '?case=' + runtimeCase;
  return import(runtimeUrl);
}

test('renderer runtime loads catalogs before UI and switches language without reload', async () => {
  const env = installEnvironment();
  const runtime = await importRuntime();

  await runtime.initI18n();

  const initial = runtime.getLanguageState();
  assert.equal(initial.mode, 'ru');
  assert.equal(initial.locale, 'ru');
  assert.equal(initial.requestedLocale, 'ru');
  assert.equal(initial.error, null);
  assert.equal(globalThis.document.documentElement.lang, 'ru');
  assert.equal(runtime.t('system:app.loading'), 'Загрузка…');

  const seen = [];
  runtime.onLanguageChanged((next) => {
    seen.push({ locale: next.locale, mode: next.mode, error: next.error });
  });

  const result = await runtime.setLanguageMode('en');
  assert.equal(result.ok, true);
  assert.equal(env.state.locale, 'en');
  const afterEn = runtime.getLanguageState();
  assert.equal(afterEn.locale, 'en');
  assert.equal(afterEn.mode, 'en');
  assert.equal(afterEn.requestedLocale, 'en');
  assert.equal(afterEn.error, null);
  assert.equal(globalThis.document.documentElement.lang, 'en');
  assert.equal(runtime.t('system:app.loading'), 'Loading…');
  assert.deepEqual(seen, [{ locale: 'en', mode: 'en', error: null }]);

  // Re-applying the same main snapshot (broadcast + direct result) is
  // idempotent and does not notify screens twice.
  env.emit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(seen.length, 1);

  const back = await runtime.setLanguageMode('ru');
  assert.equal(back.ok, true);
  assert.equal(runtime.getLanguageState().locale, 'ru');
  assert.equal(runtime.getLanguageState().requestedLocale, 'ru');
  assert.equal(globalThis.document.documentElement.lang, 'ru');
  assert.equal(runtime.t('system:app.loading'), 'Загрузка…');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].locale, 'ru');
});

test('renderer runtime exposes errors in snapshots and allows a retry', async () => {
  let attempts = 0;
  const env = installEnvironment({
    behavior: async (mode, state, emit) => {
      attempts += 1;
      if (attempts === 1) {
        const error = { code: 'CATALOG_LOAD_FAILED', message: 'catalogs failed' };
        state.error = error;
        return { ok: false, error, state: { ...state } };
      }
      state.mode = mode;
      state.locale = mode;
      state.requestedLocale = mode;
      state.error = null;
      emit();
      return { ok: true, state: { ...state } };
    }
  });
  const runtime = await importRuntime();
  await runtime.initI18n();

  const seen = [];
  runtime.onLanguageChanged((next) => seen.push(next));

  const failed = await runtime.setLanguageMode('en');
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'CATALOG_LOAD_FAILED');
  assert.equal(failed.state.mode, 'ru');
  assert.equal(failed.state.locale, 'ru');
  assert.equal(failed.state.requestedLocale, 'ru');
  assert.deepEqual(failed.state.error, { code: 'CATALOG_LOAD_FAILED', message: 'catalogs failed' });
  assert.equal(runtime.t('system:app.loading'), 'Загрузка…');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].error.code, 'CATALOG_LOAD_FAILED');

  const retried = await runtime.setLanguageMode('en');
  assert.equal(retried.ok, true);
  const state = runtime.getLanguageState();
  assert.equal(state.mode, 'en');
  assert.equal(state.locale, 'en');
  assert.equal(state.requestedLocale, 'en');
  assert.equal(state.error, null);
  assert.equal(runtime.t('system:app.loading'), 'Loading…');
  assert.equal(env.setModeCalls.length, 2);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].locale, 'en');
  assert.equal(seen[1].error, null);
});

test('renderer runtime rolls back when new catalogs fail after main persisted the switch', async () => {
  let failEnglishCatalogs = false;
  const fileFetch = async (url) => {
    const rel = String(url).replace(/^\/locales\//, '');
    if (failEnglishCatalogs && rel.startsWith('en/')) {
      return { ok: false, status: 500, text: async () => '' };
    }
    const file = path.join(REAL_LOCALES_DIR, rel);
    try {
      const text = await fs.readFile(file, 'utf8');
      return { ok: true, status: 200, text: async () => text };
    } catch (error) {
      return { ok: false, status: 404, text: async () => '' };
    }
  };

  const env = installEnvironment({
    fetch: fileFetch,
    behavior: async (mode, state, emit) => {
      state.mode = mode;
      state.locale = mode;
      state.requestedLocale = mode;
      state.error = null;
      emit();
      return { ok: true, state: { ...state } };
    }
  });
  const runtime = await importRuntime();
  await runtime.initI18n();
  assert.equal(runtime.getLanguageState().locale, 'ru');

  failEnglishCatalogs = true;
  const result = await runtime.setLanguageMode('en');
  assert.equal(result.ok, false);
  assert.ok(result.error && result.error.code);
  assert.equal(result.state.mode, 'ru');
  assert.equal(result.state.locale, 'ru');
  assert.equal(result.state.requestedLocale, 'ru');
  assert.deepEqual(env.setModeCalls, ['en', 'ru']);
  assert.equal(runtime.getLanguageState().locale, 'ru');
  assert.equal(runtime.t('system:app.loading'), 'Загрузка…');

  // Let any queued broadcasts settle; the rolled-back state stays active.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runtime.getLanguageState().locale, 'ru');
  assert.equal(globalThis.document.documentElement.lang, 'ru');
});
