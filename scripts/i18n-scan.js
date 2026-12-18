'use strict';

/**
 * Hardcoded-string scanner for JS and HTML UI files.
 *
 * Finds Cyrillic text in JS string/template literals and HTML text/attributes,
 * ignoring comments, locale catalogs, vendor code, tests, technical files and
 * a short documented list of files whose Cyrillic literals are not UI text.
 * Explicit exceptions live in scripts/i18n-scan-allowlist.json and must have a
 * reason.
 *
 * Usage:
 *   node scripts/i18n-scan.js
 *   node scripts/i18n-scan.js client/js/components/kanban.js
 *   node scripts/i18n-scan.js --json --allowlist <path> <path...>
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_ALLOWLIST = path.join(__dirname, 'i18n-scan-allowlist.json');
const DEFAULT_TARGETS = [path.join(ROOT, 'client')];

const CYRILLIC_RE = /[\u0400-\u052F]/;
const SCANNABLE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm']);

const IGNORED_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'release', 'dist', 'out', 'preview',
  'docs', 'build', 'data', 'save', 'uploads', 'tests', 'scripts', 'coverage',
  '.cache', '.vscode', '.idea', '.github', 'vendor', 'locales'
]);

const KEYWORDS_BEFORE_REGEX = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in',
  'of', 'new', 'do', 'else', 'yield', 'await'
]);

// Whole files that intentionally contain Cyrillic literals which are not UI
// copy. Keeping this list explicit avoids allowlisting every character entry
// while still documenting why the file is skipped.
const INTENTIONAL_CYRILLIC_FILES = new Map([
  [
    'client/js/i18n/pseudo.mjs',
    'Pseudo-localization character maps (Cyrillic source/destination tables); not user-facing text.'
  ]
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSlashes(value) {
  return String(value).replace(/\\/g, '/');
}

function relativeToRoot(absFile) {
  const rel = path.relative(ROOT, absFile);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return normalizeSlashes(rel);
  return normalizeSlashes(absFile);
}

function lineStartsFor(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function positionAt(lineStarts, index) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lineStarts[mid] <= index) low = mid + 1;
    else high = mid - 1;
  }
  const lineIndex = Math.max(0, high);
  return { line: lineIndex + 1, column: index - lineStarts[lineIndex] + 1 };
}

function snippetOf(text) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > 160 ? clean.slice(0, 157) + '...' : clean;
}

function isCyrillic(text) {
  return CYRILLIC_RE.test(text);
}

/**
 * Decodes JavaScript string escapes enough to catch Cyrillic written via
 * \uXXXX / \xXX escapes as well as plain characters.
 */
function decodeJsEscape(text, state) {
  // state.index points at the character after the backslash.
  const n = text.length;
  if (state.index >= n) return '';
  const ch = text[state.index];
  if (ch === '\n') {
    state.index++;
    return '';
  }
  if (ch === '\r') {
    state.index++;
    if (state.index < n && text[state.index] === '\n') state.index++;
    return '';
  }
  if (ch === 'n') { state.index++; return '\n'; }
  if (ch === 'r') { state.index++; return '\r'; }
  if (ch === 't') { state.index++; return '\t'; }
  if (ch === 'b') { state.index++; return '\b'; }
  if (ch === 'f') { state.index++; return '\f'; }
  if (ch === 'v') { state.index++; return '\v'; }
  if (ch === '0' && !/[0-9]/.test(text[state.index + 1] || '')) {
    state.index++;
    return '\0';
  }
  if (ch === 'x') {
    const hex = text.slice(state.index + 1, state.index + 3);
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      state.index += 3;
      return String.fromCharCode(parseInt(hex, 16));
    }
    state.index++;
    return 'x';
  }
  if (ch === 'u') {
    if (text[state.index + 1] === '{') {
      const end = text.indexOf('}', state.index + 2);
      const hex = end === -1 ? '' : text.slice(state.index + 2, end);
      if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
        state.index = end + 1;
        const codePoint = parseInt(hex, 16);
        if (codePoint <= 0x10FFFF) return String.fromCodePoint(codePoint);
        return '';
      }
      state.index++;
      return 'u';
    }
    const hex = text.slice(state.index + 1, state.index + 5);
    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
      state.index += 5;
      return String.fromCharCode(parseInt(hex, 16));
    }
    state.index++;
    return 'u';
  }
  // Unknown or simple escaped character: keep the escaped character itself.
  state.index++;
  return ch;
}

