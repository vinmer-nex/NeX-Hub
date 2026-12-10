const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { BrowserWindow } = require('electron');
const { v4: uuidv4 } = require('uuid');
const shells = require('../lib/shells');
const portsLib = require('../lib/ports');

const MAX_COMMAND_LENGTH = 4000;
const MAX_OUTPUT_BYTES = 512 * 1024;

const runs = new Map();
const scriptRuns = new Map();
const runWaiters = new Map();
// Разовые команды, введённые прямо в консоль. Держим отдельно, чтобы они
// не попадали в списки запущенных скриптов и не мешали статусам проекта.
const consoleRuns = new Map();
// Долгоживущие терминалы (по одному на скрипт): cd и переменные окружения
// сохраняются между командами.
const terminals = new Map();

function runKey(projectId, scriptId) {
  return String(projectId) + ':' + String(scriptId);
}

function emit(payload) {
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    try {
      if (!win.isDestroyed()) win.webContents.send('nexhub:script:event', payload);
    } catch (e) {}
  }

  // Уведомление о завершении скрипта. Модуль подключается лениво, чтобы не
  // создавать циклическую зависимость runner → notifications → session → runner.
  if (payload && payload.type === 'exit') {
    try { require('../notifications').handleScriptEvent(payload); } catch (e) {}
  }
}

function parseEnv(raw) {
  if (!raw) return {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveCwd(project, workdir) {
  const root = path.resolve(project.folder_path || '');
  let stat;
  try { stat = fs.statSync(root); } catch (e) { stat = null; }
  if (!stat || !stat.isDirectory()) {
    const err = new Error('Папка проекта не найдена. Выберите её заново во вкладке «Файлы».');
    err.code = 'FOLDER_MISSING';
    throw err;
  }

  const rel = String(workdir || '').trim();
  if (rel && path.isAbsolute(rel)) {
    const err = new Error('Рабочая папка должна быть относительной');
    err.code = 'INVALID_WORKDIR';
    throw err;
  }

  const target = path.resolve(root, rel || '.');
  if (!isInside(root, target)) {
    const err = new Error('Рабочая папка выходит за пределы папки проекта');
    err.code = 'INVALID_WORKDIR';
    throw err;
  }

  let targetStat;
  try { targetStat = fs.statSync(target); } catch (e) { targetStat = null; }
  if (!targetStat || !targetStat.isDirectory()) {
    const err = new Error('Рабочая папка «' + rel + '» не существует');
    err.code = 'INVALID_WORKDIR';
    throw err;
  }

  return target;
}

function buildEnv(project, script, kind) {
  const env = { ...process.env };
  const custom = parseEnv(script.env);
  for (const key of Object.keys(custom)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const value = custom[key];
    if (value === null || value === undefined) continue;
    env[key] = String(value);
  }

  env.NEXHUB_PROJECT_ID = String(project.id || '');
  env.NEXHUB_PROJECT_NAME = String(project.name || '');
  env.NEXHUB_SCRIPT_ID = String(script.id || '');
  env.NEXHUB_SCRIPT_NAME = String(script.name || '');

  if (kind === 'bash' && !env.LANG) env.LANG = 'C.UTF-8';
  return env;
}

function emitChunk(run, type, chunk) {
  if (run.truncated) return;
  const eventType = run.console ? 'console_' + type : type;
  const size = Buffer.byteLength(chunk);
  if (run.outputBytes + size > MAX_OUTPUT_BYTES) {
    run.truncated = true;
    const left = Math.max(0, MAX_OUTPUT_BYTES - run.outputBytes);
    if (left > 0) {
      emit({
        type: eventType,
        runId: run.runId,
        projectId: run.projectId,
        scriptId: run.scriptId,
        chunk: chunk.slice(0, left)
      });
      run.outputBytes += left;
    }
    emit({
      type: run.console ? 'console_stdout' : 'stdout',
      runId: run.runId,
      projectId: run.projectId,
      scriptId: run.scriptId,
      chunk: '\n[вывод обрезан: превышен лимит ' + Math.round(MAX_OUTPUT_BYTES / 1024) + ' КБ]\n'
    });
    return;
  }
  run.outputBytes += size;
  emit({
    type: eventType,
    runId: run.runId,
    projectId: run.projectId,
    scriptId: run.scriptId,
    chunk: chunk
  });
}

function finish(run, code, signal) {
  if (run.finished) return;
  run.finished = true;

  if (run.console) {
    consoleRuns.delete(run.runId);
    emit({
      type: 'console_exit',
      runId: run.runId,
      projectId: run.projectId,
      scriptId: run.scriptId,
      code: code == null ? null : code,
      signal: signal || null,
      stopped: !!run.stopping,
      durationMs: Date.now() - run.startedAt
    });
    return;
  }

  runs.delete(run.runId);
  if (scriptRuns.get(run.key) === run.runId) scriptRuns.delete(run.key);

  emit({
    type: 'exit',
    runId: run.runId,
    projectId: run.projectId,
    scriptId: run.scriptId,
    code: code == null ? null : code,
    signal: signal || null,
    stopped: !!run.stopping,
    durationMs: Date.now() - run.startedAt
  });

  const waiters = runWaiters.get(run.runId);
  if (waiters) {
    runWaiters.delete(run.runId);
    waiters.forEach(function(resolve) { resolve(); });
  }
}

function killTree(runId) {
  const run = runs.get(runId) || consoleRuns.get(runId);
  if (!run || run.finished) return false;
  run.stopping = true;

  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(run.child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      }).on('error', function() {});
    } catch (e) {}
  } else {
    try {
      process.kill(-run.child.pid, 'SIGTERM');
    } catch (e) {
      try { run.child.kill('SIGTERM'); } catch (e2) {}
    }
    const timer = setTimeout(function() {
      try { process.kill(-run.child.pid, 'SIGKILL'); } catch (e) {}
    }, 3000);
    if (timer.unref) timer.unref();
  }

  return true;
}

