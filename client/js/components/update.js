import { svgIcon, escapeHTML, showToast, formatFileSize } from '../utils/dom.js';
import { t, format, onLanguageChanged } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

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
  return formatFileSize(Number(bytes) || 0);
}

function versionText(version) {
  return version ? t('widgets:update.version', { version }) : t('widgets:update.newVersion');
}

function targetVersionText(version) {
  return version ? t('widgets:update.genitiveVersion', { version }) : t('widgets:update.genitiveNewVersion');
}

function percentText(percent) {
  return format.formatPercent((Number(percent) || 0) / 100, { maximumFractionDigits: 0 });
}

function progressLine() {
  if (state.total > 0) {
    const base = t('widgets:update.progressOf', {
      transferred: formatBytes(state.transferred),
      total: formatBytes(state.total)
    });
    return state.bytesPerSecond > 0
      ? t('widgets:update.progressSpeed', {
        base,
        speed: formatBytes(state.bytesPerSecond)
      })
      : base;
  }
  return percentText(state.percent);
}

function progressBar(idPrefix) {
  const pct = Math.max(0, Math.min(100, Number(state.percent) || 0));
  return '' +
    '<div class="update-progress">' +
      '<div class="update-progress-track">' +
        '<div class="update-progress-fill" id="' + idPrefix + 'Fill" style="width:' + pct + '%"></div>' +
      '</div>' +
      '<div class="update-progress-meta">' +
        '<span id="' + idPrefix + 'Percent">' + escapeHTML(percentText(pct)) + '</span>' +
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
      title = version
        ? t('widgets:update.banner.downloadErrorVersion', { version })
        : t('widgets:update.banner.downloadError');
      subtitle = state.error;
      action = '<button class="btn btn-primary btn-sm" data-update-action="download">' +
        (state.portable
          ? svgIcon('download', 'sm') + ' ' + escapeHTML(t('widgets:update.banner.download'))
          : svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.banner.retry'))) + '</button>';
    } else {
      title = t('widgets:update.banner.available', { versionText: versionText(version) });
      subtitle = state.portable
        ? t('widgets:update.banner.portableHint')
        : t('widgets:update.banner.installHint');
      action = state.portable
        ? '<button class="btn btn-primary btn-sm" data-update-action="releases">' + svgIcon('download', 'sm') + ' ' + escapeHTML(t('widgets:update.banner.download')) + '</button>'
        : '<button class="btn btn-primary btn-sm" data-update-action="download">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.banner.update')) + '</button>';
    }
    dismiss = !state.portable;
  } else if (state.status === 'downloading') {
    title = version
      ? t('widgets:update.banner.downloadingVersion', { version })
      : t('widgets:update.banner.downloading');
    subtitle = t('widgets:update.banner.downloadingHint');
    showProgress = true;
  } else if (state.status === 'downloaded') {
    title = version
      ? t('widgets:update.banner.downloadedVersion', { version })
      : t('widgets:update.banner.downloaded');
    subtitle = t('widgets:update.banner.downloadedHint');
    action = '<button class="btn btn-primary btn-sm" data-update-action="install">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.banner.restart')) + '</button>';
  } else if (state.status === 'error') {
    title = t('widgets:update.banner.error', { target: targetVersionText(version) });
    subtitle = state.error || t('widgets:update.banner.errorHint');
    action = '<button class="btn btn-secondary btn-sm" data-update-action="check">' + escapeHTML(t('widgets:update.banner.retry')) + '</button>';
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
  if (dismiss) html += '<button class="btn btn-tertiary btn-sm" data-update-action="dismiss">' + escapeHTML(t('widgets:update.banner.later')) + '</button>';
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
    return t('widgets:update.about.unavailable');
  }
  switch (state.status) {
    case 'dev':
      return t('widgets:update.about.dev');
    case 'checking':
      return t('widgets:update.about.checking');
    case 'up-to-date':
      return t('widgets:update.about.upToDate');
    case 'available':
      return t('widgets:update.about.available', { versionText: versionText(state.version) });
    case 'downloading':
      return t('widgets:update.about.downloading');
    case 'downloaded':
      return t('widgets:update.about.downloaded');
    case 'error':
      return state.error || t('widgets:update.about.error');
    default:
      return t('widgets:update.about.notChecked');
  }
}