function scanJs(text, file, offsets = {}) {
  const lineOffset = offsets.lineOffset || 0;
  const columnOffset = offsets.columnOffset || 1;
  const lineStarts = lineStartsFor(text);
  const violations = [];
  const decoderState = { index: 0 };
  const n = text.length;
  let i = 0;

  function addViolation(kind, value, startIndex) {
    if (!isCyrillic(value)) return;
    const pos = positionAt(lineStarts, startIndex);
    const globalLine = pos.line + lineOffset;
    const globalColumn = pos.line === 1 ? pos.column + columnOffset - 1 : pos.column;
    violations.push({
      file,
      kind,
      line: globalLine,
      column: globalColumn,
      text: snippetOf(value)
    });
  }

  function readString(quote) {
    const start = i;
    i++;
    let value = '';
    while (i < n) {
      const ch = text[i];
      if (ch === quote) {
        i++;
        break;
      }
      if (ch === '\\') {
        i++;
        decoderState.index = i;
        value += decodeJsEscape(text, decoderState);
        i = decoderState.index;
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        // Unterminated string: stop at end of line to avoid swallowing the file.
        break;
      }
      value += ch;
      i++;
    }
    addViolation('js-string', value, start);
  }

  function readRegex() {
    i++; // opening slash
    let inClass = false;
    while (i < n) {
      const ch = text[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '[') {
        inClass = true;
        i++;
        continue;
      }
      if (ch === ']' && inClass) {
        inClass = false;
        i++;
        continue;
      }
      if (ch === '/' && !inClass) {
        i++;
        while (i < n && /[a-z]/i.test(text[i])) i++;
        return;
      }
      if (ch === '\n' || ch === '\r') return;
      i++;
    }
  }

  function readTemplate() {
    i++; // opening backtick
    let chunk = '';
    let chunkStart = i;
    while (i < n) {
      const ch = text[i];
      if (ch === '`') {
        addViolation('js-template', chunk, chunkStart);
        i++;
        return;
      }
      if (ch === '\\') {
        if (i === chunkStart) chunkStart = i;
        i++;
        decoderState.index = i;
        chunk += decodeJsEscape(text, decoderState);
        i = decoderState.index;
        continue;
      }
      if (ch === '$' && text[i + 1] === '{') {
        addViolation('js-template', chunk, chunkStart);
        i += 2;
        scanCode(true);
        chunk = '';
        chunkStart = i;
        continue;
      }
      if (ch === '\r' && text[i + 1] === '\n') {
        chunk += '\n';
        i += 2;
        continue;
      }
      chunk += ch;
      i++;
    }
    addViolation('js-template', chunk, chunkStart);
  }

  function scanCode(stopAtBrace) {
    let braceDepth = 0;
    let regexAllowed = true;

    while (i < n) {
      const ch = text[i];

      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      // Comments
      if (ch === '/' && text[i + 1] === '/') {
        i += 2;
        while (i < n && text[i] !== '\n' && text[i] !== '\r') i++;
        continue;
      }
      if (ch === '/' && text[i + 1] === '*') {
        i += 2;
        while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
        if (i < n) i += 2;
        continue;
      }

      if (ch === "'" || ch === '"') {
        readString(ch);
        regexAllowed = false;
        continue;
      }
      if (ch === '`') {
        readTemplate();
        regexAllowed = false;
        continue;
      }

      // Identifiers / keywords
      if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) > 0x7F) {
        const start = i;
        i++;
        while (i < n && (/[A-Za-z0-9_$]/.test(text[i]) || text.charCodeAt(i) > 0x7F)) i++;
        const word = text.slice(start, i);
        regexAllowed = KEYWORDS_BEFORE_REGEX.has(word);
        continue;
      }

      // Numbers
      if (/[0-9]/.test(ch)) {
        i++;
        while (i < n && /[0-9a-fA-FxXoObBeE._n]/.test(text[i])) i++;
        regexAllowed = false;
        continue;
      }

      // Regex or division
      if (ch === '/') {
        if (regexAllowed) {
          readRegex();
          regexAllowed = false;
        } else {
          i += text[i + 1] === '=' ? 2 : 1;
          regexAllowed = true;
        }
        continue;
      }

      if (ch === '{') {
        braceDepth++;
        regexAllowed = true;
        i++;
        continue;
      }
      if (ch === '}') {
        if (stopAtBrace && braceDepth === 0) {
          i++;
          return;
        }
        if (braceDepth > 0) braceDepth--;
        regexAllowed = false;
        i++;
        continue;
      }

      if (ch === ')' || ch === ']') {
        regexAllowed = false;
        i++;
        continue;
      }

      if ((ch === '+' && text[i + 1] === '+') || (ch === '-' && text[i + 1] === '-')) {
        i += 2;
        regexAllowed = false;
        continue;
      }

      if ((ch === '=' && text[i + 1] === '>') || ch === '=' && text[i + 1] === '=') {
        i += 2;
        regexAllowed = true;
        continue;
      }

      if ((ch === '!' || ch === '=' || ch === '<' || ch === '>') && text[i + 1] === '=') {
        i += 2;
        regexAllowed = true;
        continue;
      }

      if (ch === '?' || ch === '.' && text[i + 1] === '.' && text[i + 2] === '.') {
        i += ch === '.' ? 3 : 1;
        regexAllowed = true;
        continue;
      }

      if ('([,;:+-*%&|^~<>=?!'.includes(ch)) {
        regexAllowed = true;
        i++;
        continue;
      }

      i++;
    }
  }

  scanCode(false);
  return violations;
}

