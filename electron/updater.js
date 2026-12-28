'use strict';

// Автообновление NeX Hub через GitHub Releases.
// Работает для установленной NSIS-версии. Portable-сборка не может заменить
// сама себя, поэтому для неё показываем ссылку на страницу релизов.

const { app, shell } = require('electron');
const i18n = require('./i18n');
const appSettings = require('./app-settings');
const { updateErrorSpec, renderErrorSpec } = require('./lib/updater-errors');

const RELEASES_URL = 'https://github.com/vinmer-nex/NeX-Hub/releases/latest';
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const START_DELAY_MS = 8000;
const PROGRESS_THROTTLE_MS = 250;

const SETTING_KEYS = {
  showReleaseNotes: 'updates_show_release_notes',
  autoCheck: 'updates_auto_check',
  installOnQuit: 'updates_install_on_quit'
};

const STORAGE_KEYS = {
  lastRunVersion: 'updates_last_run_version',
  pendingNotes: 'updates_pending_notes',
  pendingVersion: 'updates_pending_version',
  pendingName: 'updates_pending_name'
};

const DEFAULT_SETTINGS = {
  showReleaseNotes: true,
  autoCheck: true,
  installOnQuit: true
};

let autoUpdater = null;
let mainWindow = null;
let initialized = false;
let checkTimer = null;
let startTimer = null;
let lastProgressAt = 0;
let errorSpec = null;
let languageListenerRegistered = false;

