import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { fixturePath, ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const {
  scanJs,
  scanHtml,
  runScan,
  loadAllowlist,
  parseArgs,
  INTENTIONAL_CYRILLIC_FILES
} = require('../../scripts/i18n-scan.js');

test('JS scanner finds Cyrillic literals but ignores comments and regex literals', () => {
  const file = path.join(fixturePath('scan', 'sample.js'));
  const text = fs.readFileSync(file, 'utf8');
  const violations = scanJs(text, 'tests/i18n/fixtures/scan/sample.js');
  const texts = violations.map((item) => item.text);

  assert.ok(texts.includes('Привет'));
  assert.ok(texts.includes('Значение:'));
  assert.ok(texts.includes('вложенная строка'));
  assert.ok(texts.includes('строка'));
  assert.ok(texts.includes('вторая'));
  // Escaped Cyrillic is decoded and detected.
  assert.ok(violations.some((item) => item.line === 6 && item.text === 'Привет'));
  // Comments and regex are ignored.
  assert.equal(violations.some((item) => /Комментарий|Блочный/.test(item.text)), false);
  assert.equal(violations.some((item) => item.text.includes('а-яА-Я')), false);
  assert.equal(violations.some((item) => item.text === 'Hello'), false);
  assert.equal(violations.some((item) => item.text.includes('example.com')), false);

  const bad = violations.find((item) => item.text === 'Привет');
  assert.equal(bad.line, 4);
  assert.equal(bad.kind, 'js-string');
});

test('HTML scanner checks text and attributes, ignores comments/styles, scans inline scripts', () => {
  const file = fixturePath('scan', 'sample.html');
  const text = fs.readFileSync(file, 'utf8');
  const violations = scanHtml(text, 'tests/i18n/fixtures/scan/sample.html');
  const texts = violations.map((item) => item.text);

  assert.ok(texts.some((item) => item.includes('Заголовок')));
  assert.ok(texts.includes('Кнопка'));
  assert.ok(texts.includes('Действие'));
  assert.ok(texts.includes('Нажми меня'));
  assert.ok(violations.some((item) => item.kind === 'html-attr'));
  assert.ok(violations.some((item) => item.text.includes('«Текст»') && item.kind === 'html-text'));

  const inline = violations.find((item) => item.text === 'Скрипт');
  assert.ok(inline);
  assert.equal(inline.kind, 'js-string');
  assert.equal(inline.line, 13);
  assert.equal(violations.some((item) => /Комментарий/.test(item.text)), false);
  assert.equal(violations.some((item) => /Технический/.test(item.text)), false);
  assert.equal(violations.some((item) => item.text === 'ru'), false);
});

test('scan allowlist suppresses explicit exceptions and requires a reason', () => {
  const targets = [
    fixturePath('scan', 'sample.js'),
    fixturePath('scan', 'sample.html')
  ];
  const result = runScan({
    targets,
    allowlistPath: fixturePath('scan', 'allowlist.json')
  });

  assert.equal(result.filesScanned, 2);
  assert.ok(result.allowed.length >= 3);
  for (const item of result.allowed) {
    assert.ok(item.reason && item.reason.length > 0);
  }
  assert.equal(result.violations.some((item) => item.text === 'Привет'), false);
  assert.equal(result.violations.some((item) => item.text === 'Скрипт'), false);
  assert.ok(result.violations.some((item) => item.text === 'Нажми меня'));

  assert.throws(
    () => runScan({
      targets,
      allowlistPath: fixturePath('scan', 'bad-allowlist.json')
    }),
    /reason/
  );
  assert.throws(
    () => loadAllowlist(fixturePath('scan', 'bad-allowlist.json')),
    /reason/
  );
});

test('HTML scanner does not rewind to an earlier script or style closing tag', () => {
  const html = [
    '<!DOCTYPE html>',
    '<html><head>',
    '  <style>.a { color: red; }</style>',
    '  <script>const early = "Ранний";</script>',
    '</head><body>',
    '  <p>Текст</p>',
    '  <script>const later = "Поздний";</script>',
    '  <style>.b { color: blue; }</style>',
    '  <script>const last = "Последний";</script>',
    '</body></html>'
  ].join('\n');
  const violations = scanHtml(html, 'inline.html');
  const texts = violations.map((item) => item.text);
  assert.ok(texts.includes('Ранний'));
  assert.ok(texts.includes('Поздний'));
  assert.ok(texts.includes('Последний'));
  assert.ok(texts.includes('Текст'));
  assert.equal(violations.filter((item) => item.text === 'Ранний').length, 1);
  const later = violations.find((item) => item.text === 'Поздний');
  assert.equal(later.line, 7);
});

test('scanner ignores technical/vendor/node_modules directories by default', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexhub-scan-'));
  try {
    fs.writeFileSync(path.join(dir, 'ok.js'), "const text = 'Привет';\n", 'utf8');
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'bad.js'), "const text = 'Библиотека';\n", 'utf8');
    fs.mkdirSync(path.join(dir, 'locales'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'locales', 'ru.js'), "const text = 'Каталог';\n", 'utf8');
    const result = runScan({ targets: [dir], allowlistPath: null });
    assert.equal(result.filesScanned, 1);
    assert.equal(result.violations.length, 1);
    assert.ok(result.violations[0].file.endsWith('ok.js'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scanner skips documented non-UI Cyrillic files such as pseudo character maps', () => {
  const entry = INTENTIONAL_CYRILLIC_FILES.get('client/js/i18n/pseudo.mjs');
  assert.ok(entry && /pseudo-localization/i.test(entry));

  const result = runScan({
    targets: [path.join(ROOT, 'client', 'js', 'i18n', 'pseudo.mjs')],
    allowlistPath: null
  });
  assert.equal(result.filesScanned, 0);
  assert.equal(result.violations.length, 0);
});

test('scanner CLI parses arguments and reports fixture output', () => {
  const parsed = parseArgs(['--json', '--allowlist', 'custom.json', 'client/a.js', 'client/b.js']);
  assert.equal(parsed.json, true);
  assert.equal(parsed.allowlistPath, path.resolve('custom.json'));
  assert.deepEqual(parsed.targets, ['client/a.js', 'client/b.js']);
  assert.throws(() => parseArgs(['--wat']), /Unknown argument/);

  const result = runScan({
    targets: [fixturePath('scan', 'sample.html')],
    allowlistPath: null
  });
  assert.ok(result.violations.length > 0);
  assert.equal(result.filesScanned, 1);
  assert.equal(path.basename(result.violations[0].file), 'sample.html');
});
