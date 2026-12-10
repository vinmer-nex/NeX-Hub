const db = require('./db');

// История и закладки NeX Browser. Все операции «мягкие»: ошибка БД не должна
// ломать навигацию, поэтому исключения глушим и возвращаем безопасный результат.

const HISTORY_LIMIT = 5000;
const bookmarkedUrls = new Set();

function text(value) {
  return String(value == null ? '' : value).trim();
}

function safeCall(fn, fallback) {
  try {
    return fn();
  } catch (e) {
    return fallback;
  }
}

function normalizeFavicon(value) {
  const url = text(value);
  if (!url) return '';
  if (/^data:image\//i.test(url)) return url.slice(0, 500000);
  if (/^https?:\/\//i.test(url)) return url.slice(0, 2048);
  return '';
}

/* ============================== Настройки ============================== */

function getState(key) {
  return safeCall(function() {
    const row = db.prepare('SELECT value FROM browser_state WHERE key = ?').get(String(key));
    if (!row || row.value == null) return null;
    try {
      return JSON.parse(row.value);
    } catch (e) {
      return null;
    }
  }, null);
}

function setState(key, value) {
  return safeCall(function() {
    db.prepare(
      'INSERT INTO browser_state (key, value) VALUES (?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(String(key), JSON.stringify(value));
    return true;
  }, false);
}

function getWindowBounds() {
  const value = getState('windowBounds');
  return value && typeof value === 'object' ? value : null;
}

function setWindowBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') return false;
  return setState('windowBounds', bounds);
}

function getSessionTabs() {
  const value = getState('sessionTabs');
  if (!value || !Array.isArray(value.tabs)) return { tabs: [], activeIndex: 0 };
  return {
    tabs: value.tabs.map(text).filter(Boolean),
    activeIndex: Number.isFinite(value.activeIndex) ? Math.max(0, Math.trunc(value.activeIndex)) : 0
  };
}

function setSessionTabs(tabs, activeIndex) {
  const list = Array.isArray(tabs) ? tabs.map(text).filter(Boolean) : [];
  return setState('sessionTabs', {
    tabs: list,
    activeIndex: Math.max(0, Math.trunc(Number(activeIndex) || 0))
  });
}

/* ================================ История =============================== */

const recordStatement = function() {
  return db.prepare(
    'INSERT INTO browser_history (url, title, favicon, visits, last_visit) ' +
    'VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP) ' +
    'ON CONFLICT(url) DO UPDATE SET ' +
    'visits = visits + 1, ' +
    'last_visit = CURRENT_TIMESTAMP, ' +
    "title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE title END, " +
    "favicon = CASE WHEN excluded.favicon <> '' THEN excluded.favicon ELSE favicon END"
  );
};

function recordVisit(url, title, favicon) {
  const target = text(url);
  if (!/^https?:\/\//i.test(target)) return false;
  return safeCall(function() {
    recordStatement().run(target.slice(0, 2048), text(title).slice(0, 500), normalizeFavicon(favicon));
    return true;
  }, false);
}

function updateVisitMeta(url, title, favicon) {
  const target = text(url);
  if (!/^https?:\/\//i.test(target)) return false;
  return safeCall(function() {
    const nextTitle = text(title);
    const nextFavicon = normalizeFavicon(favicon);
    if (!nextTitle && !nextFavicon) return false;
    if (nextTitle && nextFavicon) {
      db.prepare('UPDATE browser_history SET title = ?, favicon = ? WHERE url = ?')
        .run(nextTitle.slice(0, 500), nextFavicon, target);
    } else if (nextTitle) {
      db.prepare('UPDATE browser_history SET title = ? WHERE url = ?').run(nextTitle.slice(0, 500), target);
    } else {
      db.prepare('UPDATE browser_history SET favicon = ? WHERE url = ?').run(nextFavicon, target);
    }
    return true;
  }, false);
}

function mapHistoryRow(row) {
  return {
    id: row.id,
    url: row.url,
    title: row.title || '',
    favicon: row.favicon || '',
    visits: row.visits,
    lastVisit: row.last_visit
  };
}

function listHistory(query, limit) {
  const max = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const q = text(query);
  return safeCall(function() {
    const rows = q
      ? db.prepare(
        'SELECT id, url, title, favicon, visits, last_visit FROM browser_history ' +
        'WHERE contains_ci(url, ?) OR contains_ci(title, ?) ' +
        'ORDER BY last_visit DESC LIMIT ?'
      ).all(q, q, max)
      : db.prepare(
        'SELECT id, url, title, favicon, visits, last_visit FROM browser_history ' +
        'ORDER BY last_visit DESC LIMIT ?'
      ).all(max);
    return rows.map(mapHistoryRow);
  }, []);
}

function removeHistory(id) {
  const numeric = Number(id);
  if (!Number.isFinite(numeric)) return false;
  return safeCall(function() {
    const result = db.prepare('DELETE FROM browser_history WHERE id = ?').run(numeric);
    return result.changes > 0;
  }, false);
}

function clearHistory() {
  return safeCall(function() {
    db.prepare('DELETE FROM browser_history').run();
    return true;
  }, false);
}

function historyCount() {
  return safeCall(function() {
    const row = db.prepare('SELECT COUNT(*) AS total FROM browser_history').get();
    return row ? row.total : 0;
  }, 0);
}

/* =============================== Закладки =============================== */

function reloadBookmarkCache() {
  bookmarkedUrls.clear();
  safeCall(function() {
    db.prepare('SELECT url FROM browser_bookmarks').all().forEach(function(row) {
      bookmarkedUrls.add(row.url);
    });
  }, null);
}

function mapBookmarkRow(row) {
  return {
    id: row.id,
    url: row.url,
    title: row.title || '',
    favicon: row.favicon || '',
    createdAt: row.created_at
  };
}

function listBookmarks(query) {
  const q = text(query);
  return safeCall(function() {
    const rows = q
      ? db.prepare(
        'SELECT id, url, title, favicon, created_at FROM browser_bookmarks ' +
        'WHERE contains_ci(url, ?) OR contains_ci(title, ?) ' +
        'ORDER BY position ASC, id DESC'
      ).all(q, q)
      : db.prepare(
        'SELECT id, url, title, favicon, created_at FROM browser_bookmarks ' +
        'ORDER BY position ASC, id DESC'
      ).all();
    return rows.map(mapBookmarkRow);
  }, []);
}

function isBookmarked(url) {
  return bookmarkedUrls.has(text(url));
}

function toggleBookmark(url, title, favicon) {
  const target = text(url);
  if (!/^https?:\/\//i.test(target)) return { bookmarked: false, changed: false };

  if (bookmarkedUrls.has(target)) {
    safeCall(function() {
      db.prepare('DELETE FROM browser_bookmarks WHERE url = ?').run(target);
      return true;
    }, false);
    bookmarkedUrls.delete(target);
    return { bookmarked: false, changed: true };
  }

  const added = safeCall(function() {
    const row = db.prepare('SELECT COALESCE(MAX(position), 0) AS maxPos FROM browser_bookmarks').get();
    const position = (row ? row.maxPos : 0) + 1;
    db.prepare(
      'INSERT INTO browser_bookmarks (url, title, favicon, position) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(url) DO UPDATE SET title = excluded.title, favicon = excluded.favicon'
    ).run(target.slice(0, 2048), text(title).slice(0, 500), normalizeFavicon(favicon), position);
    return true;
  }, false);

  if (added) bookmarkedUrls.add(target);
  return { bookmarked: added, changed: added };
}

function removeBookmark(id) {
  const numeric = Number(id);
  if (!Number.isFinite(numeric)) return false;
  return safeCall(function() {
    const row = db.prepare('SELECT url FROM browser_bookmarks WHERE id = ?').get(numeric);
    const result = db.prepare('DELETE FROM browser_bookmarks WHERE id = ?').run(numeric);
    if (row) bookmarkedUrls.delete(row.url);
    return result.changes > 0;
  }, false);
}

function bookmarkCount() {
  return bookmarkedUrls.size;
}

function searchBookmarks(query, limit) {
  const q = text(query);
  const max = Math.min(Math.max(Number(limit) || 4, 1), 50);
  if (!q) return listBookmarks('').slice(0, max);
  return safeCall(function() {
    return db.prepare(
      'SELECT id, url, title, favicon, created_at FROM browser_bookmarks ' +
      'WHERE contains_ci(url, ?) OR contains_ci(title, ?) ' +
      'ORDER BY position ASC, id DESC LIMIT ?'
    ).all(q, q, max).map(mapBookmarkRow);
  }, []);
}

/* ============================== Частые сайты ========================== */

// Сайты для стартовой страницы: недавно посещённые, не больше одного адреса
// на host, чтобы восемь плиток не занял один и тот же сайт с разными путями.
function topSites(limit) {
  const max = Math.min(Math.max(Number(limit) || 8, 1), 24);
  return safeCall(function() {
    const rows = db.prepare(
      'SELECT url, title, favicon, visits FROM browser_history ' +
      'ORDER BY last_visit DESC, visits DESC LIMIT ?'
    ).all(Math.min(Math.max(max * 25, 100), 400));

    const items = [];
    const hosts = new Set();

    rows.forEach(function(row) {
      let host = '';
      try { host = new URL(row.url).host; } catch (e) { return; }
      if (!host || hosts.has(host)) return;
      hosts.add(host);
      items.push({
        url: row.url,
        title: row.title || host,
        favicon: row.favicon || '',
        host: host,
        visits: row.visits
      });
    });

    return items.slice(0, max);
  }, []);
}

/* ============================== Обслуживание =========================== */

reloadBookmarkCache();

// Держим историю в разумных пределах: старые записи удаляем при запуске.
safeCall(function() {
  db.prepare(
    'DELETE FROM browser_history WHERE id NOT IN ' +
    '(SELECT id FROM browser_history ORDER BY last_visit DESC LIMIT ?)'
  ).run(HISTORY_LIMIT);
}, null);

module.exports = {
  getState,
  setState,
  getWindowBounds,
  setWindowBounds,
  getSessionTabs,
  setSessionTabs,
  recordVisit,
  updateVisitMeta,
  listHistory,
  removeHistory,
  clearHistory,
  historyCount,
  listBookmarks,
  searchBookmarks,
  topSites,
  isBookmarked,
  toggleBookmark,
  removeBookmark,
  bookmarkCount
};
