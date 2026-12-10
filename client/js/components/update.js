import { svgIcon, escapeHTML, showToast } from '../utils/dom.js';

// Состояние обновления живёт в модуле, чтобы переживать перерисовки app.render().
const state = {
  status: 'idle',
  currentVersion: '',
  version: null,
  releaseName: null,
  releaseNotes: null,
  releaseDate: null,
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  portable: false,
  error: null,
  checkedAt: null
};

let initialized = false;
let unavailable = false;
let dismissedVersion = null;

function api() {
  return window.nexhub && typeof window.nexhub.checkForUpdates === 'function' ? window.nexhub : null;
}

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' Б';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' МБ';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' ГБ';
}

function versionText(version) {
  return version ? 'версия ' + version : 'новая версия';
}

function progressLine() {
  if (state.total > 0) {
    return formatBytes(state.transferred) + ' из ' + formatBytes(state.total) +
      (state.bytesPerSecond > 0 ? ' · ' + formatBytes(state.bytesPerSecond) + '/с' : '');
  }
  return state.percent + '%';
}

function progressBar(idPrefix) {
  const pct = Math.max(0, Math.min(100, Number(state.percent) || 0));
  return '' +
    '<div class="update-progress">' +
      '<div class="update-progress-track">' +
        '<div class="update-progress-fill" id="' + idPrefix + 'Fill" style="width:' + pct + '%"></div>' +
      '</div>' +
      '<div class="update-progress-meta">' +
        '<span id="' + idPrefix + 'Percent">' + pct + '%</span>' +
        '<span id="' + idPrefix + 'Text">' + escapeHTML(progressLine()) + '</span>' +
      '</div>' +
    '</div>';
}

/* ============================= Баннер ============================= */

function bannerVisible() {
  if (unavailable) return false;
  if (state.status === 'available') return dismissedVersion !== state.version;
  return state.status === 'downloading' || state.status === 'downloaded' ||
    (state.status === 'error' && !!state.version);
}

function bannerSignature() {
  return [state.status, state.version, state.error, dismissedVersion, unavailable ? '1' : '0'].join('|');
}

function bannerInner() {
  if (!bannerVisible()) return '';

  const version = state.version;
  let title = '';
  let subtitle = '';
  let action = '';
  let showProgress = false;
  let dismiss = false;

  if (state.status === 'available') {
    if (state.error) {
      title = 'Не удалось скачать обновление' + (version ? ' ' + version : '');
      subtitle = state.error;
      action = '<button class="btn btn-primary btn-sm" data-update-action="download">' +
        (state.portable ? svgIcon('download', 'sm') + ' Скачать' : svgIcon('refresh', 'sm') + ' Повторить') + '</button>';
    } else {
      title = 'Доступна ' + versionText(version);
      subtitle = state.portable
        ? 'Portable-версия обновляется вручную — скачайте новый файл.'
        : 'Нажмите «Обновить» — приложение скачает и установит новую версию.';
      action = state.portable
        ? '<button class="btn btn-primary btn-sm" data-update-action="releases">' + svgIcon('download', 'sm') + ' Скачать</button>'
        : '<button class="btn btn-primary btn-sm" data-update-action="download">' + svgIcon('refresh', 'sm') + ' Обновить</button>';
    }
    dismiss = !state.portable;
  } else if (state.status === 'downloading') {
    title = 'Загрузка обновления' + (version ? ' ' + version : '');
    subtitle = 'Приложение продолжит работу — можно не закрывать его.';
    showProgress = true;
  } else if (state.status === 'downloaded') {
    title = 'Обновление' + (version ? ' ' + version : '') + ' готово';
    subtitle = 'Приложение перезапустится и откроется уже в новой версии.';
    action = '<button class="btn btn-primary btn-sm" data-update-action="install">' + svgIcon('refresh', 'sm') + ' Перезапустить</button>';
  } else if (state.status === 'error') {
    title = 'Не удалось обновить до ' + (version ? 'версии ' + version : 'новой версии');
    subtitle = state.error || 'Попробуйте ещё раз.';
    action = '<button class="btn btn-secondary btn-sm" data-update-action="check">Повторить</button>';
    dismiss = true;
  }

  let html = '';
  html += '<div class="update-banner">';
  html += '<span class="update-banner-icon">' + svgIcon('arrow-up', 'sm') + '</span>';
  html += '<div class="update-banner-text">';
  html += '<span class="update-banner-title">' + escapeHTML(title) + '</span>';
  html += '<span class="update-banner-sub" id="updateBannerSub">' + escapeHTML(subtitle) + '</span>';
  html += '</div>';
  if (showProgress) html += progressBar('updateBanner');
  html += '<div class="update-banner-actions">';
  html += action;
  if (dismiss) html += '<button class="btn btn-tertiary btn-sm" data-update-action="dismiss">Позже</button>';
  html += '</div>';
  html += '</div>';
  return html;
}

