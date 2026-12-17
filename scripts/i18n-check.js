'use strict';

/**
 * Locale catalog linter.
 *
 * Checks manifest consistency, JSON syntax, duplicate keys, entry shape, empty
 * messages, description rules, ICU syntax and key/parameter parity between ru
 * and other locales.
 *
 * Usage:
 *   node scripts/i18n-check.js
 *   node scripts/i18n-check.js --require-complete
 *   node scripts/i18n-check.js --locales-dir <dir> --json
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const DEFAULT_LOCALES_DIR = path.join(ROOT, 'client', 'locales');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strict JSON parser that also reports duplicate object keys, which
 * JSON.parse() silently overwrites.
 */
function parseJsonWithDuplicates(text, file) {
  const clean = String(text).replace(/^\uFEFF/, '');
  const duplicates = [];
  let index = 0;

  function location(pos) {
    let line = 1;
    let col = 1;
    for (let i = 0; i < pos && i < clean.length; i++) {
      if (clean[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
    }
    return line + ':' + col;
  }

  function fail(message, pos = index) {
    const error = new Error(file + ' (' + location(pos) + '): ' + message);
    error.code = 'JSON_SYNTAX';
    throw error;
  }

  function skipWs() {
    while (index < clean.length && /[\s]/.test(clean[index])) index++;
  }

  function parseString() {
    if (clean[index] !== '"') fail('expected string');
    const start = index;
    index++;
    while (index < clean.length) {
      const ch = clean[index];
      if (ch === '"') {
        index++;
        const raw = clean.slice(start, index);
        try {
          return JSON.parse(raw);
        } catch (error) {
          fail('invalid string literal', start);
        }
      }
      if (ch === '\\') {
        index++;
        if (index >= clean.length) fail('unterminated escape sequence', index);
        if (clean[index] === 'u') {
          const hex = clean.slice(index + 1, index + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('invalid unicode escape', index);
          index += 5;
        } else if ('"\\/bfnrt'.includes(clean[index])) {
          index++;
        } else {
          fail('invalid escape sequence', index);
        }
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) fail('control character in string', index);
      index++;
    }
    fail('unterminated string', start);
  }

  function joinPath(parent, key) {
    return parent ? parent + '.' + key : key;
  }

  function parseObject(parentPath) {
    index++; // {
    skipWs();
    const result = {};
    const seen = new Set();
    if (clean[index] === '}') {
      index++;
      return result;
    }
    while (index < clean.length) {
      skipWs();
      if (clean[index] !== '"') fail('expected object key string');
      const key = parseString();
      const childPath = joinPath(parentPath, key);
      if (seen.has(key)) {
        duplicates.push({ path: childPath, key });
      }
      seen.add(key);
      skipWs();
      if (clean[index] !== ':') fail('expected ":" after object key');
      index++;
      skipWs();
      const value = parseValue(childPath);
      result[key] = value;
      skipWs();
      if (clean[index] === ',') {
        index++;
        skipWs();
        if (clean[index] === '}') fail('trailing comma in object');
        continue;
      }
      if (clean[index] === '}') {
        index++;
        return result;
      }
      fail('expected "," or "}" in object');
    }
    fail('unterminated object');
  }

  function parseArray(parentPath) {
    index++; // [
    skipWs();
    const result = [];
    if (clean[index] === ']') {
      index++;
      return result;
    }
    let i = 0;
    while (index < clean.length) {
      skipWs();
      result.push(parseValue(joinPath(parentPath, '[' + i + ']')));
      i++;
      skipWs();
      if (clean[index] === ',') {
        index++;
        skipWs();
        if (clean[index] === ']') fail('trailing comma in array');
        continue;
      }
      if (clean[index] === ']') {
        index++;
        return result;
      }
      fail('expected "," or "]" in array');
    }
    fail('unterminated array');
  }

  function parseLiteral(word, value) {
    if (clean.slice(index, index + word.length) !== word) fail('unexpected token');
    index += word.length;
    return value;
  }

  function parseNumber() {
    const start = index;
    const re = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    re.lastIndex = index;
    const match = re.exec(clean);
    if (!match) fail('invalid number', start);
    index += match[0].length;
    return Number(match[0]);
  }

  function parseValue(parentPath) {
    skipWs();
    if (index >= clean.length) fail('unexpected end of JSON');
    const ch = clean[index];
    if (ch === '{') return parseObject(parentPath);
    if (ch === '[') return parseArray(parentPath);
    if (ch === '"') return parseString();
    if (ch === 't') return parseLiteral('true', true);
    if (ch === 'f') return parseLiteral('false', false);
    if (ch === 'n') return parseLiteral('null', null);
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
    fail('unexpected token "' + ch + '"');
  }

  skipWs();
  if (index >= clean.length) fail('empty JSON document');
  const value = parseValue('');
  skipWs();
  if (index < clean.length) fail('unexpected data after JSON value');
  return { value, duplicates };
}

function collectParams(nodes, target) {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node.type === 1 || node.type === 2 || node.type === 3 || node.type === 4) {
      // argument, number, date, time
      if (typeof node.value === 'string') target.add(node.value);
    } else if (node.type === 5 || node.type === 6) {
      // select, plural/selectordinal
      if (typeof node.value === 'string') target.add(node.value);
      if (node.options && typeof node.options === 'object') {
        for (const option of Object.values(node.options)) {
          if (option && Array.isArray(option.value)) collectParams(option.value, target);
        }
      }
    } else if (node.type === 8) {
      // tag
      if (Array.isArray(node.children)) collectParams(node.children, target);
    }
  }
}

async function loadLintDependencies() {
  const catalogUrl = pathToFileURL(path.join(ROOT, 'client', 'js', 'i18n', 'catalog.mjs')).href;
  const catalog = await import(catalogUrl);
  const icu = await import('@formatjs/icu-messageformat-parser');
  const messageFormat = await import('intl-messageformat');
  return {
    normalizeManifest: catalog.normalizeManifest,
    parseIcu: icu.parse,
    IntlMessageFormat: messageFormat.IntlMessageFormat || messageFormat.default
  };
}

async function lintCatalogs(options = {}) {
  const localesDir = path.resolve(options.localesDir || DEFAULT_LOCALES_DIR);
  const requireComplete = Boolean(options.requireComplete);
  const errors = [];
  const warnings = [];
  const stats = { locales: 0, namespaces: 0, files: 0, keys: {} };

  function rel(file) {
    return path.relative(localesDir, file).replace(/\\/g, '/');
  }

  function addError(code, file, message, extra = {}) {
    errors.push({ code, file: file ? rel(file) : '', message, ...extra });
  }

  const deps = options._deps || await loadLintDependencies();
  const { normalizeManifest, parseIcu, IntlMessageFormat } = deps;

  const manifestPath = path.join(localesDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    addError('MANIFEST_MISSING', manifestPath, 'manifest.json not found');
    return { errors, warnings, stats };
  }

  let manifestText;
  try {
    manifestText = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    addError('MANIFEST_READ_FAILED', manifestPath, 'failed to read manifest: ' + error.message);
    return { errors, warnings, stats };
  }

  let manifestParsed;
  try {
    manifestParsed = parseJsonWithDuplicates(manifestText, rel(manifestPath));
  } catch (error) {
    addError('MANIFEST_INVALID', manifestPath, error.message);
    return { errors, warnings, stats };
  }
  for (const duplicate of manifestParsed.duplicates) {
    addError('DUPLICATE_KEY', manifestPath, 'duplicate manifest key "' + duplicate.path + '"', { key: duplicate.path });
  }

  let manifest;
  try {
    manifest = normalizeManifest(manifestParsed.value, rel(manifestPath));
  } catch (error) {
    addError(error.code || 'MANIFEST_INVALID', manifestPath, error.message);
    return { errors, warnings, stats };
  }

  stats.locales = manifest.locales.length;
  stats.namespaces = manifest.namespaces.length;

  const localeKeys = {};
  const localeParams = {};
  for (const locale of manifest.locales) localeKeys[locale.code] = {};
  for (const locale of manifest.locales) localeParams[locale.code] = {};

  for (const locale of manifest.locales) {
    const code = locale.code;
    const dir = path.join(localesDir, code);

    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      addError('LOCALE_DIR_MISSING', dir, 'locale directory not found: ' + code);
      continue;
    }

    const knownNamespaces = new Set(manifest.namespaces);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const namespace = entry.name.slice(0, -'.json'.length);
      if (!knownNamespaces.has(namespace)) {
        addError('EXTRA_FILE', path.join(dir, entry.name), 'catalog file is not listed in manifest namespaces');
      }
    }

    for (const namespace of manifest.namespaces) {
      const file = path.join(dir, namespace + '.json');
      if (!fs.existsSync(file)) {
        addError('MISSING_FILE', file, 'catalog file is missing for locale "' + code + '" namespace "' + namespace + '"', { locale: code, namespace });
        continue;
      }

      stats.files++;
      stats.keys[code] = stats.keys[code] || 0;

      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (error) {
        addError('READ_FAILED', file, 'failed to read file: ' + error.message, { locale: code, namespace });
        continue;
      }

      let parsed;
      try {
        parsed = parseJsonWithDuplicates(text, rel(file));
      } catch (error) {
        addError(error.code || 'JSON_SYNTAX', file, error.message, { locale: code, namespace });
        continue;
      }

      for (const duplicate of parsed.duplicates) {
        addError('DUPLICATE_KEY', file, 'duplicate key at "' + duplicate.path + '"', {
          locale: code,
          namespace,
          key: duplicate.key
        });
      }

      if (!isPlainObject(parsed.value)) {
        addError('CATALOG_ROOT', file, 'catalog root must be a JSON object', { locale: code, namespace });
        continue;
      }

      for (const key of Object.keys(parsed.value)) {
        const entry = parsed.value[key];

        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key) || key.includes(':')) {
          addError('INVALID_KEY', file, 'invalid key "' + key + '" (no namespace prefix, allowed: letters, digits, . _ -)', {
            locale: code,
            namespace,
            key
          });
        }

        if (!isPlainObject(entry)) {
          addError('ENTRY_SHAPE', file, 'entry for "' + key + '" must be an object { message, description }', {
            locale: code,
            namespace,
            key
          });
          continue;
        }

        const extraFields = Object.keys(entry).filter((field) => field !== 'message' && field !== 'description');
        for (const field of extraFields) {
          addError('ENTRY_FIELD', file, 'entry "' + key + '" has unknown field "' + field + '"', {
            locale: code,
            namespace,
            key,
            field
          });
        }

        if (typeof entry.message !== 'string') {
          addError('MESSAGE_TYPE', file, 'entry "' + key + '" must have a string "message"', {
            locale: code,
            namespace,
            key
          });
          continue;
        }
        if (!entry.message.trim()) {
          addError('EMPTY_MESSAGE', file, 'entry "' + key + '" has an empty message', {
            locale: code,
            namespace,
            key
          });
          continue;
        }

        if (entry.description !== undefined) {
          if (typeof entry.description !== 'string' || !entry.description.trim()) {
            addError('DESCRIPTION_INVALID', file, 'entry "' + key + '" has an invalid description', {
              locale: code,
              namespace,
              key
            });
          } else if (code !== manifest.sourceLocale) {
            addError('DESCRIPTION_NOT_ALLOWED', file, 'description is only allowed in the source locale "' + manifest.sourceLocale + '"', {
              locale: code,
              namespace,
              key
            });
          }
        }

        let params = new Set();
        try {
          const ast = parseIcu(entry.message);
          collectParams(ast, params);
        } catch (error) {
          addError('ICU_SYNTAX', file, 'ICU syntax error in "' + key + '": ' + (error && error.message ? error.message : String(error)), {
            locale: code,
            namespace,
            key
          });
        }

        try {
          // Also verify that the message can be compiled by the fixed FormatJS runtime.
          // eslint-disable-next-line no-new
          new IntlMessageFormat(entry.message, code);
        } catch (error) {
          addError('ICU_COMPILE', file, 'ICU compile error in "' + key + '": ' + (error && error.message ? error.message : String(error)), {
            locale: code,
            namespace,
            key
          });
        }

        const fullKey = namespace + ':' + key;
        localeKeys[code][fullKey] = entry.message;
        localeParams[code][fullKey] = Array.from(params).sort();
        stats.keys[code]++;
      }
    }
  }

  const sourceLocale = manifest.sourceLocale;
  const sourceKeys = Object.keys(localeKeys[sourceLocale] || {});

  for (const locale of manifest.locales) {
    const code = locale.code;
    if (!localeKeys[code]) continue;

    if (code !== sourceLocale) {
      for (const fullKey of Object.keys(localeKeys[code])) {
        if (!Object.prototype.hasOwnProperty.call(localeKeys[sourceLocale], fullKey)) {
          addError('EXTRA_KEY', path.join(localesDir, code), 'key "' + fullKey + '" exists in "' + code + '" but not in source locale "' + sourceLocale + '"', {
            locale: code,
            key: fullKey
          });
        }
      }
      if (requireComplete) {
        for (const fullKey of sourceKeys) {
          if (!Object.prototype.hasOwnProperty.call(localeKeys[code], fullKey)) {
            addError('MISSING_KEY', path.join(localesDir, code), 'key "' + fullKey + '" is missing in locale "' + code + '"', {
              locale: code,
              key: fullKey
            });
          }
        }
      }
    }

    for (const fullKey of Object.keys(localeKeys[code])) {
      if (!Object.prototype.hasOwnProperty.call(localeKeys[sourceLocale], fullKey)) continue;
      const sourceParams = localeParams[sourceLocale][fullKey] || [];
      const localeParamsList = localeParams[code][fullKey] || [];
      if (sourceParams.join('\u0000') !== localeParamsList.join('\u0000')) {
        addError('PARAM_MISMATCH', path.join(localesDir, code), 'parameter mismatch for "' + fullKey + '": ' + sourceLocale + ' uses [' + sourceParams.join(', ') + '], ' + code + ' uses [' + localeParamsList.join(', ') + ']', {
          locale: code,
          key: fullKey,
          expected: sourceParams,
          actual: localeParamsList
        });
      }
    }
  }

  return { errors, warnings, stats };
}

