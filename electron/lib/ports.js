const { execFile } = require('child_process');

// Определение портов, которые слушают процессы запущенных скриптов.
// Работает без нативных модулей: netstat/ss/lsof + список процессов,
// чтобы по PID корневого процесса найти всех потомков (node, vite, webpack…).

const LISTENERS_TTL = 2000;
const PROCESSES_TTL = 4000;
const EXEC_TIMEOUT = 6000;
const MAX_BUFFER = 8 * 1024 * 1024;

const listenerCache = { at: 0, value: null };
const processCache = { at: 0, value: null };
const pending = new Map();

function run(file, args) {
  return new Promise(function(resolve) {
    execFile(file, args, {
      windowsHide: true,
      timeout: EXEC_TIMEOUT,
      maxBuffer: MAX_BUFFER
    }, function(err, stdout) {
      resolve(err ? '' : String(stdout || ''));
    });
  });
}

function cached(key, entry, ttl, loader) {
  const now = Date.now();
  if (entry.value && now - entry.at < ttl) return Promise.resolve(entry.value);
  if (pending.has(key)) return pending.get(key);

  const task = loader().then(function(value) {
    entry.value = value;
    entry.at = Date.now();
    return value;
  }).catch(function() {
    return entry.value || null;
  }).finally(function() {
    pending.delete(key);
  });

  pending.set(key, task);
  return task;
}

function splitAddress(value) {
  const raw = String(value || '').trim();
  if (!raw) return { address: '', port: 0 };

  const index = raw.lastIndexOf(':');
  if (index === -1) return { address: '', port: 0 };

  let address = raw.slice(0, index).trim();
  const port = parseInt(raw.slice(index + 1), 10) || 0;
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  return { address: address, port: port };
}

function addListener(map, address, port, pid) {
  if (!port || !pid) return;
  const value = String(port) + ':' + String(pid);
  if (map.has(value)) return;
  map.set(value, { address: address, port: port, pid: pid });
}

function parseWindowsNetstat(output) {
  const map = new Map();
  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 5) continue;
    if (parts[0].toUpperCase() !== 'TCP') continue;

    const local = splitAddress(parts[1]);
    const remote = splitAddress(parts[2]);
    const state = parts[3].toUpperCase();
    // Состояние на локализованной Windows может быть не «LISTENING»,
    // поэтому дополнительно опираемся на пустой удалённый порт.
    if (state.indexOf('LISTEN') !== 0 && remote.port !== 0) continue;
    if (!local.port) continue;

    const pid = parseInt(parts[4], 10) || 0;
    addListener(map, local.address, local.port, pid);
  }
  return Array.from(map.values());
}

function parseUnixSs(output) {
  const map = new Map();
  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4 || parts[0].toUpperCase() !== 'LISTEN') continue;
    const local = splitAddress(parts[3]);
    const match = /pid=(\d+)/.exec(line);
    if (!match) continue;
    addListener(map, local.address, local.port, parseInt(match[1], 10) || 0);
  }
  return Array.from(map.values());
}

function parseMacLsof(output) {
  const map = new Map();
  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    if (!line || /^COMMAND\s+/i.test(line)) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    let address = null;
    for (let i = parts.length - 1; i >= 2; i -= 1) {
      if (/[:.][0-9]+$/.test(parts[i])) {
        address = splitAddress(parts[i]);
        break;
      }
    }
    if (!address || !address.port) continue;
    const pid = parseInt(parts[1], 10) || 0;
    addListener(map, address.address, address.port, pid);
  }
  return Array.from(map.values());
}

async function loadListeners() {
  if (process.platform === 'win32') {
    let output = await run('netstat', ['-ano', '-p', 'TCP']);
    if (!output.trim()) output = await run('netstat', ['-ano']);
    return parseWindowsNetstat(output);
  }
  if (process.platform === 'darwin') {
    const output = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN']);
    return parseMacLsof(output);
  }
  const output = await run('ss', ['-ltnpH']);
  return parseUnixSs(output);
}

