import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import IntlMessageFormat from 'intl-messageformat';

import { createI18n } from '../../client/js/i18n/index.mjs';
import { createLocaleFormatHelpers } from '../../client/js/utils/locale-format.mjs';
import { REAL_LOCALES_DIR } from './helpers.mjs';

const MANIFEST = {
  sourceLocale: 'ru',
  fallbackLocale: 'ru',
  locales: [
    { code: 'ru', nativeName: 'Русский', dir: 'ltr' },
    { code: 'en', nativeName: 'English', dir: 'ltr' }
  ],
  namespaces: ['common', 'widgets']
};

function readCatalog(locale, namespace) {
  const file = path.join(REAL_LOCALES_DIR, locale, namespace + '.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function catalogsFor(locale) {
  const catalogs = {};
  catalogs[locale] = {
    common: readCatalog(locale, 'common'),
    widgets: readCatalog(locale, 'widgets')
  };
  return catalogs;
}

function makeI18n(locale, catalogs) {
  return createI18n({
    manifest: MANIFEST,
    catalogs,
    chain: [locale, 'ru'],
    locale,
    IntlMessageFormat,
    mode: 'test',
    onMissing: (info) => (info && info.key ? String(info.key) : ''),
    onError: (info) => (info && info.key ? String(info.key) : '')
  });
}

function realHelpers(locale = 'ru') {
  const i18n = makeI18n(locale, catalogsFor(locale));
  return {
    i18n,
    helpers: createLocaleFormatHelpers(() => i18n)
  };
}

// English stand-in for the live-switch test. Stage 15 owns the real en
// catalogs, so the test supplies only the keys the shared helpers read.
const EN_COMMON = {
  'time.justNow': { message: 'Just now' },
  'time.justNowLower': { message: 'just now' },
  'date.today': { message: 'Today' },
  'date.yesterday': { message: 'Yesterday' },
  'fileSize.bytes': { message: '{value} B' },
  'fileSize.kb': { message: '{value} KB' },
  'fileSize.mb': { message: '{value} MB' },
  'fileSize.gb': { message: '{value} GB' }
};

test('date-only values stay calendar dates and do not shift because of UTC', () => {
  const { helpers } = realHelpers('ru');
  const now = new Date(2026, 11, 15, 12, 0, 0).getTime();
  const sameYear = new Intl.DateTimeFormat('ru', {
    day: 'numeric',
    month: 'short'
  }).format(new Date(2026, 11, 31));

  assert.equal(helpers.formatDate('2026-12-31', now), sameYear);
  assert.equal(helpers.formatDateAbsolute('2026-12-31', now), sameYear);

  // A date-only value from another year keeps the year.
  const otherYear = new Intl.DateTimeFormat('ru', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(new Date(2026, 11, 31));
  assert.equal(
    helpers.formatDate('2026-12-31', new Date(2025, 5, 1, 12, 0, 0).getTime()),
    otherYear
  );

  assert.equal(helpers.formatDateFull('2026-12-31'), new Intl.DateTimeFormat('ru', {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(new Date(2026, 11, 31)));

  // A date-only value in the current year omits the year, exactly like before.
  const shortExpected = new Intl.DateTimeFormat('ru', {
    day: 'numeric',
    month: 'short'
  }).format(new Date(2026, 0, 2));
  assert.equal(helpers.formatDate('2026-01-02', now), shortExpected);

  // New Year's midnight is still the same calendar day even when the caller's
  // clock is late in the previous year.
  const newYear = new Intl.DateTimeFormat('ru', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(new Date(2026, 0, 1));
  assert.equal(
    helpers.formatDate('2026-01-01', new Date(2025, 11, 31, 23, 30, 0).getTime()),
    newYear
  );
});

test('legacy relative helpers use ICU and accept an injected now', () => {
  const { helpers } = realHelpers('ru');
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);

  assert.equal(helpers.formatRelativeTime(now - 5 * 60 * 1000, now), '5 минут назад');
  assert.equal(helpers.formatRelativeTime(now - 30 * 1000, now), 'только что');
  assert.equal(helpers.formatRelativeTime(now - 3 * 60 * 60 * 1000, now), '3 часа назад');
  assert.equal(helpers.formatRelativeTime(now - 2 * 24 * 60 * 60 * 1000, now), '2 дня назад');

  assert.equal(helpers.formatDate(now - 30 * 1000, now), 'Только что');
  assert.equal(helpers.formatDate(now - 5 * 60 * 1000, now), '5 мин. назад');
  assert.equal(helpers.formatDateShort(now - 3 * 60 * 60 * 1000, now), 'Сегодня');
  assert.equal(helpers.formatDateShort(now - 25 * 60 * 60 * 1000, now), 'Вчера');
});

test('live language switch changes shared formatting without reload', () => {
  let active = makeI18n('ru', catalogsFor('ru'));
  const helpers = createLocaleFormatHelpers(() => active);
  const now = new Date(2026, 11, 15, 12, 0, 0).getTime();

  const ruDate = helpers.formatDate('2026-12-31', now);
  assert.equal(helpers.formatFileSize(1536), '1,5 КБ');

  active = makeI18n('en', { en: { common: EN_COMMON } });

  assert.equal(helpers.formatDate('2026-12-31', now), new Intl.DateTimeFormat('en', {
    day: 'numeric',
    month: 'short'
  }).format(new Date(2026, 11, 31)));
  assert.notEqual(helpers.formatDate('2026-12-31', now), ruDate);
  assert.equal(helpers.formatFileSize(1536), '1.5 KB');
  assert.equal(helpers.formatRelativeTime(now - 30 * 1000, now), 'just now');
  assert.equal(helpers.formatDate(now - 30 * 1000, now), 'Just now');
});

test('file sizes use ICU catalog units and reach gigabytes', () => {
  const { helpers } = realHelpers('ru');

  assert.equal(helpers.formatFileSize(0), '0 Б');
  assert.equal(helpers.formatFileSize(512), '512 Б');
  assert.equal(helpers.formatFileSize(1536), '1,5 КБ');
  assert.equal(helpers.formatFileSize(2 * 1024 * 1024), '2,0 МБ');
  assert.equal(helpers.formatFileSize(1.5 * 1024 * 1024 * 1024), '1,50 ГБ');
});

test('invalid input falls back safely and an empty facade never throws', () => {
  const { helpers } = realHelpers('ru');

  assert.equal(helpers.formatDate('not-a-date'), 'not-a-date');
  assert.equal(helpers.formatDateShort('not-a-date'), 'not-a-date');
  assert.equal(helpers.formatDateFull('not-a-date'), 'not-a-date');
  assert.equal(helpers.formatRelativeTime('not-a-date'), '');
  assert.equal(helpers.formatFileSize('not-a-number'), '0 Б');
  assert.equal(helpers.formatDate(''), '');
  assert.equal(helpers.formatRelativeTime(null), '');

  const empty = createLocaleFormatHelpers(() => null);
  assert.equal(empty.formatDate('2026-12-31'), '2026-12-31');
  assert.equal(empty.formatRelativeTime(Date.now()), '');
  assert.equal(empty.formatFileSize(1536), '1.5 KB');
});

test('catalogs contain every key the shared helpers read', () => {
  const common = readCatalog('ru', 'common');
  const keys = [
    'time.justNow',
    'time.justNowLower',
    'date.today',
    'date.yesterday',
    'fileSize.bytes',
    'fileSize.kb',
    'fileSize.mb',
    'fileSize.gb'
  ];

  for (const key of keys) {
    assert.equal(typeof common[key], 'object', 'missing common:' + key);
    assert.equal(typeof common[key].message, 'string', 'common:' + key + ' has no message');
  }
});
