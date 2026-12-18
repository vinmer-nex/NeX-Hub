/**
 * DOM-free ICU translator.
 *
 * Messages are compiled lazily with the intl-messageformat constructor passed
 * in by the adapter. The renderer adapter passes the offline bundle class,
 * while Node/main adapters pass the same fixed package version.
 */

import { pseudoTransform } from './pseudo.mjs';

export class TranslationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'TranslationError';
    this.code = code;
    if (details && typeof details === 'object') {
      for (const key of Object.keys(details)) {
        if (details[key] !== undefined) this[key] = details[key];
      }
    }
  }
}

export class MissingKeyError extends TranslationError {
  constructor(key, locale, details = {}) {
    super('MISSING_KEY', 'Missing translation key "' + key + '" for locale "' + locale + '"', {
      key,
      locale,
      ...details
    });
    this.name = 'MissingKeyError';
  }
}

export function detectMode(explicitMode) {
  if (explicitMode === 'production' || explicitMode === 'development' || explicitMode === 'test') {
    return explicitMode;
  }
  const processObj = typeof globalThis !== 'undefined' ? globalThis.process : undefined;
  const nodeEnv = processObj && processObj.env ? processObj.env.NODE_ENV : undefined;
  if (nodeEnv === 'production') return 'production';
  if (nodeEnv === 'test') return 'test';
  if (nodeEnv === 'development') return 'development';
  // Running under Node outside of an explicit NODE_ENV (tests, scripts) is
  // treated as development so missing keys are visible. A browser without a
  // bundler-provided process object defaults to production.
  if (processObj && processObj.versions && processObj.versions.node) return 'development';
  return 'production';
}

const NAMESPACE_RE = /^[a-z0-9][a-z0-9-]*$/;
const MESSAGE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function parseTranslationKey(key) {
  if (typeof key !== 'string') return null;
  const index = key.indexOf(':');
  if (index <= 0 || index === key.length - 1) return null;
  const namespace = key.slice(0, index);
  const messageKey = key.slice(index + 1);
  if (!NAMESPACE_RE.test(namespace) || !MESSAGE_KEY_RE.test(messageKey)) return null;
  return { namespace, messageKey };
}

function lookupEntry(catalogs, chain, namespace, messageKey) {
  for (const locale of chain) {
    const localeCatalogs = catalogs && catalogs[locale];
    if (!localeCatalogs) continue;
    const catalog = localeCatalogs[namespace];
    if (!catalog) continue;
    if (Object.prototype.hasOwnProperty.call(catalog, messageKey)) {
      const entry = catalog[messageKey];
      if (entry && typeof entry === 'object') {
        return { entry, resolvedLocale: locale };
      }
    }
  }
  return null;
}

