// Вкладка Git: состояние репозитория проекта, diff, история, ветки и теги.
// Все команды выполняет главный процесс (electron/controllers/gitController.js),
// здесь только чтение данных и безопасные действия по явному клику.
import api from '../api.js';
import store from '../store.js';
import { svgIcon, escapeHTML, showToast } from '../utils/dom.js';
import { highlightText } from '../utils/format.js';
import { openExternalLink } from '../utils/links.js';
import { showMenu } from './context-menu.js';
import { openModal } from './modal.js';
import { t, format, onLanguageChanged } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

const LOG_LIMIT = 30;
const DIFF_LINE_LIMIT = 4000;
const GROUP_PAGE = 200;
const COMMIT_FILES_PREVIEW = 24;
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
  detailExpanded: new Set(),
  detailLoading: '',
  diffs: new Map(),
  collapsed: new Set(),
  menu: '',
  message: '',
  author: null,
  authorError: '',
  authorToken: 0,
  busy: '',
  pending: new Map(),
  stageSeq: new Map(),
  stageChain: Promise.resolve(),
  limits: new Map(),
  reconcileTimer: null,
  lastSig: '',
  mutationSeq: 0,
  requestToken: 0,
  gen: 0,
  ctxRefresh: null
};

let boundRoot = null;
let groupObserver = null;
let docKeydownBound = false;
let docPointerBound = false;
let pointerDown = false;
let renderQueued = false;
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

function fileCount(n) {
  return t('git:files.count', { count: n });
}

function whenLabel(timestamp) {
  if (!timestamp) return '';
  return format.formatDate(new Date(timestamp * 1000).toISOString());
}

function dateLabel(timestamp) {
  if (!timestamp) return t('git:date.none');
  const d = new Date(timestamp * 1000);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start - day) / 86400000);
  if (diff === 0) return t('common:date.today');
  if (diff === 1) return t('common:date.yesterday');
  return format.formatDateOnly(d, { day: 'numeric', month: 'long' });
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
  return OPERATION_LABELS[op] || t('git:operation.unknown');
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
  S.detailExpanded = new Set();
  S.detailLoading = '';
  S.diffs = new Map();
  S.collapsed = new Set();
  S.menu = '';
  S.message = '';
  S.author = null;
  S.authorError = '';
  S.authorToken += 1;
  S.busy = '';
  S.pending.clear();
  S.stageSeq.clear();
  S.limits.clear();
  if (S.reconcileTimer) {
    clearTimeout(S.reconcileTimer);
    S.reconcileTimer = null;
  }
  S.stageChain = Promise.resolve();
  S.lastSig = '';
  pointerDown = false;
  renderQueued = false;
  if (groupObserver) groupObserver.disconnect();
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

// Быстрый отпечаток файлов без построения больших строк: на 16 000 записей —
// несколько миллисекунд. Порядок не важен — важно только содержимое.
function hashText(hash, text) {
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33 + text.charCodeAt(i)) | 0;
  }
  return hash;
}

function filesSignature(files) {
  const list = files || [];
  let sum = 0;
  let xor = 0;
  for (let i = 0; i < list.length; i += 1) {
    const f = list[i];
    let h = hashText(0, f.path);
    h = (h * 33 + (f.staged ? 1 : 0) + (f.untracked ? 2 : 0) + (f.conflict ? 4 : 0) + (f.binary ? 8 : 0)) | 0;
    h = (h * 33 + (f.add | 0)) | 0;
    h = (h * 33 + (f.del | 0)) | 0;
    h = (h * 33 + ((f.status || '').charCodeAt(0) | 0)) | 0;
    sum = (sum + h) | 0;
    xor ^= h;
  }
  return list.length + ':' + sum + ':' + xor;
}

function authorSignature() {
  const data = S.author;
  if (!data) return 'none:' + (S.authorError || '');
  const author = data.author || {};
  const gitConfig = data.gitConfig || {};
  const effective = data.effective || {};
  return [
    author.name || '',
    author.email || '',
    gitConfig.name || '',
    gitConfig.email || '',
    effective.name || '',
    effective.email || '',
    effective.source || ''
  ].join('\u0002');
}

// Отпечаток видимого состояния. Если фоновый статус его не меняет,
// DOM не перерисовываем — иначе чекбоксы и строки «мерцают».
function renderSignature() {
  const status = S.status;
  if (!status) {
    return 'none\u0004' + S.view + '\u0004' + S.busy + '\u0004' + gitErrorText(S.statusError, '') + '\u0004' + authorSignature();
  }
  const files = filesSignature(status.files);
  const counts = status.counts || {};
  return [
    S.view,
    S.busy,
    S.selected || '',
    status.state,
    status.root,
    status.branch,
    status.detached ? 1 : 0,
    status.head,
    status.upstream,
    status.ahead,
    status.behind,
    status.operation,
    status.repoName,
    status.gitVersion,
    [counts.files, counts.staged, counts.unstaged, counts.untracked, counts.conflicts].join(','),
    (status.conflicts || []).join('\u0002'),
    (status.branches || []).join('\u0002'),
    status.remote ? [status.remote.name, status.remote.url, status.remote.web].join('\u0002') : '',
    files,
    authorSignature()
  ].join('\u0004');
}

function render(sig) {
  const root = document.getElementById('gitRoot');
  if (!root || !S.projectId) return;
  // Пока кнопка мыши нажата, не пересобираем DOM: иначе клик может
  // потеряться на уничтоженном элементе. Обновим сразу после pointerup.
  if (pointerDown) { renderQueued = true; return; }
  renderQueued = false;
  const active = document.activeElement;
  const restoreCommit = !!(active && active.id === 'gitCommitMsg' && root.contains(active));
  const caret = restoreCommit && typeof active.selectionStart === 'number' ? active.selectionStart : 0;
  root.innerHTML = renderBody();
  S.lastSig = sig || renderSignature();
  watchGroupSentinels();
  syncCommitHeight();
  if (restoreCommit) {
    const input = document.getElementById('gitCommitMsg');
    if (input) {
      input.focus();
      try { input.setSelectionRange(caret, caret); } catch (e) { /* поле без выделения */ }
    }
  }
  if (S.status && S.status.state === 'ok' && S.view === 'history' &&
      S.query.trim() && !S.searchResults && !S.searchLoading) {
    runSearch();
  }
}

// Список изменений подгружается по мере прокрутки: как только сентинел в конце
// группы попадает в зону видимости, добавляем следующую порцию файлов.
function watchGroupSentinels() {
  const root = document.getElementById('gitRoot');
  if (!root || typeof IntersectionObserver !== 'function') return;

  if (!groupObserver) {
    groupObserver = new IntersectionObserver(function(entries) {
      entries.forEach(function(entry) {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const id = el.getAttribute('data-git-more');
        if (!id) return;
        groupObserver.unobserve(el);
        const current = S.limits.get(id) || GROUP_PAGE;
        S.limits.set(id, current + GROUP_PAGE);
        render();
      });
    }, { rootMargin: '700px 0px' });
  }

  groupObserver.disconnect();
  root.querySelectorAll('[data-git-more]').forEach(function(el) {
    groupObserver.observe(el);
  });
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
    root.addEventListener('pointerdown', onRootPointerDown);
    root.addEventListener('contextmenu', onRootContextMenu);
  }

  if (!docPointerBound) {
    docPointerBound = true;
    document.addEventListener('pointerup', onDocPointerUp, true);
    document.addEventListener('pointercancel', onDocPointerUp, true);
    window.addEventListener('blur', onDocPointerUp);
  }

  if (!docKeydownBound) {
    docKeydownBound = true;
    document.addEventListener('keydown', onDocumentKeydown);
    document.addEventListener('click', onDocumentClick);
  }

  watchGroupSentinels();
  loadStatus({ silent: !!S.status });
  loadAuthor();
}

// ==================== загрузка данных ====================

async function loadStatus(options) {
  options = options || {};
  const token = ++S.requestToken;
  const version = S.mutationSeq;
  const duringPending = S.pending.size > 0;
  if (!S.status) render();

  try {
    const data = await api.gitStatus(S.projectId);
    if (token !== S.requestToken) return;
    // Снимок сделан до клика или пока git ещё применял индекс — он устарел
    // и может вернуть чекбоксы назад. Перечитаем статус, когда всё уляжется.
    if (duringPending || version !== S.mutationSeq) {
      scheduleReconcile();
      return;
    }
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
      S.statusError = data || { state: 'error', message: t('git:error.repoRead') };
    }
  } catch (err) {
    if (token !== S.requestToken) return;
    if (duringPending || version !== S.mutationSeq) {
      scheduleReconcile();
      return;
    }
    S.status = null;
    S.statusError = { state: 'error', cause: err, message: (err && err.message) || t('git:error.repoRead') };
  }

  const sig = renderSignature();
  if (sig !== S.lastSig) render(sig);
  if (S.status && S.status.state === 'ok' && S.view === 'history' && !S.logLoaded && !options.keepHistory) {
    loadLog(true);
  }
}

