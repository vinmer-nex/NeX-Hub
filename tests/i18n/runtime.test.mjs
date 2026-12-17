import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { REAL_LOCALES_DIR, ROOT } from './helpers.mjs';

// The renderer runtime talks to main through window.nexhub.lang and fetches
// catalogs from /locales. Both are replaced with in-process fakes so the
// startup, fallback and live-switch behaviour can be checked without Electron.
function installEnvironment() {
  const state = {
    mode: 'system',
    locale: 'ru',
    dir: 'ltr',
    requestedLocale: 'ru',
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    available: [
      { code: 'ru', nativeName: 'Русский', dir: 'ltr' },
      { code: 'en', nativeName: 'English', dir: 'ltr' }
    ],
    dev: true
  };

  let changed = null;

  const lang = {
    getState: async () => ({ ...state }),
    setMode: async (mode) => {
      state.mode = mode;
      state.locale = mode === 'system' ? 'ru' : mode;
      state.requestedLocale = state.locale;
      const copy = { ...state };
      if (changed) changed(copy);
      return { ok: true, state: copy };
    },
    onChanged: (callback) => {
      changed = callback;
      return () => { changed = null; };
    }
  };

  globalThis.window = { nexhub: { lang } };
  globalThis.document = { documentElement: { lang: '', dir: '' } };

  globalThis.fetch = async (url) => {
    const rel = String(url).replace(/^\/locales\//, '');
    const file = path.join(REAL_LOCALES_DIR, rel);
    try {
      const text = await fs.readFile(file, 'utf8');
      return { ok: true, status: 200, text: async () => text };
    } catch (error) {
      return { ok: false, status: 404, text: async () => '' };
    }
  };

  return state;
}

test('renderer runtime loads catalogs before UI and switches language without reload', async () => {
  const state = installEnvironment();
  const runtimeUrl = pathToFileURL(path.join(ROOT, 'client', 'js', 'i18n', 'runtime.mjs')).href;
  const runtime = await import(runtimeUrl);

  await runtime.initI18n();

  assert.equal(runtime.getLanguageState().locale, 'ru');
  assert.equal(globalThis.document.documentElement.lang, 'ru');
  assert.equal(runtime.t('system:app.loading'), 'Загрузка…');

  const seen = [];
  runtime.onLanguageChanged((next) => seen.push(next.locale));

  const result = await runtime.setLanguageMode('en');
  assert.equal(result.ok, true);
  assert.equal(state.locale, 'en');
  assert.equal(runtime.getLanguageState().locale, 'en');
  assert.equal(runtime.getLanguageState().mode, 'en');
  assert.equal(globalThis.document.documentElement.lang, 'en');
  // English catalogs are empty until stage 15: the message falls back to ru.
  assert.equal(runtime.t('system:app.loading'), 'Загрузка…');
  assert.equal(seen.includes('en'), true);

  const back = await runtime.setLanguageMode('ru');
  assert.equal(back.ok, true);
  assert.equal(runtime.getLanguageState().locale, 'ru');
  assert.equal(globalThis.document.documentElement.lang, 'ru');
});
