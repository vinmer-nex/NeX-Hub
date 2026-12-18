import test from 'node:test';
import assert from 'node:assert/strict';
import IntlMessageFormat from 'intl-messageformat';

import {
  createI18n,
  createTranslator,
  normalizeCatalog,
  parseTranslationKey,
  MissingKeyError,
  TranslationError
} from '../../client/js/i18n/index.mjs';

function catalog(raw) {
  return normalizeCatalog(raw);
}

function makeTranslator(overrides = {}) {
  const ruCommon = catalog({
    greeting: { message: 'Привет', description: 'Приветствие' },
    files: { message: '{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}' },
    select: { message: '{kind, select, folder {Папка} note {Заметка} other {Другое}}' },
    nested: { message: '{kind, select, folder {{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}} other {Нет}}' },
    named: { message: 'Привет, {name}!' }
  });
  const enCommon = catalog({
    greeting: { message: 'Hello' },
    files: { message: '{count, plural, one {# file} other {# files}}' },
    select: { message: '{kind, select, folder {Folder} note {Note} other {Other}}' },
    ordinal: { message: '{pos, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}' }
  });

  const catalogs = overrides.catalogs || {
    ru: { common: ruCommon },
    en: { common: enCommon }
  };
  const chain = overrides.chain || ['ru'];
  const locale = overrides.locale || chain[0];

  return createTranslator({
    catalogs,
    chain,
    locale,
    IntlMessageFormat,
    mode: overrides.mode || 'test',
    onMissing: overrides.onMissing,
    onError: overrides.onError,
    strict: overrides.strict,
    pseudo: overrides.pseudo
  });
}

test('ICU plural works for Russian and English', () => {
  const ru = makeTranslator({ locale: 'ru', chain: ['ru'] });
  assert.equal(ru.t('common:files', { count: 1 }), '1 файл');
  assert.equal(ru.t('common:files', { count: 2 }), '2 файла');
  assert.equal(ru.t('common:files', { count: 5 }), '5 файлов');
  assert.equal(ru.t('common:files', { count: 21 }), '21 файл');
  assert.match(ru.t('common:files', { count: 1.5 }), /^1,5 файла$/);

  const en = makeTranslator({ locale: 'en', chain: ['en'] });
  assert.equal(en.t('common:files', { count: 1 }), '1 file');
  assert.equal(en.t('common:files', { count: 2 }), '2 files');
});

test('select, selectordinal and nested messages use ICU', () => {
  const ru = makeTranslator({ locale: 'ru', chain: ['ru'] });
  assert.equal(ru.t('common:select', { kind: 'note' }), 'Заметка');
  assert.equal(ru.t('common:select', { kind: 'unknown' }), 'Другое');
  assert.equal(ru.t('common:nested', { kind: 'folder', count: 3 }), '3 файла');
  assert.equal(ru.t('common:nested', { kind: 'other', count: 3 }), 'Нет');

  const en = makeTranslator({ locale: 'en', chain: ['en'] });
  assert.equal(en.t('common:ordinal', { pos: 1 }), '1st');
  assert.equal(en.t('common:ordinal', { pos: 2 }), '2nd');
  assert.equal(en.t('common:ordinal', { pos: 3 }), '3rd');
  assert.equal(en.t('common:ordinal', { pos: 4 }), '4th');
  assert.equal(en.t('common:ordinal', { pos: 11 }), '11th');
});

test('namespace prefixes and fallback between catalogs', () => {
  const en = makeTranslator({ locale: 'en', chain: ['en', 'ru'] });
  assert.equal(en.t('common:greeting'), 'Hello');
  // Missing in en, falls back to ru without invoking onMissing.
  assert.equal(en.t('common:named', { name: 'Аня' }), 'Привет, Аня!');
  assert.equal(en.has('common:greeting'), true);
  assert.equal(en.has('common:named'), true);
  assert.equal(en.has('common:missing'), false);
  assert.equal(en.getDescription('common:greeting'), null);
  assert.equal(makeTranslator().getDescription('common:greeting'), 'Приветствие');
});

test('translation key parser enforces namespace and message-key format', () => {
  assert.deepEqual(parseTranslationKey('common:greeting'), {
    namespace: 'common',
    messageKey: 'greeting'
  });
  assert.deepEqual(parseTranslationKey('project-forms:note.text_required-1'), {
    namespace: 'project-forms',
    messageKey: 'note.text_required-1'
  });

  const invalid = [
    '', 'common', 'no-namespace', ':key', 'common:', 'Common:key',
    'bad_namespace:key', 'common:bad:key', 'common:-key', 'common:.key',
    'common:key name', 'common:ключ', null, undefined, 42
  ];
  for (const key of invalid) {
    assert.equal(parseTranslationKey(key), null, 'expected invalid key: ' + String(key));
  }

  const production = makeTranslator({ locale: 'ru', chain: ['ru'], mode: 'production' });
  assert.equal(production.has('common:bad:key'), false);
  assert.equal(production.getDescription('common:bad:key'), null);
  assert.equal(production.t('common:bad:key'), 'common:bad:key');
  assert.equal(production.t('Bad:key'), 'Bad:key');
});

