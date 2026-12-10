const {
  app, Tray, Menu, BrowserWindow, globalShortcut, nativeImage, screen, ipcMain
} = require('electron');
const path = require('path');
const settings = require('./app-settings');
const runner = require('./scripts/runner');
const db = require('./db');

const DEFAULT_SHORTCUT = 'CommandOrControl+Shift+Space';
const SHORTCUTS = [
  'CommandOrControl+Shift+Space',
  'CommandOrControl+Alt+Space',
  'CommandOrControl+Shift+N'
];

let tray = null;
let quickWin = null;
let pendingShow = false;
let mainWindowGetter = function() { return null; };
let ensureWindow = function() { return null; };
let registeredShortcut = null;
let shortcutError = '';
let ipcRegistered = false;

function getBool(key, fallback) {
  return settings.getBool(key, fallback);
}

function shortcut() {
  const stored = String(settings.get('quick_capture_shortcut') || '').trim();
  return SHORTCUTS.indexOf(stored) !== -1 ? stored : DEFAULT_SHORTCUT;
}

function trayIcon() {
  let image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.ico'));
  if (image.isEmpty()) {
    image = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  }
  if (image.isEmpty()) return image;
  return image.resize({ width: 16, height: 16 });
}

function projectName(projectId) {
  try {
    const row = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId);
    return row ? row.name : '';
  } catch (e) {
    return '';
  }
}

function getMainWindow() {
  const win = mainWindowGetter();
  return win && !win.isDestroyed() ? win : null;
}

function showMainWindow() {
  let win = getMainWindow();
  if (!win) {
    try { win = ensureWindow(); } catch (e) { win = null; }
  }
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function navigateMain(payload) {
  const win = getMainWindow();
  if (!win || !payload) return;
  try {
    win.webContents.send('nexhub:navigate', payload);
  } catch (e) {}
}

function openProject(payload) {
  showMainWindow();
  navigateMain(payload);
}

// Системное меню значка в трее. Electron сам рисует и позиционирует его
// средствами Windows, поэтому выглядит и ведёт себя как дефолтное ПКМ-меню.
function buildNativeMenu() {
  const active = runner.getAllActive();
  const items = [
    { label: 'Открыть NeX Hub', click: showMainWindow },
    { label: 'Быстрый захват', accelerator: shortcut(), click: showQuickCapture }
  ];

  if (active.length) {
    items.push({ type: 'separator' });
    items.push({
      label: 'Запущенные скрипты (' + active.length + ')',
      submenu: active.map(function(run) {
        const project = projectName(run.projectId);
        const title = (run.scriptName || 'Скрипт') + (project ? ' · ' + project : '');
        return {
          label: title,
          submenu: [
            {
              label: 'Открыть консоль',
              click: function() {
                openProject({ view: 'detail', projectId: run.projectId, tab: 'scripts', scriptId: run.scriptId });
              }
            },
            {
              label: 'Остановить',
              click: function() { runner.stop(run.runId); }
            }
          ]
        };
      })
    });
    items.push({
      label: 'Остановить все скрипты',
      click: function() { runner.stopAll(); }
    });
  }

  items.push({ type: 'separator' });
  items.push({
    label: 'Настройки',
    click: function() { openProject({ view: 'settings' }); }
  });
  items.push({
    label: 'Выход',
    click: function() {
      app.isQuitting = true;
      app.quit();
    }
  });

  return Menu.buildFromTemplate(items);
}

function createTray() {
  if (tray) return;
  const icon = trayIcon();
  if (!icon || icon.isEmpty()) {
    shortcutError = 'Не удалось загрузить иконку трея';
    return;
  }

  try {
    tray = new Tray(icon);
  } catch (e) {
    tray = null;
    shortcutError = 'Не удалось создать значок в трее: ' + (e.message || e);
    return;
  }

  tray.setToolTip('NeX Hub');
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
  tray.on('right-click', function() {
    try { tray.popUpContextMenu(buildNativeMenu()); } catch (e) {}
  });
}

function destroyTray() {
  if (!tray) return;
  try { tray.destroy(); } catch (e) {}
  tray = null;
}

function registerShortcut() {
  const next = shortcut();

  if (registeredShortcut && registeredShortcut !== next) {
    try { globalShortcut.unregister(registeredShortcut); } catch (e) {}
    registeredShortcut = null;
  }

  if (!getBool('quick_capture_enabled', true)) {
    if (registeredShortcut) {
      try { globalShortcut.unregister(registeredShortcut); } catch (e) {}
      registeredShortcut = null;
    }
    shortcutError = '';
    return;
  }

  if (registeredShortcut && globalShortcut.isRegistered(registeredShortcut)) return;

  shortcutError = '';
  const candidates = [next].concat(SHORTCUTS.filter(function(item) {
    return item !== next;
  }));

  for (const candidate of candidates) {
    try {
      if (globalShortcut.register(candidate, showQuickCapture)) {
        registeredShortcut = candidate;
        shortcutError = '';
        // Если основное сочетание занято, тихо переходим на свободное,
        // чтобы быстрый захват работал сразу после установки.
        if (candidate !== next) settings.set('quick_capture_shortcut', candidate);
        return;
      }
    } catch (e) {
      shortcutError = 'Не удалось назначить сочетание: ' + (e.message || e);
    }
  }

  shortcutError = shortcutError || ('Сочетания ' + SHORTCUTS.join(', ') + ' заняты другими программами');
}

function positionQuickWindow() {
  if (!quickWin) return;
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea;
    const bounds = quickWin.getBounds();
    const x = area.x + Math.max(0, Math.round((area.width - bounds.width) / 2));
    const y = area.y + Math.max(0, Math.round((area.height - bounds.height) / 2));
    quickWin.setPosition(x, y, false);
  } catch (e) {}
}

