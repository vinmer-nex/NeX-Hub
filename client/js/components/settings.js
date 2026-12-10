import store from '../store.js';
import auth from '../auth.js';
import api from '../api.js';
import { svgIcon, escapeHTML, showToast, formatDate, formatRelativeTime, userAvatar } from '../utils/dom.js';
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

const SECTIONS = [
  { id: 'profile', label: 'Профиль', icon: 'user', desc: 'Личные данные и аватар' },
  { id: 'account', label: 'Аккаунт', icon: 'shield', desc: 'Аккаунты и пароль' },
  { id: 'security', label: 'Безопасность', icon: 'lock', desc: 'PIN, автоблокировка и защита' },
  { id: 'desktop', label: 'Трей и захват', icon: 'tray', desc: 'Значок в трее и быстрые заметки' },
  { id: 'notifications', label: 'Уведомления', icon: 'bell', desc: 'События приложения и рабочего стола' },
  { id: 'appearance', label: 'Оформление', icon: 'palette', desc: 'Тема и внешний вид' },
  { id: 'hotkeys', label: 'Горячие клавиши', icon: 'keyboard', desc: 'Сочетания клавиш для быстрых действий' },
  { id: 'browser', label: 'Браузер', icon: 'globe', desc: 'Ссылки и NeX Browser' },
  { id: 'integrations', label: 'MCP и API', icon: 'code', desc: 'Локальный API и интеграция с ИИ' },
  { id: 'scripts', label: 'Скрипты', icon: 'terminal', desc: 'Оболочка и запуск команд' },
  { id: 'data', label: 'Данные', icon: 'database', desc: 'Экспорт, импорт и хранилище' },
  { id: 'about', label: 'О нас', icon: 'info', desc: 'Версия, ссылки и обновления' }
];

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function renderSettings() {
  stopHotkeyRecording();
  const active = store.currentSettingsTab || 'profile';

  let html = '';
  html += '<div class="settings-page">';
  html += '<div class="settings-head">';
  html += '<h2 class="page-title">Настройки</h2>';
  html += '<p class="settings-sub">Управление аккаунтом и приложением</p>';
  html += '</div>';
  html += '<div class="settings-layout">';
  html += '<nav class="settings-nav">';
  for (let i = 0; i < SECTIONS.length; i++) {
    const s = SECTIONS[i];
    html += '<button class="settings-nav-item ' + (s.id === active ? 'active' : '') + '" data-tab="' + s.id + '">';
    html += svgIcon(s.icon) + '<span>' + s.label + '</span>';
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
  html += '<h3 class="settings-section-title">' + escapeHTML(section.label) + '</h3>';
  html += '<p class="settings-section-desc">' + escapeHTML(section.desc) + '</p>';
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
  const name = user.username || 'Пользователь';

  const meta = [];
  if (user.id != null) meta.push('ID: ' + String(user.id));
  if (user.created_at) meta.push('Создан: ' + (formatDate(user.created_at) || String(user.created_at)));

  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="avatar-editor">';
  html += '<button type="button" class="avatar-pick" id="avatarPick" title="Изменить аватар">';
  html += userAvatar(user, { style: 'width:72px;height:72px;font-size:28px' });
  html += '<span class="avatar-pick-overlay">' + svgIcon('camera', 'lg') + '</span>';
  html += '</button>';
  html += '<input type="file" id="avatarInput" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" style="display:none">';
  html += '<div class="avatar-editor-info">';
  html += '<div style="font-size:18px;font-weight:720;letter-spacing:-.02em">' + escapeHTML(name) + '</div>';
  html += '<div style="font-size:12.5px;color:var(--text-secondary);margin-top:3px">' + escapeHTML(meta.length ? meta.join(' · ') : 'Локальный аккаунт') + '</div>';
  html += '<div class="avatar-actions">';
  html += '<button class="btn btn-secondary btn-sm" id="btnUploadAvatar" type="button">' + svgIcon('upload', 'sm') + ' Загрузить фото</button>';
  if (user.avatar) {
    html += '<button class="btn btn-secondary btn-sm" id="btnRemoveAvatar" type="button">' + svgIcon('trash', 'sm') + ' Удалить</button>';
  }
  html += '</div>';
  html += '<p class="avatar-hint">PNG, JPG или WebP. Нажмите на аватар, чтобы заменить фото.</p>';
  html += '</div>';
  html += '</div>';
  html += '<div style="margin-top:18px">';
  html += '<button class="btn btn-secondary" id="btnSwitchAccount">' + svgIcon('log-out', 'sm') + ' Сменить аккаунт</button>';
  html += '</div>';
  html += '</div>';

  // Вход
  html += '<div class="settings-block" style="margin-top:22px">';
  html += switchRow('profileRemember', 'Запомнить меня', 'Не выходить из аккаунта при перезапуске приложения.', !!store.remember);
  html += '</div>';

  // Статистика
  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Статистика аккаунта</div>';
  html += '<p class="settings-block-hint">Данные, сохранённые в этом аккаунте.</p>';
  html += '<div class="stats-grid" id="profileStats"><span class="settings-block-hint">Загрузка…</span></div>';
  html += '</div>';

  // Опасная зона
  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label" style="color:var(--red)">Опасная зона</div>';
  html += '<p class="settings-block-hint">Безвозвратное удаление всех проектов, заметок и файлов аккаунта. Сам аккаунт сохранится.</p>';
  html += '<button class="btn btn-danger btn-sm" id="btnResetData">' + svgIcon('trash', 'sm') + ' Сбросить данные аккаунта</button>';
  html += '</div>';

  return html;
}

const AVATAR_MAX_SIDE = 512;
let avatarBusy = false;

function loadImageElement(url) {
  return new Promise(function(resolve, reject) {
    const img = new Image();
    img.onload = function() { resolve(img); };
    img.onerror = function() { reject(new Error('Не удалось открыть изображение')); };
    img.src = url;
  });
}

async function prepareAvatarFile(file) {
  if (!file || !file.type || file.type.indexOf('image/') !== 0) {
    throw new Error('Выберите файл изображения');
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error('Файл слишком большой (максимум 20 МБ)');
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(url);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error('Не удалось прочитать изображение');

    const scale = Math.min(1, AVATAR_MAX_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось обработать изображение');

    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise(function(resolve) {
      canvas.toBlob(resolve, 'image/webp', 0.9);
    });
    if (!blob) throw new Error('Не удалось обработать изображение');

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
    showToast('Аватар обновлён');
  } catch (err) {
    showToast(err.message || 'Не удалось обновить аватар', true);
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
    showToast('Аватар удалён');
  } catch (err) {
    showToast(err.message || 'Не удалось удалить аватар', true);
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
      showToast(val ? 'Вход будет запомнен' : 'Запоминание входа выключено');
    }).catch(function() {
      remember.checked = !remember.checked;
      showToast('Не удалось сохранить', true);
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
    box.innerHTML = '<span class="settings-block-hint">Не удалось загрузить статистику</span>';
  });
}

function statsCards(s) {
  if (!s) return '';
  const items = [
    ['Проектов', s.projects],
    ['В корзине', s.trash],
    ['Заметок', s.notes],
    ['Версий', s.versions],
    ['Задач', s.checklist],
    ['Вех', s.milestones],
    ['Комментариев', s.comments],
    ['Фото', s.photos],
    ['Файлов', s.files]
  ];
  let html = '';
  items.forEach(function(it) {
    html += '<div class="stat-card"><span class="stat-value">' + (it[1] || 0) + '</span><span class="stat-label">' + it[0] + '</span></div>';
  });
  html += '<div class="stat-card"><span class="stat-value">' + formatBytes(s.storageBytes || 0) + '</span><span class="stat-label">Занято</span></div>';
  return html;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' Б';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' МБ';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' ГБ';
}

function openResetDataModal() {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">Все проекты, заметки, версии и файлы будут удалены безвозвратно. Аккаунт сохранится.</p>' +
    '<div class="form-group"><span class="form-label">Пароль аккаунта</span>' +
    '<input class="form-input" type="password" id="resetDataPw" placeholder="Введите пароль"></div>';

  openModal('Сбросить данные аккаунта', body, async function(el) {
    const pw = el.querySelector('#resetDataPw').value;
    if (!pw) { showToast('Введите пароль', true); return false; }
    try {
      await auth.resetData(pw);
      const app = await import('../app.js');
      await app.loadProjects();
      await app.render();
      showToast('Данные аккаунта сброшены');
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось сбросить данные', true);
      return false;
    }
  }, { footer: modalFooter('Сбросить', 'btn-danger') });
}

/* ============================= Аккаунт ============================= */

let accountsCache = [];

function renderAccount() {
  accountsCache = [];
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">Локальные аккаунты</div>';
  html += '<p class="settings-block-hint">Аккаунты, сохранённые на этом компьютере. Текущий аккаунт выделен.</p>';
  html += '<div id="accountsList" style="display:flex;flex-direction:column;gap:10px">';
  html += '<div class="settings-block-hint" id="accountsLoading">Загрузка аккаунтов…</div>';
  html += '</div>';
  html += '<div style="margin-top:16px">';
  html += '<button class="btn btn-primary btn-sm" id="btnAddAccount">' + svgIcon('plus', 'sm') + ' Добавить аккаунт</button>';
  html += '</div>';
  html += '</div>';
  return html;
}

function renderAccountRow(acc) {
  const name = acc.username || 'Аккаунт';
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));

  let html = '';
  html += '<div class="account-row" data-id="' + escapeHTML(String(acc.id)) + '" style="display:flex;align-items:center;gap:12px;padding:12px;border:1px solid ' + (isCurrent ? 'var(--accent)' : 'var(--border)') + ';border-radius:var(--radius);background:var(--surface-2)">';
  html += userAvatar(acc, { style: 'width:40px;height:40px;font-size:16px' });
  html += '<div style="flex:1;min-width:0">';
  html += '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">';
  html += '<span style="font-size:13.5px;font-weight:650">' + escapeHTML(name) + '</span>';
  if (isCurrent) html += '<span class="badge badge-accent">Текущий</span>';
  html += '</div>';
  html += '<div style="font-size:12px;color:var(--text-secondary);margin-top:2px">' + escapeHTML(acc.created_at ? ('Создан: ' + (formatDate(acc.created_at) || String(acc.created_at))) : 'Локальный аккаунт') + '</div>';
  html += '</div>';
  html += '<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">';
  html += '<button class="btn btn-secondary btn-xs" data-action="edit">' + svgIcon('edit', 'sm') + ' Изменить</button>';
  if (isCurrent) {
    html += '<button class="btn btn-secondary btn-xs" data-action="recovery">Новый код</button>';
  } else {
    html += '<button class="btn btn-primary btn-xs" data-action="switch">Войти</button>';
  }
  html += '<button class="btn btn-danger btn-xs" data-action="delete">Удалить</button>';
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
    container.innerHTML = '<div class="settings-block-hint">Не удалось загрузить аккаунты: ' + escapeHTML(err.message || 'ошибка') + '</div>';
    return;
  }

  accountsCache = accounts || [];

  if (!accountsCache.length) {
    container.innerHTML = '<div class="settings-block-hint">Аккаунты не найдены.</div>';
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
  return '<button class="btn btn-secondary modal-close-x" type="button">Отмена</button>' +
    '<button class="btn ' + (saveClass || 'btn-primary') + '" id="modalSaveBtn" type="button">' + saveLabel + '</button>';
}

