import { svgIcon, escapeHTML, showToast, formatFileSize } from '../utils/dom.js';
import { t, format, onLanguageChanged } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';
import { openModal } from './modal.js';

const DEFAULT_SETTINGS = {
  showReleaseNotes: true,
  autoCheck: true,
  installOnQuit: true
};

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
  checkedAt: null,
  settings: Object.assign({}, DEFAULT_SETTINGS),
  whatsNew: null
};

let initialized = false;
let unavailable = false;
let panelOpen = false;
let panelAnchor = null;
let activeWhatsNew = null;
const shownWhatsNew = {};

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

/* ============================= Что нового ============================= */

function renderInlineNote(text) {
  return escapeHTML(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function renderNotesHTML(raw) {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let inList = false;

  function closeList() {
    if (inList) {
      html += '</div>';
      inList = false;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = trimmed.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      closeList();
      html += '<div class="whats-new-heading">' + renderInlineNote(heading[1]) + '</div>';
      continue;
    }
    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      if (!inList) {
        html += '<div class="whats-new-list">';
        inList = true;
      }
      html += '<div class="whats-new-item"><span class="whats-new-item-dot"></span><span>' + renderInlineNote(bullet[1]) + '</span></div>';
      continue;
    }
    closeList();
    html += '<p class="whats-new-paragraph">' + renderInlineNote(trimmed) + '</p>';
  }
  closeList();
  return html;
}

function whatsNewBlock(info, opts) {
  const o = opts || {};
  const data = info || {};
  const cls = 'whats-new-block' + (o.className ? ' ' + o.className : '');
  let html = '<div class="' + cls + '"' + (o.id ? ' id="' + escapeAttr(o.id) + '"' : '') + '>';

  if (!o.hideHead) {
    html += '<div class="whats-new-head">' +
      '<span class="whats-new-head-icon">' + svgIcon('star', 'sm') + '</span>' +
      '<div class="whats-new-head-text">' +
        '<span class="whats-new-title">' + escapeHTML(t('widgets:update.whatsNew.title')) + '</span>' +
        (data.version ? '<span class="whats-new-version">' + escapeHTML(versionText(data.version)) + '</span>' : '') +
      '</div>' +
    '</div>';
  }

  if (data.releaseName) {
    html += '<div class="whats-new-release-name">' + escapeHTML(data.releaseName) + '</div>';
  }

  html += '<div class="whats-new-notes">';
  if (data.notes) html += renderNotesHTML(data.notes);
  else html += '<p class="whats-new-empty">' + escapeHTML(t('widgets:update.whatsNew.empty')) + '</p>';
  html += '</div>';
  html += '</div>';
  return html;
}

function openWhatsNewModal(info) {
  if (!info) return;
  const overlay = openModal(
    escapeHTML(t('widgets:update.whatsNew.title')),
    '<div class="whats-new-modal-body">' + whatsNewBlock(info, { hideHead: true, className: 'whats-new-modal-block' }) + '</div>',
    null,
    {
      subtitle: info.version ? escapeHTML(versionText(info.version)) : '',
      footer: '<button type="button" class="btn btn-primary modal-close-x">' + escapeHTML(t('widgets:update.whatsNew.close')) + '</button>'
    }
  );
  if (!overlay) return;
  overlay.classList.add('whats-new-overlay');
  overlay.dataset.whatsNew = '1';
  const modal = overlay.querySelector('.modal');
  if (modal) modal.classList.add('whats-new-modal');
}

function handleWhatsNew() {
  const info = state.whatsNew;
  if (!info || !info.version) return;
  const key = String(info.version);
  if (shownWhatsNew[key]) return;
  shownWhatsNew[key] = true;
  activeWhatsNew = Object.assign({}, info);

  openWhatsNewModal(activeWhatsNew);

  const bridge = api();
  if (bridge && typeof bridge.dismissWhatsNew === 'function') {
    Promise.resolve(bridge.dismissWhatsNew())
      .then(function(next) { if (next) applyState(next); })
      .catch(function() {});
  }
}

/* ============================= Кнопка обновления ============================= */

function indicatorVisible() {
  if (unavailable || !state.version) return false;
  return state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'downloaded' ||
    state.status === 'error';
}

function indicatorTooltip() {
  if (state.status === 'available') {
    return t('widgets:update.button.available', { versionText: versionText(state.version) });
  }
  if (state.status === 'downloading') return t('widgets:update.button.downloading');
  if (state.status === 'downloaded') return t('widgets:update.button.downloaded');
  if (state.status === 'error' && state.version) return t('widgets:update.button.error');
  return t('widgets:update.button.label');
}

function indicatorClass() {
  let cls = 'btn-icon update-indicator-btn';
  if (state.status === 'available' || state.status === 'downloaded') cls += ' has-update';
  if (state.status === 'downloading') cls += ' is-busy';
  if (state.status === 'downloaded') cls += ' is-ready';
  if (state.status === 'error' && state.version) cls += ' has-error';
  return cls;
}

function indicatorInner() {
  return svgIcon('download');
}

function indicatorSignature() {
  return [
    state.status,
    state.version,
    state.error,
    unavailable ? '1' : '0'
  ].join('|');
}

function updateButtonHTML() {
  const tip = indicatorTooltip();
  return '<button class="' + indicatorClass() + '" type="button" data-update-indicator data-sig="' +
    escapeAttr(indicatorSignature()) + '" data-hover-tip="' + escapeAttr(tip) + '" aria-label="' + escapeAttr(tip) + '">' +
    indicatorInner() + '</button>';
}

export function renderUpdateButton() {
  if (!indicatorVisible()) return '';
  return updateButtonHTML();
}

function paintIndicator() {
  if (!indicatorVisible()) {
    document.querySelectorAll('[data-update-indicator]').forEach(function(btn) {
      btn.remove();
    });
    if (panelOpen) closePanel();
    return;
  }

  // Кнопка живёт перед колокольчиком и появляется только при наличии
  // обновления, поэтому при смене состояния добавляем/убираем её в DOM.
  document.querySelectorAll('.notif-bell-btn').forEach(function(bell) {
    const parent = bell.parentElement;
    if (!parent) return;
    let btn = null;
    for (let i = 0; i < parent.children.length; i++) {
      if (parent.children[i].matches && parent.children[i].matches('[data-update-indicator]')) {
        btn = parent.children[i];
        break;
      }
    }
    if (!btn) {
      const holder = document.createElement('div');
      holder.innerHTML = updateButtonHTML();
      btn = holder.firstElementChild;
      if (btn) parent.insertBefore(btn, bell);
    }
  });

  const sig = indicatorSignature();
  document.querySelectorAll('[data-update-indicator]').forEach(function(btn) {
    if (btn.dataset.sig === sig) return;
    btn.dataset.sig = sig;
    btn.className = indicatorClass();
    btn.innerHTML = indicatorInner();
    const tip = indicatorTooltip();
    btn.setAttribute('data-hover-tip', tip);
    btn.setAttribute('aria-label', tip);
  });
}

/* ============================= Панель обновления ============================= */

function statusLine() {
  if (unavailable) return t('widgets:update.about.unavailable');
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

function actionButtons() {
  if (unavailable || state.status === 'dev') {
    if (state.portable) {
      return '<div class="update-actions"><button class="btn btn-secondary btn-sm" data-update-action="releases">' +
        escapeHTML(t('widgets:update.about.openReleases')) + '</button></div>';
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

function panelHTML() {
  let html = '';
  html += '<div class="update-panel-head">' +
    '<span class="update-panel-icon">' + svgIcon('download', 'sm') + '</span>' +
    '<div class="update-panel-heading">' +
      '<span class="update-panel-title">' + escapeHTML(t('widgets:update.panel.title')) + '</span>' +
      (state.currentVersion
        ? '<span class="update-panel-sub">' + escapeHTML(t('widgets:update.panel.current', { version: state.currentVersion })) + '</span>'
        : '') +
    '</div>' +
    '<button class="notif-icon-btn update-panel-close" id="updatePanelClose" type="button" title="' +
      escapeAttr(t('widgets:update.panel.close')) + '" aria-label="' + escapeAttr(t('widgets:update.panel.close')) + '">' +
      svgIcon('x', 'sm') +
    '</button>' +
  '</div>';

  html += '<div class="update-panel-body">';
  html += '<p class="update-status' + (state.status === 'error' ? ' error' : '') + '" id="updatePanelStatus">' +
    escapeHTML(statusLine()) + '</p>';
  if (state.error && state.status !== 'error') {
    html += '<p class="update-status error">' + escapeHTML(state.error) + '</p>';
  }
  if (state.portable) {
    html += '<p class="update-panel-hint">' + escapeHTML(t('widgets:update.about.portableHint')) + '</p>';
  }
  if (state.status === 'downloading') html += progressBar('updatePanel');
  html += actionButtons();
  if (state.releaseNotes && (state.status === 'available' || state.status === 'downloaded')) {
    html += whatsNewBlock({ version: state.version, notes: state.releaseNotes }, { className: 'update-panel-notes' });
  }
  const checked = checkedLine();
  if (checked) html += '<p class="update-checked">' + escapeHTML(checked) + '</p>';
  html += '</div>';

  html += '<div class="update-panel-foot">' +
    '<button class="update-panel-link" type="button" data-update-action="open-settings">' +
      svgIcon('settings', 'sm') + ' <span>' + escapeHTML(t('widgets:update.panel.settings')) + '</span>' +
    '</button>' +
  '</div>';
  return html;
}

function panelSignature() {
  return [
    state.status,
    state.version,
    state.error,
    state.checkedAt,
    state.portable,
    state.currentVersion,
    state.releaseNotes ? 'notes' : '',
    unavailable ? '1' : '0'
  ].join('|');
}

function resolvePanelAnchor(anchor) {
  if (anchor && anchor.isConnected) return anchor;
  return document.querySelector('[data-update-indicator]');
}

function positionPanel(panel, anchor) {
  const btn = resolvePanelAnchor(anchor);
  if (!panel || !btn) return;
  const margin = 12;
  const width = Math.min(360, window.innerWidth - margin * 2);
  const rect = btn.getBoundingClientRect();
  let left = rect.right - width;
  if (left < margin) left = margin;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;

  panel.style.width = width + 'px';
  panel.style.left = left + 'px';
  panel.style.right = 'auto';
  panel.style.top = Math.round(rect.bottom + 8) + 'px';
  panel.style.bottom = 'auto';
  panel.style.maxHeight = Math.max(220, Math.min(580, window.innerHeight - rect.bottom - 24)) + 'px';
}

function ensurePanel() {
  let panel = document.getElementById('updatePanel');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'updatePanel';
    panel.className = 'update-panel';
    panel.setAttribute('role', 'dialog');
    document.body.appendChild(panel);
  }
  return panel;
}

function paintPanel(force) {
  if (!panelOpen) return;
  const panel = ensurePanel();
  const sig = panelSignature();
  if (force || panel.dataset.sig !== sig) {
    const anchor = resolvePanelAnchor(panelAnchor);
    if (!anchor) {
      closePanel();
      return;
    }
    panelAnchor = anchor;
    panel.dataset.sig = sig;
    panel.setAttribute('aria-label', t('widgets:update.panel.title'));
    panel.innerHTML = panelHTML();
    positionPanel(panel, panelAnchor);
  } else {
    const anchor = resolvePanelAnchor(panelAnchor);
    if (!anchor) {
      closePanel();
      return;
    }
    if (anchor !== panelAnchor) {
      panelAnchor = anchor;
      positionPanel(panel, panelAnchor);
    }
  }
  paintProgress('updatePanel');
}

function openPanel(anchor) {
  if (unavailable) return;
  panelOpen = true;
  panelAnchor = anchor || document.querySelector('[data-update-indicator]');
  const panel = ensurePanel();
  panel.dataset.sig = '';
  paintPanel(true);
}

function closePanel() {
  panelOpen = false;
  panelAnchor = null;
  const panel = document.getElementById('updatePanel');
  if (panel) panel.remove();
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
}

/* ============================= Настройки → Обновления ============================= */

function updateSwitchRow(id, label, desc, checked) {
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

function updateCheckRow() {
  const busy = state.status === 'checking' || state.status === 'downloading';
  const label = busy
    ? t(state.status === 'downloading' ? 'settings:updates.downloadingButton' : 'settings:updates.checkingButton')
    : t('settings:updates.checkNow');
  let html = '<div class="set-row update-check-row">';
  html += '<div class="set-row-main">';
  html += '<span class="set-row-title">' + escapeHTML(t('settings:updates.checkTitle')) + '</span>';
  html += '<span class="set-row-desc">' + escapeHTML(t('settings:updates.checkDesc')) + '</span>';
  html += '</div>';
  html += '<div class="set-row-control">';
  html += '<button class="btn btn-secondary btn-sm" id="btnCheckUpdatesNow" type="button"' + (busy ? ' disabled' : '') + '>' +
    svgIcon(state.status === 'downloading' ? 'download' : 'refresh', 'sm') + ' <span>' + escapeHTML(label) + '</span></button>';
  html += '</div></div>';
  return html;
}

export function renderUpdateSettings() {
  const s = state.settings || DEFAULT_SETTINGS;
  let html = '';
  html += '<div class="set-card update-settings-card">';
  html += updateSwitchRow(
    'updShowReleaseNotes',
    escapeHTML(t('settings:updates.releaseNotes')),
    escapeHTML(t('settings:updates.releaseNotesDesc')),
    s.showReleaseNotes
  );
  html += updateSwitchRow(
    'updAutoCheck',
    escapeHTML(t('settings:updates.autoCheck')),
    escapeHTML(t('settings:updates.autoCheckDesc')),
    s.autoCheck
  );
  html += updateSwitchRow(
    'updInstallOnQuit',
    escapeHTML(t('settings:updates.installOnQuit')),
    escapeHTML(t('settings:updates.installOnQuitDesc')),
    s.installOnQuit
  );
  html += updateCheckRow();
  html += '</div>';
  html += '<p class="update-settings-status" id="updateSettingsStatus">' + escapeHTML(settingsStatusLine()) + '</p>';
  return html;
}

function settingsStatusLine() {
  const parts = [statusLine()];
  const checked = checkedLine();
  if (checked) parts.push(checked);
  return parts.join(' · ');
}

function paintUpdateSettings() {
  const s = state.settings || DEFAULT_SETTINGS;
  const map = [
    ['updShowReleaseNotes', 'showReleaseNotes'],
    ['updAutoCheck', 'autoCheck'],
    ['updInstallOnQuit', 'installOnQuit']
  ];
  map.forEach(function(pair) {
    const el = document.getElementById(pair[0]);
    if (el) el.checked = !!s[pair[1]];
  });
  const status = document.getElementById('updateSettingsStatus');
  if (status) status.textContent = settingsStatusLine();
  const btn = document.getElementById('btnCheckUpdatesNow');
  if (btn) {
    const busy = state.status === 'checking' || state.status === 'downloading';
    const label = busy
      ? t(state.status === 'downloading' ? 'settings:updates.downloadingButton' : 'settings:updates.checkingButton')
      : t('settings:updates.checkNow');
    btn.disabled = busy;
    btn.innerHTML = svgIcon(state.status === 'downloading' ? 'download' : 'refresh', 'sm') + ' <span>' + escapeHTML(label) + '</span>';
  }
}

export function bindUpdateSettingsEvents() {
  paintUpdateSettings();
  const map = [
    ['updShowReleaseNotes', 'showReleaseNotes'],
    ['updAutoCheck', 'autoCheck'],
    ['updInstallOnQuit', 'installOnQuit']
  ];

  map.forEach(function(pair) {
    const el = document.getElementById(pair[0]);
    if (!el || el.dataset.updateBound === '1') return;
    el.dataset.updateBound = '1';
    el.addEventListener('change', async function() {
      const value = !!el.checked;
      const key = pair[1];
      el.disabled = true;
      try {
        const bridge = api();
        if (bridge && typeof bridge.updateUpdateSettings === 'function') {
          const next = await bridge.updateUpdateSettings({ [key]: value });
          if (next) applyState(next);
        } else {
          state.settings[key] = value;
          paintUpdateSettings();
        }
      } catch (err) {
        el.checked = !value;
        showToast(getErrorMessage(err, t, t('widgets:update.settings.saveFailed')), true);
      } finally {
        el.disabled = false;
        paintUpdateSettings();
      }
    });
  });

  const checkBtn = document.getElementById('btnCheckUpdatesNow');
  if (checkBtn && checkBtn.dataset.updateBound !== '1') {
    checkBtn.dataset.updateBound = '1';
    checkBtn.addEventListener('click', async function() {
      checkBtn.disabled = true;
      try {
        await checkNow({ downloadIfAvailable: true });
      } finally {
        paintUpdateSettings();
      }
    });
  }
}

/* ============================= Действия ============================= */

async function checkNow(options) {
  const o = options || {};
  const bridge = api();
  if (!bridge) return;
  applyState({ status: 'checking', error: null });
  try {
    const next = await bridge.checkForUpdates();
    if (next) applyState(next);
    if (next && next.status === 'up-to-date') showToast(t('widgets:update.toast.upToDate'));
    else if (next && next.status === 'available') showToast(t('widgets:update.toast.available', { versionText: versionText(next.version) }));
    else if (next && next.status === 'dev') showToast(t('widgets:update.toast.devOnly'), true);
    else if (next && next.status === 'error') showToast(next.error || t('widgets:update.toast.checkFailed'), true);

    if (next && next.status === 'available' && o.downloadIfAvailable && !next.portable) {
      await startDownload();
      if (state.status === 'downloaded') showToast(t('widgets:update.toast.downloaded'));
    }
  } catch (err) {
    showToast(getErrorMessage(err, t, t('widgets:update.toast.checkFailed')), true);
  }
}

async function startDownload() {
  const bridge = api();
  if (!bridge) return;
  applyState({
    status: 'downloading',
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    error: null
  });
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

async function openUpdateSettings() {
  closePanel();
  try {
    const storeModule = await import('../store.js');
    const appModule = await import('../app.js');
    const store = storeModule.default;
    store.currentView = 'settings';
    store.currentProjectId = null;
    store.currentSettingsTab = 'updates';
    await appModule.render();
  } catch (err) {}
}

function triggerUpdate(anchor) {
  if (state.status === 'available' || (state.status === 'error' && state.version)) {
    if (state.portable) {
      openReleases();
      return;
    }
    openPanel(anchor);
    startDownload();
    return;
  }
  if (state.status === 'downloaded') {
    installNow();
    return;
  }
  // Во время загрузки клик показывает/скрывает панель с прогрессом.
  if (panelOpen) closePanel();
  else openPanel(anchor);
}

function onDocumentClick(e) {
  const target = e.target;
  if (!target || !target.closest) return;

  const indicator = target.closest('[data-update-indicator]');
  if (indicator) {
    e.preventDefault();
    triggerUpdate(indicator);
    return;
  }

  if (target.closest('#updatePanelClose')) {
    e.preventDefault();
    closePanel();
    return;
  }

  const btn = target.closest('[data-update-action]');
  if (!btn) return;
  const action = btn.dataset.updateAction;
  if (action === 'check') checkNow();
  else if (action === 'download') startDownload();
  else if (action === 'install') installNow();
  else if (action === 'releases') openReleases();
  else if (action === 'open-settings') openUpdateSettings();
}

/* ============================= Инициализация ============================= */

function applyState(next) {
  if (!next || typeof next !== 'object') return;
  if (next.settings && typeof next.settings === 'object') {
    next = Object.assign({}, next, {
      settings: Object.assign({}, state.settings, next.settings)
    });
  }
  Object.assign(state, next);
  paintIndicator();
  paintPanel(false);
  paintUpdateSettings();
  handleWhatsNew();
}

export function initUpdates() {
  if (initialized) return;
  initialized = true;

  const bridge = api();
  if (!bridge) {
    unavailable = true;
    paintIndicator();
    paintUpdateSettings();
    return;
  }

  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && panelOpen) {
      e.preventDefault();
      closePanel();
    }
  });
  document.addEventListener('pointerdown', function(e) {
    if (!panelOpen) return;
    const panel = document.getElementById('updatePanel');
    if (panel && panel.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest('[data-update-indicator]')) return;
    closePanel();
  }, true);
  window.addEventListener('resize', function() {
    if (!panelOpen) return;
    const panel = document.getElementById('updatePanel');
    if (panel) positionPanel(panel, panelAnchor);
  });
  window.addEventListener('scroll', function() {
    if (!panelOpen) return;
    const panel = document.getElementById('updatePanel');
    if (panel) positionPanel(panel, panelAnchor);
  }, true);

  bridge.onUpdateEvent(function(payload) {
    applyState(payload);
  });

  bridge.getUpdateState()
    .then(function(next) {
      applyState(next);
    })
    .catch(function() {});
}

// Repaint the indicator, panel and settings tab after a live language switch.
// Functions are no-ops when their root element is not mounted.
onLanguageChanged(function() {
  document.querySelectorAll('[data-update-indicator]').forEach(function(btn) {
    btn.dataset.sig = '';
  });
  paintIndicator();
  paintPanel(true);
  paintUpdateSettings();
  if (activeWhatsNew && document.querySelector('.whats-new-overlay')) {
    openWhatsNewModal(activeWhatsNew);
  }
});
