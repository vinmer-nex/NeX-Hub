// Вкладка Git: состояние репозитория проекта, diff, история, ветки и теги.
// Все команды выполняет главный процесс (electron/controllers/gitController.js),
// здесь только чтение данных и безопасные действия по явному клику.
import api from '../api.js';
import store from '../store.js';
import { svgIcon, escapeHTML, formatDate, showToast } from '../utils/dom.js';
import { highlightText } from '../utils/format.js';
import { openExternalLink } from '../utils/links.js';
import { openModal } from './modal.js';

const LOG_LIMIT = 30;
const DIFF_LINE_LIMIT = 4000;
const OPERATION_LABELS = {
  merge: 'Merge',
  rebase: 'Rebase',
  'cherry-pick': 'Cherry-pick',
  revert: 'Revert'
};

const S = {
  projectId: null,
  proj: null,
  projectName: '',
  folderPath: '',
  versions: [],
  status: null,
  statusError: null,
  view: 'changes',
  log: [],
  logHasMore: false,
  logLoading: false,
  logSkip: 0,
  logLoaded: false,
  query: '',
  searchResults: null,
  searchHasMore: false,
  searchLoading: false,
  searchGen: 0,
  selected: null,
  detailCache: new Map(),
  detailLoading: '',
  diffs: new Map(),
  collapsed: new Set(),
  menu: '',
  message: '',
  busy: '',
  requestToken: 0,
  gen: 0,
  ctxRefresh: null
};

let boundRoot = null;
let docKeydownBound = false;
let searchTimer = null;

function esc(value) {
  return escapeHTML(String(value == null ? '' : value));
}

function escAttr(value) {
  return esc(value).replace(/"/g, '&quot;');
}

function icon(name, size) {
  return svgIcon(name, size || 'sm');
}

function syncCommitHeight() {
  const input = document.getElementById('gitCommitMsg');
  if (!input) return;
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 96) + 'px';
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

function fileCount(n) {
  return n + ' ' + plural(n, 'файл', 'файла', 'файлов');
}

function whenLabel(timestamp) {
  if (!timestamp) return '';
  return formatDate(new Date(timestamp * 1000).toISOString());
}

function dateLabel(timestamp) {
  if (!timestamp) return 'Без даты';
  const d = new Date(timestamp * 1000);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start - day) / 86400000);
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Вчера';
  return d.toLocaleDateString('ru', { day: 'numeric', month: 'long' });
}

function statusClass(status) {
  switch (status) {
    case 'A': return 'A';
    case 'D': return 'D';
    case 'R': return 'R';
    case '?': return 'Q';
    case 'U': return 'U';
    default: return 'M';
  }
}

function renderPath(path) {
  const value = String(path || '');
  const at = value.lastIndexOf('/');
  if (at < 0) return esc(value);
  return '<span class="git-dir">' + esc(value.slice(0, at + 1)) + '</span>' + esc(value.slice(at + 1));
}

function isConflictState() {
  return !!(S.status && S.status.conflicts && S.status.conflicts.length > 0);
}

function operationLabel(op) {
  return OPERATION_LABELS[op] || 'Операция';
}

// ==================== состояние ====================

function resetGitState() {
  S.gen += 1;
  S.searchGen += 1;
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  S.status = null;
  S.statusError = null;
  S.view = 'changes';
  S.log = [];
  S.logHasMore = false;
  S.logLoading = false;
  S.logSkip = 0;
  S.logLoaded = false;
  S.query = '';
  S.searchResults = null;
  S.searchHasMore = false;
  S.searchLoading = false;
  S.selected = null;
  S.detailCache = new Map();
  S.detailLoading = '';
  S.diffs = new Map();
  S.collapsed = new Set();
  S.menu = '';
  S.message = '';
  S.busy = '';
  S.requestToken += 1;
}

function initFor(proj) {
  const folder = proj.folder_path || '';
  if (S.projectId !== proj.id) {
    resetGitState();
    S.projectId = proj.id;
  } else if (S.folderPath !== folder) {
    resetGitState();
  }
  S.proj = proj;
  S.projectName = proj.name || '';
  S.folderPath = folder;
  S.versions = Array.isArray(proj.versions) ? proj.versions.slice() : [];
}

function render() {
  const root = document.getElementById('gitRoot');
  if (!root || !S.projectId) return;
  root.innerHTML = renderBody();
  syncCommitHeight();
  if (S.status && S.status.state === 'ok' && S.view === 'history' &&
      S.query.trim() && !S.searchResults && !S.searchLoading) {
    runSearch();
  }
}

// ==================== публичные точки входа ====================

export function renderGitTab(proj) {
  initFor(proj);
  return '<div class="git-tab" id="gitRoot">' + renderBody() + '</div>';
}

export function bindGitTab(proj, options) {
  initFor(proj);
  S.ctxRefresh = options && options.refresh ? options.refresh : null;

  const root = document.getElementById('gitRoot');
  if (!root) return;

  if (boundRoot !== root) {
    boundRoot = root;
    root.addEventListener('click', onRootClick);
    root.addEventListener('input', onRootInput);
    root.addEventListener('keydown', onRootKeydown);
  }

  if (!docKeydownBound) {
    docKeydownBound = true;
    document.addEventListener('keydown', onDocumentKeydown);
    document.addEventListener('click', onDocumentClick);
  }

  loadStatus({ silent: !!S.status });
}

// ==================== загрузка данных ====================

async function loadStatus(options) {
  options = options || {};
  const token = ++S.requestToken;
  if (!S.status) render();

  try {
    const data = await api.gitStatus(S.projectId);
    if (token !== S.requestToken) return;
    if (data && data.state === 'ok') {
      S.status = data;
      S.statusError = null;
      if (isConflictState()) {
        S.view = 'changes';
      }
      if (S.selected && !S.log.some(function(c) { return c.hash === S.selected; })) {
        S.selected = null;
      }
    } else {
      S.status = null;
      S.statusError = data || { state: 'error', message: 'Не удалось прочитать репозиторий' };
    }
  } catch (err) {
    if (token !== S.requestToken) return;
    S.status = null;
    S.statusError = { state: 'error', message: (err && err.message) || 'Не удалось прочитать репозиторий' };
  }

  render();
  if (S.status && S.status.state === 'ok' && S.view === 'history' && !S.logLoaded && !options.keepHistory) {
    loadLog(true);
  }
}

async function loadLog(reset) {
  if (!S.status || S.status.state !== 'ok') return;
  if (reset) {
    S.log = [];
    S.logHasMore = false;
    S.logSkip = 0;
    S.logLoaded = false;
  }
  if (S.logLoading || (!S.logHasMore && S.logLoaded)) return;

  const gen = S.gen;
  S.logLoading = true;
  if (S.view === 'history') renderHistoryContentOnly();

  try {
    const data = await api.gitLog(S.projectId, { limit: LOG_LIMIT, skip: S.logSkip });
    if (gen !== S.gen) return;
    if (data && data.commits) {
      const known = new Set(S.log.map(function(c) { return c.hash; }));
      data.commits.forEach(function(commit) {
        if (!known.has(commit.hash)) S.log.push(commit);
      });
      S.logSkip = S.log.length;
      S.logHasMore = !!data.hasMore;
      S.logLoaded = true;
    } else {
      S.logHasMore = false;
      S.logLoaded = true;
    }
  } catch (err) {
    if (gen !== S.gen) return;
    S.logHasMore = false;
    S.logLoaded = true;
    showToast((err && err.message) || 'Не удалось загрузить историю', true);
  }

  S.logLoading = false;
  if (S.view === 'history') renderHistoryContentOnly();
}

// Поиск по истории выполняет бэкенд: он ищет по всем загруженным коммитам
// (до 300), а не только по первым тридцати, которые уже есть на клиенте.
async function runSearch() {
  const query = S.query.trim();
  const gen = S.gen;
  const token = ++S.searchGen;

  if (!query) {
    S.searchResults = null;
    S.searchHasMore = false;
    S.searchLoading = false;
    renderHistoryContentOnly();
    return;
  }

  S.searchLoading = true;
  renderHistoryContentOnly();

  try {
    const data = await api.gitLog(S.projectId, { limit: LOG_LIMIT, q: query });
    if (gen !== S.gen || token !== S.searchGen) return;
    S.searchResults = (data && data.commits) || [];
    S.searchHasMore = !!(data && data.hasMore);
  } catch (err) {
    if (gen !== S.gen || token !== S.searchGen) return;
    S.searchResults = [];
    S.searchHasMore = false;
    showToast((err && err.message) || 'Не удалось выполнить поиск', true);
  }

  S.searchLoading = false;
  renderHistoryContentOnly();
}

function scheduleSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  const query = S.query.trim();
  if (!query) {
    runSearch();
    return;
  }
  searchTimer = setTimeout(function() {
    searchTimer = null;
    runSearch();
  }, 220);
}

function renderHistoryContentOnly() {
  const node = document.getElementById('gitHistoryContent');
  if (node) node.innerHTML = renderHistoryContent();
}

// ==================== каркас ====================

function renderBody() {
  if (S.statusError) return renderStateScreen(S.statusError);
  if (!S.status) return renderLoading();
  return renderToolbar() + renderBoard();
}

function renderLoading() {
  return '<div class="git-loading">' + icon('git-commit', 'lg') +
    '<span>Читаю репозиторий…</span></div>';
}

function renderBoard() {
  return '<div class="git-board">' +
    renderSubbar() +
    (isConflictState() ? renderConflictBoard() : (S.view === 'history' ? renderHistoryBoard() : renderChangesBoard())) +
  '</div>';
}

function renderToolbar() {
  const status = S.status;
  const detached = !!status.detached;
  const branchLabel = detached ? ('@' + (status.shortHead || 'detached')) : (status.branch || '—');
  const counts = (status.ahead || status.behind)
    ? '<span class="git-sync-counts">' +
        (status.ahead ? '↑' + status.ahead : '') +
        (status.ahead && status.behind ? ' ' : '') +
        (status.behind ? '↓' + status.behind : '') +
      '</span>'
    : '';

  let html = '<div class="git-toolbar">';
  html += '<div class="git-menu-wrap git-branch-wrap">' +
    '<button class="btn btn-sm btn-secondary git-branch-btn" type="button" data-git-act="menu" data-menu="branch" aria-haspopup="menu" title="' + escAttr(status.root) + '">' +
      icon('git-branch') + '<span class="git-branch-name">' + esc(branchLabel) + '</span>' + icon('chevron-down') +
    '</button>' +
    renderBranchMenu() +
  '</div>';

  if (detached) {
    html += '<span class="git-pill is-warn" title="HEAD не указывает на ветку">detached</span>';
  }
  if (status.operation) {
    html += '<span class="git-pill is-warn">' + esc(operationLabel(status.operation)) + '</span>';
  }
  if (status.counts.files) {
    html += '<span class="git-dirty-pill"><span class="dot"></span>' + fileCount(status.counts.files) + '</span>';
  }

  html += '<span class="git-toolbar-spacer"></span>';

  if (status.remote) {
    html += '<div class="git-menu-wrap git-sync-wrap">' +
      '<span class="git-split">' +
        '<button class="btn btn-sm btn-primary git-sync-btn" type="button" data-git-act="fetch"' +
          (S.busy === 'fetch' ? ' disabled' : '') + ' title="Получить изменения без слияния">' +
          icon('refresh') + '<span>Синхронизировать</span>' + counts +
        '</button>' +
        '<button class="btn btn-sm btn-primary git-caret" type="button" data-git-act="menu" data-menu="sync" aria-label="Действия синхронизации">' +
          icon('chevron-down') +
        '</button>' +
      '</span>' +
      renderSyncMenu() +
    '</div>';
  } else {
    html += '<span class="git-pill" title="Удалённый репозиторий не настроен">локальный репозиторий</span>';
  }

  html += '<div class="git-menu-wrap git-more-wrap">' +
    '<button class="btn btn-sm btn-tertiary btn-icon git-icon-btn" type="button" data-git-act="menu" data-menu="more" aria-label="Ещё" title="Ещё">' +
      icon('ellipsis') +
    '</button>' +
    renderMoreMenu() +
  '</div>';

  html += '</div>';
  return html;
}

function closeMenuMarkup(name, align) {
  return '<div class="git-menu' + (align === 'left' ? ' align-left' : '') + (S.menu === name ? ' open' : '') + '" role="menu">';
}

// ==================== меню ====================

function renderBranchMenu() {
  const status = S.status;
  let html = closeMenuMarkup('branch', 'left');
  html += '<div class="git-menu-label">Ветки</div>';

  if (!status.branches.length) {
    html += '<div class="git-menu-empty">Веток пока нет</div>';
  }

  status.branches.forEach(function(branch) {
    const meta = branch.current
      ? 'текущая'
      : ((branch.ahead ? '↑' + branch.ahead : '') + (branch.behind ? ' ↓' + branch.behind : '')).trim();
    html += '<button class="git-branch-row' + (branch.current ? ' current' : '') + '" type="button" role="menuitem" ' +
      'data-git-act="switch-branch" data-branch="' + escAttr(branch.name) + '"' +
      (branch.current ? ' disabled' : '') + '>' +
      (branch.current ? icon('check') : icon('git-branch')) +
      '<span class="b-name">' + esc(branch.name) + '</span>' +
      (meta ? '<span class="b-meta">' + esc(meta) + '</span>' : '') +
    '</button>';
  });

  html += '<div class="git-menu-sep"></div>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="create-branch">' +
    icon('plus') + 'Создать ветку…</button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="remote-branches">' +
    icon('external-link') + 'Удалённые ветки…</button>';
  html += '</div>';
  return html;
}

function renderSyncMenu() {
  const status = S.status;
  const upstream = !!status.upstream;
  let html = closeMenuMarkup('sync', 'right');
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="fetch"' +
    (S.busy === 'fetch' ? ' disabled' : '') + '>' +
    icon('refresh') + 'Fetch<span class="hint">безопасно</span></button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="pull"' +
    (!status.behind || S.busy === 'pull' ? ' disabled' : '') + '>' +
    icon('arrow-down') + 'Pull<span class="hint">fast-forward' + (status.behind ? ' · ↓' + status.behind : '') + '</span></button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="push"' +
    ((!status.hasCommits || (!status.ahead && upstream) || S.busy === 'push') ? ' disabled' : '') + '>' +
    icon('arrow-up') + 'Push<span class="hint">' +
      (!status.hasCommits ? 'сначала коммит' : (upstream ? (status.ahead ? '↑' + status.ahead : 'нет коммитов') : 'назначить upstream')) +
    '</span></button>';
  html += '</div>';
  return html;
}

function renderMoreMenu() {
  const status = S.status;
  let html = closeMenuMarkup('more', 'right');
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="refresh">' +
    icon('refresh') + 'Обновить<span class="hint">R</span></button>';
  html += '<div class="git-menu-sep"></div>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="open-folder">' +
    icon('folder') + 'Открыть папку</button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="open-editor">' +
    icon('code') + 'Открыть в редакторе</button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="copy-path">' +
    icon('copy') + 'Скопировать путь</button>';
  html += '<div class="git-menu-sep"></div>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="tags">' +
    icon('tag') + 'Теги и версии…</button>';
  if (status.remote && status.remote.web) {
    html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="open-url" data-url="' + escAttr(status.remote.web) + '">' +
      icon('external-link') + 'Репозиторий на ' + esc(status.remote.host || 'сервере') + '</button>';
  }
  html += '<div class="git-menu-sep"></div>';
  html += '<div class="git-menu-note">' + icon('git-commit') + ' Git ' + esc(status.gitVersion || '') + '</div>';
  html += '</div>';
  return html;
}

// ==================== панель вида ====================

function renderSubbar() {
  if (isConflictState()) {
    const count = S.status.conflicts.length;
    return '<div class="git-subbar">' +
      '<div class="git-seg"><button class="active" type="button">Конфликты <span class="count">' + count + '</span></button></div>' +
      '<div class="git-subbar-right"><span class="git-subbar-hint">' +
        (S.status.operation ? esc(operationLabel(S.status.operation)) + ' не завершён' : 'есть неразрешённые файлы') +
      '</span></div>' +
    '</div>';
  }

  const total = S.status.counts.files;
  return '<div class="git-subbar">' +
    '<div class="git-seg" role="tablist">' +
      '<button class="' + (S.view === 'changes' ? 'active' : '') + '" type="button" data-git-act="view" data-view="changes">' +
        'Изменения <span class="count">' + total + '</span></button>' +
      '<button class="' + (S.view === 'history' ? 'active' : '') + '" type="button" data-git-act="view" data-view="history">' +
        'История</button>' +
    '</div>' +
    (S.view === 'history'
      ? '<div class="git-subbar-right"><div class="git-searchbox">' + icon('search') +
          '<input id="gitHistorySearch" placeholder="Сообщение, автор или хеш" value="' + escAttr(S.query) + '" autocomplete="off">' +
          '<kbd>/</kbd></div></div>'
      : '') +
  '</div>';
}

