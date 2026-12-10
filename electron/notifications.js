'use strict';

const path = require('path');
const { app, BrowserWindow, Notification, ipcMain } = require('electron');
const db = require('./db');
const settings = require('./app-settings');

const KEYS = {
  enabled: 'notifications_enabled',
  desktop: 'notifications_desktop',
  scripts: 'notifications_scripts',
  capture: 'notifications_capture',
  updates: 'notifications_updates',
  deadlines: 'notifications_deadlines'
};

const HISTORY_KEY = 'notifications_history';
const HISTORY_LIMIT = 100;
const TITLE_LIMIT = 140;
const BODY_LIMIT = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

let ipcRegistered = false;
let getMainWindow = function() { return null; };
let ensureWindow = function() { return null; };
let deadlineTimer = null;
let initialized = false;

function currentUser() {
  try {
    const session = require('./session');
    return session.getCurrentUser();
  } catch (e) {
    return null;
  }
}

function currentUserId() {
  const user = currentUser();
  return user ? user.id : null;
}

function isEnabled(key) {
  if (!settings.getBool(KEYS.enabled, true)) return false;
  if (key === 'script') return settings.getBool(KEYS.scripts, true);
  if (key === 'capture') return settings.getBool(KEYS.capture, true);
  if (key === 'update') return settings.getBool(KEYS.updates, true);
  if (key === 'deadline') return settings.getBool(KEYS.deadlines, true);
  return true;
}

function getState() {
  return {
    enabled: settings.getBool(KEYS.enabled, true),
    desktop: settings.getBool(KEYS.desktop, true),
    scripts: settings.getBool(KEYS.scripts, true),
    capture: settings.getBool(KEYS.capture, true),
    updates: settings.getBool(KEYS.updates, true),
    deadlines: settings.getBool(KEYS.deadlines, true),
    supported: Notification.isSupported()
  };
}

function applySettings(patch) {
  const input = patch || {};
  if (input.enabled !== undefined) settings.setBool(KEYS.enabled, !!input.enabled);
  if (input.desktop !== undefined) settings.setBool(KEYS.desktop, !!input.desktop);
  if (input.scripts !== undefined) settings.setBool(KEYS.scripts, !!input.scripts);
  if (input.capture !== undefined) settings.setBool(KEYS.capture, !!input.capture);
  if (input.updates !== undefined) settings.setBool(KEYS.updates, !!input.updates);
  if (input.deadlines !== undefined) settings.setBool(KEYS.deadlines, !!input.deadlines);
  return getState();
}

/* ============================= История ============================= */

function readHistory() {
  const raw = settings.get(HISTORY_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(function(item) { return item && typeof item === 'object' && item.id; })
      .sort(function(a, b) { return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0); })
      .slice(0, HISTORY_LIMIT);
  } catch (e) {
    return [];
  }
}

function writeHistory(list) {
  settings.set(HISTORY_KEY, JSON.stringify((list || []).slice(0, HISTORY_LIMIT)));
}

function getHistory() {
  const userId = currentUserId();
  if (!userId) return [];
  return readHistory().filter(function(item) {
    return item.userId == null || String(item.userId) === String(userId);
  });
}

function unreadCount(items) {
  return (items || []).filter(function(item) { return !item.read; }).length;
}

function broadcast(payload) {
  BrowserWindow.getAllWindows().forEach(function(win) {
    try {
      if (!win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send('nexhub:notification', payload);
      }
    } catch (e) {}
  });
}

function broadcastChange() {
  const items = getHistory();
  broadcast({ type: 'changed', items: items, unread: unreadCount(items) });
}

/* ============================= Создание ============================= */

function makeId() {
  return 'ntf_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function cleanText(value, limit) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function hasRecentDuplicate(list, dedupeKey, windowMs) {
  if (!dedupeKey) return false;
  const limit = Number(windowMs) || DAY_MS;
  return list.some(function(item) {
    return item.dedupeKey === dedupeKey && Date.now() - (Number(item.createdAt) || 0) < limit;
  });
}

function push(kind, data) {
  if (!isEnabled(kind)) return null;

  const userId = currentUserId();
  if (!userId) return null;

  const input = data || {};
  const list = readHistory();
  const dedupeKey = input.dedupeKey ? String(input.dedupeKey) : '';
  const own = list.filter(function(entry) {
    return entry.userId == null || String(entry.userId) === String(userId);
  });
  if (hasRecentDuplicate(own, dedupeKey, input.dedupeWindowMs)) return null;

  const item = {
    id: makeId(),
    type: kind,
    title: cleanText(input.title || 'Уведомление', TITLE_LIMIT),
    body: cleanText(input.body || '', BODY_LIMIT),
    createdAt: Date.now(),
    read: false,
    userId: userId,
    action: input.action && typeof input.action === 'object' ? input.action : null,
    dedupeKey: dedupeKey || undefined
  };

  list.unshift(item);
  writeHistory(list);

  broadcast({ type: 'added', item: item });
  showDesktopNotification(item);
  return item;
}