async function loadAuthor() {
  const token = ++S.authorToken;
  const gen = S.gen;
  try {
    const data = await api.getGitAuthor(S.projectId);
    if (token !== S.authorToken || gen !== S.gen) return;
    S.author = data || null;
    S.authorError = '';
  } catch (err) {
    if (token !== S.authorToken || gen !== S.gen) return;
    S.author = null;
    S.authorError = getErrorMessage(err, t, t('git:author.loadFailed'));
  }
  const sig = renderSignature();
  if (sig !== S.lastSig) render(sig);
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
    showToast(getErrorMessage(err, t, t('git:error.loadHistory')), true);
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
    showToast(getErrorMessage(err, t, t('git:error.search')), true);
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
    '<span>' + esc(t('git:loading.repo')) + '</span></div>';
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
    html += '<span class="git-pill is-warn" title="' + escAttr(t('git:detached.tooltip')) + '">detached</span>';
  }
  if (status.operation) {
    html += '<span class="git-pill is-warn">' + esc(operationLabel(status.operation)) + '</span>';
  }
  if (status.counts.files) {
    html += '<span class="git-dirty-pill"><span class="dot"></span>' + esc(fileCount(status.counts.files)) + '</span>';
  }

  html += '<span class="git-toolbar-spacer"></span>';

  if (status.remote) {
    html += '<div class="git-menu-wrap git-sync-wrap">' +
      '<span class="git-split">' +
        '<button class="btn btn-sm btn-primary git-sync-btn" type="button" data-git-act="fetch"' +
          (S.busy === 'fetch' ? ' disabled' : '') + ' title="' + escAttr(t('git:sync.fetchTooltip')) + '">' +
          icon('refresh') + '<span>' + esc(t('git:toolbar.sync')) + '</span>' + counts +
        '</button>' +
        '<button class="btn btn-sm btn-primary git-caret" type="button" data-git-act="menu" data-menu="sync" aria-label="' + escAttr(t('git:sync.menuAria')) + '">' +
          icon('chevron-down') +
        '</button>' +
      '</span>' +
      renderSyncMenu() +
    '</div>';
  } else {
    html += '<span class="git-pill" title="' + escAttr(t('git:remote.notConfigured')) + '">' + esc(t('git:remote.local')) + '</span>';
  }

  html += '<div class="git-menu-wrap git-more-wrap">' +
    '<button class="btn btn-sm btn-tertiary btn-icon git-icon-btn" type="button" data-git-act="menu" data-menu="more" aria-label="' + escAttr(t('git:more.tooltip')) + '" title="' + escAttr(t('git:more.tooltip')) + '">' +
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
  html += '<div class="git-menu-label">' + esc(t('git:branches.title')) + '</div>';

  if (!status.branches.length) {
    html += '<div class="git-menu-empty">' + esc(t('git:branches.empty')) + '</div>';
  }

  status.branches.forEach(function(branch) {
    const meta = branch.current
      ? t('git:branches.current')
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
    icon('plus') + esc(t('git:branches.create')) + '</button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="remote-branches">' +
    icon('external-link') + esc(t('git:branches.remote')) + '</button>';
  html += '</div>';
  return html;
}

function renderSyncMenu() {
  const status = S.status;
  const upstream = !!status.upstream;
  let html = closeMenuMarkup('sync', 'right');
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="fetch"' +
    (S.busy === 'fetch' ? ' disabled' : '') + '>' +
    icon('refresh') + 'Fetch<span class="hint">' + esc(t('git:sync.safe')) + '</span></button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="pull"' +
    (!status.behind || S.busy === 'pull' ? ' disabled' : '') + '>' +
    icon('arrow-down') + 'Pull<span class="hint">fast-forward' + (status.behind ? ' · ↓' + status.behind : '') + '</span></button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="push"' +
    ((!status.hasCommits || (!status.ahead && upstream) || S.busy === 'push') ? ' disabled' : '') + '>' +
    icon('arrow-up') + 'Push<span class="hint">' +
      esc(!status.hasCommits
        ? t('git:sync.pushNoCommits')
        : (upstream ? (status.ahead ? '↑' + status.ahead : t('git:sync.noCommits')) : t('git:sync.setUpstream'))) +
    '</span></button>';
  html += '</div>';
  return html;
}

function renderMoreMenu() {
  const status = S.status;
  let html = closeMenuMarkup('more', 'right');
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="refresh" title="' + escAttr(t('git:more.refreshTooltip')) + '">' +
    icon('refresh') + esc(t('git:more.refresh')) + '<span class="hint">' + esc(t('git:more.localHint')) + '</span></button>';
  html += '<div class="git-menu-sep"></div>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="open-folder">' +
    icon('folder') + esc(t('git:more.openFolder')) + '</button>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="copy-path">' +
    icon('copy') + esc(t('git:action.copyPath')) + '</button>';
  html += '<div class="git-menu-sep"></div>';
  html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="tags">' +
    icon('tag') + esc(t('git:tags.title')) + '</button>';
  if (status.remote && status.remote.web) {
    html += '<button class="git-menu-item" type="button" role="menuitem" data-git-act="open-url" data-url="' + escAttr(status.remote.web) + '">' +
      icon('external-link') + esc(t('git:more.repositoryOn', { host: status.remote.host || t('git:more.serverFallback') })) + '</button>';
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
      '<div class="git-seg"><button class="active" type="button">' + esc(t('git:tab.conflicts')) + ' <span class="count">' + count + '</span></button></div>' +
      '<div class="git-subbar-right"><span class="git-subbar-hint">' +
        esc(S.status.operation
          ? t('git:operation.notFinished', { operation: operationLabel(S.status.operation) })
          : t('git:conflict.unresolvedFiles')) +
      '</span></div>' +
    '</div>';
  }

  const total = S.status.counts.files;
  return '<div class="git-subbar">' +
    '<div class="git-seg" role="tablist">' +
      '<button class="' + (S.view === 'changes' ? 'active' : '') + '" type="button" data-git-act="view" data-view="changes">' +
        esc(t('git:tab.changes')) + ' <span class="count">' + total + '</span></button>' +
      '<button class="' + (S.view === 'history' ? 'active' : '') + '" type="button" data-git-act="view" data-view="history">' +
        esc(t('git:tab.history')) + '</button>' +
    '</div>' +
    (S.view === 'history'
      ? '<div class="git-subbar-right"><div class="git-searchbox">' + icon('search') +
          '<input id="gitHistorySearch" placeholder="' + escAttr(t('git:history.searchPlaceholder')) + '" value="' + escAttr(S.query) + '" autocomplete="off">' +
          '<kbd>/</kbd></div></div>'
      : renderSelectAll()) +
  '</div>';
}

// Мастер-чекбокс «Все файлы»: три состояния — ничего, частично, всё.
// Клик по неполному выделению готовит всё, по полному — снимает всё с индекса.
function renderSelectAll() {
  const files = (S.status && S.status.files) || [];
  const total = files.filter(function(f) { return !f.conflict; }).length;
  if (!total) return '';

  const staged = files.filter(function(f) { return f.staged && !f.conflict; }).length;
  const all = staged >= total;
  const partial = staged > 0 && !all;
  const label = all ? t('git:selectAll.unstage') : t('git:selectAll.stage');
  return '<div class="git-subbar-right">' +
    '<button class="git-select-all' + (all ? ' is-all' : '') + (partial ? ' is-partial' : '') + '" type="button" data-git-act="stage-all" ' +
      'role="checkbox" aria-checked="' + (all ? 'true' : (partial ? 'mixed' : 'false')) + '" title="' + escAttr(label) + '">' +
      '<span class="git-check">' + icon(partial ? 'minus' : 'check') + '</span>' +
      '<span>' + esc(t('git:selectAll.label')) + '</span>' +
    '</button>' +
    '<button class="git-select-all git-discard-all" type="button" data-git-act="discard-all" ' +
      'title="' + escAttr(t('git:selectAll.discardTooltip')) + '">' +
      icon('undo') +
      '<span>' + esc(t('git:selectAll.discard')) + '</span>' +
    '</button>' +
  '</div>';
}

// ==================== локальный индекс ====================
// Клик по чекбоксу меняет состояние сразу, а git догоняет в фоне.

function rowKey(path, staged) {
  return (staged ? 's' : 'u') + ':' + path;
}

function recomputeCounts() {
  if (!S.status) return;
  const files = S.status.files || [];
  const unique = new Set(files.map(function(f) { return f.path; }));
  S.status.counts = {
    files: unique.size,
    staged: files.filter(function(f) { return f.staged; }).length,
    unstaged: files.filter(function(f) { return !f.staged && !f.untracked && !f.conflict; }).length,
    untracked: files.filter(function(f) { return f.untracked; }).length,
    conflicts: files.filter(function(f) { return f.conflict; }).length
  };
  S.status.conflicts = files.filter(function(f) { return f.conflict; }).map(function(f) { return f.path; });
  S.status.clean = files.length === 0;
}

function rowRank(file) {
  return file.staged ? 0 : (file.untracked ? 2 : 1);
}

// Тот же порядок, в котором файлы отдаёт git: подготовленные, изменённые,
// новые; внутри группы — по пути.
function compareRows(a, b) {
  const diff = rowRank(a) - rowRank(b);
  if (diff !== 0) return diff;
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

function localRow(source, targetStaged) {
  const updated = Object.assign({}, source, { staged: targetStaged });
  if (targetStaged) {
    if (updated.untracked || updated.status === '?') {
      updated.untracked = false;
      updated.status = 'A';
    }
  } else if (updated.status === 'A' || updated.untracked) {
    updated.untracked = true;
    updated.status = '?';
    updated.add = 0;
    updated.del = 0;
    updated.binary = false;
  }
  return updated;
}

// Меняет индекс локально. Большой набор путей (например, «все файлы» на
// 16 000 записей) обновляет одним проходом, а не по файлу за раз.
function applyLocalStages(targetStaged, paths, skipCounts) {
  if (!S.status || !Array.isArray(S.status.files) || !paths.length) return;
  const wanted = new Set(paths);
  const rowsByPath = new Map();
  S.status.files.forEach(function(file) {
    if (!wanted.has(file.path)) return;
    const rows = rowsByPath.get(file.path);
    if (rows) rows.push(file); else rowsByPath.set(file.path, [file]);
  });

  const updated = new Map();
  rowsByPath.forEach(function(rows, path) {
    const source = rows.find(function(f) { return !!f.staged === !targetStaged; }) || rows[0];
    if (source.conflict) return;
    updated.set(path, localRow(source, targetStaged));
  });
  if (!updated.size) return;

  // Дубликаты одного пути (частично подготовленный файл) схлопываются в одну строку.
  const next = S.status.files.filter(function(file) { return !updated.has(file.path); });
  if (updated.size === 1) {
    const row = updated.values().next().value;
    let insertAt = next.length;
    for (let i = 0; i < next.length; i += 1) {
      if (compareRows(next[i], row) > 0) { insertAt = i; break; }
    }
    next.splice(insertAt, 0, row);
  } else {
    updated.forEach(function(row) { next.push(row); });
    next.sort(compareRows);
  }
  S.status.files = next;
  if (!skipCounts) recomputeCounts();
}

function setLocalStage(path, targetStaged, skipCounts) {
  applyLocalStages(targetStaged, [path], skipCounts);
}

function settlePending(targets, ok) {
  targets.forEach(function(info, path) {
    if (S.stageSeq.get(path) !== info.seq) return;
    S.stageSeq.delete(path);
    S.pending.delete(path);
    if (!ok) setLocalStage(path, !info.staged);
  });
}

// Отложенная сверка с git: одна на пачку быстрых кликов.
function scheduleReconcile() {
  if (S.reconcileTimer) clearTimeout(S.reconcileTimer);
  S.reconcileTimer = setTimeout(function() {
    S.reconcileTimer = null;
    if (S.pending.size) return;
    loadStatus({ silent: true });
  }, 220);
}

function queueStageRequest(targets) {
  const projectId = S.projectId;
  const gen = S.gen;

  const chain = S.stageChain.then(function() {
    const stagePaths = [];
    const unstagePaths = [];
    let active = 0;
    targets.forEach(function(info, path) {
      // Пока запрос ждал очередь, пользователь мог переключить файл ещё раз —
      // промежуточное состояние можно не отправлять в git.
      if (S.stageSeq.get(path) !== info.seq) return;
      active += 1;
      (info.staged ? stagePaths : unstagePaths).push(path);
    });
    if (!active) return null;
    const jobs = [];
    // Для очень больших пакетов уходим с путей на «весь репозиторий»,
    // чтобы не упереться в лимит длины командной строки Windows.
    if (stagePaths.length) {
      jobs.push(api.gitStage(projectId, stagePaths.length > 200 ? { all: true } : { paths: stagePaths }));
    }
    if (unstagePaths.length) {
      jobs.push(api.gitUnstage(projectId, unstagePaths.length > 200 ? { all: true } : { paths: unstagePaths }));
    }
    return Promise.all(jobs);
  }).then(function() {
    if (gen !== S.gen) return;
    settlePending(targets, true);
    scheduleReconcile();
  }, function(err) {
    if (gen !== S.gen) return;
    let stillCurrent = false;
    targets.forEach(function(info, path) {
      if (S.stageSeq.get(path) === info.seq) stillCurrent = true;
    });
    settlePending(targets, false);
    if (stillCurrent) {
      render();
      showToast(getErrorMessage(err, t, t('git:error.stage')), true);
    }
    scheduleReconcile();
  });

  // Очередь не должна «застрять» из-за ошибки в обработчике.
  S.stageChain = chain.catch(function() {});
}

function applyLocalBatch(targetStaged, paths) {
  if (!paths.length) return;
  // Любой статус, запрошенный раньше, теперь устарел — его ответ отбросим.
  S.mutationSeq += 1;
  const targets = new Map();
  paths.forEach(function(path) {
    const seq = (S.stageSeq.get(path) || 0) + 1;
    S.stageSeq.set(path, seq);
    S.pending.set(path, targetStaged);
    targets.set(path, { staged: targetStaged, seq: seq });
    // Diff относился к прежнему состоянию индекса — его нужно перечитать.
    S.diffs.delete(rowKey(path, true));
    S.diffs.delete(rowKey(path, false));
  });
  applyLocalStages(targetStaged, paths, true);
  recomputeCounts();
  render();
  queueStageRequest(targets);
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

    if (staged.length) html += renderGroup('staged', t('git:group.staged'), staged);
    if (modified.length) html += renderGroup('changes', t('git:tab.changes'), modified);
    if (untracked.length) html += renderGroup('untracked', t('git:group.untracked'), untracked);
    html += renderCommitBar();
  }

  return html;
}

function renderOperationBanner() {
  const op = S.status.operation;
  return '<div class="git-alert git-op-banner">' + icon('alert') +
    '<div class="git-alert-text"><b>' + esc(t('git:operation.notFinished', { operation: operationLabel(op) })) + '</b>' +
      '<span>' + esc(t('git:operation.finishHint')) + '</span></div>' +
    '<div class="git-alert-actions">' +
      '<button class="btn btn-sm btn-secondary" type="button" data-git-act="abort-op">' + esc(t('git:action.abort')) + '</button>' +
      '<button class="btn btn-sm btn-primary" type="button" data-git-act="continue-op">' + esc(t('git:action.finish')) + '</button>' +
    '</div>' +
  '</div>';
}

function renderGroup(id, title, files) {
  const collapsed = S.collapsed.has(id);
  let html = '<div class="git-group' + (collapsed ? ' collapsed' : '') + '">' +
    '<div class="git-group-head">' +
      '<button class="git-group-toggle" type="button" data-git-act="toggle-group" data-group="' + id + '">' +
        icon('chevron-down', 'chev') + '<span>' + esc(title) + '</span>' +
        '<span class="git-group-count">' + files.length + '</span>' +
      '</button>' +
    '</div>';

  if (!collapsed) {
    // На больших репозиториях (десятки тысяч файлов) строим список порциями:
    // иначе разметка всей группы надолго блокирует интерфейс.
    const limit = S.limits.get(id) || GROUP_PAGE;
    const shown = files.length > limit ? files.slice(0, limit) : files;
    html += shown.map(renderFileRow).join('');
    if (files.length > shown.length) {
      // Сентинел: как только он появляется в зоне видимости, подгружаем
      // следующую порцию — кнопка «Показать ещё» больше не нужна.
      html += '<div class="git-group-sentinel" data-git-more="' + id + '">' +
        '<span>' + esc(t('git:group.shown', { shown: shown.length, total: files.length })) + '</span>' +
      '</div>';
    }
  }
  return html + '</div>';
}

function renderFileRow(file) {
  const status = file.status || 'M';

  let stats = '';
  if (file.untracked) {
    stats = '<span class="git-stat git-stat-new">' + esc(t('git:file.new')) + '</span>';
  } else if (file.binary) {
    stats = '<span class="git-stat git-stat-bin">bin</span>';
  } else {
    if (file.add) stats += '<span class="git-stat git-add">+' + file.add + '</span>';
    if (file.del) stats += '<span class="git-stat git-del">−' + file.del + '</span>';
  }

  const stageTitle = file.staged ? t('git:file.unstageTitle') : t('git:file.stageTitle');
  return '<div class="git-file' + (file.staged ? ' staged' : '') + '" ' +
      'role="button" tabindex="0" data-git-act="diff" data-path="' + escAttr(file.path) + '" data-staged="' + (file.staged ? '1' : '0') + '" ' +
      'title="' + escAttr(t('git:file.diffTitle')) + '">' +
    '<button class="git-check" type="button" data-git-act="stage" data-path="' + escAttr(file.path) + '" data-staged="' + (file.staged ? '1' : '0') + '" ' +
      'title="' + escAttr(stageTitle) + '" aria-label="' + escAttr(stageTitle) + '">' +
      icon('check') +
    '</button>' +
    '<span class="git-status st-' + statusClass(status) + '">' + esc(status) + '</span>' +
    '<span class="git-path">' + renderPath(file.path) + '</span>' +
    '<span class="git-file-meta">' + stats + '</span>' +
  '</div>';
}

// Содержимое diff-модалки: загрузка, ошибка, бинарный файл, заметка
// или отрендеренные строки. Используется и для рабочей копии, и для коммита.
function renderDiffContent(entry) {
  entry = entry || {};
  if (entry.error) {
    return '<div class="git-diff-note">' + esc(gitErrorText(entry.error, t('git:error.diffFailed'))) + '</div>';
  }
  const data = entry.data;
  if (!data) {
    return '<div class="git-diff-note">' + esc(t('git:diff.loading')) + '</div>';
  }
  if (data.binary) {
    return '<div class="git-diff-note">' + esc(data.note || t('git:diff.binaryUnavailable')) + '</div>';
  }
  if (!data.diff) {
    return '<div class="git-diff-note">' + esc(data.note || t('git:diff.unavailable')) + '</div>';
  }
  const parsed = parseDiff(data.diff);
  if (!parsed.lines.length) {
    return '<div class="git-diff-note">' + esc(t('git:diff.unavailable')) + '</div>';
  }
  return '<div class="git-diff-body">' + parsed.lines.map(renderDiffLine).join('') + '</div>' +
    (data.truncated ? '<div class="git-diff-note">' + esc(data.note || t('git:diff.truncated')) + '</div>' : '') +
    (parsed.truncated ? '<div class="git-diff-note">' + esc(t('git:diff.linesLimit', { limit: DIFF_LINE_LIMIT })) + '</div>' : '');
}

function commitDiffKey(hash, path) {
  return 'c:' + hash + ':' + path;
}

function openDiffModal(options) {
  const key = options.key;
  const cached = S.diffs.get(key);
  const overlay = openModal(esc(options.title), renderDiffContent(cached), null, {
    size: 'lg',
    subtitle: options.subtitle ? esc(options.subtitle) : '',
    footer: '<button class="btn btn-secondary" id="gitDiffCopyPath" type="button">' + esc(t('git:action.copyPath')) + '</button>' +
      '<button class="btn btn-primary modal-close-x" type="button">' + esc(t('common:actions.close')) + '</button>'
  });

  const modal = overlay.querySelector('.modal');
  if (modal) modal.classList.add('git-diff-modal');
  const bodyEl = overlay.querySelector('.modal-body');
  const copyBtn = overlay.querySelector('#gitDiffCopyPath');
  if (copyBtn) copyBtn.addEventListener('click', function() { copyText(options.path); });

  if (cached) return;

  const gen = S.gen;
  const store = function(entry) {
    if (gen !== S.gen) {
      // Пока грузился diff, переключили проект или папку — старая модалка не нужна.
      if (overlay.isConnected) overlay.remove();
      return;
    }
    S.diffs.set(key, entry);
    if (!overlay.isConnected || !bodyEl) return;
    bodyEl.innerHTML = renderDiffContent(entry);
  };

  options.load().then(function(data) {
    store({ data: data || {} });
  }, function(err) {
    store({ data: null, error: err || { message: t('git:error.diffFailed') } });
  });
}

function openChangesDiff(filePath, staged) {
  if (!filePath) return;
  const file = findFileByPath(filePath, staged);
  const label = staged
    ? t('git:group.staged')
    : (file && file.untracked ? t('git:group.untracked') : t('git:tab.changes'));
  const subtitle = label + (file && file.status ? ' · ' + file.status : '');
  const projectId = S.projectId;
  openDiffModal({
    key: rowKey(filePath, staged),
    title: filePath,
    subtitle: subtitle,
    path: filePath,
    load: function() { return api.gitDiff(projectId, filePath, staged); }
  });
}

function openCommitDiff(hash, repoPath) {
  if (!hash || !repoPath) return;
  const commit = findCommitByHash(hash);
  const shortHash = commit ? commit.shortHash : hash.slice(0, 7);
  const projectId = S.projectId;
  openDiffModal({
    key: commitDiffKey(hash, repoPath),
    title: repoPath,
    subtitle: shortHash,
    path: repoPath,
    load: function() { return api.gitCommitFileDiff(projectId, hash, repoPath); }
  });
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

function authorDisplay() {
  const data = S.author;
  const effective = data && data.effective ? data.effective : null;
  if (effective && effective.source && effective.source !== 'none' && effective.name && effective.email) {
    return {
      text: effective.name + ' <' + effective.email + '>',
      source: effective.source,
      badge: effective.source === 'app' ? t('git:author.fromApp') : t('git:author.fromGit'),
      missing: false
    };
  }
  if (!data && S.authorError) {
    return {
      text: S.authorError,
      source: 'error',
      badge: '',
      missing: true
    };
  }
  return {
    text: t('git:author.missing'),
    source: 'none',
    badge: '',
    missing: true
  };
}

function renderAuthorLine() {
  const info = authorDisplay();
  return '<div class="git-commit-author' + (info.missing ? ' is-missing' : '') + ' is-' + info.source + '">' +
    '<span class="git-author-label">' + esc(t('git:author.label')) + ':</span>' +
    '<span class="git-author-value" title="' + escAttr(info.text) + '">' + esc(info.text) + '</span>' +
    (info.badge ? '<span class="git-author-source">' + esc(info.badge) + '</span>' : '') +
    '<button class="git-author-edit" type="button" data-git-act="edit-author" title="' + escAttr(t('git:author.editTitle')) + '">' +
      icon('pencil') + '<span>' + esc(info.missing ? t('git:author.set') : t('git:author.change')) + '</span>' +
    '</button>' +
  '</div>';
}

function renderCommitBar() {
  const staged = S.status.counts.staged;
  const busy = S.busy === 'commit';
  const commitLabel = busy
    ? t('git:commit.busy')
    : (staged ? t('git:commit.buttonCount', { count: staged }) : t('git:commit.button'));
  return '<div class="git-commitbar"><div class="git-commit-line">' +
    '<textarea class="git-commit-input" id="gitCommitMsg" rows="1" maxlength="5000" placeholder="' + escAttr(t('git:commit.placeholder')) + '">' + esc(S.message) + '</textarea>' +
    '<button class="btn btn-sm btn-primary git-commit-btn" type="button" data-git-act="commit"' +
      (staged && !busy ? '' : ' disabled') + '>' +
      esc(commitLabel) +
    '</button>' +
  '</div>' +
  (staged ? '<div class="git-commit-hint">' + esc(t('git:commit.stagedHint', { files: fileCount(staged) })) + '</div>' : '') +
  renderAuthorLine() +
  '</div>';
}

function renderClean() {
  const branch = S.status.detached ? '@' + S.status.shortHead : S.status.branch;
  return '<div class="git-clean">' +
    '<div class="git-clean-icon">' + icon('check') + '</div>' +
    '<h3>' + esc(t('git:clean.title')) + '</h3>' +
    '<p>' + esc(t('git:clean.text', { branch })) + '</p>' +
    '<div class="git-clean-actions">' +
      '<button class="btn btn-sm btn-secondary" type="button" data-git-act="view" data-view="history">' + icon('clock') + esc(t('git:clean.history')) + '</button>' +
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
    return '<div class="git-history-loading">' + esc(t('git:history.loading')) + '</div>';
  }

  const query = S.query.trim();
  if (query && S.searchLoading && !S.searchResults) {
    return '<div class="git-history-loading">' + esc(t('git:history.searching')) + '</div>';
  }

  const list = query ? (S.searchResults || []) : S.log;
  let html = '';

  if (!list.length) {
    if (S.logLoading) {
      html += '<div class="git-history-loading">' + esc(t('git:history.loading')) + '</div>';
    } else if (query) {
      html += '<div class="git-no-results"><b>' + esc(t('git:history.noResults')) + '</b>' + esc(t('git:history.noResultsHint')) + '</div>';
    } else {
      html += '<div class="git-no-results"><b>' + esc(t('git:history.empty')) + '</b>' + esc(t('git:history.emptyHint')) + '</div>';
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
    html += '<div class="git-search-note">' + esc(t('git:history.searchLimit', { limit: LOG_LIMIT })) + '</div>';
  }

  if (S.logHasMore && !query) {
    html += '<div class="git-loadmore"><button type="button" data-git-act="load-more"' +
      (S.logLoading ? ' disabled' : '') + '>' +
      esc(S.logLoading ? t('common:loading') : t('git:history.loadMore')) + '</button></div>';
  }

  return html;
}

function renderCommitRow(commit) {
  const selected = S.selected === commit.hash;
  const tags = (commit.tags || []).slice(0, 2);
  const query = S.query.trim();
  const rawMessage = commit.message || t('git:history.noMessage');
  const messageHTML = query
    ? highlightText(rawMessage, query)
    : esc(rawMessage);
  const authorHTML = query ? highlightText(commit.author, query) : esc(commit.author);
  let html = '<div class="git-commit-row' + (commit.isMerge ? ' merge' : '') + (selected ? ' selected' : '') + '" ' +
      'role="button" tabindex="0" data-git-act="select-commit" data-hash="' + escAttr(commit.hash) + '" aria-expanded="' + (selected ? 'true' : 'false') + '">' +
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
          : '<span>·</span><span>' + esc(fileCount(commit.filesCount)) + '</span>' + diffStat(commit.additions, commit.deletions)) +
      '</span>' +
    '</span>' +
    '<button class="git-hash-chip git-commit-hash" type="button" data-git-act="copy" data-copy="' + escAttr(commit.hash) + '" title="' + escAttr(t('git:detail.copyHash')) + '">' +
      esc(commit.shortHash) + icon('copy') +
    '</button>' +
  '</div>';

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
      esc(S.detailLoading === commit.hash ? t('git:detail.loading') : t('git:detail.failed')) +
    '</div></div>';
  }

  const detail = cached;
  const files = detail.files || [];
  const expanded = S.detailExpanded.has(commit.hash);
  const shownFiles = expanded ? files : files.slice(0, COMMIT_FILES_PREVIEW);

  let filesHTML = shownFiles.map(function(file) {
    const path = file.openPath != null && file.openPath !== '' ? file.openPath : file.path;
    return '<div class="git-cd-file" role="button" tabindex="0" data-git-act="commit-diff" ' +
        'data-hash="' + escAttr(commit.hash) + '" data-repo-path="' + escAttr(file.path) + '" ' +
        'data-path="' + escAttr(path) + '" data-status="' + escAttr(file.status || '') + '" ' +
        'title="' + escAttr(t('git:file.diffTitle')) + '">' +
      '<span class="git-status st-' + statusClass(file.status) + ' st">' + esc(file.status) + '</span>' +
      '<span class="name">' + esc(file.path) + '</span>' +
      diffStat(file.add, file.del) +
    '</div>';
  }).join('');

  if (files.length > shownFiles.length) {
    filesHTML += '<button class="git-link-btn git-cd-more" type="button" data-git-act="expand-commit-files" data-hash="' + escAttr(commit.hash) + '">' +
      esc(t('git:detail.showAllFiles')) + ' · ' + files.length + '</button>';
  }

  const tags = detail.tags || [];
  const versionTag = tags.find(function(tag) {
    return /^v?\d+\.\d+\.\d+$/.test(tag);
  });
  const knownVersion = versionTag && S.versions.some(function(v) { return v.number === versionTag.replace(/^v/i, ''); });

  let html = '<div class="git-commit-detail">';

  if (detail.body && detail.body !== detail.subject) {
    html += '<div class="git-cd-body">' + esc(detail.body) + '</div>';
  }

  if (filesHTML) html += '<div class="git-cd-files">' + filesHTML + '</div>';

  if (tags.length) {
    html += '<div class="git-cd-tag">' +
      tags.map(function(tag) { return '<span class="badge badge-accent badge-xs">' + esc(tag) + '</span>'; }).join(' ') +
      (versionTag
        ? (knownVersion
            ? '<span>' + esc(t('git:tags.version', { version: versionTag.replace(/^v/i, '') })) + '</span>'
            : '<button class="git-link-btn" type="button" data-git-act="version" data-tag="' + escAttr(versionTag) + '">' + esc(t('git:tags.createVersion')) + '</button>')
        : '') +
    '</div>';
  }

  html += '</div>';

  return html;
}

