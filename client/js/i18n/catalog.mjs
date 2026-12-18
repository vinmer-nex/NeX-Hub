/**
 * Catalog loading and validation for NeX Hub i18n.
 *
 * This module is DOM-free and does no I/O at import time. A loader receives a
 * readCatalog(locale, namespace) function, so the renderer can use fetch and
 * the main process can use fs.
 */

export const DEFAULT_LOCALE = 'ru';
export const PSEUDO_LOCALE = '__pseudo__';

export class CatalogError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CatalogError';
    this.code = code;
    if (details && typeof details === 'object') {
      for (const key of Object.keys(details)) {
        if (details[key] !== undefined) this[key] = details[key];
      }
    }
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalizes a BCP-47-like tag: ru_RU -> ru-RU, en-us -> en-US.
 * Returns an empty string for invalid input.
 */
export function normalizeLocaleTag(input) {
  if (typeof input !== 'string') return '';
  const raw = input.trim().replace(/_/g, '-');
  if (!raw) return '';
  const parts = raw.split('-');
  if (!/^[A-Za-z]{2,8}$/.test(parts[0])) return '';

  const normalized = [parts[0].toLowerCase()];
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (/^[A-Za-z]{4}$/.test(part)) {
      normalized.push(part[0].toUpperCase() + part.slice(1).toLowerCase());
    } else if (/^([A-Za-z]{2}|\d{3})$/.test(part)) {
      normalized.push(part.toUpperCase());
    } else if (/^[A-Za-z0-9]{4,8}$/.test(part)) {
      normalized.push(part.toLowerCase());
    } else {
      return '';
    }
  }

  try {
    if (typeof Intl.getCanonicalLocales === 'function') {
      const canonical = Intl.getCanonicalLocales(normalized.join('-'));
      if (canonical && canonical[0]) return canonical[0];
    }
    // Validate with Intl.Locale when canonicalization is unavailable.
    if (typeof Intl.Locale === 'function') {
      return new Intl.Locale(normalized.join('-')).toString();
    }
  } catch (error) {
    return '';
  }

  return normalized.join('-');
}

/**
 * Produces the fallback chain for a requested tag:
 * language-region -> language -> ... -> fallback locale.
 * The result is de-duplicated case-insensitively.
 */
export function localeCandidates(requested, fallbackLocale = DEFAULT_LOCALE) {
  const fallback = normalizeLocaleTag(fallbackLocale) || DEFAULT_LOCALE;
  const requestedTag = normalizeLocaleTag(requested);
  const candidates = [];

  function add(tag) {
    if (!tag) return;
    const key = tag.toLowerCase();
    if (candidates.some((item) => item.toLowerCase() === key)) return;
    candidates.push(tag);
  }

  if (requestedTag) {
    const parts = requestedTag.split('-');
    for (let i = parts.length; i > 0; i--) {
      add(parts.slice(0, i).join('-'));
    }
  }

  add(fallback);
  return candidates;
}

/**
 * Resolves the requested locale against the locales available in the manifest.
 * Example (available: ru, en): en-US -> [en, ru]; ru-RU -> [ru]; fr -> [ru].
 */
export function resolveLocaleChain(requested, availableLocales, fallbackLocale = DEFAULT_LOCALE) {
  const fallback = normalizeLocaleTag(fallbackLocale) || DEFAULT_LOCALE;
  const available = new Map();
  for (const locale of availableLocales || []) {
    const tag = normalizeLocaleTag(locale);
    if (tag) available.set(tag.toLowerCase(), tag);
  }

  if (!available.has(fallback.toLowerCase())) {
    throw new CatalogError(
      'MANIFEST_INVALID',
      'Fallback locale "' + fallback + '" is not listed in manifest locales',
      { locale: fallback }
    );
  }

  const chain = [];
  const seen = new Set();
  for (const candidate of localeCandidates(requested, fallback)) {
    const found = available.get(candidate.toLowerCase());
    if (!found) continue;
    const key = found.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    chain.push(found);
  }

  if (!seen.has(fallback.toLowerCase())) {
    chain.push(available.get(fallback.toLowerCase()));
  }

  return chain;
}

/**
 * Validates and normalizes client/locales/manifest.json.
 */
