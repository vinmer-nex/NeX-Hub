import auth from './auth.js';
import { svgIcon, escapeHTML, showToast, formatRelativeTime } from './utils/dom.js';
import { t, format, onLanguageChanged } from './i18n/runtime.mjs';
import { getErrorMessage } from './utils/errors.mjs';
import { normalizeNotificationItem, renderNotificationItem, renderNotificationTime } from './utils/notifications-render.mjs';

const bridge = window.nexhub && window.nexhub.notifications ? window.nexhub.notifications : null;

const DEFAULT_SETTINGS = {
  enabled: true,
  desktop: true,
  scripts: true,
  capture: true,
  updates: true,
  deadlines: true,
  supported: true
};

const state = {
  items: [],
  unread: 0,
  settings: null,
  loaded: false,
  open: false,
  initialized: false,
  panel: null
};

function normalizeItem(item) {
  return normalizeNotificationItem(item);
}

function applyPayload(payload) {
  const data = payload || {};
  const items = Array.isArray(data.items) ? data.items.map(normalizeItem).filter(Boolean) : [];
  state.items = items;
  state.unread = data.unread != null
    ? Math.max(0, Number(data.unread) || 0)
    : items.filter(function(item) { return !item.read; }).length;
  state.loaded = true;
  updateBadge();
  if (state.open) renderPanel();
}

function itemBelongsToCurrentUser(item) {
  if (!item) return false;
  if (!auth.user) return item.userId == null;
  return item.userId == null || String(item.userId) === String(auth.user.id);
}

function handleEvent(payload) {
  if (!payload) return;

  if (payload.type === 'added' && payload.item) {
    const item = normalizeItem(payload.item);
    if (!item || !itemBelongsToCurrentUser(item)) return;
    if (!state.items.some(function(existing) { return existing.id === item.id; })) {
      state.items.unshift(item);
      state.items = state.items.slice(0, 100);
    }
    state.unread = state.items.filter(function(entry) { return !entry.read; }).length;
    updateBadge();
    if (state.open) renderPanel();
    return;
  }

  if (payload.type === 'changed') {
    applyPayload(payload);
  }
}

export function initNotifications() {
  if (state.initialized) return;
  state.initialized = true;

  if (bridge && typeof bridge.onEvent === 'function') {
    bridge.onEvent(handleEvent);
  }

  document.addEventListener('keydown', function(e) {
    if (!state.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closePanel();
    }
  });

  document.addEventListener('pointerdown', function(e) {
    if (!state.open) return;
    const panel = document.getElementById('notifPanel');
    if (panel && panel.contains(e.target)) return;
    if (e.target.closest && e.target.closest('.notif-bell-btn')) return;
    closePanel();
  }, true);
}

export async function loadNotifications() {
  if (!bridge) {
    state.settings = state.settings || Object.assign({}, DEFAULT_SETTINGS);
    state.loaded = true;
    updateBadge();
    return state;
  }

  try {
    const data = await bridge.list();
    applyPayload(data);
    if (data && data.settings) state.settings = data.settings;
  } catch (e) {
    state.loaded = true;
    updateBadge();
  }
  return state;
}

export function renderNotificationButton() {
  if (!auth.isLoggedIn()) return '';

  const unread = state.unread;
  return '<button class="btn-icon notif-bell-btn' + (unread ? ' has-unread' : '') + '" data-notif-bell type="button" data-hover-tip="' + escapeHTML(t('widgets:notifications.title')) + '" aria-label="' + escapeHTML(t('widgets:notifications.title')) + '">' +
    svgIcon('bell') +
    '<span class="notif-bell-badge"' + (unread ? '' : ' hidden') + '>' + (unread > 99 ? '99+' : unread) + '</span>' +
  '</button>';
}

export function bindNotificationButton() {
  const buttons = document.querySelectorAll('.notif-bell-btn');
  buttons.forEach(function(btn) {
    if (btn.dataset.notifBound === '1') return;
    btn.dataset.notifBound = '1';
    btn.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();
      if (state.open) closePanel();
      else openPanel(btn);
    });
  });
}