const state = {
  status: 'idle', // idle | dev | checking | available | downloading | downloaded | up-to-date | error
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

function isPortable() {
  return !!(process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR);
}

function snapshot() {
  return Object.assign({}, state, {
    settings: Object.assign({}, state.settings),
    whatsNew: state.whatsNew ? Object.assign({}, state.whatsNew) : null
  });
}

function sendToWindow(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return;
  contents.send('nexhub:update:event', payload);
}

function setState(patch, silent) {
  if (Object.prototype.hasOwnProperty.call(patch, 'error')) {
    if (patch.error === null || patch.error === undefined) {
      errorSpec = null;
    } else if (!errorSpec) {
      errorSpec = { raw: String(patch.error) };
    }
  }
  Object.assign(state, patch);
  if (!silent) sendToWindow(snapshot());
}

function sameVersion(a, b) {
  return String(a || '').replace(/^v/i, '') === String(b || '').replace(/^v/i, '');
}

/* ============================= Настройки ============================= */

function readSettings() {
  return {
    showReleaseNotes: appSettings.getBool(SETTING_KEYS.showReleaseNotes, DEFAULT_SETTINGS.showReleaseNotes),
    autoCheck: appSettings.getBool(SETTING_KEYS.autoCheck, DEFAULT_SETTINGS.autoCheck),
    installOnQuit: appSettings.getBool(SETTING_KEYS.installOnQuit, DEFAULT_SETTINGS.installOnQuit)
  };
}

function getSettings() {
  return Object.assign({}, state.settings);
}

function clearPending() {
  appSettings.set(STORAGE_KEYS.pendingNotes, null);
  appSettings.set(STORAGE_KEYS.pendingVersion, null);
  appSettings.set(STORAGE_KEYS.pendingName, null);
}

function storePending(info) {
  if (!info || !info.version) return;
  const version = String(info.version);
  const existingVersion = appSettings.get(STORAGE_KEYS.pendingVersion);
  if (existingVersion && !sameVersion(existingVersion, version)) {
    clearPending();
  }
  if (info.releaseNotes) appSettings.set(STORAGE_KEYS.pendingNotes, String(info.releaseNotes));
  if (info.releaseName) appSettings.set(STORAGE_KEYS.pendingName, String(info.releaseName));
  appSettings.set(STORAGE_KEYS.pendingVersion, version);
}

function bootstrapVersion() {
  const current = app.getVersion();
  state.currentVersion = current;
  const last = appSettings.get(STORAGE_KEYS.lastRunVersion);
  if (!last) {
    appSettings.set(STORAGE_KEYS.lastRunVersion, current);
    return;
  }
  if (sameVersion(last, current)) return;

  // Версия сменилась — значит приложение обновилось. Последнюю версию
  // запоминаем сразу, а примечания отдаём в renderer до закрытия окна.
  appSettings.set(STORAGE_KEYS.lastRunVersion, current);

  if (!state.settings.showReleaseNotes) {
    clearPending();
    return;
  }

  const pendingVersion = appSettings.get(STORAGE_KEYS.pendingVersion);
  const matches = !pendingVersion || sameVersion(pendingVersion, current);
  const notes = matches ? appSettings.get(STORAGE_KEYS.pendingNotes) : null;
  const releaseName = matches ? appSettings.get(STORAGE_KEYS.pendingName) : null;

  state.whatsNew = {
    version: current,
    releaseName: releaseName || null,
    notes: notes || null
  };
}

function updateSettings(patch) {
  const input = patch || {};
  if (input.showReleaseNotes !== undefined) {
    appSettings.setBool(SETTING_KEYS.showReleaseNotes, !!input.showReleaseNotes);
  }
  if (input.autoCheck !== undefined) {
    appSettings.setBool(SETTING_KEYS.autoCheck, !!input.autoCheck);
  }
  if (input.installOnQuit !== undefined) {
    appSettings.setBool(SETTING_KEYS.installOnQuit, !!input.installOnQuit);
  }
  state.settings = readSettings();

  if (autoUpdater) {
    autoUpdater.autoInstallOnAppQuit = !!state.settings.installOnQuit;
  }
  schedule();
  sendToWindow(snapshot());
  return snapshot();
}

function dismissWhatsNew() {
  state.whatsNew = null;
  clearPending();
  sendToWindow(snapshot());
  return snapshot();
}

/* ============================= Ошибки и релизы ============================= */

function normalizeNotes(info) {
  if (!info) return null;
  let notes = info.releaseNotes;
  if (Array.isArray(notes)) {
    notes = notes
      .map(function(part) {
        if (!part) return '';
        if (typeof part === 'string') return part;
        return part.note || '';
      })
      .join('\n\n');
  }
  if (typeof notes !== 'string') return null;
  notes = notes.trim();
  if (!notes) return null;
  return notes.length > 4000 ? notes.slice(0, 4000) + '…' : notes;
}

function normalizeInfo(info) {
  return {
    version: info && info.version ? String(info.version) : null,
    releaseName: info && info.releaseName ? String(info.releaseName) : null,
    releaseDate: info && info.releaseDate ? String(info.releaseDate) : null,
    releaseNotes: normalizeNotes(info)
  };
}

function mergeInfo(previous, info) {
  const next = normalizeInfo(info);
  return {
    version: next.version || previous.version,
    releaseName: next.releaseName || previous.releaseName,
    releaseDate: next.releaseDate || previous.releaseDate,
    releaseNotes: next.releaseNotes || previous.releaseNotes
  };
}

function describeError(err) {
  errorSpec = updateErrorSpec(err);
  return renderErrorSpec(errorSpec, i18n.t);
}

function localizeCurrentError() {
  if (!errorSpec) return;
  const next = renderErrorSpec(errorSpec, i18n.t);
  if (state.error === next) return;
  state.error = next;
  if (initialized) sendToWindow(snapshot());
}

function registerLanguageListener() {
  if (languageListenerRegistered) return;
  languageListenerRegistered = true;
  i18n.onChange(localizeCurrentError);
  if (typeof i18n.whenReady === 'function') {
    i18n.whenReady().then(localizeCurrentError).catch(function() {});
  }
}

function setupEvents() {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = !!state.settings.installOnQuit;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = {
    info: function() { console.log('[updater]', ...arguments); },
    warn: function() { console.warn('[updater]', ...arguments); },
    error: function() { console.error('[updater]', ...arguments); },
    debug: function() {}
  };

  autoUpdater.on('checking-for-update', function() {
    setState({ status: 'checking', error: null, version: null, releaseNotes: null });
  });

  autoUpdater.on('update-available', function(info) {
    const normalized = normalizeInfo(info);
    setState(Object.assign({
      status: 'available',
      error: null,
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      checkedAt: Date.now()
    }, normalized));

    storePending(normalized);

    try {
      require('./notifications').pushUpdate(normalized);
    } catch (e) {}
  });

  autoUpdater.on('update-not-available', function() {
    setState({
      status: 'up-to-date',
      error: null,
      version: null,
      releaseName: null,
      releaseNotes: null,
      releaseDate: null,
      checkedAt: Date.now()
    });
  });

  autoUpdater.on('download-progress', function(progress) {
    const now = Date.now();
    const percent = Math.max(0, Math.min(100, Number(progress && progress.percent) || 0));
    const finished = percent >= 100;
    if (!finished && now - lastProgressAt < PROGRESS_THROTTLE_MS) return;
    lastProgressAt = now;
    setState({
      status: 'downloading',
      percent: Math.round(percent * 10) / 10,
      transferred: Number(progress && progress.transferred) || 0,
      total: Number(progress && progress.total) || 0,
      bytesPerSecond: Number(progress && progress.bytesPerSecond) || 0,
      error: null
    });
  });

  autoUpdater.on('update-downloaded', function(info) {
    const merged = mergeInfo(state, info);
    setState(Object.assign({
      status: 'downloaded',
      percent: 100,
      error: null
    }, merged));
    storePending(merged);
  });

  autoUpdater.on('error', function(err) {
    if (state.status === 'downloading') {
      setState({
        status: 'available',
        error: describeError(err),
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0
      });
      return;
    }
    setState({ status: 'error', error: describeError(err) });
  });
}

function check() {
  if (!app.isPackaged) {
    setState({ status: 'dev', error: null, currentVersion: app.getVersion() });
    return Promise.resolve(snapshot());
  }
  if (!autoUpdater) return Promise.resolve(snapshot());
  if (state.status === 'checking' || state.status === 'downloading') {
    return Promise.resolve(snapshot());
  }
  setState({ status: 'checking', error: null });
  return autoUpdater.checkForUpdates()
    .catch(function(err) {
      if (state.status === 'checking') {
        setState({ status: 'error', error: describeError(err) });
      }
      return snapshot();
    })
    .then(function() { return snapshot(); });
}

function download() {
  if (!app.isPackaged || !autoUpdater) return Promise.resolve(snapshot());
  if (state.status !== 'available') return Promise.resolve(snapshot());

  if (state.portable) {
    openReleases();
    return Promise.resolve(snapshot());
  }

  lastProgressAt = 0;
  setState({
    status: 'downloading',
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    error: null
  });

  return autoUpdater.downloadUpdate()
    .catch(function(err) {
      setState({
        status: 'available',
        error: describeError(err),
        percent: 0,
        transferred: 0,
        total: 0,
        bytesPerSecond: 0
      });
      return snapshot();
    })
    .then(function() { return snapshot(); });
}

function install() {
  if (!app.isPackaged || !autoUpdater) return false;
  if (state.status !== 'downloaded' || state.portable) return false;
  // Тихая установка и автоматический запуск после обновления.
  setImmediate(function() {
    try {
      autoUpdater.quitAndInstall(true, true);
    } catch (err) {
      setState({ status: 'downloaded', error: describeError(err) });
    }
  });
  return true;
}

function openReleases() {
  return shell.openExternal(RELEASES_URL);
}

function stopSchedule() {
  if (startTimer) {
    clearTimeout(startTimer);
    startTimer = null;
  }
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
  }
}