export function normalizeManifest(raw, source = 'manifest.json') {
  if (!isPlainObject(raw)) {
    throw new CatalogError('MANIFEST_INVALID', source + ': manifest must be a JSON object', { source });
  }

  const version = raw.version === undefined ? 1 : raw.version;
  if (!Number.isInteger(version) || version < 1) {
    throw new CatalogError('MANIFEST_INVALID', source + ': "version" must be a positive integer', { source });
  }

  const sourceLocale = normalizeLocaleTag(raw.sourceLocale || raw.defaultLocale || DEFAULT_LOCALE);
  if (!sourceLocale) {
    throw new CatalogError('MANIFEST_INVALID', source + ': invalid or missing "sourceLocale"', { source });
  }

  const fallbackLocale = normalizeLocaleTag(raw.fallbackLocale || sourceLocale);
  if (!fallbackLocale) {
    throw new CatalogError('MANIFEST_INVALID', source + ': invalid or missing "fallbackLocale"', { source });
  }

  if (!Array.isArray(raw.locales) || raw.locales.length === 0) {
    throw new CatalogError('MANIFEST_INVALID', source + ': "locales" must be a non-empty array', { source });
  }

  const locales = [];
  const seenCodes = new Set();
  for (let i = 0; i < raw.locales.length; i++) {
    const entry = raw.locales[i];
    if (!isPlainObject(entry)) {
      throw new CatalogError('MANIFEST_INVALID', source + ': locales[' + i + '] must be an object', { source });
    }
    const code = normalizeLocaleTag(entry.code);
    if (!code) {
      throw new CatalogError('MANIFEST_INVALID', source + ': locales[' + i + '] has an invalid "code"', { source });
    }
    const codeKey = code.toLowerCase();
    if (seenCodes.has(codeKey)) {
      throw new CatalogError('MANIFEST_INVALID', source + ': duplicate locale "' + code + '"', { source, locale: code });
    }
    seenCodes.add(codeKey);
    if (codeKey === PSEUDO_LOCALE) {
      throw new CatalogError('MANIFEST_INVALID', source + ': pseudo-locale must not be listed in manifest', { source, locale: code });
    }
    const nativeName = typeof entry.nativeName === 'string' ? entry.nativeName.trim() : '';
    if (!nativeName) {
      throw new CatalogError('MANIFEST_INVALID', source + ': locale "' + code + '" must have a non-empty "nativeName"', { source, locale: code });
    }
    const dir = entry.dir === undefined ? 'ltr' : entry.dir;
    if (dir !== 'ltr' && dir !== 'rtl') {
      throw new CatalogError('MANIFEST_INVALID', source + ': locale "' + code + '" has invalid "dir" (expected ltr or rtl)', { source, locale: code });
    }
    locales.push(Object.freeze({ code, nativeName, dir }));
  }

  if (!seenCodes.has(sourceLocale.toLowerCase())) {
    throw new CatalogError('MANIFEST_INVALID', source + ': "sourceLocale" "' + sourceLocale + '" is not listed in locales', { source, locale: sourceLocale });
  }
  if (!seenCodes.has(fallbackLocale.toLowerCase())) {
    throw new CatalogError('MANIFEST_INVALID', source + ': "fallbackLocale" "' + fallbackLocale + '" is not listed in locales', { source, locale: fallbackLocale });
  }

  if (!Array.isArray(raw.namespaces) || raw.namespaces.length === 0) {
    throw new CatalogError('MANIFEST_INVALID', source + ': "namespaces" must be a non-empty array', { source });
  }

  const namespaces = [];
  const seenNamespaces = new Set();
  for (const value of raw.namespaces) {
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(value)) {
      throw new CatalogError('MANIFEST_INVALID', source + ': invalid namespace "' + String(value) + '"', { source });
    }
    if (seenNamespaces.has(value)) {
      throw new CatalogError('MANIFEST_INVALID', source + ': duplicate namespace "' + value + '"', { source, namespace: value });
    }
    seenNamespaces.add(value);
    namespaces.push(value);
  }

  return Object.freeze({
    version,
    sourceLocale,
    fallbackLocale,
    locales: Object.freeze(locales),
    namespaces: Object.freeze(namespaces)
  });
}

export function parseManifestText(text, source = 'manifest.json') {
  let raw;
  try {
    const clean = typeof text === 'string' ? text.replace(/^\uFEFF/, '') : text;
    raw = JSON.parse(clean);
  } catch (error) {
    throw new CatalogError(
      'MANIFEST_INVALID',
      source + ': failed to parse JSON: ' + (error && error.message ? error.message : String(error)),
      { source, cause: error }
    );
  }
  return normalizeManifest(raw, source);
}