// ==================== изменения ====================

function renderChangesBoard() {
  const status = S.status;
  const files = status.files;
  let html = '';

  if (status.operation && !status.conflicts.length) {
    html += renderOperationBanner();
  }

  if (!files.length) {
    html += renderClean();
  } else {
    const staged = files.filter(function(f) { return f.staged && !f.conflict; });
    const modified = files.filter(function(f) { return !f.staged && !f.untracked && !f.conflict; });
    const untracked = files.filter(function(f) { return f.untracked; });

    if (staged.length) html += renderGroup('staged', 'Подготовлено', staged, false);
    if (modified.length) html += renderGroup('changes', 'Изменения', modified, true);
    if (untracked.length) html += renderGroup('untracked', 'Новые файлы', untracked, true);
    html += renderCommitBar();
  }

  return html;
}

function renderOperationBanner() {
  const op = S.status.operation;
  return '<div class="git-alert git-op-banner">' + icon('alert') +
    '<div class="git-alert-text"><b>' + esc(operationLabel(op)) + ' не завершён</b>' +
      '<span>Конфликтов больше нет. Завершите операцию или прервите её.</span></div>' +
    '<div class="git-alert-actions">' +
      '<button class="btn btn-sm btn-secondary" type="button" data-git-act="abort-op">Прервать</button>' +
      '<button class="btn btn-sm btn-primary" type="button" data-git-act="continue-op">Завершить</button>' +
    '</div>' +
  '</div>';
}

function renderGroup(id, title, files, stageable) {
  const collapsed = S.collapsed.has(id);
  let html = '<div class="git-group' + (collapsed ? ' collapsed' : '') + '">' +
    '<div class="git-group-head">' +
      '<button class="git-group-toggle" type="button" data-git-act="toggle-group" data-group="' + id + '">' +
        icon('chevron-down', 'chev') + '<span>' + esc(title) + '</span>' +
        '<span class="git-group-count">' + files.length + '</span>' +
      '</button>' +
      (stageable
        ? '<button class="git-stage-all" type="button" data-git-act="stage-group" data-group="' + id + '" title="Подготовить все файлы" aria-label="Подготовить все файлы">' + icon('plus') + '</button>'
        : '') +
    '</div>';

  if (!collapsed) {
    html += files.map(renderFileRow).join('');
  }
  return html + '</div>';
}

function renderFileRow(file) {
  const key = (file.staged ? 's' : 'u') + ':' + file.path;
  const open = S.diffs.has(key) && !S.diffs.get(key).collapsed;
  const status = file.status || 'M';

  let stats = '';
  if (file.untracked) {
    stats = '<span class="git-stat git-stat-new">новый</span>';
  } else if (file.binary) {
    stats = '<span class="git-stat git-stat-bin">bin</span>';
  } else {
    if (file.add) stats += '<span class="git-stat git-add">+' + file.add + '</span>';
    if (file.del) stats += '<span class="git-stat git-del">−' + file.del + '</span>';
  }

  return '<div class="git-file' + (file.staged ? ' staged' : '') + (open ? ' open' : '') + '" ' +
      'role="button" tabindex="0" data-git-act="diff" data-key="' + escAttr(key) + '" data-path="' + escAttr(file.path) + '" data-staged="' + (file.staged ? '1' : '0') + '">' +
    '<button class="git-check" type="button" data-git-act="stage" data-path="' + escAttr(file.path) + '" data-staged="' + (file.staged ? '1' : '0') + '" ' +
      'title="' + (file.staged ? 'Снять с подготовки' : 'Подготовить файл') + '" aria-label="' + (file.staged ? 'Снять с подготовки' : 'Подготовить файл') + '">' +
      icon('check') +
    '</button>' +
    '<span class="git-status st-' + statusClass(status) + '">' + esc(status) + '</span>' +
    '<span class="git-path">' + renderPath(file.path) + '</span>' +
    '<span class="git-file-meta">' + stats + '</span>' +
  '</div>' +
  (open ? renderDiffBlock(file, key) : '');
}

function renderDiffBlock(file, key) {
  const entry = S.diffs.get(key) || {};
  let body = '';

  if (entry.loading) {
    body = '<div class="git-diff-note">Загрузка diff…</div>';
  } else if (entry.error) {
    body = '<div class="git-diff-note">' + esc(entry.error) + '</div>';
  } else if (!entry.data) {
    body = '<div class="git-diff-note">Загрузка diff…</div>';
  } else if (entry.data.binary) {
    body = '<div class="git-diff-note">' + esc(entry.data.note || 'Бинарный файл — diff недоступен') + '</div>';
  } else if (!entry.data.diff) {
    body = '<div class="git-diff-note">' + esc(entry.data.note || 'Diff недоступен') + '</div>';
  } else {
    const parsed = parseDiff(entry.data.diff);
    body = '<div class="git-diff-body">' + parsed.lines.map(renderDiffLine).join('') + '</div>' +
      (entry.data.truncated ? '<div class="git-diff-note">' + esc(entry.data.note || 'Diff показан не полностью') + '</div>' : '') +
      (parsed.truncated ? '<div class="git-diff-note">Показаны первые ' + DIFF_LINE_LIMIT + ' строк — откройте файл в редакторе для полного diff</div>' : '');
  }

  return '<div class="git-diff" data-diff-key="' + escAttr(key) + '">' +
    '<div class="git-diff-top"><code>' + esc(file.path) + '</code>' +
      (file.openPath != null && file.openPath !== '' && file.status !== 'D'
        ? '<button class="git-diff-open" type="button" data-git-act="open-file" data-path="' + escAttr(file.openPath) + '">' + icon('external-link') + 'Открыть в редакторе</button>'
        : '') +
    '</div>' +
    body +
  '</div>';
}

function parseDiff(raw) {
  const lines = [];
  let oldLine = 0;
  let newLine = 0;
  let shown = 0;
  let truncated = false;

  String(raw || '').split('\n').forEach(function(line) {
    if (shown >= DIFF_LINE_LIMIT) {
      truncated = true;
      return;
    }

    if (/^@@/.test(line)) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (match) {
        oldLine = parseInt(match[1], 10) || 0;
        newLine = parseInt(match[2], 10) || 0;
      }
      lines.push({ t: 'hunk', s: line });
      shown += 1;
      return;
    }

    if (/^(diff --git |index |--- |\+\+\+ |new file mode|deleted file mode|old mode |new mode |similarity index|rename from |rename to |Binary files )/.test(line)) {
      return;
    }
    if (/^\\ No newline/.test(line)) return;

    if (line.charAt(0) === '+') {
      lines.push({ t: 'add', n: newLine, s: line.slice(1) });
      newLine += 1;
      shown += 1;
    } else if (line.charAt(0) === '-') {
      lines.push({ t: 'del', o: oldLine, s: line.slice(1) });
      oldLine += 1;
      shown += 1;
    } else if (line.charAt(0) === ' ') {
      lines.push({ t: 'ctx', o: oldLine, n: newLine, s: line.slice(1) });
      oldLine += 1;
      newLine += 1;
      shown += 1;
    }
  });

  return { lines: lines, truncated: truncated };
}

function renderDiffLine(line) {
  if (line.t === 'hunk') {
    return '<div class="git-dhunk">' + esc(line.s) + '</div>';
  }
  const sign = line.t === 'add' ? '+' : (line.t === 'del' ? '−' : '');
  return '<div class="git-dline ' + line.t + '">' +
    '<span class="git-ln">' + (line.o == null ? '' : line.o) + '</span>' +
    '<span class="git-ln">' + (line.n == null ? '' : line.n) + '</span>' +
    '<span class="git-sign">' + sign + '</span>' +
    '<span class="git-code">' + (line.s === '' ? ' ' : esc(line.s)) + '</span>' +
  '</div>';
}