// ==================== конфликты ====================

function renderConflictBoard() {
  const status = S.status;
  const conflicts = status.files.filter(function(f) { return f.conflict; });
  const files = conflicts.map(function(file) {
    return '<div class="git-conflict-file" data-path="' + escAttr(file.path) + '" title="' + escAttr(t('git:file.contextHint')) + '">' +
      '<span class="git-status st-U">' + esc(file.status || 'U') + '</span>' +
      '<span class="path">' + esc(file.path) + '</span>' +
      '<button class="git-mini-btn" type="button" data-git-act="stage" data-path="' + escAttr(file.path) + '" data-staged="0"' +
        (S.pending.has(file.path) ? ' disabled' : '') + '>' +
        esc(S.pending.has(file.path) ? t('git:conflict.marking') : t('git:conflict.markResolved')) + '</button>' +
    '</div>';
  }).join('');

  const conflictTitle = status.operation
    ? (conflicts.length
        ? t('git:conflict.operationInProgressCount', { operation: operationLabel(status.operation), count: conflicts.length })
        : t('git:conflict.operationInProgress', { operation: operationLabel(status.operation) }))
    : (conflicts.length
        ? t('git:conflict.unresolvedCount', { count: conflicts.length })
        : t('git:conflict.unresolved'));

  return '<div class="git-alert">' + icon('alert') +
      '<div class="git-alert-text"><b>' + esc(conflictTitle) +
      '</b><span>' + esc(t('git:conflict.help')) + '</span></div>' +
      (status.operation
        ? '<div class="git-alert-actions">' +
            '<button class="btn btn-sm btn-danger" type="button" data-git-act="abort-op">' + esc(t('git:action.abort')) + '</button>' +
          '</div>'
        : '') +
    '</div>' +
    (conflicts.length
      ? '<div class="git-help">' + esc(t('git:conflict.gitHelp', { start: '<<<<<<<', end: '=======' })) + '</div>'
      : '') +
    files +
    (status.operation
      ? '<div class="git-conflict-actions">' +
          '<button class="btn btn-sm btn-secondary" type="button" data-git-act="refresh">' + icon('refresh') + esc(t('common:actions.refresh')) + '</button>' +
          '<button class="btn btn-sm btn-primary" type="button" data-git-act="continue-op">' + esc(t('git:conflict.finish', { operation: operationLabel(status.operation).toLowerCase() })) + '</button>' +
        '</div>'
      : '');
}