function openEditAccountModal(acc) {
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));
  const body = '' +
    '<div class="form-group"><span class="form-label">Имя аккаунта</span>' +
    '<input class="form-input" id="accEditName" maxlength="64" placeholder="Имя аккаунта" value="' + escapeAttr(acc.username || '') + '"></div>' +
    '<div class="form-group"><span class="form-label">Текущий пароль</span>' +
    '<input class="form-input" type="password" id="accEditPw" placeholder="Пароль этого аккаунта"></div>' +
    '<div class="form-group"><span class="form-label">Новый пароль</span>' +
    '<input class="form-input" type="password" id="accEditNewPw" placeholder="Оставьте пустым, чтобы не менять"></div>' +
    '<div class="form-group"><span class="form-label">Повторите новый пароль</span>' +
    '<input class="form-input" type="password" id="accEditNewPw2" placeholder="Повторите пароль"></div>' +
    '<p class="form-hint">Для сохранения изменений подтвердите текущий пароль аккаунта.</p>';

  openModal('Изменить аккаунт', body, async function(el) {
    const name = el.querySelector('#accEditName').value.trim();
    const cur = el.querySelector('#accEditPw').value;
    const np = el.querySelector('#accEditNewPw').value;
    const np2 = el.querySelector('#accEditNewPw2').value;

    if (!name) { showToast('Введите имя аккаунта', true); return false; }
    if (!cur) { showToast('Введите текущий пароль', true); return false; }
    if (np && np.length < 3) { showToast('Пароль минимум 3 символа', true); return false; }
    if (np !== np2) { showToast('Пароли не совпадают', true); return false; }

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
      showToast('Аккаунт обновлён' + (user && user.username ? ': ' + user.username : ''));
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось обновить аккаунт', true);
      return false;
    }
  }, { footer: modalFooter('Сохранить') });
}

