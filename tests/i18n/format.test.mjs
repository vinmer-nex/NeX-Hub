import test from 'node:test';
import assert from 'node:assert/strict';
import IntlMessageFormat from 'intl-messageformat';

import {
  createFormatters,
  createI18n,
  INVALID_FALLBACK,
  normalizeCatalog
} from '../../client/js/i18n/index.mjs';

test('date-only strings stay calendar dates and are not shifted from UTC', () => {
  const ru = createFormatters('ru');
  const expected = new Intl.DateTimeFormat('ru', {
    year: 'numeric', month: 'short', day: 'numeric'
  }).format(new Date(2026, 11, 31));

  assert.equal(ru.formatDate('2026-12-31'), expected);
  assert.equal(ru.formatDateOnly('2026-12-31'), expected);
  assert.ok(ru.formatDate('2026-12-31').includes('2026'));
  assert.ok(ru.formatDate('2026-12-31').includes('31'));

  // A moment with a zone is shown in the local timezone.
  const isoMoment = '2026-12-31T23:30:00Z';
  const expectedMoment = new Intl.DateTimeFormat('ru', {
    dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(isoMoment));
  assert.equal(ru.formatDateTime(isoMoment), expectedMoment);

  // Around midnight near the end of the year.
  const localMidnight = new Date(2026, 0, 1, 0, 5, 0);
  const expectedLocal = new Intl.DateTimeFormat('ru', {
    year: 'numeric', month: 'short', day: 'numeric'
  }).format(localMidnight);
  assert.equal(ru.formatDate(localMidnight), expectedLocal);
  assert.ok(ru.formatDate('2026-01-01').includes('2026'));
});

test('invalid dates never produce Invalid Date', () => {
  const ru = createFormatters('ru');
  const invalidValues = [
    'not-a-date', '', null, undefined, NaN, Infinity, {}, [], new Date('invalid'),
    '2026-02-31', '2026-13-01'
  ];
  for (const value of invalidValues) {
    assert.equal(ru.formatDate(value), INVALID_FALLBACK);
    assert.equal(ru.formatTime(value), INVALID_FALLBACK);
    assert.equal(ru.formatDateTime(value), INVALID_FALLBACK);
    assert.equal(ru.formatDateOnly(value), INVALID_FALLBACK);
    assert.ok(!ru.formatDate(value).includes('Invalid Date'));
  }
  assert.equal(ru.formatDate('bad', { fallback: '' }), '');
  assert.equal(ru.formatDate('bad', { fallback: 'н/д' }), 'н/д');
});

test('relative time uses Intl.RelativeTimeFormat and supports injected now', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const ru = createFormatters('ru');
  const en = createFormatters('en');

  assert.equal(
    ru.formatRelativeTime(now - 5 * 60 * 1000, { now }),
    new Intl.RelativeTimeFormat('ru', { numeric: 'auto', style: 'long' }).format(-5, 'minute')
  );
  assert.equal(ru.formatRelativeTime(now - 5 * 60 * 1000, { now }), '5 минут назад');
  assert.equal(en.formatRelativeTime(now - 5 * 60 * 1000, { now }), '5 minutes ago');
  assert.equal(
    ru.formatRelativeTime(now + 2 * 24 * 60 * 60 * 1000, { now }),
    new Intl.RelativeTimeFormat('ru', { numeric: 'auto', style: 'long' }).format(2, 'day')
  );
  assert.equal(
    en.formatRelativeTime(now - 3 * 60 * 60 * 1000, { now }),
    '3 hours ago'
  );

  // Explicit unit and numeric modes.
  assert.equal(
    ru.formatRelativeTime(now - 24 * 60 * 60 * 1000, { now, unit: 'day', numeric: 'always' }),
    '1 день назад'
  );
  assert.equal(
    ru.formatRelativeTime(now - 24 * 60 * 60 * 1000, { now, unit: 'day' }),
    'вчера'
  );
  assert.equal(
    ru.formatRelativeTime(new Date(now - 10 * 60 * 1000), { now: new Date(now) }),
    '10 минут назад'
  );
  assert.equal(ru.formatRelativeTime(now, { now: 'not-a-date' }), INVALID_FALLBACK);
  assert.equal(ru.formatRelativeTime('not-a-date', { now }), INVALID_FALLBACK);
  assert.equal(ru.formatRelativeTime(now, { now, unit: 'bogus' }), INVALID_FALLBACK);
});

