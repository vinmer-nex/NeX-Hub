import store from '../store.js';
import auth from '../auth.js';
import api from '../api.js';
import { svgIcon, escapeHTML, showToast, formatDate, formatRelativeTime, formatFileSize, userAvatar } from '../utils/dom.js';
import {
  ACCENTS, CORNERS, DENSITIES, SCALES, FONTS, PROJECT_TABS,
  setThemeMode, setAccent, setCustomAccent, setCorners, setDensity, setScale, setFont,
  getCustomAccentColor, normalizeHex,
  getVisibleProjectTabs, setVisibleProjectTabs, resetVisibleProjectTabs
} from '../appearance.js';
import security from '../security.js';
import { openModal } from './modal.js';
import { getApiPresence } from '../api-presence.js';
import { renderAboutUpdateBlock } from './update.js';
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

const SECTIONS = [
  { id: 'profile', labelKey: 'settings:sections.profile.label', descKey: 'settings:sections.profile.desc', icon: 'user' },
  { id: 'account', labelKey: 'settings:sections.account.label', descKey: 'settings:sections.account.desc', icon: 'shield' },
  { id: 'security', labelKey: 'settings:sections.security.label', descKey: 'settings:sections.security.desc', icon: 'lock' },
  { id: 'desktop', labelKey: 'settings:sections.desktop.label', descKey: 'settings:sections.desktop.desc', icon: 'tray' },
  { id: 'notifications', labelKey: 'settings:sections.notifications.label', descKey: 'settings:sections.notifications.desc', icon: 'bell' },
  { id: 'appearance', labelKey: 'settings:sections.appearance.label', descKey: 'settings:sections.appearance.desc', icon: 'palette' },
  // Подписи раздела языка системные и берутся из `system`, чтобы не заводить
  // дубликат переключателя языка из этапа 2.
  { id: 'language', labelKey: 'system:language.title', descKey: 'system:language.description', icon: 'globe' },
  { id: 'hotkeys', labelKey: 'settings:sections.hotkeys.label', descKey: 'settings:sections.hotkeys.desc', icon: 'keyboard' },
  { id: 'browser', labelKey: 'settings:sections.browser.label', descKey: 'settings:sections.browser.desc', icon: 'globe' },
  { id: 'integrations', labelKey: 'settings:sections.integrations.label', descKey: 'settings:sections.integrations.desc', icon: 'code' },
  { id: 'scripts', labelKey: 'settings:sections.scripts.label', descKey: 'settings:sections.scripts.desc', icon: 'terminal' },
  { id: 'data', labelKey: 'settings:sections.data.label', descKey: 'settings:sections.data.desc', icon: 'database' },
  { id: 'about', labelKey: 'settings:sections.about.label', descKey: 'settings:sections.about.desc', icon: 'info' }
];

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sectionLabel(section) {
  return t(section.labelKey);
}

function sectionDesc(section) {
  return t(section.descKey);
}

export function renderSettings() {
  stopHotkeyRecording();
  const active = store.currentSettingsTab || 'profile';

  let html = '';
  html += '<div class="settings-page">';
  html += '<div class="settings-head">';
  html += '<h2 class="page-title">' + escapeHTML(t('settings:page.title')) + '</h2>';
  html += '<p class="settings-sub">' + escapeHTML(t('settings:page.subtitle')) + '</p>';
  html += '</div>';
  html += '<div class="settings-layout">';
  html += '<nav class="settings-nav">';
  for (let i = 0; i < SECTIONS.length; i++) {
    const s = SECTIONS[i];
    html += '<button class="settings-nav-item ' + (s.id === active ? 'active' : '') + '" data-tab="' + s.id + '">';
    html += svgIcon(s.icon) + '<span>' + escapeHTML(sectionLabel(s)) + '</span>';
    html += '</button>';
  }
  html += '</nav>';
  html += '<div class="settings-content">' + renderSection(active) + '</div>';
  html += '</div></div>';

  setTimeout(function() { bindSettingsEvents(); }, 0);
  return html;
}

function renderSection(id) {
  const section = SECTIONS.find(function(s) { return s.id === id; }) || SECTIONS[0];

  let body = '';
  if (id === 'profile') body = renderProfile();
  else if (id === 'account') body = renderAccount();
  else if (id === 'security') body = renderSecurity();
  else if (id === 'desktop') body = renderDesktopSettings();
  else if (id === 'notifications') body = renderNotificationSettings();
  else if (id === 'appearance') body = renderAppearance();
  else if (id === 'language') body = renderLanguage();
  else if (id === 'hotkeys') body = renderHotkeys();
  else if (id === 'browser') body = renderBrowser();
  else if (id === 'integrations') body = renderIntegrations();
  else if (id === 'scripts') body = renderScriptsSettings();
  else if (id === 'data') body = renderData();
  else if (id === 'about') body = renderAbout();
  else body = renderDevPlaceholder();

  let html = '';
  html += '<div class="settings-section">';
  html += '<div class="settings-section-head">';
  html += '<span class="settings-section-icon">' + svgIcon(section.icon) + '</span>';
  html += '<div>';
  html += '<h3 class="settings-section-title">' + escapeHTML(sectionLabel(section)) + '</h3>';
  html += '<p class="settings-section-desc">' + escapeHTML(sectionDesc(section)) + '</p>';
  html += '</div>';
  html += '</div>';
  html += body;
  html += '</div>';
  return html;
}

/* ============================= Профиль ============================= */

