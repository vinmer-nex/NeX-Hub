import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  CatalogError,
  PSEUDO_LOCALE,
  normalizeLocaleTag,
  localeCandidates,
  resolveLocaleChain,
  normalizeManifest,
  parseManifestText,
  normalizeEntry,
  normalizeCatalog,
  parseCatalogText,
  loadLocaleData
} from '../../client/js/i18n/index.mjs';
import { REAL_LOCALES_DIR } from './helpers.mjs';

test('real manifest lists ru/en, native names, fallback and all namespaces', () => {
  const text = fs.readFileSync(path.join(REAL_LOCALES_DIR, 'manifest.json'), 'utf8');
  const manifest = parseManifestText(text, 'manifest.json');

  assert.equal(manifest.sourceLocale, 'ru');
  assert.equal(manifest.fallbackLocale, 'ru');
  assert.deepEqual(manifest.locales.map((locale) => locale.code), ['ru', 'en']);
  assert.equal(manifest.locales[0].nativeName, 'Русский');
  assert.equal(manifest.locales[1].nativeName, 'English');
  assert.equal(manifest.locales.some((locale) => locale.code === PSEUDO_LOCALE), false);

  const expected = [
    'system', 'terms', 'builtins', 'common', 'widgets', 'auth', 'shell',
    'dashboard', 'calendar', 'projects', 'project-forms', 'project-detail',
    'kanban', 'mindmap', 'git', 'scripts', 'settings', 'quick-capture',
    'browser', 'errors', 'errors-projects', 'errors-git', 'errors-scripts',
    'errors-browser', 'errors-ui', 'notifications-ui', 'events',
    'events-projects', 'events-git', 'events-scripts', 'events-browser',
    'native'
  ];
  assert.deepEqual([...manifest.namespaces].sort(), [...expected].sort());

  for (const locale of manifest.locales) {
    for (const namespace of manifest.namespaces) {
      const file = path.join(REAL_LOCALES_DIR, locale.code, namespace + '.json');
      assert.equal(fs.existsSync(file), true, 'missing catalog ' + locale.code + '/' + namespace);
      // Содержимое каталогов наполняют этапы 2–15; здесь важен только
      // корректный JSON-объект на каждом месте.
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed), true, 'invalid catalog ' + locale.code + '/' + namespace);
    }
  }
});

test('locale tags normalize and fallback chain is region -> language -> ru', () => {
  assert.equal(normalizeLocaleTag('ru_RU'), 'ru-RU');
  assert.equal(normalizeLocaleTag('EN-us'), 'en-US');
  assert.equal(normalizeLocaleTag('en'), 'en');
  assert.equal(normalizeLocaleTag('not a locale'), '');
  assert.equal(normalizeLocaleTag(null), '');

  assert.deepEqual(localeCandidates('en-US'), ['en-US', 'en', 'ru']);
  assert.deepEqual(localeCandidates('ru-RU'), ['ru-RU', 'ru']);

  assert.deepEqual(resolveLocaleChain('en-US', ['ru', 'en']), ['en', 'ru']);
  assert.deepEqual(resolveLocaleChain('ru-RU', ['ru', 'en']), ['ru']);
  assert.deepEqual(resolveLocaleChain('fr-FR', ['ru', 'en']), ['ru']);
  assert.deepEqual(resolveLocaleChain('en-GB', ['ru', 'en', 'en-GB']), ['en-GB', 'en', 'ru']);
  assert.deepEqual(resolveLocaleChain('bad tag', ['ru', 'en']), ['ru']);
});

test('manifest validation rejects broken definitions with clear errors', () => {
  assert.throws(
    () => normalizeManifest({
      sourceLocale: 'ru',
      fallbackLocale: 'ru',
      locales: [{ code: 'ru', nativeName: 'Русский' }, { code: 'ru', nativeName: 'Дубль' }],
      namespaces: ['common']
    }),
    (error) => error instanceof CatalogError && error.code === 'MANIFEST_INVALID' && /duplicate locale/.test(error.message)
  );

  assert.throws(
    () => normalizeManifest({
      sourceLocale: 'ru',
      fallbackLocale: 'ru',
      locales: [{ code: 'ru', nativeName: '' }],
      namespaces: ['common']
    }),
    (error) => error instanceof CatalogError && /nativeName/.test(error.message)
  );

  assert.throws(
    () => normalizeManifest({
      sourceLocale: 'ru',
      fallbackLocale: 'ru',
      locales: [{ code: 'ru', nativeName: 'Русский' }],
      namespaces: ['Bad Namespace']
    }),
    (error) => error instanceof CatalogError && /invalid namespace/.test(error.message)
  );

  assert.throws(
    () => normalizeManifest({
      sourceLocale: 'ru',
      fallbackLocale: 'en',
      locales: [{ code: 'ru', nativeName: 'Русский' }],
      namespaces: ['common']
    }),
    (error) => error instanceof CatalogError && /fallbackLocale/.test(error.message)
  );
});