test('t() rejects non-object params with INVALID_PARAMS', () => {
  const ru = makeTranslator({ locale: 'ru', chain: ['ru'] });
  for (const params of [null, [], 'text', 42, true, () => {}]) {
    assert.throws(
      () => ru.t('common:greeting', params),
      (error) => error instanceof TranslationError &&
        error.code === 'INVALID_PARAMS' &&
        /common:greeting/.test(error.message)
    );
  }
  assert.equal(ru.t('common:greeting'), 'Привет');
});

test('missing keys: production returns key, dev/test throws, onMissing is visible', () => {
  const missingCalls = [];
  const production = makeTranslator({
    locale: 'ru',
    chain: ['ru'],
    mode: 'production',
    onMissing: (info) => { missingCalls.push(info); }
  });
  assert.equal(production.t('common:missing.key'), 'common:missing.key');
  assert.equal(missingCalls.length, 1);
  assert.equal(missingCalls[0].key, 'common:missing.key');
  assert.equal(missingCalls[0].locale, 'ru');
  assert.equal(missingCalls[0].reason, 'missing-key');

  // Invalid key format is handled by the same safe path.
  assert.equal(production.t('no-namespace'), 'no-namespace');
  assert.equal(missingCalls[1].reason, 'invalid-key');

  const devCalls = [];
  const development = makeTranslator({
    locale: 'ru',
    chain: ['ru'],
    mode: 'test',
    onMissing: (info) => { devCalls.push(info); }
  });
  assert.throws(
    () => development.t('common:missing.key'),
    (error) => error instanceof MissingKeyError && error.code === 'MISSING_KEY'
  );
  assert.equal(devCalls.length, 1);

  const replacement = makeTranslator({
    locale: 'ru',
    chain: ['ru'],
    mode: 'test',
    onMissing: () => 'Замена'
  });
  assert.equal(replacement.t('common:missing.key'), 'Замена');
});

test('ICU compile errors do not break the translator or the screen', () => {
  const errors = [];
  const translator = makeTranslator({
    locale: 'ru',
    chain: ['ru'],
    mode: 'development',
    catalogs: {
      ru: {
        common: catalog({
          broken: { message: '{count, plural, one {один}' },
          fine: { message: 'Всё хорошо' }
        })
      }
    },
    onError: (info) => { errors.push(info); }
  });

  assert.equal(translator.t('common:broken', { count: 1 }), 'common:broken');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].type, 'compile');
  assert.equal(errors[0].key, 'common:broken');
  // The rest of the screen keeps translating.
  assert.equal(translator.t('common:fine'), 'Всё хорошо');
});

test('format errors (missing parameter) return a safe replacement and report onError', () => {
  const errors = [];
  const translator = makeTranslator({
    locale: 'ru',
    chain: ['ru'],
    mode: 'production',
    onError: (info) => { errors.push(info); }
  });
  assert.equal(translator.t('common:named'), 'common:named');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].type, 'format');
  assert.equal(translator.t('common:named', { name: 'Мир' }), 'Привет, Мир!');
});

test('pseudo-locale distorts only formatted results and is dev-only', () => {
  const normal = makeTranslator({ locale: 'ru', chain: ['ru'], mode: 'development' });
  const pseudo = makeTranslator({ locale: 'ru', chain: ['ru'], mode: 'development', pseudo: true });
  const normalText = normal.t('common:files', { count: 2 });
  const pseudoText = pseudo.t('common:files', { count: 2 });

  assert.equal(normalText, '2 файла');
  assert.notEqual(pseudoText, normalText);
  assert.ok(pseudoText.length > normalText.length);
  assert.ok(pseudoText.includes('2'));
  assert.equal(/[{}]/.test(pseudoText), false);
  // Messages with select/plural still resolve through ICU before distortion.
  const pseudoNested = pseudo.t('common:nested', { kind: 'folder', count: 5 });
  assert.ok(pseudoNested.includes('5'));
  assert.notEqual(pseudoNested, normal.t('common:nested', { kind: 'folder', count: 5 }));

  assert.throws(
    () => makeTranslator({ locale: 'ru', chain: ['ru'], mode: 'production', pseudo: true }),
    (error) => error instanceof TranslationError && error.code === 'PSEUDO_IN_PRODUCTION'
  );
});

test('createI18n builds a synchronous facade with format and metadata', () => {
  const manifest = {
    sourceLocale: 'ru',
    fallbackLocale: 'ru',
    locales: [{ code: 'ru', nativeName: 'Русский', dir: 'ltr' }],
    namespaces: ['common']
  };
  const i18n = createI18n({
    manifest,
    catalogs: { ru: { common: catalog({ save: { message: 'Сохранить' } }) } },
    chain: ['ru'],
    locale: 'ru',
    IntlMessageFormat,
    mode: 'production'
  });
  assert.equal(i18n.locale, 'ru');
  assert.equal(i18n.dir, 'ltr');
  assert.equal(i18n.pseudo, false);
  assert.equal(i18n.t('common:save'), 'Сохранить');
  assert.equal(typeof i18n.format.formatDate, 'function');
  assert.equal(i18n.format.formatNumber(1234.5, { maximumFractionDigits: 1 }) !== '', true);
});