// ==================== деградация ====================

function gitErrorText(error, fallback) {
  if (!error) return fallback || '';
  if (typeof error === 'string') return error;
  if (error.cause) return getErrorMessage(error.cause, t, fallback || '');
  if (error.code) return getErrorMessage(error, t, fallback || '');
  return error.message || fallback || '';
}

onLanguageChanged(function () {
  S.lastSig = '';
  if (boundRoot) render();
});

function renderStateScreen(error) {
  const state = error.state || 'error';
  const folder = S.folderPath;

  if (state === 'no_folder') {
    return emptyScreen({
      icon: 'git-commit',
      title: t('git:empty.noFolder.title'),
      text: t('git:empty.noFolder.text'),
      actions: '<button class="btn btn-primary" type="button" data-git-act="choose-folder">' + icon('folder') + esc(t('git:action.chooseFolder')) + '</button>'
    });
  }

  if (state === 'not_repo') {
    return emptyScreen({
      icon: 'folder',
      variant: 'warn',
      title: t('git:empty.notRepo.title'),
      text: t('git:empty.notRepo.text'),
      path: folder,
      actions: '<button class="btn btn-primary" type="button" data-git-act="init-repo">' + icon('git-commit') + esc(t('git:action.init')) + '</button>' +
        '<button class="btn btn-tertiary" type="button" data-git-act="choose-folder">' + esc(t('git:action.otherFolder')) + '</button>'
    });
  }

  if (state === 'git_missing') {
    return emptyScreen({
      icon: 'alert',
      variant: 'danger',
      title: t('git:empty.gitMissing.title'),
      text: t('git:empty.gitMissing.text'),
      actions: '<button class="btn btn-primary" type="button" data-git-act="open-url" data-url="https://git-scm.com/download/win">' + esc(t('git:action.downloadGit')) + '</button>' +
        '<button class="btn btn-secondary" type="button" data-git-act="refresh">' + icon('refresh') + esc(t('git:empty.gitMissing.retry')) + '</button>'
    });
  }

  if (state === 'invalid_folder') {
    return emptyScreen({
      icon: 'folder',
      variant: 'danger',
      title: t('git:empty.invalidFolder.title'),
      text: t('git:empty.invalidFolder.text'),
      path: folder,
      actions: '<button class="btn btn-primary" type="button" data-git-act="choose-folder">' + icon('folder') + esc(t('git:action.chooseFolder')) + '</button>'
    });
  }

  const message = gitErrorText(error, t('git:empty.error.unknown'));
  const dubious = /dubious ownership|safe\.directory|ownership/i.test(message);
  return emptyScreen({
    icon: 'alert',
    variant: 'danger',
    title: t('git:empty.error.title'),
    text: dubious
      ? t('git:empty.error.dubiousText')
      : t('git:empty.error.text'),
    error: message,
    actions: (dubious ? '<button class="btn btn-primary" type="button" data-git-act="trust">' + esc(t('git:action.trustFolder')) + '</button>' : '') +
      '<button class="btn btn-secondary" type="button" data-git-act="refresh">' + icon('refresh') + esc(t('git:action.retry')) + '</button>' +
      '<button class="btn btn-tertiary" type="button" data-git-act="choose-folder">' + esc(t('git:action.otherFolder')) + '</button>'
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
          '<input value="' + escAttr(options.path) + '" readonly aria-label="' + escAttr(t('git:folder.projectAria')) + '">' +
          '<button class="btn btn-sm btn-secondary" type="button" data-git-act="choose-folder">' + esc(t('git:folder.change')) + '</button>' +
        '</div>'
      : '') +
    (options.error
      ? '<div class="git-error-box"><code>' + esc(options.error) + '</code></div>'
      : '') +
    '<div class="git-empty-actions">' + (options.actions || '') + '</div>' +
  '</div></div>';
}

// ==================== события ====================

function onRootPointerDown(event) {
  if (event.button !== 0) return;
  pointerDown = true;
}

function onDocPointerUp() {
  if (!pointerDown) return;
  pointerDown = false;
  if (!renderQueued) return;
  // Даём click обработаться на текущем DOM и только потом пересобираем его.
  setTimeout(function() {
    if (renderQueued) render();
  }, 0);
}

function onRootClick(event) {
  const el = event.target.closest && event.target.closest('[data-git-act]');
  if (!el) return;
  if (el.tagName === 'BUTTON' && el.disabled) return;

  const action = el.dataset.gitAct;

  if (action !== 'menu') {
    const hadMenu = !!S.menu;
    S.menu = '';
    if (hadMenu) render();
  }

  handleAction(action, el);
}

// ==================== контекстные меню ====================

function findFileByPath(filePath, staged) {
  const files = (S.status && S.status.files) || [];
  return files.find(function(f) { return f.path === filePath && !!f.staged === staged; }) ||
    files.find(function(f) { return f.path === filePath; }) || null;
}

function onRootContextMenu(event) {
  const target = event.target;
  if (!target || !target.closest) return;

  const fileRow = target.closest('.git-file[data-git-act="diff"]');
  if (fileRow) {
    openFileContextMenu(event, fileRow);
    return;
  }

  const commitFileRow = target.closest('.git-cd-file');
  if (commitFileRow) {
    openCommitFileContextMenu(event, commitFileRow);
    return;
  }

  const conflictRow = target.closest('.git-conflict-file');
  if (conflictRow) {
    openConflictFileContextMenu(event, conflictRow);
    return;
  }

  const commitRow = target.closest('.git-commit-row[data-git-act="select-commit"]');
  if (commitRow) openCommitContextMenu(event, commitRow);
}

function findFileRow(filePath, staged) {
  const rows = document.querySelectorAll('.git-file[data-git-act="diff"]');
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].dataset.path === filePath && (rows[i].dataset.staged === '1') === staged) {
      return rows[i];
    }
  }
  return null;
}

