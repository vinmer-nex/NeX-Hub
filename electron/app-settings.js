const db = require('./db');

// Небольшая обёртка над app_settings для новых модулей (трей, API, захват).
// В session.js исторически свои приватные хелперы — их не трогаем, чтобы не
// расширять поверхность изменений в уже работающей авторизации.
function get(key) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function set(key, value) {
  if (value === null || value === undefined) {
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
    return;
  }
  db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function getBool(key, fallback) {
  const value = get(key);
  if (value === null || value === undefined) return !!fallback;
  return value === '1' || value === 'true';
}

function setBool(key, value) {
  set(key, value ? '1' : '0');
}

module.exports = { get, set, getBool, setBool };