const HTML_NAMED_ENTITIES = {
  nbsp: '\u00A0',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  laquo: '«',
  raquo: '»',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©'
};

function decodeHtmlEntities(value) {
  return String(value).replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]+);/g, (match, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10FFFF) {
        try {
          return String.fromCodePoint(code);
        } catch (error) {
          return match;
        }
      }
      return match;
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(HTML_NAMED_ENTITIES, key)
      ? HTML_NAMED_ENTITIES[key]
      : match;
  });
}

function scanHtml(text, file) {
  const lineStarts = lineStartsFor(text);
  const violations = [];
  const n = text.length;
  let i = 0;

  function addViolation(kind, value, startIndex, attrName) {
    if (!isCyrillic(value)) return;
    const pos = positionAt(lineStarts, startIndex);
    const violation = {
      file,
      kind,
      line: pos.line,
      column: pos.column,
      text: snippetOf(value)
    };
    if (attrName) violation.attribute = attrName;
    violations.push(violation);
  }

  function skipToAfterComment() {
    const end = text.indexOf('-->', i + 4);
    i = end === -1 ? n : end + 3;
  }

  function readTagAttributes(tagStart) {
    // i points after the tag name.
    let type = null;
    while (i < n) {
      const ch = text[i];
      if (ch === '>') {
        i++;
        break;
      }
      if (ch === '/' && text[i + 1] === '>') {
        i += 2;
        break;
      }
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      const attrStart = i;
      while (i < n && !/[\s=/>]/.test(text[i])) i++;
      const attrName = text.slice(attrStart, i);
      if (!attrName) {
        i++;
        continue;
      }
      while (i < n && /\s/.test(text[i])) i++;
      if (text[i] !== '=') {
        if (attrName.toLowerCase() === 'type') type = '';
        continue;
      }
      i++; // =
      while (i < n && /\s/.test(text[i])) i++;
      let valueStart = i;
      let valueEnd = i;
      let rawValue = '';
      const quote = text[i];
      if (quote === '"' || quote === "'") {
        valueStart = i + 1;
        i++;
        while (i < n && text[i] !== quote) i++;
        valueEnd = i;
        rawValue = text.slice(valueStart, valueEnd);
        if (text[i] === quote) i++;
      } else {
        while (i < n && !/[\s>]/.test(text[i])) i++;
        valueEnd = i;
        rawValue = text.slice(valueStart, valueEnd);
      }
      const decoded = decodeHtmlEntities(rawValue);
      addViolation('html-attr', decoded, valueStart, attrName);
      if (attrName.toLowerCase() === 'type') type = rawValue.trim().toLowerCase();
    }
    return type;
  }

  function scanScriptContent(contentStart, contentEnd, startLineOffset, startColumn) {
    const content = text.slice(contentStart, contentEnd);
    if (!isCyrillic(content)) {
      // Escaped Cyrillic may still be present in JS literals; scan if escapes exist.
      if (!/=?\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}/.test(content)) return;
    }
    const nested = scanJs(content, file, {
      lineOffset: startLineOffset,
      columnOffset: startColumn
    });
    for (const violation of nested) violations.push(violation);
  }

  while (i < n) {
    const ch = text[i];
    if (ch === '<') {
      if (text.startsWith('<!--', i)) {
        skipToAfterComment();
        continue;
      }
      if (text.startsWith('<![CDATA[', i)) {
        const end = text.indexOf(']]>', i + 9);
        i = end === -1 ? n : end + 3;
        continue;
      }
      if (text[i + 1] === '!' || text[i + 1] === '?') {
        const end = text.indexOf('>', i + 2);
        i = end === -1 ? n : end + 1;
        continue;
      }
      if (text[i + 1] === '/') {
        const end = text.indexOf('>', i + 2);
        i = end === -1 ? n : end + 1;
        continue;
      }

      const tagStart = i;
      i++; // <
      while (i < n && /[A-Za-z0-9:-]/.test(text[i])) i++;
      const tagName = text.slice(tagStart + 1, i).toLowerCase();
      // i is after the tag name; attributes parser reads to '>' .
      const type = readTagAttributes(tagStart);

      if (tagName === 'script') {
        const contentStart = i;
        const closeRe = /<\/script\s*>/ig;
        closeRe.lastIndex = i;
        const match = closeRe.exec(text);
        const contentEnd = match ? match.index : n;
        const scriptType = type || '';
        const isJs = !scriptType || scriptType === 'module' ||
          scriptType === 'text/javascript' || scriptType === 'application/javascript' ||
          scriptType === 'text/ecmascript' || scriptType === 'application/ecmascript';
        if (isJs) {
          const pos = positionAt(lineStarts, contentStart);
          scanScriptContent(contentStart, contentEnd, pos.line - 1, pos.column);
        }
        i = match ? match.index + match[0].length : n;
        continue;
      }

      if (tagName === 'style') {
        const closeRe = /<\/style\s*>/ig;
        closeRe.lastIndex = i;
        const match = closeRe.exec(text);
        i = match ? match.index + match[0].length : n;
        continue;
      }
      continue;
    }

    // Text node until the next tag.
    const textStart = i;
    while (i < n && text[i] !== '<') i++;
    const rawText = text.slice(textStart, i);
    if (rawText.trim()) {
      const decoded = decodeHtmlEntities(rawText);
      addViolation('html-text', decoded, textStart);
    }
  }

  return violations;
}