function renderCommitBar() {
  const staged = S.status.counts.staged;
  const busy = S.busy === 'commit';
  return '<div class="git-commitbar"><div class="git-commit-line">' +
    '<textarea class="git-commit-input" id="gitCommitMsg" rows="1" maxlength="5000" placeholder="Сообщение коммита">' + esc(S.message) + '</textarea>' +
    '<button class="btn btn-sm btn-primary git-commit-btn" type="button" data-git-act="commit"' +
      (staged && !busy ? '' : ' disabled') + '>' +
      (busy ? 'Коммит…' : 'Закоммитить' + (staged ? ' · ' + staged : '')) +
    '</button>' +
  '</div>' +
  (staged ? '<div class="git-commit-hint">Подготовлено: ' + fileCount(staged) + ' · Ctrl+Enter</div>' : '') +
  '</div>';
}

function renderClean() {
  return '<div class="git-clean">' +
    '<div class="git-clean-icon">' + icon('check') + '</div>' +
    '<h3>Рабочее дерево чистое</h3>' +
    '<p>Все изменения закоммичены. Ветка ' + esc(S.status.detached ? '@' + S.status.shortHead : S.status.branch) + ' готова к работе.</p>' +
    '<div class="git-clean-actions">' +
      '<button class="btn btn-sm btn-secondary" type="button" data-git-act="view" data-view="history">' + icon('clock') + 'История коммитов</button>' +
    '</div>' +
  '</div>';
}

// ==================== история ====================

function renderHistoryBoard() {
  if (!S.logLoaded && !S.logLoading) loadLog(true);
  return '<div class="git-history" id="gitHistoryList">' +
    '<div id="gitHistoryContent">' + renderHistoryContent() + '</div>' +
  '</div>';
}

function renderHistoryContent() {
  if (S.logLoading && !S.log.length) {
    return '<div class="git-history-loading">Загрузка истории…</div>';
  }

  const query = S.query.trim();
  if (query && S.searchLoading && !S.searchResults) {
    return '<div class="git-history-loading">Ищу коммиты…</div>';
  }

  const list = query ? (S.searchResults || []) : S.log;
  let html = '';

  if (!list.length) {
    if (S.logLoading) {
      html += '<div class="git-history-loading">Загрузка истории…</div>';
    } else if (query) {
      html += '<div class="git-no-results"><b>Ничего не найдено</b>Поиск идёт по сообщению, автору и хешу последних 300 коммитов</div>';
    } else {
      html += '<div class="git-no-results"><b>Коммитов пока нет</b>Первый коммит появится после подготовки файлов</div>';
    }
  } else {
    let currentLabel = '';
    list.forEach(function(commit) {
      const label = dateLabel(commit.timestamp);
      if (label !== currentLabel) {
        currentLabel = label;
        html += '<div class="git-date-label">' + esc(label) + '</div>';
      }
      html += renderCommitRow(commit);
    });
  }

  if (query && S.searchHasMore) {
    html += '<div class="git-search-note">Показаны первые ' + LOG_LIMIT + ' совпадений — уточните запрос</div>';
  }

  if (S.logHasMore && !query) {
    html += '<div class="git-loadmore"><button type="button" data-git-act="load-more"' +
      (S.logLoading ? ' disabled' : '') + '>' +
      (S.logLoading ? 'Загрузка…' : 'Показать более старые коммиты') + '</button></div>';
  }

  return html;
}

function renderCommitRow(commit) {
  const selected = S.selected === commit.hash;
  const tags = (commit.tags || []).slice(0, 2);
  const query = S.query.trim();
  const messageHTML = query
    ? highlightText(commit.message || '(без сообщения)', query)
    : esc(commit.message || '(без сообщения)');
  const authorHTML = query ? highlightText(commit.author, query) : esc(commit.author);
  let html = '<button class="git-commit-row' + (commit.isMerge ? ' merge' : '') + (selected ? ' selected' : '') + '" type="button" ' +
      'data-git-act="select-commit" data-hash="' + escAttr(commit.hash) + '" aria-expanded="' + (selected ? 'true' : 'false') + '">' +
    '<span class="git-graph"><span class="git-graph-line"></span><span class="git-dot"></span></span>' +
    '<span class="git-commit-main">' +
      '<span class="git-commit-msg">' + messageHTML +
        tags.map(function(tag) { return ' <span class="badge badge-accent badge-xs">' + esc(tag) + '</span>'; }).join('') +
        (commit.isHead ? ' <span class="badge badge-default badge-xs">HEAD</span>' : '') +
      '</span>' +
      '<span class="git-commit-meta">' +
        '<span>' + authorHTML + '</span><span>·</span><span>' + esc(whenLabel(commit.timestamp)) + '</span>' +
        (commit.isMerge
          ? '<span class="badge badge-default badge-xs">merge</span>'
          : '<span>·</span><span>' + fileCount(commit.filesCount) + '</span>' + diffStat(commit.additions, commit.deletions)) +
      '</span>' +
    '</span>' +
    '<code class="git-hash">' + esc(commit.shortHash) + '</code>' +
  '</button>';

  if (selected) {
    html += renderCommitDetail(commit);
  }
  return html;
}

function diffStat(add, del) {
  if (!add && !del) return '';
  return '<span class="git-diffstat">' +
    (add ? '<span class="git-add">+' + add + '</span>' : '') +
    (del ? '<span class="git-del">−' + del + '</span>' : '') +
  '</span>';
}

function renderCommitDetail(commit) {
  const cached = S.detailCache.get(commit.hash);
  if (!cached) {
    return '<div class="git-commit-detail"><div class="git-diff-note">' +
      (S.detailLoading === commit.hash ? 'Загрузка деталей…' : 'Детали не загрузились') +
    '</div></div>';
  }

  const detail = cached;
  const files = detail.files || [];
  const shownFiles = files.slice(0, 24);
  const remote = S.status.remote;
  const canGithub = remote && remote.web && remote.provider === 'github';

  let filesHTML = shownFiles.map(function(file) {
    const path = file.openPath != null && file.openPath !== '' ? file.openPath : file.path;
    return '<button class="git-cd-file" type="button" data-git-act="open-file" data-path="' + escAttr(path) + '" title="Открыть в редакторе">' +
      '<span class="git-status st-' + statusClass(file.status) + ' st">' + esc(file.status) + '</span>' +
      '<span class="name">' + esc(file.path) + '</span>' +
      diffStat(file.add, file.del) +
    '</button>';
  }).join('');

  if (files.length > shownFiles.length) {
    filesHTML += '<div class="git-cd-more">и ещё ' + (files.length - shownFiles.length) + ' ' + plural(files.length - shownFiles.length, 'файл', 'файла', 'файлов') + '</div>';
  }

  const tags = detail.tags || [];
  const versionTag = tags.find(function(tag) {
    return /^v?\d+\.\d+\.\d+$/.test(tag);
  });
  const knownVersion = versionTag && S.versions.some(function(v) { return v.number === versionTag.replace(/^v/i, ''); });

  let html = '<div class="git-commit-detail">' +
    '<div class="git-cd-head">' +
      '<span class="git-avatar">' + esc((detail.author || '?').trim().charAt(0).toUpperCase()) + '</span>' +
      '<span>' + esc(detail.author) + '</span><span class="sep">·</span><span>' + esc(whenLabel(detail.timestamp)) + '</span>' +
      '<button class="git-hash-chip" type="button" data-git-act="copy" data-copy="' + escAttr(detail.hash) + '" title="Скопировать полный хеш">' +
        esc(detail.shortHash) + icon('copy') +
      '</button>' +
      diffStat(files.reduce(function(s, f) { return s + (f.add || 0); }, 0), files.reduce(function(s, f) { return s + (f.del || 0); }, 0)) +
    '</div>';

  if (detail.body && detail.body !== detail.subject) {
    html += '<div class="git-cd-body">' + esc(detail.body) + '</div>';
  }

  if (filesHTML) html += '<div class="git-cd-files">' + filesHTML + '</div>';

  if (tags.length) {
    html += '<div class="git-cd-tag">' +
      tags.map(function(tag) { return '<span class="badge badge-accent badge-xs">' + esc(tag) + '</span>'; }).join(' ') +
      (versionTag
        ? (knownVersion
            ? '<span>версия ' + esc(versionTag.replace(/^v/i, '')) + '</span>'
            : '<button class="git-link-btn" type="button" data-git-act="version" data-tag="' + escAttr(versionTag) + '">создать версию</button>')
        : '') +
    '</div>';
  }

  html += '<div class="git-cd-actions">' +
    '<button class="git-mini-btn" type="button" data-git-act="note" data-hash="' + escAttr(detail.hash) + '">' + icon('note') + 'Заметка</button>' +
    '<button class="git-mini-btn" type="button" data-git-act="copy" data-copy="' + escAttr(detail.hash) + '">' + icon('copy') + 'Скопировать хеш</button>' +
    (canGithub
      ? '<button class="git-mini-btn" type="button" data-git-act="open-url" data-url="' + escAttr(remote.web + '/commit/' + detail.hash) + '">' + icon('external-link') + 'GitHub</button>'
      : '') +
    (versionTag && !knownVersion
      ? '<button class="git-mini-btn" type="button" data-git-act="version" data-tag="' + escAttr(versionTag) + '">' + icon('tag') + 'Версия</button>'
      : '') +
  '</div>' +
  '</div>';

  return html;
}

