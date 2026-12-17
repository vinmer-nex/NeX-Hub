/**
 * Synchronous i18n facade created after catalogs have been loaded.
 * Both the renderer and the main-process adapters build the same facade with a
 * different IntlMessageFormat source and catalog reader.
 */

import { createTranslator, detectMode, TranslationError } from './translator.mjs';
import { createFormatters } from './format.mjs';
import { pseudoTransform } from './pseudo.mjs';

function wrapFormatWithPseudo(format, transform) {
  const wrapped = {};
  for (const key of Object.keys(format)) {
    const value = format[key];
    if (key === 'locale' || key === 'compare' || key === 'sort' || key === 'collator' ||
        key === 'getWeekInfo' || key === 'firstDayOfWeek' || key === 'weekInfo') {
      wrapped[key] = value;
    } else if (typeof value === 'function') {
      wrapped[key] = (...args) => {
        const result = value(...args);
        return typeof result === 'string' ? transform(result) : result;
      };
    } else {
      wrapped[key] = value;
    }
  }
  return Object.freeze(wrapped);
}

/**
 * @param {object} options
 * @param {object} [options.loaded] Result of loadLocaleData()
 * @param {object} [options.manifest] Normalized manifest (if not using loaded)
 * @param {object} [options.catalogs] catalogs[locale][namespace] (if not using loaded)
 * @param {string[]} [options.chain] Locale chain (if not using loaded)
 * @param {string} [options.locale] Effective locale
 * @param {Function} options.IntlMessageFormat IntlMessageFormat constructor
 * @param {'production'|'development'|'test'} [options.mode]
 * @param {Function} [options.onMissing]
 * @param {Function} [options.onError]
 * @param {boolean} [options.strict]
 * @param {boolean} [options.pseudo]
 * @param {object} [options.formatOptions]
 */
export function createI18n(options = {}) {
  const loaded = options.loaded || options;
  const manifest = loaded.manifest || null;
  const catalogs = loaded.catalogs || {};
  const locale = loaded.locale || options.locale ||
    (Array.isArray(loaded.chain) && loaded.chain[0]) ||
    (manifest && manifest.fallbackLocale) ||
    'ru';
  const chain = Array.isArray(loaded.chain) && loaded.chain.length
    ? loaded.chain.slice()
    : [locale];
  if (!chain.includes(locale)) chain.unshift(locale);

  const mode = detectMode(options.mode);
  const pseudo = Boolean(options.pseudo);

  if (pseudo && mode === 'production') {
    throw new TranslationError(
      'PSEUDO_IN_PRODUCTION',
      'The pseudo-locale is dev-only and cannot be enabled in production mode'
    );
  }

  const translator = createTranslator({
    catalogs,
    chain,
    locale,
    IntlMessageFormat: options.IntlMessageFormat,
    mode,
    onMissing: options.onMissing,
    onError: options.onError,
    strict: options.strict,
    pseudo,
    pseudoTransform: options.pseudoTransform
  });

  const baseFormat = createFormatters(locale, options.formatOptions);
  const format = pseudo
    ? wrapFormatWithPseudo(baseFormat, options.pseudoTransform || pseudoTransform)
    : baseFormat;

  const localeEntry = manifest && Array.isArray(manifest.locales)
    ? manifest.locales.find((item) => item.code === locale)
    : null;

  return Object.freeze({
    locale,
    requestedLocale: loaded.requestedLocale || options.requestedLocale || locale,
    chain: chain.slice(),
    sourceLocale: (manifest && manifest.sourceLocale) || 'ru',
    fallbackLocale: (manifest && manifest.fallbackLocale) || 'ru',
    dir: localeEntry ? localeEntry.dir : 'ltr',
    namespaces: manifest && Array.isArray(manifest.namespaces) ? manifest.namespaces.slice() : [],
    mode: translator.mode,
    strict: translator.strict,
    pseudo: translator.pseudo,
    manifest,
    catalogs,
    t: translator.t,
    has: translator.has,
    getDescription: translator.getDescription,
    format
  });
}

export { createTranslator, TranslationError, MissingKeyError } from './translator.mjs';
export { createFormatters, toValidDate, getWeekInfo } from './format.mjs';
export { pseudoTransform } from './pseudo.mjs';