export function createTranslator(options = {}) {
  const {
    catalogs = {},
    chain,
    locale,
    IntlMessageFormat: MessageFormatCtor,
    mode: explicitMode,
    onMissing,
    onError,
    strict: explicitStrict,
    pseudo = false,
    pseudoTransform: customPseudoTransform
  } = options;

  const mode = detectMode(explicitMode);
  if (pseudo && mode === 'production') {
    throw new TranslationError(
      'PSEUDO_IN_PRODUCTION',
      'The pseudo-locale is dev-only and cannot be enabled in production mode'
    );
  }
  if (pseudo && !MessageFormatCtor && typeof customPseudoTransform !== 'function') {
    // A pseudo translator still needs a translator unless a custom transform
    // is used; fail early with a clear message.
    throw new TranslationError('TRANSLATOR_INVALID', 'createTranslator requires an IntlMessageFormat constructor');
  }
  if (typeof MessageFormatCtor !== 'function') {
    throw new TranslationError('TRANSLATOR_INVALID', 'createTranslator requires an IntlMessageFormat constructor');
  }

  const effectiveLocale = locale || (Array.isArray(chain) && chain[0]) || 'ru';
  const localeChain = Array.isArray(chain) && chain.length ? chain.slice() : [effectiveLocale];
  if (!localeChain.includes(effectiveLocale)) localeChain.unshift(effectiveLocale);
  const strict = explicitStrict === undefined ? mode !== 'production' : Boolean(explicitStrict);
  const transform = typeof customPseudoTransform === 'function' ? customPseudoTransform : pseudoTransform;
  const cache = new Map();

  function reportMissing(info) {
    if (typeof onMissing === 'function') {
      return onMissing(info);
    }
    if (mode === 'development' && typeof console !== 'undefined' && console.error) {
      console.error('[i18n] Missing key:', info.key, 'locale:', info.locale);
    }
    return undefined;
  }

  function reportError(info) {
    if (typeof onError === 'function') {
      return onError(info);
    }
    if (mode !== 'production' && typeof console !== 'undefined' && console.error) {
      console.error('[i18n] Message error:', info.key, info.error);
    }
    return undefined;
  }

  function compile(key, entry, resolvedLocale) {
    const cacheKey = resolvedLocale + '\u0000' + key;
    if (cache.has(cacheKey)) return cache.get(cacheKey);

    let result;
    try {
      const formatter = new MessageFormatCtor(entry.message, resolvedLocale);
      result = { ok: true, formatter };
    } catch (error) {
      result = { ok: false, error };
    }
    cache.set(cacheKey, result);
    return result;
  }

  function has(key) {
    const parsed = parseTranslationKey(key);
    if (!parsed) return false;
    return Boolean(lookupEntry(catalogs, localeChain, parsed.namespace, parsed.messageKey));
  }

  function t(key, params) {
    const values = params === undefined ? {} : params;
    if (values === null || typeof values !== 'object' || Array.isArray(values)) {
      throw new TranslationError('INVALID_PARAMS', 'Translation params for "' + String(key) + '" must be an object');
    }

    const parsed = parseTranslationKey(key);
    if (!parsed) {
      const info = {
        key: String(key),
        namespace: null,
        messageKey: null,
        locale: effectiveLocale,
        chain: localeChain,
        usedFallback: false,
        reason: 'invalid-key'
      };
      const replacement = reportMissing(info);
      if (replacement !== undefined && replacement !== null) return String(replacement);
      if (strict) {
        throw new MissingKeyError(String(key), effectiveLocale, { reason: 'invalid-key' });
      }
      return String(key);
    }

    const found = lookupEntry(catalogs, localeChain, parsed.namespace, parsed.messageKey);
    if (!found) {
      const info = {
        key,
        namespace: parsed.namespace,
        messageKey: parsed.messageKey,
        locale: effectiveLocale,
        chain: localeChain,
        usedFallback: false,
        reason: 'missing-key'
      };
      const replacement = reportMissing(info);
      if (replacement !== undefined && replacement !== null) return String(replacement);
      if (strict) {
        throw new MissingKeyError(key, effectiveLocale, {
          namespace: parsed.namespace,
          messageKey: parsed.messageKey,
          chain: localeChain
        });
      }
      return key;
    }

    const compiled = compile(key, found.entry, found.resolvedLocale);
    if (!compiled.ok) {
      const replacement = reportError({
        type: 'compile',
        key,
        namespace: parsed.namespace,
        messageKey: parsed.messageKey,
        locale: found.resolvedLocale,
        message: found.entry.message,
        error: compiled.error
      });
      if (replacement !== undefined && replacement !== null) return String(replacement);
      return key;
    }

    let formatted;
    try {
      formatted = compiled.formatter.format(values);
    } catch (error) {
      const replacement = reportError({
        type: 'format',
        key,
        namespace: parsed.namespace,
        messageKey: parsed.messageKey,
        locale: found.resolvedLocale,
        message: found.entry.message,
        error
      });
      if (replacement !== undefined && replacement !== null) return String(replacement);
      return key;
    }

    if (formatted === null || formatted === undefined) return '';
    const text = String(formatted);
    return pseudo ? transform(text) : text;
  }

  function getDescription(key) {
    const parsed = parseTranslationKey(key);
    if (!parsed) return null;
    const found = lookupEntry(catalogs, localeChain, parsed.namespace, parsed.messageKey);
    return found ? found.entry.description || null : null;
  }

  return {
    t,
    has,
    getDescription,
    locale: effectiveLocale,
    chain: localeChain.slice(),
    mode,
    strict,
    pseudo
  };
}