function openRecoveryModal() {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">Старый код восстановления перестанет работать. Новый код покажется один раз.</p>' +
    '<div class="form-group"><span class="form-label">Пароль</span>' +
    '<input class="form-input" type="password" id="accRecPw" placeholder="Введите пароль"></div>';

  openModal('Новый код восстановления', body, async function(el) {
    const pw = el.querySelector('#accRecPw').value;
    if (!pw) { showToast('Введите пароль', true); return false; }
    try {
      const res = await auth.regenerateRecovery(pw);
      const code = res && res.recoveryCode ? res.recoveryCode : res;
      showToast('Новый код создан');
      showRecoveryCodeModal(code);
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось создать код', true);
      return false;
    }
  }, { footer: modalFooter('Создать') });
}

function showRecoveryCodeModal(code) {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">Сохраните код — он показывается только один раз и понадобится, если забудете пароль.</p>' +
    '<div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:20px;font-weight:600;letter-spacing:2px;text-align:center;padding:16px;background:var(--bg);border:1px dashed var(--border);border-radius:var(--radius-lg);word-break:break-all;user-select:all">' + escapeHTML(code || '') + '</div>';

  const footer = '' +
    '<button class="btn btn-secondary" id="copyRecovery" type="button">Скопировать</button>' +
    '<button class="btn btn-secondary" id="downloadRecovery" type="button">' + svgIcon('download', 'sm') + ' Скачать .txt</button>' +
    '<button class="btn btn-primary modal-close-x" type="button">Готово</button>';

  const overlay = openModal('Код восстановления', body, null, { footer });
  const copyBtn = overlay.querySelector('#copyRecovery');
  if (copyBtn) copyBtn.addEventListener('click', function() {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code || '').then(function() {
        showToast('Скопировано');
      }).catch(function() {
        showToast('Не удалось скопировать', true);
      });
    } else {
      showToast('Не удалось скопировать', true);
    }
  });

  const downloadBtn = overlay.querySelector('#downloadRecovery');
  if (downloadBtn) downloadBtn.addEventListener('click', function() {
    const name = (auth.user && auth.user.username) || 'nexhub';
    const text = 'NeX Hub — код восстановления\r\nАккаунт: ' + name + '\r\n\r\n' + (code || '') + '\r\n\r\nСохраните этот файл в надёжном месте.';
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'nexhub-recovery-' + name + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
    showToast('Файл сохранён');
  });
}

function openDeleteAccountModal(acc) {
  const name = acc.username || 'аккаунт';
  const isCurrent = !!(auth.user && Number(acc.id) === Number(auth.user.id));

  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">Удалить аккаунт «' + escapeHTML(name) + '»? Это действие необратимо.</p>' +
    '<div class="form-group"><span class="form-label">Пароль аккаунта</span>' +
    '<input class="form-input" type="password" id="accDelPw" placeholder="Введите пароль"></div>';

  openModal('Удалить аккаунт', body, async function(el) {
    const pw = el.querySelector('#accDelPw').value;
    if (!pw) { showToast('Введите пароль', true); return false; }
    try {
      if (isCurrent) {
        await auth.deleteAccount(pw);
      } else {
        await auth.deleteAccountById(acc.id, pw);
      }
      showToast('Аккаунт удалён');
      if (isCurrent) {
        const m = await import('./login.js');
        m.renderLoginScreen();
      } else {
        loadAccounts();
      }
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось удалить аккаунт', true);
      return false;
    }
  }, { footer: modalFooter('Удалить', 'btn-danger') });
}

function openSwitchAccountModal(acc) {
  const name = acc.username || 'аккаунт';
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">Войти как «' + escapeHTML(name) + '»</p>' +
    '<div class="form-group"><span class="form-label">Пароль</span>' +
    '<input class="form-input" type="password" id="accSwPw" placeholder="Введите пароль"></div>';

  openModal('Сменить аккаунт', body, async function(el) {
    const pw = el.querySelector('#accSwPw').value;
    if (!pw) { showToast('Введите пароль', true); return false; }
    try {
      await auth.login(acc.username, pw);
      const app = await import('../app.js');
      await app.loadProjects();
      await app.render();
      showToast('Вы вошли как ' + name);
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось войти', true);
      return false;
    }
  }, { footer: modalFooter('Войти') });
}

/* ============================= Оформление ============================= */

function themeCard(mode) {
  const active = store.themeMode === mode.id;
  let html = '';
  html += '<button type="button" class="theme-option' + (active ? ' active' : '') + '" data-theme="' + mode.id + '">';
  html += '<div class="theme-preview theme-preview-' + mode.id + '">';
  html += '<span class="tp-side"></span><span class="tp-body"><span class="tp-line"></span><span class="tp-line short"></span></span>';
  html += '</div>';
  html += '<div class="theme-option-meta">';
  html += '<span class="theme-option-name">' + svgIcon(mode.icon, 'sm') + ' ' + mode.label + '</span>';
  html += (active ? '<span class="theme-option-check">' + svgIcon('check', 'sm') + '</span>' : '');
  html += '</div></button>';
  return html;
}

