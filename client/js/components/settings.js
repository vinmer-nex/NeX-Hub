import store from '../store.js';
import auth from '../auth.js';
import api from '../api.js';
import { svgIcon, escapeHTML, showToast, formatDate, formatRelativeTime, formatFileSize, userAvatar } from '../utils/dom.js';
import {
  ACCENTS, CORNERS, DENSITIES, SCALES, FONTS, PROJECT_TABS,
  setThemeMode, setAccent, setCustomAccent, setCorners, setDensity, setScale, setFont,
  resetAppearance,
  getCustomAccentColor, normalizeHex,
  getVisibleProjectTabs, setVisibleProjectTabs
} from '../appearance.js';
import security from '../security.js';
import { openModal } from './modal.js';
import { getApiPresence } from '../api-presence.js';
import { renderUpdateSettings, bindUpdateSettingsEvents } from './update.js';
import {
  getNotificationSettings, updateNotificationSettings,
  getNotificationHistory, clearNotificationHistory
} from '../notifications.js';
import {
  HOTKEY_ACTIONS, HOTKEY_GROUPS, SYSTEM_SHORTCUTS,
  getShortcutMap, setShortcut, resetShortcut, resetAllShortcuts, isShortcutChanged,
  comboFromEvent, formatComboTokens, validateCombo, findConflict,
  setHotkeysRecording
} from '../hotkeys.js';
import { t, format, getLanguageState, setLanguageMode } from '../i18n/runtime.mjs';
import { hasUnsavedChanges, registerUnsavedGuard } from '../i18n/unsaved.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

const SECTION_GROUPS = [
  { id: 'account', labelKey: 'settings:groups.account' },
  { id: 'interface', labelKey: 'settings:groups.interface' },
  { id: 'tools', labelKey: 'settings:groups.tools' },
  { id: 'system', labelKey: 'settings:groups.system' }
];

const SECTIONS = [
  { id: 'profile', group: 'account', labelKey: 'settings:sections.profile.label', descKey: 'settings:sections.profile.desc', icon: 'user' },
  { id: 'account', group: 'account', labelKey: 'settings:sections.account.label', descKey: 'settings:sections.account.desc', icon: 'shield' },
  { id: 'security', group: 'account', labelKey: 'settings:sections.security.label', descKey: 'settings:sections.security.desc', icon: 'lock' },
  { id: 'appearance', group: 'interface', labelKey: 'settings:sections.appearance.label', descKey: 'settings:sections.appearance.desc', icon: 'palette' },
  { id: 'notifications', group: 'interface', labelKey: 'settings:sections.notifications.label', descKey: 'settings:sections.notifications.desc', icon: 'bell' },
  { id: 'desktop', group: 'interface', labelKey: 'settings:sections.desktop.label', descKey: 'settings:sections.desktop.desc', icon: 'tray' },
  { id: 'hotkeys', group: 'interface', labelKey: 'settings:sections.hotkeys.label', descKey: 'settings:sections.hotkeys.desc', icon: 'keyboard' },
  { id: 'environment', group: 'tools', labelKey: 'settings:sections.environment.label', descKey: 'settings:sections.environment.desc', icon: 'terminal' },
  { id: 'integrations', group: 'tools', labelKey: 'settings:sections.integrations.label', descKey: 'settings:sections.integrations.desc', icon: 'code' },
  { id: 'git', group: 'tools', labelKey: 'settings:sections.git.label', descKey: 'settings:sections.git.desc', icon: 'git-commit' },
  { id: 'data', group: 'system', labelKey: 'settings:sections.data.label', descKey: 'settings:sections.data.desc', icon: 'database' },
  { id: 'updates', group: 'system', labelKey: 'settings:sections.updates.label', descKey: 'settings:sections.updates.desc', icon: 'refresh' },
  { id: 'about', group: 'system', labelKey: 'settings:sections.about.label', descKey: 'settings:sections.about.desc', icon: 'info' }
];

let settingsSearchCache = null;
let activeSearchMatches = [];
let activeSearchIndex = 0;
let searchRevealToken = 0;
let settingsBindTimer = 0;

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sectionLabel(section) {
  return t(section.labelKey);
}

function sectionDesc(section) {
  return t(section.descKey);
}

// Старые id вкладок остаются рабочими: language → appearance,
// browser/scripts → объединённая вкладка environment.
function normalizeSettingsTabId(tab) {
  if (tab === 'language') return 'appearance';
  if (tab === 'browser' || tab === 'scripts') return 'environment';
  return tab;
}

function resolveSettingsTab(tab) {
  const normalized = normalizeSettingsTabId(tab || 'profile');
  return SECTIONS.some(function(section) { return section.id === normalized; }) ? normalized : 'profile';
}

function setGroup(label, body, opts) {
  const o = opts || {};
  const cls = o.danger ? ' is-danger' : '';
  return '<div class="set-group' + (o.className ? ' ' + o.className : '') + '">' +
    '<div class="set-group-label' + cls + '">' + label + '</div>' +
    '<div class="set-card">' + body + '</div>' +
  '</div>';
}

function setRow(title, desc, control, opts) {
  const o = opts || {};
  let html = '<div class="set-row' + (o.className ? ' ' + o.className : '') + '">';
  html += '<div class="set-row-main">';
  html += '<span class="set-row-title">' + title + '</span>';
  if (desc) html += '<span class="set-row-desc">' + desc + '</span>';
  html += '</div>';
  if (control) html += '<div class="set-row-control">' + control + '</div>';
  html += '</div>';
  return html;
}

function setSelect(id, optionsHtml, attrs) {
  return '<span class="set-select-wrap">' +
    '<select class="set-select" id="' + id + '" aria-haspopup="listbox" aria-expanded="false"' + (attrs ? ' ' + attrs : '') + '>' + optionsHtml + '</select>' +
    svgIcon('chevron-down', 'sm') +
  '</span>';
}

let selectMeasureCtx = null;

function fitSelectWidth(select) {
  if (!select || !select.isConnected) return;
  const option = select.options[select.selectedIndex];
  const label = option ? option.textContent : '';
  const cs = window.getComputedStyle(select);
  if (!selectMeasureCtx) {
    selectMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  let textWidth = 0;
  if (selectMeasureCtx) {
    selectMeasureCtx.font = (cs.fontStyle || 'normal') + ' ' + (cs.fontWeight || '400') + ' ' +
      (cs.fontSize || '13px') + ' ' + (cs.fontFamily || 'sans-serif');
    textWidth = selectMeasureCtx.measureText(label).width;
  }
  const padLeft = parseFloat(cs.paddingLeft) || 0;
  const padRight = parseFloat(cs.paddingRight) || 0;
  const border = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
  select.style.width = Math.ceil(textWidth + padLeft + padRight + border + 1) + 'px';
}

function fitSettingsSelects(root) {
  const scope = root || document;
  scope.querySelectorAll('select.set-select').forEach(fitSelectWidth);
}

let activeSettingsMenu = null;

function closeSettingsMenu() {
  if (!activeSettingsMenu) return;
  const current = activeSettingsMenu;
  activeSettingsMenu = null;
  current.cleanup();
  if (current.anchor && current.anchor.classList) current.anchor.classList.remove('is-open');
  if (current.anchor && current.anchor.setAttribute) current.anchor.setAttribute('aria-expanded', 'false');
  current.menu.remove();
}

function openSettingsMenu(anchor, menu) {
  closeSettingsMenu();

  document.body.appendChild(menu);
  if (anchor && anchor.classList) anchor.classList.add('is-open');
  if (anchor && anchor.setAttribute) {
    anchor.setAttribute('aria-expanded', 'true');
    if (menu.id) anchor.setAttribute('aria-controls', menu.id);
  }

  const rect = anchor.getBoundingClientRect();
  const pad = 8;
  const cssMinWidth = parseFloat(getComputedStyle(menu).minWidth) || 0;
  menu.style.minWidth = Math.round(Math.max(rect.width, cssMinWidth)) + 'px';
  const menuW = menu.offsetWidth;
  const menuH = menu.offsetHeight;

  let left = rect.left;
  if (left + menuW > window.innerWidth - pad) left = Math.max(pad, rect.right - menuW);
  if (left < pad) left = pad;

  let top = rect.bottom + 6;
  if (top + menuH > window.innerHeight - pad) {
    const above = rect.top - menuH - 6;
    top = above >= pad ? above : Math.max(pad, window.innerHeight - menuH - pad);
  }

  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';

  let menuKeyDown = null;
  if (menu.getAttribute('role') === 'listbox') {
    const items = Array.prototype.slice.call(menu.querySelectorAll('[role="option"]'));
    const enabled = items.filter(function(item) {
      return !item.classList.contains('disabled') && item.getAttribute('aria-disabled') !== 'true';
    });
    let focusIndex = enabled.findIndex(function(item) { return item.classList.contains('is-active'); });
    if (focusIndex < 0) focusIndex = 0;

    menu.tabIndex = -1;
    const setFocused = function(index) {
      enabled.forEach(function(item) { item.classList.remove('is-focused'); });
      const item = enabled[index];
      if (!item) {
        menu.removeAttribute('aria-activedescendant');
        return;
      }
      focusIndex = index;
      item.classList.add('is-focused');
      menu.setAttribute('aria-activedescendant', item.id);
    };
    setFocused(focusIndex);

    menuKeyDown = function(ev) {
      if (!activeSettingsMenu || activeSettingsMenu.menu !== menu) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeSettingsMenu();
        if (anchor && anchor.focus && anchor.isConnected) anchor.focus();
        return;
      }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End') {
        if (!enabled.length) return;
        ev.preventDefault();
        ev.stopPropagation();
        let next = focusIndex;
        if (ev.key === 'Home') next = 0;
        else if (ev.key === 'End') next = enabled.length - 1;
        else if (ev.key === 'ArrowDown') next = (focusIndex + 1) % enabled.length;
        else next = (focusIndex - 1 + enabled.length) % enabled.length;
        setFocused(next);
        return;
      }
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        const item = enabled[focusIndex];
        if (item) item.click();
        return;
      }
      if (ev.key === 'Tab') {
        ev.preventDefault();
        ev.stopPropagation();
        closeSettingsMenu();
        if (anchor && anchor.focus && anchor.isConnected) anchor.focus();
      }
    };
    menu.addEventListener('keydown', menuKeyDown);
    if (menu.focus) menu.focus({ preventScroll: true });
  }

  const onDocDown = function(ev) {
    if (menu.contains(ev.target)) return;
    if (anchor && (anchor === ev.target || anchor.contains(ev.target))) return;
    closeSettingsMenu();
  };
  const onKeyDown = function(ev) {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    closeSettingsMenu();
    if (anchor && anchor.focus && anchor.isConnected) anchor.focus();
  };
  const onViewport = function(ev) {
    if (ev && ev.target && menu.contains(ev.target)) return;
    closeSettingsMenu();
  };

  activeSettingsMenu = {
    menu: menu,
    anchor: anchor,
    cleanup: function() {
      document.removeEventListener('mousedown', onDocDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('scroll', onViewport, true);
      if (menuKeyDown) menu.removeEventListener('keydown', menuKeyDown);
      if (anchor && anchor.removeAttribute) {
        anchor.removeAttribute('aria-controls');
        anchor.removeAttribute('aria-activedescendant');
      }
    }
  };

  setTimeout(function() {
    if (!activeSettingsMenu || activeSettingsMenu.menu !== menu) return;
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewport);
    window.addEventListener('scroll', onViewport, true);
  }, 0);
}

let selectMenuSequence = 0;