function start(project, script, options) {
  if (!project || !project.id) throw new Error('Проект не найден');
  if (!script || !script.id) throw new Error('Скрипт не найден');
  if (!project.folder_path) {
    const err = new Error('У проекта не выбрана папка');
    err.code = 'FOLDER_MISSING';
    throw err;
  }

  const command = String(script.command || '').trim();
  if (!command) {
    const err = new Error('Команда скрипта пуста');
    err.code = 'INVALID_COMMAND';
    throw err;
  }
  if (command.length > MAX_COMMAND_LENGTH) {
    const err = new Error('Команда слишком длинная (максимум ' + MAX_COMMAND_LENGTH + ' символов)');
    err.code = 'INVALID_COMMAND';
    throw err;
  }

  const key = runKey(project.id, script.id);
  const existing = scriptRuns.get(key);
  if (existing) {
    const err = new Error('Скрипт уже запущен');
    err.code = 'ALREADY_RUNNING';
    err.runId = existing;
    throw err;
  }

  const cwd = resolveCwd(project, script.workdir);
  const scriptShell = String(script.shell || '').trim();
  const defaultShell = options && options.defaultShell ? String(options.defaultShell) : 'auto';
  const shellId = scriptShell && scriptShell !== 'auto' ? scriptShell : defaultShell;
  const invocation = shells.buildInvocation(shellId, command);
  const env = buildEnv(project, script, invocation.kind);

  let child;
  try {
    child = spawn(invocation.file, invocation.args, {
      cwd: cwd,
      env: env,
      windowsHide: true,
      detached: process.platform !== 'win32'
    });
  } catch (e) {
    const err = new Error('Не удалось запустить оболочку: ' + (e.message || e));
    err.code = 'SPAWN_FAILED';
    throw err;
  }

  const runId = uuidv4();
  const run = {
    runId: runId,
    key: key,
    projectId: project.id,
    scriptId: script.id,
    scriptName: script.name || '',
    command: command,
    shell: invocation.id,
    shellLabel: invocation.label,
    shellPath: invocation.path,
    cwd: cwd,
    child: child,
    startedAt: Date.now(),
    outputBytes: 0,
    truncated: false,
    stopping: false,
    finished: false
  };

  runs.set(runId, run);
  scriptRuns.set(key, runId);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', function(chunk) { emitChunk(run, 'stdout', chunk); });
  child.stderr.on('data', function(chunk) { emitChunk(run, 'stderr', chunk); });

  child.on('error', function(err) {
    if (run.finished) return;
    emit({
      type: 'error',
      runId: run.runId,
      projectId: run.projectId,
      scriptId: run.scriptId,
      message: 'Не удалось запустить процесс: ' + (err.message || err)
    });
    finish(run, null, null);
  });

  child.on('close', function(code, signal) {
    finish(run, code, signal);
  });

  emit({
    type: 'started',
    runId: runId,
    projectId: project.id,
    scriptId: script.id,
    scriptName: run.scriptName,
    command: command,
    shell: invocation.id,
    shellLabel: invocation.label,
    shellPath: invocation.path,
    cwd: cwd,
    startedAt: run.startedAt
  });

  return {
    runId: runId,
    shell: invocation.id,
    shellLabel: invocation.label,
    shellPath: invocation.path,
    cwd: cwd
  };
}

