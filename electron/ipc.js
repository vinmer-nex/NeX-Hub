const { ipcMain, shell, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const session = require('./session');
const updater = require('./updater');
const { dispatch } = require('./router');
const mounts = require('./mounts');
const backend = require('./lib/backend-i18n');
const i18n = require('./i18n');

// Renderer передаёт только эти подкаталоги uploads. Всё остальное — отказ,
// иначе значение вида `..\..\AppData` уводит запись за пределы uploadsDir.
const ALLOWED_UPLOAD_FIELDS = new Set(['photos', 'files', 'avatars']);

function safeExtension(originalName) {
  const ext = path.extname(String(originalName || '')).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '';
}

function isInsideDir(root, target) {
  const rel = path.relative(root, target);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function invalidUpload(code) {
  return backend.backendError(code || 'INVALID_UPLOAD');
}

async function saveIncomingFiles(upload, paths) {
  if (!upload || !upload.field || !Array.isArray(upload.files)) return [];

  const field = String(upload.field);
  if (!ALLOWED_UPLOAD_FIELDS.has(field)) {
    throw invalidUpload('INVALID_UPLOAD_FIELD');
  }

  const dir = path.join(paths.uploadsDir, field);
  if (!isInsideDir(paths.uploadsDir, dir)) {
    throw invalidUpload();
  }

  const saved = [];

  for (const f of upload.files) {
    const originalName = String(f && f.name ? f.name : 'file');
    const ext = safeExtension(originalName);
    const filename = `${uuidv4()}${ext}`;
    const dest = path.join(dir, filename);

    if (!isInsideDir(paths.uploadsDir, dest)) {
      throw invalidUpload();
    }

    await fs.promises.mkdir(dir, { recursive: true });

    let buffer;
    if (f && f.data != null) {
      buffer = Buffer.from(f.data);
    } else {
      buffer = Buffer.alloc(0);
    }

    await fs.promises.writeFile(dest, buffer);

    saved.push({
      fieldname: field,
      filename,
      originalname: originalName,
      mimetype: (f && f.type) || 'application/octet-stream',
      size: (f && f.size != null) ? f.size : buffer.length,
      path: dest
    });
  }

  return saved;
}

// Если запрос упал (401/404/400), файлы уже записаны, но нигде не учтены —
// удаляем их, чтобы диск не забивался осиротевшими загрузками.
async function removeSavedFiles(files) {
  for (const file of files || []) {
    if (!file || !file.path) continue;
    try {
      await fs.promises.unlink(file.path);
    } catch (e) {
      // файла уже нет — нечего удалять
    }
  }
}

function registerIpc(paths) {
  ipcMain.handle('nexhub:request', async (e, payload) => {
    const { method, path: url, body, upload } = payload || {};
    const user = session.getCurrentUser();

    // Загрузки всегда требуют авторизации — не пишем файлы на диск заранее.
    if (upload && !user) {
      return { status: 401, body: backend.errorResponse('AUTH_REQUIRED') };
    }

    let files = [];
    try {
      files = upload ? await saveIncomingFiles(upload, paths) : [];
    } catch (err) {
      console.error('saveIncomingFiles error:', err);
      const uploadErr = err instanceof backend.BackendError
        ? err
        : backend.backendError('UPLOAD_FAILED');
      return {
        status: backend.getStatusCode(uploadErr),
        body: backend.toErrorBody(uploadErr)
      };
    }

    try {
      const result = await dispatch(mounts, (method || 'GET').toUpperCase(), url || '/', {
        body,
        user,
        files
      });
      // Ошибки клиента (401/404/400) означают, что файлы не были сохранены
      // в БД — удаляем их. На 5xx файлы оставляем: часть могла уже попасть
      // в базу, и удаление сделало бы записи битыми.
      if (result && result.status >= 400 && result.status < 500) {
        await removeSavedFiles(files);
      }
      return result;
    } catch (err) {
      await removeSavedFiles(files);
      if (!(err instanceof backend.BackendError)) console.error('nexhub:request error:', err);
      return {
        status: backend.getStatusCode(err),
        body: backend.toErrorBody(err)
      };
    }
  });

  ipcMain.handle('nexhub:openUpload', async (e, rel) => {
    const marker = '/uploads/';
    const str = String(rel || '');
    const idx = str.indexOf(marker);
    const relPart = idx === -1 ? str : str.slice(idx + marker.length);
    const safeRel = relPart.replace(/^[\\/]+/, '');
    if (!safeRel || safeRel.includes('..')) return backend.translateError('INVALID_UPLOAD');
    const dest = path.join(paths.uploadsDir, safeRel);
    try {
      return await shell.openPath(dest);
    } catch (err) {
      return String(err && err.message ? err.message : err);
    }
  });

  ipcMain.handle('nexhub:openLink', (e, url) => {
    return require('./browser').openLink(url);
  });

  // Нативный системный диалог выбора папки — вместо кастомной модалки.
  ipcMain.handle('nexhub:pickFolder', async (e, defaultPath) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const options = {
      title: i18n.t('native:dialog.pickFolder.title'),
      properties: ['openDirectory', 'createDirectory']
    };
    const start = typeof defaultPath === 'string' ? defaultPath.trim() : '';
    if (start) options.defaultPath = start;
    try {
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      if (!result || result.canceled || !result.filePaths || !result.filePaths.length) return null;
      return result.filePaths[0];
    } catch (err) {
      console.error('pickFolder error:', err);
      return null;
    }
  });

  // Открыть загруженный файл в браузере (мини-браузере или выбранном в настройках).
  ipcMain.handle('nexhub:openUploadInBrowser', (e, rel) => {
    const marker = '/uploads/';
    const str = String(rel || '');
    const idx = str.indexOf(marker);
    const relPart = idx === -1 ? str : str.slice(idx + marker.length);
    const safeRel = relPart.replace(/^[\\/]+/, '');
    if (!safeRel || safeRel.includes('..')) return false;

    const dest = path.join(paths.uploadsDir, safeRel);
    try {
      if (!fs.statSync(dest).isFile()) return false;
      return require('./browser').openLink(require('url').pathToFileURL(dest).toString());
    } catch (err) {
      return false;
    }
  });

  ipcMain.handle('nexhub:getDataDir', () => paths.dataDir);
  ipcMain.handle('nexhub:openDataDir', () => shell.openPath(paths.dataDir));

  ipcMain.handle('nexhub:getVersion', () => require('electron').app.getVersion());

  ipcMain.handle('nexhub:update:state', () => updater.getState());
  ipcMain.handle('nexhub:update:check', () => updater.check());
  ipcMain.handle('nexhub:update:download', () => updater.download());
  ipcMain.handle('nexhub:update:install', () => updater.install());
  ipcMain.handle('nexhub:update:openReleases', () => updater.openReleases());
  ipcMain.handle('nexhub:update:settings', () => updater.getSettings());
  ipcMain.handle('nexhub:update:set-settings', (e, patch) => updater.updateSettings(patch));
  ipcMain.handle('nexhub:update:dismiss-whats-new', () => updater.dismissWhatsNew());
}

module.exports = { registerIpc };