function buildSelectMenu(select) {
  const menu = document.createElement('div');
  menu.className = 'context-menu set-select-menu';
  menu.setAttribute('role', 'listbox');
  menu.id = 'set-select-menu-' + (++selectMenuSequence);
  if (select.getAttribute && select.getAttribute('aria-label')) {
    menu.setAttribute('aria-label', select.getAttribute('aria-label'));
  }

  Array.prototype.forEach.call(select.options, function(opt, index) {
    const item = document.createElement('div');
    item.className = 'context-menu-item' + (opt.selected ? ' is-active' : '') + (opt.disabled ? ' disabled' : '');
    item.id = menu.id + '-option-' + index;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', opt.selected ? 'true' : 'false');
    if (opt.disabled) item.setAttribute('aria-disabled', 'true');

    const label = document.createElement('span');
    label.className = 'context-menu-label';
    label.textContent = opt.textContent;
    item.appendChild(label);

    if (opt.selected) {
      const check = document.createElement('span');
      check.className = 'context-menu-check';
      check.textContent = '✓';
      item.appendChild(check);
    }

    if (!opt.disabled) {
      item.addEventListener('click', function(ev) {
        ev.stopPropagation();
        const changed = select.value !== opt.value;
        select.value = opt.value;
        fitSelectWidth(select);
        closeSettingsMenu();
        if (changed || select.id === 'languageSelect') {
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (select.isConnected) select.focus();
      });
    }

    menu.appendChild(item);
  });

  return menu;
}

function openSelectMenu(select) {
  openSettingsMenu(select, buildSelectMenu(select));
}

let customSelectsBound = false;

function bindCustomSelectMenus() {
  if (customSelectsBound) return;
  customSelectsBound = true;

  const findSelect = function(target) {
    return target && target.closest ? target.closest('select.set-select') : null;
  };

  document.addEventListener('mousedown', function(ev) {
    const select = findSelect(ev.target);
    if (!select) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (select.disabled) return;
    if (activeSettingsMenu && activeSettingsMenu.anchor === select) {
      closeSettingsMenu();
      return;
    }
    openSelectMenu(select);
  }, true);

  document.addEventListener('click', function(ev) {
    const select = findSelect(ev.target);
    if (!select) return;
    ev.preventDefault();
  }, true);

  document.addEventListener('change', function(ev) {
    const select = findSelect(ev.target);
    if (select) fitSelectWidth(select);
  }, true);

  document.addEventListener('keydown', function(ev) {
    const select = findSelect(ev.target);
    if (!select) return;
    if (ev.key !== 'Enter' && ev.key !== ' ' && ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    if (select.disabled) return;
    if (activeSettingsMenu && activeSettingsMenu.anchor === select) return;
    openSelectMenu(select);
  }, true);
}

function setBadge(text, cls) {
  return '<span class="set-badge' + (cls ? ' ' + cls : '') + '">' + escapeHTML(text) + '</span>';
}

function setLinkRow(icon, title, desc, url) {
  return '<a class="set-row set-link-row" href="' + escapeAttr(url) + '" target="_blank" rel="noopener noreferrer">' +
    '<span class="set-link-icon">' + svgIcon(icon) + '</span>' +
    '<span class="set-row-main">' +
      '<span class="set-row-title">' + title + '</span>' +
      '<span class="set-row-desc">' + desc + '</span>' +
    '</span>' +
    '<span class="set-link-arrow">' + svgIcon('external-link', 'sm') + '</span>' +
  '</a>';
}

export function renderSettings() {
  stopHotkeyRecording();
  closeSettingsMenu();
  bindCustomSelectMenus();
  settingsSearchCache = null;
  activeSearchMatches = [];
  activeSearchIndex = 0;
  searchRevealToken += 1;
  const active = resolveSettingsTab(store.currentSettingsTab);
  if (store.currentSettingsTab !== active) store.currentSettingsTab = active;
  const section = SECTIONS.find(function(s) { return s.id === active; }) || SECTIONS[0];

  let html = '';
  html += '<div class="settings-page">';
  html += '<button class="detail-back settings-back" id="btnSettingsBack" type="button">';
  html += svgIcon('chevron-left', 'sm') + ' ' + escapeHTML(t('settings:page.back'));
  html += '</button>';
  html += '<div class="settings-layout">';
  html += '<aside class="settings-side">';
  html += '<div class="settings-search" role="search">';
  html += '<span class="settings-search-icon">' + svgIcon('search', 'sm') + '</span>';
  html += '<input type="search" class="settings-search-input" id="settingsSearchInput" placeholder="' + escapeAttr(t('settings:search.placeholder')) + '" aria-label="' + escapeAttr(t('settings:search.placeholder')) + '" autocomplete="off" spellcheck="false">';
  html += '<button type="button" class="settings-search-clear" id="settingsSearchClear" aria-label="' + escapeAttr(t('settings:search.clear')) + '" hidden>' + svgIcon('x', 'sm') + '</button>';
  html += '</div>';
  html += '<nav class="settings-nav">';
  SECTION_GROUPS.forEach(function(group) {
    const items = SECTIONS.filter(function(s) { return s.group === group.id; });
    if (!items.length) return;
    const labelId = 'settingsNavGroup-' + group.id;
    html += '<div class="settings-nav-group" role="group" aria-labelledby="' + labelId + '">';
    html += '<div class="settings-nav-group-label" id="' + labelId + '">' + escapeHTML(t(group.labelKey)) + '</div>';
    items.forEach(function(s) {
      html += '<button class="settings-nav-item ' + (s.id === active ? 'active' : '') + '" data-tab="' + s.id + '">';
      html += svgIcon(s.icon) + '<span>' + escapeHTML(sectionLabel(s)) + '</span>';
      html += '</button>';
    });
    html += '</div>';
  });
  html += '</nav>';
  html += '<div class="settings-search-results" id="settingsSearchResults" hidden></div>';
  html += '</aside>';
  html += '<div class="settings-main">';
  html += '<div class="settings-head">';
  html += '<div class="settings-head-text">';
  html += '<h2 class="page-title">' + escapeHTML(sectionLabel(section)) + '</h2>';
  html += '<p class="settings-sub">' + escapeHTML(sectionDesc(section)) + '</p>';
  html += '</div>';
  html += '<button type="button" class="settings-reset-link" id="btnResetAppearance"' + (active === 'appearance' ? '' : ' hidden') + '>' +
    escapeHTML(t('settings:appearance.reset')) + '</button>';
  html += '</div>';
  html += '<div class="settings-content">' + renderSection(active) + '</div>';
  html += '</div>';
  html += '</div></div>';

  scheduleSettingsEvents();
  return html;
}

function scheduleSettingsEvents() {
  if (settingsBindTimer) clearTimeout(settingsBindTimer);
  settingsBindTimer = setTimeout(function() {
    settingsBindTimer = 0;
    bindSettingsEvents();
  }, 0);
}

function renderSection(id) {
  id = normalizeSettingsTabId(id);
  let body = '';
  if (id === 'profile') body = renderProfile();
  else if (id === 'account') body = renderAccount();
  else if (id === 'security') body = renderSecurity();
  else if (id === 'desktop') body = renderDesktopSettings();
  else if (id === 'notifications') body = renderNotificationSettings();
  else if (id === 'appearance') body = renderAppearance();
  else if (id === 'hotkeys') body = renderHotkeys();
  else if (id === 'environment') body = renderEnvironment();
  else if (id === 'integrations') body = renderIntegrations();
  else if (id === 'git') body = renderGitSettings();
  else if (id === 'data') body = renderData();
  else if (id === 'updates') body = renderUpdateSettings();
  else if (id === 'about') body = renderAbout();
  else body = renderDevPlaceholder();

  return body;
}

function renderEnvironment() {
  return renderBrowser() + renderScriptsSettings();
}

/* ============================= Профиль ============================= */

function switchRow(id, label, desc, checked) {
  let html = '';
  html += '<label class="set-row set-row-switch" for="' + id + '">';
  html += '<span class="set-row-main">';
  html += '<span class="set-row-title">' + label + '</span>';
  if (desc) html += '<span class="set-row-desc">' + desc + '</span>';
  html += '</span>';
  html += '<span class="set-row-control"><span class="switch"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '><span class="switch-track"></span></span></span>';
  html += '</label>';
  return html;
}

function renderProfile() {
  const user = auth.user || {};
  const name = user.username || t('settings:profile.userFallback');

  const meta = [];
  if (user.id != null) meta.push(t('settings:profile.id', { id: String(user.id) }));
  if (user.created_at) meta.push(t('settings:profile.created', { date: formatDate(user.created_at) || String(user.created_at) }));

  let html = '';
  html += '<div class="set-card set-profile-card">';
  html += '<div class="set-row set-profile-row">';
  html += '<button type="button" class="avatar-pick set-profile-avatar" id="avatarPick" title="' + escapeAttr(t('settings:profile.avatarChangeTitle')) + '">';
  html += userAvatar(user, { style: 'width:64px;height:64px;font-size:26px' });
  html += '<span class="avatar-pick-overlay">' + svgIcon('camera', 'lg') + '</span>';
  html += '</button>';
  html += '<input type="file" id="avatarInput" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" style="display:none">';
  html += '<div class="set-row-main">';
  html += '<span class="set-row-title set-profile-name">' + escapeHTML(name) + '</span>';
  html += '<span class="set-row-desc">' + escapeHTML(meta.length ? meta.join(' · ') : t('settings:profile.localAccount')) + '</span>';
  html += '</div>';
  if (user.id != null) {
    html += '<div class="set-row-control set-profile-actions">';
    html += '<button class="btn btn-danger btn-sm" id="btnDeleteAccount" type="button">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('settings:account.delete')) + '</button>';
    html += '</div>';
  }
  html += '</div>';
  html += '</div>';

  html += setGroup(
    escapeHTML(t('settings:profile.statsTitle')),
    '<div class="set-stats" id="profileStats"><span class="set-empty">' + escapeHTML(t('common:loading')) + '</span></div>'
  );

  return html;
}

const AVATAR_MAX_SIDE = 512;
let avatarBusy = false;

function loadImageElement(url) {
  return new Promise(function(resolve, reject) {
    const img = new Image();
    img.onload = function() { resolve(img); };
    img.onerror = function() { reject(new Error(t('settings:avatar.error.open'))); };
    img.src = url;
  });
}

async function prepareAvatarFile(file) {
  if (!file || !file.type || file.type.indexOf('image/') !== 0) {
    throw new Error(t('settings:avatar.error.notImage'));
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error(t('settings:avatar.error.tooLarge'));
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(url);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error(t('settings:avatar.error.read'));

    const scale = Math.min(1, AVATAR_MAX_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(t('settings:avatar.error.process'));

    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise(function(resolve) {
      canvas.toBlob(resolve, 'image/webp', 0.9);
    });
    if (!blob) throw new Error(t('settings:avatar.error.process'));

    return new File([blob], 'avatar.webp', { type: 'image/webp' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function applyAvatar(file) {
  if (avatarBusy) return;
  avatarBusy = true;
  try {
    const prepared = await prepareAvatarFile(file);
    await auth.updateAvatar(prepared);
    await rerenderProfile();
    showToast(t('settings:avatar.updated'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('settings:avatar.updateFailed')), true);
  } finally {
    avatarBusy = false;
  }
}

async function rerenderProfile() {
  store.currentSettingsTab = 'profile';
  const app = await import('../app.js');
  await app.render();
}

function bindProfileEvents() {
  const pick = document.getElementById('avatarPick');
  const input = document.getElementById('avatarInput');

  if (pick && input) pick.addEventListener('click', function() {
    input.click();
  });
  if (input) input.addEventListener('change', function() {
    const file = input.files && input.files[0];
    input.value = '';
    if (file) applyAvatar(file);
  });

  const deleteBtn = document.getElementById('btnDeleteAccount');
  if (deleteBtn && auth.user) deleteBtn.addEventListener('click', function() {
    openDeleteAccountModal(auth.user);
  });

  loadStats();
}

function loadStats() {
  const box = document.getElementById('profileStats');
  if (!box) return;
  auth.getStats().then(function(s) {
    box.innerHTML = statsCards(s);
  }).catch(function() {
    box.innerHTML = '<span class="set-empty">' + escapeHTML(t('settings:profile.statsLoadFailed')) + '</span>';
  });
}

function statsCards(s) {
  if (!s) return '';
  const items = [
    [t('settings:profile.stats.projects'), s.projects],
    [t('settings:profile.stats.trash'), s.trash],
    [t('settings:profile.stats.notes'), s.notes],
    [t('settings:profile.stats.versions'), s.versions],
    [t('settings:profile.stats.checklist'), s.checklist],
    [t('settings:profile.stats.milestones'), s.milestones],
    [t('settings:profile.stats.comments'), s.comments],
    [t('settings:profile.stats.photos'), s.photos],
    [t('settings:profile.stats.files'), s.files]
  ];
  let html = '';
  items.forEach(function(it) {
    html += '<div class="set-stat"><span class="set-stat-value">' + escapeHTML(format.formatNumber(it[1] || 0)) + '</span><span class="set-stat-label">' + escapeHTML(it[0]) + '</span></div>';
  });
  html += '<div class="set-stat"><span class="set-stat-value">' + escapeHTML(formatFileSize(s.storageBytes || 0)) + '</span><span class="set-stat-label">' + escapeHTML(t('settings:profile.stats.storage')) + '</span></div>';
  return html;
}

function openResetDataModal() {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">' + escapeHTML(t('settings:reset.body')) + '</p>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:reset.accountPassword')) + '</span>' +
    '<input class="form-input" type="password" id="resetDataPw" placeholder="' + escapeAttr(t('settings:form.passwordPlaceholder')) + '"></div>';

  openModal(t('settings:reset.title'), body, async function(el) {
    const pw = el.querySelector('#resetDataPw').value;
    if (!pw) { showToast(t('settings:reset.passwordRequired'), true); return false; }
    try {
      await auth.resetData(pw);
      const app = await import('../app.js');
      await app.loadProjects();
      await app.render();
      showToast(t('settings:reset.done'));
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:reset.failed')), true);
      return false;
    }
  }, { footer: modalFooter(t('settings:reset.submit'), 'btn-danger') });
}

/* ============================= Аккаунт ============================= */

let accountsCache = [];

function renderAccount() {
  accountsCache = [];
  let html = '';
  html += '<div class="set-group">';
  html += '<div class="set-group-head">';
  html += '<div class="set-group-label">' + escapeHTML(t('settings:account.localTitle')) + ' <span class="set-count" id="accountsCount"></span></div>';
  html += '<button class="btn btn-secondary btn-sm" id="btnAddAccount">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('settings:account.add')) + '</button>';
  html += '</div>';
  html += '<div class="set-card" id="accountsList">';
  html += '<div class="set-row"><span class="set-row-desc">' + escapeHTML(t('settings:account.loading')) + '</span></div>';
  html += '</div></div>';

  html += setGroup(
    escapeHTML(t('settings:groups.startup')),
    switchRow('accountRemember', escapeHTML(t('settings:profile.rememberMe')), escapeHTML(t('settings:profile.rememberMeDesc')), !!store.remember)
  );
  return html;
}

function renderAccountRow(acc) {
  const name = acc.username || t('settings:account.fallbackName');
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));

  let html = '';
  html += '<div class="set-row set-account-row" data-id="' + escapeHTML(String(acc.id)) + '">';
  html += userAvatar(acc, { style: 'width:40px;height:40px;font-size:16px' });
  html += '<div class="set-row-main">';
  html += '<span class="set-row-title set-account-name">' + escapeHTML(name);
  if (isCurrent) html += ' ' + setBadge(t('settings:account.currentBadge'), 'badge-accent');
  html += '</span>';
  html += '<span class="set-row-desc">' + escapeHTML(acc.created_at ? t('settings:profile.created', { date: formatDate(acc.created_at) || String(acc.created_at) }) : t('settings:profile.localAccount')) + '</span>';
  html += '</div>';
  html += '<div class="set-row-control set-account-actions">';
  if (isCurrent) {
    html += '<button class="btn btn-secondary btn-sm" data-action="edit" title="' + escapeAttr(t('settings:account.edit')) + '">' + svgIcon('edit', 'sm') + ' <span>' + escapeHTML(t('settings:account.edit')) + '</span></button>';
    html += '<button class="btn btn-danger btn-sm" data-action="delete" title="' + escapeAttr(t('settings:account.delete')) + '">' + svgIcon('trash', 'sm') + ' <span>' + escapeHTML(t('settings:account.delete')) + '</span></button>';
  } else {
    html += '<button class="btn btn-primary btn-sm" data-action="switch">' + escapeHTML(t('settings:account.switch')) + '</button>';
    html += '<button class="btn btn-tertiary btn-icon btn-sm" data-action="menu" title="' + escapeAttr(t('common:contextMenu.more')) + '" aria-label="' + escapeAttr(t('common:contextMenu.more')) + '" aria-haspopup="menu" aria-expanded="false">' + svgIcon('ellipsis', 'sm') + '</button>';
  }
  html += '</div>';
  html += '</div>';
  return html;
}

async function loadAccounts() {
  const container = document.getElementById('accountsList');
  if (!container) return;

  let accounts;
  try {
    accounts = await auth.listAccounts();
  } catch (err) {
    container.innerHTML = '<div class="set-row"><span class="set-row-desc">' +
      escapeHTML(t('settings:account.loadFailed', { error: getErrorMessage(err, t, t('settings:error.unknown')) })) + '</span></div>';
    return;
  }

  accountsCache = accounts || [];
  const countEl = document.getElementById('accountsCount');
  if (countEl) countEl.textContent = String(accountsCache.length);

  if (!accountsCache.length) {
    container.innerHTML = '<div class="set-row"><span class="set-row-desc">' + escapeHTML(t('settings:account.notFound')) + '</span></div>';
    return;
  }

  let html = '';
  for (let i = 0; i < accountsCache.length; i++) html += renderAccountRow(accountsCache[i]);
  container.innerHTML = html;
}

let accountMenuSequence = 0;

// Выпадающее меню действий аккаунта в стиле остальных селектов настроек:
// без иконок, с подсветкой пункта и привязкой к кнопке «…».
function openAccountMenu(anchor, acc) {
  if (!anchor || !acc) return;
  if (activeSettingsMenu && activeSettingsMenu.anchor === anchor) {
    closeSettingsMenu();
    return;
  }

  const menu = document.createElement('div');
  menu.className = 'context-menu set-select-menu account-menu';
  menu.setAttribute('role', 'menu');
  menu.id = 'account-menu-' + (++accountMenuSequence);

  const items = [
    { label: t('settings:account.edit'), icon: 'edit', action: function() { openEditAccountModal(acc); } },
    { label: t('settings:account.delete'), icon: 'trash', danger: true, action: function() { openDeleteAccountModal(acc); } }
  ];

  const buttons = [];
  items.forEach(function(item) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'context-menu-item' + (item.danger ? ' danger' : '');
    btn.setAttribute('role', 'menuitem');
    const iconEl = document.createElement('span');
    iconEl.className = 'context-menu-icon';
    iconEl.innerHTML = svgIcon(item.icon, 'sm');
    btn.appendChild(iconEl);
    const label = document.createElement('span');
    label.className = 'context-menu-label';
    label.textContent = item.label;
    btn.appendChild(label);
    btn.addEventListener('click', function() {
      closeSettingsMenu();
      item.action();
    });
    buttons.push(btn);
    menu.appendChild(btn);
  });

  let focusIndex = 0;
  const focusItem = function(index) {
    focusIndex = (index + buttons.length) % buttons.length;
    if (buttons[focusIndex]) buttons[focusIndex].focus({ preventScroll: true });
  };
  menu.addEventListener('keydown', function(ev) {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      focusItem(focusIndex + 1);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      focusItem(focusIndex - 1);
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      focusItem(0);
    } else if (ev.key === 'End') {
      ev.preventDefault();
      focusItem(buttons.length - 1);
    } else if (ev.key === 'Tab') {
      closeSettingsMenu();
      if (anchor && anchor.focus && anchor.isConnected) anchor.focus();
    }
  });

  openSettingsMenu(anchor, menu);
  focusItem(0);
}

function bindAccountEvents() {
  const addBtn = document.getElementById('btnAddAccount');
  if (addBtn) addBtn.addEventListener('click', function() {
    import('./login.js').then(function(m) { m.renderLoginScreen(); });
  });

  const remember = document.getElementById('accountRemember');
  if (remember) remember.addEventListener('change', function() {
    auth.setRemember(remember.checked).then(function(val) {
      store.remember = !!val;
      showToast(val ? t('settings:profile.rememberOn') : t('settings:profile.rememberOff'));
    }).catch(function() {
      remember.checked = !remember.checked;
      showToast(t('settings:error.saveFailed'), true);
    });
  });

  const container = document.getElementById('accountsList');
  if (container) container.addEventListener('click', function(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const row = btn.closest('[data-id]');
    const id = row ? row.getAttribute('data-id') : null;
    const acc = accountsCache.find(function(a) { return String(a.id) === String(id); }) || null;
    const action = btn.dataset.action;

    if (action === 'switch' && acc) openSwitchAccountModal(acc);
    else if (action === 'edit' && acc) openEditAccountModal(acc);
    else if (action === 'delete' && acc) openDeleteAccountModal(acc);
    else if (action === 'menu' && acc) openAccountMenu(btn, acc);
  });
}

function modalFooter(saveLabel, saveClass) {
  return '<button class="btn btn-secondary modal-close-x" type="button">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
    '<button class="btn ' + (saveClass || 'btn-primary') + '" id="modalSaveBtn" type="button">' + escapeHTML(saveLabel) + '</button>';
}

function openEditAccountModal(acc) {
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));
  const body = '' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:account.nameLabel')) + '</span>' +
    '<input class="form-input" id="accEditName" maxlength="64" placeholder="' + escapeAttr(t('settings:account.nameLabel')) + '" value="' + escapeAttr(acc.username || '') + '"></div>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:account.currentPassword')) + '</span>' +
    '<input class="form-input" type="password" id="accEditPw" placeholder="' + escapeAttr(t('settings:account.currentPasswordPlaceholder')) + '"></div>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:account.newPassword')) + '</span>' +
    '<input class="form-input" type="password" id="accEditNewPw" placeholder="' + escapeAttr(t('settings:account.newPasswordPlaceholder')) + '"></div>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:account.repeatPassword')) + '</span>' +
    '<input class="form-input" type="password" id="accEditNewPw2" placeholder="' + escapeAttr(t('settings:account.repeatPasswordPlaceholder')) + '"></div>' +
    '<p class="form-hint">' + escapeHTML(t('settings:account.confirmHint')) + '</p>';

  openModal(t('settings:account.editTitle'), body, async function(el) {
    const name = el.querySelector('#accEditName').value.trim();
    const cur = el.querySelector('#accEditPw').value;
    const np = el.querySelector('#accEditNewPw').value;
    const np2 = el.querySelector('#accEditNewPw2').value;

    if (!name) { showToast(t('settings:account.nameRequired'), true); return false; }
    if (!cur) { showToast(t('settings:account.currentPasswordRequired'), true); return false; }
    if (np && np.length < 3) { showToast(t('settings:account.passwordTooShort'), true); return false; }
    if (np !== np2) { showToast(t('settings:account.passwordsMismatch'), true); return false; }

    try {
      const user = await auth.updateAccount(acc.id, {
        username: name,
        currentPassword: cur,
        newPassword: np || null
      });
      if (isCurrent) {
        const app = await import('../app.js');
        await app.render();
      } else {
        loadAccounts();
      }
      showToast(user && user.username
        ? t('settings:account.updatedNamed', { username: user.username })
        : t('settings:account.updated'));
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:account.updateFailed')), true);
      return false;
    }
  }, { footer: modalFooter(t('settings:account.save')) });
}