function scanText(text, file, extension) {
  if (extension === '.html' || extension === '.htm') {
    return scanHtml(text, file);
  }
  return scanJs(text, file);
}

function shouldIgnoreDir(absDir) {
  const name = path.basename(absDir);
  if (IGNORED_DIRS.has(name)) return true;
  const rel = normalizeSlashes(path.relative(ROOT, absDir));
  if (rel === 'client/locales' || rel.startsWith('client/locales/')) return true;
  if (rel === 'client/vendor' || rel.startsWith('client/vendor/')) return true;
  if (rel === 'client/fonts' || rel.startsWith('client/fonts/')) return true;
  return false;
}

function shouldIgnoreFile(absFile) {
  const rel = normalizeSlashes(path.relative(ROOT, absFile));
  if (rel.startsWith('client/locales/') || rel.startsWith('client/vendor/')) return true;
  if (INTENTIONAL_CYRILLIC_FILES.has(rel)) return true;
  if (/\.min\.(js|mjs|cjs)$/i.test(absFile)) return true;
  if (/\.d\.(ts|mts|cts)$/i.test(absFile)) return true;
  return false;
}

function collectFiles(targets) {
  const files = [];
  const errors = [];
  const seen = new Set();

  function addFile(absFile) {
    const key = path.resolve(absFile).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    files.push(path.resolve(absFile));
  }

  function walk(absPath) {
    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch (error) {
      errors.push('Path not found: ' + absPath);
      return;
    }
    if (stat.isFile()) {
      const ext = path.extname(absPath).toLowerCase();
      if (SCANNABLE_EXTENSIONS.has(ext) && !shouldIgnoreFile(absPath)) addFile(absPath);
      return;
    }
    if (!stat.isDirectory()) return;
    let entries;
    try {
      entries = fs.readdirSync(absPath, { withFileTypes: true });
    } catch (error) {
      errors.push('Cannot read directory: ' + absPath + ': ' + error.message);
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const child = path.join(absPath, entry.name);
      if (entry.isDirectory()) {
        if (shouldIgnoreDir(child)) continue;
        walk(child);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SCANNABLE_EXTENSIONS.has(ext) && !shouldIgnoreFile(child)) addFile(child);
      }
    }
  }

  for (const target of targets) walk(path.resolve(target));
  return { files, errors };
}