function findRowByPath(selector, filePath) {
  const rows = document.querySelectorAll(selector);
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].dataset.path === filePath) return rows[i];
  }
  return null;
}

function findCommitRow(hash) {
  const rows = document.querySelectorAll('.git-commit-row[data-git-act="select-commit"]');
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].dataset.hash === hash) return rows[i];
  }
  return null;
}

// Общее меню для файла: отмена изменений (только для рабочей копии),
// открытие в выбранном редакторе и копирование пути.
function openPathContextMenu(event, row, opts) {
  event.preventDefault();
  event.stopPropagation();

  const filePath = opts.path || '';
  if (!filePath) return;

  if (S.menu) {
    S.menu = '';
    render();
  }

  // После перерисовки строка — новый элемент; подсвечиваем актуальный,
  // чтобы было видно, к какому файлу относится меню.
  const targetRow = (opts.findRow ? opts.findRow() : findRowByPath(opts.selector, filePath)) || row;
  targetRow.classList.add('is-context');

  const items = [];
  if (opts.discard) {
    items.push({
      label: esc(t('git:action.discard')),
      icon: 'undo',
      danger: true,
      action: function() { confirmDiscard(filePath, opts.discard); }
    });
    items.push({ separator: true });
  }

  // Подменю редакторов раскрывается по наведению на пункт (как в меню Git).
  items.push(opts.deleted
    ? { label: esc(opts.deletedLabel || t('git:file.deleted')), icon: 'code', disabled: true }
    : { label: esc(t('git:action.openInEditor')), icon: 'code', children: function() { return buildEditorItems(opts.openPath || filePath); } });

  items.push({ label: esc(t('git:action.copyPath')), icon: 'copy', action: function() { copyText(filePath); } });

  showMenu(event, items, {
    onClose: function() { targetRow.classList.remove('is-context'); }
  });
}

function openFileContextMenu(event, row) {
  const filePath = row.dataset.path || '';
  const staged = row.dataset.staged === '1';
  const file = findFileByPath(filePath, staged);

  openPathContextMenu(event, row, {
    path: filePath,
    selector: '.git-file[data-git-act="diff"]',
    findRow: function() { return findFileRow(filePath, staged); },
    discard: file,
    deleted: !!(file && file.status === 'D'),
    deletedLabel: t('git:file.deleted'),
    openPath: (file && file.openPath) || filePath
  });
}

function openCommitFileContextMenu(event, row) {
  openPathContextMenu(event, row, {
    path: row.dataset.path || '',
    selector: '.git-cd-file',
    deleted: row.dataset.status === 'D',
    deletedLabel: t('git:file.deletedInCommit')
  });
}

function openConflictFileContextMenu(event, row) {
  const filePath = row.dataset.path || '';
  const files = (S.status && S.status.files) || [];
  const file = files.find(function(f) { return f.path === filePath && f.conflict; });

  openPathContextMenu(event, row, {
    path: filePath,
    selector: '.git-conflict-file',
    openPath: (file && file.openPath) || filePath
  });
}

function findCommitByHash(hash) {
  return S.log.find(function(c) { return c.hash === hash; }) ||
    (S.searchResults || []).find(function(c) { return c.hash === hash; }) || null;
}

