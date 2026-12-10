// Готовит папку release к пересборке.
//
// electron-builder перед упаковкой полностью очищает release/win-unpacked.
// Если приложение, собранное ранее, всё ещё запущено, Windows блокирует
// принадлежащие ему файлы (dll, exe) и сборка падает с загадочным
// "EPERM: operation not permitted, unlink ...\dxcompiler.dll".
// Поэтому здесь мы аккуратно закрываем только те процессы, которые запущены
// из release/win-unpacked (установленную версию и dev-режим не трогаем).
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

function log(msg) { console.log('[prepare-dist] ' + msg); }

function sleep(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy-wait без таймеров, чтобы скрипт оставался синхронным
  }
}

function listReleaseProcesses(releaseDir) {
  const ps = [
    "$ErrorActionPreference = 'SilentlyContinue';",
    "Get-CimInstance Win32_Process -Filter \"Name='NeX Hub.exe'\" |",
    'Select-Object ProcessId,ExecutablePath |',
    'ConvertTo-Csv -NoTypeInformation'
  ].join(' ');

  let out;
  try {
    out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true
    });
  } catch (e) {
    return [];
  }

  const prefix = path.resolve(releaseDir).toLowerCase() + path.sep;
  const result = [];
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^"(\d+)","(.*)"\s*$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const exe = (m[2] || '').replace(/\\/g, path.sep);
    if (!exe) continue;
    if ((path.resolve(exe).toLowerCase() + path.sep).startsWith(prefix)) {
      result.push({ pid, exe });
    }
  }
  return result;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return false;
  }
}

function main() {
  const releaseDir = path.resolve(__dirname, '..', 'release', 'win-unpacked');
  if (process.platform !== 'win32' || !fs.existsSync(releaseDir)) return;

  const running = listReleaseProcesses(releaseDir);
  if (running.length === 0) return;

  log('найдено запущенное приложение из release/win-unpacked (pid: ' +
    running.map(p => p.pid).join(', ') + '), закрываю…');

  for (const { pid } of running) {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T'], { stdio: 'ignore', windowsHide: true });
    } catch (e) {
      // процесс мог уже завершиться
    }
  }

  // Даём приложению несколько секунд на штатное закрытие.
  for (let i = 0; i < 20 && running.some(p => isAlive(p.pid)); i++) {
    sleep(250);
  }

  for (const { pid } of running) {
    if (!isAlive(pid)) continue;
    log('процесс ' + pid + ' не закрылся штатно, завершаю принудительно.');
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch (e) {
      // игнорируем: процесс мог завершиться сам
    }
  }

  sleep(500);
  log('готово.');
}

main();