function optChip(group, value, label, active, style) {
  return '<button type="button" class="opt-chip' + (active ? ' active' : '') + '" data-group="' + group + '" data-value="' + value + '"' +
    (style ? ' style="' + style + '"' : '') + '>' + label + '</button>';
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
  html += '<div class="settings-block-label">Тема оформления</div>';
  html += '<p class="settings-block-hint">Выберите, как выглядит интерфейс NeX Hub.</p>';
  html += '<div class="theme-options">';
  html += themeCard({ id: 'light', label: 'Светлая', icon: 'sun' });
  html += themeCard({ id: 'dark', label: 'Тёмная', icon: 'moon' });
  html += themeCard({ id: 'system', label: 'Системная', icon: 'monitor' });
  html += '</div></div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Акцентный цвет</div>';
  html += '<p class="settings-block-hint">Цвет кнопок, ссылок и активных элементов.</p>';
  html += '<div class="accent-grid">';
  ACCENTS.forEach(function(a) {
    html += '<button type="button" class="accent-swatch' + (a.id === accent ? ' active' : '') + '" data-accent="' + a.id + '" title="' + a.label + '" style="background:' + a.light.accent + '"></button>';
  });
  const customColor = getCustomAccentColor();
  const isCustom = accent === 'custom' && !!customColor;
  const customInk = customColor ? customSwatchInk(customColor) : null;
  html += '<div class="accent-cell-custom">';
  html += '<button type="button" class="accent-swatch accent-swatch-custom' + (isCustom ? ' active' : '') +
    '" data-accent-custom="1" title="Свой цвет"' +
    (customColor ? ' data-filled="1" data-ink="' + customInk + '" style="background:' + customColor + '"' : '') + '>' +
    svgIcon('pencil', 'sm') + '</button>';
  html += '<input type="color" class="accent-color-input" id="accentColorInput" value="' + (customColor || '#a45f2c') + '" tabindex="-1" aria-label="Свой акцентный цвет">';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Форма и плотность</div>';
  html += '<p class="settings-block-hint">Настройте скругления углов и компактность интерфейса.</p>';
  html += '<div class="opt-field"><span class="opt-field-label">Скругления</span><div class="opt-grid">';
  CORNERS.forEach(function(c) { html += optChip('corners', c.id, c.label, corners === c.id); });
  html += '</div></div>';
  html += '<div class="opt-field"><span class="opt-field-label">Плотность</span><div class="opt-grid">';
  DENSITIES.forEach(function(d) { html += optChip('density', d.id, d.label, density === d.id); });
  html += '</div></div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Масштаб и шрифт</div>';
  html += '<p class="settings-block-hint">Размер элементов интерфейса и гарнитура текста.</p>';
  html += '<div class="opt-field"><span class="opt-field-label">Масштаб</span><div class="opt-grid">';
  SCALES.forEach(function(s) { html += optChip('scale', String(s), s + '%', scale === s); });
  html += '</div></div>';
  html += '<div class="opt-field"><span class="opt-field-label">Шрифт</span><div class="opt-grid">';
  FONTS.forEach(function(f) {
    html += optChip('font', f.id, escapeHTML(f.label), font === f.id, 'font-family:' + f.stack);
  });
  html += '</div></div>';
  html += '</div>';

  const visibleTabs = getVisibleProjectTabs();
  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-head">';
  html += '<div class="settings-block-label">Вкладки проекта</div>';
  html += '<button type="button" class="btn btn-xs btn-tertiary" id="btnShowAllTabs">Показать все</button>';
  html += '</div>';
  html += '<p class="settings-block-hint">Нажмите на раздел, чтобы скрыть или показать его. Скрытые вкладки не отображаются во всех проектах, но данные сохраняются.</p>';
  html += '<div class="tab-visibility-grid" id="projectTabsGrid">';
  PROJECT_TABS.forEach(function(tab) {
    const on = visibleTabs.indexOf(tab.id) !== -1;
    html += '<button type="button" class="tab-visibility-item' + (on ? ' active' : '') +
      '" data-tab="' + tab.id + '" aria-pressed="' + on + '"' +
      ' title="' + (on ? 'Скрыть вкладку' : 'Показать вкладку') + '">' +
      '<span class="tab-visibility-icon">' + svgIcon(tab.icon, 'sm') + '</span>' +
      '<span class="tab-visibility-name">' + escapeHTML(tab.label) + '</span>' +
      '<span class="tab-visibility-check">' + svgIcon('check', 'sm') + '</span>' +
      '</button>';
  });
  html += '</div>';
  html += '</div>';

  return html;
}

/* ============================= Горячие клавиши ============================= */

let hotkeyRecorderCleanup = null;

function renderCombo(combo) {
  if (!combo) return '<span class="hotkey-empty">Не назначено</span>';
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
  html += '<button type="button" class="btn btn-xs btn-secondary hotkey-edit" data-action="' + action.id + '">' + (combo ? 'Изменить' : 'Назначить') + '</button>';
  if (changed) {
    html += '<button type="button" class="btn btn-xs btn-tertiary hotkey-reset" data-action="' + action.id + '" title="Вернуть сочетание по умолчанию">Сбросить</button>';
  }
  html += '</div></div>';
  return html;
}

function renderHotkeys() {
  const map = getShortcutMap();
  let html = '';

  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">Сочетания клавиш</div>';
  html += '<p class="settings-block-hint">Нажмите «Изменить» и введите новую комбинацию. Esc отменяет запись, Backspace отключает сочетание.</p>';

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
  html += '<button type="button" class="btn btn-secondary btn-sm" id="btnResetHotkeys">Сбросить все</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Системные сочетания</div>';
  html += '<p class="settings-block-hint">Эти клавиши зарезервированы приложением и не настраиваются.</p>';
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
  if (keysEl) keysEl.innerHTML = '<span class="hotkey-recording">Нажмите сочетание…</span>';
  if (editBtn) editBtn.textContent = 'Отмена';
  setHotkeysRecording(true);

  function finish(save, combo) {
    stopHotkeyRecording();
    if (save) {
      setShortcut(actionId, combo);
      showToast(combo ? 'Сочетание сохранено' : 'Сочетание отключено');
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
      showToast('Уже используется: ' + conflict.label, true);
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
      showToast('Сочетание сброшено');
      rerenderHotkeys();
    });
  });

  const resetAll = document.getElementById('btnResetHotkeys');
  if (resetAll) {
    resetAll.addEventListener('click', function() {
      stopHotkeyRecording();
      resetAllShortcuts();
      showToast('Все сочетания сброшены');
      rerenderHotkeys();
    });
  }

}

/* ============================= Безопасность ============================= */

const AUTO_LOCK_OPTIONS = [
  { value: 0, label: 'Никогда' },
  { value: 1, label: '1 мин' },
  { value: 5, label: '5 мин' },
  { value: 10, label: '10 мин' },
  { value: 15, label: '15 мин' },
  { value: 30, label: '30 мин' }
];

