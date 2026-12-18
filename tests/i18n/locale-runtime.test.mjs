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
  initialLanguageFor
} = require('../../electron/i18n-locale.js');

test('language modes are fixed to ru/en with ru as default and fallback', () => {
  assert.deepEqual(LANGUAGE_MODES.slice(), ['ru', 'en']);
  assert.equal(DEFAULT_LANGUAGE_MODE, 'ru');
  assert.equal(FALLBACK_LOCALE, 'ru');
  assert.equal(Object.isFrozen(LANGUAGE_MODES), true);
});

test('normalizeLanguageMode rejects unknown, missing and legacy values', () => {
  assert.equal(normalizeLanguageMode('ru'), 'ru');
  assert.equal(normalizeLanguageMode('en'), 'en');
  assert.equal(normalizeLanguageMode('system'), 'ru');
  assert.equal(normalizeLanguageMode('fr'), 'ru');
  assert.equal(normalizeLanguageMode(null), 'ru');
  assert.equal(normalizeLanguageMode(undefined), 'ru');
  assert.equal(normalizeLanguageMode(''), 'ru');
  assert.equal(isLanguageMode('ru'), true);
  assert.equal(isLanguageMode('en'), true);
  assert.equal(isLanguageMode('system'), false);
  assert.equal(isLanguageMode('de'), false);
  assert.equal(isLanguageMode(''), false);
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

test('initialLanguageFor detects a shipped language once from the system locale', () => {
  assert.equal(initialLanguageFor('en-US'), 'en');
  assert.equal(initialLanguageFor('EN-us'), 'en');
  assert.equal(initialLanguageFor('en'), 'en');
  assert.equal(initialLanguageFor('ru-RU'), 'ru');
  assert.equal(initialLanguageFor('ru'), 'ru');
  assert.equal(initialLanguageFor('de-DE'), 'ru');
  assert.equal(initialLanguageFor('zh-Hans-CN'), 'ru');
  assert.equal(initialLanguageFor(''), 'ru');
  assert.equal(initialLanguageFor(null), 'ru');
  assert.equal(initialLanguageFor(undefined), 'ru');
});
