import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { fixturePath, REAL_LOCALES_DIR, ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { lintCatalogs, parseJsonWithDuplicates } = require('../../scripts/i18n-check.js');

test('duplicate JSON keys are detected before JSON.parse overwrites them', () => {
  const parsed = parseJsonWithDuplicates('{"a": 1, "b": {"x": 1, "x": 2}, "a": 3}', 'fixture.json');
  assert.deepEqual(parsed.duplicates.map((item) => item.path), ['b.x', 'a']);
  assert.equal(parsed.value.a, 3);

  assert.throws(
    () => parseJsonWithDuplicates('{"a": }', 'fixture.json'),
    (error) => error.code === 'JSON_SYNTAX' && /fixture\.json/.test(error.message)
  );
});

test('valid catalog fixture passes default lint', async () => {
  const result = await lintCatalogs({ localesDir: fixturePath('lint', 'valid', 'locales') });
  assert.deepEqual(result.errors, []);
  assert.equal(result.stats.locales, 2);
  assert.equal(result.stats.namespaces, 1);
  assert.equal(result.stats.files, 2);
  assert.equal(result.stats.keys.ru, 3);
  assert.equal(result.stats.keys.en, 2);
});

test('missing English key is allowed by default and fails with --require-complete', async () => {
  const dir = fixturePath('lint', 'incomplete', 'locales');
  const normal = await lintCatalogs({ localesDir: dir });
  assert.deepEqual(normal.errors, []);

  const strict = await lintCatalogs({ localesDir: dir, requireComplete: true });
  assert.equal(strict.errors.length, 1);
  assert.equal(strict.errors[0].code, 'MISSING_KEY');
  assert.equal(strict.errors[0].key, 'common:b');
});

test('invalid fixtures report duplicates, empty messages, ICU, descriptions and parity errors', async () => {
  const result = await lintCatalogs({ localesDir: fixturePath('lint', 'invalid', 'locales') });
  const codes = new Set(result.errors.map((error) => error.code));
  for (const expected of [
    'DUPLICATE_KEY', 'EMPTY_MESSAGE', 'ICU_SYNTAX', 'DESCRIPTION_INVALID',
    'DESCRIPTION_NOT_ALLOWED', 'PARAM_MISMATCH', 'EXTRA_KEY', 'JSON_SYNTAX'
  ]) {
    assert.equal(codes.has(expected), true, 'expected error code ' + expected + ', got ' + [...codes].join(', '));
  }

  const mismatch = result.errors.find((error) => error.code === 'PARAM_MISMATCH');
  assert.equal(mismatch.key, 'common:ok');
  assert.deepEqual(mismatch.expected, ['count']);
  assert.deepEqual(mismatch.actual, ['count', 'extra']);

  const syntax = result.errors.find((error) => error.code === 'JSON_SYNTAX');
  assert.equal(syntax.file, 'ru/broken.json');
});

test('linter reports missing and extra catalog files and broken manifests', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexhub-lint-'));
  try {
    fs.mkdirSync(path.join(dir, 'ru'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'en'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      sourceLocale: 'ru',
      fallbackLocale: 'ru',
      locales: [
        { code: 'ru', nativeName: 'Русский' },
        { code: 'en', nativeName: 'English' }
      ],
      namespaces: ['common']
    }), 'utf8');
    fs.writeFileSync(path.join(dir, 'ru', 'common.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(dir, 'ru', 'extra.json'), '{}', 'utf8');
    const result = await lintCatalogs({ localesDir: dir });
    const codes = result.errors.map((error) => error.code);
    assert.ok(codes.includes('MISSING_FILE'));
    assert.ok(codes.includes('EXTRA_FILE'));

    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"sourceLocale":"ru",', 'utf8');
    const broken = await lintCatalogs({ localesDir: dir });
    assert.ok(broken.errors.some((error) => error.code === 'MANIFEST_INVALID'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repository catalogs pass i18n:check; completeness is a stage 15 release gate', async () => {
  const result = await lintCatalogs({ localesDir: REAL_LOCALES_DIR });
  assert.deepEqual(result.errors, []);

  // Английский каталог заполняется на этапе 15, поэтому полный паритет
  // проверяется флагом --require-complete в релизных воротах, а не здесь.
  const complete = await lintCatalogs({ localesDir: REAL_LOCALES_DIR, requireComplete: true });
  assert.equal(complete.errors.every((error) => error.code === 'MISSING_KEY'), true);
});

test('i18n-check CLI works on fixtures and returns proper exit codes', () => {
  const cli = path.join(ROOT, 'scripts', 'i18n-check.js');
  const ok = spawnSync(process.execPath, [cli, '--locales-dir', fixturePath('lint', 'valid', 'locales'), '--json'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).errors.length, 0);

  const bad = spawnSync(process.execPath, [cli, '--locales-dir', fixturePath('lint', 'invalid', 'locales'), '--json'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.ok(JSON.parse(bad.stdout).errors.length > 0);
});