function parseWmicProcesses(output) {
  const parents = new Map();
  const lines = String(output || '').split(/\r?\n/);
  for (const line of lines) {
    const parts = line.trim().split(/[\s,]+/);
    if (parts.length < 2) continue;
    // Node,ParentProcessId,ProcessId
    const ppid = parseInt(parts[parts.length - 2], 10);
    const pid = parseInt(parts[parts.length - 1], 10);
    if (!pid) continue;
    parents.set(pid, ppid || 0);
  }
  return parents;
}

function parsePairs(output) {
  const parents = new Map();
  for (const line of String(output || '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = parseInt(parts[0], 10);
    const ppid = parseInt(parts[1], 10);
    if (pid) parents.set(pid, ppid || 0);
  }
  return parents;
}

async function loadProcesses() {
  if (process.platform === 'win32') {
    let output = await run('wmic', ['process', 'get', 'ProcessId,ParentProcessId', '/format:csv']);
    let parents = parseWmicProcesses(output);
    if (!parents.size) {
      output = await run('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'
      ]);
      parents = parsePairs(output);
    }
    return parents;
  }

  const output = await run('ps', ['-A', '-o', 'pid=,ppid=']);
  const parents = new Map();
  for (const line of String(output || '').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = parseInt(parts[0], 10);
    const ppid = parseInt(parts[1], 10);
    if (pid) parents.set(pid, ppid || 0);
  }
  return parents;
}

function collectTree(rootPids, parents) {
  const children = new Map();
  for (const [pid, ppid] of parents.entries()) {
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }

  const tree = new Set();
  const queue = [];
  for (const pid of rootPids) {
    const value = parseInt(pid, 10);
    if (!value || tree.has(value)) continue;
    tree.add(value);
    queue.push(value);
  }

  while (queue.length) {
    const current = queue.shift();
    const kids = children.get(current) || [];
    for (const pid of kids) {
      if (tree.has(pid)) continue;
      tree.add(pid);
      queue.push(pid);
    }
  }

  return tree;
}

function urlHost(address) {
  const value = String(address || '').trim();
  if (!value || value === '*' || value === '0.0.0.0' || value === '::' || value === '[::]') {
    return 'localhost';
  }
  if (value === '::1' || value === '127.0.0.1' || value.indexOf('127.') === 0) return 'localhost';
  return value;
}

function toPublicPort(listener) {
  const host = urlHost(listener.address);
  return {
    port: listener.port,
    address: listener.address || '0.0.0.0',
    pid: listener.pid,
    url: 'http://' + host + ':' + listener.port
  };
}

// Возвращает Map: String(rootPid) -> [{ port, address, pid, url }].
async function findPortsForRoots(rootPids) {
  const roots = Array.from(new Set((rootPids || []).map(function(pid) {
    return parseInt(pid, 10) || 0;
  }).filter(Boolean)));

  const result = new Map();
  roots.forEach(function(pid) { result.set(String(pid), []); });
  if (!roots.length) return result;

  const listeners = await cached('listeners', listenerCache, LISTENERS_TTL, loadListeners);
  if (!listeners || !listeners.length) return result;

  const parents = await cached('processes', processCache, PROCESSES_TTL, loadProcesses);
  const tree = collectTree(roots, parents || new Map());
  if (!tree.size) return result;

  // Порты могут принадлежать любому потомку. Сопоставляем их с корнем,
  // обходя дерево уже после сбора, поэтому просто проверяем всех потомков.
  for (const listener of listeners) {
    if (!tree.has(listener.pid)) continue;
    const owner = findRootOwner(listener.pid, roots, parents || new Map());
    if (!owner) continue;
    const list = result.get(String(owner));
    if (!list) continue;
    if (list.some(function(item) { return item.port === listener.port; })) continue;
    list.push(toPublicPort(listener));
  }

  result.forEach(function(list) {
    list.sort(function(a, b) { return a.port - b.port; });
  });

  return result;
}

function findRootOwner(pid, roots, parents) {
  const rootSet = new Set(roots);
  let current = pid;
  let guard = 0;
  while (current && guard < 200) {
    if (rootSet.has(current)) return current;
    current = parents.get(current) || 0;
    guard += 1;
  }
  return 0;
}

module.exports = {
  findPortsForRoots,
  parseWindowsNetstat,
  parseUnixSs,
  parseMacLsof
};