function openRecoveryModal() {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">' + escapeHTML(t('settings:recovery.regenerateHint')) + '</p>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:recovery.passwordLabel')) + '</span>' +
    '<input class="form-input" type="password" id="accRecPw" placeholder="' + escapeAttr(t('settings:form.passwordPlaceholder')) + '"></div>';

  openModal(t('settings:recovery.title'), body, async function(el) {
    const pw = el.querySelector('#accRecPw').value;
    if (!pw) { showToast(t('settings:reset.passwordRequired'), true); return false; }
    try {
      const res = await auth.regenerateRecovery(pw);
      const code = res && res.recoveryCode ? res.recoveryCode : res;
      showToast(t('settings:recovery.created'));
      showRecoveryCodeModal(code);
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:recovery.createFailed')), true);
      return false;
    }
  }, { footer: modalFooter(t('common:actions.create')) });
}

function showRecoveryCodeModal(code) {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">' + escapeHTML(t('settings:recovery.codeSavedHint')) + '</p>' +
    '<div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:20px;font-weight:600;letter-spacing:2px;text-align:center;padding:16px;background:var(--bg);border:1px dashed var(--border);border-radius:var(--radius-lg);word-break:break-all;user-select:all">' + escapeHTML(code || '') + '</div>';

  const footer = '' +
    '<button class="btn btn-secondary" id="copyRecovery" type="button">' + escapeHTML(t('settings:recovery.copy')) + '</button>' +
    '<button class="btn btn-secondary" id="downloadRecovery" type="button">' + svgIcon('download', 'sm') + ' ' + escapeHTML(t('settings:recovery.download')) + '</button>' +
    '<button class="btn btn-primary modal-close-x" type="button">' + escapeHTML(t('settings:recovery.done')) + '</button>';

  const overlay = openModal(t('settings:recovery.codeTitle'), body, null, { footer });
  const copyBtn = overlay.querySelector('#copyRecovery');
  if (copyBtn) copyBtn.addEventListener('click', function() {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code || '').then(function() {
        showToast(t('settings:recovery.copied'));
      }).catch(function() {
        showToast(t('settings:error.copyFailed'), true);
      });
    } else {
      showToast(t('settings:error.copyFailed'), true);
    }
  });

  const downloadBtn = overlay.querySelector('#downloadRecovery');
  if (downloadBtn) downloadBtn.addEventListener('click', function() {
    const name = (auth.user && auth.user.username) || 'nexhub';
    const text = t('settings:recovery.fileContent', { name: name, code: code || '' });
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nexhub-recovery-' + name + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    showToast(t('settings:recovery.fileSaved'));
  });
}

function openDeleteAccountModal(acc) {
  const name = acc.username || t('settings:account.fallbackName');
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));

  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">' + escapeHTML(t('settings:account.deleteBody', { name: name })) + '</p>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:reset.accountPassword')) + '</span>' +
    '<input class="form-input" type="password" id="accDelPw" placeholder="' + escapeAttr(t('settings:form.passwordPlaceholder')) + '"></div>';

  openModal(t('settings:account.deleteTitle'), body, async function(el) {
    const pw = el.querySelector('#accDelPw').value;
    if (!pw) { showToast(t('settings:reset.passwordRequired'), true); return false; }
    try {
      if (isCurrent) {
        await auth.deleteAccount(pw);
      } else {
        await auth.deleteAccountById(acc.id, pw);
      }
      showToast(t('settings:account.deleted'));
      if (isCurrent) {
        const m = await import('./login.js');
        m.renderLoginScreen();
      } else {
        loadAccounts();
      }
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:account.deleteFailed')), true);
      return false;
    }
  }, { footer: modalFooter(t('settings:account.deleteConfirm'), 'btn-danger') });
}

function openSwitchAccountModal(acc) {
  const name = acc.username || t('settings:account.fallbackName');
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">' + escapeHTML(t('settings:account.switchAs', { name: name })) + '</p>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:recovery.passwordLabel')) + '</span>' +
    '<input class="form-input" type="password" id="accSwPw" placeholder="' + escapeAttr(t('settings:form.passwordPlaceholder')) + '"></div>';

  openModal(t('settings:account.switchTitle'), body, async function(el) {
    const pw = el.querySelector('#accSwPw').value;
    if (!pw) { showToast(t('settings:reset.passwordRequired'), true); return false; }
    try {
      await auth.login(acc.username, pw);
      const app = await import('../app.js');
      await app.loadProjects();
      await app.render();
      showToast(t('settings:account.loggedInAs', { name: name }));
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:account.loginFailed')), true);
      return false;
    }
  }, { footer: modalFooter(t('settings:account.switch')) });
}

/* ============================= Оформление ============================= */

const THEME_LABEL_KEYS = {
  light: 'settings:appearance.theme.light',
  dark: 'settings:appearance.theme.dark',
  system: 'settings:appearance.theme.system'
};

const ACCENT_LABEL_KEYS = {
  clay: 'settings:appearance.accent.clay',
  blue: 'settings:appearance.accent.blue',
  purple: 'settings:appearance.accent.purple',
  green: 'settings:appearance.accent.green',
  teal: 'settings:appearance.accent.teal',
  orange: 'settings:appearance.accent.orange',
  pink: 'settings:appearance.accent.pink',
  red: 'settings:appearance.accent.red',
  graphite: 'settings:appearance.accent.graphite'
};

const CORNER_LABEL_KEYS = {
  sharp: 'settings:appearance.corners.sharp',
  default: 'settings:appearance.corners.default',
  round: 'settings:appearance.corners.round'
};

const DENSITY_LABEL_KEYS = {
  compact: 'settings:appearance.density.compact',
  default: 'settings:appearance.density.default',
  spacious: 'settings:appearance.density.spacious'
};

const FONT_LABEL_KEYS = {
  system: 'settings:appearance.font.system',
  arial: 'settings:appearance.font.arial',
  verdana: 'settings:appearance.font.verdana',
  tahoma: 'settings:appearance.font.tahoma',
  trebuchet: 'settings:appearance.font.trebuchet',
  calibri: 'settings:appearance.font.calibri',
  georgia: 'settings:appearance.font.georgia',
  cambria: 'settings:appearance.font.cambria',
  times: 'settings:appearance.font.times',
  serif: 'settings:appearance.font.serif',
  consolas: 'settings:appearance.font.consolas',
  mono: 'settings:appearance.font.mono'
};

const PROJECT_TAB_LABEL_KEYS = {
  notes: 'settings:appearance.tab.notes',
  checklist: 'settings:appearance.tab.checklist',
  milestones: 'settings:appearance.tab.milestones',
  versions: 'settings:appearance.tab.versions',
  photos: 'settings:appearance.tab.photos',
  comments: 'settings:appearance.tab.comments',
  mindmap: 'settings:appearance.tab.mindmap',
  activity: 'settings:appearance.tab.activity',
  files: 'settings:appearance.tab.files',
  scripts: 'settings:appearance.tab.scripts',
  git: 'settings:appearance.tab.git'
};

function labelFromMap(map, id, fallback) {
  const key = map[id];
  return key ? t(key) : fallback;
}

// Тёмная или светлая иконка поверх выбранного пользователем цвета.
function customSwatchInk(hex) {
  const c = normalizeHex(hex);
  if (!c) return null;
  const r = parseInt(c.slice(1, 3), 16);
  const g = parseInt(c.slice(3, 5), 16);
  const b = parseInt(c.slice(5, 7), 16);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum > 0.6 ? 'dark' : 'light';
}

function renderAppearance() {
  const themeMode = store.themeMode || 'light';
  const accent = store.accent || 'clay';
  const corners = store.corners || 'default';
  const density = store.density || 'default';
  const scale = Number(store.uiScale) || 100;
  const font = store.fontFamily || 'system';

  const themeOrder = [
    { id: 'dark', icon: 'moon' },
    { id: 'light', icon: 'sun' },
    { id: 'system', icon: 'monitor' }
  ];
  let themeChoice = '<div class="set-theme-choice" role="group" aria-label="' + escapeAttr(t('settings:appearance.themeTitle')) + '">';
  themeOrder.forEach(function(item) {
    const active = themeMode === item.id;
    themeChoice += '<button type="button" class="set-theme-option' + (active ? ' is-active' : '') +
      '" data-theme="' + item.id + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
      svgIcon(item.icon, 'sm') + '<span>' + escapeHTML(labelFromMap(THEME_LABEL_KEYS, item.id, item.id)) + '</span></button>';
  });
  themeChoice += '</div>';

  const cornerOrder = ['sharp', 'default', 'round'];
  const cornerOptions = CORNERS.slice().sort(function(a, b) {
    return cornerOrder.indexOf(a.id) - cornerOrder.indexOf(b.id);
  }).map(function(c) {
    return '<option value="' + c.id + '"' + (corners === c.id ? ' selected' : '') + '>' +
      escapeHTML(labelFromMap(CORNER_LABEL_KEYS, c.id, c.label)) + '</option>';
  }).join('');

  const densityOrder = ['compact', 'default', 'spacious'];
  const densityOptions = DENSITIES.slice().sort(function(a, b) {
    return densityOrder.indexOf(a.id) - densityOrder.indexOf(b.id);
  }).map(function(d) {
    return '<option value="' + d.id + '"' + (density === d.id ? ' selected' : '') + '>' +
      escapeHTML(labelFromMap(DENSITY_LABEL_KEYS, d.id, d.label)) + '</option>';
  }).join('');

  const scaleOptions = SCALES.map(function(s) {
    return '<option value="' + s + '"' + (scale === s ? ' selected' : '') + '>' +
      escapeHTML(format.formatPercent(Number(s) / 100, { maximumFractionDigits: 0 })) + '</option>';
  }).join('');

  const fontOptions = FONTS.map(function(f) {
    return '<option value="' + escapeAttr(f.id) + '"' + (font === f.id ? ' selected' : '') + ' style="font-family:' + escapeAttr(f.stack) + '">' +
      escapeHTML(labelFromMap(FONT_LABEL_KEYS, f.id, f.label)) + '</option>';
  }).join('');

  let html = '';

  let accentRow = '';
  accentRow += '<div class="accent-grid set-accent-grid">';
  ACCENTS.forEach(function(a) {
    accentRow += '<button type="button" class="accent-swatch' + (a.id === accent ? ' active' : '') + '" data-accent="' + a.id + '" title="' + escapeAttr(labelFromMap(ACCENT_LABEL_KEYS, a.id, a.label)) + '" style="background:' + a.light.accent + '"></button>';
  });
  const customColor = getCustomAccentColor();
  const isCustom = accent === 'custom' && !!customColor;
  const customInk = customColor ? customSwatchInk(customColor) : null;
  accentRow += '<div class="accent-cell-custom">';
  accentRow += '<button type="button" class="accent-swatch accent-swatch-custom' + (isCustom ? ' active' : '') +
    '" data-accent-custom="1" title="' + escapeAttr(t('settings:appearance.accent.customTitle')) +
    '" aria-label="' + escapeAttr(t('settings:appearance.accent.customAria')) +
    '" aria-haspopup="dialog" aria-expanded="false"' +
    (customColor ? ' data-filled="1" data-ink="' + customInk + '" style="background:' + customColor + '"' : '') + '>' +
    svgIcon('pencil', 'sm') + '</button>';
  accentRow += '</div></div>';

  html += setGroup(
    escapeHTML(t('settings:groups.appearance')),
    setRow(escapeHTML(t('settings:appearance.themeTitle')), escapeHTML(t('settings:appearance.themeRowDesc')), themeChoice) +
    setRow(escapeHTML(t('settings:appearance.accentTitle')), escapeHTML(t('settings:appearance.accentRowDesc')), accentRow)
  );

  const visibleTabs = getVisibleProjectTabs();
  const tabsTotal = PROJECT_TABS.length;
  const tabsCount = t('settings:appearance.tabsCount', {
    visible: format.formatNumber(visibleTabs.length),
    total: format.formatNumber(tabsTotal)
  });

  let tabsRow = setRow(
    escapeHTML(t('settings:appearance.tabsTitle')),
    escapeHTML(t('settings:appearance.tabsRowDesc')),
    '<button type="button" class="set-select-trigger" id="btnOpenTabs" aria-haspopup="menu" aria-expanded="false">' +
      '<span class="set-select-trigger-text" id="tabsCount">' + escapeHTML(tabsCount) + '</span>' +
      svgIcon('chevron-down', 'sm') +
    '</button>'
  );

  html += setGroup(
    escapeHTML(t('settings:groups.interface')),
    languageRow() +
    setRow(escapeHTML(t('settings:appearance.cornersLabel')), escapeHTML(t('settings:appearance.cornersRowDesc')), setSelect('cornersSelect', cornerOptions)) +
    setRow(escapeHTML(t('settings:appearance.densityLabel')), escapeHTML(t('settings:appearance.densityRowDesc')), setSelect('densitySelect', densityOptions)) +
    setRow(escapeHTML(t('settings:appearance.scaleLabel')), escapeHTML(t('settings:appearance.scaleRowDesc')), setSelect('scaleSelect', scaleOptions)) +
    setRow(escapeHTML(t('settings:appearance.fontLabel')), escapeHTML(t('settings:appearance.fontRowDesc')), setSelect('fontSelect', fontOptions)) +
    tabsRow
  );

  return html;
}

/* ============================= Язык ============================= */

let languageBusy = false;

function languageRow() {
  const state = getLanguageState();
  const available = Array.isArray(state.available) ? state.available : [];
  const title = t('system:language.title');
  const current = state.mode;

  let options = '';
  available.forEach(function(item) {
    options += '<option value="' + escapeAttr(item.code) + '"' + (current === item.code ? ' selected' : '') + '>' +
      escapeHTML(item.nativeName || item.code) + '</option>';
  });

  return setRow(
    escapeHTML(title),
    escapeHTML(t('system:language.description')),
    setSelect('languageSelect', options, 'aria-label="' + escapeAttr(title) + '"')
  );
}

function setLanguageControlsBusy(busy) {
  const select = document.getElementById('languageSelect');
  if (select) select.disabled = !!busy;
}

function paintLanguageControls() {
  const state = getLanguageState();
  const select = document.getElementById('languageSelect');
  if (select) {
    select.value = state.mode;
    select.disabled = false;
    fitSelectWidth(select);
  }
}

async function changeLanguageMode(mode) {
  if (languageBusy || !mode) return;

  const state = getLanguageState();
  if (mode === state.mode && !state.error) { paintLanguageControls(); return; }

  // Несохранённый ввод важнее смены языка: отменяем переключение, пока
  // пользователь не сохранит или не отменит правки.
  if (hasUnsavedChanges()) {
    showToast(t('system:language.unsaved'));
    paintLanguageControls();
    return;
  }

  languageBusy = true;
  setLanguageControlsBusy(true);
  try {
    const result = await setLanguageMode(mode);
    if (!result || !result.ok) {
      showToast(t('system:language.error'), true);
    }
    // Контрол всегда показывает действующую настройку: и после успеха (если
    // перерисовка ещё не дошла), и после отката.
    paintLanguageControls();
  } finally {
    languageBusy = false;
    setLanguageControlsBusy(false);
  }
}

function bindLanguageEvents() {
  const select = document.getElementById('languageSelect');
  if (!select) return;
  select.addEventListener('change', function() {
    changeLanguageMode(select.value).catch(function(error) {
      console.error('language switch failed:', error);
      paintLanguageControls();
    });
  });
}

/* ============================= Горячие клавиши ============================= */

let hotkeyRecorderCleanup = null;

function renderCombo(combo) {
  if (!combo) return '<span class="hotkey-empty">' + escapeHTML(t('settings:hotkeys.unassigned')) + '</span>';
  return formatComboTokens(combo).map(function(token) {
    return '<kbd>' + escapeHTML(token) + '</kbd>';
  }).join('<span class="hotkey-plus">+</span>');
}

function hotkeyRow(action, combo) {
  const changed = isShortcutChanged(action.id);
  let html = '<div class="hotkey-row" data-action="' + action.id + '">';
  html += '<div class="hotkey-info">';
  html += '<span class="hotkey-label">' + escapeHTML(action.label) + '</span>';
  html += '<span class="hotkey-desc">' + escapeHTML(action.desc) + '</span>';
  html += '</div>';
  html += '<div class="hotkey-controls">';
  html += '<span class="hotkey-keys" data-keys="' + action.id + '">' + renderCombo(combo) + '</span>';
  html += '<button type="button" class="btn btn-xs btn-secondary hotkey-edit" data-action="' + action.id + '">' + escapeHTML(combo ? t('settings:hotkeys.edit') : t('settings:hotkeys.assign')) + '</button>';
  if (changed) {
    html += '<button type="button" class="btn btn-xs btn-tertiary hotkey-reset" data-action="' + action.id + '" title="' + escapeAttr(t('settings:hotkeys.resetTitle')) + '">' + escapeHTML(t('settings:hotkeys.reset')) + '</button>';
  }
  html += '</div></div>';
  return html;
}

