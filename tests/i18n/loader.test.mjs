import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CatalogError,
  PSEUDO_LOCALE
} from '../../client/js/i18n/index.mjs';
import { loadI18nFromDisk } from '../../client/js/i18n/node.mjs';
import { fixturePath, REAL_LOCALES_DIR, ROOT } from './helpers.mjs';

function createTempLocales({ ru, en, namespaces = ['common'] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexhub-i18n-'));
  fs.mkdirSync(path.join(dir, 'ru'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'en'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    version: 1,
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [
      { code: 'ru', nativeName: 'Русский', dir: 'ltr' },
      { code: 'en', nativeName: 'English', dir: 'ltr' }
    ],
    namespaces
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'ru', 'common.json'), JSON.stringify(ru, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'en', 'common.json'), JSON.stringify(en, null, 2), 'utf8');
  return dir;
}

function makeFileFetch(localesDir, requests = []) {
  const baseUrl = '/locales';
  return async (url) => {
    requests.push(url);
    const prefix = baseUrl + '/';
    const rel = String(url).startsWith(prefix) ? String(url).slice(prefix.length) : String(url);
    const file = path.join(localesDir, ...rel.split('/'));
    if (!fs.existsSync(file)) {
      return { ok: false, status: 404, async text() { return ''; } };
    }
    return {
      ok: true,
      status: 200,
      async text() { return fs.readFileSync(file, 'utf8'); }
    };
  };
}

test('node adapter loads real catalogs synchronously after loading', async () => {
  const i18n = await loadI18nFromDisk({ locale: 'ru-RU', mode: 'production' });
  assert.equal(i18n.locale, 'ru');
  assert.equal(i18n.requestedLocale, 'ru-RU');
  assert.deepEqual(i18n.chain, ['ru']);
  assert.equal(i18n.dir, 'ltr');
  assert.equal(i18n.namespaces.length, 32);
  assert.equal(typeof i18n.t, 'function');
  // Catalogs are empty at stage 1: production returns the key without throwing.
  assert.equal(i18n.t('common:not-yet'), 'common:not-yet');
  assert.equal(typeof i18n.format.formatDate('2026-12-31'), 'string');
});

test('node adapter uses fallback catalog when English key is missing', async () => {
  const dir = createTempLocales({
    ru: {
      greeting: { message: 'Привет' },
      named: { message: 'Привет, {name}!' },
      onlyRu: { message: 'Только русский' }
    },
    en: {
      greeting: { message: 'Hello' }
    }
  });

  try {
    const i18n = await loadI18nFromDisk({ localesDir: dir, locale: 'en-US', mode: 'production' });
    assert.deepEqual(i18n.chain, ['en', 'ru']);
    assert.equal(i18n.locale, 'en');
    assert.equal(i18n.t('common:greeting'), 'Hello');
    assert.equal(i18n.t('common:named', { name: 'Max' }), 'Привет, Max!');
    assert.equal(i18n.t('common:onlyRu'), 'Только русский');
    assert.equal(i18n.format.formatNumber(1234.5) !== '', true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('node adapter reports clear errors for broken manifest/catalog path', async () => {
  const missingDir = path.join(os.tmpdir(), 'nexhub-i18n-does-not-exist-' + Date.now());
  await assert.rejects(
    () => loadI18nFromDisk({ localesDir: missingDir, mode: 'production' }),
    (error) => error instanceof CatalogError && error.code === 'MANIFEST_MISSING'
  );
});

test('renderer adapter imports offline without network and loads catalogs via fetch', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('network is forbidden during import'); };
  let browserModule;
  try {
    browserModule = await import('../../client/js/i18n/browser.mjs');
  } finally {
    globalThis.fetch = originalFetch;
  }

  const requests = [];
  const fetchImpl = makeFileFetch(fixturePath('lint', 'valid', 'locales'), requests);
  const i18n = await browserModule.loadBrowserI18n({
    baseUrl: '/locales',
    locale: 'en-US',
    fetchImpl,
    mode: 'production'
  });

  assert.deepEqual(i18n.chain, ['en', 'ru']);
  assert.equal(i18n.locale, 'en');
  assert.equal(i18n.t('common:save'), 'Save');
  assert.equal(i18n.t('common:files', { count: 2 }), '2 files');
  // Missing in en, fallback to ru catalog loaded in the same chain.
  assert.equal(i18n.t('common:onlyRu'), 'Только русский');
  assert.deepEqual(
    requests.slice().sort(),
    ['/locales/en/common.json', '/locales/manifest.json', '/locales/ru/common.json']
  );
});

test('renderer adapter loads all real namespaces before returning', async () => {
  const browserModule = await import('../../client/js/i18n/browser.mjs');
  const requests = [];
  const i18n = await browserModule.loadBrowserI18n({
    baseUrl: '/locales',
    locale: 'en-US',
    fetchImpl: makeFileFetch(REAL_LOCALES_DIR, requests),
    mode: 'production'
  });
  assert.deepEqual(i18n.chain, ['en', 'ru']);
  assert.equal(i18n.namespaces.length, 32);
  assert.equal(requests.length, 1 + 32 * 2);
  assert.equal(i18n.t('common:not-yet'), 'common:not-yet');
});

test('renderer adapter exposes fetch errors with codes and context', async () => {
  const browserModule = await import('../../client/js/i18n/browser.mjs');

  await assert.rejects(
    () => browserModule.loadBrowserI18n({
      baseUrl: '/locales',
      locale: 'ru',
      mode: 'production',
      fetchImpl: async () => ({ ok: false, status: 500, async text() { return ''; } })
    }),
    (error) => error instanceof CatalogError && error.code === 'MANIFEST_FETCH_FAILED' && error.status === 500
  );

  const validManifest = fs.readFileSync(path.join(fixturePath('lint', 'valid', 'locales'), 'manifest.json'), 'utf8');
  await assert.rejects(
    () => browserModule.loadBrowserI18n({
      baseUrl: '/locales',
      locale: 'ru',
      mode: 'production',
      fetchImpl: async (url) => {
        if (String(url).endsWith('/manifest.json')) {
          return { ok: true, status: 200, async text() { return validManifest; } };
        }
        return { ok: false, status: 404, async text() { return ''; } };
      }
    }),
    (error) => error instanceof CatalogError &&
      error.code === 'CATALOG_FETCH_FAILED' &&
      error.locale === 'ru' &&
      error.namespace === 'common'
  );
});

test('offline FormatJS bundle and license files are present and functional', async () => {
  const vendorDir = path.join(ROOT, 'client', 'vendor', 'formatjs');
  const bundlePath = path.join(vendorDir, 'intl-messageformat.mjs');
  assert.equal(fs.existsSync(bundlePath), true);

  const notice = fs.readFileSync(path.join(vendorDir, 'NOTICE.txt'), 'utf8');
  assert.match(notice, /intl-messageformat@12\.2\.1/);
  assert.equal(fs.existsSync(path.join(vendorDir, 'LICENSE-intl-messageformat.md')), true);
  assert.equal(fs.existsSync(path.join(vendorDir, 'LICENSE-formatjs-icu-messageformat-parser.md')), true);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['intl-messageformat'], '12.2.1');

  const manifest = JSON.parse(fs.readFileSync(path.join(REAL_LOCALES_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.locales.some((locale) => locale.code === PSEUDO_LOCALE), false);

  const mod = await import('../../client/vendor/formatjs/intl-messageformat.mjs');
  const IntlMessageFormat = mod.default;
  const message = new IntlMessageFormat(
    '{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}',
    'ru'
  );
  assert.equal(message.format({ count: 2 }), '2 файла');
});