test('entries normalize to { message, description } and invalid entries fail clearly', () => {
  assert.deepEqual(normalizeEntry('Привет', { key: 'hi', file: 'ru/common.json' }), {
    message: 'Привет',
    description: null
  });
  assert.deepEqual(normalizeEntry({ message: 'Привет', description: 'контекст' }, { key: 'hi' }), {
    message: 'Привет',
    description: 'контекст'
  });

  assert.throws(
    () => normalizeEntry({ message: '   ' }, { key: 'empty', file: 'ru/common.json' }),
    (error) => error instanceof CatalogError &&
      error.code === 'CATALOG_ENTRY_INVALID' &&
      /ru\/common\.json/.test(error.message) &&
      /empty/.test(error.message)
  );
  assert.throws(
    () => normalizeEntry({ message: 'x', note: 'unexpected' }, { key: 'k' }),
    (error) => error instanceof CatalogError && /unknown field "note"/.test(error.message)
  );
  assert.throws(
    () => normalizeCatalog({ 'bad:key': { message: 'x' } }, { locale: 'ru', namespace: 'common' }),
    (error) => error instanceof CatalogError && /namespace prefix/.test(error.message)
  );
  assert.throws(
    () => parseCatalogText('{ broken', { locale: 'ru', namespace: 'common' }),
    (error) => error instanceof CatalogError && error.code === 'CATALOG_INVALID' && /failed to parse JSON/.test(error.message)
  );
});

test('loadLocaleData loads every namespace for the whole fallback chain', async () => {
  const manifest = {
    version: 1,
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [
      { code: 'ru', nativeName: 'Русский' },
      { code: 'en', nativeName: 'English' }
    ],
    namespaces: ['common', 'system']
  };
  const raw = {
    'ru/common': { greeting: { message: 'Привет' }, onlyRu: { message: 'Только ru' } },
    'ru/system': {},
    'en/common': { greeting: { message: 'Hello' } },
    'en/system': {}
  };
  const calls = [];
  const loaded = await loadLocaleData({
    manifest,
    locale: 'en-US',
    readCatalog: async (locale, namespace) => {
      calls.push(locale + '/' + namespace);
      return raw[locale + '/' + namespace];
    }
  });

  assert.deepEqual(loaded.chain, ['en', 'ru']);
  assert.equal(loaded.locale, 'en');
  assert.equal(loaded.requestedLocale, 'en-US');
  assert.deepEqual(calls.sort(), ['en/common', 'en/system', 'ru/common', 'ru/system']);
  assert.equal(loaded.catalogs.en.common.greeting.message, 'Hello');
  assert.equal(loaded.catalogs.ru.common.onlyRu.message, 'Только ru');
});

test('loadLocaleData reports missing and unreadable catalogs', async () => {
  const manifest = {
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [{ code: 'ru', nativeName: 'Русский' }],
    namespaces: ['common']
  };

  await assert.rejects(
    () => loadLocaleData({ manifest, locale: 'ru', readCatalog: async () => null }),
    (error) => error instanceof CatalogError && error.code === 'CATALOG_MISSING' &&
      error.locale === 'ru' && error.namespace === 'common'
  );

  await assert.rejects(
    () => loadLocaleData({
      manifest,
      locale: 'ru',
      readCatalog: async () => { throw new Error('disk exploded'); }
    }),
    (error) => error instanceof CatalogError && error.code === 'CATALOG_READ_FAILED' &&
      /disk exploded/.test(error.message)
  );
});

test('loadLocaleData reads catalogs in parallel with bounded concurrency', async () => {
  const namespaces = ['ns1', 'ns2', 'ns3', 'ns4', 'ns5', 'ns6', 'ns7', 'ns8'];
  const manifest = {
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [{ code: 'ru', nativeName: 'Русский' }],
    namespaces
  };
  let active = 0;
  let maxActive = 0;
  let calls = 0;

  const loaded = await loadLocaleData({
    manifest,
    locale: 'ru',
    readCatalog: async (locale, namespace) => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return { [namespace]: { message: 'ok ' + namespace } };
    }
  });

  assert.equal(calls, namespaces.length);
  assert.ok(maxActive > 1, 'expected catalog reads to overlap');
  assert.ok(maxActive <= 6, 'expected catalog reads to be bounded to 6');
  assert.deepEqual(Object.keys(loaded.catalogs.ru).sort(), namespaces.slice().sort());
  for (const namespace of namespaces) {
    assert.equal(loaded.catalogs.ru[namespace][namespace].message, 'ok ' + namespace);
  }
});

test('loadLocaleData reports the earliest chain failure regardless of completion order', async () => {
  const manifest = {
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [{ code: 'ru', nativeName: 'Русский' }],
    namespaces: ['first', 'second']
  };

  await assert.rejects(
    () => loadLocaleData({
      manifest,
      locale: 'ru',
      readCatalog: async (locale, namespace) => {
        if (namespace === 'first') {
          await new Promise((resolve) => setTimeout(resolve, 20));
          throw new Error('first failed');
        }
        throw new Error('second failed');
      }
    }),
    (error) => error instanceof CatalogError &&
      error.code === 'CATALOG_READ_FAILED' &&
      error.locale === 'ru' &&
      error.namespace === 'first' &&
      /first failed/.test(error.message)
  );
});