function renderHotkeys() {
  const map = getShortcutMap();
  let html = '';

  HOTKEY_GROUPS.forEach(function(group) {
    const items = HOTKEY_ACTIONS.filter(function(action) { return action.group === group.id; });
    if (!items.length) return;
    let rows = '';
    items.forEach(function(action) {
      rows += hotkeyRow(action, map[action.id]);
    });
    html += setGroup(escapeHTML(group.label), rows);
  });

  let systemRows = '';
  SYSTEM_SHORTCUTS.forEach(function(item) {
    systemRows += '<div class="hotkey-row hotkey-row-system">';
    systemRows += '<div class="hotkey-info">';
    systemRows += '<span class="hotkey-label">' + escapeHTML(item.label) + '</span>';
    systemRows += '<span class="hotkey-desc">' + escapeHTML(item.desc) + '</span>';
    systemRows += '</div>';
    systemRows += '<div class="hotkey-controls"><span class="hotkey-keys">' + renderCombo(item.combo) + '</span></div>';
    systemRows += '</div>';
  });
  html += setGroup(escapeHTML(t('settings:hotkeys.systemTitle')), systemRows);

  html += '<div class="set-actions"><button type="button" class="btn btn-secondary btn-sm" id="btnResetHotkeys">' + escapeHTML(t('settings:hotkeys.resetAll')) + '</button></div>';

  return html;
}

function rerenderHotkeys() {
  const content = document.querySelector('.settings-content');
  if (content) content.innerHTML = renderSection('hotkeys');
  bindHotkeyEvents();
}

function stopHotkeyRecording() {
  if (hotkeyRecorderCleanup) {
    const cleanup = hotkeyRecorderCleanup;
    hotkeyRecorderCleanup = null;
    cleanup();
  }
}

function startHotkeyRecording(actionId) {
  const hadRecording = !!hotkeyRecorderCleanup;
  stopHotkeyRecording();
  if (hadRecording) rerenderHotkeys();

  const action = HOTKEY_ACTIONS.filter(function(item) { return item.id === actionId; })[0];
  const row = document.querySelector('.hotkey-row[data-action="' + actionId + '"]');
  if (!action || !row) return;

  const keysEl = row.querySelector('[data-keys="' + actionId + '"]');
  const editBtn = row.querySelector('.hotkey-edit');
  row.classList.add('recording');
  if (keysEl) keysEl.innerHTML = '<span class="hotkey-recording">' + escapeHTML(t('settings:hotkeys.recording')) + '</span>';
  if (editBtn) editBtn.textContent = t('settings:hotkeys.cancel');
  setHotkeysRecording(true);

  function finish(save, combo) {
    stopHotkeyRecording();
    if (save) {
      setShortcut(actionId, combo);
      showToast(combo ? t('settings:hotkeys.saved') : t('settings:hotkeys.disabled'));
    }
    rerenderHotkeys();
  }

  function onOutsidePointer(e) {
    if (row.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest('.hotkey-edit, .hotkey-reset, #btnResetHotkeys')) return;
    stopHotkeyRecording();
    rerenderHotkeys();
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      e.stopPropagation();
      finish(true, '');
      return;
    }

    const combo = comboFromEvent(e);
    if (!combo) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const error = validateCombo(combo);
    if (error) {
      showToast(error, true);
      return;
    }
    const conflict = findConflict(combo, actionId);
    if (conflict) {
      showToast(t('settings:hotkeys.inUse', { label: conflict.label }), true);
      return;
    }
    finish(true, combo);
  }

  // Если пользователь ушёл с вкладки настроек, запись нужно остановить,
  // иначе следующее нажатие в другом разделе молча перезапишет сочетание.
  const observer = (typeof MutationObserver === 'function')
    ? new MutationObserver(function() {
        if (!row.isConnected) stopHotkeyRecording();
      })
    : null;
  if (observer) observer.observe(document.body, { childList: true, subtree: true });

  hotkeyRecorderCleanup = function() {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onOutsidePointer, true);
    if (observer) observer.disconnect();
    setHotkeysRecording(false);
  };

  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onOutsidePointer, true);
}

function bindHotkeyEvents() {
  document.querySelectorAll('.hotkey-edit').forEach(function(btn) {
    btn.addEventListener('click', function() {
      if (btn.closest('.hotkey-row.recording')) {
        stopHotkeyRecording();
        rerenderHotkeys();
        return;
      }
      startHotkeyRecording(btn.dataset.action);
    });
  });

  document.querySelectorAll('.hotkey-reset').forEach(function(btn) {
    btn.addEventListener('click', function() {
      stopHotkeyRecording();
      resetShortcut(btn.dataset.action);
      showToast(t('settings:hotkeys.resetDone'));
      rerenderHotkeys();
    });
  });

  const resetAll = document.getElementById('btnResetHotkeys');
  if (resetAll) {
    resetAll.addEventListener('click', function() {
      stopHotkeyRecording();
      resetAllShortcuts();
      showToast(t('settings:hotkeys.resetAllDone'));
      rerenderHotkeys();
    });
  }

}

/* ============================= Безопасность ============================= */

const AUTO_LOCK_VALUES = [0, 1, 5, 10, 15, 30];

function autoLockLabel(value) {
  if (value === 0) return t('settings:security.autoLock.never');
  return t('settings:security.autoLock.minutes', { minutes: format.formatNumber(value) });
}

function renderSecurity() {
  let pinControl = '';
  if (store.hasPin) {
    pinControl += setBadge(t('settings:security.pinSetShort'), 'is-success');
    pinControl += '<button class="btn btn-secondary btn-sm" id="btnChangePin">' + escapeHTML(t('settings:security.pinChange')) + '</button>';
    pinControl += '<button class="btn btn-danger btn-sm" id="btnRemovePin">' + escapeHTML(t('settings:security.pinRemove')) + '</button>';
  } else {
    pinControl += setBadge(t('settings:security.pinNotSetShort'));
    pinControl += '<button class="btn btn-primary btn-sm" id="btnSetPin">' + svgIcon('lock', 'sm') + ' ' + escapeHTML(t('settings:security.pinInstall')) + '</button>';
  }

  const autoLockOptions = AUTO_LOCK_VALUES.map(function(value) {
    return '<option value="' + value + '"' + (Number(store.autoLockMinutes) === value ? ' selected' : '') + '>' +
      escapeHTML(autoLockLabel(value)) + '</option>';
  }).join('');

  let html = '';
  html += setGroup(
    escapeHTML(t('settings:groups.login')),
    setRow(
      escapeHTML(t('settings:security.pinTitle')),
      escapeHTML(t('settings:security.pinHint')),
      pinControl
    ) +
    setRow(
      escapeHTML(t('settings:security.autoLockTitle')),
      escapeHTML(store.hasPin ? t('settings:security.autoLockHint') : t('settings:security.autoLockRowDesc')),
      setSelect('autoLockSelect', autoLockOptions, store.hasPin ? '' : ' disabled')
    )
  );

  html += setGroup(
    escapeHTML(t('settings:groups.actions')),
    switchRow('secProtect', escapeHTML(t('settings:security.protectLabel')), escapeHTML(t('settings:security.protectDesc')), !!store.protectDangerous)
  );

  html += setGroup(
    escapeHTML(t('settings:groups.recovery')),
    setRow(
      escapeHTML(t('settings:security.recoveryTitle')),
      escapeHTML(t('settings:security.recoveryRowDesc')),
      '<button class="btn btn-secondary btn-sm" id="btnNewRecovery">' + svgIcon('key', 'sm') + ' ' + escapeHTML(t('settings:security.recoveryNew')) + '</button>'
    )
  );

  return html;
}

function rerenderSecurity() {
  const content = document.querySelector('.settings-content');
  if (content) content.innerHTML = renderSection('security');
  fitSettingsSelects();
  bindSecurityEvents();
}

function bindSecurityEvents() {
  const setPinBtn = document.getElementById('btnSetPin');
  if (setPinBtn) setPinBtn.addEventListener('click', function() { openPinModal(false); });

  const changePinBtn = document.getElementById('btnChangePin');
  if (changePinBtn) changePinBtn.addEventListener('click', function() { openPinModal(true); });

  const removePinBtn = document.getElementById('btnRemovePin');
  if (removePinBtn) removePinBtn.addEventListener('click', openRemovePinModal);

  const newRecoveryBtn = document.getElementById('btnNewRecovery');
  if (newRecoveryBtn) newRecoveryBtn.addEventListener('click', openRecoveryModal);

  const autoLockSelect = document.getElementById('autoLockSelect');
  if (autoLockSelect) autoLockSelect.addEventListener('change', function() {
    if (!store.hasPin) return;
    const val = Number(autoLockSelect.value);
    if (val === Number(store.autoLockMinutes)) return;
    auth.updateSecurity({ autoLockMinutes: val }).then(function(sec) {
      security.applySecurity(sec);
      security.resetIdleTimer();
      rerenderSecurity();
    }).catch(function() {
      autoLockSelect.value = String(Number(store.autoLockMinutes) || 0);
      fitSelectWidth(autoLockSelect);
      showToast(t('settings:error.saveFailed'), true);
    });
  });

  const protect = document.getElementById('secProtect');
  if (protect) protect.addEventListener('change', function() {
    auth.updateSecurity({ protectDangerous: protect.checked }).then(function(sec) {
      security.applySecurity(sec);
      showToast(sec.protectDangerous ? t('settings:security.protectOn') : t('settings:security.protectOff'));
    }).catch(function() {
      protect.checked = !protect.checked;
      showToast(t('settings:error.saveFailed'), true);
    });
  });
}

function openPinModal(isChange) {
  const body = '' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(isChange ? t('settings:account.currentPassword') : t('settings:security.accountPassword')) + '</span>' +
    '<input class="form-input" type="password" id="pinPw" placeholder="' + escapeAttr(t('settings:form.passwordPlaceholder')) + '"></div>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:pin.new')) + '</span>' +
    '<input class="form-input" type="password" inputmode="numeric" maxlength="8" id="pinNew" placeholder="' + escapeAttr(t('settings:pin.newPlaceholder')) + '"></div>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:pin.repeat')) + '</span>' +
    '<input class="form-input" type="password" inputmode="numeric" maxlength="8" id="pinNew2" placeholder="' + escapeAttr(t('settings:pin.repeatPlaceholder')) + '"></div>';

  openModal(isChange ? t('settings:pin.changeTitle') : t('settings:pin.setTitle'), body, async function(el) {
    const pw = el.querySelector('#pinPw').value;
    const pin = el.querySelector('#pinNew').value.trim();
    const pin2 = el.querySelector('#pinNew2').value.trim();
    if (!pw) { showToast(t('settings:reset.passwordRequired'), true); return false; }
    if (!/^\d{4,8}$/.test(pin)) { showToast(t('settings:pin.invalid'), true); return false; }
    if (pin !== pin2) { showToast(t('settings:pin.mismatch'), true); return false; }
    try {
      const sec = await auth.setPin(pw, pin);
      security.applySecurity(sec);
      showToast(t('settings:pin.installed'));
      rerenderSecurity();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:pin.setFailed')), true);
      return false;
    }
  }, { footer: modalFooter(t('settings:account.save')) });
}

function openRemovePinModal() {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">' + escapeHTML(t('settings:pin.removeBody')) + '</p>' +
    '<div class="form-group"><span class="form-label">' + escapeHTML(t('settings:security.accountPassword')) + '</span>' +
    '<input class="form-input" type="password" id="pinPw" placeholder="' + escapeAttr(t('settings:form.passwordPlaceholder')) + '"></div>';

  openModal(t('settings:pin.removeTitle'), body, async function(el) {
    const pw = el.querySelector('#pinPw').value;
    if (!pw) { showToast(t('settings:reset.passwordRequired'), true); return false; }
    try {
      const sec = await auth.removePin(pw);
      security.applySecurity(sec);
      security.resetIdleTimer();
      showToast(t('settings:pin.removed'));
      rerenderSecurity();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:pin.removeFailed')), true);
      return false;
    }
  }, { footer: modalFooter(t('settings:account.deleteConfirm'), 'btn-danger') });
}

/* ============================= Данные ============================= */

function renderData() {
  let html = '';

  html += setGroup(
    escapeHTML(t('settings:groups.storage')),
    '<div class="set-row">' +
      '<div class="set-row-main">' +
        '<span class="set-row-title">' + escapeHTML(t('settings:data.dirTitle')) + '</span>' +
        '<span class="set-row-desc set-mono" id="dataDirPath">' + escapeHTML(t('settings:data.dirDetecting')) + '</span>' +
      '</div>' +
      '<div class="set-row-control">' +
        '<button class="btn btn-tertiary btn-icon" id="btnCopyDataDir" type="button" title="' + escapeAttr(t('settings:data.copyDir')) + '" aria-label="' + escapeAttr(t('settings:data.copyDir')) + '">' + svgIcon('copy', 'sm') + '</button>' +
        '<button class="btn btn-secondary btn-sm" id="btnOpenDataDir" type="button">' + svgIcon('folder-open', 'sm') + ' ' + escapeHTML(t('settings:data.openShort')) + '</button>' +
      '</div>' +
    '</div>'
  );

  html += setGroup(
    escapeHTML(t('settings:data.backupTitle')),
    setRow(
      escapeHTML(t('settings:data.export')),
      escapeHTML(t('settings:data.exportRowDesc')),
      '<button class="btn btn-primary btn-sm" id="btnExportProjects">' + svgIcon('download', 'sm') + ' ' + escapeHTML(t('settings:data.exportShort')) + '</button>'
    ) +
    setRow(
      escapeHTML(t('settings:data.import')),
      escapeHTML(t('settings:data.importRowDesc')),
      '<button class="btn btn-secondary btn-sm" id="btnImportProjects">' + svgIcon('upload', 'sm') + ' ' + escapeHTML(t('settings:data.importShort')) + '</button>'
    )
  );

  html += setGroup(
    escapeHTML(t('settings:groups.danger')),
    setRow(
      escapeHTML(t('settings:profile.resetData')),
      escapeHTML(t('settings:data.resetRowDesc')),
      '<button class="btn btn-danger-ghost btn-sm" id="btnResetData">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('settings:data.resetShort')) + '</button>'
    ),
    { danger: true }
  );

  return html;
}

async function loadDataDir() {
  const el = document.getElementById('dataDirPath');
  if (!el) return;
  if (!window.nexhub || !window.nexhub.getDataDir) {
    el.textContent = t('settings:data.unavailable');
    return;
  }
  try {
    const dir = await window.nexhub.getDataDir();
    el.textContent = dir || '—';
  } catch (err) {
    el.textContent = t('settings:data.dirFailed');
  }
}

function bindDataEvents() {
  const openBtn = document.getElementById('btnOpenDataDir');
  if (openBtn) openBtn.addEventListener('click', function() {
    if (window.nexhub && window.nexhub.openDataDir) {
      Promise.resolve(window.nexhub.openDataDir()).catch(function() {
        showToast(t('settings:data.openFailed'), true);
      });
    } else {
      showToast(t('settings:data.unavailable'), true);
    }
  });

  const exportBtn = document.getElementById('btnExportProjects');
  if (exportBtn) exportBtn.addEventListener('click', function() {
    import('../utils/data-io.js')
      .then(function(m) { return m.saveProjectsToFile(); })
      .catch(function(err) { showToast(t('settings:data.exportFailed', { message: getErrorMessage(err, t, String(err)) }), true); });
  });

  const importBtn = document.getElementById('btnImportProjects');
  if (importBtn) importBtn.addEventListener('click', function() {
    import('../utils/data-io.js')
      .then(function(m) { return m.importProjectsFromFile(); })
      .catch(function(err) { showToast(t('settings:data.importFailed', { message: getErrorMessage(err, t, String(err)) }), true); });
  });

  const copyDirBtn = document.getElementById('btnCopyDataDir');
  if (copyDirBtn) copyDirBtn.addEventListener('click', function() {
    const el = document.getElementById('dataDirPath');
    const value = el ? el.textContent : '';
    if (!value || value === t('settings:data.dirDetecting') || value === t('settings:data.unavailable') || value === '—') {
      showToast(t('settings:data.unavailable'), true);
      return;
    }
    copyText(value, t('settings:data.dirCopied'));
  });

  const resetBtn = document.getElementById('btnResetData');
  if (resetBtn) resetBtn.addEventListener('click', openResetDataModal);
}

/* ============================= О нас ============================= */

const ABOUT_REPO = 'https://github.com/vinmer-nex/NeX-Hub';

function aboutLogo() {
  return '<svg viewBox="0 0 40 40" role="img" aria-label="NeX Hub">' +
    '<defs>' +
      '<linearGradient id="aboutBrandBg" x1="0" y1="0" x2=".35" y2="1">' +
        '<stop offset="0" stop-color="#1d1d21"/>' +
        '<stop offset=".45" stop-color="#0b0b0d"/>' +
        '<stop offset="1" stop-color="#000000"/>' +
      '</linearGradient>' +
      '<linearGradient id="aboutBrandInk" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#ffffff"/>' +
        '<stop offset=".55" stop-color="#f1efec"/>' +
        '<stop offset="1" stop-color="#c3bfb6"/>' +
      '</linearGradient>' +
    '</defs>' +
    '<rect width="40" height="40" fill="url(#aboutBrandBg)"/>' +
    '<text x="20" y="25.6" text-anchor="middle" font-size="16" font-weight="600" letter-spacing=".35" fill="url(#aboutBrandInk)">NX</text>' +
    '<rect x="17.8" y="29.8" width="4.4" height=".4" rx=".2" fill="#c9a96a" opacity=".85"/>' +
  '</svg>';
}

