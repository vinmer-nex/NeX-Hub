// Pure helpers for the application language setting. Kept free of Electron
// and the database so they can be unit-tested in plain Node.

const LANGUAGE_MODES = Object.freeze(['system', 'ru', 'en']);
const DEFAULT_LANGUAGE_MODE = 'system';
const FALLBACK_LOCALE = 'ru';

function isLanguageMode(value) {
  return typeof value === 'string' && LANGUAGE_MODES.indexOf(value) !== -1;
}

function normalizeLanguageMode(value) {
  return isLanguageMode(value) ? value : DEFAULT_LANGUAGE_MODE;
}

// "en-US" / "en_US" -> "en"; garbage -> ''.
function baseLanguage(tag) {
  const cleaned = String(tag == null ? '' : tag).trim().replace(/_/g, '-');
  if (!cleaned) return '';
  const base = cleaned.split('-')[0].toLowerCase();
  return /^[a-z]{2,8}$/.test(base) ? base : '';
}

// Requested locale for a mode. For `system` we ask the catalog loader for the
// OS language; its fallback chain (language-region -> language -> ru) picks the
// effective catalog, or `ru` when the language is not shipped.
function requestedLocaleFor(mode, systemLocale) {
  if (isLanguageMode(mode) && mode !== 'system') return mode;
  return baseLanguage(systemLocale) || FALLBACK_LOCALE;
}

module.exports = {
  LANGUAGE_MODES,
  DEFAULT_LANGUAGE_MODE,
  FALLBACK_LOCALE,
  isLanguageMode,
  normalizeLanguageMode,
  baseLanguage,
  requestedLocaleFor
};