export function updateBadge() {
  const buttons = document.querySelectorAll('.notif-bell-btn');
  if (!buttons.length) return;
  const unread = state.unread;
  const text = unread > 99 ? '99+' : String(unread);
  buttons.forEach(function(btn) {
    btn.classList.toggle('has-unread', unread > 0);
    const badge = btn.querySelector('.notif-bell-badge');
    if (!badge) return;
    badge.textContent = text;
    if (unread) badge.removeAttribute('hidden');
    else badge.setAttribute('hidden', '');
  });
}

export async function getNotificationSettings() {
  if (state.settings) return state.settings;
  if (!bridge) return Object.assign({}, DEFAULT_SETTINGS);

  try {
    state.settings = await bridge.state();
  } catch (e) {
    state.settings = Object.assign({}, DEFAULT_SETTINGS);
  }
  return state.settings;
}

export async function updateNotificationSettings(patch) {
  if (!bridge) {
    state.settings = Object.assign({}, state.settings || DEFAULT_SETTINGS, patch || {});
    return state.settings;
  }
  const next = await bridge.update(patch || {});
  state.settings = next;
  return next;
}

export async function getNotificationHistory() {
  if (!state.loaded) await loadNotifications();
  return state.items.slice();
}

export async function clearNotificationHistory() {
  if (bridge) await bridge.clear();
  state.items = [];
  state.unread = 0;
  updateBadge();
  if (state.open) renderPanel();
}

async function markRead(id) {
  const item = state.items.find(function(entry) { return entry.id === id; });
  if (!item || item.read) return;
  item.read = true;
  state.unread = Math.max(0, state.unread - 1);
  updateBadge();
  if (state.open) renderPanel();
  if (bridge) {
    try { await bridge.markRead(id); } catch (e) { /* локально уже отмечено */ }
  }
}

async function markAllRead() {
  const changed = state.items.some(function(item) { return !item.read; });
  if (!changed) return;
  state.items.forEach(function(item) { item.read = true; });
  state.unread = 0;
  updateBadge();
  if (state.open) renderPanel();
  if (bridge) {
    try { await bridge.markAllRead(); } catch (e) {
      showToast(t('widgets:notifications.markFailed'), true);
    }
  }
}

function typeIcon(type) {
  if (type === 'script') return 'terminal';
  if (type === 'capture') return 'plus';
  if (type === 'update') return 'download';
  if (type === 'deadline') return 'clock';
  return 'bell';
}

function itemHTML(item) {
  const icon = typeIcon(item.type);
  const rendered = renderNotificationItem(item, { t: t, format: format });
  const time = renderNotificationTime(item, formatRelativeTime);
  return '<button class="notif-item' + (item.read ? '' : ' is-unread') + '" type="button" data-id="' + escapeHTML(item.id) + '">' +
    '<span class="notif-ico is-' + escapeHTML(item.type) + '">' + svgIcon(icon, 'sm') + '</span>' +
    '<span class="notif-text">' +
      '<span class="notif-title">' + escapeHTML(rendered.title) + '</span>' +
      (rendered.body ? '<span class="notif-body">' + escapeHTML(rendered.body) + '</span>' : '') +
      '<span class="notif-time">' + escapeHTML(time) + '</span>' +
    '</span>' +
    (item.read ? '' : '<span class="notif-dot" aria-label="' + escapeHTML(t('widgets:notifications.unread')) + '"></span>') +
  '</button>';
}