function aboutMetaCell(label, value) {
  return '<div class="about-meta-cell">' +
    '<span class="about-meta-key">' + escapeHTML(label) + '</span>' +
    '<span class="about-meta-value">' + escapeHTML(value) + '</span>' +
  '</div>';
}

function aboutPlatformLabel() {
  const ua = navigator.userAgent || '';
  let platform = '—';
  if (/Windows/i.test(ua)) platform = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) platform = 'macOS';
  else if (/Linux/i.test(ua)) platform = 'Linux';
  else if (navigator.platform) platform = navigator.platform;

  const isDesktop = !!(window.nexhub && window.nexhub.isElectron);
  return isDesktop
    ? t('settings:about.platformDesktop', { platform: platform })
    : t('settings:about.platformBrowser', { platform: platform });
}

function renderAbout() {
  let html = '';
  html += '<div class="set-card about-hero-card">';
  html += '<div class="about-hero">';
  html += '<div class="about-logo">' + aboutLogo() + '</div>';
  html += '<div class="about-hero-text">';
  html += '<div class="about-name">NeX Hub</div>';
  html += '<div class="about-tagline">' + escapeHTML(t('settings:about.tagline')) + '</div>';
  html += '<div class="about-version">' + escapeHTML(t('settings:about.version')) + ' <span id="aboutVersion">…</span></div>';
  html += '</div></div>';
  html += '</div>';

  html += setGroup(
    escapeHTML(t('settings:groups.links')),
    setLinkRow('code', escapeHTML(t('settings:about.sourceTitle')), escapeHTML(t('settings:about.sourceDesc')), ABOUT_REPO) +
    setLinkRow('download', escapeHTML(t('settings:about.releasesTitle')), escapeHTML(t('settings:about.releasesDesc')), ABOUT_REPO + '/releases') +
    setLinkRow('message-square', escapeHTML(t('settings:about.feedbackTitle')), escapeHTML(t('settings:about.feedbackDesc')), ABOUT_REPO + '/issues')
  );

  html += setGroup(
    escapeHTML(t('settings:about.infoTitle')),
    aboutMetaCell(t('settings:about.developer'), 'vinmer-nex') +
    aboutMetaCell(t('settings:about.license'), 'MIT') +
    aboutMetaCell(t('settings:about.platform'), aboutPlatformLabel()),
    { className: 'set-group-meta' }
  );

  return html;
}

async function loadVersion() {
  const el = document.getElementById('aboutVersion');
  if (!el) return;
  if (!window.nexhub || !window.nexhub.getVersion) {
    el.textContent = '—';
    return;
  }
  try {
    const v = await window.nexhub.getVersion();
    el.textContent = v || '—';
  } catch (err) {
    el.textContent = '—';
  }
}

/* ============================= Браузер ============================= */

let browserSettingsCache = null;

function renderBrowser() {
  let html = '';
  html += setGroup(
    escapeHTML(t('settings:groups.links')),
    '<div id="browserTargetBox"><div class="set-row"><span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span></div></div>'
  );
  return html;
}

async function loadBrowserSettings(force) {
  const box = document.getElementById('browserTargetBox');
  if (!box) return;

  if (force) {
    const btn = document.getElementById('btnRefreshBrowsers');
    if (btn) btn.disabled = true;
  } else if (!browserSettingsCache) {
    box.innerHTML = '<div class="set-row"><span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span></div>';
  }

  try {
    const data = await api.getBrowserSettings(!!force);
    browserSettingsCache = data;
    paintBrowserSettings(data);
  } catch (err) {
    const current = document.getElementById('browserTargetBox');
    if (!current) return;
    current.innerHTML = '<div class="set-row"><span class="set-row-desc set-warning">' +
      escapeHTML(getErrorMessage(err, t, t('settings:browser.loadFailed'))) + '</span></div>';
  }
}

function paintBrowserSettings(data) {
  const box = document.getElementById('browserTargetBox');
  if (!box) return;

  const list = Array.isArray(data.browsers) ? data.browsers : [];
  const current = data.target || 'internal';
  const installedIds = list.map(function(item) { return item.id; });

  let options = '';
  options += '<option value="internal"' + (current === 'internal' ? ' selected' : '') + '>NeX Browser</option>';
  options += '<option value="system"' + (current === 'system' ? ' selected' : '') + '>' + escapeHTML(t('settings:browser.systemDefault')) + '</option>';
  list.forEach(function(browser) {
    options += '<option value="' + escapeAttr(browser.id) + '"' +
      (current === browser.id ? ' selected' : '') + '>' +
      escapeHTML(browser.label) + '</option>';
  });

  if (current !== 'internal' && current !== 'system' && installedIds.indexOf(current) === -1) {
    options += '<option value="' + escapeAttr(current) + '" selected disabled>' +
      escapeHTML(t('settings:browser.notFoundOption', { name: current })) + '</option>';
  }

  let rows = '';
  list.forEach(function(browser) {
    rows += '<div class="set-shell-item">';
    rows += '<span class="set-shell-name">' + escapeHTML(browser.label) + '</span>';
    rows += '<span class="set-shell-path" title="' + escapeAttr(browser.path || '') + '">' +
      escapeHTML(browser.path || '') + '</span>';
    rows += '</div>';
  });

  if (!list.length) {
    rows = '<div class="set-shell-item"><span class="set-shell-name">' + escapeHTML(t('settings:browser.emptyName')) + '</span>' +
      '<span class="set-shell-path">' + escapeHTML(t('settings:browser.emptyHint')) + '</span></div>';
  }

  box.innerHTML = '' +
    setRow(
      escapeHTML(t('settings:browser.targetLabel')),
      escapeHTML(t('settings:browser.targetHint')),
      setSelect('settingsBrowserTarget', options)
    ) +
    (data.missing ? '<div class="set-row set-row-tight"><span class="set-row-desc set-warning">' + escapeHTML(t('settings:browser.missing')) + '</span></div>' : '') +
    '<div class="set-row set-row-tight"><div class="set-card set-inner-card" style="width:100%"><details class="set-disclosure">' +
      '<summary class="set-row set-disclosure-head">' +
        '<span class="set-row-main"><span class="set-row-title">' + escapeHTML(t('settings:groups.foundBrowsers')) + ' <span class="set-count">' + list.length + '</span></span></span>' +
        '<span class="set-disclosure-chevron">' + svgIcon('chevron-down', 'sm') + '</span>' +
      '</summary>' +
      '<div class="set-disclosure-body"><div class="set-shell-list">' + rows + '</div>' +
        '<div class="set-disclosure-actions"><button class="btn btn-secondary btn-sm" id="btnRefreshBrowsers" type="button">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('settings:browser.refresh')) + '</button></div>' +
      '</div>' +
    '</details></div></div>';

  fitSettingsSelects(box);

  const select = document.getElementById('settingsBrowserTarget');
  if (select) {
    select.addEventListener('change', async function() {
      const value = select.value;
      select.disabled = true;
      try {
        const next = await api.updateBrowserSettings(value);
        browserSettingsCache = next;
        paintBrowserSettings(next);
        showToast(t('settings:browser.saved'));
      } catch (err) {
        select.disabled = false;
        select.value = current;
        fitSelectWidth(select);
        showToast(getErrorMessage(err, t, t('settings:browser.saveFailed')), true);
      }
    });
  }

  const refresh = document.getElementById('btnRefreshBrowsers');
  if (refresh) {
    refresh.addEventListener('click', function() {
      loadBrowserSettings(true);
    });
  }
}

/* ============================= Уведомления ============================= */

const DESKTOP_SHORTCUTS = [
  { id: 'CommandOrControl+Shift+Space', label: 'Ctrl + Shift + Space' },
  { id: 'CommandOrControl+Alt+Space', label: 'Ctrl + Alt + Space' },
  { id: 'CommandOrControl+Shift+N', label: 'Ctrl + Shift + N' }
];

let desktopStateCache = null;

function renderDesktopSettings() {
  let shortcutOptions = '';
  DESKTOP_SHORTCUTS.forEach(function(item) {
    shortcutOptions += '<option value="' + escapeAttr(item.id) + '">' + escapeHTML(item.label) + '</option>';
  });

  let html = '';
  html += setGroup(
    escapeHTML(t('settings:groups.tray')),
    switchRow('desktopTrayEnabled', escapeHTML(t('settings:desktop.tray')), escapeHTML(t('settings:desktop.trayDesc')), true) +
    switchRow('desktopMinimizeToTray', escapeHTML(t('settings:desktop.minimize')), escapeHTML(t('settings:desktop.minimizeDesc')), false) +
    switchRow('desktopLaunchAtLogin', escapeHTML(t('settings:desktop.launchAtLogin')), escapeHTML(t('settings:desktop.launchAtLoginDesc')), false)
  );

  html += setGroup(
    escapeHTML(t('settings:groups.capture')),
    switchRow('desktopQuickCapture', escapeHTML(t('settings:desktop.quickCapture')), escapeHTML(t('settings:desktop.quickCaptureDesc')), true) +
    setRow(
      escapeHTML(t('settings:desktop.shortcutLabel')),
      '<span id="desktopShortcutHint">' + escapeHTML(t('common:loading')) + '</span>',
      setSelect('desktopShortcut', shortcutOptions)
    )
  );

  return html;
}

const NOTIFICATION_SWITCHES = [
  ['notifEnabled', 'enabled'],
  ['notifDesktop', 'desktop'],
  ['notifScripts', 'scripts'],
  ['notifCapture', 'capture'],
  ['notifUpdates', 'updates'],
  ['notifDeadlines', 'deadlines']
];

function renderNotificationSettings() {
  let html = '';

  html += setGroup(
    escapeHTML(t('settings:groups.general')),
    switchRow('notifEnabled', escapeHTML(t('settings:notifications.enabled')), escapeHTML(t('settings:notifications.enabledDesc')), true) +
    setRow(
      escapeHTML(t('settings:notifications.historyTitle')),
      '<span id="notifHistoryBox">' + escapeHTML(t('common:loading')) + '</span>',
      '<button class="btn btn-secondary btn-sm" id="btnClearNotifications" type="button">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('settings:notifications.clear')) + '</button>'
    )
  );

  html += setGroup(
    escapeHTML(t('settings:groups.events')),
    switchRow('notifScripts', escapeHTML(t('settings:notifications.scripts')), escapeHTML(t('settings:notifications.scriptsDesc')), true) +
    switchRow('notifCapture', escapeHTML(t('settings:notifications.capture')), escapeHTML(t('settings:notifications.captureDesc')), true) +
    switchRow('notifUpdates', escapeHTML(t('settings:notifications.updates')), escapeHTML(t('settings:notifications.updatesDesc')), true) +
    switchRow('notifDeadlines', escapeHTML(t('settings:notifications.deadlines')), escapeHTML(t('settings:notifications.deadlinesDesc')), true)
  );

  html += setGroup(
    escapeHTML(t('settings:groups.display')),
    switchRow('notifDesktop', escapeHTML(t('settings:notifications.desktop')), escapeHTML(t('settings:notifications.desktopDesc')), true)
  );

  return html;
}

function paintNotificationSettings(data) {
  const state = data || {};
  NOTIFICATION_SWITCHES.forEach(function(pair) {
    const el = document.getElementById(pair[0]);
    if (el) el.checked = !!state[pair[1]];
  });

  const children = ['notifDesktop', 'notifScripts', 'notifCapture', 'notifUpdates', 'notifDeadlines'];
  children.forEach(function(id) {
    const el = document.getElementById(id);
    if (el) el.disabled = !state.enabled;
  });

  const desktop = document.getElementById('notifDesktop');
  if (desktop) {
    desktop.disabled = !state.enabled;
    if (state.supported === false) {
      desktop.checked = false;
      desktop.disabled = true;
      const row = desktop.closest('.set-row');
      if (row) row.title = t('settings:notifications.desktopUnsupported');
    }
  }
  return state;
}

function paintNotificationHistory(items) {
  const box = document.getElementById('notifHistoryBox');
  if (!box) return;
  const list = Array.isArray(items) ? items : [];
  const unread = list.filter(function(item) { return !item.read; }).length;
  box.classList.remove('set-warning');
  if (!list.length) {
    box.textContent = t('settings:notifications.historyEmpty');
    return;
  }
  box.textContent = t('settings:notifications.historyCount', { total: list.length, unread: unread });
}

async function loadNotificationSettings() {
  try {
    const state = await getNotificationSettings();
    paintNotificationSettings(state);
    bindNotificationSettingsEvents();

    const history = await getNotificationHistory();
    paintNotificationHistory(history);
  } catch (err) {
    const box = document.getElementById('notifHistoryBox');
    if (box) {
      box.classList.add('set-warning');
      box.textContent = getErrorMessage(err, t, t('settings:notifications.loadFailed'));
    }
  }
}

function bindNotificationSettingsEvents() {
  NOTIFICATION_SWITCHES.forEach(function(pair) {
    const el = document.getElementById(pair[0]);
    if (!el) return;
    el.addEventListener('change', async function() {
      el.disabled = true;
      const patch = {};
      patch[pair[1]] = el.checked;
      let nextState = null;
      try {
        nextState = await updateNotificationSettings(patch);
        paintNotificationSettings(nextState);
      } catch (err) {
        el.checked = !el.checked;
        showToast(getErrorMessage(err, t, t('settings:error.saveSettingFailed')), true);
      } finally {
        el.disabled = false;
        if (nextState && nextState.enabled === false) {
          const children = ['notifDesktop', 'notifScripts', 'notifCapture', 'notifUpdates', 'notifDeadlines'];
          children.forEach(function(id) {
            const child = document.getElementById(id);
            if (child) child.disabled = true;
          });
        }
      }
    });
  });

  const clearBtn = document.getElementById('btnClearNotifications');
  if (clearBtn) {
    clearBtn.addEventListener('click', async function() {
      if (!window.confirm(t('settings:notifications.clearConfirm'))) return;
      clearBtn.disabled = true;
      try {
        await clearNotificationHistory();
        paintNotificationHistory([]);
        showToast(t('settings:notifications.cleared'));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('settings:notifications.clearFailed')), true);
      } finally {
        clearBtn.disabled = false;
      }
    });
  }
}

async function loadDesktopSettings() {
  try {
    const data = await api.getDesktopSettings();
    desktopStateCache = data;
    paintDesktopSettings(data);
    bindDesktopEvents();
  } catch (err) {
    const hint = document.getElementById('desktopShortcutHint');
    if (hint) {
      hint.textContent = getErrorMessage(err, t, t('settings:desktop.loadFailed'));
      hint.style.color = 'var(--red)';
    }
  }
}

function paintDesktopSettings(data) {
  const state = data || {};
  const tray = document.getElementById('desktopTrayEnabled');
  const minimize = document.getElementById('desktopMinimizeToTray');
  const launch = document.getElementById('desktopLaunchAtLogin');
  const capture = document.getElementById('desktopQuickCapture');
  const select = document.getElementById('desktopShortcut');
  const hint = document.getElementById('desktopShortcutHint');

  if (tray) tray.checked = !!state.trayEnabled;
  if (minimize) minimize.checked = !!state.minimizeToTray;
  if (launch) {
    launch.checked = !!state.launchAtLogin;
    const supported = state.launchAtLoginSupported !== false;
    launch.disabled = !supported;
    const row = launch.closest('.set-row');
    if (row) row.title = supported ? '' : t('settings:desktop.launchAtLoginUnsupported');
  }
  if (capture) capture.checked = !!state.quickCaptureEnabled;

  if (select) {
    const list = Array.isArray(state.shortcuts) && state.shortcuts.length
      ? state.shortcuts
      : DESKTOP_SHORTCUTS.map(function(item) { return item.id; });
    const current = state.quickCaptureShortcut || list[0];
    select.innerHTML = list.map(function(id) {
      const found = DESKTOP_SHORTCUTS.find(function(item) { return item.id === id; });
      return '<option value="' + escapeAttr(id) + '">' + escapeHTML(found ? found.label : id) + '</option>';
    }).join('');
    select.value = current;
    fitSelectWidth(select);
  }

  if (hint) {
    if (state.shortcutError) {
      hint.textContent = state.shortcutError;
      hint.style.color = 'var(--red)';
    } else if (!state.quickCaptureEnabled) {
      hint.textContent = t('settings:desktop.shortcutDisabled');
      hint.style.color = '';
    } else if (state.shortcutRegistered) {
      hint.textContent = t('settings:desktop.shortcutActive');
      hint.style.color = '';
    } else {
      hint.textContent = t('settings:desktop.shortcutNotRegistered');
      hint.style.color = 'var(--text-tertiary)';
    }
  }

}

function bindDesktopEvents() {
  const tray = document.getElementById('desktopTrayEnabled');
  const minimize = document.getElementById('desktopMinimizeToTray');
  const launch = document.getElementById('desktopLaunchAtLogin');
  const capture = document.getElementById('desktopQuickCapture');
  const select = document.getElementById('desktopShortcut');

  if (tray) {
    tray.addEventListener('change', function() {
      saveDesktopSettings({ trayEnabled: tray.checked });
    });
  }
  if (minimize) {
    minimize.addEventListener('change', function() {
      saveDesktopSettings({ minimizeToTray: minimize.checked });
    });
  }
  if (launch) {
    launch.addEventListener('change', function() {
      saveDesktopSettings({ launchAtLogin: launch.checked });
    });
  }
  if (capture) {
    capture.addEventListener('change', function() {
      saveDesktopSettings({ quickCaptureEnabled: capture.checked });
    });
  }
  if (select) {
    select.addEventListener('change', function() {
      saveDesktopSettings({ quickCaptureShortcut: select.value });
    });
  }
}