// ==================== конфликты ====================

function renderConflictBoard() {
  const status = S.status;
  const conflicts = status.files.filter(function(f) { return f.conflict; });
  const files = conflicts.map(function(file) {
    return '<div class="git-conflict-file">' +
      '<span class="git-status st-U">' + esc(file.status || 'U') + '</span>' +
      '<span class="path">' + esc(file.path) + '</span>' +
      '<button class="git-mini-btn" type="button" data-git-act="open-file" data-path="' + escAttr(file.openPath != null ? file.openPath : file.path) + '">' + icon('code') + 'Открыть</button>' +
      '<button class="git-mini-btn" type="button" data-git-act="stage" data-path="' + escAttr(file.path) + '" data-staged="0">Отметить решённым</button>' +
    '</div>';
  }).join('');

  return '<div class="git-alert">' + icon('alert') +
      '<div class="git-alert-text"><b>' +
        (status.operation ? operationLabel(status.operation) + ' в процессе' : 'Неразрешённые конфликты') +
        (conflicts.length ? ' · ' + conflicts.length + ' ' + plural(conflicts.length, 'файл', 'файла', 'файлов') : '') +
      '</b><span>Разрешите конфликты в редакторе — NeX Hub не меняет файлы сам.</span></div>' +
      '<div class="git-alert-actions">' +
        '<button class="btn btn-sm btn-secondary" type="button" data-git-act="open-editor">Редактор</button>' +
        (status.operation
          ? '<button class="btn btn-sm btn-danger" type="button" data-git-act="abort-op">Прервать</button>'
          : '') +
      '</div>' +
    '</div>' +
    (conflicts.length
      ? '<div class="git-help">Git оставил в файлах маркеры <code>&lt;&lt;&lt;&lt;&lt;&lt;&lt;</code> и <code>=======</code>. ' +
          'Уберите лишнее, сохраните файлы, отметьте их решёнными и завершите операцию.</div>'
      : '') +
    files +
    (status.operation
      ? '<div class="git-conflict-actions">' +
          '<button class="btn btn-sm btn-secondary" type="button" data-git-act="refresh">' + icon('refresh') + 'Обновить</button>' +
          '<button class="btn btn-sm btn-primary" type="button" data-git-act="continue-op">Завершить ' + esc(operationLabel(status.operation).toLowerCase()) + '</button>' +
        '</div>'
      : '');
}

// ==================== деградация ====================

function renderStateScreen(error) {
  const state = error.state || 'error';
  const folder = S.folderPath;

  if (state === 'no_folder') {
    return emptyScreen({
      icon: 'git-commit',
      title: 'Папка проекта не выбрана',
      text: 'Выберите папку проекта — NeX Hub найдёт в ней git-репозиторий и покажет изменения, историю, ветки и теги.',
      actions: '<button class="btn btn-primary" type="button" data-git-act="choose-folder">' + icon('folder') + 'Выбрать папку</button>'
    });
  }

  if (state === 'not_repo') {
    return emptyScreen({
      icon: 'folder',
      variant: 'warn',
      title: 'В папке нет git-репозитория',
      text: 'Можно инициализировать репозиторий или выбрать другую папку. Существующие файлы не изменятся.',
      path: folder,
      actions: '<button class="btn btn-primary" type="button" data-git-act="init-repo">' + icon('git-commit') + 'Инициализировать git</button>' +
        '<button class="btn btn-tertiary" type="button" data-git-act="choose-folder">Другая папка</button>'
    });
  }

  if (state === 'git_missing') {
    return emptyScreen({
      icon: 'alert',
      variant: 'danger',
      title: 'Git не найден',
      text: 'NeX Hub не смог запустить git. Установите Git для Windows и убедитесь, что он доступен в PATH.',
      actions: '<button class="btn btn-primary" type="button" data-git-act="open-url" data-url="https://git-scm.com/download/win">Скачать Git</button>' +
        '<button class="btn btn-secondary" type="button" data-git-act="refresh">' + icon('refresh') + 'Проверить снова</button>'
    });
  }

  if (state === 'invalid_folder') {
    return emptyScreen({
      icon: 'folder',
      variant: 'danger',
      title: 'Папка проекта не найдена',
      text: 'Похоже, папку переместили или удалили. Выберите существующую папку проекта.',
      path: folder,
      actions: '<button class="btn btn-primary" type="button" data-git-act="choose-folder">' + icon('folder') + 'Выбрать папку</button>'
    });
  }

  const message = error.message || 'Неизвестная ошибка Git';
  const dubious = /dubious ownership|safe\.directory|ownership/i.test(message);
  return emptyScreen({
    icon: 'alert',
    variant: 'danger',
    title: 'Git вернул ошибку',
    text: dubious
      ? 'Git не доверяет папке, потому что она принадлежит другому пользователю Windows. Это лечится одной настройкой.'
      : 'Не удалось прочитать репозиторий. Проверьте папку проекта и попробуйте ещё раз.',
    error: message,
    actions: (dubious ? '<button class="btn btn-primary" type="button" data-git-act="trust">Доверять папке</button>' : '') +
      '<button class="btn btn-secondary" type="button" data-git-act="refresh">' + icon('refresh') + 'Повторить</button>' +
      '<button class="btn btn-tertiary" type="button" data-git-act="choose-folder">Другая папка</button>'
  });
}

function emptyScreen(options) {
  const variant = options.variant ? ' is-' + options.variant : '';
  return '<div class="git-empty-wrap"><div class="git-empty">' +
    '<div class="git-empty-icon' + variant + '">' + icon(options.icon, 'lg') + '</div>' +
    '<h2>' + esc(options.title) + '</h2>' +
    '<p>' + esc(options.text) + '</p>' +
    (options.path
      ? '<div class="git-path-field">' + icon('folder') +
          '<input value="' + escAttr(options.path) + '" readonly aria-label="Папка проекта">' +
          '<button class="btn btn-sm btn-secondary" type="button" data-git-act="choose-folder">Сменить</button>' +
        '</div>'
      : '') +
    (options.error
      ? '<div class="git-error-box"><code>' + esc(options.error) + '</code></div>'
      : '') +
    '<div class="git-empty-actions">' + (options.actions || '') + '</div>' +
  '</div></div>';
}

// ==================== события ====================

function onRootClick(event) {
  const el = event.target.closest && event.target.closest('[data-git-act]');
  if (!el) return;
  if (el.tagName === 'BUTTON' && el.disabled) return;

  if (el.dataset.gitAct !== 'menu') {
    const hadMenu = !!S.menu;
    S.menu = '';
    if (hadMenu) render();
  }

  handleAction(el.dataset.gitAct, el);
}

function onRootInput(event) {
  const target = event.target;
  if (target.id === 'gitCommitMsg') {
    S.message = target.value;
    target.classList.remove('is-error');
    syncCommitHeight();
    return;
  }
  if (target.id === 'gitHistorySearch') {
    S.query = target.value;
    S.searchGen += 1;
    S.searchResults = null;
    S.searchHasMore = false;
    S.searchLoading = !!S.query.trim();
    renderHistoryContentOnly();
    scheduleSearch();
  }
}

function onRootKeydown(event) {
  if (event.key === 'Enter' && event.ctrlKey && event.target.id === 'gitCommitMsg') {
    event.preventDefault();
    doCommit();
    return;
  }

  const row = event.target.closest && event.target.closest('.git-file[data-git-act="diff"]');
  if (row && !event.target.closest('button') && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    toggleDiff(row.dataset.key, row.dataset.path, row.dataset.staged === '1');
  }
}

function onDocumentClick(event) {
  if (!S.menu) return;
  if (event.target.closest && event.target.closest('.git-menu-wrap')) return;
  S.menu = '';
  render();
}