export function normalizeEntry(value, { file, key, locale } = {}) {
  const where = (file || 'catalog') + (key !== undefined ? ' key "' + key + '"' : '');

  let message;
  let description = null;

  if (typeof value === 'string') {
    message = value;
  } else if (isPlainObject(value)) {
    for (const field of Object.keys(value)) {
      if (field !== 'message' && field !== 'description') {
        throw new CatalogError(
          'CATALOG_ENTRY_INVALID',
          where + ': unknown field "' + field + '" (only message and description are allowed)',
          { file, key, locale, field }
        );
      }
    }
    if (typeof value.message !== 'string') {
      throw new CatalogError(
        'CATALOG_ENTRY_INVALID',
        where + ': "message" must be a string',
        { file, key, locale }
      );
    }
    message = value.message;
    if (value.description !== undefined && value.description !== null) {
      if (typeof value.description !== 'string' || !value.description.trim()) {
        throw new CatalogError(
          'CATALOG_ENTRY_INVALID',
          where + ': "description" must be a non-empty string when present',
          { file, key, locale }
        );
      }
      description = value.description;
    }
  } else {
    throw new CatalogError(
      'CATALOG_ENTRY_INVALID',
      where + ': entry must be { message, description }',
      { file, key, locale }
    );
  }

  if (!message.trim()) {
    throw new CatalogError(
      'CATALOG_ENTRY_INVALID',
      where + ': "message" must not be empty',
      { file, key, locale }
    );
  }

  return Object.freeze({ message, description });
}

/**
 * Normalizes a raw catalog object into a null-prototype map of
 * key -> { message, description }. Accepts object entries and legacy plain
 * string entries.
 */
export function normalizeCatalog(raw, { locale = '', namespace = '', file = '' } = {}) {
  if (!isPlainObject(raw)) {
    throw new CatalogError(
      'CATALOG_INVALID',
      (file || locale + '/' + namespace) + ': catalog root must be a JSON object',
      { locale, namespace, file }
    );
  }

  const result = Object.create(null);
  for (const key of Object.keys(raw)) {
    if (!key || !key.trim()) {
      throw new CatalogError(
        'CATALOG_INVALID',
        (file || locale + '/' + namespace) + ': catalog keys must be non-empty',
        { locale, namespace, file }
      );
    }
    if (key.includes(':')) {
      throw new CatalogError(
        'CATALOG_INVALID',
        (file || locale + '/' + namespace) + ': key "' + key + '" must not contain a namespace prefix',
        { locale, namespace, file, key }
      );
    }
    result[key] = normalizeEntry(raw[key], { file: file || locale + '/' + namespace, key, locale });
  }

  return Object.freeze(result);
}

export function parseCatalogText(text, { locale = '', namespace = '', file = '' } = {}) {
  const where = file || locale + '/' + namespace;
  let raw;
  try {
    const clean = typeof text === 'string' ? text.replace(/^\uFEFF/, '') : text;
    raw = JSON.parse(clean);
  } catch (error) {
    throw new CatalogError(
      'CATALOG_INVALID',
      where + ': failed to parse JSON: ' + (error && error.message ? error.message : String(error)),
      { locale, namespace, file, cause: error }
    );
  }
  return normalizeCatalog(raw, { locale, namespace, file: where });
}

/**
 * Loads every namespace for the resolved locale chain (requested locale, its
 * language, and the fallback locale). All catalogs are loaded before the
 * returned object is used, keeping t() and format.* synchronous.
 *
 * @param {object} options
 * @param {object} options.manifest Raw or normalized manifest
 * @param {string} options.locale Requested locale
 * @param {(locale: string, namespace: string) => any} options.readCatalog
 * @returns {Promise<{manifest: object, requestedLocale: string, chain: string[], locale: string, catalogs: object}>}
 */
