import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  LANGUAGE_MODES,
  DEFAULT_LANGUAGE_MODE,
  FALLBACK_LOCALE,
  isLanguageMode,
  normalizeLanguageMode,
  baseLanguage,
  requestedLocaleFor
} = require('../../electron/i18n-locale.js');

test('language modes are fixed to system/ru/en with system as default', () => {
  assert.deepEqual(LANGUAGE_MODES.slice(), ['system', 'ru', 'en']);
  assert.equal(DEFAULT_LANGUAGE_MODE, 'system');
  assert.equal(FALLBACK_LOCALE, 'ru');
});

test('normalizeLanguageMode rejects unknown values', () => {
  assert.equal(normalizeLanguageMode('ru'), 'ru');
  assert.equal(normalizeLanguageMode('en'), 'en');
  assert.equal(normalizeLanguageMode('system'), 'system');
  assert.equal(normalizeLanguageMode('fr'), 'system');
  assert.equal(normalizeLanguageMode(null), 'system');
  assert.equal(normalizeLanguageMode(''), 'system');
  assert.equal(isLanguageMode('de'), false);
});

test('baseLanguage handles region, underscore and garbage tags', () => {
  assert.equal(baseLanguage('en-US'), 'en');
  assert.equal(baseLanguage('ru_RU'), 'ru');
  assert.equal(baseLanguage('EN'), 'en');
  assert.equal(baseLanguage('zh-Hans-CN'), 'zh');
  assert.equal(baseLanguage(''), '');
  assert.equal(baseLanguage('123'), '');
  assert.equal(baseLanguage(null), '');
});

test('requestedLocaleFor maps system locale to a language fallback', () => {
  assert.equal(requestedLocaleFor('ru', 'en-US'), 'ru');
  assert.equal(requestedLocaleFor('en', 'ru-RU'), 'en');
  assert.equal(requestedLocaleFor('system', 'en-US'), 'en');
  assert.equal(requestedLocaleFor('system', 'ru-RU'), 'ru');
  assert.equal(requestedLocaleFor('system', 'de-DE'), 'de');
  assert.equal(requestedLocaleFor('system', ''), 'ru');
  assert.equal(requestedLocaleFor('unknown', 'de-DE'), 'de');
});