function openCommitContextMenu(event, row) {
  event.preventDefault();
  event.stopPropagation();

  const hash = row.dataset.hash || '';
  if (!hash) return;
  const commit = findCommitByHash(hash);
  if (!commit) return;

  if (S.menu) {
    S.menu = '';
    render();
  }

  const targetRow = findCommitRow(hash) || row;
  targetRow.classList.add('is-context');

  const detail = S.detailCache.get(hash);
  const message = (detail && detail.body) || commit.message || '';

  const items = [
    { label: esc(t('git:action.copyHash')), icon: 'copy', action: function() { copyText(hash); } },
    { label: esc(t('git:action.copyCommitMessage')), icon: 'copy', action: function() { copyText(message); } },
    { label: esc(t('git:action.noteFromCommit')), icon: 'note', action: function() { openNote(hash, commit); } },
    { separator: true }
  ];

  const remote = S.status && S.status.remote;
  if (remote && remote.web && remote.provider === 'github') {
    items.push({
      label: 'GitHub',
      icon: 'external-link',
      action: function() { openUrl(remote.web + '/commit/' + hash); }
    });
    items.push({ separator: true });
  }

  const headHash = S.status && S.status.head;
  if (commit.isHead || (headHash && commit.hash === headHash)) {
    items.push({
      label: esc(t('git:action.undoCommit')),
      icon: 'undo',
      danger: true,
      action: function() { confirmUndoCommit(commit); }
    });
  }

  items.push({
    label: esc(t('git:action.revertCommit')),
    icon: 'undo',
    danger: true,
    action: function() { confirmRevert(commit); }
  });

  showMenu(event, items, {
    onClose: function() { targetRow.classList.remove('is-context'); }
  });
}

function confirmUndoCommit(commit) {
  if (!commit || !commit.hash) return;
  const projectId = S.projectId;
  const gen = S.gen;

  openConfirm({
    title: t('git:undo.title'),
    subtitle: esc((commit.shortHash || '') + ' · ' + (commit.message || '')),
    body: '<p>' + esc(t('git:undo.body', { hash: commit.shortHash || '' })) + '</p>' +
      '<p class="git-warn-text">' + esc(t('git:undo.pushedNote')) + '</p>',
    confirm: t('git:action.undoCommit'),
    cls: 'btn-danger',
    action: async function() {
      S.busy = 'undo';
      S.menu = '';
      render();
      try {
        const result = await api.gitUndoCommit(projectId, commit.hash);
        showToast((result && result.message) || t('git:toast.undone'));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('git:error.undoFailed')), true);
      } finally {
        if (gen === S.gen) {
          S.busy = '';
          S.logLoaded = false;
          S.detailCache = new Map();
          S.diffs.clear();
          S.selected = null;
          await loadStatus({ silent: true });
          if (S.view === 'history') await loadLog(true);
        }
      }
    }
  });
}

function confirmRevert(commit) {
  if (!commit || !commit.hash) return;
  const projectId = S.projectId;
  const gen = S.gen;

  openConfirm({
    title: t('git:revert.title'),
    subtitle: esc((commit.shortHash || '') + ' · ' + (commit.message || '')),
    body: '<p>' + esc(t('git:revert.body', { hash: commit.shortHash || '' })) + '</p>' +
      (commit.isMerge
        ? '<p class="git-warn-text"><b>' + esc(t('git:revert.mergeTitle')) + '</b> ' +
            esc(t('git:revert.mergeText')) + '</p>'
        : '') +
      '<p>' + esc(t('git:revert.conflictNote')) + '</p>',
    confirm: t('git:action.revertCommit'),
    cls: 'btn-danger',
    action: async function() {
      S.busy = 'revert';
      S.menu = '';
      render();
      try {
        const result = await api.gitRevert(projectId, commit.hash);
        showToast((result && result.message) || t('git:toast.reverted'));
      } catch (err) {
        S.busy = '';
        showGitActionError(err, t('git:error.revertFailed'));
        return false;
      } finally {
        if (gen === S.gen) {
          S.busy = '';
          S.logLoaded = false;
          S.detailCache = new Map();
          S.diffs.clear();
          await loadStatus({ silent: true });
          if (S.view === 'history') await loadLog(true);
        }
      }
    }
  });
}

async function buildEditorItems(relPath) {
  let editors = [];
  try {
    const data = await api.getEditors();
    editors = (data && data.editors) || [];
  } catch (err) {
    return [{ label: esc(t('common:editorMenu.loadFailed')), icon: 'alert', disabled: true }];
  }
  if (!editors.length) {
    return [{ label: esc(t('common:editorMenu.notFound')), icon: 'alert', disabled: true }];
  }
  return editors.map(function(ed) {
    return {
      label: esc(ed.name),
      icon: 'code',
      action: function() { openFileWithEditor(relPath, ed.cmd); }
    };
  });
}

function confirmDiscard(filePath, file) {
  const projectId = S.projectId;
  const gen = S.gen;
  const removesFile = !!(file && (file.untracked || file.status === 'A'));

  openConfirm({
    title: t('git:discard.title'),
    subtitle: esc(filePath),
    body: removesFile
      ? '<p>' + esc(t('git:discard.untrackedBody')) + ' ' + esc(t('git:irreversible')) + '</p>'
      : '<p>' + esc(t('git:discard.trackedBody')) + '</p>' +
        '<p>' + esc(t('git:irreversible')) + '</p>',
    confirm: t('git:action.discard'),
    cls: 'btn-danger',
    action: async function() {
      const result = await api.gitDiscard(projectId, { paths: [filePath] });
      if (gen !== S.gen) return;
      S.diffs.clear();
      showToast((result && result.message) || t('git:toast.discarded'));
      await loadStatus({ silent: true });
    }
  });
}

function collectDiscardPaths() {
  const seen = new Set();
  const paths = [];
  ((S.status && S.status.files) || []).forEach(function(file) {
    if (file.conflict) return;
    if (seen.has(file.path)) return;
    seen.add(file.path);
    paths.push(file.path);
  });
  return paths;
}

