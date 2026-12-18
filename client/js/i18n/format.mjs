/**
 * Locale-aware formatting layer.
 *
 * All formatters are DOM-free, accept a fallback for invalid input and never
 * return "Invalid Date". Calendar dates (YYYY-MM-DD) are parsed as local dates
 * so they do not shift because of UTC.
 */

import { DEFAULT_LOCALE, normalizeLocaleTag } from './catalog.mjs';

export const INVALID_FALLBACK = '—';

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const DATE_TIME_FIELDS = [
  'dateStyle', 'timeStyle', 'weekday', 'era', 'year', 'month', 'day',
  'hour', 'minute', 'second', 'fractionalSecondDigits', 'dayPeriod',
  'timeZoneName'
];

const UNIT_MS = {
  year: 365.2425 * 24 * 60 * 60 * 1000,
  quarter: (365.2425 / 4) * 24 * 60 * 60 * 1000,
  month: 30.436875 * 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  hour: 60 * 60 * 1000,
  minute: 60 * 1000,
  second: 1000
};

function isDateObject(value) {
  return value instanceof Date || Object.prototype.toString.call(value) === '[object Date]';
}

function parseDateOnly(text) {
  const match = DATE_ONLY_RE.exec(text);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(0);
  date.setHours(0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

/**
 * Converts a Date, timestamp or ISO string to a valid Date, or null.
 * YYYY-MM-DD strings become local calendar dates.
 */
export function toValidDate(value) {
  if (isDateObject(value)) {
    const time = value.getTime();
    return Number.isNaN(time) ? null : new Date(time);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    const dateOnly = parseDateOnly(text);
    if (dateOnly) return dateOnly;
    if (DATE_ONLY_RE.test(text)) return null;
    const time = Date.parse(text);
    if (Number.isNaN(time)) return null;
    return new Date(time);
  }
  return null;
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    const num = Number(text);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function cleanOptions(options, extraKeys = []) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return {};
  const result = {};
  for (const key of Object.keys(options)) {
    if (key === 'fallback' || extraKeys.includes(key)) continue;
    if (options[key] !== undefined) result[key] = options[key];
  }
  return result;
}

function fallbackOf(options, fallback) {
  if (options && typeof options === 'object' && options.fallback !== undefined) return options.fallback;
  if (fallback !== undefined) return fallback;
  return INVALID_FALLBACK;
}

function hasDateTimeField(options) {
  for (const key of DATE_TIME_FIELDS) {
    if (options[key] !== undefined) return true;
  }
  return false;
}

function weekdayFallback(locale) {
  const lower = locale.toLowerCase();
  const parts = lower.split('-');
  const lang = parts[0];
  const region = parts[1];
  const sundayFirstLanguages = new Set(['en']);
  const sundayFirstRegions = new Set(['US', 'CA', 'JP', 'IL', 'KR', 'PH', 'TW', 'HK', 'MO', 'MX', 'BR', 'AR', 'CO', 'PE', 'VE', 'ZA', 'IN', 'PK']);
  const saturdayFirstRegions = new Set(['AE', 'AF', 'BH', 'DJ', 'DZ', 'EG', 'IQ', 'IR', 'JO', 'KW', 'LY', 'OM', 'QA', 'SA', 'SD', 'SY', 'YE']);
  const regionUpper = region ? region.toUpperCase() : '';
  if (saturdayFirstRegions.has(regionUpper)) return 6;
  if (regionUpper && sundayFirstRegions.has(regionUpper)) return 7;
  if (lang === 'en') {
    if (!regionUpper || regionUpper === 'US') return 7;
    if (regionUpper === 'GB' || regionUpper === 'AU' || regionUpper === 'NZ' || regionUpper === 'IE' || regionUpper === 'CA') return 1;
    return 7;
  }
  if (sundayFirstLanguages.has(lang)) return 7;
  return 1;
}

export function getWeekInfo(locale) {
  const intlLocale = normalizeLocaleTag(locale) || DEFAULT_LOCALE;
  try {
    if (typeof Intl.Locale === 'function') {
      const loc = new Intl.Locale(intlLocale);
      const info = typeof loc.getWeekInfo === 'function'
        ? loc.getWeekInfo()
        : (loc.weekInfo || null);
      if (info && Number.isInteger(info.firstDay)) {
        return Object.freeze({
          firstDay: info.firstDay,
          weekend: Array.isArray(info.weekend) ? info.weekend.slice() : [6, 7],
          minimalDays: Number.isInteger(info.minimalDays) ? info.minimalDays : 4
        });
      }
    }
  } catch (error) {
    // Fall through to a conservative default.
  }
  return Object.freeze({
    firstDay: weekdayFallback(intlLocale),
    weekend: [6, 7],
    minimalDays: 4
  });
}

export function createFormatters(locale, options = {}) {
  const intlLocale = normalizeLocaleTag(locale) || DEFAULT_LOCALE;
  const invalidFallback = options.invalidFallback !== undefined ? options.invalidFallback : INVALID_FALLBACK;
  const dtCache = new Map();
  const nfCache = new Map();
  const lfCache = new Map();
  const rtfCache = new Map();
  const collatorCache = new Map();

  function getDateTimeFormat(formatOptions) {
    const cacheKey = JSON.stringify(formatOptions);
    if (dtCache.has(cacheKey)) return dtCache.get(cacheKey);
    let formatter = null;
    try {
      formatter = new Intl.DateTimeFormat(intlLocale, formatOptions);
    } catch (error) {
      formatter = null;
    }
    dtCache.set(cacheKey, formatter);
    return formatter;
  }

  function getNumberFormat(formatOptions) {
    const cacheKey = JSON.stringify(formatOptions);
    if (nfCache.has(cacheKey)) return nfCache.get(cacheKey);
    let formatter = null;
    try {
      formatter = new Intl.NumberFormat(intlLocale, formatOptions);
    } catch (error) {
      formatter = null;
    }
    nfCache.set(cacheKey, formatter);
    return formatter;
  }

  function getListFormat(formatOptions) {
    const cacheKey = JSON.stringify(formatOptions);
    if (lfCache.has(cacheKey)) return lfCache.get(cacheKey);
    let formatter = null;
    try {
      formatter = new Intl.ListFormat(intlLocale, formatOptions);
    } catch (error) {
      formatter = null;
    }
    lfCache.set(cacheKey, formatter);
    return formatter;
  }

  function getRelativeTimeFormat(formatOptions) {
    const cacheKey = JSON.stringify(formatOptions);
    if (rtfCache.has(cacheKey)) return rtfCache.get(cacheKey);
    let formatter = null;
    try {
      formatter = new Intl.RelativeTimeFormat(intlLocale, formatOptions);
    } catch (error) {
      formatter = null;
    }
    rtfCache.set(cacheKey, formatter);
    return formatter;
  }

  function getCollator(collatorOptions) {
    const cacheKey = JSON.stringify(collatorOptions || {});
    if (collatorCache.has(cacheKey)) return collatorCache.get(cacheKey);
    let collator = null;
    try {
      collator = new Intl.Collator(intlLocale, collatorOptions || {});
    } catch (error) {
      try {
        collator = new Intl.Collator(intlLocale);
      } catch (innerError) {
        collator = null;
      }
    }
    collatorCache.set(cacheKey, collator);
    return collator;
  }

  function formatWith(formatter, date, fallback) {
    if (!formatter || !date) return fallback;
    try {
      return formatter.format(date);
    } catch (error) {
      return fallback;
    }
  }

  function formatDate(value, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    const date = toValidDate(value);
    if (!date) return fallback;
    const clean = cleanOptions(formatOptions);
    const finalOptions = hasDateTimeField(clean)
      ? clean
      : { year: 'numeric', month: 'short', day: 'numeric', ...clean };
    return formatWith(getDateTimeFormat(finalOptions), date, fallback);
  }

  function formatTime(value, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    const date = toValidDate(value);
    if (!date) return fallback;
    const clean = cleanOptions(formatOptions);
    const finalOptions = hasDateTimeField(clean)
      ? clean
      : { hour: '2-digit', minute: '2-digit', ...clean };
    return formatWith(getDateTimeFormat(finalOptions), date, fallback);
  }

  function formatDateTime(value, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    const date = toValidDate(value);
    if (!date) return fallback;
    const clean = cleanOptions(formatOptions);
    const finalOptions = hasDateTimeField(clean)
      ? clean
      : { dateStyle: 'medium', timeStyle: 'short', ...clean };
    return formatWith(getDateTimeFormat(finalOptions), date, fallback);
  }

  function formatDateOnly(value, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    const date = toValidDate(value);
    if (!date) return fallback;
    const clean = cleanOptions(formatOptions);
    const finalOptions = hasDateTimeField(clean)
      ? clean
      : { year: 'numeric', month: 'short', day: 'numeric', ...clean };
    return formatWith(getDateTimeFormat(finalOptions), date, fallback);
  }

  function formatNumber(value, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    const number = toFiniteNumber(value);
    if (number === null) return fallback;
    const formatter = getNumberFormat(cleanOptions(formatOptions));
    if (!formatter) return fallback;
    try {
      return formatter.format(number);
    } catch (error) {
      return fallback;
    }
  }

  function formatPercent(value, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    const number = toFiniteNumber(value);
    if (number === null) return fallback;
    const clean = cleanOptions(formatOptions);
    const formatter = getNumberFormat({ style: 'percent', ...clean });
    if (!formatter) return fallback;
    try {
      return formatter.format(number);
    } catch (error) {
      return fallback;
    }
  }

  function formatList(items, formatOptions) {
    const fallback = fallbackOf(formatOptions, invalidFallback);
    if (!Array.isArray(items)) return fallback;
    if (items.length === 0) return '';
    const clean = cleanOptions(formatOptions);
    const formatter = getListFormat({ style: 'long', type: 'conjunction', ...clean });
    if (!formatter) return fallback;
    try {
      const values = items.map((item) => (item === null || item === undefined ? '' : String(item)));
      return formatter.format(values);
    } catch (error) {
      return fallback;
    }
  }

  function formatRelativeTime(value, relOptions) {
    const opts = relOptions && typeof relOptions === 'object' && !Array.isArray(relOptions) ? relOptions : {};
    const fallback = fallbackOf(opts, invalidFallback);
    const date = toValidDate(value);
    if (!date) return fallback;
    const nowValue = opts.now === undefined ? Date.now() : opts.now;
    const nowDate = toValidDate(nowValue);
    if (!nowDate) return fallback;

    const numeric = opts.numeric || 'auto';
    const style = opts.style || 'long';
    if (!['always', 'auto'].includes(numeric)) return fallback;
    if (!['long', 'short', 'narrow'].includes(style)) return fallback;

    const diffMs = date.getTime() - nowDate.getTime();
    const autoUnit = !opts.unit || opts.unit === 'auto';
    let unit = opts.unit || 'auto';
    if (autoUnit) {
      const abs = Math.abs(diffMs);
      if (abs >= UNIT_MS.year) unit = 'year';
      else if (abs >= UNIT_MS.month) unit = 'month';
      else if (abs >= UNIT_MS.week) unit = 'week';
      else if (abs >= UNIT_MS.day) unit = 'day';
      else if (abs >= UNIT_MS.hour) unit = 'hour';
      else if (abs >= UNIT_MS.minute) unit = 'minute';
      else unit = 'second';
    }
    if (!Object.prototype.hasOwnProperty.call(UNIT_MS, unit)) return fallback;

    const formatter = getRelativeTimeFormat({ numeric, style });
    if (!formatter) return fallback;

    let rounded = Math.round(diffMs / UNIT_MS[unit]);
    if (autoUnit) {
      // Promote the automatically selected unit when rounding reaches the
      // next unit boundary (e.g. 59.6 minutes -> 1 hour). Explicit `unit`
      // requests keep that exact unit.
      const autoOrder = ['second', 'minute', 'hour', 'day', 'week', 'month', 'year'];
      let index = autoOrder.indexOf(unit);
      while (index >= 0 && index < autoOrder.length - 1) {
        const next = autoOrder[index + 1];
        if (Math.abs(rounded) * UNIT_MS[unit] < UNIT_MS[next]) break;
        unit = next;
        rounded = Math.round(diffMs / UNIT_MS[unit]);
        index++;
      }
    }
    const safeValue = Object.is(rounded, -0) ? 0 : rounded;
    try {
      return formatter.format(safeValue, unit);
    } catch (error) {
      return fallback;
    }
  }

  function compare(a, b, collatorOptions) {
    const collator = getCollator(collatorOptions);
    if (!collator) {
      const left = String(a === null || a === undefined ? '' : a);
      const right = String(b === null || b === undefined ? '' : b);
      return left < right ? -1 : left > right ? 1 : 0;
    }
    return collator.compare(
      String(a === null || a === undefined ? '' : a),
      String(b === null || b === undefined ? '' : b)
    );
  }

  function sort(items, collatorOptions) {
    if (!Array.isArray(items)) return [];
    const collator = getCollator(collatorOptions);
    const copy = items.slice();
    if (!collator) return copy.sort();
    return copy.sort((a, b) => collator.compare(String(a ?? ''), String(b ?? '')));
  }

  const weekInfo = getWeekInfo(intlLocale);

  return Object.freeze({
    locale: intlLocale,
    formatDate,
    formatTime,
    formatDateTime,
    formatDateOnly,
    formatNumber,
    formatPercent,
    formatList,
    formatRelativeTime,
    compare,
    sort,
    collator: getCollator({}),
    getWeekInfo: () => weekInfo,
    firstDayOfWeek: weekInfo.firstDay,
    weekInfo
  });
}