async function saveDesktopSettings(patch) {
  try {
    const state = await api.updateDesktopSettings(patch);
    desktopStateCache = state;
    paintDesktopSettings(state);
    if (state.shortcutError) showToast(state.shortcutError, true);
  } catch (err) {
    showToast(getErrorMessage(err, t, t('settings:error.saveSettingFailed')), true);
    if (desktopStateCache) paintDesktopSettings(desktopStateCache);
  }
}

/* ============================= MCP и API ============================= */

let integrationState = null;
let apiPortGuardRelease = null;

// Порт API применяется кнопкой, а не на каждое нажатие: пока поле отличается
// от сохранённого значения, смена языка не должна перерисовывать настройки.
function refreshApiPortGuard(port) {
  if (apiPortGuardRelease) {
    apiPortGuardRelease();
    apiPortGuardRelease = null;
  }
  if (!port) return;
  const baseline = String(port.value || '');
  apiPortGuardRelease = registerUnsavedGuard(function() {
    const el = document.getElementById('apiPort');
    if (!el || !el.isConnected) return false;
    return String(el.value || '') !== baseline;
  }, { element: port });
}

function renderIntegrations() {
  const apiSwitch = '<label class="switch" for="apiEnabled"><input type="checkbox" id="apiEnabled"><span class="switch-track"></span></label>';

  let html = '';

  const serverRows = '' +
    setRow(
      escapeHTML(t('settings:integrations.localApiTitle')),
      '<span class="set-inline-status" id="apiStateBox"><span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span></span>',
      apiSwitch
    ) +
    setRow(
      escapeHTML(t('settings:integrations.portLabel')),
      escapeHTML(t('settings:integrations.portAfterHint')),
      '<input class="form-input set-input set-input-port" id="apiPort" type="number" min="1024" max="65535" step="1" inputmode="numeric">' +
      '<button class="btn btn-secondary btn-sm" id="btnApplyApiPort" type="button">' + escapeHTML(t('settings:integrations.applyPort')) + '</button>'
    ) +
    setRow(
      escapeHTML(t('settings:integrations.addressTitle')),
      escapeHTML(t('settings:integrations.addressHint')),
      '<code class="set-code-value" id="apiAddress">—</code>' +
      '<button class="btn btn-tertiary btn-icon" id="btnCopyApiAddress" type="button" title="' + escapeAttr(t('settings:integrations.copy')) + '" aria-label="' + escapeAttr(t('settings:integrations.copy')) + '">' + svgIcon('copy', 'sm') + '</button>'
    ) +
    '<div class="set-row set-row-stack">' +
      '<div class="set-row-main">' +
        '<span class="set-row-title">' + escapeHTML(t('settings:integrations.connectionsTitle')) + '</span>' +
        '<div class="set-row-desc api-presence" id="apiPresenceBox"><span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span></div>' +
      '</div>' +
    '</div>';

  html += setGroup(escapeHTML(t('settings:groups.server')), serverRows);

  html += setGroup(
    escapeHTML(t('settings:groups.access')),
    setRow(
      escapeHTML(t('settings:integrations.tokenTitle')),
      escapeHTML(t('settings:integrations.tokenRowDesc')),
      '<code class="set-token-value" id="apiToken">…</code>' +
      '<button class="btn btn-tertiary btn-icon" id="btnCopyApiToken" type="button" title="' + escapeAttr(t('settings:integrations.copy')) + '" aria-label="' + escapeAttr(t('settings:integrations.copy')) + '">' + svgIcon('copy', 'sm') + '</button>' +
      '<button class="btn btn-secondary btn-sm" id="btnRegenerateApiToken" type="button">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('settings:integrations.newToken')) + '</button>'
    )
  );

  html += '<div class="set-group">';
  html += '<div class="set-group-head">';
  html += '<div class="set-group-label">' + escapeHTML(t('settings:groups.connection')) + '</div>';
  html += '<div class="set-tabs" role="tablist">';
  html += '<button type="button" class="set-tab is-active" data-conn-tab="mcp" role="tab" aria-selected="true">MCP</button>';
  html += '<button type="button" class="set-tab" data-conn-tab="rest" role="tab" aria-selected="false">REST API</button>';
  html += '</div></div>';
  html += '<div class="set-card set-code-card">';
  html += '<div class="set-code-pane" data-conn-pane="mcp">';
  html += '<pre class="api-snippet" id="apiMcpSnippet">' + escapeHTML(t('common:loading')) + '</pre>';
  html += '<div class="set-code-footer">';
  html += '<span class="set-row-desc">' + escapeHTML(t('settings:integrations.connectionHint')) + '</span>';
  html += '<button class="btn btn-secondary btn-sm" id="btnCopyMcpSnippet" type="button">' + svgIcon('copy', 'sm') + ' ' + escapeHTML(t('settings:integrations.copyConfig')) + '</button>';
  html += '</div></div>';
  html += '<div class="set-code-pane" data-conn-pane="rest" hidden>';
  html += '<pre class="api-snippet" id="apiRestSnippet">' + escapeHTML(t('common:loading')) + '</pre>';
  html += '<div class="set-code-footer">';
  html += '<span class="set-row-desc">' + escapeHTML(t('settings:integrations.restHint')) + '</span>';
  html += '<button class="btn btn-secondary btn-sm" id="btnCopyRestSnippet" type="button">' + svgIcon('copy', 'sm') + ' ' + escapeHTML(t('settings:integrations.copy')) + '</button>';
  html += '</div></div>';
  html += '</div></div>';

  return html;
}

async function loadIntegrations() {
  const box = document.getElementById('apiStateBox');
  if (box) box.innerHTML = '<span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span>';

  try {
    const data = await api.getApiSettings();
    integrationState = data.api || data;
    paintIntegrations(integrationState);
    bindIntegrationEvents();
  } catch (err) {
    if (box) {
      box.innerHTML = '<span class="set-status-error">' +
        escapeHTML(getErrorMessage(err, t, t('settings:integrations.loadFailed'))) + '</span>';
    }
  }
}

function maskToken(token) {
  const value = String(token || '');
  if (!value) return '—';
  if (value.length <= 12) return value;
  return value.slice(0, 9) + '••••••••';
}

function paintIntegrations(state) {
  const data = state || {};
  const box = document.getElementById('apiStateBox');
  const enabled = document.getElementById('apiEnabled');
  const port = document.getElementById('apiPort');
  const token = document.getElementById('apiToken');
  const address = document.getElementById('apiAddress');
  const mcp = document.getElementById('apiMcpSnippet');
  const rest = document.getElementById('apiRestSnippet');

  if (enabled) enabled.checked = !!data.enabled;
  if (port) {
    port.value = data.port || 45917;
    refreshApiPortGuard(port);
  }
  if (token) {
    token.textContent = maskToken(data.token);
    token.title = data.token || '';
  }
  if (address) address.textContent = data.url || 'http://127.0.0.1:45917';

  if (box) {
    const status = data.running
      ? t('settings:integrations.statusRunning')
      : data.enabled
        ? t('settings:integrations.statusStopped')
        : t('settings:integrations.statusDisabled');
    let html = '<span class="set-status-dot' + (data.running ? ' is-on' : '') + '"></span>';
    html += '<span class="set-status-text">' + escapeHTML(status) + '</span>';
    if (data.error) html += '<span class="set-status-error">' + escapeHTML(data.error) + '</span>';
    box.innerHTML = html;
  }

  const mcpUrl = data.mcpUrl || ((data.url || 'http://127.0.0.1:45917') + '/mcp');
  const auth = 'Bearer ' + (data.token || '');
  const config = {
    mcpServers: {
      'nex-hub': {
        type: 'http',
        url: mcpUrl,
        headers: { Authorization: auth }
      }
    }
  };

  if (mcp) mcp.textContent = JSON.stringify(config, null, 2);

  if (rest) {
    rest.textContent = 'curl -H "Authorization: ' + auth + '" ' +
      ((data.url || 'http://127.0.0.1:45917') + '/v1/projects');
  }

  paintPresence(data.connections);
}

function paintPresence(connections) {
  const box = document.getElementById('apiPresenceBox');
  if (!box) return;

  const data = connections || {};
  if (!data.visible) {
    box.innerHTML = '<span class="set-row-desc">' + escapeHTML(t('settings:integrations.presenceEmpty')) + '</span>';
    return;
  }

  const clients = Array.isArray(data.clients) ? data.clients : [];
  let html = '<div class="api-presence-head">';
  html += '<span class="api-presence-dot' + (data.active ? ' is-active' : '') + '"></span>';
  html += '<span class="api-presence-title">' + escapeHTML(data.active
    ? t('settings:integrations.activeNow')
    : t('settings:integrations.recentActivity')) + '</span>';
  html += '<span class="api-presence-time">' + escapeHTML(formatRelativeTime(data.lastActivityAt)) + '</span>';
  html += '</div>';

  if (clients.length) {
    html += '<div class="api-presence-clients">';
    clients.forEach(function(client) {
      const label = [client.name, client.version].filter(Boolean).join(' ') || t('settings:integrations.mcpClient');
      html += '<div class="api-presence-client">';
      html += '<span class="api-presence-client-name">' + escapeHTML(label) + '</span>';
      if (clients.length > 1) {
        html += '<span class="api-presence-client-time">' + escapeHTML(formatRelativeTime(client.lastSeenAt)) + '</span>';
      }
      html += '</div>';
    });
    html += '</div>';
  }

  const mcpRequests = Number(data.mcp && data.mcp.requests) || 0;
  const restRequests = Number(data.rest && data.rest.requests) || 0;
  html += '<div class="api-presence-meta">' +
    escapeHTML(t('settings:integrations.requests', {
      mcp: format.formatNumber(mcpRequests),
      rest: format.formatNumber(restRequests)
    })) + '</div>';
  box.innerHTML = html;
}

let presenceListenerBound = false;

function bindPresenceListener() {
  if (presenceListenerBound) return;
  presenceListenerBound = true;
  window.addEventListener('nexhub:api-presence-changed', function() {
    paintPresence(getApiPresence());
  });
}

function bindIntegrationEvents() {
  bindPresenceListener();

  const enabled = document.getElementById('apiEnabled');
  const portButton = document.getElementById('btnApplyApiPort');
  const portInput = document.getElementById('apiPort');
  const copyToken = document.getElementById('btnCopyApiToken');
  const regenerate = document.getElementById('btnRegenerateApiToken');
  const copyMcp = document.getElementById('btnCopyMcpSnippet');

  if (enabled) {
    enabled.addEventListener('change', async function() {
      enabled.disabled = true;
      try {
        const data = await api.updateApiSettings({ enabled: enabled.checked });
        integrationState = data.api || data;
        paintIntegrations(integrationState);
        showToast(integrationState.error || (integrationState.running
          ? t('settings:integrations.apiStarted')
          : t('settings:integrations.apiStopped')), !!integrationState.error);
      } catch (err) {
        enabled.checked = !enabled.checked;
        showToast(getErrorMessage(err, t, t('settings:integrations.changeFailed')), true);
      } finally {
        enabled.disabled = false;
      }
    });
  }

  if (portButton && portInput) {
    portButton.addEventListener('click', async function() {
      const value = parseInt(portInput.value, 10);
      if (!value || value < 1024 || value > 65535) {
        showToast(t('settings:integrations.portInvalid'), true);
        return;
      }
      portButton.disabled = true;
      try {
        const data = await api.updateApiSettings({ port: value });
        integrationState = data.api || data;
        paintIntegrations(integrationState);
        showToast(integrationState.error || t('settings:integrations.portSaved'), !!integrationState.error);
      } catch (err) {
        showToast(getErrorMessage(err, t, t('settings:integrations.portSaveFailed')), true);
      } finally {
        portButton.disabled = false;
      }
    });
  }

  if (copyToken) {
    copyToken.addEventListener('click', function() {
      const token = integrationState && integrationState.token ? integrationState.token : '';
      copyText(token, t('settings:integrations.tokenCopied'));
    });
  }

  if (regenerate) {
    regenerate.addEventListener('click', async function() {
      if (!window.confirm(t('settings:integrations.tokenConfirm'))) return;
      regenerate.disabled = true;
      try {
        const data = await api.regenerateApiToken();
        integrationState = data.api || data;
        paintIntegrations(integrationState);
        showToast(t('settings:integrations.tokenCreated'));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('settings:integrations.tokenCreateFailed')), true);
      } finally {
        regenerate.disabled = false;
      }
    });
  }

  if (copyMcp) {
    copyMcp.addEventListener('click', function() {
      const text = document.getElementById('apiMcpSnippet');
      copyText(text ? text.textContent : '', t('settings:integrations.configCopied'));
    });
  }

  const copyAddress = document.getElementById('btnCopyApiAddress');
  if (copyAddress) copyAddress.addEventListener('click', function() {
    const text = document.getElementById('apiAddress');
    const value = text ? text.textContent : '';
    copyText(value && value !== '—' ? value : '', t('settings:integrations.copied'));
  });

  const copyRest = document.getElementById('btnCopyRestSnippet');
  if (copyRest) copyRest.addEventListener('click', function() {
    const text = document.getElementById('apiRestSnippet');
    copyText(text ? text.textContent : '', t('settings:integrations.copied'));
  });

  const connTabs = document.querySelectorAll('[data-conn-tab]');
  connTabs.forEach(function(tab) {
    tab.addEventListener('click', function() {
      const name = tab.dataset.connTab;
      connTabs.forEach(function(item) {
        const active = item === tab;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      document.querySelectorAll('[data-conn-pane]').forEach(function(pane) {
        if (pane.dataset.connPane === name) pane.removeAttribute('hidden');
        else pane.setAttribute('hidden', '');
      });
    });
  });
}

function copyText(text, successMessage) {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      showToast(successMessage || t('settings:integrations.copied'));
    }).catch(function() {
      showToast(t('settings:error.copyFailed'), true);
    });
  } else {
    showToast(t('settings:error.copyFailed'), true);
  }
}

/* ============================= Заглушка ============================= */

let terminalSettingsCache = null;

function renderScriptsSettings() {
  return setGroup(
    escapeHTML(t('settings:groups.shell')),
    '<div id="scriptShellBox"><div class="set-row"><span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span></div></div>'
  );
}

async function loadTerminalSettings(force) {
  const box = document.getElementById('scriptShellBox');
  if (!box) return;

  if (force) {
    const btn = document.getElementById('btnRefreshShells');
    if (btn) btn.disabled = true;
  } else if (!terminalSettingsCache) {
    box.innerHTML = '<div class="set-row"><span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span></div>';
  }

  try {
    const data = await api.getTerminalSettings(!!force);
    terminalSettingsCache = data;
    paintTerminalSettings(data);
  } catch (err) {
    const current = document.getElementById('scriptShellBox');
    if (!current) return;
    current.innerHTML = '<div class="set-row"><span class="set-row-desc set-warning">' + escapeHTML(getErrorMessage(err, t, t('settings:shell.loadFailed'))) + '</span></div>';
  }
}

function paintTerminalSettings(data) {
  const box = document.getElementById('scriptShellBox');
  if (!box) return;

  const shells = Array.isArray(data.shells) ? data.shells : [];
  const current = data.shell || 'auto';
  const defaultShell = shells.find(function(s) { return s.default; });
  const autoLabel = defaultShell
    ? t('settings:shell.autoWithDefault', { name: defaultShell.label })
    : t('settings:shell.auto');

  let options = '<option value="auto"' + (current === 'auto' ? ' selected' : '') + '>' + escapeHTML(autoLabel) + '</option>';
  shells.forEach(function(shell) {
    const disabled = !shell.available && shell.id !== current;
    const shellLabel = shell.available
      ? shell.label
      : t('settings:shell.optionNotFound', { name: shell.label });
    options += '<option value="' + escapeHTML(shell.id) + '"' +
      (current === shell.id ? ' selected' : '') +
      (disabled ? ' disabled' : '') + '>' +
      escapeHTML(shellLabel) +
      '</option>';
  });

  let rows = '';
  shells.forEach(function(shell) {
    rows += '<div class="set-shell-item' + (shell.available ? '' : ' missing') + '">';
    rows += '<span class="set-shell-name">' + escapeHTML(shell.label) +
      (shell.available ? '' : ' <span class="set-shell-badge">' + escapeHTML(t('settings:shell.notFoundBadge')) + '</span>') + '</span>';
    rows += '<span class="set-shell-path" title="' + escapeAttr(shell.path || '') + '">' +
      escapeHTML(shell.path || t('settings:shell.notFoundPath')) + '</span>';
    rows += '</div>';
  });

  box.innerHTML = '' +
    setRow(
      escapeHTML(t('settings:shell.title')),
      escapeHTML(t('settings:shell.selectHint')),
      setSelect('settingsScriptShell', options)
    ) +
    (data.missing ? '<div class="set-row set-row-tight"><span class="set-row-desc set-warning">' + escapeHTML(t('settings:shell.missing')) + '</span></div>' : '') +
    '<div class="set-row set-row-tight"><div class="set-card set-inner-card" style="width:100%"><details class="set-disclosure">' +
      '<summary class="set-row set-disclosure-head">' +
        '<span class="set-row-main"><span class="set-row-title">' + escapeHTML(t('settings:groups.foundShells')) + ' <span class="set-count">' + shells.length + '</span></span></span>' +
        '<span class="set-disclosure-chevron">' + svgIcon('chevron-down', 'sm') + '</span>' +
      '</summary>' +
      '<div class="set-disclosure-body"><div class="set-shell-list">' + rows + '</div>' +
        '<div class="set-disclosure-actions"><button class="btn btn-secondary btn-sm" id="btnRefreshShells" type="button">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('settings:shell.refresh')) + '</button></div>' +
      '</div>' +
    '</details></div></div>';

  fitSettingsSelects(box);

  const select = document.getElementById('settingsScriptShell');
  if (select) {
    select.addEventListener('change', async function() {
      const value = select.value;
      select.disabled = true;
      try {
        const next = await api.updateTerminalSettings(value);
        terminalSettingsCache = next;
        paintTerminalSettings(next);
        showToast(t('settings:shell.saved'));
      } catch (err) {
        select.disabled = false;
        select.value = current;
        fitSelectWidth(select);
        showToast(getErrorMessage(err, t, t('settings:shell.saveFailed')), true);
      }
    });
  }

  const refresh = document.getElementById('btnRefreshShells');
  if (refresh) {
    refresh.addEventListener('click', function() {
      loadTerminalSettings(true);
    });
  }
}