function onDocumentKeydown(event) {
  if (store.currentDetailTab !== 'git') return;
  if (!document.getElementById('gitRoot')) return;
  if (document.querySelector('.modal-overlay')) return;

  const tag = (event.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || event.target.isContentEditable;

  if (event.key === 'Escape') {
    if (S.menu) {
      S.menu = '';
      render();
      return;
    }
    if (S.selected) {
      S.selected = null;
      S.detailLoading = '';
      render();
    }
    return;
  }

  if (typing) return;

  if (event.key === '/' && S.status && S.view === 'history' && !isConflictState()) {
    event.preventDefault();
    const input = document.getElementById('gitHistorySearch');
    if (input) input.focus();
    return;
  }

  if ((event.key === 'r' || event.key === 'R') && S.status) {
    event.preventDefault();
    loadStatus({ silent: true });
    if (S.view === 'history') {
      loadLog(true);
      if (S.query.trim()) runSearch();
    }
    showToast('Статус обновлён');
  }
}

// ==================== действия ====================

function handleAction(action, el) {
  switch (action) {
    case 'menu': toggleMenu(el.dataset.menu); break;
    case 'view': setView(el.dataset.view); break;
    case 'refresh': doRefresh(); break;
    case 'toggle-group': toggleGroup(el.dataset.group); break;
    case 'switch-branch': switchBranch(el.dataset.branch); break;
    case 'create-branch': openCreateBranch(); break;
    case 'remote-branches': openRemoteBranches(); break;
    case 'fetch': doFetch(); break;
    case 'pull': openPull(); break;
    case 'push': openPush(); break;
    case 'diff': toggleDiff(el.dataset.key, el.dataset.path, el.dataset.staged === '1'); break;
    case 'stage': toggleStage(el.dataset.path, el.dataset.staged === '1'); break;
    case 'stage-group': stageGroup(el.dataset.group); break;
    case 'commit': doCommit(); break;
    case 'select-commit': selectCommit(el.dataset.hash); break;
    case 'load-more': loadLog(false); break;
    case 'copy': copyText(el.dataset.copy || ''); break;
    case 'copy-path': copyText(S.status ? S.status.folderPath || S.status.root : S.folderPath); break;
    case 'open-file': openFile(el.dataset.path); break;
    case 'open-folder': openFolder(); break;
    case 'open-editor': openEditor(); break;
    case 'open-url': openUrl(el.dataset.url); break;
    case 'note': openNote(el.dataset.hash); break;
    case 'version': createVersion(el.dataset.tag); break;
    case 'tags': openTags(); break;
    case 'init-repo': confirmInit(); break;
    case 'trust': confirmTrust(); break;
    case 'choose-folder': chooseFolder(); break;
    case 'abort-op': confirmAbort(); break;
    case 'continue-op': continueOperation(); break;
    default: break;
  }
}

function toggleMenu(name) {
  S.menu = S.menu === name ? '' : name;
  render();
}

function setView(view) {
  if (view !== 'changes' && view !== 'history') return;
  S.view = view;
  if (view !== 'history') {
    S.selected = null;
    S.detailLoading = '';
  }
  render();
  if (view === 'history') {
    if (!S.logLoaded) loadLog(true);
    if (S.query.trim() && !S.searchResults && !S.searchLoading) runSearch();
  }
}

function toggleGroup(group) {
  if (S.collapsed.has(group)) S.collapsed.delete(group);
  else S.collapsed.add(group);
  render();
}

async function toggleDiff(key, path, staged) {
  const entry = S.diffs.get(key);
  if (entry) {
    entry.collapsed = !entry.collapsed;
    render();
    return;
  }

  const gen = S.gen;
  S.diffs.set(key, { loading: true, data: null });
  render();

  try {
    const data = await api.gitDiff(S.projectId, path, staged);
    if (gen !== S.gen) return;
    S.diffs.set(key, { loading: false, data: data || {}, collapsed: false });
  } catch (err) {
    if (gen !== S.gen) return;
    S.diffs.set(key, { loading: false, data: null, error: (err && err.message) || 'Не удалось получить diff', collapsed: false });
  }
  render();
}

async function toggleStage(path, staged) {
  try {
    if (staged) await api.gitUnstage(S.projectId, { paths: [path] });
    else await api.gitStage(S.projectId, { paths: [path] });
    S.diffs.delete((staged ? 's' : 'u') + ':' + path);
    await loadStatus({ silent: true });
  } catch (err) {
    showToast((err && err.message) || 'Не удалось изменить индекс', true);
    await loadStatus({ silent: true });
  }
}

async function stageGroup(group) {
  const files = S.status.files;
  const paths = files.filter(function(file) {
    if (file.staged || file.conflict) return false;
    if (group === 'untracked') return file.untracked;
    return !file.untracked;
  }).map(function(file) { return file.path; });

  if (!paths.length) return;
  try {
    await api.gitStage(S.projectId, { paths: paths });
    await loadStatus({ silent: true });
    showToast('Файлы подготовлены');
  } catch (err) {
    showToast((err && err.message) || 'Не удалось подготовить файлы', true);
    await loadStatus({ silent: true });
  }
}

async function doCommit() {
  if (S.busy) return;
  if (!S.status || !S.status.counts.staged) {
    showToast('Сначала подготовьте файлы');
    return;
  }

  const message = String(S.message || '').trim();
  if (!message) {
    showToast('Введите сообщение коммита');
    const input = document.getElementById('gitCommitMsg');
    if (input) {
      input.classList.add('is-error');
      input.focus();
    }
    return;
  }

  S.busy = 'commit';
  render();

  try {
    await api.gitCommit(S.projectId, message);
    S.message = '';
    S.diffs.clear();
    S.selected = null;
    S.detailCache = new Map();
    S.logLoaded = false;
    await loadStatus({ silent: true });
    if (S.view === 'history') await loadLog(true);
    showToast('Коммит создан');
  } catch (err) {
    showToast((err && err.message) || 'Не удалось создать коммит', true);
  } finally {
    S.busy = '';
    render();
  }
}

async function doRefresh() {
  if (S.busy) return;
  S.busy = 'fetch';
  render();
  try {
    await loadStatus({ silent: true });
    if (S.view === 'history') {
      await loadLog(true);
      if (S.query.trim()) await runSearch();
    }
    showToast('Статус обновлён');
  } finally {
    S.busy = '';
    render();
  }
}

async function doFetch() {
  if (S.busy) return;
  if (!S.status || !S.status.remote) {
    showToast('Удалённый репозиторий не настроен');
    return;
  }
  S.busy = 'fetch';
  S.menu = '';
  render();
  try {
    const result = await api.gitFetch(S.projectId);
    showToast((result && result.message) || 'Удалённые ветки обновлены');
    await loadStatus({ silent: true });
  } catch (err) {
    showToast((err && err.message) || 'Не удалось выполнить fetch', true);
  } finally {
    S.busy = '';
    render();
  }
}

function openPull() {
  const status = S.status;
  if (!status || !status.behind) {
    showToast('Уже на последнем коммите');
    return;
  }
  const dirty = (status.counts.staged || 0) + (status.counts.unstaged || 0) > 0;
  openConfirm({
    title: 'Получить изменения?',
    subtitle: esc((status.remote ? status.remote.name + '/' : '') + (status.branch || '')),
    body: '<p>Будет выполнен <b>git pull --ff-only</b>: NeX Hub получит <b>' + status.behind + ' ' +
      plural(status.behind, 'коммит', 'коммита', 'коммитов') + '</b> и не создаст merge-коммит.</p>' +
      (dirty
        ? '<p class="git-warn-text"><b>Есть локальные изменения.</b> Если они пересекаются с входящими, pull остановится — лучше сначала закоммитить их.</p>'
        : '<p>Локальные файлы не изменятся, если не возникнет конфликтов.</p>'),
    confirm: 'Pull (fast-forward)',
    cls: 'btn-primary',
    action: async function() {
      S.busy = 'pull';
      S.menu = '';
      render();
      try {
        const result = await api.gitPull(S.projectId);
        showToast((result && result.message) || 'Изменения получены');
      } finally {
        S.busy = '';
        await loadStatus({ silent: true });
        if (S.view === 'history') await loadLog(true);
      }
    }
  });
}

function openPush() {
  const status = S.status;
  if (!status) return;
  if (!status.hasCommits) {
    showToast('Сначала создайте коммит');
    return;
  }
  if (!status.ahead && status.upstream) {
    showToast('Нечего отправлять');
    return;
  }
  openConfirm({
    title: 'Отправить коммиты?',
    subtitle: esc((status.remote ? status.remote.name + '/' : '') + (status.branch || '')),
    body: status.upstream
      ? '<p>Будет выполнен <b>git push</b>: <b>' + status.ahead + ' ' +
          plural(status.ahead, 'коммит', 'коммита', 'коммитов') + '</b> уйдут в удалённый репозиторий.</p>' +
          '<p>Push не меняет локальные файлы. Если на сервере появились новые коммиты, Git попросит сначала сделать pull.</p>'
      : '<p>У ветки ещё нет upstream. NeX Hub выполнит <b>git push -u</b> и свяжет её с удалённой веткой.</p>',
    confirm: status.upstream ? 'Push ' + status.ahead : 'Push и назначить upstream',
    cls: 'btn-primary',
    action: async function() {
      S.busy = 'push';
      S.menu = '';
      render();
      try {
        const result = await api.gitPush(S.projectId);
        showToast((result && result.message) || 'Коммиты отправлены');
      } finally {
        S.busy = '';
        await loadStatus({ silent: true });
      }
    }
  });
}

async function switchBranch(branch) {
  if (!branch || !S.status || branch === S.status.branch) return;
  const status = S.status;

  if (!status.counts.files) {
    await performSwitch(branch, false);
    return;
  }

  openConfirm({
    title: 'Переключить ветку?',
    subtitle: esc((status.branch || '@' + status.shortHead) + ' → ' + branch),
    body: '<p>В рабочей папке <b>' + fileCount(status.counts.files) + '</b>. Git может отказаться переключаться, пока они не закоммичены.</p>' +
      '<p>NeX Hub спрячет изменения через <b>git stash</b> и вернёт их после переключения.</p>',
    confirm: 'Спрятать и переключиться',
    cls: 'btn-primary',
    action: function() { return performSwitch(branch, true); }
  });
}

async function performSwitch(branch, stash) {
  S.menu = '';
  S.busy = 'switch';
  render();
  try {
    const result = await api.gitSwitchBranch(S.projectId, branch, stash);
    S.selected = null;
    S.diffs.clear();
    S.logLoaded = false;
    showToast((result && result.message) || ('Переключено на ' + branch), !!result && !!result.warn);
  } catch (err) {
    showToast((err && err.message) || 'Не удалось переключить ветку', true);
  } finally {
    S.busy = '';
    await loadStatus({ silent: true });
  }
}

function openCreateBranch() {
  S.menu = '';
  const current = S.status ? (S.status.branch || ('@' + (S.status.shortHead || ''))) : '';
  const overlay = openModal('Новая ветка',
    '<p>Ветка создаётся локально и сразу становится активной. Push можно сделать позже.</p>' +
    '<div class="form-group"><label class="form-label" for="gitNewBranch">Имя ветки</label>' +
    '<input class="form-input" id="gitNewBranch" value="feature/" maxlength="200" autocomplete="off" spellcheck="false"></div>' +
    '<p class="form-hint">Можно использовать <code>/</code>, латиницу, цифры, дефис и подчёркивание.</p>',
    async function() {
      const input = overlay.querySelector('#gitNewBranch');
      const name = (input && input.value || '').trim().replace(/\s+/g, '-');
      if (!name || name === 'feature/') {
        showToast('Введите имя ветки');
        return false;
      }
      await api.gitCreateBranch(S.projectId, name);
      S.selected = null;
      S.diffs.clear();
      S.logLoaded = false;
      await loadStatus({ silent: true });
      showToast('Ветка ' + name + ' создана');
      return true;
    },
    { subtitle: current ? 'От ' + esc(current) : '',
      footer: '<button class="btn btn-secondary modal-close-x" type="button">Отмена</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn" type="button">Создать</button>' }
  );

  const input = overlay.querySelector('#gitNewBranch');
  if (input) {
    input.focus();
    input.select();
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const save = overlay.querySelector('#modalSaveBtn');
        if (save) save.click();
      }
    });
  }
}