export async function loadLocaleData({ manifest: rawManifest, locale, readCatalog } = {}) {
  if (typeof readCatalog !== 'function') {
    throw new CatalogError('LOADER_INVALID', 'loadLocaleData requires a readCatalog(locale, namespace) function');
  }

  const manifest = normalizeManifest(rawManifest, 'manifest.json');
  const requestedTag = normalizeLocaleTag(locale);
  const requestedLocale = requestedTag || manifest.fallbackLocale;
  const available = manifest.locales.map((item) => item.code);
  const chain = resolveLocaleChain(requestedLocale, available, manifest.fallbackLocale);

  const tasks = [];
  for (const loc of chain) {
    for (const namespace of manifest.namespaces) {
      tasks.push({ locale: loc, namespace });
    }
  }

  async function readTask(task) {
    const loc = task.locale;
    const namespace = task.namespace;
    let raw;
    try {
      raw = await readCatalog(loc, namespace);
    } catch (error) {
      if (error instanceof CatalogError) throw error;
      throw new CatalogError(
        'CATALOG_READ_FAILED',
        'Failed to read catalog ' + loc + '/' + namespace + ': ' + (error && error.message ? error.message : String(error)),
        { locale: loc, namespace, cause: error }
      );
    }
    if (raw === undefined || raw === null) {
      throw new CatalogError(
        'CATALOG_MISSING',
        'Catalog not found: ' + loc + '/' + namespace,
        { locale: loc, namespace }
      );
    }
    if (typeof raw === 'string') {
      return parseCatalogText(raw, {
        locale: loc,
        namespace,
        file: loc + '/' + namespace + '.json'
      });
    }
    return normalizeCatalog(raw, {
      locale: loc,
      namespace,
      file: loc + '/' + namespace + '.json'
    });
  }

  // Load every catalog of the fallback chain in parallel, bounded so a large
  // manifest does not launch an unbounded number of requests. Results and
  // errors keep the original chain/namespace order, so reporting is stable.
  const results = new Array(tasks.length);
  let nextTask = 0;
  let stopScheduling = false;
  const concurrency = Math.max(1, Math.min(6, tasks.length));

  async function worker() {
    while (true) {
      if (stopScheduling) return;
      const index = nextTask;
      if (index >= tasks.length) return;
      nextTask += 1;
      try {
        results[index] = { ok: true, catalog: await readTask(tasks[index]) };
      } catch (error) {
        results[index] = { ok: false, error };
        stopScheduling = true;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  for (let i = 0; i < tasks.length; i++) {
    if (results[i] && results[i].ok === false) throw results[i].error;
  }

  const catalogs = {};
  for (const loc of chain) catalogs[loc] = {};
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    catalogs[task.locale][task.namespace] = results[i].catalog;
  }

  return {
    manifest,
    requestedLocale,
    chain,
    locale: chain[0],
    catalogs
  };
}

function joinUrl(baseUrl, path) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return (base ? base + '/' : '') + path;
}

/**
 * Creates a readCatalog implementation backed by fetch. No request is made
 * until a loader calls it.
 */
export function createFetchCatalogReader({ baseUrl = '/locales', fetchImpl } = {}) {
  const fetchFn = fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (typeof fetchFn !== 'function') {
    throw new CatalogError('FETCH_UNAVAILABLE', 'fetch is not available for loading locale catalogs');
  }

  return async function readCatalog(locale, namespace) {
    const url = joinUrl(baseUrl, encodeURIComponent(locale) + '/' + encodeURIComponent(namespace) + '.json');
    let response;
    try {
      response = await fetchFn(url);
    } catch (error) {
      throw new CatalogError(
        'CATALOG_FETCH_FAILED',
        'Failed to fetch catalog ' + locale + '/' + namespace + ' (' + url + '): ' + (error && error.message ? error.message : String(error)),
        { locale, namespace, url, cause: error }
      );
    }
    if (!response || !response.ok) {
      const status = response && response.status;
      throw new CatalogError(
        'CATALOG_FETCH_FAILED',
        'Failed to fetch catalog ' + locale + '/' + namespace + ' (' + url + '): HTTP ' + status,
        { locale, namespace, url, status }
      );
    }
    let text;
    try {
      text = await response.text();
    } catch (error) {
      throw new CatalogError(
        'CATALOG_FETCH_FAILED',
        'Failed to read catalog ' + locale + '/' + namespace + ' (' + url + '): ' + (error && error.message ? error.message : String(error)),
        { locale, namespace, url, cause: error }
      );
    }
    return text;
  };
}

/**
 * Fetches and validates manifest.json from the given base URL.
 */
export async function fetchManifest({ baseUrl = '/locales', fetchImpl } = {}) {
  const fetchFn = fetchImpl || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (typeof fetchFn !== 'function') {
    throw new CatalogError('FETCH_UNAVAILABLE', 'fetch is not available for loading locale manifest');
  }
  const url = joinUrl(baseUrl, 'manifest.json');
  let response;
  try {
    response = await fetchFn(url);
  } catch (error) {
    throw new CatalogError(
      'MANIFEST_FETCH_FAILED',
      'Failed to fetch manifest (' + url + '): ' + (error && error.message ? error.message : String(error)),
      { url, cause: error }
    );
  }
  if (!response || !response.ok) {
    const status = response && response.status;
    throw new CatalogError(
      'MANIFEST_FETCH_FAILED',
      'Failed to fetch manifest (' + url + '): HTTP ' + status,
      { url, status }
    );
  }
  let text;
  try {
    text = await response.text();
  } catch (error) {
    throw new CatalogError(
      'MANIFEST_FETCH_FAILED',
      'Failed to read manifest (' + url + '): ' + (error && error.message ? error.message : String(error)),
      { url, cause: error }
    );
  }
  return parseManifestText(text, url);
}