function loadAllowlist(allowlistPath) {
  if (!allowlistPath) return [];
  const abs = path.resolve(allowlistPath);
  if (!fs.existsSync(abs)) return [];
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error('Invalid allowlist JSON (' + abs + '): ' + error.message);
  }
  if (!Array.isArray(raw)) {
    throw new Error('Allowlist must be a JSON array: ' + abs);
  }
  return raw.map((entry, index) => {
    if (!isPlainObject(entry) || typeof entry.file !== 'string' || !entry.file.trim() ||
        typeof entry.text !== 'string' || !entry.text.trim() ||
        typeof entry.reason !== 'string' || !entry.reason.trim()) {
      throw new Error(
        'Invalid allowlist entry #' + (index + 1) + ' in ' + abs +
        ': each entry needs non-empty "file", "text" and "reason"'
      );
    }
    return {
      file: normalizeSlashes(entry.file.trim()).replace(/^\.\//, ''),
      text: entry.text,
      reason: entry.reason.trim()
    };
  });
}

function applyAllowlist(violations, allowlist) {
  const remaining = [];
  const allowed = [];
  for (const violation of violations) {
    const match = allowlist.find((entry) =>
      entry.file === violation.file && violation.text.includes(entry.text)
    );
    if (match) {
      allowed.push({ ...violation, reason: match.reason });
    } else {
      remaining.push(violation);
    }
  }
  return { violations: remaining, allowed };
}

function runScan(options = {}) {
  const targets = (options.targets && options.targets.length ? options.targets : DEFAULT_TARGETS)
    .map((target) => path.resolve(target));
  const allowlistPath = options.allowlistPath === undefined ? DEFAULT_ALLOWLIST : options.allowlistPath;
  const allowlist = loadAllowlist(allowlistPath);
  const collected = collectFiles(targets);
  const rawViolations = [];

  for (const absFile of collected.files) {
    let text;
    try {
      text = fs.readFileSync(absFile, 'utf8');
    } catch (error) {
      collected.errors.push('Cannot read file: ' + absFile + ': ' + error.message);
      continue;
    }
    const file = relativeToRoot(absFile);
    const ext = path.extname(absFile).toLowerCase();
    const violations = scanText(text, file, ext);
    for (const violation of violations) rawViolations.push(violation);
  }

  rawViolations.sort((a, b) =>
    a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column
  );
  const filtered = applyAllowlist(rawViolations, allowlist);

  return {
    violations: filtered.violations,
    allowed: filtered.allowed,
    filesScanned: collected.files.length,
    errors: collected.errors,
    allowlist
  };
}

function formatReport(result) {
  const lines = [];
  for (const violation of result.violations) {
    lines.push(
      violation.file + ':' + violation.line + ':' + violation.column +
      ' [' + violation.kind + '] ' + violation.text
    );
  }
  for (const error of result.errors) {
    lines.push('ERROR: ' + error);
  }
  lines.push(
    'i18n scan: ' + result.filesScanned + ' file(s), ' +
    result.violations.length + ' violation(s), ' + result.allowed.length + ' allowlisted'
  );
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { targets: [], allowlistPath: DEFAULT_ALLOWLIST };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--allowlist') {
      if (!argv[i + 1]) throw new Error('--allowlist requires a path');
      options.allowlistPath = path.resolve(argv[++i]);
    } else if (arg === '--no-allowlist') {
      options.allowlistPath = null;
    } else if (arg.startsWith('-')) {
      throw new Error('Unknown argument: ' + arg);
    } else {
      options.targets.push(arg);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = runScan(options);
  if (options.json) {
    console.log(JSON.stringify({
      violations: result.violations,
      allowed: result.allowed,
      filesScanned: result.filesScanned,
      errors: result.errors
    }, null, 2));
  } else {
    console.log(formatReport(result));
  }
  if (result.violations.length > 0 || result.errors.length > 0) process.exitCode = 1;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error && error.message ? error.message : String(error));
    process.exit(1);
  }
}

module.exports = {
  CYRILLIC_RE,
  INTENTIONAL_CYRILLIC_FILES,
  scanJs,
  scanHtml,
  scanText,
  collectFiles,
  loadAllowlist,
  applyAllowlist,
  runScan,
  formatReport,
  parseArgs
};