export function renderUpdateBanner() {
  return '<div class="update-banner-root" id="updateBannerRoot" data-sig="' +
    escapeAttr(bannerSignature()) + '">' + bannerInner() + '</div>';
}

function paintBanner(force) {
  const root = document.getElementById('updateBannerRoot');
  if (!root) return;
  const sig = bannerSignature();
  if (force || root.dataset.sig !== sig) {
    root.dataset.sig = sig;
    root.innerHTML = bannerInner();
  }
  paintProgress('updateBanner');
}

/* ============================= Настройки → О нас ============================= */

function aboutSignature() {
  return [state.status, state.version, state.error, state.checkedAt, unavailable ? '1' : '0', state.currentVersion].join('|');
}

function aboutStatusLine() {
  if (unavailable) {
    return 'Проверка обновлений доступна только в приложении NeX Hub.';
  }
  switch (state.status) {
    case 'dev':
      return 'Проверка обновлений доступна только в собранной версии приложения.';
    case 'checking':
      return 'Проверка обновлений…';
    case 'up-to-date':
      return 'У вас последняя версия.';
    case 'available':
      return 'Доступна ' + versionText(state.version) + '.';
    case 'downloading':
      return 'Идёт загрузка обновления…';
    case 'downloaded':
      return 'Обновление загружено и готово к установке.';
    case 'error':
      return state.error || 'Не удалось проверить обновления.';
    default:
      return 'Проверка ещё не выполнялась.';
  }
}

function aboutActions() {
  if (unavailable || state.status === 'dev') {
    if (state.portable) {
      return '<button class="btn btn-secondary btn-sm" data-update-action="releases">Открыть страницу релизов</button>';
    }
    return '';
  }

  let html = '<div class="update-actions">';

  if (state.status === 'checking') {
    html += '<button class="btn btn-secondary btn-sm" disabled>' + svgIcon('refresh', 'sm') + ' Проверка…</button>';
  } else if (state.status === 'available') {
    if (state.portable) {
      html += '<button class="btn btn-primary btn-sm" data-update-action="releases">' + svgIcon('download', 'sm') + ' Скачать новую версию</button>';
    } else {
      html += '<button class="btn btn-primary btn-sm" data-update-action="download">' + svgIcon('refresh', 'sm') + ' Обновить</button>';
    }
    html += '<button class="btn btn-secondary btn-sm" data-update-action="check">' + svgIcon('refresh', 'sm') + ' Проверить снова</button>';
  } else if (state.status === 'downloading') {
    html += '<button class="btn btn-secondary btn-sm" disabled>' + svgIcon('download', 'sm') + ' Загрузка…</button>';
  } else if (state.status === 'downloaded') {
    html += '<button class="btn btn-primary btn-sm" data-update-action="install">' + svgIcon('refresh', 'sm') + ' Перезапустить и установить</button>';
  } else if (state.status === 'error') {
    html += '<button class="btn btn-secondary btn-sm" data-update-action="check">' + svgIcon('refresh', 'sm') + ' Проверить снова</button>';
    if (state.portable) html += '<button class="btn btn-primary btn-sm" data-update-action="releases">Открыть страницу релизов</button>';
  } else {
    html += '<button class="btn btn-secondary btn-sm" data-update-action="check">' + svgIcon('refresh', 'sm') + ' Проверить обновления</button>';
    if (state.portable) html += '<button class="btn btn-tertiary btn-sm" data-update-action="releases">Страница релизов</button>';
  }

  html += '</div>';
  return html;
}

function aboutContent() {
  let html = '';

  html += '<div class="settings-block-label">Обновления</div>';

  html += '<p class="update-status' + (state.status === 'error' ? ' error' : '') + '" id="aboutUpdateStatus">' +
    escapeHTML(aboutStatusLine()) + '</p>';

  if (state.error && state.status !== 'error') {
    html += '<p class="update-status error" id="aboutUpdateError">' + escapeHTML(state.error) + '</p>';
  }

  if (state.portable) {
    html += '<p class="settings-block-hint">Portable-версия не может обновиться автоматически. Скачайте новый файл со страницы релизов и замените старый.</p>';
  }

  if (state.status === 'downloading') html += progressBar('aboutUpdate');

  if (state.status === 'available' && state.releaseNotes) {
    html += '<div class="update-notes" id="aboutUpdateNotes">' + escapeHTML(state.releaseNotes) + '</div>';
  }

  html += aboutActions();
  html += '<p class="update-checked" id="aboutUpdateChecked">' + escapeHTML(checkedLine()) + '</p>';
  return html;
}