function schedule() {
  stopSchedule();
  if (!app.isPackaged) return;
  if (!state.settings.autoCheck) return;
  startTimer = setTimeout(function() {
    startTimer = null;
    check();
    checkTimer = setInterval(function() {
      if (state.settings.autoCheck) check();
    }, CHECK_INTERVAL_MS);
    if (checkTimer.unref) checkTimer.unref();
  }, START_DELAY_MS);
  if (startTimer.unref) startTimer.unref();
}

function init(win) {
  registerLanguageListener();
  if (initialized) {
    if (win) mainWindow = win;
    sendToWindow(snapshot());
    return snapshot();
  }
  initialized = true;
  mainWindow = win || null;

  state.settings = readSettings();
  state.portable = isPortable();
  bootstrapVersion();

  if (!app.isPackaged) {
    state.status = 'dev';
    return snapshot();
  }

  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (err) {
    console.error('[updater] не удалось загрузить electron-updater:', err);
    state.status = 'error';
    errorSpec = { key: 'native:updater.error.moduleUnavailable' };
    state.error = renderErrorSpec(errorSpec, i18n.t);
    return snapshot();
  }

  setupEvents();
  schedule();
  return snapshot();
}

function setWindow(win) {
  mainWindow = win || null;
  if (initialized) sendToWindow(snapshot());
}

module.exports = {
  init,
  setWindow,
  check,
  download,
  install,
  getState: snapshot,
  getSettings,
  updateSettings,
  dismissWhatsNew,
  openReleases
};