function formatReport(result) {
  const lines = [];
  for (const error of result.errors) {
    const where = error.file ? error.file + ': ' : '';
    lines.push('ERROR [' + error.code + '] ' + where + error.message);
  }
  for (const warning of result.warnings) {
    const where = warning.file ? warning.file + ': ' : '';
    lines.push('WARN [' + warning.code + '] ' + where + warning.message);
  }
  const localeSummary = Object.keys(result.stats.keys)
    .map((code) => code + '=' + result.stats.keys[code])
    .join(', ');
  if (result.errors.length === 0) {
    lines.push(
      'i18n check OK: ' + result.stats.locales + ' locales, ' +
      result.stats.namespaces + ' namespaces, ' + result.stats.files + ' files' +
      (localeSummary ? ' (' + localeSummary + ' keys)' : '')
    );
  } else {
    lines.push(
      'i18n check FAILED: ' + result.errors.length + ' error(s), ' +
      result.stats.files + ' file(s) checked'
    );
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { requireComplete: false, json: false, localesDir: DEFAULT_LOCALES_DIR };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--require-complete') {
      options.requireComplete = true;
    } else if (arg === '--json') {
      options.json = true;
    } else if (arg === '--locales-dir') {
      if (!argv[i + 1]) throw new Error('--locales-dir requires a path');
      options.localesDir = path.resolve(argv[++i]);
    } else {
      throw new Error('Unknown argument: ' + arg);
    }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await lintCatalogs(options);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatReport(result));
  }
  if (result.errors.length > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack ? error.stack : String(error));
    process.exit(1);
  });
}

module.exports = {
  parseJsonWithDuplicates,
  collectParams,
  lintCatalogs,
  formatReport,
  parseArgs
};
