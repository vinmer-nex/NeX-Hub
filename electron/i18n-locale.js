// Pure helpers for the application language setting. Kept free of Electron
// and the database so they can be unit-tested in plain Node.

const LANGUAGE_MODES = Object.freeze(['ru', 'en']);
const DEFAULT_LANGUAGE_MODE = 'ru';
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

// Initial/migrated setting: detect the UI language once from the OS locale.
// Only shipped interface languages (`ru`, `en`) are selectable; an unsupported
// or empty system language falls back to `ru`. Region stays available for
// Intl formatting via locale tags, not as a separate language mode.
function initialLanguageFor(systemLocale) {
  const language = baseLanguage(systemLocale);
  return isLanguageMode(language) ? language : FALLBACK_LOCALE;
}

module.exports = {
  LANGUAGE_MODES,
  DEFAULT_LANGUAGE_MODE,
  FALLBACK_LOCALE,
  isLanguageMode,
  normalizeLanguageMode,
  baseLanguage,
  initialLanguageFor
};