function switchRow(id, label, desc, checked) {
  let html = '';
  html += '<label class="switch-row" for="' + id + '">';
  html += '<span class="switch-text">';
  html += '<span class="switch-label">' + label + '</span>';
  if (desc) html += '<span class="switch-desc">' + desc + '</span>';
  html += '</span>';
  html += '<span class="switch"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '><span class="switch-track"></span></span>';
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
  html += '<div class="settings-block">';
  html += '<div class="avatar-editor">';
  html += '<button type="button" class="avatar-pick" id="avatarPick" title="' + escapeAttr(t('settings:profile.avatarChangeTitle')) + '">';
  html += userAvatar(user, { style: 'width:72px;height:72px;font-size:28px' });
  html += '<span class="avatar-pick-overlay">' + svgIcon('camera', 'lg') + '</span>';
  html += '</button>';
  html += '<input type="file" id="avatarInput" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" style="display:none">';
  html += '<div class="avatar-editor-info">';
  html += '<div style="font-size:18px;font-weight:720;letter-spacing:-.02em">' + escapeHTML(name) + '</div>';
  html += '<div style="font-size:12.5px;color:var(--text-secondary);margin-top:3px">' + escapeHTML(meta.length ? meta.join(' · ') : t('settings:profile.localAccount')) + '</div>';
  html += '<div class="avatar-actions">';
  html += '<button class="btn btn-secondary btn-sm" id="btnUploadAvatar" type="button">' + svgIcon('upload', 'sm') + ' ' + escapeHTML(t('settings:profile.avatarUpload')) + '</button>';
  if (user.avatar) {
    html += '<button class="btn btn-secondary btn-sm" id="btnRemoveAvatar" type="button">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('settings:profile.avatarRemove')) + '</button>';
  }
  html += '</div>';
  html += '<p class="avatar-hint">' + escapeHTML(t('settings:profile.avatarHint')) + '</p>';
  html += '</div>';
  html += '</div>';
  html += '<div style="margin-top:18px">';
  html += '<button class="btn btn-secondary" id="btnSwitchAccount">' + svgIcon('log-out', 'sm') + ' ' + escapeHTML(t('settings:profile.switchAccount')) + '</button>';
  html += '</div>';
  html += '</div>';

  // Вход
  html += '<div class="settings-block" style="margin-top:22px">';
  html += switchRow('profileRemember', escapeHTML(t('settings:profile.rememberMe')), escapeHTML(t('settings:profile.rememberMeDesc')), !!store.remember);
  html += '</div>';

  // Статистика
  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:profile.statsTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:profile.statsHint')) + '</p>';
  html += '<div class="stats-grid" id="profileStats"><span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span></div>';
  html += '</div>';

  // Опасная зона
  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label" style="color:var(--red)">' + escapeHTML(t('settings:profile.dangerTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:profile.dangerHint')) + '</p>';
  html += '<button class="btn btn-danger btn-sm" id="btnResetData">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('settings:profile.resetData')) + '</button>';
  html += '</div>';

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

async function removeAvatar() {
  if (avatarBusy) return;
  avatarBusy = true;
  try {
    await auth.removeAvatar();
    await rerenderProfile();
    showToast(t('settings:avatar.removed'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('settings:avatar.removeFailed')), true);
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
  const btn = document.getElementById('btnSwitchAccount');
  if (btn) btn.addEventListener('click', function() {
    Promise.resolve(auth.logout()).then(function() {
      return import('./login.js');
    }).then(function(m) { m.renderLoginScreen(); });
  });

  const pick = document.getElementById('avatarPick');
  const input = document.getElementById('avatarInput');
  const uploadBtn = document.getElementById('btnUploadAvatar');
  const removeBtn = document.getElementById('btnRemoveAvatar');

  const chooseFile = function() {
    if (input) input.click();
  };

  if (pick) pick.addEventListener('click', chooseFile);
  if (uploadBtn) uploadBtn.addEventListener('click', chooseFile);
  if (input) input.addEventListener('change', function() {
    const file = input.files && input.files[0];
    input.value = '';
    if (file) applyAvatar(file);
  });
  if (removeBtn) removeBtn.addEventListener('click', removeAvatar);

  const remember = document.getElementById('profileRemember');
  if (remember) remember.addEventListener('change', function() {
    auth.setRemember(remember.checked).then(function(val) {
      store.remember = !!val;
      showToast(val ? t('settings:profile.rememberOn') : t('settings:profile.rememberOff'));
    }).catch(function() {
      remember.checked = !remember.checked;
      showToast(t('settings:error.saveFailed'), true);
    });
  });

  const resetBtn = document.getElementById('btnResetData');
  if (resetBtn) resetBtn.addEventListener('click', openResetDataModal);

  loadStats();
}

function loadStats() {
  const box = document.getElementById('profileStats');
  if (!box) return;
  auth.getStats().then(function(s) {
    box.innerHTML = statsCards(s);
  }).catch(function() {
    box.innerHTML = '<span class="settings-block-hint">' + escapeHTML(t('settings:profile.statsLoadFailed')) + '</span>';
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
    html += '<div class="stat-card"><span class="stat-value">' + escapeHTML(format.formatNumber(it[1] || 0)) + '</span><span class="stat-label">' + escapeHTML(it[0]) + '</span></div>';
  });
  html += '<div class="stat-card"><span class="stat-value">' + escapeHTML(formatFileSize(s.storageBytes || 0)) + '</span><span class="stat-label">' + escapeHTML(t('settings:profile.stats.storage')) + '</span></div>';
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
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:account.localTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:account.localHint')) + '</p>';
  html += '<div id="accountsList" style="display:flex;flex-direction:column;gap:10px">';
  html += '<div class="settings-block-hint" id="accountsLoading">' + escapeHTML(t('settings:account.loading')) + '</div>';
  html += '</div>';
  html += '<div style="margin-top:16px">';
  html += '<button class="btn btn-primary btn-sm" id="btnAddAccount">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('settings:account.add')) + '</button>';
  html += '</div>';
  html += '</div>';
  return html;
}

function renderAccountRow(acc) {
  const name = acc.username || t('settings:account.fallbackName');
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));

  let html = '';
  html += '<div class="account-row" data-id="' + escapeHTML(String(acc.id)) + '" style="display:flex;align-items:center;gap:12px;padding:12px;border:1px solid ' + (isCurrent ? 'var(--accent)' : 'var(--border)') + ';border-radius:var(--radius);background:var(--surface-2)">';
  html += userAvatar(acc, { style: 'width:40px;height:40px;font-size:16px' });
  html += '<div style="flex:1;min-width:0">';
  html += '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">';
  html += '<span style="font-size:13.5px;font-weight:650">' + escapeHTML(name) + '</span>';
  if (isCurrent) html += '<span class="badge badge-accent">' + escapeHTML(t('settings:account.currentBadge')) + '</span>';
  html += '</div>';
  html += '<div style="font-size:12px;color:var(--text-secondary);margin-top:2px">' + escapeHTML(acc.created_at ? t('settings:profile.created', { date: formatDate(acc.created_at) || String(acc.created_at) }) : t('settings:profile.localAccount')) + '</div>';
  html += '</div>';
  html += '<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">';
  html += '<button class="btn btn-secondary btn-xs" data-action="edit">' + svgIcon('edit', 'sm') + ' ' + escapeHTML(t('settings:account.edit')) + '</button>';
  if (isCurrent) {
    html += '<button class="btn btn-secondary btn-xs" data-action="recovery">' + escapeHTML(t('settings:account.newCode')) + '</button>';
  } else {
    html += '<button class="btn btn-primary btn-xs" data-action="switch">' + escapeHTML(t('settings:account.switch')) + '</button>';
  }
  html += '<button class="btn btn-danger btn-xs" data-action="delete">' + escapeHTML(t('settings:account.delete')) + '</button>';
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
    container.innerHTML = '<div class="settings-block-hint">' +
      escapeHTML(t('settings:account.loadFailed', { error: getErrorMessage(err, t, t('settings:error.unknown')) })) + '</div>';
    return;
  }

  accountsCache = accounts || [];

  if (!accountsCache.length) {
    container.innerHTML = '<div class="settings-block-hint">' + escapeHTML(t('settings:account.notFound')) + '</div>';
    return;
  }

  let html = '';
  for (let i = 0; i < accountsCache.length; i++) html += renderAccountRow(accountsCache[i]);
  container.innerHTML = html;
}