async function openRemoteBranches() {
  S.menu = '';
  const remoteName = S.status && S.status.remote ? S.status.remote.name : '';
  const overlay = openModal('Удалённые ветки', '<div class="git-modal-loading">Загрузка…</div>', null, {
    size: 'lg',
    subtitle: remoteName ? esc(remoteName) : '',
    footer: '<button class="btn btn-secondary modal-close-x" type="button">Закрыть</button>'
  });
  const body = overlay.querySelector('.modal-body');
  const gen = S.gen;

  try {
    const data = await api.gitRemoteBranches(S.projectId);
    if (gen !== S.gen) return;
    const branches = (data && data.branches) || [];
    if (!branches.length) {
      body.innerHTML = '<div class="git-no-results"><b>Удалённых веток нет</b>Сначала выполните fetch или push</div>';
      return;
    }
    body.innerHTML = '<p class="git-modal-lead">Ветки на удалённом репозитории. Локальную ветку из удалённой можно создать в редакторе или терминале.</p>' +
      '<div class="git-remote-list">' + branches.map(function(branch) {
        const meta = [branch.shortHash, whenLabel(branch.timestamp)].filter(Boolean).join(' · ');
        return '<div class="git-remote-row">' + icon('git-branch') +
          '<span class="name">' + esc(branch.name) + '</span>' +
          (meta ? '<span class="meta">' + esc(meta) + '</span>' : '') +
        '</div>';
      }).join('') + '</div>';
  } catch (err) {
    if (gen !== S.gen) return;
    body.innerHTML = '<div class="git-no-results"><b>Не удалось загрузить ветки</b>' + esc((err && err.message) || '') + '</div>';
  }
}

function selectCommit(hash) {
  if (!hash) return;
  if (S.selected === hash) {
    S.selected = null;
    S.detailLoading = '';
    render();
    return;
  }

  S.selected = hash;
  const cached = S.detailCache.has(hash);
  S.detailLoading = cached ? '' : hash;
  render();

  if (!cached) {
    const gen = S.gen;
    api.gitCommitDetail(S.projectId, hash).then(function(data) {
      if (gen !== S.gen) return;
      if (data && data.commit) S.detailCache.set(hash, data.commit);
    }).catch(function(err) {
      if (gen !== S.gen) return;
      showToast((err && err.message) || 'Не удалось загрузить коммит', true);
    }).finally(function() {
      if (gen !== S.gen) return;
      if (S.detailLoading === hash) S.detailLoading = '';
      if (S.selected === hash) render();
    });
  }
}

// ==================== теги и версии ====================

async function openTags() {
  S.menu = '';
  const branch = S.status && S.status.branch ? S.status.branch : '';
  const overlay = openModal('Теги и версии', '<div class="git-modal-loading">Загрузка…</div>', null, {
    size: 'lg',
    subtitle: branch ? esc(branch) : '',
    footer: '<button class="btn btn-secondary modal-close-x" type="button">Закрыть</button>'
  });
  const body = overlay.querySelector('.modal-body');

  body.addEventListener('click', async function(event) {
    const btn = event.target.closest('[data-tag]');
    if (!btn) return;
    const ok = await createVersion(btn.dataset.tag);
    if (ok) await renderTags(body);
  });

  await renderTags(body);
}

async function renderTags(body) {
  if (!body || !body.isConnected) return;
  const gen = S.gen;

  try {
    const data = await api.gitTags(S.projectId);
    if (gen !== S.gen || !body.isConnected) return;
    const tags = (data && data.tags) || [];
    if (!tags.length) {
      body.innerHTML = '<div class="git-no-results"><b>Тегов пока нет</b>Создайте тег в редакторе или терминале</div>';
      return;
    }

    const rows = tags.map(function(tag) {
      const version = String(tag.name || '').replace(/^v/i, '');
      const valid = /^\d+\.\d+\.\d+$/.test(version);
      const exists = valid && S.versions.some(function(v) { return v.number === version; });
      const meta = [whenLabel(tag.timestamp), tag.subject].filter(Boolean).join(' · ');
      return '<div class="git-tag-row">' +
        '<span class="tag-name">' + esc(tag.name) + '</span>' +
        (meta ? '<span class="tag-meta">' + esc(meta) + '</span>' : '') +
        (valid
          ? (exists
              ? '<span class="tag-done">' + icon('check') + 'версия ' + esc(version) + '</span>'
              : '<button class="git-link-btn" type="button" data-tag="' + escAttr(tag.name) + '">создать версию</button>')
          : '<span class="tag-note">не похож на версию</span>') +
      '</div>';
    }).join('');

    body.innerHTML = '<p class="git-modal-lead">Тег Git — это снимок кода. Его можно связать с версией проекта: заметки, файлы и дата релиза.</p>' +
      '<div class="git-tag-list">' + rows + '</div>';
  } catch (err) {
    if (gen !== S.gen || !body.isConnected) return;
    body.innerHTML = '<div class="git-no-results"><b>Не удалось загрузить теги</b>' + esc((err && err.message) || '') + '</div>';
  }
}