/* ============================= Git ============================= */

function renderGitSettings() {
  const fields =
    '<div class="set-git-fields">' +
      '<div class="set-git-field">' +
        '<label class="set-git-label" for="settingsGitAuthorName">' + escapeHTML(t('settings:git.nameLabel')) + '</label>' +
        '<input class="form-input set-input set-git-input" id="settingsGitAuthorName" maxlength="100" autocomplete="off" spellcheck="false" placeholder="' + escapeAttr(t('settings:git.namePlaceholder')) + '">' +
      '</div>' +
      '<div class="set-git-field">' +
        '<label class="set-git-label" for="settingsGitAuthorEmail">' + escapeHTML(t('settings:git.emailLabel')) + '</label>' +
        '<input class="form-input set-input set-git-input" id="settingsGitAuthorEmail" type="email" maxlength="254" autocomplete="off" spellcheck="false" placeholder="' + escapeAttr(t('settings:git.emailPlaceholder')) + '">' +
      '</div>' +
    '</div>' +
    '<div class="set-git-actions">' +
      '<button class="btn btn-primary btn-sm" id="btnSaveGitAuthor" type="button">' + escapeHTML(t('settings:git.save')) + '</button>' +
      '<button class="btn btn-secondary btn-sm" id="btnClearGitAuthor" type="button">' + escapeHTML(t('settings:git.clear')) + '</button>' +
    '</div>';

  const row =
    '<div class="set-row set-row-stack set-git-row">' +
      '<div class="set-row-main">' +
        '<span class="set-row-title">' + escapeHTML(t('settings:git.title')) + '</span>' +
        '<span class="set-row-desc">' + escapeHTML(t('settings:git.hint')) + '</span>' +
      '</div>' +
      '<div class="set-git-form">' + fields + '</div>' +
      '<div class="set-git-effective" id="settingsGitAuthorStatus">' +
        '<span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span>' +
      '</div>' +
    '</div>';

  return setGroup(escapeHTML(t('settings:groups.git')), row);
}

async function loadGitAuthorSettings() {
  const box = document.getElementById('settingsGitAuthorStatus');
  if (box) {
    box.innerHTML = '<span class="set-row-desc">' + escapeHTML(t('common:loading')) + '</span>';
  }
  try {
    const data = await api.getGitAuthor();
    paintGitAuthorSettings(data);
  } catch (err) {
    const current = document.getElementById('settingsGitAuthorStatus');
    if (current) {
      current.innerHTML = '<span class="set-status-error">' +
        escapeHTML(getErrorMessage(err, t, t('settings:git.loadFailed'))) + '</span>';
    }
  }
}

function paintGitAuthorSettings(data) {
  const info = data || {};
  const author = info.author || {};
  const gitConfig = info.gitConfig || {};
  const effective = info.effective || {};

  const nameInput = document.getElementById('settingsGitAuthorName');
  const emailInput = document.getElementById('settingsGitAuthorEmail');
  if (nameInput) nameInput.value = author.name || '';
  if (emailInput) emailInput.value = author.email || '';

  const box = document.getElementById('settingsGitAuthorStatus');
  if (!box) return;

  let html = '';
  const source = effective.source || 'none';
  if (source !== 'none' && effective.name && effective.email) {
    const sourceLabel = source === 'app'
      ? t('settings:git.effectiveApp')
      : t('settings:git.effectiveGit');
    const value = effective.name + ' <' + effective.email + '> · ' + sourceLabel;
    html += '<div class="set-git-effective-line is-' + escapeAttr(source) + '">' +
      '<span class="set-git-effective-label">' + escapeHTML(t('settings:git.effectivePrefix', { value })) + '</span>' +
    '</div>';
  } else {
    html += '<div class="set-git-effective-line is-none">' +
      '<span class="set-git-effective-label">' +
        escapeHTML(t('settings:git.effectivePrefix', { value: t('settings:git.effectiveNone') })) +
      '</span>' +
    '</div>';
  }

  const fallback = (gitConfig.name && gitConfig.email)
    ? t('settings:git.gitFallback', { name: gitConfig.name, email: gitConfig.email })
    : t('settings:git.gitFallbackEmpty');
  html += '<div class="set-git-gitconfig">' +
    '<span class="set-git-gitconfig-label">' + escapeHTML(t('settings:git.gitConfigLabel')) + '</span>' +
    '<span class="set-git-gitconfig-value">' + escapeHTML(fallback) + '</span>' +
  '</div>';

  box.innerHTML = html;
}

function bindGitSettingsEvents() {
  const saveBtn = document.getElementById('btnSaveGitAuthor');
  const clearBtn = document.getElementById('btnClearGitAuthor');
  const nameInput = document.getElementById('settingsGitAuthorName');
  const emailInput = document.getElementById('settingsGitAuthorEmail');
  if (!saveBtn && !clearBtn) return;

  async function submitAuthor(payload, cleared) {
    if (saveBtn) saveBtn.disabled = true;
    if (clearBtn) clearBtn.disabled = true;
    try {
      const data = await api.updateGitAuthor(payload);
      paintGitAuthorSettings(data);
      showToast(t(cleared ? 'settings:git.cleared' : 'settings:git.saved'));
    } catch (err) {
      showToast(getErrorMessage(err, t, t('settings:git.saveFailed')), true);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
      if (clearBtn) clearBtn.disabled = false;
    }
  }

  function saveFromInputs() {
    const name = (nameInput && nameInput.value || '').trim();
    const email = (emailInput && emailInput.value || '').trim();
    submitAuthor({ name, email }, !name && !email);
  }

  if (saveBtn) saveBtn.addEventListener('click', saveFromInputs);

  if (clearBtn) clearBtn.addEventListener('click', function() {
    if (nameInput) nameInput.value = '';
    if (emailInput) emailInput.value = '';
    submitAuthor({ name: '', email: '' }, true);
  });

  [nameInput, emailInput].forEach(function(input) {
    if (!input) return;
    input.addEventListener('keydown', function(event) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (saveBtn) saveBtn.click();
    });
  });
}

function renderDevPlaceholder() {
  let html = '';
  html += '<div class="dev-placeholder">';
  html += '<div class="dev-icon">' + svgIcon('settings', 'xl') + '</div>';
  html += '<h3>' + escapeHTML(t('settings:placeholder.title')) + '</h3>';
  html += '<p>' + escapeHTML(t('settings:placeholder.text')) + '</p>';
  html += '</div>';
  return html;
}

/* ============================= События ============================= */

function normalizeSettingsSearch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\u0451/g, String.fromCharCode(0x435))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Настройки, которые дорисовываются после загрузки данных: в статическом
// шаблоне раздела их ещё нет, поэтому описываем их отдельно.
const DYNAMIC_SEARCH_ENTRIES = {
  environment: [
    { titleKey: 'settings:browser.targetLabel', descKey: 'settings:browser.targetHint', selector: '#settingsBrowserTarget' },
    { titleKey: 'settings:shell.title', descKey: 'settings:shell.selectHint', selector: '#settingsScriptShell' }
  ],
  integrations: [
    { titleKey: 'settings:integrations.mcpTitle', descKey: 'settings:integrations.mcpHint', selector: '.set-code-card' },
    { titleKey: 'settings:integrations.restTitle', descKey: 'settings:integrations.restHint', selector: '.set-code-card' }
  ],
  about: [
    { titleKey: 'settings:about.infoTitle', descKey: '', selector: '.set-group-meta' }
  ]
};

function searchTextOf(el) {
  return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
}

function rowSearchExtras(row) {
  const parts = [];
  if (!row) return '';
  row.querySelectorAll('option').forEach(function(opt) {
    const text = searchTextOf(opt);
    if (text) parts.push(text);
  });
  row.querySelectorAll('.set-theme-option, .set-tab, .set-select-trigger, .accent-swatch, .set-group-label').forEach(function(el) {
    const text = searchTextOf(el);
    if (text) parts.push(text);
    const title = el.getAttribute('title');
    if (title) parts.push(title);
    const aria = el.getAttribute('aria-label');
    if (aria) parts.push(aria);
  });
  row.querySelectorAll('input[placeholder], textarea[placeholder]').forEach(function(el) {
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) parts.push(placeholder);
  });
  row.querySelectorAll('button[title], button[aria-label]').forEach(function(el) {
    const title = el.getAttribute('title');
    if (title) parts.push(title);
    const aria = el.getAttribute('aria-label');
    if (aria) parts.push(aria);
  });
  return parts.join(' ');
}

function pushSearchEntry(entries, seen, entry) {
  const key = [entry.sectionId, entry.kind, normalizeSettingsSearch(entry.title), normalizeSettingsSearch(entry.desc)].join('|');
  if (seen[key]) return;
  seen[key] = true;
  entry.order = entries.length;
  entries.push(entry);
}

function buildSettingsSearchIndex() {
  const entries = [];
  const seen = Object.create(null);

  SECTIONS.forEach(function(section) {
    const label = sectionLabel(section);
    const desc = sectionDesc(section);
    pushSearchEntry(entries, seen, {
      sectionId: section.id,
      sectionLabel: label,
      sectionDesc: desc,
      icon: section.icon,
      title: label,
      desc: desc,
      group: '',
      keywords: t('settings:search.keywords.' + section.id),
      kind: 'section'
    });

    const tpl = document.createElement('template');
    // renderAccount сбрасывает кэш списка аккаунтов; при построении индекса
    // это не должно затрагивать уже загруженный открытый раздел.
    const savedAccounts = accountsCache;
    tpl.innerHTML = renderSection(section.id);
    accountsCache = savedAccounts;

    tpl.content.querySelectorAll('.set-group').forEach(function(groupEl) {
      const groupLabel = searchTextOf(groupEl.querySelector('.set-group-label'));
      groupEl.querySelectorAll('.set-row-title, .hotkey-label, .about-meta-key').forEach(function(titleEl) {
        if (titleEl.classList.contains('set-profile-name')) return;
        const title = searchTextOf(titleEl);
        if (!title) return;
        const row = titleEl.closest('.set-row, .hotkey-row, .about-meta-cell');
        const descEl = row ? row.querySelector('.set-row-desc, .hotkey-desc, .about-meta-value') : null;
        const descText = searchTextOf(descEl);
        pushSearchEntry(entries, seen, {
          sectionId: section.id,
          sectionLabel: label,
          sectionDesc: desc,
          icon: section.icon,
          title: title,
          desc: descText,
          group: groupLabel,
          keywords: rowSearchExtras(row),
          kind: 'row'
        });
      });
    });

    (DYNAMIC_SEARCH_ENTRIES[section.id] || []).forEach(function(item) {
      pushSearchEntry(entries, seen, {
        sectionId: section.id,
        sectionLabel: label,
        sectionDesc: desc,
        icon: section.icon,
        title: t(item.titleKey),
        desc: item.descKey ? t(item.descKey) : '',
        group: '',
        keywords: '',
        selector: item.selector,
        kind: 'row'
      });
    });
  });

  return entries;
}

function settingsHighlightTokens(query) {
  const list = [];
  const seen = Object.create(null);
  String(query || '').trim().split(/\s+/).forEach(function(token) {
    if (!token) return;
    if (!seen[token]) { seen[token] = true; list.push(token); }
    const normalized = normalizeSettingsSearch(token);
    if (normalized && !seen[normalized]) { seen[normalized] = true; list.push(normalized); }
  });
  return list.sort(function(a, b) { return b.length - a.length; });
}

function settingsEntryHaystack(entry) {
  return normalizeSettingsSearch([
    entry.title,
    entry.desc,
    entry.group,
    entry.sectionLabel,
    entry.sectionDesc,
    entry.keywords
  ].filter(Boolean).join(' '));
}

function scoreSettingsEntry(entry, tokens, query) {
  const title = normalizeSettingsSearch(entry.title);
  const desc = normalizeSettingsSearch(entry.desc);
  const group = normalizeSettingsSearch(entry.group);
  const extras = normalizeSettingsSearch(entry.keywords);
  let score = entry.kind === 'row' ? 2 : 0;

  if (title === query) score += 140;
  else if (title.indexOf(query) === 0) score += 90;
  else if (title.indexOf(query) !== -1) score += 65;

  tokens.forEach(function(token) {
    if (title === token) score += 32;
    else if (title.indexOf(' ' + token) !== -1 || title.indexOf(token + ' ') !== -1) score += 24;
    else if (title.indexOf(token) !== -1) score += 14;

    if (group && group.indexOf(token) !== -1) score += 7;
    if (extras && extras.indexOf(token) !== -1) score += 5;
    if (desc && desc.indexOf(token) !== -1) score += 4;
  });

  return score;
}

function findSettingsMatches(query) {
  const normalized = normalizeSettingsSearch(query);
  if (!normalized) return [];
  const tokens = normalized.split(' ').filter(Boolean);
  if (!settingsSearchCache) settingsSearchCache = buildSettingsSearchIndex();
  const scored = [];
  settingsSearchCache.forEach(function(entry) {
    const haystack = settingsEntryHaystack(entry);
    const matched = tokens.every(function(token) { return haystack.indexOf(token) !== -1; });
    if (!matched) return;
    scored.push({
      entry: entry,
      score: scoreSettingsEntry(entry, tokens, normalized),
      index: entry.order
    });
  });
  scored.sort(function(a, b) {
    return b.score - a.score || a.index - b.index;
  });
  return scored.map(function(item) { return item.entry; });
}