// ===== Встроенный терминал =====

function terminalKey(projectId, scriptId) {
  return String(projectId) + ':' + String(scriptId || 'default');
}

function terminalCwdQuery(kind) {
  if (kind === 'cmd') return 'echo __NEXHUB_CWD__%CD%';
  if (kind === 'powershell') return 'Write-Output ("__NEXHUB_CWD__" + (Get-Location).Path)';
  return 'echo __NEXHUB_CWD__$PWD';
}

function terminalEol(kind) {
  return kind === 'bash' ? '\n' : '\r\n';
}

function emitTerminalChunk(term, type, chunk) {
  if (term.truncated) return;
  const size = Buffer.byteLength(chunk);
  if (term.outputBytes + size > MAX_OUTPUT_BYTES) {
    term.truncated = true;
    const left = Math.max(0, MAX_OUTPUT_BYTES - term.outputBytes);
    if (left > 0) {
      emit({
        type: 'console_' + type,
        runId: term.runId,
        projectId: term.projectId,
        scriptId: term.scriptId,
        chunk: chunk.slice(0, left),
        terminal: true,
        shellKind: term.kind
      });
      term.outputBytes += left;
    }
    emit({
      type: 'console_stdout',
      runId: term.runId,
      projectId: term.projectId,
      scriptId: term.scriptId,
      chunk: '\n[вывод обрезан: превышен лимит ' + Math.round(MAX_OUTPUT_BYTES / 1024) + ' КБ]\n',
      terminal: true,
      shellKind: term.kind
    });
    return;
  }
  term.outputBytes += size;
  emit({
    type: 'console_' + type,
    runId: term.runId,
    projectId: term.projectId,
    scriptId: term.scriptId,
    chunk: chunk,
    terminal: true,
    shellKind: term.kind
  });
}

function finishTerminal(term, code, signal) {
  if (term.finished) return;
  term.finished = true;

  if (terminals.get(term.key) === term) terminals.delete(term.key);

  emit({
    type: 'console_exit',
    runId: term.runId,
    projectId: term.projectId,
    scriptId: term.scriptId,
    code: code == null ? null : code,
    signal: signal || null,
    stopped: !!term.stopping,
    durationMs: Date.now() - term.startedAt,
    terminal: true,
    shellKind: term.kind
  });
}

function killChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      }).on('error', function() {});
    } catch (e) {}
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch (e) {
      try { child.kill('SIGTERM'); } catch (e2) {}
    }
    const timer = setTimeout(function() {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (e) {}
    }, 3000);
    if (timer.unref) timer.unref();
  }
}

// ===== Папка проекта как песочница =====

function normalizePathForCompare(value) {
  let result = path.resolve(String(value || ''));
  if (process.platform === 'win32') result = result.toLowerCase();
  if (result.length > 1 && (result.endsWith(path.sep) || result.endsWith('/'))) {
    result = result.slice(0, -1);
  }
  return result;
}

// true, если target лежит внутри root (или совпадает с ним).
function isInsideFolder(root, target) {
  if (!root || !target) return true;
  const base = normalizePathForCompare(root);
  const value = normalizePathForCompare(target);
  if (value === base) return true;
  return value.indexOf(base + path.sep) === 0 || value.indexOf(base + '/') === 0;
}