function bindAccountEvents() {
  const addBtn = document.getElementById('btnAddAccount');
  if (addBtn) addBtn.addEventListener('click', function() {
    import('./login.js').then(function(m) { m.renderLoginScreen(); });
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
    else if (action === 'recovery') openRecoveryModal();
    else if (action === 'delete' && acc) openDeleteAccountModal(acc);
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

function themeCard(mode) {
  const active = store.themeMode === mode.id;
  let html = '';
  html += '<button type="button" class="theme-option' + (active ? ' active' : '') + '" data-theme="' + mode.id + '">';
  html += '<div class="theme-preview theme-preview-' + mode.id + '">';
  html += '<span class="tp-side"></span><span class="tp-body"><span class="tp-line"></span><span class="tp-line short"></span></span>';
  html += '</div>';
  html += '<div class="theme-option-meta">';
  html += '<span class="theme-option-name">' + svgIcon(mode.icon, 'sm') + ' ' + escapeHTML(labelFromMap(THEME_LABEL_KEYS, mode.id, mode.label || mode.id)) + '</span>';
  html += (active ? '<span class="theme-option-check">' + svgIcon('check', 'sm') + '</span>' : '');
  html += '</div></button>';
  return html;
}

function optChip(group, value, label, active, style) {
  return '<button type="button" class="opt-chip' + (active ? ' active' : '') + '" data-group="' + group + '" data-value="' + value + '"' +
    (style ? ' style="' + style + '"' : '') + '>' + escapeHTML(label) + '</button>';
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

  let html = '';

  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:appearance.themeTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:appearance.themeHint')) + '</p>';
  html += '<div class="theme-options">';
  html += themeCard({ id: 'light', icon: 'sun' });
  html += themeCard({ id: 'dark', icon: 'moon' });
  html += themeCard({ id: 'system', icon: 'monitor' });
  html += '</div></div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:appearance.accentTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:appearance.accentHint')) + '</p>';
  html += '<div class="accent-grid">';
  ACCENTS.forEach(function(a) {
    html += '<button type="button" class="accent-swatch' + (a.id === accent ? ' active' : '') + '" data-accent="' + a.id + '" title="' + escapeAttr(labelFromMap(ACCENT_LABEL_KEYS, a.id, a.label)) + '" style="background:' + a.light.accent + '"></button>';
  });
  const customColor = getCustomAccentColor();
  const isCustom = accent === 'custom' && !!customColor;
  const customInk = customColor ? customSwatchInk(customColor) : null;
  html += '<div class="accent-cell-custom">';
  html += '<button type="button" class="accent-swatch accent-swatch-custom' + (isCustom ? ' active' : '') +
    '" data-accent-custom="1" title="' + escapeAttr(t('settings:appearance.accent.customTitle')) + '"' +
    (customColor ? ' data-filled="1" data-ink="' + customInk + '" style="background:' + customColor + '"' : '') + '>' +
    svgIcon('pencil', 'sm') + '</button>';
  html += '<input type="color" class="accent-color-input" id="accentColorInput" value="' + (customColor || '#a45f2c') + '" tabindex="-1" aria-label="' + escapeAttr(t('settings:appearance.accent.customAria')) + '">';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:appearance.shapeTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:appearance.shapeHint')) + '</p>';
  html += '<div class="opt-field"><span class="opt-field-label">' + escapeHTML(t('settings:appearance.cornersLabel')) + '</span><div class="opt-grid">';
  CORNERS.forEach(function(c) { html += optChip('corners', c.id, labelFromMap(CORNER_LABEL_KEYS, c.id, c.label), corners === c.id); });
  html += '</div></div>';
  html += '<div class="opt-field"><span class="opt-field-label">' + escapeHTML(t('settings:appearance.densityLabel')) + '</span><div class="opt-grid">';
  DENSITIES.forEach(function(d) { html += optChip('density', d.id, labelFromMap(DENSITY_LABEL_KEYS, d.id, d.label), density === d.id); });
  html += '</div></div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:appearance.scaleTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:appearance.scaleHint')) + '</p>';
  html += '<div class="opt-field"><span class="opt-field-label">' + escapeHTML(t('settings:appearance.scaleLabel')) + '</span><div class="opt-grid">';
  SCALES.forEach(function(s) { html += optChip('scale', String(s), format.formatPercent(Number(s) / 100, { maximumFractionDigits: 0 }), scale === s); });
  html += '</div></div>';
  html += '<div class="opt-field"><span class="opt-field-label">' + escapeHTML(t('settings:appearance.fontLabel')) + '</span><div class="opt-grid">';
  FONTS.forEach(function(f) {
    html += optChip('font', f.id, labelFromMap(FONT_LABEL_KEYS, f.id, f.label), font === f.id, 'font-family:' + f.stack);
  });
  html += '</div></div>';
  html += '</div>';

  const visibleTabs = getVisibleProjectTabs();
  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-head">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:appearance.tabsTitle')) + '</div>';
  html += '<button type="button" class="btn btn-xs btn-tertiary" id="btnShowAllTabs">' + escapeHTML(t('settings:appearance.tabsShowAll')) + '</button>';
  html += '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:appearance.tabsHint')) + '</p>';
  html += '<div class="tab-visibility-grid" id="projectTabsGrid">';
  PROJECT_TABS.forEach(function(tab) {
    const on = visibleTabs.indexOf(tab.id) !== -1;
    html += '<button type="button" class="tab-visibility-item' + (on ? ' active' : '') +
      '" data-tab="' + tab.id + '" aria-pressed="' + on + '"' +
      ' title="' + escapeAttr(on ? t('settings:appearance.tabsHide') : t('settings:appearance.tabsShow')) + '">' +
      '<span class="tab-visibility-icon">' + svgIcon(tab.icon, 'sm') + '</span>' +
      '<span class="tab-visibility-name">' + escapeHTML(labelFromMap(PROJECT_TAB_LABEL_KEYS, tab.id, tab.label)) + '</span>' +
      '<span class="tab-visibility-check">' + svgIcon('check', 'sm') + '</span>' +
      '</button>';
  });
  html += '</div>';
  html += '</div>';

  return html;
}