function confirmDiscardAll() {
  const paths = collectDiscardPaths();
  if (!paths.length) {
    showToast(t('git:toast.nothingToDiscard'));
    return;
  }

  const projectId = S.projectId;
  const gen = S.gen;
  openConfirm({
    title: t('git:discard.allTitle'),
    subtitle: esc(fileCount(paths.length)),
    body: '<p>' + esc(t('git:discard.allBody')) + '</p>' +
      '<p>' + esc(t('git:irreversible')) + '</p>',
    confirm: t('git:action.discardAll'),
    cls: 'btn-danger',
    action: async function() {
      const result = await api.gitDiscard(projectId, { paths: paths });
      if (gen !== S.gen) return;
      S.diffs.clear();
      showToast((result && result.message) || t('git:toast.discarded'));
      await loadStatus({ silent: true });
    }
  });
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

  if (event.key !== 'Enter' && event.key !== ' ') return;

  const row = event.target.closest && event.target.closest('.git-file[data-git-act="diff"]');
  if (row && !event.target.closest('button')) {
    event.preventDefault();
    openChangesDiff(row.dataset.path, row.dataset.staged === '1');
    return;
  }

  const commitRow = event.target.closest && event.target.closest('.git-commit-row[data-git-act="select-commit"]');
  if (commitRow && !event.target.closest('button')) {
    event.preventDefault();
    selectCommit(commitRow.dataset.hash);
    return;
  }

  const commitFile = event.target.closest && event.target.closest('.git-cd-file[data-git-act="commit-diff"]');
  if (commitFile) {
    event.preventDefault();
    openCommitDiff(commitFile.dataset.hash, commitFile.dataset.repoPath);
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

  if ((event.ctrlKey || event.metaKey) &&
      (event.code === 'KeyA' || event.key === 'a' || event.key === 'A') &&
      S.status && S.view === 'changes' && !isConflictState()) {
    event.preventDefault();
    stageAllRemaining();
    return;
  }

  if (event.key === '/' && S.status && S.view === 'history' && !isConflictState()) {
    event.preventDefault();
    const input = document.getElementById('gitHistorySearch');
    if (input) input.focus();
    return;
  }

  if ((event.code === 'KeyR' || event.key === 'r' || event.key === 'R') && S.status) {
    event.preventDefault();
    loadStatus({ silent: true });
    if (S.view === 'history') {
      loadLog(true);
      if (S.query.trim()) runSearch();
    }
    showToast(t('git:toast.statusRefreshed'));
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
    case 'diff': openChangesDiff(el.dataset.path, el.dataset.staged === '1'); break;
    case 'commit-diff': openCommitDiff(el.dataset.hash, el.dataset.repoPath); break;
    case 'expand-commit-files': expandCommitFiles(el.dataset.hash); break;
    case 'stage': toggleStage(el.dataset.path, el.dataset.staged === '1'); break;
    case 'stage-all': toggleAll(); break;
    case 'discard-all': confirmDiscardAll(); break;
    case 'commit': doCommit(); break;
    case 'edit-author': openAuthorModal(); break;
    case 'select-commit': selectCommit(el.dataset.hash); break;
    case 'load-more': loadLog(false); break;
    case 'copy': copyText(el.dataset.copy || ''); break;
    case 'copy-path': copyText(S.status ? S.status.folderPath || S.status.root : S.folderPath); break;
    case 'open-folder': openFolder(); break;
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

function expandCommitFiles(hash) {
  if (!hash) return;
  S.detailExpanded.add(hash);
  render();
}

function toggleStage(path, staged) {
  if (!S.status) return;
  applyLocalBatch(!staged, [path]);
}

function collectStagePaths() {
  const seen = new Set();
  const paths = [];
  ((S.status && S.status.files) || []).forEach(function(file) {
    if (file.staged || file.conflict) return;
    if (seen.has(file.path)) return;
    seen.add(file.path);
    paths.push(file.path);
  });
  return paths;
}

function unstageGroup() {
  if (!S.status) return;
  const seen = new Set();
  const paths = [];
  S.status.files.forEach(function(file) {
    if (!file.staged) return;
    if (seen.has(file.path)) return;
    seen.add(file.path);
    paths.push(file.path);
  });
  if (!paths.length) return;
  applyLocalBatch(false, paths);
}

function toggleAll() {
  if (!S.status || !S.status.files.length) return;
  const paths = collectStagePaths();
  if (paths.length) applyLocalBatch(true, paths);
  else unstageGroup();
}

function stageAllRemaining() {
  if (!S.status || !S.status.files.length) return;
  const paths = collectStagePaths();
  if (paths.length) applyLocalBatch(true, paths);
}

async function doCommit() {
  if (S.busy) return;

  const message = String(S.message || '').trim();
  if (!message) {
    showToast(t('git:toast.enterCommitMessage'));
    const input = document.getElementById('gitCommitMsg');
    if (input) {
      input.classList.add('is-error');
      input.focus();
    }
    return;
  }

  // Если клики по чекбоксам ещё применяются в git, коммит должен их дождаться.
  let guard = 0;
  while (S.pending.size && guard < 10) {
    guard += 1;
    const chain = S.stageChain;
    try { await chain; } catch (err) { /* ошибку уже показал обработчик очереди */ }
    if (chain === S.stageChain) break;
  }
  if (!S.status || !S.status.counts.staged) {
    showToast(t('git:toast.stageFirst'));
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
    showToast(t('git:toast.committed'));
  } catch (err) {
    showGitActionError(err, t('git:error.commitFailed'));
  } finally {
    S.busy = '';
    render();
  }
}

async function doRefresh() {
  if (S.busy) return;
  S.diffs.clear();
  S.busy = 'fetch';
  render();
  try {
    await loadStatus({ silent: true });
    if (S.view === 'history') {
      await loadLog(true);
      if (S.query.trim()) await runSearch();
    }
    showToast(t('git:toast.statusRefreshed'));
  } finally {
    S.busy = '';
    render();
  }
}

async function doFetch() {
  if (S.busy) return;
  if (!S.status || !S.status.remote) {
    showToast(t('git:remote.notConfigured'));
    return;
  }
  S.busy = 'fetch';
  S.menu = '';
  render();
  try {
    const result = await api.gitFetch(S.projectId);
    showToast((result && result.message) || t('git:toast.fetched'));
    await loadStatus({ silent: true });
  } catch (err) {
    showToast(getErrorMessage(err, t, t('git:error.fetchFailed')), true);
  } finally {
    S.busy = '';
    render();
  }
}

function openPull() {
  const status = S.status;
  if (!status || !status.behind) {
    showToast(t('git:toast.upToDate'));
    return;
  }
  const dirty = (status.counts.staged || 0) + (status.counts.unstaged || 0) > 0;
  openConfirm({
    title: t('git:pull.title'),
    subtitle: esc((status.remote ? status.remote.name + '/' : '') + (status.branch || '')),
    body: '<p>' + esc(t('git:pull.body', { count: status.behind })) + '</p>' +
      (dirty
        ? '<p class="git-warn-text"><b>' + esc(t('git:pull.dirtyTitle')) + '</b> ' +
            esc(t('git:pull.dirtyText')) + '</p>'
        : '<p>' + esc(t('git:pull.cleanText')) + '</p>'),
    confirm: 'Pull (fast-forward)',
    cls: 'btn-primary',
    action: async function() {
      S.busy = 'pull';
      S.menu = '';
      render();
      try {
        const result = await api.gitPull(S.projectId);
        showToast((result && result.message) || t('git:toast.pulled'));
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
    showToast(t('git:toast.commitFirst'));
    return;
  }
  if (!status.ahead && status.upstream) {
    showToast(t('git:toast.nothingToPush'));
    return;
  }
  openConfirm({
    title: t('git:push.title'),
    subtitle: esc((status.remote ? status.remote.name + '/' : '') + (status.branch || '')),
    body: status.upstream
      ? '<p>' + esc(t('git:push.bodyUpstream', { count: status.ahead })) + '</p>' +
          '<p>' + esc(t('git:push.bodyUpstreamNote')) + '</p>'
      : '<p>' + esc(t('git:push.bodyNoUpstream')) + '</p>',
    confirm: status.upstream
      ? t('git:push.confirmCount', { count: status.ahead })
      : t('git:push.confirmNoUpstream'),
    cls: 'btn-primary',
    action: async function() {
      S.busy = 'push';
      S.menu = '';
      render();
      try {
        const result = await api.gitPush(S.projectId);
        showToast((result && result.message) || t('git:toast.pushed'));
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
    title: t('git:switch.title'),
    subtitle: esc((status.branch || '@' + status.shortHead) + ' → ' + branch),
    body: '<p>' + esc(t('git:switch.body', { count: status.counts.files })) + '</p>' +
      '<p>' + esc(t('git:switch.bodyStash')) + '</p>',
    confirm: t('git:switch.confirm'),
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
    showToast((result && result.message) || t('git:toast.switchedTo', { branch }), !!result && !!result.warn);
  } catch (err) {
    showToast(getErrorMessage(err, t, t('git:error.switchFailed')), true);
  } finally {
    S.busy = '';
    await loadStatus({ silent: true });
  }
}

function showGitActionError(err, fallback) {
  showToast(getErrorMessage(err, t, fallback), true);
  if (err && err.code === 'GIT_AUTHOR_MISSING') openAuthorModal();
}

function openAuthorModal() {
  S.menu = '';
  const data = S.author || {};
  const stored = data.author || {};
  const gitConfig = data.gitConfig || {};
  const fallbackText = (gitConfig.name && gitConfig.email)
    ? t('git:author.gitFallback', { name: gitConfig.name, email: gitConfig.email })
    : t('git:author.gitFallbackEmpty');

  const overlay = openModal(
    esc(t('git:author.modalTitle')),
    '<p>' + esc(t('git:author.hint')) + '</p>' +
    '<div class="form-group"><label class="form-label" for="gitAuthorName">' + esc(t('git:author.nameLabel')) + '</label>' +
      '<input class="form-input git-author-input" id="gitAuthorName" maxlength="100" autocomplete="off" spellcheck="false" placeholder="' + escAttr(t('git:author.namePlaceholder')) + '" value="' + escAttr(stored.name || '') + '"></div>' +
    '<div class="form-group"><label class="form-label" for="gitAuthorEmail">' + esc(t('git:author.emailLabel')) + '</label>' +
      '<input class="form-input git-author-input" id="gitAuthorEmail" type="email" maxlength="254" autocomplete="off" spellcheck="false" placeholder="' + escAttr(t('git:author.emailPlaceholder')) + '" value="' + escAttr(stored.email || '') + '"></div>' +
    '<div class="git-author-fallback">' + esc(fallbackText) + '</div>',
    async function() {
      const nameInput = overlay.querySelector('#gitAuthorName');
      const emailInput = overlay.querySelector('#gitAuthorEmail');
      if (nameInput) nameInput.classList.remove('is-error');
      if (emailInput) emailInput.classList.remove('is-error');

      const name = (nameInput && nameInput.value || '').trim();
      const email = (emailInput && emailInput.value || '').trim();
      try {
        const updated = await api.updateGitAuthor({ name, email }, S.projectId);
        S.author = updated || null;
        S.authorError = '';
        showToast(t('git:author.saved'));
        render();
        return true;
      } catch (err) {
        const fields = err && Array.isArray(err.fieldErrors) ? err.fieldErrors : [];
        fields.forEach(function(item) {
          if (!item || !item.field) return;
          const input = item.field === 'name'
            ? nameInput
            : (item.field === 'email' ? emailInput : null);
          if (input) input.classList.add('is-error');
        });
        const firstInvalid = overlay.querySelector('.git-author-input.is-error');
        if (firstInvalid) firstInvalid.focus();
        showToast(getErrorMessage(err, t, t('git:author.saveFailed')), true);
        return false;
      }
    },
    {
      footer: '<button class="btn btn-secondary modal-close-x" type="button">' + esc(t('common:actions.cancel')) + '</button>' +
        '<button class="btn btn-primary" id="modalSaveBtn" type="button">' + esc(t('settings:git.save')) + '</button>'
    }
  );

  const input = overlay.querySelector('#gitAuthorName');
  if (input) {
    input.focus();
    input.select();
  }
}

function openCreateBranch() {
  S.menu = '';
  const current = S.status ? (S.status.branch || ('@' + (S.status.shortHead || ''))) : '';
  const overlay = openModal(esc(t('git:branch.createTitle')),
    '<p>' + esc(t('git:branch.createBody')) + '</p>' +
    '<div class="form-group"><label class="form-label" for="gitNewBranch">' + esc(t('git:branch.nameLabel')) + '</label>' +
    '<input class="form-input" id="gitNewBranch" value="feature/" maxlength="200" autocomplete="off" spellcheck="false"></div>' +
    '<p class="form-hint">' + esc(t('git:branch.nameHint')) + '</p>',
    async function() {
      const input = overlay.querySelector('#gitNewBranch');
      const name = (input && input.value || '').trim().replace(/\s+/g, '-');
      if (!name || name === 'feature/') {
        showToast(t('git:toast.enterBranchName'));
        return false;
      }
      await api.gitCreateBranch(S.projectId, name);
      S.selected = null;
      S.diffs.clear();
      S.logLoaded = false;
      await loadStatus({ silent: true });
      showToast(t('git:toast.branchCreated', { name }));
      return true;
    },
    { subtitle: current ? esc(t('git:branch.from', { branch: current })) : '',
      footer: '<button class="btn btn-secondary modal-close-x" type="button">' + esc(t('common:actions.cancel')) + '</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn" type="button">' + esc(t('common:actions.create')) + '</button>' }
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
  const overlay = openModal(esc(t('git:branch.remoteTitle')), '<div class="git-modal-loading">' + esc(t('common:loading')) + '</div>', null, {
    size: 'lg',
    subtitle: remoteName ? esc(remoteName) : '',
    footer: '<button class="btn btn-secondary modal-close-x" type="button">' + esc(t('common:actions.close')) + '</button>'
  });
  const body = overlay.querySelector('.modal-body');
  const gen = S.gen;

  try {
    const data = await api.gitRemoteBranches(S.projectId);
    if (gen !== S.gen) return;
    const branches = (data && data.branches) || [];
    if (!branches.length) {
      body.innerHTML = '<div class="git-no-results"><b>' + esc(t('git:branch.remoteEmptyTitle')) + '</b>' +
        esc(t('git:branch.remoteEmptyHint')) + '</div>';
      return;
    }
    body.innerHTML = '<p class="git-modal-lead">' + esc(t('git:branch.remoteLead')) + '</p>' +
      '<div class="git-remote-list">' + branches.map(function(branch) {
        const meta = [branch.shortHash, whenLabel(branch.timestamp)].filter(Boolean).join(' · ');
        return '<div class="git-remote-row">' + icon('git-branch') +
          '<span class="name">' + esc(branch.name) + '</span>' +
          (meta ? '<span class="meta">' + esc(meta) + '</span>' : '') +
        '</div>';
      }).join('') + '</div>';
  } catch (err) {
    if (gen !== S.gen) return;
    body.innerHTML = '<div class="git-no-results"><b>' + esc(t('git:branch.remoteLoadFailed')) + '</b>' +
      esc(getErrorMessage(err, t, '')) + '</div>';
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
      showToast(getErrorMessage(err, t, t('git:error.commitLoadFailed')), true);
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
  const overlay = openModal(esc(t('git:tags.title')), '<div class="git-modal-loading">' + esc(t('common:loading')) + '</div>', null, {
    size: 'lg',
    subtitle: branch ? esc(branch) : '',
    footer: '<button class="btn btn-secondary modal-close-x" type="button">' + esc(t('common:actions.close')) + '</button>'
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
      body.innerHTML = '<div class="git-no-results"><b>' + esc(t('git:tags.emptyTitle')) + '</b>' +
        esc(t('git:tags.emptyHint')) + '</div>';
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
              ? '<span class="tag-done">' + icon('check') + esc(t('git:tags.version', { version })) + '</span>'
              : '<button class="git-link-btn" type="button" data-tag="' + escAttr(tag.name) + '">' + esc(t('git:tags.createVersion')) + '</button>')
          : '<span class="tag-note">' + esc(t('git:tags.notVersion')) + '</span>') +
      '</div>';
    }).join('');

    body.innerHTML = '<p class="git-modal-lead">' + esc(t('git:tags.lead')) + '</p>' +
      '<div class="git-tag-list">' + rows + '</div>';
  } catch (err) {
    if (gen !== S.gen || !body.isConnected) return;
    body.innerHTML = '<div class="git-no-results"><b>' + esc(t('git:tags.loadFailed')) + '</b>' +
      esc(getErrorMessage(err, t, '')) + '</div>';
  }
}

async function createVersion(tag) {
  if (!tag) return false;
  const version = String(tag).replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    showToast(t('git:toast.invalidVersionTag'), true);
    return false;
  }
  if (S.versions.some(function(v) { return v.number === version; })) {
    showToast(t('git:toast.versionExists', { version }));
    return false;
  }

  try {
    const data = await api.addVersion(S.projectId, {
      number: version,
      description: t('git:version.fromTag', { tag })
    });
    if (data && data.version) S.versions.push(data.version);
    showToast(t('git:toast.versionCreated', { version }));
    render();
    if (S.ctxRefresh) await S.ctxRefresh();
    return true;
  } catch (err) {
    showToast(getErrorMessage(err, t, t('git:error.versionCreateFailed')), true);
    return false;
  }
}

// ==================== заметка из коммита ====================

function openNote(hash, commitOverride) {
  const cached = S.detailCache.get(hash);
  const commit = cached || commitOverride || S.log.find(function(c) { return c.hash === hash; });
  if (!commit) return;

  const title = commit.subject || commit.message || t('git:note.commitFallbackTitle', { hash: commit.shortHash || '' });
  const text = t('git:note.commitRef', { hash: commit.shortHash || '' }) + '\n\n' +
    (commit.body || commit.message || '') +
    (S.status && S.status.branch ? '\n\n' + t('git:note.branchLine', { branch: S.status.branch }) : '');

  const overlay = openModal(esc(t('git:note.title')),
    '<p>' + esc(t('git:note.intro')) + '</p>' +
    '<div class="form-group"><label class="form-label" for="gitNoteTitle">' + esc(t('git:note.titleLabel')) + '</label>' +
    '<input class="form-input" id="gitNoteTitle" maxlength="150" value="' + escAttr(title) + '"></div>' +
    '<div class="form-group"><label class="form-label" for="gitNoteText">' + esc(t('git:note.textLabel')) + '</label>' +
    '<textarea class="form-textarea" id="gitNoteText">' + esc(text) + '</textarea></div>',
    async function() {
      const titleInput = overlay.querySelector('#gitNoteTitle');
      const textInput = overlay.querySelector('#gitNoteText');
      const noteTitle = (titleInput && titleInput.value || '').trim();
      if (!noteTitle) {
        showToast(t('git:toast.enterNoteTitle'));
        return false;
      }
      await api.addNote(S.projectId, {
        title: noteTitle,
        text: (textInput && textInput.value) || '',
        language: 'markdown'
      });
      showToast(t('git:toast.noteCreated'));
      if (S.ctxRefresh) await S.ctxRefresh();
      return true;
    },
    { subtitle: esc((commit.shortHash || '') + (commit.author ? ' · ' + commit.author : '')),
      footer: '<button class="btn btn-secondary modal-close-x" type="button">' + esc(t('common:actions.cancel')) + '</button>' +
      '<button class="btn btn-primary" id="modalSaveBtn" type="button">' + esc(t('git:note.createButton')) + '</button>' }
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
      showToast(t('git:error.pickFolderFailed'), true);
      return;
    }
    if (!selected) return;
    try {
      await api.setFolder(S.projectId, selected);
      resetGitState();
      showToast(t('git:toast.folderUpdated'));
      if (S.ctxRefresh) await S.ctxRefresh();
      else {
        await loadStatus({ silent: true });
        loadAuthor();
      }
    } catch (err) {
      showToast(getErrorMessage(err, t, t('git:error.folderSaveFailed')), true);
    }
    return;
  }

  const { openFolderPicker } = await import('./folder-picker.js');
  openFolderPicker(S.projectId, S.folderPath || '', async function() {
    resetGitState();
    if (S.ctxRefresh) await S.ctxRefresh();
    else {
      await loadStatus({ silent: true });
      loadAuthor();
    }
  });
}

function confirmInit() {
  openConfirm({
    title: t('git:init.title'),
    subtitle: 'git init',
    body: '<p>' + esc(t('git:init.body')) + '</p>' +
      '<p>' + esc(t('git:init.bodyNote')) + '</p>',
    confirm: t('git:init.confirm'),
    cls: 'btn-primary',
    action: async function() {
      const result = await api.gitInit(S.projectId);
      showToast((result && result.message) || t('git:toast.initialized'));
      await loadStatus({ silent: true });
      loadAuthor();
    }
  });
}

function confirmTrust() {
  const folder = String(S.folderPath || '').replace(/\\/g, '/');
  openConfirm({
    title: t('git:trust.title'),
    body: '<p>' + esc(t('git:trust.commandLead')) + '</p>' +
      '<div class="git-error-box"><code>git config --global --add safe.directory "' + esc(folder) + '"</code></div>' +
      '<p>' + esc(t('git:trust.body')) + '</p>',
    confirm: t('git:trust.confirm'),
    cls: 'btn-primary',
    action: async function() {
      const result = await api.gitTrust(S.projectId);
      showToast((result && result.message) || t('git:toast.trusted'));
      await loadStatus({ silent: true });
    }
  });
}

function confirmAbort() {
  const op = S.status && S.status.operation ? S.status.operation : 'merge';
  openConfirm({
    title: t('git:abort.title', { operation: operationLabel(op).toLowerCase() }),
    body: '<p>' + esc(t('git:abort.body')) + '</p>' +
      '<p>' + esc(t('git:irreversible')) + '</p>',
    confirm: t('git:action.abort'),
    cls: 'btn-danger',
    action: async function() {
      const result = await api.gitAbort(S.projectId, op);
      showToast((result && result.message) || t('git:toast.aborted'), true);
      await loadStatus({ silent: true });
    }
  });
}

async function continueOperation() {
  if (!S.status || !S.status.operation) return;
  if (S.status.conflicts.length) {
    showToast(t('git:toast.resolveConflictsFirst'), true);
    return;
  }

  S.busy = 'continue';
  render();
  try {
    const result = await api.gitContinue(S.projectId, S.status.operation);
    showToast((result && result.message) || t('git:toast.operationFinished'));
  } catch (err) {
    showGitActionError(err, t('git:error.continueFailed'));
  } finally {
    S.busy = '';
    await loadStatus({ silent: true });
    if (S.view === 'history') await loadLog(true);
  }
}

// ==================== открытие путей ====================

async function openFileWithEditor(relPath, editor) {
  if (!relPath) return;
  try {
    const result = await api.openPath(S.projectId, relPath, 'editor', editor || '');
    showToast((result && result.message) || t('git:toast.opened'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('git:error.openFileFailed')), true);
  }
}

async function openFolder() {
  S.menu = '';
  render();
  try {
    const result = await api.openPath(S.projectId, '', 'explorer');
    showToast((result && result.message) || t('git:toast.opened'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('git:error.openFolderFailed')), true);
  }
}

function openUrl(url) {
  if (!url) return;
  openExternalLink(url).catch(function() {
    showToast(t('git:error.openLinkFailed'), true);
  });
}

// ==================== вспомогательное ====================

function openConfirm(options) {
  const body = (options.body || '') +
    '<div class="form-row">' +
      '<button class="btn btn-secondary modal-close-x" type="button">' + esc(t('common:actions.cancel')) + '</button>' +
      '<button class="btn ' + (options.cls || 'btn-primary') + '" id="modalSaveBtn" type="button">' + esc(options.confirm) + '</button>' +
    '</div>';

  openModal(esc(options.title), body, async function() {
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
    showToast(t('git:toast.copied'));
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(function() {
      showToast(t('git:toast.copied'));
    }).catch(fallback);
  } else {
    fallback();
  }
}