function checkedLine() {
  if (!state.checkedAt) return '';
  try {
    const d = new Date(state.checkedAt);
    const pad = function(n) { return n < 10 ? '0' + n : String(n); };
    return 'Последняя проверка: ' + pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear() +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  } catch (e) {
    return '';
  }
}

export function renderAboutUpdateBlock() {
  return '<div class="settings-block" id="aboutUpdateBox" data-sig="' +
    escapeAttr(aboutSignature()) + '">' + aboutContent() + '</div>';
}

function paintAbout(force) {
  const box = document.getElementById('aboutUpdateBox');
  if (!box) return;
  const sig = aboutSignature();
  if (force || box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.innerHTML = aboutContent();
  }
  paintProgress('aboutUpdate');
}

function paintProgress(prefix) {
  if (state.status !== 'downloading') return;
  const pct = Math.max(0, Math.min(100, Number(state.percent) || 0));
  const fill = document.getElementById(prefix + 'Fill');
  const percentEl = document.getElementById(prefix + 'Percent');
  const textEl = document.getElementById(prefix + 'Text');
  if (fill) fill.style.width = pct + '%';
  if (percentEl) percentEl.textContent = pct + '%';
  if (textEl) textEl.textContent = progressLine();
  const sub = document.getElementById('updateBannerSub');
  if (sub && prefix === 'updateBanner') sub.textContent = progressLine();
}

/* ============================= Действия ============================= */

async function checkNow() {
  const bridge = api();
  if (!bridge) return;
  applyState(Object.assign({}, state, { status: 'checking', error: null }));
  try {
    const next = await bridge.checkForUpdates();
    if (next) applyState(next);
    if (next && next.status === 'available') dismissedVersion = null;
    if (next && next.status === 'up-to-date') showToast('У вас последняя версия');
    else if (next && next.status === 'available') showToast('Доступна ' + versionText(next.version));
    else if (next && next.status === 'dev') showToast('Проверка доступна только в собранном приложении', true);
    else if (next && next.status === 'error') showToast(next.error || 'Не удалось проверить обновления', true);
  } catch (err) {
    showToast(err.message || 'Не удалось проверить обновления', true);
  }
}

async function startDownload() {
  const bridge = api();
  if (!bridge) return;
  applyState(Object.assign({}, state, {
    status: 'downloading',
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    error: null
  }));
  try {
    const next = await bridge.downloadUpdate();
    if (next) applyState(next);
  } catch (err) {
    showToast(err.message || 'Не удалось скачать обновление', true);
  }
}

async function installNow() {
  const bridge = api();
  if (!bridge) return;
  try {
    const ok = await bridge.installUpdate();
    if (ok) showToast('Приложение перезапустится для установки');
    else showToast('Не удалось запустить установку', true);
  } catch (err) {
    showToast(err.message || 'Не удалось запустить установку', true);
  }
}

function openReleases() {
  const bridge = api();
  if (!bridge) {
    showToast('Недоступно вне приложения', true);
    return;
  }
  Promise.resolve(bridge.openReleases()).catch(function() {
    showToast('Не удалось открыть страницу релизов', true);
  });
}

function onDocumentClick(e) {
  const btn = e.target && e.target.closest ? e.target.closest('[data-update-action]') : null;
  if (!btn) return;
  const action = btn.dataset.updateAction;
  if (action === 'check') checkNow();
  else if (action === 'download') startDownload();
  else if (action === 'install') installNow();
  else if (action === 'releases') openReleases();
  else if (action === 'dismiss') {
    dismissedVersion = state.version;
    paintBanner(true);
  }
}

/* ============================= Инициализация ============================= */

function applyState(next) {
  if (!next || typeof next !== 'object') return;
  Object.assign(state, next);
  paintBanner(false);
  paintAbout(false);
}

export function initUpdates() {
  if (initialized) return;
  initialized = true;

  const bridge = api();
  if (!bridge) {
    unavailable = true;
    paintBanner(true);
    paintAbout(true);
    return;
  }

  document.addEventListener('click', onDocumentClick);
  bridge.onUpdateEvent(function(payload) {
    applyState(payload);
  });

  bridge.getUpdateState()
    .then(function(next) {
      applyState(next);
      if (next && next.status === 'available' && next.version) dismissedVersion = null;
    })
    .catch(function() {});
}