function renderSecurity() {
  let html = '';

  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">PIN-код</div>';
  html += '<p class="settings-block-hint">Блокировка приложения 4–8-значным PIN-кодом. Запрашивается при запуске и после бездействия.</p>';
  if (store.hasPin) {
    html += '<div class="sec-status">' + svgIcon('check', 'sm') + ' PIN установлен</div>';
    html += '<div class="sec-actions">';
    html += '<button class="btn btn-secondary btn-sm" id="btnChangePin">Сменить PIN</button>';
    html += '<button class="btn btn-danger btn-sm" id="btnRemovePin">Удалить PIN</button>';
    html += '</div>';
  } else {
    html += '<div class="sec-status sec-status-off">' + svgIcon('lock', 'sm') + ' PIN не установлен</div>';
    html += '<div class="sec-actions"><button class="btn btn-primary btn-sm" id="btnSetPin">' + svgIcon('lock', 'sm') + ' Установить PIN</button></div>';
  }
  html += '</div>';

  html += '<div class="settings-block' + (store.hasPin ? '' : ' sec-disabled') + '" style="margin-top:22px">';
  html += '<div class="settings-block-label">Автоблокировка по бездействию</div>';
  html += '<p class="settings-block-hint">' + (store.hasPin
    ? 'Через сколько блокировать приложение без действий.'
    : 'Сначала установите PIN-код, чтобы включить автоблокировку.') + '</p>';
  html += '<div class="opt-grid">';
  AUTO_LOCK_OPTIONS.forEach(function(o) {
    html += optChip('autolock', String(o.value), o.label, Number(store.autoLockMinutes) === o.value);
  });
  html += '</div></div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += switchRow('secProtect', 'Требовать пароль для опасных действий', 'Подтверждать паролем удаление проектов и экспорт данных.', !!store.protectDangerous);
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Код восстановления</div>';
  html += '<p class="settings-block-hint">Понадобится, если вы забудете пароль. Создайте новый код и сохраните его в файл.</p>';
  html += '<button class="btn btn-secondary btn-sm" id="btnNewRecovery">' + svgIcon('key', 'sm') + ' Создать новый код</button>';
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
      }).catch(function() { showToast('Не удалось сохранить', true); });
    });
  });

  const protect = document.getElementById('secProtect');
  if (protect) protect.addEventListener('change', function() {
    auth.updateSecurity({ protectDangerous: protect.checked }).then(function(sec) {
      security.applySecurity(sec);
      showToast(sec.protectDangerous ? 'Защита опасных действий включена' : 'Защита опасных действий выключена');
    }).catch(function() {
      protect.checked = !protect.checked;
      showToast('Не удалось сохранить', true);
    });
  });
}

function openPinModal(isChange) {
  const body = '' +
    '<div class="form-group"><span class="form-label">' + (isChange ? 'Текущий пароль' : 'Пароль аккаунта') + '</span>' +
    '<input class="form-input" type="password" id="pinPw" placeholder="Введите пароль"></div>' +
    '<div class="form-group"><span class="form-label">Новый PIN</span>' +
    '<input class="form-input" type="password" inputmode="numeric" maxlength="8" id="pinNew" placeholder="4–8 цифр"></div>' +
    '<div class="form-group"><span class="form-label">Повторите PIN</span>' +
    '<input class="form-input" type="password" inputmode="numeric" maxlength="8" id="pinNew2" placeholder="Повторите PIN"></div>';

  openModal(isChange ? 'Сменить PIN-код' : 'Установить PIN-код', body, async function(el) {
    const pw = el.querySelector('#pinPw').value;
    const pin = el.querySelector('#pinNew').value.trim();
    const pin2 = el.querySelector('#pinNew2').value.trim();
    if (!pw) { showToast('Введите пароль', true); return false; }
    if (!/^\d{4,8}$/.test(pin)) { showToast('PIN должен содержать 4–8 цифр', true); return false; }
    if (pin !== pin2) { showToast('PIN-коды не совпадают', true); return false; }
    try {
      const sec = await auth.setPin(pw, pin);
      security.applySecurity(sec);
      showToast('PIN установлен');
      rerenderSecurity();
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось установить PIN', true);
      return false;
    }
  }, { footer: modalFooter('Сохранить') });
}

function openRemovePinModal() {
  const body = '' +
    '<p class="settings-block-hint" style="margin-bottom:14px">Блокировка по PIN будет отключена.</p>' +
    '<div class="form-group"><span class="form-label">Пароль аккаунта</span>' +
    '<input class="form-input" type="password" id="pinPw" placeholder="Введите пароль"></div>';

  openModal('Удалить PIN-код', body, async function(el) {
    const pw = el.querySelector('#pinPw').value;
    if (!pw) { showToast('Введите пароль', true); return false; }
    try {
      const sec = await auth.removePin(pw);
      security.applySecurity(sec);
      security.resetIdleTimer();
      showToast('PIN удалён');
      rerenderSecurity();
      return true;
    } catch (err) {
      showToast(err.message || 'Не удалось удалить PIN', true);
      return false;
    }
  }, { footer: modalFooter('Удалить', 'btn-danger') });
}

/* ============================= Данные ============================= */

function renderData() {
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">Папка с данными</div>';
  html += '<p class="settings-block-hint">Здесь хранятся проекты, файлы и база данных NeX Hub на этом компьютере.</p>';
  html += '<div id="dataDirPath" style="font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;font-size:12.5px;padding:10px 12px;background:var(--surface-2);border:1px solid var(--border);border-radius:var(--radius);word-break:break-all;color:var(--text-secondary)">Определение пути…</div>';
  html += '<div style="margin-top:12px">';
  html += '<button class="btn btn-secondary btn-sm" id="btnOpenDataDir">' + svgIcon('folder-open', 'sm') + ' Открыть папку</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Резервная копия</div>';
  html += '<p class="settings-block-hint">Данные хранятся локально. Резервная копия — это экспортированный файл. Импорт добавляет проекты из такого файла.</p>';
  html += '<div style="display:flex;gap:10px;flex-wrap:wrap">';
  html += '<button class="btn btn-primary btn-sm" id="btnExportProjects">' + svgIcon('download', 'sm') + ' Экспорт проектов в файл</button>';
  html += '<button class="btn btn-secondary btn-sm" id="btnImportProjects">' + svgIcon('upload', 'sm') + ' Импорт проектов из файла</button>';
  html += '</div>';
  html += '</div>';
  return html;
}

async function loadDataDir() {
  const el = document.getElementById('dataDirPath');
  if (!el) return;
  if (!window.nexhub || !window.nexhub.getDataDir) {
    el.textContent = 'Недоступно вне приложения';
    return;
  }
  try {
    const dir = await window.nexhub.getDataDir();
    el.textContent = dir || '—';
  } catch (err) {
    el.textContent = 'Не удалось определить путь';
  }
}