/* ============================= Язык ============================= */

let languageBusy = false;

function languageNativeName(state, code) {
  const list = state && Array.isArray(state.available) ? state.available : [];
  const item = list.find(function(entry) { return entry.code === code; });
  return item ? (item.nativeName || item.code) : code;
}

function languageChip(mode, label, active) {
  return '<button type="button" class="opt-chip language-chip' + (active ? ' active' : '') +
    '" data-language-mode="' + escapeAttr(mode) + '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
    escapeHTML(label) + '</button>';
}

function renderLanguage() {
  const state = getLanguageState();
  const currentName = languageNativeName(state, state.locale);
  const available = Array.isArray(state.available) ? state.available : [];
  const title = t('system:language.title');

  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="opt-grid" id="languageModes" role="group" aria-label="' + escapeAttr(title) + '">';
  html += languageChip('system', t('system:language.mode.system'), state.mode === 'system');
  available.forEach(function(item) {
    html += languageChip(item.code, item.nativeName || item.code, state.mode === item.code);
  });
  html += '</div>';
  html += '<p class="settings-block-hint" id="languageCurrent" style="margin-top:12px">' +
    escapeHTML(t('system:language.current', { language: currentName })) + '</p>';
  html += '</div>';
  return html;
}

function setLanguageControlsBusy(busy) {
  const group = document.getElementById('languageModes');
  if (group) group.setAttribute('aria-busy', busy ? 'true' : 'false');
  document.querySelectorAll('[data-language-mode]').forEach(function(btn) {
    btn.disabled = !!busy;
  });
}

function paintLanguageControls() {
  const state = getLanguageState();
  document.querySelectorAll('[data-language-mode]').forEach(function(btn) {
    const active = btn.dataset.languageMode === state.mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const current = document.getElementById('languageCurrent');
  if (current) {
    current.textContent = t('system:language.current', {
      language: languageNativeName(state, state.locale)
    });
  }
}

async function changeLanguageMode(mode) {
  if (languageBusy || !mode) return;

  const state = getLanguageState();
  if (mode === state.mode) return;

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
  document.querySelectorAll('[data-language-mode]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      changeLanguageMode(btn.dataset.languageMode).catch(function(error) {
        console.error('language switch failed:', error);
      });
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

  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:hotkeys.title')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:hotkeys.hint')) + '</p>';

  HOTKEY_GROUPS.forEach(function(group) {
    const items = HOTKEY_ACTIONS.filter(function(action) { return action.group === group.id; });
    if (!items.length) return;
    html += '<div class="hotkeys-group">';
    html += '<div class="hotkeys-group-title">' + escapeHTML(group.label) + '</div>';
    items.forEach(function(action) {
      html += hotkeyRow(action, map[action.id]);
    });
    html += '</div>';
  });

  html += '<div class="hotkeys-footer">';
  html += '<button type="button" class="btn btn-secondary btn-sm" id="btnResetHotkeys">' + escapeHTML(t('settings:hotkeys.resetAll')) + '</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:hotkeys.systemTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:hotkeys.systemHint')) + '</p>';
  html += '<div class="hotkeys-group">';
  SYSTEM_SHORTCUTS.forEach(function(item) {
    html += '<div class="hotkey-row hotkey-row-system">';
    html += '<div class="hotkey-info">';
    html += '<span class="hotkey-label">' + escapeHTML(item.label) + '</span>';
    html += '<span class="hotkey-desc">' + escapeHTML(item.desc) + '</span>';
    html += '</div>';
    html += '<div class="hotkey-controls"><span class="hotkey-keys">' + renderCombo(item.combo) + '</span></div>';
    html += '</div>';
  });
  html += '</div></div>';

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
  let html = '';

  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:security.pinTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:security.pinHint')) + '</p>';
  if (store.hasPin) {
    html += '<div class="sec-status">' + svgIcon('check', 'sm') + ' ' + escapeHTML(t('settings:security.pinSet')) + '</div>';
    html += '<div class="sec-actions">';
    html += '<button class="btn btn-secondary btn-sm" id="btnChangePin">' + escapeHTML(t('settings:security.pinChange')) + '</button>';
    html += '<button class="btn btn-danger btn-sm" id="btnRemovePin">' + escapeHTML(t('settings:security.pinRemove')) + '</button>';
    html += '</div>';
  } else {
    html += '<div class="sec-status sec-status-off">' + svgIcon('lock', 'sm') + ' ' + escapeHTML(t('settings:security.pinNotSet')) + '</div>';
    html += '<div class="sec-actions"><button class="btn btn-primary btn-sm" id="btnSetPin">' + svgIcon('lock', 'sm') + ' ' + escapeHTML(t('settings:security.pinInstall')) + '</button></div>';
  }
  html += '</div>';

  html += '<div class="settings-block' + (store.hasPin ? '' : ' sec-disabled') + '" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:security.autoLockTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(store.hasPin
    ? t('settings:security.autoLockHint')
    : t('settings:security.autoLockNeedPin')) + '</p>';
  html += '<div class="opt-grid">';
  AUTO_LOCK_VALUES.forEach(function(value) {
    html += optChip('autolock', String(value), autoLockLabel(value), Number(store.autoLockMinutes) === value);
  });
  html += '</div></div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += switchRow('secProtect', escapeHTML(t('settings:security.protectLabel')), escapeHTML(t('settings:security.protectDesc')), !!store.protectDangerous);
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:security.recoveryTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:security.recoveryHint')) + '</p>';
  html += '<button class="btn btn-secondary btn-sm" id="btnNewRecovery">' + svgIcon('key', 'sm') + ' ' + escapeHTML(t('settings:security.recoveryNew')) + '</button>';
  html += '</div>';

  return html;
}