function aboutActions() {
  if (unavailable || state.status === 'dev') {
    if (state.portable) {
      return '<button class="btn btn-secondary btn-sm" data-update-action="releases">' + escapeHTML(t('widgets:update.about.openReleases')) + '</button>';
    }
    return '';
  }

  let html = '<div class="update-actions">';

  if (state.status === 'checking') {
    html += '<button class="btn btn-secondary btn-sm" disabled>' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.about.checkingButton')) + '</button>';
  } else if (state.status === 'available') {
    if (state.portable) {
      html += '<button class="btn btn-primary btn-sm" data-update-action="releases">' + svgIcon('download', 'sm') + ' ' + escapeHTML(t('widgets:update.about.downloadNew')) + '</button>';
    } else {
      html += '<button class="btn btn-primary btn-sm" data-update-action="download">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.banner.update')) + '</button>';
    }
    html += '<button class="btn btn-secondary btn-sm" data-update-action="check">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.about.checkAgain')) + '</button>';
  } else if (state.status === 'downloading') {
    html += '<button class="btn btn-secondary btn-sm" disabled>' + svgIcon('download', 'sm') + ' ' + escapeHTML(t('widgets:update.about.downloadingButton')) + '</button>';
  } else if (state.status === 'downloaded') {
    html += '<button class="btn btn-primary btn-sm" data-update-action="install">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.about.restartAndInstall')) + '</button>';
  } else if (state.status === 'error') {
    html += '<button class="btn btn-secondary btn-sm" data-update-action="check">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.about.checkAgain')) + '</button>';
    if (state.portable) html += '<button class="btn btn-primary btn-sm" data-update-action="releases">' + escapeHTML(t('widgets:update.about.openReleases')) + '</button>';
  } else {
    html += '<button class="btn btn-secondary btn-sm" data-update-action="check">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('widgets:update.about.checkUpdates')) + '</button>';
    if (state.portable) html += '<button class="btn btn-tertiary btn-sm" data-update-action="releases">' + escapeHTML(t('widgets:update.about.releasesPage')) + '</button>';
  }

  html += '</div>';
  return html;
}

function aboutContent() {
  let html = '';

  html += '<div class="settings-block-label">' + escapeHTML(t('widgets:update.blockLabel')) + '</div>';

  html += '<p class="update-status' + (state.status === 'error' ? ' error' : '') + '" id="aboutUpdateStatus">' +
    escapeHTML(aboutStatusLine()) + '</p>';

  if (state.error && state.status !== 'error') {
    html += '<p class="update-status error" id="aboutUpdateError">' + escapeHTML(state.error) + '</p>';
  }

  if (state.portable) {
    html += '<p class="settings-block-hint">' + escapeHTML(t('widgets:update.about.portableHint')) + '</p>';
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
  const value = format.formatDateTime(state.checkedAt, {
    dateStyle: 'short',
    timeStyle: 'short',
    fallback: ''
  });
  if (!value) return '';
  return t('widgets:update.about.checkedAt', { date: value });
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
  if (percentEl) percentEl.textContent = percentText(pct);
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
    if (next && next.status === 'up-to-date') showToast(t('widgets:update.toast.upToDate'));
    else if (next && next.status === 'available') showToast(t('widgets:update.toast.available', { versionText: versionText(next.version) }));
    else if (next && next.status === 'dev') showToast(t('widgets:update.toast.devOnly'), true);
    else if (next && next.status === 'error') showToast(next.error || t('widgets:update.toast.checkFailed'), true);
  } catch (err) {
    showToast(getErrorMessage(err, t, t('widgets:update.toast.checkFailed')), true);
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
    showToast(getErrorMessage(err, t, t('widgets:update.toast.downloadFailed')), true);
  }
}

async function installNow() {
  const bridge = api();
  if (!bridge) return;
  try {
    const ok = await bridge.installUpdate();
    if (ok) showToast(t('widgets:update.toast.restarting'));
    else showToast(t('widgets:update.toast.installFailed'), true);
  } catch (err) {
    showToast(getErrorMessage(err, t, t('widgets:update.toast.installFailed')), true);
  }
}

function openReleases() {
  const bridge = api();
  if (!bridge) {
    showToast(t('widgets:update.toast.unavailable'), true);
    return;
  }
  Promise.resolve(bridge.openReleases()).catch(function() {
    showToast(t('widgets:update.toast.releasesFailed'), true);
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

// Repaint the banner and the About block after a live language switch. Both
// functions are no-ops when their root element is not mounted.
onLanguageChanged(function () {
  paintBanner(true);
  paintAbout(true);
});
