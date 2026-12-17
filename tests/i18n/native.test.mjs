import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { loadI18nFromDisk } from '../../client/js/i18n/node.mjs';
import { REAL_LOCALES_DIR, ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const updaterErrors = require(path.join(ROOT, 'electron', 'lib', 'updater-errors.js'));

function nativeCatalog() {
  return JSON.parse(fs.readFileSync(path.join(REAL_LOCALES_DIR, 'ru', 'native.json'), 'utf8'));
}

test('native catalog defines every native key used by the main process', () => {
  const catalog = nativeCatalog();
  const files = [
    'electron/tray.js',
    'electron/updater.js',
    'electron/lib/updater-errors.js',
    'electron/ipc.js',
    'electron/browser.js'
  ];
  const used = new Set();
  for (const rel of files) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const match of source.matchAll(/native:([A-Za-z0-9_.-]+)/g)) {
      used.add(match[1]);
    }
  }
  assert.ok(used.size > 0);
  for (const key of Array.from(used).sort()) {
    assert.ok(Object.prototype.hasOwnProperty.call(catalog, key), 'missing native key: ' + key);
    assert.ok(catalog[key].message, 'empty native message: ' + key);
  }
});

test('native messages render from the main translator with parameters and ICU', async () => {
  const i18n = await loadI18nFromDisk({ localesDir: REAL_LOCALES_DIR, locale: 'ru', mode: 'production' });
  assert.equal(i18n.t('native:tray.open'), 'Открыть NeX Hub');
  assert.equal(i18n.t('native:tray.runningScripts', { count: 2 }), 'Запущенные скрипты (2)');
  assert.equal(i18n.t('native:tray.scriptWithProject', { script: 'dev', project: 'App' }), 'dev · App');
  assert.equal(i18n.t('native:dialog.pickFolder.title'), 'Выберите папку проекта');
  assert.equal(i18n.t('native:browser.engine.yandex'), 'Яндекс');
  assert.equal(i18n.t('native:browser.context.searchSelection', { text: 'термин' }), 'Искать «термин»');
  assert.equal(i18n.t('native:browser.context.openLinkIn', { target: 'системном браузере' }), 'Открыть ссылку в системном браузере');
  assert.equal(i18n.t('native:browser.window.tabTitle', { title: 'Example' }), 'Example — NeX Browser');
  assert.equal(i18n.t('native:browser.window.title'), 'NeX Browser');
  assert.equal(
    i18n.t('native:updater.error.network'),
    'Нет подключения к интернету. Проверьте сеть и попробуйте снова.'
  );
});

test('updater errors are classified into catalog descriptors and rendered lazily', async () => {
  assert.deepEqual(updaterErrors.updateErrorSpec(new Error('net::ERR_TIMED_OUT')), {
    key: 'native:updater.error.network'
  });
  assert.deepEqual(updaterErrors.updateErrorSpec(new Error('latest.yml not found (404)')), {
    key: 'native:updater.error.noVersion'
  });
  assert.deepEqual(updaterErrors.updateErrorSpec(new Error('sha512 checksum mismatch')), {
    key: 'native:updater.error.checksum'
  });
  assert.deepEqual(updaterErrors.updateErrorSpec(new Error('EACCES: permission denied')), {
    key: 'native:updater.error.permission'
  });
  assert.deepEqual(updaterErrors.updateErrorSpec(null), {
    key: 'native:updater.error.checkFailed'
  });

  const raw = updaterErrors.updateErrorSpec(new Error('Unexpected updater failure XYZ'));
  assert.deepEqual(raw, { raw: 'Unexpected updater failure XYZ' });

  // The same descriptor can be re-rendered later in another language.
  const fakeRu = (key) => 'ru:' + key;
  const fakeEn = (key) => 'en:' + key;
  assert.equal(updaterErrors.renderErrorSpec(raw, fakeRu), 'Unexpected updater failure XYZ');
  assert.equal(updaterErrors.renderErrorSpec({ key: 'native:updater.error.network' }, fakeRu), 'ru:native:updater.error.network');
  assert.equal(updaterErrors.renderErrorSpec({ key: 'native:updater.error.network' }, fakeEn), 'en:native:updater.error.network');

  const i18n = await loadI18nFromDisk({ localesDir: REAL_LOCALES_DIR, locale: 'ru', mode: 'production' });
  assert.equal(
    updaterErrors.renderErrorSpec(updaterErrors.updateErrorSpec(new Error('net::ERR_INTERNET_DISCONNECTED')), i18n.t),
    'Нет подключения к интернету. Проверьте сеть и попробуйте снова.'
  );
  assert.equal(
    updaterErrors.renderErrorSpec({ key: 'native:updater.error.moduleUnavailable' }, i18n.t),
    'Модуль обновлений недоступен в этой сборке.'
  );
});