function rerenderSecurity() {
  const content = document.querySelector('.settings-content');
  if (content) content.innerHTML = renderSection('security');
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

  document.querySelectorAll('.opt-chip[data-group="autolock"]').forEach(function(chip) {
    chip.addEventListener('click', function() {
      const val = Number(chip.dataset.value);
      if (val === Number(store.autoLockMinutes)) return;
      auth.updateSecurity({ autoLockMinutes: val }).then(function(sec) {
        security.applySecurity(sec);
        security.resetIdleTimer();
        rerenderSecurity();
      }).catch(function() { showToast(t('settings:error.saveFailed'), true); });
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
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:data.dirTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:data.dirHint')) + '</p>';
  html += '<div id="dataDirPath" style="font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;font-size:12.5px;padding:10px 12px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);word-break:break-all;color:var(--text-secondary)">' + escapeHTML(t('settings:data.dirDetecting')) + '</div>';
  html += '<div style="margin-top:12px">';
  html += '<button class="btn btn-secondary btn-sm" id="btnOpenDataDir">' + svgIcon('folder-open', 'sm') + ' ' + escapeHTML(t('settings:data.openDir')) + '</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:data.backupTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:data.backupHint')) + '</p>';
  html += '<div style="display:flex;gap:10px;flex-wrap:wrap">';
  html += '<button class="btn btn-primary btn-sm" id="btnExportProjects">' + svgIcon('download', 'sm') + ' ' + escapeHTML(t('settings:data.export')) + '</button>';
  html += '<button class="btn btn-secondary btn-sm" id="btnImportProjects">' + svgIcon('upload', 'sm') + ' ' + escapeHTML(t('settings:data.import')) + '</button>';
  html += '</div>';
  html += '</div>';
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

function aboutLink(icon, title, desc, url) {
  return '<a class="about-link" href="' + escapeAttr(url) + '" target="_blank" rel="noopener noreferrer">' +
    '<span class="about-link-icon">' + svgIcon(icon) + '</span>' +
    '<span class="about-link-body">' +
      '<span class="about-link-title">' + escapeHTML(title) + svgIcon('external-link', 'sm') + '</span>' +
      '<span class="about-link-desc">' + escapeHTML(desc) + '</span>' +
    '</span>' +
  '</a>';
}

function aboutMetaRow(label, value) {
  return '<div class="about-meta-row">' +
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
  html += '<div class="about-hero">';
  html += '<div class="about-logo">' + aboutLogo() + '</div>';
  html += '<div class="about-hero-text">';
  html += '<div class="about-name">NeX Hub</div>';
  html += '<div class="about-tagline">' + escapeHTML(t('settings:about.tagline')) + '</div>';
  html += '<div class="about-version">' + escapeHTML(t('settings:about.version')) + ' <span id="aboutVersion">…</span></div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="about-links">';
  html += aboutLink('code', t('settings:about.sourceTitle'), t('settings:about.sourceDesc'), ABOUT_REPO);
  html += aboutLink('download', t('settings:about.releasesTitle'), t('settings:about.releasesDesc'), ABOUT_REPO + '/releases');
  html += aboutLink('message-square', t('settings:about.feedbackTitle'), t('settings:about.feedbackDesc'), ABOUT_REPO + '/issues');
  html += '</div>';

  html += '<div class="settings-block about-meta">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:about.infoTitle')) + '</div>';
  html += '<div class="about-meta-list">';
  html += aboutMetaRow(t('settings:about.developer'), 'vinmer-nex');
  html += aboutMetaRow(t('settings:about.license'), 'MIT');
  html += aboutMetaRow(t('settings:about.platform'), aboutPlatformLabel());
  html += '</div>';
  html += '</div>';

  html += '<div style="margin-top:22px">' + renderAboutUpdateBlock() + '</div>';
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
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:browser.linksTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:browser.linksHint')) + '</p>';
  html += '<div id="browserTargetBox"><span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span></div>';
  html += '</div>';

  return html;
}

async function loadBrowserSettings(force) {
  const box = document.getElementById('browserTargetBox');
  if (!box) return;

  if (force) {
    const btn = document.getElementById('btnRefreshBrowsers');
    if (btn) btn.disabled = true;
  } else if (!browserSettingsCache) {
    box.innerHTML = '<span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span>';
  }

  try {
    const data = await api.getBrowserSettings(!!force);
    browserSettingsCache = data;
    paintBrowserSettings(data);
  } catch (err) {
    const current = document.getElementById('browserTargetBox');
    if (!current) return;
    current.innerHTML = '<p class="settings-block-hint" style="color:var(--red)">' +
      escapeHTML(getErrorMessage(err, t, t('settings:browser.loadFailed'))) + '</p>';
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
    rows += '<div class="script-shell-item">';
    rows += '<span class="script-shell-name">' + escapeHTML(browser.label) + '</span>';
    rows += '<span class="script-shell-path" title="' + escapeAttr(browser.path || '') + '">' +
      escapeHTML(browser.path || '') + '</span>';
    rows += '</div>';
  });

  if (!list.length) {
    rows = '<div class="script-shell-item"><span class="script-shell-name">' + escapeHTML(t('settings:browser.emptyName')) + '</span>' +
      '<span class="script-shell-path">' + escapeHTML(t('settings:browser.emptyHint')) + '</span></div>';
  }

  box.innerHTML = '' +
    '<div class="form-group">' +
      '<label class="form-label" for="settingsBrowserTarget">' + escapeHTML(t('settings:browser.targetLabel')) + '</label>' +
      '<select class="form-select" id="settingsBrowserTarget">' + options + '</select>' +
      '<p class="form-hint">' + escapeHTML(t('settings:browser.targetHint')) + '</p>' +
    '</div>' +
    (data.missing ? '<p class="form-hint" style="color:var(--red)">' + escapeHTML(t('settings:browser.missing')) + '</p>' : '') +
    '<div class="script-shell-list">' + rows + '</div>' +
    '<div style="margin-top:12px">' +
      '<button class="btn btn-secondary btn-sm" id="btnRefreshBrowsers">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('settings:browser.refresh')) + '</button>' +
    '</div>';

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
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:desktop.title')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:desktop.hint')) + '</p>';
  html += switchRow('desktopTrayEnabled', escapeHTML(t('settings:desktop.tray')), escapeHTML(t('settings:desktop.trayDesc')), true);
  html += switchRow('desktopMinimizeToTray', escapeHTML(t('settings:desktop.minimize')), escapeHTML(t('settings:desktop.minimizeDesc')), false);
  html += switchRow('desktopQuickCapture', escapeHTML(t('settings:desktop.quickCapture')), escapeHTML(t('settings:desktop.quickCaptureDesc')), true);
  html += '<div class="form-group" style="margin:16px 0 0;max-width:300px">';
  html += '<label class="form-label" for="desktopShortcut">' + escapeHTML(t('settings:desktop.shortcutLabel')) + '</label>';
  html += '<select class="form-select" id="desktopShortcut">';
  DESKTOP_SHORTCUTS.forEach(function(item) {
    html += '<option value="' + escapeAttr(item.id) + '">' + escapeHTML(item.label) + '</option>';
  });
  html += '</select>';
  html += '<p class="form-hint" id="desktopShortcutHint">' + escapeHTML(t('common:loading')) + '</p>';
  html += '</div>';
  html += '</div>';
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
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:notifications.title')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:notifications.hint')) + '</p>';
  html += switchRow('notifEnabled', escapeHTML(t('settings:notifications.enabled')), escapeHTML(t('settings:notifications.enabledDesc')), true);
  html += switchRow('notifDesktop', escapeHTML(t('settings:notifications.desktop')), escapeHTML(t('settings:notifications.desktopDesc')), true);
  html += switchRow('notifScripts', escapeHTML(t('settings:notifications.scripts')), escapeHTML(t('settings:notifications.scriptsDesc')), true);
  html += switchRow('notifCapture', escapeHTML(t('settings:notifications.capture')), escapeHTML(t('settings:notifications.captureDesc')), true);
  html += switchRow('notifUpdates', escapeHTML(t('settings:notifications.updates')), escapeHTML(t('settings:notifications.updatesDesc')), true);
  html += switchRow('notifDeadlines', escapeHTML(t('settings:notifications.deadlines')), escapeHTML(t('settings:notifications.deadlinesDesc')), true);
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:notifications.historyTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:notifications.historyHint')) + '</p>';
  html += '<div id="notifHistoryBox" class="notif-settings-state"><span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span></div>';
  html += '<button class="btn btn-secondary btn-sm" id="btnClearNotifications" type="button" style="margin-top:12px">' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('settings:notifications.clear')) + '</button>';
  html += '</div>';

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
      const row = desktop.closest('.switch-row');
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
  if (!list.length) {
    box.innerHTML = '<span class="settings-block-hint">' + escapeHTML(t('settings:notifications.empty')) + '</span>';
    return;
  }
  box.innerHTML = '<div class="notif-settings-line">' +
    '<span class="settings-block-hint">' +
    escapeHTML(t('settings:notifications.historyCount', { total: list.length, unread: unread })) +
    '</span>' +
    '</div>';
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
      box.innerHTML = '<span class="settings-block-hint" style="color:var(--red)">' +
        escapeHTML(getErrorMessage(err, t, t('settings:notifications.loadFailed'))) + '</span>';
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
  const capture = document.getElementById('desktopQuickCapture');
  const select = document.getElementById('desktopShortcut');
  const hint = document.getElementById('desktopShortcutHint');

  if (tray) tray.checked = !!state.trayEnabled;
  if (minimize) minimize.checked = !!state.minimizeToTray;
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
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:integrations.apiTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:integrations.apiHint')) + '</p>';
  html += '<div id="apiStateBox" class="api-state"><span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span></div>';
  html += switchRow('apiEnabled', escapeHTML(t('settings:integrations.enable')), escapeHTML(t('settings:integrations.enableDesc')), false);
  html += '<div class="form-grid api-port-grid">';
  html += '<div class="form-group" style="margin:0">';
  html += '<label class="form-label" for="apiPort">' + escapeHTML(t('settings:integrations.portLabel')) + '</label>';
  html += '<input class="form-input" id="apiPort" type="number" min="1024" max="65535" step="1" inputmode="numeric">';
  html += '<p class="form-hint">' + escapeHTML(t('settings:integrations.portHint')) + '</p>';
  html += '</div>';
  html += '<div class="form-group" style="margin:0;display:flex;align-items:flex-start;padding-top:23px">';
  html += '<button class="btn btn-secondary" id="btnApplyApiPort" type="button">' + escapeHTML(t('settings:integrations.applyPort')) + '</button>';
  html += '</div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:integrations.connectionsTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:integrations.connectionsHint')) + '</p>';
  html += '<div id="apiPresenceBox" class="api-state api-presence"><span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span></div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:integrations.tokenTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:integrations.tokenHintBefore')) + ' <code>Authorization: Bearer …</code>' + escapeHTML(t('settings:integrations.tokenHintAfter')) + '</p>';
  html += '<div class="api-token-row">';
  html += '<input class="form-input api-token-input" id="apiToken" type="text" readonly spellcheck="false">';
  html += '<button class="btn btn-secondary btn-sm" id="btnCopyApiToken" type="button">' + svgIcon('copy', 'sm') + ' ' + escapeHTML(t('settings:integrations.copy')) + '</button>';
  html += '<button class="btn btn-secondary btn-sm" id="btnRegenerateApiToken" type="button">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('settings:integrations.newToken')) + '</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:integrations.mcpTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:integrations.mcpHint')) + '</p>';
  html += '<pre class="api-snippet" id="apiMcpSnippet">' + escapeHTML(t('common:loading')) + '</pre>';
  html += '<div class="api-snippet-actions">';
  html += '<button class="btn btn-secondary btn-sm" id="btnCopyMcpSnippet" type="button">' + svgIcon('copy', 'sm') + ' ' + escapeHTML(t('settings:integrations.copyConfig')) + '</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:integrations.restTitle')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:integrations.restHint')) + '</p>';
  html += '<pre class="api-snippet" id="apiRestSnippet">' + escapeHTML(t('common:loading')) + '</pre>';
  const restMethodList = ['/v1/projects', '/v1/projects/:id', '/v1/search?q=', '/v1/tasks', '/v1/notes', '/v1/scripts', '/v1/scripts/ports', '/v1/activity'];
  const restMethodsHtml = restMethodList.map(function(method) {
    return '<code>' + escapeHTML(method) + '</code>';
  }).join(', ');
  html += '<p class="settings-block-hint" style="margin-top:12px">' + escapeHTML(t('settings:integrations.restMethodsLead')) + ' ' + restMethodsHtml + '.</p>';
  html += '</div>';

  return html;
}