test('relative time promotes the unit at rounding boundaries and respects explicit units', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const ru = createFormatters('ru');
  const en = createFormatters('en');
  const enAuto = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'long' });
  const ruAuto = new Intl.RelativeTimeFormat('ru', { numeric: 'auto', style: 'long' });

  assert.equal(en.formatRelativeTime(now - 59.6 * 1000, { now }), enAuto.format(-1, 'minute'));
  assert.equal(en.formatRelativeTime(now - 59.6 * 60 * 1000, { now }), enAuto.format(-1, 'hour'));
  assert.equal(en.formatRelativeTime(now + 59.6 * 60 * 1000, { now }), enAuto.format(1, 'hour'));
  assert.equal(en.formatRelativeTime(now - 23.6 * 60 * 60 * 1000, { now }), enAuto.format(-1, 'day'));
  assert.equal(en.formatRelativeTime(now - 6.6 * 24 * 60 * 60 * 1000, { now }), enAuto.format(-1, 'week'));
  assert.equal(ru.formatRelativeTime(now - 59.6 * 60 * 1000, { now }), ruAuto.format(-1, 'hour'));

  // An explicit unit is never auto-promoted.
  assert.equal(
    en.formatRelativeTime(now - 59.6 * 60 * 1000, { now, unit: 'minute' }),
    enAuto.format(-60, 'minute')
  );
});

test('numbers, percents and lists are localized via Intl with safe invalid handling', () => {
  const ru = createFormatters('ru');
  const en = createFormatters('en');
  const numberOptions = { maximumFractionDigits: 1 };

  assert.equal(
    ru.formatNumber(1234567.89, numberOptions),
    new Intl.NumberFormat('ru', numberOptions).format(1234567.89)
  );
  assert.equal(
    en.formatNumber(1234567.89, numberOptions),
    new Intl.NumberFormat('en', numberOptions).format(1234567.89)
  );
  assert.equal(
    ru.formatPercent(0.25),
    new Intl.NumberFormat('ru', { style: 'percent' }).format(0.25)
  );
  assert.equal(
    en.formatPercent(0.125, { maximumFractionDigits: 1 }),
    new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 }).format(0.125)
  );
  assert.equal(ru.formatNumber('abc'), INVALID_FALLBACK);
  assert.equal(ru.formatNumber(NaN), INVALID_FALLBACK);
  assert.equal(ru.formatNumber(Infinity), INVALID_FALLBACK);
  assert.equal(ru.formatPercent(null), INVALID_FALLBACK);
  assert.equal(ru.formatNumber('42.5', { maximumFractionDigits: 1 }), new Intl.NumberFormat('ru', numberOptions).format(42.5));

  assert.equal(
    ru.formatList(['Аня', 'Борис', 'Вика']),
    new Intl.ListFormat('ru', { style: 'long', type: 'conjunction' }).format(['Аня', 'Борис', 'Вика'])
  );
  assert.equal(
    en.formatList(['A', 'B', 'C'], { type: 'disjunction' }),
    new Intl.ListFormat('en', { style: 'long', type: 'disjunction' }).format(['A', 'B', 'C'])
  );
  assert.equal(ru.formatList([]), '');
  assert.equal(ru.formatList('not an array'), INVALID_FALLBACK);
});

test('collation uses Intl.Collator and first day of week comes from locale rules', () => {
  const ru = createFormatters('ru');
  const enUS = createFormatters('en-US');

  const words = ['ёлка', 'ель', 'яблоко', 'арбуз'];
  const collator = new Intl.Collator('ru');
  assert.deepEqual(ru.sort(words), words.slice().sort((a, b) => collator.compare(a, b)));
  assert.equal(Math.sign(ru.compare('ель', 'ёлка')), Math.sign(collator.compare('ель', 'ёлка')));
  assert.ok(ru.collator instanceof Intl.Collator);

  assert.equal(ru.firstDayOfWeek, 1);
  assert.equal(enUS.firstDayOfWeek, 7);
  assert.deepEqual(ru.getWeekInfo(), ru.weekInfo);
  assert.equal(typeof ru.weekInfo.minimalDays, 'number');
});

test('pseudo-locale wraps format outputs only in dev/test', () => {
  const manifest = {
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [{ code: 'ru', nativeName: 'Русский' }],
    namespaces: ['common']
  };
  const options = {
    manifest,
    catalogs: { ru: { common: normalizeCatalog({ hi: { message: 'Привет' } }) } },
    chain: ['ru'],
    locale: 'ru',
    IntlMessageFormat,
    mode: 'development'
  };
  const normal = createI18n(options);
  const pseudo = createI18n({ ...options, pseudo: true });

  assert.notEqual(pseudo.t('common:hi'), normal.t('common:hi'));
  const normalDate = normal.format.formatDate('2026-12-31');
  const pseudoDate = pseudo.format.formatDate('2026-12-31');
  assert.notEqual(pseudoDate, normalDate);
  assert.ok(pseudoDate.includes('2026'));
  // Non-string APIs stay unchanged.
  assert.equal(pseudo.format.firstDayOfWeek, normal.format.firstDayOfWeek);
  assert.equal(pseudo.format.formatNumber(1234) !== '', true);
  assert.ok(!normal.format.formatDate('bad').includes('Invalid Date'));
});