function bindDataEvents() {
  const openBtn = document.getElementById('btnOpenDataDir');
  if (openBtn) openBtn.addEventListener('click', function() {
    if (window.nexhub && window.nexhub.openDataDir) {
      Promise.resolve(window.nexhub.openDataDir()).catch(function() {
        showToast('Не удалось открыть папку', true);
      });
    } else {
      showToast('Недоступно вне приложения', true);
    }
  });

  const exportBtn = document.getElementById('btnExportProjects');
  if (exportBtn) exportBtn.addEventListener('click', function() {
    import('../utils/data-io.js')
      .then(function(m) { return m.saveProjectsToFile(); })
      .catch(function(err) { showToast('Ошибка экспорта: ' + (err.message || err), true); });
  });

  const importBtn = document.getElementById('btnImportProjects');
  if (importBtn) importBtn.addEventListener('click', function() {
    import('../utils/data-io.js')
      .then(function(m) { return m.importProjectsFromFile(); })
      .catch(function(err) { showToast('Ошибка импорта: ' + (err.message || err), true); });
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
  return platform + ' · ' + (isDesktop ? 'приложение' : 'браузер');
}

function renderAbout() {
  let html = '';
  html += '<div class="about-hero">';
  html += '<div class="about-logo">' + aboutLogo() + '</div>';
  html += '<div class="about-hero-text">';
  html += '<div class="about-name">NeX Hub</div>';
  html += '<div class="about-tagline">Локальный оффлайн-менеджер проектов</div>';
  html += '<div class="about-version">Версия <span id="aboutVersion">…</span></div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="about-links">';
  html += aboutLink('code', 'Исходный код', 'Репозиторий на GitHub — vinmer-nex/NeX-Hub', ABOUT_REPO);
  html += aboutLink('download', 'Релизы', 'Установщик и portable-версия', ABOUT_REPO + '/releases');
  html += aboutLink('message-square', 'Обратная связь', 'Сообщить о проблеме или предложить идею', ABOUT_REPO + '/issues');
  html += '</div>';

  html += '<div class="settings-block about-meta">';
  html += '<div class="settings-block-label">Информация</div>';
  html += '<div class="about-meta-list">';
  html += aboutMetaRow('Разработчик', 'vinmer-nex');
  html += aboutMetaRow('Лицензия', 'ISC');
  html += aboutMetaRow('Платформа', aboutPlatformLabel());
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
  html += '<div class="settings-block-label">Куда открывать ссылки</div>';
  html += '<p class="settings-block-hint">Ссылки из вывода скриптов, заметок и других разделов приложения будут открываться в выбранном месте.</p>';
  html += '<div id="browserTargetBox"><span class="settings-block-hint">Загрузка…</span></div>';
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
    box.innerHTML = '<span class="settings-block-hint">Загрузка…</span>';
  }

  try {
    const data = await api.getBrowserSettings(!!force);
    browserSettingsCache = data;
    paintBrowserSettings(data);
  } catch (err) {
    const current = document.getElementById('browserTargetBox');
    if (!current) return;
    current.innerHTML = '<p class="settings-block-hint" style="color:var(--red)">' +
      escapeHTML(err.message || 'Не удалось загрузить настройки браузера') + '</p>';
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
  options += '<option value="system"' + (current === 'system' ? ' selected' : '') + '>Системный браузер по умолчанию</option>';
  list.forEach(function(browser) {
    options += '<option value="' + escapeAttr(browser.id) + '"' +
      (current === browser.id ? ' selected' : '') + '>' +
      escapeHTML(browser.label) + '</option>';
  });

  if (current !== 'internal' && current !== 'system' && installedIds.indexOf(current) === -1) {
    options += '<option value="' + escapeAttr(current) + '" selected disabled>' +
      escapeHTML(current) + ' — не найден</option>';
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
    rows = '<div class="script-shell-item"><span class="script-shell-name">Браузеры не найдены</span>' +
      '<span class="script-shell-path">Будет доступен только NeX Browser</span></div>';
  }

  box.innerHTML = '' +
    '<div class="form-group">' +
      '<label class="form-label" for="settingsBrowserTarget">Открывать ссылки в</label>' +
      '<select class="form-select" id="settingsBrowserTarget">' + options + '</select>' +
      '<p class="form-hint">Изменение сохраняется сразу. «NeX Browser» открывает ссылки в отдельном окне приложения.</p>' +
    '</div>' +
    (data.missing ? '<p class="form-hint" style="color:var(--red)">Выбранный браузер не найден на компьютере. Выберите другой вариант.</p>' : '') +
    '<div class="script-shell-list">' + rows + '</div>' +
    '<div style="margin-top:12px">' +
      '<button class="btn btn-secondary btn-sm" id="btnRefreshBrowsers">' + svgIcon('refresh', 'sm') + ' Обновить список</button>' +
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
        showToast('Настройка браузера сохранена');
      } catch (err) {
        select.disabled = false;
        select.value = current;
        showToast(err.message || 'Не удалось сохранить настройку', true);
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
  html += '<div class="settings-block-label">Трей и быстрый захват</div>';
  html += '<p class="settings-block-hint">Быстрый захват — небольшое окно для заметки или задачи без переключения на основное окно. Работает даже когда NeX Hub свёрнут в трей.</p>';
  html += switchRow('desktopTrayEnabled', 'Значок в трее', 'Показывать NeX Hub в системном трее и держать быстрый захват доступным.', true);
  html += switchRow('desktopMinimizeToTray', 'Сворачивать в трей при закрытии', 'Кнопка закрытия будет прятать окно, а не завершать приложение.', false);
  html += switchRow('desktopQuickCapture', 'Глобальное сочетание', 'Открывать быстрый захват из любого приложения.', true);
  html += '<div class="form-group" style="margin:16px 0 0;max-width:300px">';
  html += '<label class="form-label" for="desktopShortcut">Сочетание быстрого захвата</label>';
  html += '<select class="form-select" id="desktopShortcut">';
  DESKTOP_SHORTCUTS.forEach(function(item) {
    html += '<option value="' + escapeAttr(item.id) + '">' + escapeHTML(item.label) + '</option>';
  });
  html += '</select>';
  html += '<p class="form-hint" id="desktopShortcutHint">Загрузка…</p>';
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
  html += '<div class="settings-block-label">Уведомления</div>';
  html += '<p class="settings-block-hint">События NeX Hub появляются в колокольчике в боковом меню, а системные уведомления показываются поверх других окон.</p>';
  html += switchRow('notifEnabled', 'Включить уведомления', 'Центр уведомлений и история событий.', true);
  html += switchRow('notifDesktop', 'Уведомления на рабочем столе', 'Показывать системные уведомления Windows, когда окно свёрнуто.', true);
  html += switchRow('notifScripts', 'Завершение скриптов', 'Сообщать об успешном завершении и ошибках запущенных скриптов.', true);
  html += switchRow('notifCapture', 'Быстрый захват', 'Подтверждать сохранённые заметки и задачи.', true);
  html += switchRow('notifUpdates', 'Обновления приложения', 'Сообщать о новых версиях NeX Hub.', true);
  html += switchRow('notifDeadlines', 'Дедлайны проектов', 'Напоминать о сроках проектов накануне и в день дедлайна.', true);
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">История</div>';
  html += '<p class="settings-block-hint">Последние события хранятся локально. Очистка не влияет на проекты и задачи.</p>';
  html += '<div id="notifHistoryBox" class="notif-settings-state"><span class="settings-block-hint">Загрузка…</span></div>';
  html += '<button class="btn btn-secondary btn-sm" id="btnClearNotifications" type="button" style="margin-top:12px">' + svgIcon('trash', 'sm') + ' Очистить историю</button>';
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
      if (row) row.title = 'Системные уведомления недоступны в этой системе';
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
    box.innerHTML = '<span class="settings-block-hint">Уведомлений пока нет.</span>';
    return;
  }
  box.innerHTML = '<div class="notif-settings-line">' +
    '<span class="notif-settings-count">' + list.length + '</span>' +
    '<span class="settings-block-hint">' + (list.length === 1 ? 'уведомление' : (list.length < 5 ? 'уведомления' : 'уведомлений')) +
    ' · ' + unread + ' непрочитанных</span>' +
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
        escapeHTML(err.message || 'Не удалось загрузить настройки уведомлений') + '</span>';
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
        showToast(err.message || 'Не удалось сохранить настройку', true);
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
      if (!window.confirm('Очистить историю уведомлений?')) return;
      clearBtn.disabled = true;
      try {
        await clearNotificationHistory();
        paintNotificationHistory([]);
        showToast('История уведомлений очищена');
      } catch (err) {
        showToast(err.message || 'Не удалось очистить историю', true);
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
      hint.textContent = err.message || 'Не удалось загрузить настройки';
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
      hint.textContent = 'Сочетание отключено — быстрый захват можно открыть из меню трея.';
      hint.style.color = '';
    } else if (state.shortcutRegistered) {
      hint.textContent = 'Сочетание активно и работает поверх других окон.';
      hint.style.color = '';
    } else {
      hint.textContent = 'Сочетание пока не зарегистрировано.';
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
    showToast(err.message || 'Не удалось сохранить настройку', true);
    if (desktopStateCache) paintDesktopSettings(desktopStateCache);
  }
}

/* ============================= MCP и API ============================= */

let integrationState = null;

function renderIntegrations() {
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">Локальный API и MCP</div>';
  html += '<p class="settings-block-hint">Сервер слушает только 127.0.0.1 и требует токен. Через него ИИ-клиенты и другие программы могут читать проекты, создавать заметки и задачи, запускать скрипты.</p>';
  html += '<div id="apiStateBox" class="api-state"><span class="settings-block-hint">Загрузка…</span></div>';
  html += switchRow('apiEnabled', 'Включить локальный API', 'Порт открывается только на этом компьютере. Снаружи доступ закрыт.', false);
  html += '<div class="form-grid api-port-grid">';
  html += '<div class="form-group" style="margin:0">';
  html += '<label class="form-label" for="apiPort">Порт</label>';
  html += '<input class="form-input" id="apiPort" type="number" min="1024" max="65535" step="1" inputmode="numeric">';
  html += '<p class="form-hint">По умолчанию 45917. После смены порта сервер перезапустится.</p>';
  html += '</div>';
  html += '<div class="form-group" style="margin:0;display:flex;align-items:flex-start;padding-top:23px">';
  html += '<button class="btn btn-secondary" id="btnApplyApiPort" type="button">Применить порт</button>';
  html += '</div>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Подключения</div>';
  html += '<p class="settings-block-hint">Кто и когда обращался к MCP или REST API. HTTP не сообщает об отключении, поэтому здесь видна последняя активность.</p>';
  html += '<div id="apiPresenceBox" class="api-state api-presence"><span class="settings-block-hint">Загрузка…</span></div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Токен доступа</div>';
  html += '<p class="settings-block-hint">Передавайте его в заголовке <code>Authorization: Bearer …</code>. Если токен попал не туда — создайте новый, старый перестанет работать.</p>';
  html += '<div class="api-token-row">';
  html += '<input class="form-input api-token-input" id="apiToken" type="text" readonly spellcheck="false">';
  html += '<button class="btn btn-secondary btn-sm" id="btnCopyApiToken" type="button">' + svgIcon('copy', 'sm') + ' Копировать</button>';
  html += '<button class="btn btn-secondary btn-sm" id="btnRegenerateApiToken" type="button">' + svgIcon('refresh', 'sm') + ' Новый токен</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">Подключение MCP</div>';
  html += '<p class="settings-block-hint">Добавьте этот фрагмент в конфигурацию MCP-клиента с поддержкой HTTP (Cursor, MCP Inspector, mcp-remote и другие).</p>';
  html += '<pre class="api-snippet" id="apiMcpSnippet">Загрузка…</pre>';
  html += '<div class="api-snippet-actions">';
  html += '<button class="btn btn-secondary btn-sm" id="btnCopyMcpSnippet" type="button">' + svgIcon('copy', 'sm') + ' Копировать конфигурацию</button>';
  html += '</div>';
  html += '</div>';

  html += '<div class="settings-block" style="margin-top:22px">';
  html += '<div class="settings-block-label">REST API</div>';
  html += '<p class="settings-block-hint">Те же данные доступны обычными HTTP-запросами. Например, список проектов:</p>';
  html += '<pre class="api-snippet" id="apiRestSnippet">Загрузка…</pre>';
  html += '<p class="settings-block-hint" style="margin-top:12px">Методы: <code>/v1/projects</code>, <code>/v1/projects/:id</code>, <code>/v1/search?q=</code>, <code>/v1/tasks</code>, <code>/v1/notes</code>, <code>/v1/scripts</code>, <code>/v1/scripts/ports</code>, <code>/v1/activity</code>.</p>';
  html += '</div>';

  return html;
}

async function loadIntegrations() {
  const box = document.getElementById('apiStateBox');
  if (box) box.innerHTML = '<span class="settings-block-hint">Загрузка…</span>';

  try {
    const data = await api.getApiSettings();
    integrationState = data.api || data;
    paintIntegrations(integrationState);
    bindIntegrationEvents();
  } catch (err) {
    if (box) {
      box.innerHTML = '<p class="settings-block-hint" style="color:var(--red)">' +
        escapeHTML(err.message || 'Не удалось загрузить настройки API') + '</p>';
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
  if (port) port.value = data.port || 45917;
  if (token) token.value = data.token || '';

  if (box) {
    const badge = data.running
      ? '<span class="badge badge-success">работает</span>'
      : data.enabled
        ? '<span class="badge badge-warning">не запущен</span>'
        : '<span class="badge badge-default">выключен</span>';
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
    box.innerHTML = '<span class="settings-block-hint">Пока никто не обращался. Индикатор появится в сайдбаре, когда MCP-клиент или программа подключится к API.</span>';
    return;
  }

  const clients = Array.isArray(data.clients) ? data.clients : [];
  let html = '<div class="api-presence-head">';
  html += '<span class="api-presence-dot' + (data.active ? ' is-active' : '') + '"></span>';
  html += '<span class="api-presence-title">' + (data.active ? 'Активность прямо сейчас' : 'Недавняя активность') + '</span>';
  html += '<span class="api-presence-time">' + escapeHTML(formatRelativeTime(data.lastActivityAt)) + '</span>';
  html += '</div>';

  if (clients.length) {
    html += '<div class="api-presence-clients">';
    clients.forEach(function(client) {
      const label = [client.name, client.version].filter(Boolean).join(' ') || 'MCP-клиент';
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
  html += '<div class="api-presence-meta">MCP-запросов: ' + mcpRequests + ' · REST-запросов: ' + restRequests + '</div>';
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
        showToast(integrationState.error || (integrationState.running ? 'API запущен' : 'API выключен'), !!integrationState.error);
      } catch (err) {
        enabled.checked = !enabled.checked;
        showToast(err.message || 'Не удалось изменить настройку', true);
      } finally {
        enabled.disabled = false;
      }
    });
  }

  if (portButton && portInput) {
    portButton.addEventListener('click', async function() {
      const value = parseInt(portInput.value, 10);
      if (!value || value < 1024 || value > 65535) {
        showToast('Порт должен быть от 1024 до 65535', true);
        return;
      }
      portButton.disabled = true;
      try {
        const data = await api.updateApiSettings({ port: value });
        integrationState = data.api || data;
        paintIntegrations(integrationState);
        showToast(integrationState.error || 'Порт сохранён', !!integrationState.error);
      } catch (err) {
        showToast(err.message || 'Не удалось сохранить порт', true);
      } finally {
        portButton.disabled = false;
      }
    });
  }

  if (copyToken) {
    copyToken.addEventListener('click', function() {
      const token = integrationState && integrationState.token ? integrationState.token : '';
      copyText(token, 'Токен скопирован');
    });
  }

  if (regenerate) {
    regenerate.addEventListener('click', async function() {
      if (!window.confirm('Создать новый токен? Старый токен перестанет работать.')) return;
      regenerate.disabled = true;
      try {
        const data = await api.regenerateApiToken();
        integrationState = data.api || data;
        paintIntegrations(integrationState);
        showToast('Новый токен создан');
      } catch (err) {
        showToast(err.message || 'Не удалось создать токен', true);
      } finally {
        regenerate.disabled = false;
      }
    });
  }

  if (copyMcp) {
    copyMcp.addEventListener('click', function() {
      const text = document.getElementById('apiMcpSnippet');
      copyText(text ? text.textContent : '', 'Конфигурация скопирована');
    });
  }
}

function copyText(text, successMessage) {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      showToast(successMessage || 'Скопировано');
    }).catch(function() {
      showToast('Не удалось скопировать', true);
    });
  } else {
    showToast('Не удалось скопировать', true);
  }
}

