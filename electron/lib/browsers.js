const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

let cache = null;

function fileExists(file) {
  if (!file) return false;
  try {
    return fs.statSync(file).isFile();
  } catch (e) {
    return false;
  }
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fileExists(candidate)) return candidate;
  }
  return null;
}

function envDir(name, fallback) {
  return process.env[name] || fallback || '';
}

function joinIf(base, rest) {
  if (!base) return '';
  return path.join.apply(path, [base].concat(rest));
}

function findInPath(names) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = isWin
    ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];

  for (const name of names) {
    const variants = path.extname(name) ? [''] : exts.concat(['']);
    for (const dir of dirs) {
      for (const ext of variants) {
        const full = path.join(dir, name + ext);
        if (fileExists(full)) return full;
      }
    }
  }
  return null;
}

/* ============================= Windows ============================= */

function windowsCandidates() {
  const pf = envDir('ProgramFiles', 'C:\\Program Files');
  const pf86 = envDir('ProgramFiles(x86)', 'C:\\Program Files (x86)');
  const local = envDir('LOCALAPPDATA', '');
  const roaming = envDir('APPDATA', '');

  return [
    {
      id: 'chrome',
      label: 'Google Chrome',
      paths: [
        joinIf(pf, ['Google', 'Chrome', 'Application', 'chrome.exe']),
        joinIf(pf86, ['Google', 'Chrome', 'Application', 'chrome.exe']),
        joinIf(local, ['Google', 'Chrome', 'Application', 'chrome.exe'])
      ]
    },
    {
      id: 'edge',
      label: 'Microsoft Edge',
      paths: [
        joinIf(pf86, ['Microsoft', 'Edge', 'Application', 'msedge.exe']),
        joinIf(pf, ['Microsoft', 'Edge', 'Application', 'msedge.exe'])
      ]
    },
    {
      id: 'firefox',
      label: 'Mozilla Firefox',
      paths: [
        joinIf(pf, ['Mozilla Firefox', 'firefox.exe']),
        joinIf(pf86, ['Mozilla Firefox', 'firefox.exe'])
      ]
    },
    {
      id: 'brave',
      label: 'Brave',
      paths: [
        joinIf(pf, ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']),
        joinIf(pf86, ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']),
        joinIf(local, ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'])
      ]
    },
    {
      id: 'opera',
      label: 'Opera',
      paths: [
        joinIf(local, ['Programs', 'Opera', 'opera.exe']),
        joinIf(local, ['Programs', 'Opera GX', 'opera.exe']),
        joinIf(roaming, ['Opera Software', 'Opera Stable', 'opera.exe']),
        joinIf(pf, ['Opera', 'opera.exe'])
      ]
    },
    {
      id: 'vivaldi',
      label: 'Vivaldi',
      paths: [
        joinIf(local, ['Vivaldi', 'Application', 'vivaldi.exe']),
        joinIf(pf, ['Vivaldi', 'Application', 'vivaldi.exe'])
      ]
    },
    {
      id: 'yandex',
      label: 'Яндекс Браузер',
      paths: [
        joinIf(local, ['Yandex', 'YandexBrowser', 'Application', 'browser.exe']),
        joinIf(pf, ['Yandex', 'YandexBrowser', 'Application', 'browser.exe']),
        joinIf(pf86, ['Yandex', 'YandexBrowser', 'Application', 'browser.exe'])
      ]
    },
    {
      id: 'arc',
      label: 'Arc',
      paths: [
        joinIf(local, ['Programs', 'Arc', 'Arc.exe']),
        joinIf(local, ['Arc', 'Arc.exe']),
        joinIf(pf, ['Arc', 'Arc.exe'])
      ]
    },
    {
      id: 'chromium',
      label: 'Chromium',
      paths: [
        joinIf(local, ['Chromium', 'Application', 'chrome.exe']),
        joinIf(pf, ['Chromium', 'Application', 'chrome.exe'])
      ]
    }
  ];
}

function parseRegValue(output) {
  const line = String(output || '')
    .split(/\r?\n/)
    .find(function(item) { return /REG_(SZ|EXPAND_SZ)/i.test(item); });
  if (!line) return '';
  const match = line.match(/REG_(?:SZ|EXPAND_SZ)\s+(.*)$/i);
  return match ? match[1].trim() : '';
}

function parseExe(command) {
  const value = String(command || '').trim();
  if (!value) return '';
  if (value.charAt(0) === '"') {
    const end = value.indexOf('"', 1);
    return end > 1 ? value.slice(1, end) : '';
  }
  const match = value.match(/^(.+?\.exe)\b/i);
  return match ? match[1].trim() : '';
}

function expandEnv(value) {
  return String(value || '').replace(/%([^%]+)%/g, function(all, name) {
    const key = Object.keys(process.env).find(function(k) {
      return k.toLowerCase() === String(name).toLowerCase();
    });
    return key ? process.env[key] : all;
  });
}

function registryBrowserEntries() {
  const roots = [
    'HKCU\\Software\\Clients\\StartMenuInternet',
    'HKLM\\Software\\Clients\\StartMenuInternet'
  ];
  const found = [];

  for (const root of roots) {
    let listOutput;
    try {
      listOutput = execFileSync('reg', ['query', root], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000
      });
    } catch (e) {
      continue;
    }

    const keys = String(listOutput)
      .split(/\r?\n/)
      .map(function(line) { return line.trim(); })
      .filter(function(line) {
        return line.toLowerCase().indexOf(root.toLowerCase()) === 0 && line.length > root.length;
      });

    for (const key of keys) {
      let commandOutput;
      try {
        commandOutput = execFileSync('reg', ['query', key + '\\shell\\open\\command', '/ve'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000
        });
      } catch (e) {
        continue;
      }

      const exe = expandEnv(parseExe(parseRegValue(commandOutput)));
      if (!exe || !fileExists(exe)) continue;

      const name = key.split('\\').pop();
      found.push({ label: name, path: exe });
    }
  }

  return found;
}

/* ============================= macOS ============================= */

function macCandidates() {
  const home = process.env.HOME || '';
  const appDirs = ['/Applications', path.join(home, 'Applications')];

  function app(appName, binary) {
    return appDirs.map(function(dir) {
      return path.join(dir, appName, 'Contents', 'MacOS', binary);
    });
  }

  return [
    { id: 'safari', label: 'Safari', paths: app('Safari.app', 'Safari') },
    { id: 'chrome', label: 'Google Chrome', paths: app('Google Chrome.app', 'Google Chrome') },
    { id: 'edge', label: 'Microsoft Edge', paths: app('Microsoft Edge.app', 'Microsoft Edge') },
    { id: 'firefox', label: 'Mozilla Firefox', paths: app('Firefox.app', 'firefox') },
    { id: 'brave', label: 'Brave', paths: app('Brave Browser.app', 'Brave Browser') },
    { id: 'opera', label: 'Opera', paths: app('Opera.app', 'Opera') },
    { id: 'vivaldi', label: 'Vivaldi', paths: app('Vivaldi.app', 'Vivaldi') },
    { id: 'arc', label: 'Arc', paths: app('Arc.app', 'Arc') },
    { id: 'yandex', label: 'Яндекс Браузер', paths: app('Yandex.app', 'Yandex') }
  ];
}

/* ============================= Linux ============================= */

function linuxCandidates() {
  return [
    { id: 'chrome', label: 'Google Chrome', names: ['google-chrome', 'google-chrome-stable'] },
    { id: 'chromium', label: 'Chromium', names: ['chromium', 'chromium-browser'] },
    { id: 'edge', label: 'Microsoft Edge', names: ['microsoft-edge', 'microsoft-edge-stable'] },
    { id: 'firefox', label: 'Mozilla Firefox', names: ['firefox'] },
    { id: 'brave', label: 'Brave', names: ['brave-browser', 'brave'] },
    { id: 'opera', label: 'Opera', names: ['opera'] },
    { id: 'vivaldi', label: 'Vivaldi', names: ['vivaldi-stable', 'vivaldi'] },
    { id: 'yandex', label: 'Яндекс Браузер', names: ['yandex-browser', 'yandex-browser-stable'] }
  ];
}

/* ============================= Detection ============================= */

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function buildList() {
  const list = [];
  const seen = new Set();

  function add(id, label, exe) {
    if (!exe || !fileExists(exe)) return;
    const key = path.resolve(exe).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ id: id, label: label, path: exe, available: true });
  }

  if (isWin) {
    windowsCandidates().forEach(function(browser) {
      add(browser.id, browser.label, firstExisting(browser.paths));
    });

    const known = new Set(list.map(function(item) { return item.id; }));
    registryBrowserEntries().forEach(function(entry) {
      const base = slugify(entry.label) || 'browser';
      let id = 'reg-' + base;
      let counter = 2;
      while (known.has(id)) {
        id = 'reg-' + base + '-' + counter;
        counter += 1;
      }
      known.add(id);
      add(id, entry.label, entry.path);
    });
  } else if (isMac) {
    macCandidates().forEach(function(browser) {
      add(browser.id, browser.label, firstExisting(browser.paths));
    });
  } else {
    linuxCandidates().forEach(function(browser) {
      add(browser.id, browser.label, findInPath(browser.names));
    });
  }

  list.sort(function(a, b) {
    return a.label.localeCompare(b.label, 'ru');
  });

  return list;
}

function detectBrowsers(force) {
  if (cache && !force) return cache;
  cache = buildList();
  return cache;
}

function isAvailable(id) {
  const value = String(id || '');
  if (!value) return false;
  return detectBrowsers().some(function(browser) {
    return browser.id === value && browser.available;
  });
}

function getBrowser(id) {
  return detectBrowsers().find(function(browser) {
    return browser.id === String(id || '');
  }) || null;
}

function isKnownTarget(id) {
  const value = String(id || '');
  if (value === 'internal' || value === 'system') return true;
  return detectBrowsers().some(function(browser) { return browser.id === value; });
}

function openInBrowser(id, url) {
  const browser = getBrowser(id);
  if (!browser || !browser.available) return false;

  try {
    const child = spawn(browser.path, [url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.on('error', function() {});
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  detectBrowsers,
  isAvailable,
  isKnownTarget,
  getBrowser,
  openInBrowser
};