function panelHTML() {
  const items = state.items;
  const body = items.length
    ? items.map(itemHTML).join('')
    : '<div class="notif-empty">' + svgIcon('bell', 'lg') + '<span>' + escapeHTML(t('widgets:notifications.empty')) + '</span></div>';

  return '<div class="notif-panel-head">' +
      '<span class="notif-panel-title">' + escapeHTML(t('widgets:notifications.title')) + '</span>' +
      '<div class="notif-panel-actions">' +
        '<button class="notif-link" id="notifReadAll" type="button"' + (state.unread ? '' : ' disabled') + '>' + escapeHTML(t('widgets:notifications.readAll')) + '</button>' +
        '<button class="notif-link" id="notifClear" type="button"' + (items.length ? '' : ' disabled') + '>' + escapeHTML(t('widgets:notifications.clear')) + '</button>' +
        '<button class="notif-icon-btn" id="notifClose" type="button" title="' + escapeHTML(t('widgets:notifications.close')) + '" aria-label="' + escapeHTML(t('widgets:notifications.close')) + '">' + svgIcon('x', 'sm') + '</button>' +
      '</div>' +
    '</div>' +
    '<div class="notif-list">' + body + '</div>';
}

function renderPanel() {
  let panel = document.getElementById('notifPanel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'notifPanel';
    panel.className = 'notif-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', t('widgets:notifications.title'));
    document.body.appendChild(panel);
  }
  state.panel = panel;
  panel.innerHTML = panelHTML();
  bindPanelEvents(panel);
}

function bindPanelEvents(panel) {
  const close = panel.querySelector('#notifClose');
  if (close) close.addEventListener('click', closePanel);

  const readAll = panel.querySelector('#notifReadAll');
  if (readAll) readAll.addEventListener('click', function() { markAllRead(); });

  const clear = panel.querySelector('#notifClear');
  if (clear) clear.addEventListener('click', function() {
    if (!window.confirm(t('widgets:notifications.clearConfirm'))) return;
    clearNotificationHistory().catch(function(err) {
      showToast(getErrorMessage(err, t, t('widgets:notifications.clearFailed')), true);
    });
  });

  panel.querySelectorAll('.notif-item[data-id]').forEach(function(el) {
    el.addEventListener('click', async function() {
      const id = el.dataset.id;
      const item = state.items.find(function(entry) { return entry.id === id; });
      if (!item) return;
      await markRead(id);
      closePanel();
      if (item.action) {
        try {
          const module = await import('./app.js');
          await module.navigateFromDesktop(item.action);
        } catch (e) { /* переход не должен ломать центр уведомлений */ }
      }
    });
  });
}

function positionPanel(panel, anchor) {
  const btn = anchor || document.querySelector('.notif-bell-btn');
  if (!panel || !btn) return;

  const margin = 12;
  const width = Math.min(344, window.innerWidth - margin * 2);
  const rect = btn.getBoundingClientRect();
  let left = rect.right - width;
  if (left < margin) left = margin;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;

  panel.style.width = width + 'px';
  panel.style.left = left + 'px';
  panel.style.right = 'auto';
  panel.style.top = Math.round(rect.bottom + 8) + 'px';
  panel.style.bottom = 'auto';
  panel.style.maxHeight = Math.max(200, Math.min(540, window.innerHeight - rect.bottom - 24)) + 'px';
}

export function openPanel(anchor) {
  if (!auth.isLoggedIn()) return;
  state.open = true;
  renderPanel();
  positionPanel(document.getElementById('notifPanel'), anchor);
  updateBadge();
  // Подтягиваем свежие события: между фокусом окна и кликом они могли появиться.
  loadNotifications();
}

export function closePanel() {
  state.open = false;
  const panel = document.getElementById('notifPanel');
  if (panel) panel.remove();
  state.panel = null;
}

// Небольшой помощник для настроек: сразу перерисовать бейдж после очистки.
export function refreshNotificationBadge() {
  updateBadge();
  if (state.open) renderPanel();
}

// Keep the open panel and the bell labels in the active language after a live
// switch; app.js re-renders the screen itself after this listener runs.
onLanguageChanged(function () {
  document.querySelectorAll('.notif-bell-btn').forEach(function (btn) {
    btn.dataset.hoverTip = t('widgets:notifications.title');
    btn.setAttribute('aria-label', t('widgets:notifications.title'));
  });
  if (state.open) renderPanel();
});