function createQuickWindow() {
  if (quickWin && !quickWin.isDestroyed()) return quickWin;

  quickWin = new BrowserWindow({
    width: 480,
    height: 462,
    minWidth: 380,
    minHeight: 300,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#0b0b0f',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'quick-capture-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  quickWin.loadURL('app://nexhub/quick-capture.html');

  quickWin.on('ready-to-show', function() {
    if (!quickWin) return;
    if (pendingShow) {
      pendingShow = false;
      positionQuickWindow();
      quickWin.show();
      quickWin.focus();
    }
  });

  quickWin.on('blur', function() {
    if (!quickWin || quickWin.isDestroyed()) return;
    if (quickWin.webContents.isDevToolsOpened()) return;
    if (app.isQuitting) return;
    quickWin.hide();
  });

  quickWin.on('close', function(e) {
    if (app.isQuitting) return;
    e.preventDefault();
    quickWin.hide();
  });

  quickWin.on('closed', function() {
    quickWin = null;
  });

  return quickWin;
}

function showQuickCapture() {
  const win = createQuickWindow();
  if (!win) return;

  if (!getMainWindow()) {
    // Приложение живёт в трее без окна — быстрый захват всё равно доступен.
  }

  positionQuickWindow();

  if (win.webContents.isLoading()) {
    pendingShow = true;
    return;
  }

  win.show();
  win.focus();
  try { win.webContents.send('quick-capture:show'); } catch (e) {}
}

function hideQuickCapture() {
  if (quickWin && !quickWin.isDestroyed()) quickWin.hide();
}

function shouldHideOnClose() {
  return getBool('tray_enabled', true) && getBool('tray_minimize_on_close', false);
}

function getState() {
  return {
    trayEnabled: getBool('tray_enabled', true),
    minimizeToTray: getBool('tray_minimize_on_close', false),
    quickCaptureEnabled: getBool('quick_capture_enabled', true),
    quickCaptureShortcut: shortcut(),
    shortcuts: SHORTCUTS.slice(),
    shortcutRegistered: !!registeredShortcut && globalShortcut.isRegistered(registeredShortcut),
    shortcutError: shortcutError,
    trayActive: !!tray
  };
}

function applySettings(patch) {
  const input = patch || {};

  if (input.trayEnabled !== undefined) settings.setBool('tray_enabled', !!input.trayEnabled);
  if (input.minimizeToTray !== undefined) settings.setBool('tray_minimize_on_close', !!input.minimizeToTray);
  if (input.quickCaptureEnabled !== undefined) settings.setBool('quick_capture_enabled', !!input.quickCaptureEnabled);
  if (input.quickCaptureShortcut !== undefined) {
    const value = String(input.quickCaptureShortcut || '').trim();
    if (SHORTCUTS.indexOf(value) !== -1) settings.set('quick_capture_shortcut', value);
  }

  configure();
  return getState();
}

function configure() {
  if (getBool('tray_enabled', true)) createTray();
  else destroyTray();

  registerShortcut();
}

function registerIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle('nexhub:quick-capture:context', function() {
    try {
      return require('./quick-capture').getContext();
    } catch (e) {
      return { user: null, projects: [], defaultProjectId: null, lastKind: 'note' };
    }
  });

  ipcMain.handle('nexhub:quick-capture:submit', function(e, payload) {
    try {
      return { ok: true, result: require('./quick-capture').submit(payload) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Не удалось сохранить' };
    }
  });

  ipcMain.handle('nexhub:quick-capture:close', function() {
    hideQuickCapture();
    return true;
  });

  ipcMain.handle('nexhub:quick-capture:open-main', function(e, payload) {
    showMainWindow();
    if (payload) navigateMain(payload);
    hideQuickCapture();
    return true;
  });

  ipcMain.handle('nexhub:desktop:state', function() { return getState(); });
  ipcMain.handle('nexhub:desktop:update', function(e, patch) { return applySettings(patch); });
}

function init(options) {
  const opts = options || {};
  if (typeof opts.getMainWindow === 'function') mainWindowGetter = opts.getMainWindow;
  if (typeof opts.ensureWindow === 'function') ensureWindow = opts.ensureWindow;

  registerIpc();
  configure();
  return getState();
}

function cleanup() {
  if (registeredShortcut) {
    try { globalShortcut.unregister(registeredShortcut); } catch (e) {}
    registeredShortcut = null;
  }
  destroyTray();
}

module.exports = {
  init,
  configure,
  getState,
  applySettings,
  shouldHideOnClose,
  showMainWindow,
  showQuickCapture,
  hideQuickCapture,
  cleanup,
  SHORTCUTS
};
