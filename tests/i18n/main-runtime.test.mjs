import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const MAIN_I18N_PATH = require.resolve('../../electron/i18n.js');

function createTempRoot() {
  const dir = fs.mkdtempSync(path.join(ROOT, '.i18n-main-test-'));
  fs.cpSync(
    path.join(ROOT, 'client', 'js', 'i18n'),
    path.join(dir, 'client', 'js', 'i18n'),
    { recursive: true }
  );
  fs.cpSync(
    path.join(ROOT, 'client', 'locales'),
    path.join(dir, 'client', 'locales'),
    { recursive: true }
  );
  return dir;
}

function loadMainI18n({ tempRoot, locale, settingsMap = new Map(), setCalls = [] }) {
  const ipcHandlers = new Map();
  const electron = {
    app: {
      getAppPath: () => tempRoot,
      isPackaged: false,
      getLocale: () => locale
    },
    ipcMain: {
      handle: (channel, handler) => { ipcHandlers.set(channel, handler); }
    },
    webContents: {
      getAllWebContents: () => []
    }
  };
  const appSettings = {
    get: (key) => (settingsMap.has(key) ? settingsMap.get(key) : null),
    set: (key, value) => {
      setCalls.push([key, value]);
      settingsMap.set(key, String(value));
    }
  };

  delete require.cache[MAIN_I18N_PATH];
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electron;
    if (request === './app-settings' && parent && parent.filename &&
        path.resolve(parent.filename) === MAIN_I18N_PATH) {
      return appSettings;
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const mainI18n = require(MAIN_I18N_PATH);
    return { mainI18n, settingsMap, setCalls, ipcHandlers };
  } finally {
    Module._load = originalLoad;
  }
}

function unloadMainI18n() {
  delete require.cache[MAIN_I18N_PATH];
}

test('main i18n migrates missing, legacy and invalid stored language once from OS locale', async () => {
  const tempRoot = createTempRoot();
  try {
    const cases = [
      { stored: undefined, locale: 'en-US', expected: 'en', shouldPersist: true },
      { stored: 'system', locale: 'en-US', expected: 'en', shouldPersist: true },
      { stored: 'fr', locale: 'ru-RU', expected: 'ru', shouldPersist: true },
      { stored: undefined, locale: 'de-DE', expected: 'ru', shouldPersist: true },
      { stored: 'en', locale: 'ru-RU', expected: 'en', shouldPersist: false }
    ];

    for (const item of cases) {
      const settingsMap = new Map();
      if (item.stored !== undefined) settingsMap.set('language', item.stored);
      const { mainI18n, setCalls } = loadMainI18n({
        tempRoot,
        locale: item.locale,
        settingsMap
      });
      try {
        await mainI18n.whenReady();
        const state = mainI18n.getState();
        assert.equal(state.mode, item.expected, 'mode for ' + item.locale + '/' + item.stored);
        assert.equal(state.locale, item.expected);
        assert.equal(state.requestedLocale, item.expected);
        assert.equal(state.error, null);
        assert.deepEqual(state.available.map((entry) => entry.code), ['ru', 'en']);
        assert.equal(settingsMap.get('language'), item.expected);
        if (item.shouldPersist) {
          assert.ok(
            setCalls.some(([key, value]) => key === 'language' && value === item.expected),
            'expected migrated language to be persisted'
          );
        } else {
          assert.equal(setCalls.length, 0);
        }
      } finally {
        unloadMainI18n();
      }
    }
  } finally {
    unloadMainI18n();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('main i18n validates exported setMode and serializes language switches', async () => {
  const tempRoot = createTempRoot();
  try {
    const settingsMap = new Map([['language', 'ru']]);
    const { mainI18n } = loadMainI18n({
      tempRoot,
      locale: 'ru-RU',
      settingsMap
    });
    await mainI18n.whenReady();

    const invalid = await mainI18n.setMode('de');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.error.code, 'INVALID_LANGUAGE_MODE');
    assert.equal(invalid.state.mode, 'ru');
    assert.equal(invalid.state.locale, 'ru');
    assert.equal(invalid.state.error, null);
    assert.equal(mainI18n.getMode(), 'ru');

    const [first, second] = await Promise.all([
      mainI18n.setMode('en'),
      mainI18n.setMode('ru')
    ]);
    assert.equal(first.ok, true);
    assert.equal(first.state.mode, 'en');
    assert.equal(first.state.locale, 'en');
    assert.equal(first.state.requestedLocale, 'en');
    assert.equal(second.ok, true);
    assert.equal(second.state.mode, 'ru');
    assert.equal(second.state.locale, 'ru');
    assert.equal(second.state.requestedLocale, 'ru');
    assert.equal(mainI18n.getMode(), 'ru');
    assert.equal(mainI18n.getLocale(), 'ru');
    assert.equal(mainI18n.getState().error, null);
    assert.equal(settingsMap.get('language'), 'ru');

    const same = await mainI18n.setMode('ru');
    assert.equal(same.ok, true);
    assert.equal(same.state.mode, 'ru');
    assert.equal(same.state.locale, 'ru');
  } finally {
    unloadMainI18n();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('main i18n falls back safely and retries a failed language when requested again', async () => {
  const tempRoot = createTempRoot();
  try {
    const enSystemPath = path.join(tempRoot, 'client', 'locales', 'en', 'system.json');
    const enSystemBackup = fs.readFileSync(enSystemPath, 'utf8');
    fs.rmSync(enSystemPath);

    const settingsMap = new Map([['language', 'en']]);
    const { mainI18n } = loadMainI18n({
      tempRoot,
      locale: 'ru-RU',
      settingsMap
    });
    await mainI18n.whenReady();

    const fallbackState = mainI18n.getState();
    assert.equal(fallbackState.mode, 'en');
    assert.equal(fallbackState.locale, 'ru');
    assert.equal(fallbackState.requestedLocale, 'en');
    assert.ok(fallbackState.error);
    assert.equal(fallbackState.error.code, 'CATALOG_MISSING');
    assert.equal(mainI18n.t('system:app.loading'), 'Загрузка…');

    // Same-mode retry is not short-circuited while an error is recorded.
    const stillBroken = await mainI18n.setMode('en');
    assert.equal(stillBroken.ok, false);
    assert.equal(stillBroken.state.mode, 'en');
    assert.equal(stillBroken.state.locale, 'ru');
    assert.ok(stillBroken.state.error);

    fs.writeFileSync(enSystemPath, enSystemBackup, 'utf8');
    const retried = await mainI18n.setMode('en');
    assert.equal(retried.ok, true);
    assert.equal(retried.state.mode, 'en');
    assert.equal(retried.state.locale, 'en');
    assert.equal(retried.state.requestedLocale, 'en');
    assert.equal(retried.state.error, null);
    assert.equal(mainI18n.t('system:app.loading'), 'Loading…');
  } finally {
    unloadMainI18n();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
