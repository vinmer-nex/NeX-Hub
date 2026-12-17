/**
 * Shared locale-aware formatting helpers for the renderer.
 *
 * The helpers are DOM-free and only talk to the current i18n facade, so every
 * still not migrated component that calls the legacy dom.js helpers gets the
 * active language immediately after a live switch.
 *
 * Public signatures of the legacy helpers are preserved; date helpers accept an
 * optional `now` as the second argument for deterministic tests.
 */

function isDateOnlyString(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

function parseTimestamp(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;

  if (text.indexOf('T') !== -1 || text.indexOf('Z') !== -1 || text.indexOf('+') !== -1) {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  // SQLite stores timestamps as "YYYY-MM-DD HH:MM:SS" without a zone; these
  // values are UTC moments.
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(text)) {
    const date = new Date(text.replace(/\s+/, 'T') + 'Z');
    if (!Number.isNaN(date.getTime())) return date;
  }

  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function resolveNow(now) {
  if (now === undefined || now === null) return Date.now();
  if (now instanceof Date) {
    const time = now.getTime();
    return Number.isNaN(time) ? Date.now() : time;
  }
  if (typeof now === 'number') return Number.isFinite(now) ? now : Date.now();
  if (typeof now === 'string') {
    const date = parseTimestamp(now);
    return date ? date.getTime() : Date.now();
  }
  return Date.now();
}

function yearOfDateOnly(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  return match ? Number(match[1]) : null;
}

export function createLocaleFormatHelpers(getI18n) {
  function current() {
    if (typeof getI18n !== 'function') return null;
    try {
      return getI18n() || null;
    } catch (error) {
      return null;
    }
  }

  function message(i18n, key, params) {
    if (!i18n) return '';
    return i18n.t(key, params);
  }

  function formatCalendarDate(i18n, value, nowMs, fallback) {
    let year = null;
    if (typeof value === 'string' && isDateOnlyString(value)) {
      year = yearOfDateOnly(value);
    } else if (value instanceof Date) {
      year = value.getFullYear();
    } else {
      const parsed = parseTimestamp(value);
      year = parsed ? parsed.getFullYear() : null;
    }

    const options = { day: 'numeric', month: 'short', fallback };
    if (year !== null && year !== new Date(nowMs).getFullYear()) {
      options.year = 'numeric';
    }
    return i18n.format.formatDateOnly(value, options);
  }

  function relative(i18n, date, nowMs, unit, style) {
    return i18n.format.formatRelativeTime(date, {
      now: new Date(nowMs),
      unit,
      numeric: 'always',
      style
    });
  }

  // Legacy dom.js formatDate(iso).
  function formatDate(iso, now) {
    if (!iso) return '';
    const i18n = current();
    if (!i18n) return typeof iso === 'string' ? iso : '';
    const nowMs = resolveNow(now);

    if (isDateOnlyString(iso)) {
      return formatCalendarDate(i18n, iso, nowMs, iso);
    }

    const date = parseTimestamp(iso);
    if (!date) return typeof iso === 'string' ? iso : '';

    const diff = Math.max(0, nowMs - date.getTime());
    if (diff < 60000) return message(i18n, 'common:time.justNow');
    if (diff < 3600000) return relative(i18n, date, nowMs, 'minute', 'short');
    if (diff < 86400000) return relative(i18n, date, nowMs, 'hour', 'short');
    if (diff < 604800000) return relative(i18n, date, nowMs, 'day', 'short');
    return formatCalendarDate(i18n, date, nowMs, iso);
  }

  // Legacy dom.js formatDateShort(iso).
  function formatDateShort(iso, now) {
    if (!iso) return '';
    const i18n = current();
    if (!i18n) return '';
    const nowMs = resolveNow(now);

    if (isDateOnlyString(iso)) {
      return i18n.format.formatDateOnly(iso, {
        day: 'numeric',
        month: 'short',
        fallback: iso
      });
    }

    const date = parseTimestamp(iso);
    if (!date) return typeof iso === 'string' ? iso : '';

    const diff = Math.max(0, nowMs - date.getTime());
    if (diff < 60000) return message(i18n, 'common:time.justNow');
    if (diff < 3600000) return relative(i18n, date, nowMs, 'minute', 'short');
    if (diff < 86400000) return message(i18n, 'common:date.today');
    if (diff < 172800000) return message(i18n, 'common:date.yesterday');
    return i18n.format.formatDateOnly(date, {
      day: 'numeric',
      month: 'short',
      fallback: iso
    });
  }

  // Legacy dom.js formatRelativeTime(value); optional `now` for tests.
  function formatRelativeTime(value, now) {
    if (!value) return '';
    const i18n = current();
    if (!i18n) return '';

    const date = parseTimestamp(value);
    if (!date) return '';

    const nowMs = resolveNow(now);
    const diff = Math.max(0, nowMs - date.getTime());
    if (diff < 60000) return message(i18n, 'common:time.justNowLower');

    let unit = 'day';
    if (diff < 3600000) unit = 'minute';
    else if (diff < 86400000) unit = 'hour';

    return i18n.format.formatRelativeTime(date, {
      now: new Date(nowMs),
      unit,
      numeric: 'always',
      style: 'long',
      fallback: ''
    });
  }

  // Legacy dom.js formatDateAbsolute(iso).
  function formatDateAbsolute(iso, now) {
    if (!iso) return '';
    const i18n = current();
    if (!i18n) return typeof iso === 'string' ? iso : '';
    const nowMs = resolveNow(now);

    if (isDateOnlyString(iso)) {
      return formatCalendarDate(i18n, iso, nowMs, iso);
    }

    const date = parseTimestamp(iso);
    if (!date) return typeof iso === 'string' ? iso : '';
    return formatCalendarDate(i18n, date, nowMs, iso);
  }

  // Legacy dom.js formatDateFull(iso).
  function formatDateFull(iso) {
    if (!iso) return '';
    const i18n = current();
    if (!i18n) return typeof iso === 'string' ? iso : '';
    const value = isDateOnlyString(iso) ? iso : parseTimestamp(iso);
    if (!value) return typeof iso === 'string' ? iso : '';
    return i18n.format.formatDateOnly(value, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      fallback: typeof iso === 'string' ? iso : ''
    });
  }

  // Legacy dom.js formatFileSize(bytes).
  function formatFileSize(bytes) {
    const i18n = current();
    if (!bytes) return i18n ? message(i18n, 'common:fileSize.bytes', { value: '0' }) : '0 B';

    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) {
      return i18n ? message(i18n, 'common:fileSize.bytes', { value: '0' }) : '0 B';
    }

    if (!i18n) {
      if (value < 1024) return value + ' B';
      if (value < 1048576) return (value / 1024).toFixed(1) + ' KB';
      if (value < 1073741824) return (value / 1048576).toFixed(1) + ' MB';
      return (value / 1073741824).toFixed(2) + ' GB';
    }

    if (value < 1024) {
      return message(i18n, 'common:fileSize.bytes', {
        value: i18n.format.formatNumber(value, { maximumFractionDigits: 0 })
      });
    }
    if (value < 1048576) {
      return message(i18n, 'common:fileSize.kb', {
        value: i18n.format.formatNumber(value / 1024, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1
        })
      });
    }
    if (value < 1073741824) {
      return message(i18n, 'common:fileSize.mb', {
        value: i18n.format.formatNumber(value / 1048576, {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1
        })
      });
    }
    return message(i18n, 'common:fileSize.gb', {
      value: i18n.format.formatNumber(value / 1073741824, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      })
    });
  }

  return {
    formatDate,
    formatDateShort,
    formatRelativeTime,
    formatDateAbsolute,
    formatDateFull,
    formatFileSize
  };
}