const NAV_PREFIX_RE = /^\s*(cd|chdir|pushd|popd|set-location|sl|push-location|pop-location)(?=$|[\s/.;\\])/i;

// Разбивает командную строку на части по &&, ||, &, | и ;, не трогая
// содержимое кавычек. Нужно, чтобы проверять каждый переход по папкам.
function splitCommandSegments(command) {
  const text = String(command || '');
  const segments = [];
  let current = '';
  let quote = '';

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '&' || ch === '|' || ch === ';') {
      const skip = (ch === '&' && text[i + 1] === '&') || (ch === '|' && text[i + 1] === '|');
      segments.push(current);
      current = '';
      if (skip) i += 1;
      continue;
    }
    current += ch;
  }

  segments.push(current);
  return segments;
}

function stripQuotes(value) {
  let result = String(value == null ? '' : value).trim();
  while (result.length > 1) {
    const first = result[0];
    const last = result[result.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      result = result.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return result;
}

function parseNavigationTarget(command) {
  const text = String(command || '');
  const match = NAV_PREFIX_RE.exec(text);
  if (!match) return null;

  let rest = text.slice(match[0].length).trim();
  rest = rest.replace(/^-(?:literal)?path\b/i, '').trim();
  rest = rest.replace(/^\/d\b/i, '').trim();

  return { word: match[1].toLowerCase(), target: rest };
}

function terminalCdCommand(kind, dir) {
  const clean = String(dir).replace(/"/g, '');
  if (kind === 'powershell') return 'Set-Location -LiteralPath "' + clean + '"';
  if (kind === 'bash') return 'cd "' + clean.replace(/\\/g, '/') + '"';
  return 'cd /d "' + clean + '"';
}

function terminalKindFor(options) {
  const opts = options || {};
  const requested = String(opts.shell || '').trim();
  const fallback = opts.defaultShell ? String(opts.defaultShell) : 'auto';
  let shellId = requested && requested !== 'auto' ? requested : fallback;
  if (!shellId || shellId === 'auto') shellId = shells.getDefaultShellId();
  const shell = shells.getShell(shellId);
  return shell ? shell.kind : (process.platform === 'win32' ? 'cmd' : 'bash');
}

// Git Bash сообщает путь в POSIX-виде (/c/Users/...), а корень проекта хранится
// как C:\Users\... Приводим оба к одному виду перед сравнением.
function shellPathToWindows(value) {
  const text = String(value == null ? '' : value).trim();
  if (process.platform !== 'win32') return text;
  const mnt = /^\/(?:mnt\/)?([a-zA-Z])\/(.*)$/.exec(text);
  if (mnt) return mnt[1].toUpperCase() + ':\\' + mnt[2].replace(/\//g, '\\');
  const drive = /^\/([a-zA-Z])$/.exec(text);
  if (drive) return drive[1].toUpperCase() + ':\\';
  return text;
}

function normalizeNavPath(kind, value) {
  const text = stripQuotes(value);
  if (process.platform === 'win32' && kind === 'bash') return shellPathToWindows(text);
  return text;
}

function denyNavigation(reason, root) {
  return {
    blocked: true,
    message: reason + ' Доступна только папка проекта: ' + root
  };
}

// Проверяет один переход (cd, pushd, set-location…). Возвращает
// { blocked, message } либо { blocked: false, resolved }.
function validateNavSegment(nav, cwd, root, kind) {
  const word = nav.word;
  const target = normalizeNavPath(kind, nav.target);

  // popd / pop-location возвращают в ранее сохранённую папку, которая тоже
  // проходила проверку, поэтому их без аргумента разрешаем.
  if (!target) {
    if (word === 'popd' || word === 'pop-location') return { blocked: false };
    // В cmd «cd» без аргумента печатает каталог, а «pushd» меняет местами
    // текущую папку и вершину стека — там только папки проекта.
    if (kind === 'cmd' && (word === 'cd' || word === 'chdir' || word === 'pushd')) {
      return { blocked: false };
    }
    return denyNavigation('Переход в домашнюю папку запрещён.', root);
  }

  if (target === '-' || target.indexOf('~') === 0) {
    return denyNavigation('Сокращённые пути запрещены.', root);
  }
  if (/^[\\/]{2}/.test(target)) {
    return denyNavigation('Сетевые пути запрещены.', root);
  }
  if (target.indexOf('%') !== -1 || target.indexOf('$') !== -1) {
    return denyNavigation('Переменные окружения в пути запрещены.', root);
  }
  if (process.platform === 'win32' && /^[a-zA-Z]:(?![\\/])/.test(target)) {
    return denyNavigation('Пути относительно диска запрещены.', root);
  }

  let resolved;
  if (process.platform === 'win32' && /^[\\/](?![\\/])/.test(target)) {
    // Путь от корня диска, на котором лежит проект (cd \sub, cd /sub).
    const driveRoot = path.parse(path.resolve(root)).root;
    resolved = path.resolve(driveRoot, target.replace(/^[\\/]+/, ''));
  } else if (path.isAbsolute(target) || /^[a-zA-Z]:[\\/]/.test(target)) {
    resolved = path.resolve(target);
  } else {
    const base = cwd && isInsideFolder(root, cwd) ? cwd : root;
    resolved = path.resolve(base, target);
  }

  if (!isInsideFolder(root, resolved)) {
    return denyNavigation('Выход за пределы папки проекта запрещён (' + resolved + ').', root);
  }

  return { blocked: false, resolved: resolved };
}

// Не даём терминалу уйти из папки проекта. Проверяем каждый переход в
// цепочке команд. Возвращает { blocked, message, resolved }.
function validateNavigation(command, cwd, root, kind) {
  const segments = splitCommandSegments(command);
  let current = cwd;
  let changed = false;

  for (let i = 0; i < segments.length; i += 1) {
    const nav = parseNavigationTarget(segments[i]);
    if (!nav) continue;

    const result = validateNavSegment(nav, current, root, kind);
    if (result.blocked) return result;
    if (result.resolved) {
      current = result.resolved;
      changed = true;
    }
  }

  return { blocked: false, resolved: changed ? current : undefined };
}

// После каждой команды оболочка сообщает текущую папку. Если она оказалась
// снаружи (pushd, junction и т.п.) — сразу возвращаем терминал в проект.
function trackTerminalCwd(term, chunk) {
  let buffer = String(term.cwdBuffer || '') + String(chunk || '');
  const lastNewline = Math.max(buffer.lastIndexOf('\n'), buffer.lastIndexOf('\r'));

  if (lastNewline === -1) {
    // Маркер ещё не дописан — ждём следующий чанк.
    if (buffer.length > 4096) buffer = buffer.slice(-4096);
    term.cwdBuffer = buffer;
    return;
  }

  const complete = buffer.slice(0, lastNewline + 1);
  term.cwdBuffer = buffer.slice(lastNewline + 1).slice(-4096);

  const re = /__NEXHUB_CWD__([^\r\n]*)/g;
  let match;
  let last = '';

  while ((match = re.exec(complete))) {
    const value = match[1].trim();
    if (value) last = value;
  }
  if (!last) return;

  const cwd = normalizeNavPath(term.kind, last);
  term.cwd = cwd;
  term.cwdFresh = true;

  if (!term.root || isInsideFolder(term.root, cwd)) return;

  term.cwd = term.root;
  term.cwdFresh = true;
  const eol = terminalEol(term.kind);
  try {
    term.child.stdin.write(terminalCdCommand(term.kind, term.root) + eol);
    term.child.stdin.write(terminalCwdQuery(term.kind) + eol);
  } catch (e) {}
  emitTerminalChunk(term, 'stderr', '\nВыход за пределы папки проекта запрещён. Терминал возвращён в ' + term.root + '\n');
}

function ensureTerminal(project, options) {
  const opts = options || {};
  const key = terminalKey(project.id, opts.scriptId);

  const existing = terminals.get(key);
  if (existing && !existing.finished) {
    return existing;
  }

  const cwd = resolveCwd(project, opts.workdir);
  const requestedShell = String(opts.shell || '').trim();
  const defaultShell = opts.defaultShell ? String(opts.defaultShell) : 'auto';
  const shellId = requestedShell && requestedShell !== 'auto' ? requestedShell : defaultShell;
  const invocation = shells.buildTerminalInvocation(shellId);
  const env = buildEnv(project, { env: {} }, invocation.kind);

  let child;
  try {
    child = spawn(invocation.file, invocation.args, {
      cwd: cwd,
      env: env,
      windowsHide: true,
      detached: process.platform !== 'win32'
    });
  } catch (e) {
    const err = new Error('Не удалось запустить оболочку: ' + (e.message || e));
    err.code = 'SPAWN_FAILED';
    throw err;
  }

  const term = {
    runId: uuidv4(),
    key: key,
    projectId: project.id,
    scriptId: opts.scriptId ? String(opts.scriptId) : null,
    command: '',
    kind: invocation.kind,
    shell: invocation.id,
    shellLabel: invocation.label,
    shellPath: invocation.path,
    cwd: cwd,
    child: child,
    startedAt: Date.now(),
    outputBytes: 0,
    truncated: false,
    stopping: false,
    finished: false,
    console: true,
    terminal: true,
    root: project.folder_path ? String(project.folder_path) : ''
  };

  terminals.set(key, term);

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', function(chunk) {
    trackTerminalCwd(term, chunk);
    emitTerminalChunk(term, 'stdout', chunk);
  });
  child.stderr.on('data', function(chunk) { emitTerminalChunk(term, 'stderr', chunk); });

  // Оболочка может закрыться (exit) между командами — запись в stdin тогда
  // ругается EPIPE, это не должно ронять процесс.
  if (child.stdin) {
    child.stdin.on('error', function() {});
  }

  child.on('error', function(err) {
    if (term.finished) return;
    emitTerminalChunk(term, 'stderr', 'Не удалось запустить процесс: ' + (err.message || err) + '\n');
    finishTerminal(term, null, null);
  });

  child.on('close', function(code, signal) {
    finishTerminal(term, code, signal);
  });

  // PowerShell в режиме -Command - не выставляет UTF-8 сам.
  if (invocation.kind === 'powershell') {
    try {
      child.stdin.write('[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8;' + terminalEol('powershell'));
    } catch (e) {}
  }

  emit({
    type: 'console_session',
    runId: term.runId,
    projectId: term.projectId,
    scriptId: term.scriptId,
    shell: invocation.id,
    shellLabel: invocation.label,
    shellPath: invocation.path,
    cwd: cwd,
    startedAt: term.startedAt,
    terminal: true,
    shellKind: term.kind
  });

  return term;
}

// Отправляет строку в терминал выбранного скрипта. Терминал создаётся при
// первой команде и живёт до сброса/выхода оболочки.
function sendConsoleCommand(project, options) {
  if (!project || !project.id) throw new Error('Проект не найден');
  if (!project.folder_path) {
    const err = new Error('У проекта не выбрана папка');
    err.code = 'FOLDER_MISSING';
    throw err;
  }

  const opts = options || {};
  const command = String(opts.command || '').trim();
  if (!command) {
    const err = new Error('Команда пуста');
    err.code = 'INVALID_COMMAND';
    throw err;
  }
  if (command.length > MAX_COMMAND_LENGTH) {
    const err = new Error('Команда слишком длинная (максимум ' + MAX_COMMAND_LENGTH + ' символов)');
    err.code = 'INVALID_COMMAND';
    throw err;
  }

  const existing = terminals.get(terminalKey(project.id, opts.scriptId));
  const activeTerm = existing && !existing.finished ? existing : null;
  const root = String(project.folder_path);
  const cwdForGuard = activeTerm && activeTerm.cwd
    ? activeTerm.cwd
    : resolveCwd(project, opts.workdir);
  const kind = activeTerm ? activeTerm.kind : terminalKindFor(opts);

  // Из выбранной папки проекта выходить нельзя: проверяем cd/chdir/pushd и т.п.
  const guard = validateNavigation(command, cwdForGuard, root, kind);
  if (guard.blocked) {
    const scriptId = opts.scriptId ? String(opts.scriptId) : null;
    emit({
      type: 'console_command',
      runId: activeTerm ? activeTerm.runId : null,
      projectId: project.id,
      scriptId: scriptId,
      command: command,
      cwd: cwdForGuard,
      terminal: true,
      shellKind: activeTerm ? activeTerm.kind : null
    });
    emit({
      type: 'console_stderr',
      runId: activeTerm ? activeTerm.runId : null,
      projectId: project.id,
      scriptId: scriptId,
      chunk: guard.message + '\n',
      terminal: true,
      shellKind: activeTerm ? activeTerm.kind : null
    });
    return {
      runId: activeTerm ? activeTerm.runId : null,
      cwd: cwdForGuard,
      terminal: true,
      blocked: true,
      message: guard.message
    };
  }

  const term = ensureTerminal(project, opts);
  term.root = root;
  const promptCwd = term.cwd;

  // Оптимистично обновляем папку, чтобы следующая команда в цепочке
  // (cd client, затем cd ..) считалась от нового каталога, не дожидаясь echo.
  if (guard.resolved && isInsideFolder(root, guard.resolved)) {
    term.cwd = guard.resolved;
    term.cwdFresh = true;
  }

  emit({
    type: 'console_command',
    runId: term.runId,
    projectId: term.projectId,
    scriptId: term.scriptId,
    command: command,
    cwd: promptCwd,
    terminal: true,
    shellKind: term.kind
  });

  const eol = terminalEol(term.kind);
  try {
    term.child.stdin.write(command + eol);
    // После каждой команды уточняем рабочую папку — клиент обновит приглашение.
    term.child.stdin.write(terminalCwdQuery(term.kind) + eol);
  } catch (e) {
    const err = new Error('Терминал недоступен: ' + (e.message || e));
    err.code = 'SPAWN_FAILED';
    throw err;
  }

  return {
    runId: term.runId,
    shell: term.shell,
    shellLabel: term.shellLabel,
    shellPath: term.shellPath,
    cwd: term.cwd,
    terminal: true
  };
}

function stopTerminal(projectId, scriptId) {
  const key = terminalKey(projectId, scriptId);
  const term = terminals.get(key);
  if (!term || term.finished) return false;

  term.stopping = true;
  terminals.delete(key);
  killChildTree(term.child);
  return true;
}

function waitForRunEnd(runId, timeoutMs) {
  return new Promise(function(resolve) {
    if (!runs.has(runId)) {
      resolve();
      return;
    }

    let settled = false;
    let timer = null;

    function finishWait() {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);

      const current = runWaiters.get(runId);
      if (current) {
        const index = current.indexOf(finishWait);
        if (index !== -1) current.splice(index, 1);
        if (!current.length) runWaiters.delete(runId);
      }

      resolve();
    }

    const waiters = runWaiters.get(runId) || [];
    waiters.push(finishWait);
    runWaiters.set(runId, waiters);

    timer = setTimeout(finishWait, timeoutMs || 5000);
    if (timer.unref) timer.unref();
  });
}

async function restart(project, script, options) {
  if (!project || !project.id) throw new Error('Проект не найден');
  if (!script || !script.id) throw new Error('Скрипт не найден');

  const key = runKey(project.id, script.id);
  const runId = scriptRuns.get(key);

  if (runId) {
    const wait = waitForRunEnd(runId, 8000);
    killTree(runId);
    await wait;

    if (isRunning(project.id, script.id)) {
      const err = new Error('Не удалось остановить скрипт для перезапуска');
      err.code = 'STOP_TIMEOUT';
      throw err;
    }
  }

  return start(project, script, options);
}

function stop(runId) {
  return killTree(runId);
}

function stopScript(projectId, scriptId) {
  const runId = scriptRuns.get(runKey(projectId, scriptId));
  return runId ? killTree(runId) : false;
}

function stopProject(projectId) {
  let count = 0;
  for (const [runId, run] of runs) {
    if (run.projectId === projectId && killTree(runId)) count++;
  }
  for (const [runId, run] of consoleRuns) {
    if (run.projectId === projectId && killTree(runId)) count++;
  }
  for (const term of Array.from(terminals.values())) {
    if (term.projectId === projectId && stopTerminal(projectId, term.scriptId)) count++;
  }
  return count;
}

function stopAll() {
  let count = 0;
  for (const runId of Array.from(runs.keys())) {
    if (killTree(runId)) count++;
  }
  for (const runId of Array.from(consoleRuns.keys())) {
    if (killTree(runId)) count++;
  }
  for (const term of Array.from(terminals.values())) {
    if (stopTerminal(term.projectId, term.scriptId)) count++;
  }
  return count;
}

function stopAllSync() {
  for (const run of runs.values()) {
    if (!run.child || !run.child.pid) continue;
    run.stopping = true;
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(run.child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
      } catch (e) {}
    } else {
      try { process.kill(-run.child.pid, 'SIGKILL'); } catch (e) {}
    }
  }
  runs.clear();
  scriptRuns.clear();

  for (const run of consoleRuns.values()) {
    if (!run.child || !run.child.pid) continue;
    run.stopping = true;
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(run.child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
      } catch (e) {}
    } else {
      try { process.kill(-run.child.pid, 'SIGKILL'); } catch (e) {}
    }
  }
  consoleRuns.clear();

  for (const term of terminals.values()) {
    if (!term.child || !term.child.pid) continue;
    term.stopping = true;
    if (process.platform === 'win32') {
      try {
        spawnSync('taskkill', ['/pid', String(term.child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
      } catch (e) {}
    } else {
      try { process.kill(-term.child.pid, 'SIGKILL'); } catch (e) {}
    }
  }
  terminals.clear();
}

function getRunId(projectId, scriptId) {
  return scriptRuns.get(runKey(projectId, scriptId)) || null;
}

function isRunning(projectId, scriptId) {
  return !!getRunId(projectId, scriptId);
}

function toActiveRun(run) {
  return {
    runId: run.runId,
    projectId: run.projectId,
    scriptId: run.scriptId,
    scriptName: run.scriptName,
    command: run.command,
    shell: run.shell,
    shellLabel: run.shellLabel,
    startedAt: run.startedAt
  };
}

function getActive(projectId) {
  const out = [];
  for (const run of runs.values()) {
    if (run.projectId !== projectId) continue;
    out.push(toActiveRun(run));
  }
  return out;
}

function getAllActive() {
  return Array.from(runs.values()).map(toActiveRun);
}

// Порты, которые слушают процессы запущенных скриптов проекта.
// Учитываем и долгоживущие терминалы: команда вроде `npm run dev`, введённая
// вручную, тоже может открыть dev-сервер.
async function getPorts(projectId) {
  const targets = [];

  for (const run of runs.values()) {
    if (run.projectId !== projectId || run.finished) continue;
    if (!run.child || !run.child.pid) continue;
    targets.push({
      pid: run.child.pid,
      scriptId: run.scriptId,
      runId: run.runId,
      scriptName: run.scriptName || ''
    });
  }

  for (const term of terminals.values()) {
    if (term.projectId !== projectId || term.finished || !term.scriptId) continue;
    if (!term.child || !term.child.pid) continue;
    targets.push({
      pid: term.child.pid,
      scriptId: term.scriptId,
      runId: term.runId,
      scriptName: ''
    });
  }

  if (!targets.length) return [];

  const byRoot = await portsLib.findPortsForRoots(targets.map(function(item) {
    return item.pid;
  }));

  const byScript = new Map();
  for (const target of targets) {
    const ports = byRoot.get(String(target.pid)) || [];
    if (!ports.length) continue;

    let entry = byScript.get(String(target.scriptId));
    if (!entry) {
      entry = {
        scriptId: target.scriptId,
        runId: target.runId,
        scriptName: target.scriptName,
        ports: []
      };
      byScript.set(String(target.scriptId), entry);
    }
    if (!entry.scriptName && target.scriptName) entry.scriptName = target.scriptName;

    for (const port of ports) {
      if (entry.ports.some(function(item) { return item.port === port.port; })) continue;
      entry.ports.push(port);
    }
  }

  const result = Array.from(byScript.values());
  result.forEach(function(entry) {
    entry.ports.sort(function(a, b) { return a.port - b.port; });
  });
  return result;
}

function getMaxRuns() {
  // 0 — без ограничений на количество одновременных запусков.
  return 0;
}

module.exports = {
  start,
  sendConsoleCommand,
  stopTerminal,
  restart,
  stop,
  stopScript,
  stopProject,
  stopAll,
  stopAllSync,
  getRunId,
  isRunning,
  getActive,
  getAllActive,
  getPorts,
  getMaxRuns
};