async function createVersion(tag) {
  if (!tag) return false;
  const version = String(tag).replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    showToast('Тег не похож на версию вида 1.2.3', true);
    return false;
  }
  if (S.versions.some(function(v) { return v.number === version; })) {
    showToast('Версия ' + version + ' уже существует');
    return false;
  }

  try {
    const data = await api.addVersion(S.projectId, {
      number: version,
      description: 'Из тега ' + tag
    });
    if (data && data.version) S.versions.push(data.version);
    showToast('Версия ' + version + ' создана');
    render();
    if (S.ctxRefresh) await S.ctxRefresh();
    return true;
  } catch (err) {
    showToast((err && err.message) || 'Не удалось создать версию', true);
    return false;
  }
}

// ==================== заметка из коммита ====================

function openNote(hash) {
  const cached = S.detailCache.get(hash);
  const commit = cached || S.log.find(function(c) { return c.hash === hash; });
  if (!commit) return;

  const title = commit.subject || commit.message || ('Коммит ' + (commit.shortHash || ''));
  const text = 'Коммит `' + (commit.shortHash || '') + '`\n\n' +
    (commit.body || commit.message || '') +
    (S.status && S.status.branch ? '\n\nВетка: ' + S.status.branch : '');

  const overlay = openModal('Заметка из коммита',
    '<p>Создадим заметку с сообщением коммита и ссылкой на него. Текст можно отредактировать после создания.</p>' +
    '<div class="form-group"><label class="form-label" for="gitNoteTitle">Заголовок</label>' +
    '<input class="form-input" id="gitNoteTitle" maxlength="150" value="' + escAttr(title) + '"></div>' +
    '<div class="form-group"><label class="form-label" for="gitNoteText">Текст</label>' +
    '<textarea class="form-textarea" id="gitNoteText">' + esc(text) + '</textarea></div>',
    async function() {
      const titleInput = overlay.querySelector('#gitNoteTitle');
      const textInput = overlay.querySelector('#gitNoteText');
      const noteTitle = (titleInput && titleInput.value || '').trim();
      if (!noteTitle) {
        showToast('Введите заголовок');
        return false;
      }
      await api.addNote(S.projectId, {
        title: noteTitle,
        text: (textInput && textInput.value) || '',
        language: 'markdown'
      });
      showToast('Заметка создана');
      if (S.ctxRefresh) await S.ctxRefresh();
      return true;
    },
    { subtitle: esc((commit.shortHash || '') + (commit.author ? ' · ' + commit.author : '')),
      footer: '<button class="btn btn-secondary modal-close-x" type="button">Отмена</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn" type="button">Создать заметку</button>' }
  );

  const input = overlay.querySelector('#gitNoteTitle');
  if (input) { input.focus(); input.select(); }
}

// ==================== пустые состояния / настройка ====================

async function chooseFolder() {
  const bridge = window.nexhub;
  if (bridge && typeof bridge.pickFolder === 'function') {
    let selected = null;
    try {
      selected = await bridge.pickFolder(S.folderPath || '');
    } catch (err) {
      showToast('Не удалось открыть диалог выбора папки', true);
      return;
    }
    if (!selected) return;
    try {
      await api.setFolder(S.projectId, selected);
      resetGitState();
      showToast('Папка проекта обновлена');
      if (S.ctxRefresh) await S.ctxRefresh();
      else await loadStatus({ silent: true });
    } catch (err) {
      showToast((err && err.message) || 'Не удалось сохранить папку', true);
    }
    return;
  }

  const { openFolderPicker } = await import('./folder-picker.js');
  openFolderPicker(S.projectId, S.folderPath || '', async function() {
    resetGitState();
    if (S.ctxRefresh) await S.ctxRefresh();
    else await loadStatus({ silent: true });
  });
}

function confirmInit() {
  openConfirm({
    title: 'Инициализировать репозиторий?',
    subtitle: 'git init',
    body: '<p>В папке проекта появится скрытая папка <code>.git</code>. Существующие файлы не изменятся.</p>' +
      '<p>NeX Hub не будет делать первый коммит автоматически.</p>',
    confirm: 'Инициализировать',
    cls: 'btn-primary',
    action: async function() {
      const result = await api.gitInit(S.projectId);
      showToast((result && result.message) || 'Репозиторий инициализирован');
      await loadStatus({ silent: true });
    }
  });
}

function confirmTrust() {
  const folder = String(S.folderPath || '').replace(/\\/g, '/');
  openConfirm({
    title: 'Доверять этой папке?',
    body: '<p>Будет выполнена команда:</p>' +
      '<div class="git-error-box"><code>git config --global --add safe.directory "' + esc(folder) + '"</code></div>' +
      '<p>Она разрешает Git читать репозиторий от другого пользователя Windows. Другие папки это не затрагивает.</p>',
    confirm: 'Доверять',
    cls: 'btn-primary',
    action: async function() {
      const result = await api.gitTrust(S.projectId);
      showToast((result && result.message) || 'Папка добавлена в safe.directory');
      await loadStatus({ silent: true });
    }
  });
}

function confirmAbort() {
  const op = S.status && S.status.operation ? S.status.operation : 'merge';
  openConfirm({
    title: 'Прервать ' + operationLabel(op).toLowerCase() + '?',
    body: '<p>Ветка вернётся к состоянию до операции. Разрешённые вручную фрагменты в конфликтных файлах будут потеряны.</p>' +
      '<p>Это действие нельзя отменить.</p>',
    confirm: 'Прервать',
    cls: 'btn-danger',
    action: async function() {
      const result = await api.gitAbort(S.projectId, op);
      showToast((result && result.message) || 'Операция прервана', true);
      await loadStatus({ silent: true });
    }
  });
}

async function continueOperation() {
  if (!S.status || !S.status.operation) return;
  if (S.status.conflicts.length) {
    showToast('Сначала разрешите конфликты', true);
    return;
  }

  S.busy = 'continue';
  render();
  try {
    const result = await api.gitContinue(S.projectId, S.status.operation);
    showToast((result && result.message) || 'Операция завершена');
  } catch (err) {
    showToast((err && err.message) || 'Не удалось завершить операцию', true);
  } finally {
    S.busy = '';
    await loadStatus({ silent: true });
    if (S.view === 'history') await loadLog(true);
  }
}

// ==================== открытие путей ====================

async function openFile(relPath) {
  if (!relPath) return;
  try {
    const result = await api.openPath(S.projectId, relPath, 'editor');
    showToast((result && result.message) || 'Открыто');
  } catch (err) {
    showToast((err && err.message) || 'Не удалось открыть файл', true);
  }
}

async function openFolder() {
  S.menu = '';
  render();
  try {
    const result = await api.openPath(S.projectId, '', 'explorer');
    showToast((result && result.message) || 'Открыто');
  } catch (err) {
    showToast((err && err.message) || 'Не удалось открыть папку', true);
  }
}

async function openEditor() {
  S.menu = '';
  render();
  try {
    const result = await api.openPath(S.projectId, '', 'editor');
    showToast((result && result.message) || 'Открыто');
  } catch (err) {
    showToast((err && err.message) || 'Не удалось открыть редактор', true);
  }
}

function openUrl(url) {
  if (!url) return;
  openExternalLink(url).catch(function() {
    showToast('Не удалось открыть ссылку', true);
  });
}

// ==================== вспомогательное ====================

function openConfirm(options) {
  const body = (options.body || '') +
    '<div class="form-row">' +
      '<button class="btn btn-secondary modal-close-x" type="button">Отмена</button>' +
      '<button class="btn ' + (options.cls || 'btn-primary') + '" id="modalSaveBtn" type="button">' + esc(options.confirm) + '</button>' +
    '</div>';

  openModal(options.title, body, async function() {
    await options.action();
    return true;
  }, { subtitle: options.subtitle || '' });
}

function copyText(text) {
  const value = String(text || '');
  if (!value) return;

  function fallback() {
    const area = document.createElement('textarea');
    area.value = value;
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    area.remove();
    showToast('Скопировано');
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(function() {
      showToast('Скопировано');
    }).catch(fallback);
  } else {
    fallback();
  }
}