function anyWindowFocused() {
  return BrowserWindow.getAllWindows().some(function(win) {
    try { return !win.isDestroyed() && win.isVisible() && win.isFocused(); } catch (e) { return false; }
  });
}

function showDesktopNotification(item) {
  if (!settings.getBool(KEYS.desktop, true)) return;
  if (!Notification.isSupported()) return;
  if (anyWindowFocused()) return;

  try {
    const notification = new Notification({
      title: item.title,
      body: item.body || undefined,
      icon: path.join(__dirname, 'assets', 'icon.png'),
      silent: false
    });

    notification.on('click', function() {
      showMainWindow();
      navigate(item.action);
    });

    notification.show();
  } catch (e) {
    // Системные уведомления могут быть отключены политикой ОС.
  }
}

function showMainWindow() {
  let win = null;
  try { win = getMainWindow(); } catch (e) { win = null; }
  if (!win || win.isDestroyed()) {
    try { win = ensureWindow(); } catch (e) { win = null; }
  }
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function navigate(action) {
  if (!action) return;
  let win = null;
  try { win = getMainWindow(); } catch (e) { win = null; }
  if (!win || win.isDestroyed()) {
    try { win = ensureWindow(); } catch (e) { win = null; }
  }
  if (!win) return;

  const send = function() {
    try {
      if (!win.isDestroyed()) win.webContents.send('nexhub:navigate', action);
    } catch (e) {}
  };

  try {
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
    else send();
  } catch (e) {}
}

/* ============================= События приложения ============================= */

function pushCapture(saved) {
  if (!saved) return null;
  const isTask = saved.kind === 'task';
  const title = isTask ? 'Задача добавлена' : 'Заметка добавлена';
  const parts = [];
  if (saved.title) parts.push(saved.title);
  if (saved.projectName) parts.push(saved.projectName);

  return push('capture', {
    title: title,
    body: parts.join(' · '),
    action: saved.projectId
      ? { view: 'detail', projectId: saved.projectId, tab: isTask ? 'checklist' : 'notes' }
      : null,
    dedupeKey: 'capture:' + String(saved.itemId || saved.title || Date.now())
  });
}

function handleScriptEvent(ev) {
  if (!ev || ev.type !== 'exit' || ev.stopped) return;
  const projectId = ev.projectId;
  const scriptId = ev.scriptId;
  if (!projectId || !scriptId) return;

  let info = null;
  try {
    info = db.prepare(
      'SELECT s.name AS script_name, p.name AS project_name ' +
      'FROM project_scripts s JOIN projects p ON p.id = s.project_id ' +
      'WHERE s.id = ? AND s.project_id = ?'
    ).get(scriptId, projectId);
  } catch (e) {
    info = null;
  }

  const failed = ev.code != null ? Number(ev.code) !== 0 : true;
  const scriptName = (info && info.script_name) || 'Скрипт';
  const projectName = (info && info.project_name) || '';
  const details = [];
  if (projectName) details.push(projectName);
  if (failed && ev.code != null) details.push('код ' + ev.code);
  if (!failed && ev.durationMs) details.push(Math.max(1, Math.round(ev.durationMs / 1000)) + ' с');

  return push('script', {
    title: failed ? 'Скрипт завершился с ошибкой' : 'Скрипт завершён',
    body: [scriptName].concat(details).join(' · '),
    action: {
      view: 'detail',
      projectId: projectId,
      tab: 'scripts',
      scriptId: scriptId
    },
    dedupeKey: 'script:' + String(ev.runId || scriptId + ':' + Date.now())
  });
}

function pushUpdate(info) {
  const version = info && info.version ? String(info.version) : '';
  return push('update', {
    title: 'Доступно обновление NeX Hub',
    body: version ? 'Версия ' + version + ' уже готова к установке.' : 'Новая версия уже доступна.',
    action: { view: 'settings', tab: 'about' },
    dedupeKey: 'update:' + (version || 'latest'),
    dedupeWindowMs: 7 * DAY_MS
  });
}

/* ============================= Дедлайны ============================= */

function dayKey(date) {
  const d = date || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function deadlineLabel(value, diffDays) {
  if (diffDays < 0) return 'Просрочен дедлайн';
  if (diffDays === 0) return 'Дедлайн сегодня';
  if (diffDays === 1) return 'Дедлайн завтра';
  return 'Скоро дедлайн';
}

function parseDeadline(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const date = raw.length === 10 ? new Date(raw + 'T00:00:00') : new Date(raw);
  return isNaN(date.getTime()) ? null : date;
}

function checkDeadlines() {
  if (!settings.getBool(KEYS.enabled, true)) return [];
  if (!settings.getBool(KEYS.deadlines, true)) return [];

  const userId = currentUserId();
  if (!userId) return [];

  let rows = [];
  try {
    rows = db.prepare(
      "SELECT id, name, deadline FROM projects " +
      "WHERE user_id = ? AND deleted_at IS NULL AND status IN ('active', 'paused') " +
      "AND deadline IS NOT NULL AND deadline <> '' " +
      "AND date(deadline) <= date('now', '+1 day') " +
      "ORDER BY date(deadline) ASC LIMIT 8"
    ).all(userId);
  } catch (e) {
    return [];
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const key = dayKey(today);

  rows.forEach(function(row) {
    const due = parseDeadline(row.deadline);
    if (!due) return;
    const dueDay = new Date(due.getFullYear(), due.getMonth(), due.getDate());
    const diffDays = Math.round((dueDay.getTime() - today.getTime()) / DAY_MS);
    push('deadline', {
      title: deadlineLabel(row.deadline, diffDays),
      body: row.name + ' · ' + due.toLocaleDateString('ru', { day: 'numeric', month: 'long' }),
      action: { view: 'detail', projectId: row.id, tab: 'notes' },
      dedupeKey: 'deadline:' + row.id + ':' + key,
      dedupeWindowMs: 20 * 60 * 60 * 1000
    });
  });

  return rows;
}

/* ============================= IPC ============================= */

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle('nexhub:notifications:state', function() {
    return getState();
  });

  ipcMain.handle('nexhub:notifications:list', function() {
    const items = getHistory();
    return {
      items: items,
      unread: unreadCount(items),
      settings: getState()
    };
  });

  ipcMain.handle('nexhub:notifications:update', function(e, patch) {
    return applySettings(patch);
  });

  ipcMain.handle('nexhub:notifications:read', function(e, id) {
    const target = String(id || '');
    const list = readHistory();
    let changed = false;
    list.forEach(function(item) {
      if (item.id === target && !item.read) {
        item.read = true;
        changed = true;
      }
    });
    if (changed) {
      writeHistory(list);
      broadcastChange();
    }
    return getHistory();
  });

  ipcMain.handle('nexhub:notifications:read-all', function() {
    const userId = currentUserId();
    if (!userId) return [];
    const list = readHistory();
    list.forEach(function(item) {
      if (item.userId == null || String(item.userId) === String(userId)) item.read = true;
    });
    writeHistory(list);
    broadcastChange();
    return getHistory();
  });

  ipcMain.handle('nexhub:notifications:clear', function() {
    const userId = currentUserId();
    const list = readHistory();
    const next = userId
      ? list.filter(function(item) {
          return item.userId != null && String(item.userId) !== String(userId);
        })
      : [];
    writeHistory(next);
    broadcastChange();
    return getHistory();
  });

  ipcMain.handle('nexhub:notifications:check', function() {
    checkDeadlines();
    return true;
  });
}

function init(options) {
  const opts = options || {};
  if (typeof opts.getMainWindow === 'function') getMainWindow = opts.getMainWindow;
  if (typeof opts.ensureWindow === 'function') ensureWindow = opts.ensureWindow;

  registerIpc();

  if (!app.isReady()) return;
  if (initialized) return;
  initialized = true;

  // Напоминания проверяем нечасто: дедупликация всё равно не даст
  // показать одно и то же событие дважды за день.
  checkDeadlines();
  if (!deadlineTimer) {
    deadlineTimer = setInterval(checkDeadlines, 6 * 60 * 60 * 1000);
    if (deadlineTimer.unref) deadlineTimer.unref();
  }
}

function cleanup() {
  if (deadlineTimer) {
    clearInterval(deadlineTimer);
    deadlineTimer = null;
  }
}

module.exports = {
  init,
  cleanup,
  getState,
  applySettings,
  getHistory,
  push,
  pushCapture,
  pushUpdate,
  handleScriptEvent,
  checkDeadlines
};