/* ============================= Заглушка ============================= */

let terminalSettingsCache = null;

function renderScriptsSettings() {
  let html = '';
  html += '<div class="settings-block">';
  html += '<div class="settings-block-label">Оболочка по умолчанию</div>';
  html += '<p class="settings-block-hint">Используется для скриптов, у которых не выбрана собственная оболочка. «Авто» означает cmd на Windows и sh на Unix.</p>';
  html += '<div id="scriptShellBox"><span class="settings-block-hint">Загрузка…</span></div>';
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
    box.innerHTML = '<span class="settings-block-hint">Загрузка…</span>';
  }

  try {
    const data = await api.getTerminalSettings(!!force);
    terminalSettingsCache = data;
    paintTerminalSettings(data);
  } catch (err) {
    const current = document.getElementById('scriptShellBox');
    if (!current) return;
    current.innerHTML = '<p class="settings-block-hint" style="color:var(--red)">' + escapeHTML(err.message || 'Не удалось загрузить настройки оболочки') + '</p>';
  }
}

function paintTerminalSettings(data) {
  const box = document.getElementById('scriptShellBox');
  if (!box) return;

  const shells = Array.isArray(data.shells) ? data.shells : [];
  const current = data.shell || 'auto';
  const defaultShell = shells.find(function(s) { return s.default; });
  const autoLabel = 'Авто' + (defaultShell ? ' (' + defaultShell.label + ')' : '');

  let options = '<option value="auto"' + (current === 'auto' ? ' selected' : '') + '>' + escapeHTML(autoLabel) + '</option>';
  shells.forEach(function(shell) {
    const disabled = !shell.available && shell.id !== current;
    options += '<option value="' + escapeHTML(shell.id) + '"' +
      (current === shell.id ? ' selected' : '') +
      (disabled ? ' disabled' : '') + '>' +
      escapeHTML(shell.label) + (shell.available ? '' : ' — не найдена') +
      '</option>';
  });

  let rows = '';
  shells.forEach(function(shell) {
    rows += '<div class="script-shell-item' + (shell.available ? '' : ' missing') + '">';
    rows += '<span class="script-shell-name">' + escapeHTML(shell.label) +
      (shell.available ? '' : ' <span class="script-shell-badge">не найдена</span>') + '</span>';
    rows += '<span class="script-shell-path" title="' + escapeHTML(shell.path || '') + '">' +
      escapeHTML(shell.path || 'Не обнаружена в системе') + '</span>';
    rows += '</div>';
  });

  box.innerHTML = '' +
    '<div class="form-group">' +
      '<label class="form-label" for="settingsScriptShell">Оболочка</label>' +
      '<select class="form-select" id="settingsScriptShell">' + options + '</select>' +
      '<p class="form-hint">Изменение сохраняется сразу. У каждого скрипта можно выбрать свою оболочку.</p>' +
    '</div>' +
    (data.missing ? '<p class="form-hint" style="color:var(--red)">Выбранная оболочка не найдена на компьютере. Выберите другую.</p>' : '') +
    '<div class="script-shell-list">' + rows + '</div>' +
    '<div style="margin-top:12px">' +
      '<button class="btn btn-secondary btn-sm" id="btnRefreshShells">' + svgIcon('refresh', 'sm') + ' Обновить список</button>' +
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
        showToast('Оболочка сохранена');
      } catch (err) {
        select.disabled = false;
        select.value = current;
        showToast(err.message || 'Не удалось сохранить оболочку', true);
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
  html += '<h3>В разработке</h3>';
  html += '<p>Этот раздел скоро появится. Мы уже работаем над ним.</p>';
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
          showToast('Оставьте хотя бы одну вкладку', true);
          return;
        }
      }
      const nextActive = !isActive;
      btn.classList.toggle('active', nextActive);
      btn.setAttribute('aria-pressed', String(nextActive));
      btn.title = nextActive ? 'Скрыть вкладку' : 'Показать вкладку';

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
