const { app, BrowserWindow, ipcMain, protocol, shell } = require('electron');
const path = require('path');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

const { initPaths } = require('./paths');

let paths = null;
let mainWindow = null;

// Тот же AppUserModelID, что и в установщике: от него зависит группировка
// окна, иконка и уведомления в панели задач Windows.
if (process.platform === 'win32') {
  app.setAppUserModelId('com.nexhub.app');
}

function openExternal(url) {
  if (!url || typeof url !== 'string') return false;

  const marker = '/uploads/';
  if (url.includes(marker) && paths) {
    const idx = url.indexOf(marker);
    const rel = url.slice(idx + marker.length).replace(/^[\\/]+/, '');
    if (!rel || rel.includes('..')) return false;
    shell.openPath(path.join(paths.uploadsDir, rel));
    return true;
  }

  if (url.startsWith('http://') || url.startsWith('https://')) {
    require('./browser').openLink(url);
    return true;
  }

  return false;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0b0b0f',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  // В приложении свой интерфейс: нативное меню (File / Edit / View / Window)
  // только мешает и занимает место вверху окна.
  mainWindow.removeMenu();

  // Вместе с меню пропадают его горячие клавиши — возвращаем основные вручную.
  mainWindow.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return;
    const ctrl = input.control || input.meta;

    if (input.key === 'F12' || (ctrl && input.shift && /^[ij]$/i.test(input.key))) {
      mainWindow.webContents.toggleDevTools();
      e.preventDefault();
    } else if (ctrl && /^r$/i.test(input.key)) {
      if (input.shift) mainWindow.webContents.reloadIgnoringCache();
      else mainWindow.webContents.reload();
      e.preventDefault();
    }
  });

  mainWindow.loadURL('app://nexhub/index.html');

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('app://nexhub/index.html') || url.startsWith('app://nexhub/#')) return;
    if (openExternal(url)) e.preventDefault();
  });

  // «Закрыть» может означать «свернуть в трей» — это настройка.
  mainWindow.on('close', (e) => {
    if (app.isQuitting) return;
    try {
      if (require('./tray').shouldHideOnClose()) {
        e.preventDefault();
        mainWindow.hide();
      }
    } catch (err) {}
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    try {
      require('./browser').closeAll();
    } catch (e) {}
    try {
      require('./updater').setWindow(null);
    } catch (e) {}
  });

  return mainWindow;
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    paths = initPaths(app);

    // Язык нужен до первой отрисовки любого окна и до нативных поверхностей:
    // регистрируем IPC и стартуем загрузку каталогов до createWindow().
    require('./i18n').init().catch(function (e) {
      console.error('i18n init error:', e);
    });

    // Окно стартует сразу, а бэкенд догружается параллельно: спавн
    // renderer-процесса и инициализация модулей идут одновременно, а не
    // друг за другом. Чтобы renderer не обратился к ещё не зарегистрированным
    // IPC-хендлерам, клиент ждёт этот промис (см. api.whenReady).
    let resolveBackendReady;
    const backendReady = new Promise((resolve) => { resolveBackendReady = resolve; });
    ipcMain.handle('nexhub:when-ready', () => backendReady);

    require('./registerProtocol').register(paths, __dirname);
    createWindow();

    try {
      require('./session').restoreSession();
      require('./ipc').registerIpc(paths);
      require('./browser').register();
      require('./tray').init({
        getMainWindow: () => mainWindow,
        ensureWindow: () => createWindow()
      });
    } catch (e) {
      console.error('backend init error:', e);
    }

    try {
      require('./notifications').init({
        getMainWindow: () => mainWindow,
        ensureWindow: () => createWindow()
      });
    } catch (e) {
      console.error('notifications init error:', e);
    }

    // Резолвим всегда: даже при ошибке окно должно получить ответ,
    // иначе экран загрузки останется висеть навсегда.
    resolveBackendReady();

    try {
      require('./updater').init(mainWindow);
    } catch (e) {
      console.error('updater init error:', e);
    }

    // Локальный API/MCP стартует только если включён в настройках.
    require('./api-server').init().catch(function (e) {
      console.error('api server init error:', e);
    });

    setTimeout(() => {
      try {
        require('./controllers/projectController').warmEditorsCache();
      } catch (e) {}
    }, 1500);
  });
}

app.on('before-quit', () => {
  app.isQuitting = true;
  try {
    require('./tray').cleanup();
  } catch (e) {}
  try {
    require('./notifications').cleanup();
  } catch (e) {}
  try {
    require('./api-server').shutdown();
  } catch (e) {}
  try {
    require('./scripts/runner').stopAllSync();
  } catch (e) {}
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
