import api from '../api.js';
import store from '../store.js';
import { svgIcon, escapeHTML, showToast } from '../utils/dom.js';
import { URL_PATTERN, trimLink, normalizeHref, openExternalLink } from '../utils/links.js';
import { openModal } from './modal.js';
import { showMenu } from './context-menu.js';
import { t, format } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

const MAX_LINES = 2000;

function escAttr(value) {
  return escapeHTML(String(value == null ? '' : value)).replace(/"/g, '&quot;');
}

let currentProject = null;
let scriptsCache = [];
let selectedScriptId = null;
let terminalInfo = null;
let refreshCallback = null;
let eventsBound = false;
let draggedScriptId = null;
let consolePaintScheduled = false;
let fitScheduled = false;
let fitBound = false;
let fitObserver = null;
const consoleHistory = [];
let consoleHistoryIndex = -1;

let consoleView = {
  scriptId: null,
  generation: -1,
  pushed: -1,
  headHTML: ''
};

const consoleState = new Map();

function getState(scriptId) {
  let state = consoleState.get(scriptId);
  if (!state) {
    state = {
      runId: null,
      lines: [],
      pushed: 0,
      generation: 0,
      status: 'idle',
      exitCode: null,
      durationMs: null,
      startedAt: null,
      shell: '',
      shellLabel: '',
      command: '',
      cwd: '',
      terminalActive: false,
      terminalShell: '',
      terminalRunId: null,
      partial: { stdout: '', stderr: '', console_stdout: '', console_stderr: '' }
    };
    consoleState.set(scriptId, state);
  }
  return state;
}

function resetConsoleView() {
  consoleView = {
    scriptId: null,
    generation: -1,
    pushed: -1,
    headHTML: ''
  };
}

function pushLine(state, type, text) {
  state.lines.push({ type: type, text: text });
  state.pushed += 1;
}

function cleanAnsi(text) {
  return String(text || '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function trimState(state) {
  if (state.lines.length <= MAX_LINES) return;
  state.lines.splice(0, state.lines.length - MAX_LINES);
}

function appendChunk(state, streamKey, lineType, chunk) {
  const text = cleanAnsi(chunk).replace(/\r\n/g, '\n');
  const combined = (state.partial[streamKey] || '') + text;
  const parts = combined.split('\n');
  state.partial[streamKey] = parts.pop();

  for (const raw of parts) {
    const line = raw.indexOf('\r') !== -1 ? raw.split('\r').pop() : raw;
    pushLine(state, lineType, line);
  }
  trimState(state);
}

function flushStream(state, streamKey, lineType) {
  const rest = state.partial[streamKey];
  if (rest) {
    pushLine(state, lineType, rest.split('\r').pop());
  }
  state.partial[streamKey] = '';
}

function flushState(state) {
  flushStream(state, 'stdout', 'stdout');
  flushStream(state, 'stderr', 'stderr');
}

// cmd и PowerShell печатают приглашение вида «C:\путь>» без перевода строки,
// поэтому оно склеивается с выводом команды. Отрезаем его от начала строки.
const TERMINAL_PROMPT_RE = /^\s*(?:PS )?([A-Za-z]:\\[^>\r\n]*)>[ \t]?/;

function splitTerminalPrompt(line) {
  const text = String(line == null ? '' : line);
  const match = TERMINAL_PROMPT_RE.exec(text);
  if (!match) return { text: text, cwd: '', hadPrompt: false };
  return { text: text.slice(match[0].length), cwd: match[1].trim(), hadPrompt: true };
}

function isTerminalNoise(line) {
  const text = String(line || '').trim();
  if (!text) return false;
  if (/^Microsoft Windows \[Version/i.test(text)) return true;
  if (/^\(c\)/i.test(text)) return true;
  return false;
}

function appendTerminalChunk(state, streamKey, lineType, chunk) {
  const text = cleanAnsi(chunk).replace(/\r\n/g, '\n');
  const combined = (state.partial[streamKey] || '') + text;
  const parts = combined.split('\n');
  state.partial[streamKey] = parts.pop();

  for (let i = 0; i < parts.length; i += 1) {
    const raw = parts[i];
    const prompt = splitTerminalPrompt(raw.indexOf('\r') !== -1 ? raw.split('\r').pop() : raw);
    if (prompt.cwd) state.cwd = prompt.cwd;

    let line = prompt.text;

    // Служебная строка с текущей папкой, которую терминал печатает после
    // каждой команды. В вывод не попадает, но обновляет приглашение.
    const cwdMatch = /^\s*__NEXHUB_CWD__(.*)$/.exec(line);
    if (cwdMatch) {
      const cwd = cwdMatch[1].trim();
      if (cwd) state.cwd = cwd;
      continue;
    }

    if (isTerminalNoise(line)) continue;

    // Пустые строки от приглашения и banner'а оболочки не нужны, но настоящие
    // пустые строки вывода (echo.) сохраняем.
    if (!line.trim()) {
      if (prompt.hadPrompt) continue;
      const prev = state.lines[state.lines.length - 1];
      if (!prev || !String(prev.text || '').trim() || prev.type === 'system') continue;
      const next = i + 1 < parts.length ? splitTerminalPrompt(parts[i + 1]).text.trim() : '';
      if (!next || next.indexOf('__NEXHUB_CWD__') === 0) continue;
    }

    pushLine(state, lineType, line);
  }

  trimState(state);
}

function formatDuration(ms) {
  if (!ms && ms !== 0) return '';
  if (ms < 1000) {
    return t('scripts:duration.ms', { value: format.formatNumber(ms) });
  }
  if (ms < 60000) {
    const seconds = format.formatNumber(ms / 1000, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    });
    return t('scripts:duration.seconds', { value: seconds });
  }
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return t('scripts:duration.minutesSeconds', {
    minutes: format.formatNumber(minutes),
    seconds: format.formatNumber(seconds)
  });
}

function handleScriptEvent(ev) {
  if (!ev || !ev.scriptId) return;
  const state = getState(ev.scriptId);

  if (ev.type === 'started') {
    state.runId = ev.runId;
    state.lines = [];
    state.pushed = 0;
    state.generation += 1;
    state.partial = { stdout: '', stderr: '', console_stdout: '', console_stderr: '' };
    state.status = 'running';
    state.exitCode = null;
    state.durationMs = null;
    state.startedAt = ev.startedAt;
    state.shell = ev.shell || '';
    state.shellLabel = ev.shellLabel || ev.shell || '';
    state.command = ev.command || '';
    pushLine(state, 'system', '$ ' + state.command);
    pushLine(state, 'system', t('scripts:event.shellHeader', {
      shell: state.shellLabel,
      cwd: ev.cwd || ''
    }));
  } else if (ev.type === 'stdout' || ev.type === 'stderr') {
    appendChunk(state, ev.type, ev.type, ev.chunk);
  } else if (ev.type === 'console_session') {
    state.terminalActive = true;
    state.terminalShell = ev.shellLabel || ev.shell || '';
    state.terminalRunId = ev.runId || null;
    state.cwd = ev.cwd || state.cwd;
    pushLine(state, 'system', t('scripts:event.terminalHeader', {
      shell: state.terminalShell,
      cwd: state.cwd
    }));
    trimState(state);
  } else if (ev.type === 'console_command') {
    if (ev.cwd) state.cwd = ev.cwd;
    state.terminalActive = true;
    pushLine(state, 'system', '$ ' + (ev.command || ''));
    trimState(state);
  } else if (ev.type === 'console_stdout' || ev.type === 'console_stderr') {
    const lineType = ev.type === 'console_stderr' ? 'stderr' : 'stdout';
    if (ev.terminal) {
      appendTerminalChunk(state, ev.type, lineType, ev.chunk);
    } else {
      appendChunk(state, ev.type, lineType, ev.chunk);
    }
  } else if (ev.type === 'console_exit') {
    if (ev.terminal) {
      state.partial.console_stdout = '';
      state.partial.console_stderr = '';
      if (state.terminalActive) {
        const duration = formatDuration(ev.durationMs);
        pushLine(state, 'system', ev.stopped
          ? t('scripts:event.terminalStopped', { duration })
          : t('scripts:event.terminalFinished', { duration }));
      }
      state.terminalActive = false;
      state.terminalRunId = null;
      trimState(state);
    } else {
      flushStream(state, 'console_stdout', 'stdout');
      flushStream(state, 'console_stderr', 'stderr');
      if (ev.stopped) {
        pushLine(state, 'system', t('scripts:event.commandStopped', {
          duration: formatDuration(ev.durationMs)
        }));
      } else if (ev.code !== 0) {
        pushLine(state, 'system', t('scripts:event.commandFinishedCode', {
          code: ev.code,
          duration: formatDuration(ev.durationMs)
        }));
      }
      trimState(state);
    }
  } else if (ev.type === 'exit') {
    flushState(state);
    state.exitCode = ev.code;
    state.durationMs = ev.durationMs;
    if (ev.stopped) {
      state.status = 'stopped';
      pushLine(state, 'system', t('scripts:event.processStopped', {
        duration: formatDuration(ev.durationMs)
      }));
    } else if (ev.code === 0) {
      state.status = 'exited';
      pushLine(state, 'success', t('scripts:event.processFinishedZero', {
        duration: formatDuration(ev.durationMs)
      }));
    } else if (state.status === 'error' && ev.code == null) {
      state.status = 'error';
    } else {
      state.status = 'failed';
      pushLine(state, 'system', t('scripts:event.processFinishedCode', {
        code: ev.code,
        duration: formatDuration(ev.durationMs)
      }));
    }
    trimState(state);
  } else if (ev.type === 'error') {
    state.status = 'error';
    pushLine(state, 'stderr', ev.message || t('scripts:error.runFailed'));
    trimState(state);
  }

  const sameProject = currentProject && ev.projectId === currentProject.id;

  if (sameProject && store.currentDetailTab === 'scripts') {
    if (ev.type === 'stdout' || ev.type === 'stderr' ||
        ev.type === 'console_stdout' || ev.type === 'console_stderr') {
      scheduleConsolePaint();
    } else if (String(ev.type).indexOf('console_') === 0) {
      paintConsole();
    } else {
      paintList();
      paintConsole();
    }
  }
}

function ensureScriptEvents() {
  if (eventsBound) return;
  if (!window.nexhub || typeof window.nexhub.onScriptEvent !== 'function') return;
  window.nexhub.onScriptEvent(handleScriptEvent);
  eventsBound = true;
}

function statusLabel(status) {
  const map = {
    idle: t('scripts:status.idle'),
    running: t('scripts:status.running'),
    exited: t('scripts:status.exited'),
    failed: t('scripts:status.failed'),
    stopped: t('scripts:status.stopped'),
    error: t('scripts:status.error')
  };
  return map[status] || status;
}

function statusClass(status) {
  if (status === 'running') return 'running';
  if (status === 'exited') return 'success';
  if (status === 'failed' || status === 'error') return 'danger';
  if (status === 'stopped') return 'warning';
  return 'default';
}

function shellDisplayName(id) {
  const value = id || (terminalInfo && terminalInfo.shell) || 'auto';
  if (value === 'auto') {
    const def = terminalInfo && Array.isArray(terminalInfo.shells)
      ? terminalInfo.shells.find(function(shell) { return shell.default; })
      : null;
    return def
      ? t('scripts:shell.autoWith', { shell: def.label })
      : t('scripts:shell.auto');
  }
  const found = terminalInfo && Array.isArray(terminalInfo.shells)
    ? terminalInfo.shells.find(function(shell) { return shell.id === value; })
    : null;
  return found ? found.label : value;
}

function shellLabelFor(script) {
  return shellDisplayName(script.shell || (terminalInfo && terminalInfo.shell) || 'auto');
}

function syncFromServer() {
  for (const script of scriptsCache) {
    const state = getState(script.id);
    // Данные проекта могут быть закешированы с running: false ещё до запуска.
    // Поэтому здесь только поднимаем статус; понижение делает syncStatusFromServer()
    // по актуальному списку процессов, а завершение ловит событие exit.
    if (script.running) {
      state.status = 'running';
      state.runId = script.runId || state.runId;
    }
  }
}

function renderScriptsTab(proj) {
  currentProject = proj;
  resetConsoleView();

  scriptsCache = Array.isArray(proj.scripts) ? proj.scripts : [];
  syncFromServer();

  const pendingScriptId = store.pendingScriptId;
  store.pendingScriptId = null;
  if (pendingScriptId && scriptsCache.some(function(s) { return s.id === pendingScriptId; })) {
    selectedScriptId = pendingScriptId;
  }

  if (!selectedScriptId || !scriptsCache.some(function(s) { return s.id === selectedScriptId; })) {
    const running = scriptsCache.find(function(s) { return getState(s.id).status === 'running'; });
    selectedScriptId = running ? running.id : (scriptsCache[0] ? scriptsCache[0].id : null);
  }

  ensureScriptEvents();
  loadTerminalInfo();

  const hasFolder = !!(proj.folder_path);
  const consoleDisabled = !hasFolder || !scriptsCache.length;

  let html = '<div class="notes-section scripts-section" id="scriptsSection">';
  html += '<div class="section-header">';
  html += '<span class="section-title">' + svgIcon('terminal') + ' ' + escapeHTML(t('scripts:tab.title')) + '</span>';
  html += '<div class="files-actions">';
  html += '<button class="btn btn-sm btn-secondary" id="btnDiscoverScripts" title="' + escAttr(t('scripts:tab.discoverTooltip')) + '"' +
    (hasFolder ? '' : ' disabled') + '>' + svgIcon('search', 'sm') + ' ' + escapeHTML(t('scripts:tab.discover')) + '</button>';
  html += '<button class="btn btn-sm btn-primary" id="btnAddScript">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('scripts:tab.add')) + '</button>';
  if (scriptsCache.length) {
    html += '<button class="btn btn-sm btn-secondary" id="btnStopAllScripts">' + svgIcon('stop', 'sm') + ' ' + escapeHTML(t('scripts:tab.stopAll')) + '</button>';
    html += '<button class="btn btn-sm btn-secondary" id="btnRefreshScripts" title="' + escAttr(t('common:actions.refresh')) + '">' + svgIcon('refresh', 'sm') + '</button>';
  }
  html += '</div></div>';

  if (!hasFolder) {
    html += '<div class="script-folder-warning">' + svgIcon('alert', 'sm') +
      ' ' + escapeHTML(t('scripts:tab.folderWarning')) + '</div>';
  }

  html += '<p class="script-hint">' + escapeHTML(t('scripts:tab.hint')) + '</p>';

  html += '<div class="scripts-layout">';
  html += '<div class="scripts-list" id="scriptsList">' + renderScriptCards() + '</div>';
  html += '<div class="script-console" id="scriptConsole">';
  html += '<div class="script-console-head" id="scriptConsoleHead"></div>';
  html += '<div class="script-console-body" id="scriptConsoleBody"></div>';
  html += '<div class="script-console-foot" id="scriptConsoleFoot">';
  html += '<span class="script-console-prompt" id="scriptConsolePrompt">$</span>';
  html += '<span class="script-console-entry">';
  html += '<input class="script-console-input" id="scriptConsoleInput" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" aria-label="' + escAttr(t('scripts:console.inputAria')) + '" placeholder=" "' +
    (consoleDisabled ? ' disabled' : '') + '>';
  html += '<span class="script-console-caret" aria-hidden="true"></span>';
  html += '</span>';
  html += '</div></div>';
  html += '</div>';

  html += '</div>';
  return html;
}

function renderScriptCards() {
  if (!scriptsCache.length) {
    return '<div class="script-empty">' +
      '<div class="script-empty-icon">' + svgIcon('terminal', 'lg') + '</div>' +
      '<p>' + escapeHTML(t('scripts:cards.emptyTitle')) + '</p>' +
      '<p class="fp-sub">' + escapeHTML(t('scripts:cards.emptyText')) + '</p>' +
    '</div>';
  }

  return scriptsCache.map(function(script) {
    const state = getState(script.id);
    const active = script.id === selectedScriptId ? ' active' : '';
    const running = state.status === 'running';
    const canRun = !!(currentProject && currentProject.folder_path);

    let badges = '';
    if (script.auto_start) badges += '<span class="badge badge-accent badge-xs">' + escapeHTML(t('scripts:cards.autoStart')) + '</span>';
    if (script.confirm) badges += '<span class="badge badge-default badge-xs">' + escapeHTML(t('scripts:cards.withConfirm')) + '</span>';

    let action = '';
    if (running) {
      action = '<button class="btn btn-icon btn-xs btn-secondary" data-act="restart" title="' + escAttr(t('scripts:action.restart')) + '">' + svgIcon('refresh', 'sm') + '</button>' +
        '<button class="btn btn-icon btn-xs btn-danger" data-act="stop" title="' + escAttr(t('scripts:action.stop')) + '">' + svgIcon('stop', 'sm') + '</button>';
    } else {
      action = '<button class="btn btn-icon btn-xs btn-primary" data-act="run" title="' + escAttr(t('scripts:action.run')) + '"' + (canRun ? '' : ' disabled') + '>' + svgIcon('play', 'sm') + '</button>';
    }

    return '<div class="script-card' + active + '" data-script-id="' + escapeHTML(script.id) + '" draggable="true">' +
      '<div class="script-card-main" data-act="select">' +
        '<div class="script-card-top">' +
          '<span class="script-name">' + escapeHTML(script.name) + '</span>' +
          (script.favorite ? '<span class="script-favorite" title="' + escAttr(t('scripts:cards.favorite')) + '">' + svgIcon('star-filled', 'sm') + '</span>' : '') +
          '<span class="script-status ' + statusClass(state.status) + '">' + escapeHTML(statusLabel(state.status)) + '</span>' +
        '</div>' +
        '<div class="script-command">' + escapeHTML(script.command) + '</div>' +
        '<div class="script-meta">' + escapeHTML(shellLabelFor(script)) +
          (script.workdir ? ' · ' + escapeHTML(script.workdir) : '') + '</div>' +
        (badges ? '<div class="script-badges">' + badges + '</div>' : '') +
      '</div>' +
      '<div class="script-card-actions">' +
        action +
        '<button class="btn btn-icon btn-xs btn-secondary" data-act="edit" title="' + escAttr(t('scripts:action.edit')) + '">' + svgIcon('edit', 'sm') + '</button>' +
        '<button class="btn btn-icon btn-xs btn-secondary" data-act="delete" title="' + escAttr(t('scripts:action.delete')) + '">' + svgIcon('trash', 'sm') + '</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

function paintList() {
  const list = document.getElementById('scriptsList');
  if (!list) return;
  list.innerHTML = renderScriptCards();
}

function scheduleConsolePaint() {
  if (consolePaintScheduled) return;
  consolePaintScheduled = true;
  const raf = window.requestAnimationFrame || function(callback) {
    return setTimeout(callback, 16);
  };
  raf(function() {
    consolePaintScheduled = false;
    paintConsole();
  });
}

let fitTimers = [];

function clearFitTimers() {
  fitTimers.forEach(function(timer) { clearTimeout(timer); });
  fitTimers = [];
}

// Блок «Скрипты проекта» подгоняем под высоту экрана: страница не должна
// прокручиваться, а внутри листаются только список скриптов и вывод консоли.
function fitScriptsSection() {
  const section = document.getElementById('scriptsSection');
  if (!section) return;

  const rect = section.getBoundingClientRect();
  if (!rect.width) return;

  const container = section.closest ? section.closest('.container') : null;
  // Нижние отступы контейнера и основной области могут приходить из общих
  // стилей — гасим их, иначе под блоком остаётся пустая полоса.
  if (container) container.style.paddingBottom = '0px';
  const mainEl = section.closest ? section.closest('.app-main') : null;
  if (mainEl) {
    mainEl.style.paddingBottom = '0px';
    mainEl.style.marginBottom = '0px';
  }

  const docEl = document.documentElement;
  const viewportHeight = docEl && docEl.clientHeight ? docEl.clientHeight : window.innerHeight;
  const scrollTop = window.scrollY || window.pageYOffset || 0;
  const top = rect.top + scrollTop;

  const bottomGap = 10;
  const minHeight = 260;
  const maxHeight = 2600;

  function applyHeight(value) {
    const clamped = Math.max(minHeight, Math.min(maxHeight, Math.floor(value)));
    section.style.height = clamped + 'px';
    return clamped;
  }

  function documentOverflow() {
    return docEl ? docEl.scrollHeight - docEl.clientHeight : 0;
  }

  let height = applyHeight(viewportHeight - top - bottomGap);

  // Если блок всё же оказался короче видимой области (например, во время
  // анимации подгонка поймала смещённые координаты) — добиваем до низа.
  const bottom = section.getBoundingClientRect().bottom + scrollTop;
  const rest = viewportHeight + scrollTop - bottom;
  if (rest > bottomGap + 2) {
    const grown = applyHeight(height + rest - bottomGap);
    if (documentOverflow() > 1) {
      applyHeight(height);
    } else {
      height = grown;
    }
  }

  // Если страница всё-таки прокручивается — подрезаем блок.
  const overflow = documentOverflow();
  if (overflow > 0) {
    applyHeight(height - overflow);
  }
}

// Разметка вкладки может посчитаться не сразу после render(): повторяем
// подгонку несколько раз, иначе блок остаётся высотой по содержимому.
function scheduleFitScriptsSection(immediate) {
  if (immediate) {
    clearFitTimers();
    [0, 60, 180, 400, 800, 1400].forEach(function(delay) {
      fitTimers.push(setTimeout(fitScriptsSection, delay));
    });
    return;
  }
  scheduleFitFrame();
}

function scheduleFitFrame() {
  if (fitScheduled) return;
  fitScheduled = true;
  const raf = window.requestAnimationFrame || function(callback) {
    return setTimeout(callback, 16);
  };
  raf(function() {
    fitScheduled = false;
    fitScriptsSection();
  });
}

function ensureFitEvents() {
  if (fitBound) return;
  window.addEventListener('resize', function() { scheduleFitScriptsSection(); });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', function() { scheduleFitScriptsSection(); });
  }
  // Меню, зум, появление/скрытие полос прокрутки меняют область просмотра
  // без события resize на window — подстраховываемся наблюдателем.
  if (typeof window.ResizeObserver === 'function') {
    const main = document.querySelector('.app-main');
    if (main) {
      fitObserver = new window.ResizeObserver(function() { scheduleFitFrame(); });
      fitObserver.observe(main);
    }
  }
  fitBound = true;
}

function lineClass(type) {
  if (type === 'stderr') return ' err';
  if (type === 'system') return ' sys';
  if (type === 'success') return ' ok';
  return '';
}

// Ссылки в выводе скриптов: http(s)://, www., localhost:PORT и 127.0.0.1:PORT.
// Поиск и приведение адресов — общие, в utils/links.js.

function appendLinkedText(el, text) {
  const value = String(text == null ? '' : text);
  if (!value) return;

  let lastIndex = 0;
  URL_PATTERN.lastIndex = 0;

  let match;
  while ((match = URL_PATTERN.exec(value)) !== null) {
    const raw = match[0];
    const trimmed = trimLink(raw);

    if (!trimmed.url) {
      continue;
    }

    if (match.index > lastIndex) {
      el.appendChild(document.createTextNode(value.slice(lastIndex, match.index)));
    }

    const link = document.createElement('a');
    link.className = 'script-link';
    link.href = normalizeHref(trimmed.url);
    link.dataset.url = link.href;
    link.title = t('scripts:console.linkTitle', { href: link.href });
    link.textContent = trimmed.url;
    el.appendChild(link);

    if (trimmed.trailing) {
      el.appendChild(document.createTextNode(trimmed.trailing));
    }

    lastIndex = match.index + raw.length;
  }

  if (lastIndex < value.length) {
    el.appendChild(document.createTextNode(value.slice(lastIndex)));
  }

  if (!el.childNodes.length) {
    el.textContent = value;
  }
}

function openScriptLink(url) {
  if (!url) return;

  openExternalLink(url).catch(function() {
    showToast(t('scripts:console.linkFailed'), true);
  });
}

function rememberConsoleCommand(command) {
  if (!command) return;
  if (consoleHistory[consoleHistory.length - 1] !== command) {
    consoleHistory.push(command);
    if (consoleHistory.length > 100) consoleHistory.shift();
  }
  consoleHistoryIndex = consoleHistory.length;
}

function navigateConsoleHistory(direction) {
  const input = document.getElementById('scriptConsoleInput');
  if (!input || !consoleHistory.length) return;

  if (consoleHistoryIndex === consoleHistory.length && direction < 0) {
    consoleHistoryIndex = consoleHistory.length - 1;
  } else if (direction < 0) {
    consoleHistoryIndex = Math.max(0, consoleHistoryIndex - 1);
  } else {
    consoleHistoryIndex = Math.min(consoleHistory.length, consoleHistoryIndex + 1);
  }

  input.value = consoleHistoryIndex < consoleHistory.length
    ? consoleHistory[consoleHistoryIndex]
    : '';
  const end = input.value.length;
  if (typeof input.setSelectionRange === 'function') {
    input.setSelectionRange(end, end);
  }
}

function focusConsoleInput() {
  const input = document.getElementById('scriptConsoleInput');
  if (input && !input.disabled) input.focus();
}

function clearConsoleOutput() {
  if (!selectedScriptId) return;
  const state = getState(selectedScriptId);
  state.lines = [];
  state.pushed = 0;
  state.generation += 1;
  state.partial = { stdout: '', stderr: '', console_stdout: '', console_stderr: '' };
  paintConsole();
}

function runConsoleInput() {
  const input = document.getElementById('scriptConsoleInput');
  if (!input || input.disabled) return;

  const command = input.value.trim();
  if (!command) return;

  if (!currentProject || !currentProject.folder_path) {
    showToast(t('scripts:folderRequired'), true);
    return;
  }

  const script = scriptsCache.find(function(s) { return s.id === selectedScriptId; });
  if (!script) {
    showToast(t('scripts:console.noScript'), true);
    return;
  }

  input.value = '';
  rememberConsoleCommand(command);

  api.runConsoleCommand(currentProject.id, {
    command: command,
    scriptId: script.id,
    workdir: script.workdir || '',
    shell: script.shell || ''
  }).catch(function(err) {
    const state = getState(script.id);
    pushLine(state, 'stderr', getErrorMessage(err, t, t('scripts:console.commandFailed')));
    trimState(state);
    paintConsole();
    showToast(getErrorMessage(err, t, t('scripts:console.commandFailed')), true);
  }).then(function() {
    const field = document.getElementById('scriptConsoleInput');
    if (field && document.activeElement !== field) field.focus();
  });
}

function shortenCwd(value) {
  const text = String(value || '');
  if (!text) return '';
  const parts = text.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return text + '>';
  return '…\\' + parts.slice(-2).join('\\') + '>';
}

function consoleActionsHTML() {
  let html = '<div class="script-console-actions">';
  const restartLabel = escAttr(t('scripts:console.restartTerminal'));
  html += '<button class="script-console-action" id="btnResetScriptConsole" title="' + restartLabel + '" aria-label="' + restartLabel + '">' + svgIcon('refresh', 'sm') + '</button>';
  const clearLabel = escAttr(t('scripts:console.clearTooltip'));
  const clearAria = escAttr(t('scripts:console.clear'));
  html += '<button class="script-console-action" id="btnClearScriptConsole" title="' + clearLabel + '" aria-label="' + clearAria + '">' + svgIcon('trash', 'sm') + '</button>';
  const copyTitle = escAttr(t('scripts:console.copyOutput'));
  const copyAria = escAttr(t('scripts:console.copy'));
  html += '<button class="script-console-action" id="btnCopyScriptConsole" title="' + copyTitle + '" aria-label="' + copyAria + '">' + svgIcon('copy', 'sm') + '</button>';
  html += '</div>';
  return html;
}

function paintConsolePrompt() {
  const prompt = document.getElementById('scriptConsolePrompt');
  if (!prompt) return;

  const script = scriptsCache.find(function(s) { return s.id === selectedScriptId; });
  const state = script ? getState(script.id) : null;
  const fallback = currentProject && currentProject.folder_path ? currentProject.folder_path : '';
  const cwd = (state && state.cwd) || fallback;

  if (cwd) {
    prompt.textContent = shortenCwd(cwd);
    prompt.title = cwd;
    prompt.classList.add('is-cwd');
  } else {
    prompt.textContent = '>';
    prompt.removeAttribute('title');
    prompt.classList.remove('is-cwd');
  }
}

function createConsoleLine(line) {
  const el = document.createElement('div');
  el.className = 'script-line' + lineClass(line.type);
  appendLinkedText(el, line.text || '\u00a0');
  return el;
}

function paintConsole() {
  const head = document.getElementById('scriptConsoleHead');
  const body = document.getElementById('scriptConsoleBody');
  if (!head || !body) return;

  paintConsolePrompt();

  const script = scriptsCache.find(function(s) { return s.id === selectedScriptId; });
  if (!script) {
    const html = '<span class="script-console-title">' + escapeHTML(t('scripts:console.title')) + '</span>';
    if (consoleView.headHTML !== html) {
      head.innerHTML = html;
      consoleView.headHTML = html;
    }
    body.innerHTML = '<p class="fp-empty">' + escapeHTML(t('scripts:console.selectScript')) + '</p>';
    resetConsoleView();
    consoleView.headHTML = html;
    return;
  }

  const state = getState(script.id);
  const exitText = state.exitCode !== null && state.exitCode !== undefined
    ? escapeHTML(t('scripts:console.exitCode', { code: state.exitCode }))
    : '';
  const durationText = state.durationMs ? ' · ' + escapeHTML(formatDuration(state.durationMs)) : '';

  const headHTML = '<div class="script-console-title">' + escapeHTML(script.name) +
    ' <span class="script-status ' + statusClass(state.status) + '">' + escapeHTML(statusLabel(state.status)) + '</span></div>' +
    '<div class="script-console-head-right">' +
    '<div class="script-console-meta">' + escapeHTML(state.shellLabel || shellLabelFor(script)) + exitText + durationText + '</div>' +
    consoleActionsHTML() +
    '</div>';

  if (consoleView.headHTML !== headHTML) {
    head.innerHTML = headHTML;
    consoleView.headHTML = headHTML;
  }

  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 80;

  if (!state.lines.length) {
    const emptyHTML = '<p class="fp-empty">' + escapeHTML(t('scripts:console.empty')) + '</p>';
    if (body.innerHTML !== emptyHTML) body.innerHTML = emptyHTML;
    consoleView.scriptId = script.id;
    consoleView.generation = state.generation;
    consoleView.pushed = state.pushed;
    if (nearBottom) body.scrollTop = body.scrollHeight;
    return;
  }

  const hasPlaceholder = body.firstElementChild && body.firstElementChild.classList.contains('fp-empty');
  let full = consoleView.scriptId !== script.id ||
    consoleView.generation !== state.generation ||
    consoleView.pushed === -1 ||
    state.pushed < consoleView.pushed ||
    !body.firstElementChild ||
    hasPlaceholder;

  const missing = state.pushed - consoleView.pushed;
  if (missing >= state.lines.length) full = true;

  if (full) {
    body.innerHTML = '';
    const fragment = document.createDocumentFragment();
    state.lines.forEach(function(line) {
      fragment.appendChild(createConsoleLine(line));
    });
    body.appendChild(fragment);
    consoleView.scriptId = script.id;
    consoleView.generation = state.generation;
    consoleView.pushed = state.pushed;
  } else if (missing > 0) {
    const fragment = document.createDocumentFragment();
    const startIndex = Math.max(0, state.lines.length - missing);
    for (let i = startIndex; i < state.lines.length; i++) {
      fragment.appendChild(createConsoleLine(state.lines[i]));
    }
    body.appendChild(fragment);
    while (body.childElementCount > MAX_LINES) {
      body.removeChild(body.firstElementChild);
    }
    consoleView.scriptId = script.id;
    consoleView.generation = state.generation;
    consoleView.pushed = state.pushed;
  }

  if (nearBottom) body.scrollTop = body.scrollHeight;
}

async function loadTerminalInfo(force) {
  try {
    terminalInfo = await api.getTerminalSettings(!!force);
    if (store.currentDetailTab === 'scripts' && currentProject) {
      paintList();
      paintConsole();
    }
  } catch (e) {}
}

async function reloadScripts() {
  if (!currentProject) return;
  try {
    const data = await api.getScripts(currentProject.id);
    scriptsCache = data.scripts || [];
    syncFromServer();
    paintList();
    paintConsole();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.reloadFailed')), true);
  }
}

// Сверяем статусы с реальными процессами в main-процессе.
// Нужно, потому что кеш проекта может быть устаревшим после запуска/остановки скрипта.
async function syncStatusFromServer() {
  if (!currentProject) return;
  const projectId = currentProject.id;

  try {
    const data = await api.getScriptStatus(projectId);
    if (!currentProject || currentProject.id !== projectId) return;

    const runs = data && Array.isArray(data.runs) ? data.runs : [];
    const active = new Map();
    runs.forEach(function(run) {
      if (run && run.scriptId) active.set(String(run.scriptId), run.runId || null);
    });

    for (const script of scriptsCache) {
      const key = String(script.id);
      const isActive = active.has(key);
      const runId = isActive ? active.get(key) : null;
      const state = getState(script.id);

      // Синхронизируем и сам кеш проекта, чтобы следующий рендер не вернул старый статус.
      script.running = isActive;
      script.runId = runId;

      if (isActive) {
        state.status = 'running';
        state.runId = runId || state.runId;
      } else if (state.status === 'running') {
        state.status = 'idle';
        state.runId = null;
      }
    }

    paintList();
    paintConsole();
  } catch (e) {
    // Не удалось получить статус — оставляем локальное состояние.
  }
}

function confirmAction(title, bodyHTML, okLabel, danger) {
  return new Promise(function(resolve) {
    const footer = '<button class="btn btn-secondary" id="scriptConfirmCancel" type="button">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
      '<button class="btn ' + (danger ? 'btn-danger' : 'btn-primary') + '" id="scriptConfirmOk" type="button">' +
      escapeHTML(okLabel) + '</button>';
    const overlay = openModal(escapeHTML(title), bodyHTML, null, { footer });

    function done(value) {
      overlay.remove();
      resolve(value);
    }

    overlay.querySelector('#scriptConfirmCancel').addEventListener('click', function() { done(false); });
    overlay.querySelector('#scriptConfirmOk').addEventListener('click', function() { done(true); });
  });
}

async function runScript(script, skipConfirm) {
  if (script.confirm && !skipConfirm) {
    const ok = await confirmAction(
      t('scripts:run.confirmTitle'),
      '<p class="script-confirm-text">' + escapeHTML(t('scripts:run.confirmBody', { name: script.name })) + '</p>' +
      '<pre class="script-confirm-command">' + escapeHTML(script.command) + '</pre>',
      t('scripts:action.run')
    );
    if (!ok) return;
  }

  try {
    const result = await api.runScript(currentProject.id, script.id);
    const state = getState(script.id);
    state.status = 'running';
    state.runId = result.runId;
    selectedScriptId = script.id;
    paintList();
    paintConsole();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.runFailed')), true);
    await reloadScripts();
  }
}

async function restartScript(script) {
  try {
    const result = await api.restartScript(currentProject.id, script.id);
    const state = getState(script.id);
    state.status = 'running';
    state.runId = result.runId;
    selectedScriptId = script.id;
    paintList();
    paintConsole();
    showToast(t('scripts:toast.restarting', { name: script.name }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.restartFailed')), true);
    await reloadScripts();
  }
}

async function toggleFavorite(script) {
  const next = !script.favorite;
  script.favorite = next;
  paintList();

  try {
    const data = await api.updateScript(currentProject.id, script.id, { favorite: next });
    if (data && data.script) script.favorite = !!data.script.favorite;
  } catch (err) {
    script.favorite = !next;
    showToast(getErrorMessage(err, t, t('scripts:error.favoriteFailed')), true);
  }
  paintList();
}

async function duplicateScript(script) {
  const suffix = t('scripts:duplicate.suffix');
  const base = String(script.name || t('scripts:duplicate.fallbackName'));
  const name = (base.length + suffix.length > 80 ? base.slice(0, 80 - suffix.length) : base) + suffix;

  try {
    await api.createScript(currentProject.id, {
      name: name,
      command: script.command,
      workdir: script.workdir,
      shell: script.shell,
      env: script.env,
      confirm: script.confirm,
      auto_start: false,
      favorite: !!script.favorite
    });
    showToast(t('scripts:toast.duplicated'));
    await refreshAfterChange();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.duplicateFailed')), true);
  }
}

async function stopScript(script) {
  try {
    await api.stopScript(currentProject.id, script.id);
    showToast(t('scripts:toast.stopping', { name: script.name }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.stopFailed')), true);
  }
}

async function deleteScript(script) {
  const ok = await confirmAction(
    t('scripts:delete.confirmTitle'),
    '<p class="script-confirm-text">' + escapeHTML(t('scripts:delete.confirmBody', { name: script.name })) + '</p>',
    t('scripts:action.delete'),
    true
  );
  if (!ok) return;

  try {
    await api.deleteScript(currentProject.id, script.id);
    consoleState.delete(script.id);
    showToast(t('scripts:toast.deleted'));
    await refreshAfterChange();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.deleteFailed')), true);
  }
}

async function stopAllScripts() {
  const ok = await confirmAction(
    t('scripts:stopAll.confirmTitle'),
    '<p class="script-confirm-text">' + escapeHTML(t('scripts:stopAll.confirmBody')) + '</p>',
    t('scripts:action.stop'),
    true
  );
  if (!ok) return;

  try {
    await api.stopAllScripts(currentProject.id);
    showToast(t('scripts:toast.allStopped'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.stopAllFailed')), true);
  }
}

async function refreshAfterChange() {
  if (refreshCallback) {
    try {
      await refreshCallback();
      return;
    } catch (e) {}
  }
  await reloadScripts();
}

function discoveredFilesSummary(data) {
  const scanned = data && Array.isArray(data.scanned) ? data.scanned : [];
  const found = scanned
    .filter(function(item) { return item && item.found; })
    .map(function(item) { return item.file; });
  return found.length
    ? found.join(', ')
    : 'package.json, Makefile, composer.json, pyproject.toml, Cargo.toml, docker-compose.yml';
}

function openDiscoverModal(data) {
  const commands = data && Array.isArray(data.commands) ? data.commands : [];
  const filesSummary = discoveredFilesSummary(data);

  if (!commands.length) {
    const body = '<div class="script-import-empty">' +
      '<div class="script-import-empty-icon">' + svgIcon('search', 'lg') + '</div>' +
      '<p>' + escapeHTML(t('scripts:discover.emptyTitle')) + '</p>' +
      '<p class="fp-sub">' + escapeHTML(t('scripts:discover.checked', { files: filesSummary })) + '</p>' +
      '<p class="fp-sub">' + escapeHTML(t('scripts:discover.manual')) + '</p>' +
    '</div>';

    openModal(escapeHTML(t('scripts:discover.modalTitle')), body, null, {
      footer: '<button class="btn btn-secondary modal-close-x" type="button">' + escapeHTML(t('common:actions.close')) + '</button>'
    });
    return;
  }

  const groups = new Map();
  commands.forEach(function(item, index) {
    const source = item.source || t('scripts:discover.otherSources');
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push({ item: item, index: index });
  });

  const duplicates = commands.filter(function(item) { return item.duplicate; }).length;
  let body = '<p class="script-import-hint">' +
    escapeHTML(t('scripts:import.foundHint', { count: commands.length, duplicates: duplicates })) + '</p>';
  body += '<div class="script-import-toolbar">' +
    '<label class="script-import-all">' +
      '<input type="checkbox" id="scriptImportAll">' +
      '<span>' + escapeHTML(t('scripts:import.selectAll')) + '</span>' +
    '</label>' +
    '<span class="script-import-count" id="scriptImportCount"></span>' +
  '</div>';

  groups.forEach(function(entries, source) {
    body += '<div class="script-import-group">';
    body += '<div class="script-import-group-head">' +
      '<span class="script-import-group-name">' + escapeHTML(source) + '</span>' +
      '<span class="script-import-group-count">' + entries.length + '</span>' +
    '</div>';

    entries.forEach(function(entry) {
      const item = entry.item;
      const disabled = item.duplicate ? ' disabled' : '';
      const checked = item.duplicate ? '' : ' checked';

      body += '<label class="script-import-item' + (item.duplicate ? ' duplicate' : '') + '">' +
        '<input type="checkbox" class="script-import-check" data-index="' + entry.index + '"' + checked + disabled + '>' +
        '<span class="script-import-info">' +
          '<span class="script-import-name">' + escapeHTML(item.name) +
            (item.duplicate ? '<span class="badge badge-default badge-xs">' + escapeHTML(t('scripts:import.duplicateBadge')) + '</span>' : '') +
          '</span>' +
          '<span class="script-import-command">' + escapeHTML(item.command) + '</span>' +
          (item.workdir ? '<span class="script-import-workdir">' + escapeHTML(t('scripts:import.workdir', { path: item.workdir })) + '</span>' : '') +
        '</span>' +
      '</label>';
    });

    body += '</div>';
  });

  const footer = '<button class="btn btn-secondary modal-close-x" type="button">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
    '<button class="btn btn-primary" id="modalSaveBtn" type="button">' + escapeHTML(t('scripts:action.import')) + '</button>';

  const overlay = openModal(escapeHTML(t('scripts:import.modalTitle')), body, async function(el) {
    const selected = Array.from(el.querySelectorAll('.script-import-check:not([disabled])'))
      .filter(function(input) { return input.checked; })
      .map(function(input) { return commands[parseInt(input.dataset.index, 10)]; })
      .filter(Boolean);

    if (!selected.length) {
      showToast(t('scripts:import.selectOne'), true);
      return false;
    }

    const payload = selected.map(function(item) {
      return {
        name: item.name,
        command: item.command,
        workdir: item.workdir || ''
      };
    });

    try {
      const result = await api.importScripts(currentProject.id, payload);
      const created = result && Array.isArray(result.scripts) ? result.scripts : [];
      const skipped = result && typeof result.skipped === 'number' ? result.skipped : 0;

      if (created.length) {
        store.pendingScriptId = created[0].id;
      }

      showToast(t('scripts:import.resultMessage', {
        created: created.length,
        skipped: skipped
      }), !created.length);

      await refreshAfterChange();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('scripts:error.importFailed')), true);
      return false;
    }
  }, {
    size: 'lg',
    subtitle: escapeHTML(t('scripts:import.filesSubtitle', { files: filesSummary })),
    footer: footer
  });

  const checks = Array.from(overlay.querySelectorAll('.script-import-check:not([disabled])'));
  const selectAll = overlay.querySelector('#scriptImportAll');
  const countEl = overlay.querySelector('#scriptImportCount');
  const saveBtn = overlay.querySelector('#modalSaveBtn');

  function selectedCount() {
    return checks.filter(function(input) { return input.checked; }).length;
  }

  function refreshState() {
    const count = selectedCount();

    if (countEl) countEl.textContent = t('scripts:import.selectedCount', { count: format.formatNumber(count) });
    if (saveBtn) {
      saveBtn.disabled = count === 0;
      saveBtn.textContent = count
        ? t('scripts:import.buttonCount', { count: format.formatNumber(count) })
        : t('scripts:action.import');
    }
    if (selectAll) {
      selectAll.checked = checks.length > 0 && count === checks.length;
      selectAll.indeterminate = count > 0 && count < checks.length;
      selectAll.disabled = checks.length === 0;
    }
  }

  checks.forEach(function(input) {
    input.addEventListener('change', refreshState);
  });

  if (selectAll) {
    selectAll.addEventListener('change', function() {
      checks.forEach(function(input) { input.checked = selectAll.checked; });
      refreshState();
    });
  }

  refreshState();
}

async function discoverScripts() {
  if (!currentProject) return;

  if (!currentProject.folder_path) {
    showToast(t('scripts:folderRequired'), true);
    return;
  }

  const button = document.getElementById('btnDiscoverScripts');
  const originalHTML = button ? button.innerHTML : '';
  if (button) {
    button.disabled = true;
    button.innerHTML = svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('scripts:discover.searching'));
  }

  try {
    const data = await api.discoverScripts(currentProject.id);
    openDiscoverModal(data);
  } catch (err) {
    showToast(getErrorMessage(err, t, t('scripts:error.discoverFailed')), true);
  } finally {
    if (button && document.body.contains(button)) {
      button.disabled = false;
      button.innerHTML = originalHTML;
    }
  }
}

function envToLines(env) {
  if (!env || typeof env !== 'object') return '';
  return Object.keys(env).map(function(key) {
    return key + '=' + String(env[key]);
  }).join('\n');
}

function parseEnvLines(text) {
  const env = {};
  const lines = String(text || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.charAt(0) === '#') continue;
    const idx = line.indexOf('=');
    if (idx < 1) {
      const err = new Error(t('scripts:env.formatError'));
      err.code = 'VALIDATION';
      throw err;
    }
    const key = line.slice(0, idx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      const err = new Error(t('scripts:env.keyError', { key: key }));
      err.code = 'VALIDATION';
      throw err;
    }
    env[key] = line.slice(idx + 1);
  }
  return env;
}

function shellHint(id) {
  const value = id || (terminalInfo && terminalInfo.shell) || 'auto';
  if (value === 'auto') {
    return t('scripts:shellHint.auto', { shell: shellDisplayName('auto') });
  }
  if (value === 'cmd') return t('scripts:shellHint.cmd');
  if (value === 'powershell') return t('scripts:shellHint.powershell');
  if (value === 'pwsh') return t('scripts:shellHint.pwsh');
  if (value === 'bash') return t('scripts:shellHint.bash');
  return '';
}

function switchRow(id, label, desc, checked) {
  return '<label class="switch-row" for="' + id + '">' +
    '<span class="switch-text">' +
      '<span class="switch-label">' + escapeHTML(label) + '</span>' +
      (desc ? '<span class="switch-desc">' + escapeHTML(desc) + '</span>' : '') +
    '</span>' +
    '<span class="switch"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '>' +
    '<span class="switch-track"></span></span>' +
  '</label>';
}

async function openScriptModal(script) {
  await loadTerminalInfo(false);

  const isEdit = !!script;
  const shells = terminalInfo && Array.isArray(terminalInfo.shells) ? terminalInfo.shells : [];
  const inheritedId = (terminalInfo && terminalInfo.shell) || 'auto';

  let shellOptions = '<option value="">' + escapeHTML(t('scripts:modal.inheritShell', { shell: shellDisplayName(inheritedId) })) + '</option>';
  shellOptions += shells.map(function(shell) {
    const selected = script && script.shell === shell.id ? ' selected' : '';
    const disabled = shell.available ? '' : ' disabled';
    const label = shell.available ? shell.label : t('scripts:modal.shellUnavailable', { label: shell.label });
    return '<option value="' + escAttr(shell.id) + '"' + selected + disabled + '>' +
      escapeHTML(label) + '</option>';
  }).join('');

  const body = '' +
    '<div class="form-group">' +
      '<span class="form-label">' + escapeHTML(t('scripts:modal.labelName')) + '</span>' +
      '<input class="form-input" id="scriptName" maxlength="80" placeholder="' + escAttr(t('scripts:modal.namePlaceholder')) + '" value="' + escAttr(script ? script.name : '') + '">' +
    '</div>' +
    '<div class="form-group">' +
      '<span class="form-label">' + escapeHTML(t('scripts:modal.labelCommand')) + '</span>' +
      '<textarea class="form-input script-command-input" id="scriptCommand" rows="4" spellcheck="false" placeholder="npm run dev">' + escapeHTML(script ? script.command : '') + '</textarea>' +
    '</div>' +
    '<div class="form-grid">' +
      '<div class="form-group">' +
        '<span class="form-label">' + escapeHTML(t('scripts:modal.labelWorkdir')) + '</span>' +
        '<input class="form-input" id="scriptWorkdir" placeholder="' + escAttr(t('scripts:modal.workdirPlaceholder')) + '" value="' + escAttr(script ? script.workdir : '') + '">' +
        '<p class="script-field-hint">' + escapeHTML(t('scripts:modal.workdirHint')) + '</p>' +
      '</div>' +
      '<div class="form-group">' +
        '<span class="form-label">' + escapeHTML(t('scripts:modal.labelShell')) + '</span>' +
        '<select class="form-input" id="scriptShell">' + shellOptions + '</select>' +
      '</div>' +
    '</div>' +
    '<p class="script-field-hint" id="scriptShellHint">' + escapeHTML(shellHint(script ? script.shell : '')) + '</p>' +
    '<div class="form-group">' +
      '<span class="form-label">' + escapeHTML(t('scripts:modal.labelEnv')) + '</span>' +
      '<textarea class="form-input script-env-input" id="scriptEnv" rows="3" spellcheck="false" placeholder="API_URL=http://localhost:3000">' + escapeHTML(script ? envToLines(script.env) : '') + '</textarea>' +
    '</div>' +
    '<div class="script-switches">' +
      switchRow('scriptConfirm', t('scripts:modal.confirmSwitch'), t('scripts:modal.confirmSwitchDesc'), script ? !!script.confirm : true) +
      switchRow('scriptAutoStart', t('scripts:modal.autoStartSwitch'), t('scripts:modal.autoStartSwitchDesc'), script ? !!script.auto_start : false) +
    '</div>';

  const footer = '<button class="btn btn-secondary modal-close-x" type="button">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
    '<button class="btn btn-primary" id="modalSaveBtn" type="button">' +
    escapeHTML(isEdit ? t('scripts:action.save') : t('scripts:action.add')) + '</button>';

  const overlay = openModal(escapeHTML(isEdit ? t('scripts:modal.titleEdit') : t('scripts:modal.titleNew')), body, async function(el) {
    const name = el.querySelector('#scriptName').value.trim();
    const command = el.querySelector('#scriptCommand').value.trim();
    const workdir = el.querySelector('#scriptWorkdir').value.trim();
    const shell = el.querySelector('#scriptShell').value;
    const autoStart = el.querySelector('#scriptAutoStart').checked;
    const confirm = autoStart ? false : el.querySelector('#scriptConfirm').checked;

    if (!name) { showToast(t('scripts:modal.nameRequired'), true); return false; }
    if (!command) { showToast(t('scripts:modal.commandRequired'), true); return false; }

    let env;
    try {
      env = parseEnvLines(el.querySelector('#scriptEnv').value);
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }

    const payload = {
      name: name,
      command: command,
      workdir: workdir,
      shell: shell,
      env: env,
      confirm: confirm,
      auto_start: autoStart
    };

    try {
      if (isEdit) await api.updateScript(currentProject.id, script.id, payload);
      else await api.createScript(currentProject.id, payload);
      showToast(isEdit ? t('scripts:modal.saved') : t('scripts:modal.added'));
      await refreshAfterChange();
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('scripts:error.saveFailed')), true);
      return false;
    }
  }, { footer });

  const shellSelect = overlay.querySelector('#scriptShell');
  const shellHintEl = overlay.querySelector('#scriptShellHint');
  const autoStartInput = overlay.querySelector('#scriptAutoStart');
  const confirmInput = overlay.querySelector('#scriptConfirm');

  function updateShellHint() {
    shellHintEl.textContent = shellHint(shellSelect.value);
  }

  function updateAutoStart() {
    if (autoStartInput.checked) {
      confirmInput.checked = false;
      confirmInput.disabled = true;
    } else {
      confirmInput.disabled = false;
    }
  }

  shellSelect.addEventListener('change', updateShellHint);
  autoStartInput.addEventListener('change', updateAutoStart);
  updateAutoStart();
}

function bindScriptsTab(proj, opts) {
  currentProject = proj;
  refreshCallback = opts && opts.refresh ? opts.refresh : refreshCallback;
  ensureScriptEvents();

  const container = document.querySelector('.app-main .container');
  if (container) container.classList.add('scripts-container');

  const addBtn = document.getElementById('btnAddScript');
  if (addBtn) addBtn.addEventListener('click', function() { openScriptModal(null); });

  const discoverBtn = document.getElementById('btnDiscoverScripts');
  if (discoverBtn) discoverBtn.addEventListener('click', discoverScripts);

  const refreshBtn = document.getElementById('btnRefreshScripts');
  if (refreshBtn) refreshBtn.addEventListener('click', function() { reloadScripts(); });

  const stopAllBtn = document.getElementById('btnStopAllScripts');
  if (stopAllBtn) stopAllBtn.addEventListener('click', stopAllScripts);

  const list = document.getElementById('scriptsList');
  if (list) {
    list.addEventListener('click', function(e) {
      const card = e.target.closest('.script-card');
      if (!card) return;
      const script = scriptsCache.find(function(s) { return s.id === card.dataset.scriptId; });
      if (!script) return;

      const actionEl = e.target.closest('[data-act]');
      const action = actionEl ? actionEl.dataset.act : 'select';

      if (action === 'select') {
        selectedScriptId = script.id;
        paintList();
        paintConsole();
      } else if (action === 'run') {
        runScript(script);
      } else if (action === 'restart') {
        restartScript(script);
      } else if (action === 'stop') {
        stopScript(script);
      } else if (action === 'edit') {
        openScriptModal(script);
      } else if (action === 'delete') {
        deleteScript(script);
      }
    });

    list.addEventListener('contextmenu', function(e) {
      const card = e.target.closest('.script-card');
      if (!card) return;
      const script = scriptsCache.find(function(s) { return s.id === card.dataset.scriptId; });
      if (!script) return;

      selectedScriptId = script.id;
      list.querySelectorAll('.script-card').forEach(function(item) {
        item.classList.toggle('active', item.dataset.scriptId === script.id);
      });
      paintConsole();

      const state = getState(script.id);
      const running = state.status === 'running';
      const canRun = !!(currentProject && currentProject.folder_path);
      const items = [
        { label: escapeHTML(script.favorite ? t('scripts:action.favoriteRemove') : t('scripts:action.favoriteAdd')), icon: script.favorite ? 'star-filled' : 'star', action: function() { toggleFavorite(script); } },
        { label: escapeHTML(t('scripts:action.duplicate')), icon: 'duplicate', action: function() { duplicateScript(script); } },
        { separator: true },
        { label: escapeHTML(t('scripts:action.edit')), icon: 'edit', action: function() { openScriptModal(script); } }
      ];

      if (running) {
        items.push({ label: escapeHTML(t('scripts:action.restart')), icon: 'refresh', action: function() { restartScript(script); } });
        items.push({ label: escapeHTML(t('scripts:action.stop')), icon: 'stop', danger: true, action: function() { stopScript(script); } });
      } else if (canRun) {
        items.push({ label: escapeHTML(t('scripts:action.run')), icon: 'play', action: function() { runScript(script); } });
      }

      items.push({ separator: true });
      items.push({ label: escapeHTML(t('scripts:action.delete')), icon: 'trash', danger: true, action: function() { deleteScript(script); } });

      showMenu(e, items);
    });

    list.addEventListener('dragstart', function(e) {
      const card = e.target.closest('.script-card');
      if (!card) return;
      draggedScriptId = card.dataset.scriptId;
      card.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', draggedScriptId); } catch (err) {}
      }
    });

    list.addEventListener('dragover', function(e) {
      const card = e.target.closest('.script-card');
      if (!card || !draggedScriptId || card.dataset.scriptId === draggedScriptId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const previous = list.querySelector('.script-card.drag-over');
      if (previous && previous !== card) previous.classList.remove('drag-over');
      card.classList.add('drag-over');
    });

    list.addEventListener('dragleave', function(e) {
      const card = e.target.closest('.script-card');
      if (card && !card.contains(e.relatedTarget)) card.classList.remove('drag-over');
    });

    list.addEventListener('dragend', function() {
      draggedScriptId = null;
      list.querySelectorAll('.script-card.dragging, .script-card.drag-over').forEach(function(card) {
        card.classList.remove('dragging', 'drag-over');
      });
    });

    list.addEventListener('drop', async function(e) {
      const target = e.target.closest('.script-card');
      const sourceId = draggedScriptId || (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '');
      if (!target || !sourceId) return;
      e.preventDefault();

      const fromIndex = scriptsCache.findIndex(function(s) { return s.id === sourceId; });
      const toIndex = scriptsCache.findIndex(function(s) { return s.id === target.dataset.scriptId; });
      draggedScriptId = null;
      list.querySelectorAll('.script-card.dragging, .script-card.drag-over').forEach(function(card) {
        card.classList.remove('dragging', 'drag-over');
      });

      if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return;

      const moved = scriptsCache.splice(fromIndex, 1)[0];
      scriptsCache.splice(toIndex, 0, moved);
      selectedScriptId = moved.id;
      paintList();
      paintConsole();

      try {
        await api.reorderScripts(currentProject.id, scriptsCache.map(function(s) { return s.id; }));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('scripts:error.reorderFailed')), true);
        await reloadScripts();
      }
    });
  }

  const consoleInput = document.getElementById('scriptConsoleInput');
  if (consoleInput) {
    consoleInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        runConsoleInput();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        navigateConsoleHistory(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        navigateConsoleHistory(1);
      } else if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        clearConsoleOutput();
      } else if (e.ctrlKey && (e.key === 'c' || e.key === 'C') && consoleInput.value) {
        // Как в терминале: Ctrl+C сбрасывает введённую строку.
        e.preventDefault();
        consoleInput.value = '';
        consoleHistoryIndex = consoleHistory.length;
      }
    });

    consoleInput.addEventListener('input', function() {
      consoleHistoryIndex = consoleHistory.length;
    });
  }

  const consoleEl = document.getElementById('scriptConsole');
  if (consoleEl) {
    consoleEl.addEventListener('click', function(e) {
      const link = e.target.closest('.script-link');
      if (link) {
        e.preventDefault();
        e.stopPropagation();
        openScriptLink(link.dataset.url || link.getAttribute('href'));
        return;
      }

      if (e.target.closest('#btnResetScriptConsole')) {
        if (!selectedScriptId) return;
        api.resetConsoleTerminal(currentProject.id, selectedScriptId).then(function() {
          const state = getState(selectedScriptId);
          state.terminalActive = false;
          state.terminalRunId = null;
          state.cwd = '';
          paintConsole();
        }).catch(function(err) {
          showToast(getErrorMessage(err, t, t('scripts:error.terminalRestartFailed')), true);
        });
      } else if (e.target.closest('#btnClearScriptConsole')) {
        clearConsoleOutput();
      } else if (e.target.closest('#btnCopyScriptConsole')) {
        if (!selectedScriptId) return;
        const state = getState(selectedScriptId);
        const text = state.lines.map(function(line) { return line.text; }).join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function() {
            showToast(t('scripts:console.copySuccess'));
          }).catch(function() {
            showToast(t('scripts:console.copyFailed'), true);
          });
        } else {
          showToast(t('scripts:console.copyFailed'), true);
        }
      } else if (!e.target.closest('button') && (e.target.closest('#scriptConsoleBody') || e.target.closest('.script-console-foot'))) {
        // Клик по выводу ставит курсор в строку терминала (если текст не выделяют).
        const selection = window.getSelection ? String(window.getSelection()) : '';
        if (!selection) focusConsoleInput();
      }
    });
  }

  paintList();
  paintConsole();
  syncStatusFromServer();

  ensureFitEvents();
  scheduleFitScriptsSection(true);
}

function maybeAutostart(proj) {
  if (!proj || !proj.id || !proj.folder_path) return;
  if (proj.status === 'archive') return;
  if (!Array.isArray(proj.scripts) || !proj.scripts.some(function(s) { return s.auto_start; })) return;

  api.autostartScripts(proj.id).then(function(result) {
    if (result && result.errors && result.errors.length) {
      showToast(t('scripts:autostart.failed', { error: result.errors[0].error }), true);
    }
  }).catch(function() {});
}

ensureScriptEvents();

export { renderScriptsTab, bindScriptsTab, maybeAutostart };
