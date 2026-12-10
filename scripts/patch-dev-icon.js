// Подменяет иконку electron.exe на иконку NeX Hub.
// Нужно только для запуска из исходников (npm start / npm run dev): Windows
// берёт иконку кнопки в панели задач из самого exe, а не из BrowserWindow,
// поэтому в dev-режиме был виден стандартный логотип Electron.
// Собранное приложение (electron-builder) получает иконку из build/icon.ico само.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const ICON = path.join(ROOT, 'build', 'icon.ico');

function log(msg) { console.log('[dev-icon] ' + msg); }

function findElectronExe() {
  const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  return fs.existsSync(exe) ? exe : null;
}

function readStamp(stampPath) {
  try {
    return JSON.parse(fs.readFileSync(stampPath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function run() {
  if (process.platform !== 'win32') return;

  if (!fs.existsSync(ICON)) {
    log('build/icon.ico не найден, пропускаю.');
    return;
  }

  const exePath = findElectronExe();
  if (!exePath) {
    log('electron.exe не найден, пропускаю.');
    return;
  }

  const iconData = fs.readFileSync(ICON);
  const iconHash = crypto.createHash('sha1').update(iconData).digest('hex');
  const stampPath = path.join(path.dirname(exePath), '.nexhub-dev-icon.json');

  const stamp = readStamp(stampPath);
  const stat = fs.statSync(exePath);
  const current = iconHash + ':' + stat.size + ':' + Math.round(stat.mtimeMs);
  if (stamp && stamp.signature === current) return; // уже пропатчено

  let PELib;
  let ResEdit;
  try {
    // pe-library и resedit приходят вместе с electron-builder.
    PELib = require('pe-library');
    ResEdit = require('resedit');
  } catch (e) {
    log('модули pe-library/resedit не найдены — останется стандартная иконка Electron.');
    return;
  }

  log('ставлю иконку NeX Hub на electron.exe...');
  try {
    const exe = PELib.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
    const res = PELib.NtExecutableResource.from(exe);

    const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
    if (!groups.length) {
      log('в electron.exe нет группы иконок, пропускаю.');
      return;
    }

    const target = groups[0];
    const iconFile = ResEdit.Data.IconFile.from(iconData);
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      target.id,
      target.lang,
      iconFile.icons.map((item) => item.data)
    );
    res.outputResource(exe);

    fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  } catch (e) {
    if (e && (e.code === 'EBUSY' || e.code === 'EPERM')) {
      log('electron.exe занят запущенным приложением — закройте его и запустите снова.');
      return;
    }
    log('не удалось пропатчить electron.exe: ' + (e && e.message));
    return;
  }

  const after = fs.statSync(exePath);
  fs.writeFileSync(
    stampPath,
    JSON.stringify({ signature: iconHash + ':' + after.size + ':' + Math.round(after.mtimeMs) }, null, 2)
  );
  log('готово.');
}

run();