async function loadIntegrations() {
  const box = document.getElementById('apiStateBox');
  if (box) box.innerHTML = '<span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span>';

  try {
    const data = await api.getApiSettings();
    integrationState = data.api || data;
    paintIntegrations(integrationState);
    bindIntegrationEvents();
  } catch (err) {
    if (box) {
      box.innerHTML = '<p class="settings-block-hint" style="color:var(--red)">' +
        escapeHTML(getErrorMessage(err, t, t('settings:integrations.loadFailed'))) + '</p>';
    }
  }
}

function paintIntegrations(state) {
  const data = state || {};
  const box = document.getElementById('apiStateBox');
  const enabled = document.getElementById('apiEnabled');
  const port = document.getElementById('apiPort');
  const token = document.getElementById('apiToken');
  const mcp = document.getElementById('apiMcpSnippet');
  const rest = document.getElementById('apiRestSnippet');

  if (enabled) enabled.checked = !!data.enabled;
  if (port) {
    port.value = data.port || 45917;
    refreshApiPortGuard(port);
  }
  if (token) token.value = data.token || '';

  if (box) {
    const badge = data.running
      ? '<span class="badge badge-success">' + escapeHTML(t('settings:integrations.statusRunning')) + '</span>'
      : data.enabled
        ? '<span class="badge badge-warning">' + escapeHTML(t('settings:integrations.statusStopped')) + '</span>'
        : '<span class="badge badge-default">' + escapeHTML(t('settings:integrations.statusDisabled')) + '</span>';
    let html = '<div class="api-state-line">' + badge;
    if (data.running) {
      html += '<span class="api-state-url">' + escapeHTML(data.mcpUrl || '') + '</span>';
    } else {
      html += '<span class="api-state-url">' + escapeHTML((data.url || '') + '/mcp') + '</span>';
    }
    html += '</div>';
    if (data.error) {
      html += '<p class="api-state-error">' + escapeHTML(data.error) + '</p>';
    }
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
    box.innerHTML = '<span class="settings-block-hint">' + escapeHTML(t('settings:integrations.presenceEmpty')) + '</span>';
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
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">' + escapeHTML(t('settings:shell.title')) + '</div>';
  html += '<p class="settings-block-hint">' + escapeHTML(t('settings:shell.hint')) + '</p>';
  html += '<div id="scriptShellBox"><span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span></div>';
  html += '</div>';

  return html;
}

async function loadTerminalSettings(force) {
  const box = document.getElementById('scriptShellBox');
  if (!box) return;

  if (force) {
    const btn = document.getElementById('btnRefreshShells');
    if (btn) btn.disabled = true;
  } else if (!terminalSettingsCache) {
    box.innerHTML = '<span class="settings-block-hint">' + escapeHTML(t('common:loading')) + '</span>';
  }

  try {
    const data = await api.getTerminalSettings(!!force);
    terminalSettingsCache = data;
    paintTerminalSettings(data);
  } catch (err) {
    const current = document.getElementById('scriptShellBox');
    if (!current) return;
    current.innerHTML = '<p class="settings-block-hint" style="color:var(--red)">' + escapeHTML(getErrorMessage(err, t, t('settings:shell.loadFailed'))) + '</p>';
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
    rows += '<div class="script-shell-item' + (shell.available ? '' : ' missing') + '">';
    rows += '<span class="script-shell-name">' + escapeHTML(shell.label) +
      (shell.available ? '' : ' <span class="script-shell-badge">' + escapeHTML(t('settings:shell.notFoundBadge')) + '</span>') + '</span>';
    rows += '<span class="script-shell-path" title="' + escapeHTML(shell.path || '') + '">' +
      escapeHTML(shell.path || t('settings:shell.notFoundPath')) + '</span>';
    rows += '</div>';
  });

  box.innerHTML = '' +
    '<div class="form-group">' +
      '<label class="form-label" for="settingsScriptShell">' + escapeHTML(t('settings:shell.label')) + '</label>' +
      '<select class="form-select" id="settingsScriptShell">' + options + '</select>' +
      '<p class="form-hint">' + escapeHTML(t('settings:shell.selectHint')) + '</p>' +
    '</div>' +
    (data.missing ? '<p class="form-hint" style="color:var(--red)">' + escapeHTML(t('settings:shell.missing')) + '</p>' : '') +
    '<div class="script-shell-list">' + rows + '</div>' +
    '<div style="margin-top:12px">' +
      '<button class="btn btn-secondary btn-sm" id="btnRefreshShells">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('settings:shell.refresh')) + '</button>' +
    '</div>';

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

function bindSettingsEvents() {
  const navItems = document.querySelectorAll('.settings-nav-item');
  for (let i = 0; i < navItems.length; i++) {
    (function(item) {
      item.addEventListener('click', function() {
        const tab = item.dataset.tab;
        if (tab === store.currentSettingsTab) return;
        stopHotkeyRecording();
        store.currentSettingsTab = tab;

        document.querySelectorAll('.settings-nav-item').forEach(function(el) {
          el.classList.toggle('active', el.dataset.tab === tab);
        });

        const content = document.querySelector('.settings-content');
        if (content) content.innerHTML = renderSection(tab);

        bindSectionEvents(tab);
      });
    })(navItems[i]);
  }

  bindSectionEvents(store.currentSettingsTab || 'profile');
}

function bindSectionEvents(tab) {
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
  } else if (tab === 'language') {
    bindLanguageEvents();
  } else if (tab === 'hotkeys') {
    bindHotkeyEvents();
  } else if (tab === 'browser') {
    loadBrowserSettings(false);
  } else if (tab === 'integrations') {
    loadIntegrations();
  } else if (tab === 'scripts') {
    loadTerminalSettings(false);
  } else if (tab === 'data') {
    bindDataEvents();
    loadDataDir();
  } else if (tab === 'about') {
    loadVersion();
  }
}