function highlightSettingsMatch(text, tokens) {
  if (!text) return '';
  if (!tokens || !tokens.length) return escapeHTML(text);
  const pattern = tokens.slice().sort(function(a, b) { return b.length - a.length; }).map(function(token) {
    return String(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).filter(Boolean).join('|');
  if (!pattern) return escapeHTML(text);
  const re = new RegExp(pattern, 'gi');
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (!match[0]) { re.lastIndex += 1; continue; }
    out += escapeHTML(text.slice(last, match.index));
    out += '<mark>' + escapeHTML(match[0]) + '</mark>';
    last = match.index + match[0].length;
  }
  out += escapeHTML(text.slice(last));
  return out;
}

function renderSettingsSearchState() {
  const input = document.getElementById('settingsSearchInput');
  const nav = document.querySelector('.settings-nav');
  const results = document.getElementById('settingsSearchResults');
  const clearBtn = document.getElementById('settingsSearchClear');
  if (!input || !nav || !results) return;

  const query = input.value;
  if (clearBtn) clearBtn.hidden = !query;
  activeSearchIndex = 0;
  if (!normalizeSettingsSearch(query)) {
    nav.hidden = false;
    results.hidden = true;
    results.innerHTML = '';
    activeSearchMatches = [];
    return;
  }

  const matches = findSettingsMatches(query);
  activeSearchMatches = matches;
  nav.hidden = true;
  results.hidden = false;
  if (!matches.length) {
    results.innerHTML = '<div class="settings-search-empty">' + escapeHTML(t('settings:search.noResults')) + '</div>';
    return;
  }

  const tokens = settingsHighlightTokens(query);
  let html = '';
  matches.slice(0, 80).forEach(function(item, index) {
    html += '<button type="button" class="settings-search-result' + (index === 0 ? ' is-active' : '') + '" data-index="' + index + '">';
    html += '<span class="settings-search-result-icon">' + svgIcon(item.icon, 'sm') + '</span>';
    html += '<span class="settings-search-result-main">';
    html += '<span class="settings-search-result-title">' + highlightSettingsMatch(item.title, tokens) + '</span>';
    if (item.kind === 'row') {
      const sub = item.desc
        ? escapeHTML(item.sectionLabel) + ' · ' + highlightSettingsMatch(item.desc, tokens)
        : escapeHTML(item.sectionLabel);
      html += '<span class="settings-search-result-sub">' + sub + '</span>';
    } else {
      html += '<span class="settings-search-result-sub">' + highlightSettingsMatch(item.desc, tokens) + '</span>';
    }
    html += '</span></button>';
  });
  results.innerHTML = html;
  results.scrollTop = 0;
}

function setActiveSearchResult(index) {
  const results = document.getElementById('settingsSearchResults');
  if (!results || results.hidden) return;
  const total = Math.min(activeSearchMatches.length, 80);
  if (!total) return;
  activeSearchIndex = ((index % total) + total) % total;
  const items = results.querySelectorAll('.settings-search-result');
  items.forEach(function(el, i) {
    const active = i === activeSearchIndex;
    el.classList.toggle('is-active', active);
    if (active && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  });
}

function clearSettingsSearch(focusInput) {
  const input = document.getElementById('settingsSearchInput');
  if (!input) return;
  input.value = '';
  activeSearchIndex = 0;
  searchRevealToken += 1;
  renderSettingsSearchState();
  if (focusInput) input.focus();
}

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function findSettingRowByTitle(content, title) {
  const wanted = normalizeSettingsSearch(title);
  if (!wanted) return null;
  const rows = content.querySelectorAll('.set-row, .hotkey-row, .about-meta-cell');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const titleEl = row.querySelector('.set-row-title, .hotkey-label, .about-meta-key');
    if (titleEl && normalizeSettingsSearch(titleEl.textContent) === wanted) return row;
  }
  return null;
}

function highlightSearchTarget(target) {
  if (!target) return;
  target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
  target.classList.add('settings-search-hit');
  setTimeout(function() { target.classList.remove('settings-search-hit'); }, 1800);
}

// Часть настроек дорисовывается после асинхронной загрузки (браузер, оболочка),
// поэтому ждём появления нужной строки, а не ищем её один раз сразу.
function revealSettingEntry(entry, token, attempt) {
  if (token !== searchRevealToken) return;
  const content = document.querySelector('.settings-content');
  if (!content) return;

  let target = null;
  if (entry.selector) {
    const found = content.querySelector(entry.selector);
    if (found) {
      target = found.closest ? (found.closest('.set-row, .hotkey-row') || found) : found;
    }
  }
  if (!target) target = findSettingRowByTitle(content, entry.title);
  if (!target) {
    if ((attempt || 0) < 80) {
      setTimeout(function() {
        revealSettingEntry(entry, token, (attempt || 0) + 1);
      }, 50);
    }
    return;
  }
  highlightSearchTarget(target);
}

function openSettingsSearchEntry(entry) {
  clearSettingsSearch(false);
  const token = ++searchRevealToken;
  activateSettingsTab(entry.sectionId);
  if (entry.kind === 'row') {
    setTimeout(function() { revealSettingEntry(entry, token, 0); }, 0);
  } else {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
}

function activateSettingsTab(tab) {
  const next = resolveSettingsTab(tab);
  const current = resolveSettingsTab(store.currentSettingsTab);
  if (store.currentSettingsTab !== next) store.currentSettingsTab = next;
  if (!next || next === current) return;
  stopHotkeyRecording();

  document.querySelectorAll('.settings-nav-item').forEach(function(el) {
    el.classList.toggle('active', el.dataset.tab === next);
  });

  const sec = SECTIONS.find(function(s) { return s.id === next; });
  if (sec) {
    const titleEl = document.querySelector('.settings-head .page-title');
    const subEl = document.querySelector('.settings-head .settings-sub');
    if (titleEl) titleEl.textContent = sectionLabel(sec);
    if (subEl) subEl.textContent = sectionDesc(sec);
  }
  const resetBtn = document.getElementById('btnResetAppearance');
  if (resetBtn) resetBtn.hidden = next !== 'appearance';

  const content = document.querySelector('.settings-content');
  if (content) content.innerHTML = renderSection(next);

  bindSectionEvents(next);
}

function bindSettingsSearch() {
  const input = document.getElementById('settingsSearchInput');
  const results = document.getElementById('settingsSearchResults');
  const clearBtn = document.getElementById('settingsSearchClear');
  if (!input) return;

  input.addEventListener('input', renderSettingsSearchState);
  input.addEventListener('keydown', function(ev) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      clearSettingsSearch(true);
      return;
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (!results || results.hidden || !activeSearchMatches.length) return;
      ev.preventDefault();
      setActiveSearchResult(activeSearchIndex + (ev.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (ev.key === 'Enter') {
      const active = results && !results.hidden
        ? (results.querySelector('.settings-search-result.is-active') || results.querySelector('.settings-search-result'))
        : null;
      if (!active) return;
      ev.preventDefault();
      active.click();
    }
  });
  if (clearBtn) clearBtn.addEventListener('click', function() { clearSettingsSearch(true); });
  if (results) {
    results.addEventListener('click', function(ev) {
      const btn = ev.target.closest ? ev.target.closest('.settings-search-result') : null;
      if (!btn) return;
      const entry = activeSearchMatches[Number(btn.dataset.index)];
      if (!entry) return;
      openSettingsSearchEntry(entry);
    });
  }
}

function bindSettingsEvents() {
  fitSettingsSelects();

  const btnBack = document.getElementById('btnSettingsBack');
  if (btnBack) {
    btnBack.addEventListener('click', async function() {
      stopHotkeyRecording();
      store.currentView = 'list';
      store.currentProjectId = null;
      const { render } = await import('../app.js');
      render();
    });
  }

  const resetAppearanceBtn = document.getElementById('btnResetAppearance');
  if (resetAppearanceBtn) resetAppearanceBtn.addEventListener('click', function() {
    resetAppearance();
    rerenderAppearance();
    showToast(t('settings:appearance.resetDone'));
  });

  const navItems = document.querySelectorAll('.settings-nav-item');
  for (let i = 0; i < navItems.length; i++) {
    (function(item) {
      item.addEventListener('click', function() {
        activateSettingsTab(item.dataset.tab);
      });
    })(navItems[i]);
  }

  bindSettingsSearch();
  bindSectionEvents(store.currentSettingsTab || 'profile');
}

function bindSectionEvents(tab) {
  tab = resolveSettingsTab(tab);
  if (store.currentSettingsTab !== tab) store.currentSettingsTab = tab;
  fitSettingsSelects();
  if (tab === 'profile') {
    bindProfileEvents();
  } else if (tab === 'account') {
    bindAccountEvents();
    loadAccounts();
  } else if (tab === 'security') {
    bindSecurityEvents();
  } else if (tab === 'desktop') {
    loadDesktopSettings();
  } else if (tab === 'notifications') {
    loadNotificationSettings();
  } else if (tab === 'appearance') {
    bindAppearanceEvents();
  } else if (tab === 'hotkeys') {
    bindHotkeyEvents();
  } else if (tab === 'environment') {
    loadBrowserSettings(false);
    loadTerminalSettings(false);
  } else if (tab === 'integrations') {
    loadIntegrations();
  } else if (tab === 'git') {
    bindGitSettingsEvents();
    loadGitAuthorSettings();
  } else if (tab === 'data') {
    bindDataEvents();
    loadDataDir();
  } else if (tab === 'updates') {
    bindUpdateSettingsEvents();
  } else if (tab === 'about') {
    loadVersion();
  }
}

function rerenderAppearance() {
  const content = document.querySelector('.settings-content');
  if (content) content.innerHTML = renderSection('appearance');
  fitSettingsSelects();
  bindAppearanceEvents();
}

function hexToHsv(hex) {
  const c = normalizeHex(hex) || '#a45f2c';
  const r = parseInt(c.slice(1, 3), 16) / 255;
  const g = parseInt(c.slice(3, 5), 16) / 255;
  const b = parseInt(c.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: h, s: max === 0 ? 0 : d / max, v: max };
}

function hsvToHex(h, s, v) {
  const c = v * s;
  const hh = ((h % 360) + 360) % 360;
  const x = c * (1 - Math.abs((hh / 60) % 2 - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return '#' + [r, g, b].map(function(n) {
    return Math.round((n + m) * 255).toString(16).padStart(2, '0');
  }).join('');
}

function openCustomAccentMenu(anchor) {
  const start = getCustomAccentColor() || '#a45f2c';
  const initial = hexToHsv(start);
  let hue = initial.h;
  let sat = initial.s;
  let val = initial.v;
  let currentHex = start;

  const menu = document.createElement('div');
  menu.className = 'context-menu set-color-menu';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', t('settings:appearance.accent.customTitle'));
  menu.innerHTML =
    '<div class="set-color-menu-head">' +
      '<span class="set-color-menu-title">' + escapeHTML(t('settings:appearance.accent.customTitle')) + '</span>' +
      '<button type="button" class="set-color-menu-close" id="accentPickClose" aria-label="' + escapeAttr(t('common:actions.close')) + '">' + svgIcon('x', 'sm') + '</button>' +
    '</div>' +
    '<div class="color-picker" id="accentPicker">' +
      '<div class="color-picker-area" id="accentPickArea"><span class="color-picker-thumb" id="accentPickThumb"></span></div>' +
      '<div class="color-picker-hue" id="accentPickHue"><span class="color-picker-hue-thumb" id="accentPickHueThumb"></span></div>' +
      '<div class="color-picker-row">' +
        '<span class="color-picker-preview" id="accentPickPreview"></span>' +
        '<input class="form-input color-picker-hex" id="accentPickHex" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#a45f2c" aria-label="#RRGGBB">' +
      '</div>' +
    '</div>' +
    '<div class="set-color-menu-actions">' +
      '<button type="button" class="btn btn-secondary" id="accentPickCancel">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
      '<button type="button" class="btn btn-primary" id="accentPickSave">' + escapeHTML(t('settings:account.save')) + '</button>' +
    '</div>';

  openSettingsMenu(anchor, menu);

  const area = menu.querySelector('#accentPickArea');
  const thumb = menu.querySelector('#accentPickThumb');
  const hueEl = menu.querySelector('#accentPickHue');
  const hueThumb = menu.querySelector('#accentPickHueThumb');
  const preview = menu.querySelector('#accentPickPreview');
  const hexInput = menu.querySelector('#accentPickHex');
  const closeBtn = menu.querySelector('#accentPickClose');
  const cancelBtn = menu.querySelector('#accentPickCancel');
  const saveBtn = menu.querySelector('#accentPickSave');

  function paint(updateInput) {
    area.style.backgroundColor = hsvToHex(hue, 1, 1);
    thumb.style.left = (sat * 100) + '%';
    thumb.style.top = ((1 - val) * 100) + '%';
    hueThumb.style.left = (hue / 360 * 100) + '%';
    currentHex = hsvToHex(hue, sat, val);
    preview.style.backgroundColor = currentHex;
    if (updateInput !== false) hexInput.value = currentHex;
  }

  function bindDrag(el, onMove) {
    const move = function(e) {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
      onMove(x, y);
    };
    el.addEventListener('pointerdown', function(e) {
      e.preventDefault();
      if (el.setPointerCapture) el.setPointerCapture(e.pointerId);
      move(e);
    });
    el.addEventListener('pointermove', function(e) {
      if (!el.hasPointerCapture || el.hasPointerCapture(e.pointerId)) move(e);
    });
  }

  function closeAndFocus() {
    closeSettingsMenu();
    if (anchor && anchor.focus && anchor.isConnected) anchor.focus();
  }

  function save() {
    const normalized = normalizeHex(hexInput.value);
    if (!normalized) {
      showToast(t('settings:appearance.accent.invalid'), true);
      return;
    }
    closeSettingsMenu();
    setCustomAccent(normalized);
    rerenderAppearance();
  }

  bindDrag(area, function(x, y) { sat = x; val = 1 - y; paint(); });
  bindDrag(hueEl, function(x) { hue = x * 360; paint(); });

  hexInput.addEventListener('input', function() {
    const normalized = normalizeHex(hexInput.value);
    if (!normalized) return;
    const next = hexToHsv(normalized);
    hue = next.h;
    sat = next.s;
    val = next.v;
    paint(false);
  });
  hexInput.addEventListener('blur', function() {
    const normalized = normalizeHex(hexInput.value);
    if (!normalized) hexInput.value = currentHex;
    else { hexInput.value = normalized; paint(); }
  });
  hexInput.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    save();
  });

  closeBtn.addEventListener('click', closeAndFocus);
  cancelBtn.addEventListener('click', closeAndFocus);
  saveBtn.addEventListener('click', save);

  paint();
}

function openProjectTabsMenu(anchor) {
  const visible = getVisibleProjectTabs();
  const menu = document.createElement('div');
  menu.className = 'context-menu set-tabs-menu';
  menu.setAttribute('role', 'menu');

  function checkedItems() {
    return menu.querySelectorAll('.context-menu-item[role="menuitemcheckbox"][aria-checked="true"]');
  }

  PROJECT_TABS.forEach(function(tab) {
    const on = visible.indexOf(tab.id) !== -1;
    const item = document.createElement('div');
    item.className = 'context-menu-item';
    item.dataset.tab = tab.id;
    item.setAttribute('role', 'menuitemcheckbox');
    item.setAttribute('aria-checked', String(on));
    item.innerHTML =
      '<span class="context-menu-icon">' + svgIcon(tab.icon, 'sm') + '</span>' +
      '<span class="context-menu-label">' + escapeHTML(labelFromMap(PROJECT_TAB_LABEL_KEYS, tab.id, tab.label)) + '</span>' +
      '<span class="context-menu-check"' + (on ? '' : ' hidden') + '>✓</span>';

    item.addEventListener('click', function(ev) {
      ev.stopPropagation();
      const nextActive = item.getAttribute('aria-checked') !== 'true';
      if (!nextActive && checkedItems().length <= 1) {
        showToast(t('settings:appearance.tabsMinOne'), true);
        return;
      }
      item.setAttribute('aria-checked', String(nextActive));
      const check = item.querySelector('.context-menu-check');
      if (check) check.hidden = !nextActive;
      const ids = Array.prototype.map.call(checkedItems(), function(el) { return el.dataset.tab; });
      setVisibleProjectTabs(ids);
      updateTabsCount();
    });

    menu.appendChild(item);
  });

  const sep = document.createElement('div');
  sep.className = 'context-menu-separator';
  menu.appendChild(sep);

  const showAll = document.createElement('div');
  showAll.className = 'context-menu-item';
  showAll.setAttribute('role', 'menuitem');
  showAll.innerHTML =
    '<span class="context-menu-icon">' + svgIcon('check', 'sm') + '</span>' +
    '<span class="context-menu-label">' + escapeHTML(t('settings:appearance.tabsShowAll')) + '</span>';
  showAll.addEventListener('click', function(ev) {
    ev.stopPropagation();
    setVisibleProjectTabs(PROJECT_TABS.map(function(tab) { return tab.id; }));
    menu.querySelectorAll('.context-menu-item[role="menuitemcheckbox"]').forEach(function(el) {
      el.setAttribute('aria-checked', 'true');
      const check = el.querySelector('.context-menu-check');
      if (check) check.hidden = false;
    });
    updateTabsCount();
  });
  menu.appendChild(showAll);

  openSettingsMenu(anchor, menu);
}

function updateTabsCount() {
  const el = document.getElementById('tabsCount');
  if (!el) return;
  const visible = getVisibleProjectTabs().length;
  el.textContent = t('settings:appearance.tabsCount', {
    visible: format.formatNumber(visible),
    total: format.formatNumber(PROJECT_TABS.length)
  });
}

function bindAppearanceEvents() {
  document.querySelectorAll('.set-theme-option[data-theme]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      const mode = btn.dataset.theme;
      if (!mode || mode === store.themeMode) return;
      setThemeMode(mode);
      rerenderAppearance();
    });
  });

  document.querySelectorAll('.accent-swatch[data-accent]').forEach(function(sw) {
    sw.addEventListener('click', function() {
      if (sw.dataset.accent === store.accent) return;
      setAccent(sw.dataset.accent);
      rerenderAppearance();
    });
  });

  const customSwatch = document.querySelector('.accent-swatch-custom');
  if (customSwatch) {
    customSwatch.addEventListener('click', function() {
      if (activeSettingsMenu && activeSettingsMenu.anchor === customSwatch) {
        closeSettingsMenu();
        return;
      }
      openCustomAccentMenu(customSwatch);
    });
  }

  const cornersSelect = document.getElementById('cornersSelect');
  if (cornersSelect) cornersSelect.addEventListener('change', function() {
    if (cornersSelect.value === store.corners) return;
    setCorners(cornersSelect.value);
    rerenderAppearance();
  });

  const densitySelect = document.getElementById('densitySelect');
  if (densitySelect) densitySelect.addEventListener('change', function() {
    if (densitySelect.value === store.density) return;
    setDensity(densitySelect.value);
    rerenderAppearance();
  });

  const scaleSelect = document.getElementById('scaleSelect');
  if (scaleSelect) scaleSelect.addEventListener('change', function() {
    const value = Number(scaleSelect.value);
    if (value === Number(store.uiScale)) return;
    setScale(value);
    rerenderAppearance();
  });

  const fontSelect = document.getElementById('fontSelect');
  if (fontSelect) fontSelect.addEventListener('change', function() {
    if (fontSelect.value === store.fontFamily) return;
    setFont(fontSelect.value);
    rerenderAppearance();
  });

  const openTabsBtn = document.getElementById('btnOpenTabs');
  if (openTabsBtn) openTabsBtn.addEventListener('click', function() {
    if (activeSettingsMenu && activeSettingsMenu.anchor === openTabsBtn) {
      closeSettingsMenu();
      return;
    }
    openProjectTabsMenu(openTabsBtn);
  });

  bindLanguageEvents();
}

export { SECTIONS };