function rerenderAppearance() {
  const content = document.querySelector('.settings-content');
  if (content) content.innerHTML = renderSection('appearance');
  bindAppearanceEvents();
}

function bindAppearanceEvents() {
  document.querySelectorAll('.theme-option').forEach(function(opt) {
    opt.addEventListener('click', function() {
      const mode = opt.dataset.theme;
      if (mode === store.themeMode) return;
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
  const accentColorInput = document.getElementById('accentColorInput');
  if (customSwatch && accentColorInput) {
    customSwatch.addEventListener('click', function() {
      accentColorInput.click();
    });
    accentColorInput.addEventListener('input', function() {
      const color = accentColorInput.value;
      setCustomAccent(color);
      customSwatch.style.background = color;
      customSwatch.dataset.filled = '1';
      customSwatch.dataset.ink = customSwatchInk(color) || 'light';
      customSwatch.classList.add('active');
      document.querySelectorAll('.accent-swatch[data-accent]').forEach(function(el) {
        el.classList.remove('active');
      });
    });
    accentColorInput.addEventListener('change', function() {
      setCustomAccent(accentColorInput.value);
      rerenderAppearance();
    });
  }

  document.querySelectorAll('.opt-chip').forEach(function(chip) {
    chip.addEventListener('click', function() {
      const group = chip.dataset.group;
      const value = chip.dataset.value;
      if (group === 'corners') { if (value === store.corners) return; setCorners(value); }
      else if (group === 'density') { if (value === store.density) return; setDensity(value); }
      else if (group === 'scale') { if (Number(value) === store.uiScale) return; setScale(Number(value)); }
      else if (group === 'font') { if (value === store.fontFamily) return; setFont(value); }
      rerenderAppearance();
    });
  });

  document.querySelectorAll('.tab-visibility-item').forEach(function(btn) {
    btn.addEventListener('click', function() {
      const isActive = btn.classList.contains('active');
      if (isActive) {
        const visible = PROJECT_TABS.filter(function(item) {
          const el = document.querySelector('.tab-visibility-item[data-tab="' + item.id + '"]');
          return el && el.classList.contains('active');
        });
        if (visible.length <= 1) {
          showToast(t('settings:appearance.tabsMinOne'), true);
          return;
        }
      }
      const nextActive = !isActive;
      btn.classList.toggle('active', nextActive);
      btn.setAttribute('aria-pressed', String(nextActive));
      btn.title = nextActive ? t('settings:appearance.tabsHide') : t('settings:appearance.tabsShow');

      const visible = PROJECT_TABS
        .filter(function(item) {
          const el = document.querySelector('.tab-visibility-item[data-tab="' + item.id + '"]');
          return el && el.classList.contains('active');
        })
        .map(function(item) { return item.id; });
      setVisibleProjectTabs(visible);
    });
  });

  const showAllTabs = document.getElementById('btnShowAllTabs');
  if (showAllTabs) {
    showAllTabs.addEventListener('click', function() {
      resetVisibleProjectTabs();
      rerenderAppearance();
    });
  }
}

export { SECTIONS };
