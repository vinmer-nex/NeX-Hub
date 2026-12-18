import store from '../store.js';
import api from '../api.js';
import CONFIG from '../config.js';
import { svgIcon, escapeHTML, formatDate, formatFileSize, showToast, projectAvatar } from '../utils/dom.js';
import { highlightText, renderMarkdown, clearSearchHighlights, highlightSearchInElement } from '../utils/format.js';
import { t, format, onLanguageChanged, has } from '../i18n/runtime.mjs';
import { openExternalLink } from '../utils/links.js';
import { showEditorMenu } from '../utils/editor-menu.js';
import { highlightCode } from '../utils/highlight.js';
import { fileIcon } from '../utils/file-icons.js';
import { parseMindmapFiles, hasUploadFile, hasPathFile, toggleUploadFile, togglePathFile } from '../utils/mindmap-files.js';
import { renderAttachmentChips, parseAttachments } from './attachments.js';
import { refsChipsHTML, bindRefsNavigation } from './entity-refs.js';
import { renderScriptsTab, bindScriptsTab, maybeAutostart } from './scripts.js';
import { renderGitTab, bindGitTab } from './git-tab.js';
import { PROJECT_TABS, getVisibleProjectTabs } from '../appearance.js';
import { isProjectPinned, isProjectFavorite, isFolderView, setProjectPinned, setProjectFavorite } from '../utils/pins.js';
import { getErrorMessage, isFolderMissingError } from '../utils/errors.mjs';

let currentProjectData = null;
export function clearDetailCache() {
  currentProjectData = null;
}
const autostartedProjects = new Set();
let notesView = { search: '', sort: 'new', tags: [] };
let notesViewProjectId = null;
let checklistView = { search: '', category: 'all', hideDone: false, collapsed: {} };
let checklistViewProjectId = null;
let pendingRefTarget = null;
let refRevealSeq = 0;
let tabIndicatorState = null;
let tabIndicatorProjectId = null;

const CHECKLIST_COLLAPSED_KEY = 'nexhub.checklistCollapsed';
const SUBTASK_COLLAPSED_PREFIX = 'sub:';
const PROJECT_TABS_KEY = 'nexhub.projectTabs';
const FILES_TREE_WIDTH_KEY = 'nexhub.filesTreeWidth';
const FILES_TREE_MIN_WIDTH = 150;
const FILES_PREVIEW_MIN_WIDTH = 240;
const FILES_WATCH_INTERVAL = 2000;
const FILES_LAST_FILE_PREFIX = 'nexhub.filesLastFile.';
const FILE_ROW_HEIGHT = 26;
const FILE_TREE_OVERSCAN = 8;

let filesWatch = { timer: null, projectId: null, busy: false };

// Плоская модель дерева файлов + виртуальный список.
// В DOM держим только видимые строки, состояние раскрытия живёт здесь.
let fileTreeState = newFileTreeState(null, '', null);

let projectTabsCache = null;

function getProjectTabsMap() {
  if (projectTabsCache) return projectTabsCache;
  try {
    const saved = JSON.parse(localStorage.getItem(PROJECT_TABS_KEY) || '{}');
    projectTabsCache = (saved && typeof saved === 'object' && !Array.isArray(saved)) ? saved : {};
  } catch (e) {
    projectTabsCache = {};
  }
  return projectTabsCache;
}

function loadProjectTab(projectId) {
  if (!projectId) return '';
  const tab = getProjectTabsMap()[projectId];
  return typeof tab === 'string' ? tab : '';
}

function saveProjectTab(projectId, tab) {
  if (!projectId || !tab) return;
  const map = getProjectTabsMap();
  if (map[projectId] === tab) return;
  map[projectId] = tab;
  try {
    localStorage.setItem(PROJECT_TABS_KEY, JSON.stringify(map));
  } catch (e) { /* localStorage может быть недоступен */ }
}

function loadChecklistCollapsed(projectId) {
  try {
    const all = JSON.parse(localStorage.getItem(CHECKLIST_COLLAPSED_KEY) || '{}');
    return all[projectId] || {};
  } catch (e) {
    return {};
  }
}

function saveChecklistCollapsed(projectId) {
  if (!projectId) return;
  try {
    const all = JSON.parse(localStorage.getItem(CHECKLIST_COLLAPSED_KEY) || '{}');
    all[projectId] = checklistView.collapsed;
    localStorage.setItem(CHECKLIST_COLLAPSED_KEY, JSON.stringify(all));
  } catch (e) {}
}

function subtaskCollapseKey(itemId) {
  return SUBTASK_COLLAPSED_PREFIX + itemId;
}

function isSubtasksCollapsed(itemId) {
  return !!checklistView.collapsed[subtaskCollapseKey(itemId)];
}

function loadFilesTreeWidth() {
  try {
    const value = parseFloat(localStorage.getItem(FILES_TREE_WIDTH_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch (e) {
    return null;
  }
}

function saveFilesTreeWidth(value) {
  try {
    localStorage.setItem(FILES_TREE_WIDTH_KEY, String(Math.round(value)));
  } catch (e) {}
}

const TAG_COLORS = ['#0a84ff', '#30d158', '#ff9f0a', '#ff375f', '#bf5af2', '#40c8e0', '#ffd60a', '#64d2ff'];
function tagColor(label) {
  let h = 0;
  for (let i = 0; i < label.length; i++) h = (h * 31 + label.charCodeAt(i)) >>> 0;
  return TAG_COLORS[h % TAG_COLORS.length];
}

// Стабильные значения → ключи каталога. Подписи вкладок в appearance.js пока
// содержат русский текст для ещё не мигрированных экранов, поэтому карточка
// проекта берёт свои подписи из `project-detail`.
const STATUS_KEYS = {
  active: 'common:status.active',
  paused: 'common:status.paused',
  done: 'common:status.done',
  archive: 'common:status.archive'
};

const TAB_LABEL_KEYS = {
  notes: 'project-detail:tab.notes',
  checklist: 'project-detail:tab.checklist',
  milestones: 'project-detail:tab.milestones',
  versions: 'project-detail:tab.versions',
  photos: 'project-detail:tab.photos',
  comments: 'project-detail:tab.comments',
  mindmap: 'project-detail:tab.mindmap',
  activity: 'project-detail:tab.activity',
  files: 'project-detail:tab.files',
  scripts: 'project-detail:tab.scripts',
  git: 'project-detail:tab.git'
};

const TAB_SHORT_KEYS = {
  comments: 'project-detail:tab.commentsShort'
};

function statusLabel(status) {
  const key = STATUS_KEYS[status];
  return key ? t(key) : (status || '');
}

function tabLabel(tab) {
  const short = TAB_SHORT_KEYS[tab.id] ? t(TAB_SHORT_KEYS[tab.id]) : '';
  if (short) return short;
  const key = TAB_LABEL_KEYS[tab.id];
  return key ? t(key) : (tab.short || tab.label);
}

// Всплывающие поверхности (просмотрщик фото, предпросмотр вложений, меню) живут
// вне #app и не попадают в общую перерисовку. После смены языка они остались бы
// на старом языке, поэтому закрываем их.
onLanguageChanged(function () {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.photo-viewer, #attachPreviewOverlay, .context-menu').forEach(function (node) {
    node.remove();
  });
  if (fileTreeState && fileTreeState.projectId) {
    fileTreeState.rowsDirty = true;
    fileTreeState.renderedFirst = -1;
    fileTreeState.renderedLast = -1;
    try { fileTreeRender(fileTreeState.projectId); } catch (e) { /* ignore */ }
  }
});

function fileTreeErrorText(err) {
  if (!err) return t('common:actions.error');
  if (typeof err === 'string') {
    if (err === 'folder_missing') return t('project-detail:files.folderUnavailable');
    return err;
  }
  if (isFolderMissingError(err)) return t('project-detail:files.folderUnavailable');
  return getErrorMessage(err, t, t('common:actions.error'));
}

export async function renderProjectDetail() {
  if (!store.currentProjectId) {
    store.currentView = 'list';
    const { render } = await import('../app.js');
    render();
    return '';
  }

  const isNewProject = !currentProjectData || currentProjectData.id !== store.currentProjectId;
  // Вкладка, открытая программно (например, «Скрипты» из сайдбара),
  // важнее запомненной для проекта.
  const explicitTab = store.pendingDetailTab;
  store.pendingDetailTab = null;

  if (isNewProject) {
    try {
      const data = await api.getProject(store.currentProjectId);
      currentProjectData = data.project;
    } catch (err) {
      showToast(t('project-detail:toast.projectNotFound'), true);
      store.currentView = 'list';
      const { render } = await import('../app.js');
      render();
      return '';
    }
  }

  const proj = currentProjectData;

  if (explicitTab) {
    store.currentDetailTab = explicitTab;
  } else if (isNewProject) {
    store.currentDetailTab = loadProjectTab(proj.id) || 'notes';
  }

  if (notesViewProjectId !== proj.id) {
    notesViewProjectId = proj.id;
    notesView = { search: '', sort: 'new', tags: [] };
  }
  if (checklistViewProjectId !== proj.id) {
    checklistViewProjectId = proj.id;
    checklistView = { search: '', category: 'all', hideDone: false, collapsed: loadChecklistCollapsed(proj.id) };
  }
  if (tabIndicatorProjectId !== proj.id) {
    tabIndicatorProjectId = proj.id;
    tabIndicatorState = null;
  }
  const over = proj.deadline && new Date(proj.deadline) < new Date();
  const pinned = isProjectPinned(proj);
  const favorite = isProjectFavorite(proj);
  const inFolder = isFolderView();

  // Скрытые в настройках вкладки не рендерим. Если текущая вкладка скрыта,
  // открываем первую доступную, чтобы экран проекта не остался пустым.
  const visibleTabs = getVisibleProjectTabs();
  if (visibleTabs.indexOf(store.currentDetailTab) === -1) {
    store.currentDetailTab = visibleTabs[0] || 'notes';
  }
  saveProjectTab(proj.id, store.currentDetailTab);
  const tabsHTML = PROJECT_TABS
    .filter(function(tab) { return visibleTabs.indexOf(tab.id) !== -1; })
    .map(function(tab) {
      return `<button class="detail-tab ${store.currentDetailTab === tab.id ? 'active' : ''}" data-tab="${tab.id}">${svgIcon(tab.icon, 'sm')} ${escapeHTML(tabLabel(tab))}</button>`;
    })
    .join('\n      ');

  // Стартовую позицию полоски берём из прошлого рендера, чтобы при
  // переключении вкладок она не мигала, а плавно ехала из старого места.
  const indicatorStyle = tabIndicatorState
    ? ` style="width:${tabIndicatorState.width}px;transform:translateX(${tabIndicatorState.left}px)"`
    : '';

  let html = `
    <button class="detail-back" id="btnGoBack">
      ${svgIcon('chevron-left', 'sm')} ${escapeHTML(t('project-detail:header.back'))}
    </button>
    
    <div class="detail-header">
      <div class="detail-logo">
        ${projectAvatar(proj)}
      </div>
      <div class="detail-info">
        <h1>${escapeHTML(proj.name) || escapeHTML(t('common:untitled'))}</h1>
        <div class="detail-desc">${escapeHTML(proj.description || t('project-detail:header.noDescription'))}</div>
        <div class="detail-meta-row">
          <span class="badge badge-default">${escapeHTML(statusLabel(proj.status))}</span>
          ${proj.priority ? `<span class="priority-badge priority-${proj.priority}">${proj.priority.toUpperCase()}</span>` : ''}
          ${favorite ? `<span class="badge" style="background:var(--yellow-light);color:var(--yellow)">${svgIcon('star-filled', 'sm')} ${escapeHTML(t('project-detail:header.favorite'))}</span>` : ''}
          ${pinned ? `<span class="badge badge-accent">${svgIcon('pin-filled', 'sm')} ${escapeHTML(t(inFolder ? 'project-detail:header.pinnedInFolder' : 'project-detail:header.pinned'))}</span>` : ''}
          ${proj.deadline ? `<span class="badge ${over ? 'badge-danger' : 'badge-accent'}">${svgIcon('clock', 'sm')} ${escapeHTML(formatDate(proj.deadline))}</span>` : ''}
          ${proj.start_date ? `<span class="badge badge-default">${escapeHTML(t('project-detail:header.startDate', { date: formatDate(proj.start_date) }))}</span>` : ''}
          ${proj.estimated_hours ? `<span class="badge badge-default">${escapeHTML(t('project-detail:header.estimatedHours', { hours: format.formatNumber(proj.estimated_hours) }))}</span>` : ''}
          ${(proj.tags || []).map(tag => `<span class="badge badge-default">${escapeHTML(tag)}</span>`).join('')}
        </div>
        <div class="detail-actions">
          <button class="btn btn-sm btn-tertiary" id="btnEditProject">
            ${svgIcon('edit', 'sm')} ${escapeHTML(t('common:actions.edit'))}
          </button>
          <button class="btn btn-sm btn-tertiary" id="btnToggleFavorite">
            ${svgIcon(favorite ? 'star-filled' : 'star', 'sm')} 
            ${escapeHTML(t(favorite
              ? (inFolder ? 'project-detail:header.favoriteOnInFolder' : 'project-detail:header.favoriteOn')
              : (inFolder ? 'project-detail:header.favoriteOffInFolder' : 'project-detail:header.favoriteOff')))}
          </button>
          <button class="btn btn-sm btn-tertiary" id="btnTogglePin">
            ${svgIcon(pinned ? 'pin-filled' : 'pin', 'sm')} 
            ${escapeHTML(t(pinned
              ? (inFolder ? 'common:contextMenu.unpinFolder' : 'common:contextMenu.unpin')
              : (inFolder ? 'common:contextMenu.pinFolder' : 'common:contextMenu.pin')))}
          </button>
          <button class="btn btn-sm btn-tertiary" id="btnToggleArchive">
            ${svgIcon('archive', 'sm')}
            ${escapeHTML(t(proj.status === 'archive' ? 'common:contextMenu.restoreFromArchive' : 'common:contextMenu.toArchive'))}
          </button>
          <button class="btn btn-sm btn-danger" id="btnDeleteProject">
            ${svgIcon('trash', 'sm')} ${escapeHTML(t('common:contextMenu.toTrash'))}
          </button>
        </div>
      </div>
    </div>

    <div class="detail-tabs">
      <span class="detail-tab-indicator"${indicatorStyle} aria-hidden="true"></span>
      ${tabsHTML}
    </div>
  `;

  html += `<div id="tabContent">${renderTabContent(proj)}</div>`;

  setTimeout(() => bindDetailEvents(proj), 0);

  if (!autostartedProjects.has(proj.id)) {
    autostartedProjects.add(proj.id);
    setTimeout(() => maybeAutostart(proj), 120);
  }

  return html;
}

function renderTabContent(proj) {
  switch (store.currentDetailTab) {
    case 'notes': return renderNotesTab(proj);
    case 'checklist': return renderChecklistTab(proj);
    case 'milestones': return renderMilestonesTab(proj);
    case 'versions': return renderVersionsTab(proj);
    case 'photos': return renderPhotosTab(proj);
    case 'comments': return renderCommentsTab(proj);
    case 'mindmap': return renderMindMapTab(proj);
    case 'activity': return renderActivityShell(activityCache.get(proj.id) || null);
    case 'files': return renderFilesTab(proj);
    case 'scripts': return renderScriptsTab(proj);
    case 'git': return renderGitTab(proj);
    default: return '';
  }
}

function renderMindMapTab(proj) {
  var containerId = 'mindmapContainer';
  var mindmapHTML = '';
  var mindmapModule = window._mindmapModule;

  if (mindmapModule) {
    mindmapHTML = mindmapModule.renderMindMap(containerId, proj);
  } else {
    mindmapHTML = '<p style="color:var(--text-secondary);padding:16px">' + escapeHTML(t('project-detail:mindmap.loading')) + '</p>';
    import('./mindmap.js').then(function(mod) {
      window._mindmapModule = mod;
      var container = document.getElementById(containerId);
      // Модуль мог загрузиться уже после ухода с вкладки/проекта
      if (!container || !container.isConnected) return;
      if (store.currentView !== 'detail' || store.currentDetailTab !== 'mindmap' ||
          String(store.currentProjectId) !== String(proj.id)) return;
      container.innerHTML = mod.renderMindMap(containerId, proj);
      fitMindmapSection();
      if (typeof mod.mountMindMap === 'function') mod.mountMindMap(containerId, proj);
    });
  }

  var rootLinksLabel = t('project-detail:mindmap.rootLinks');
  if (mindmapModule && typeof mindmapModule.isRootLinksVisible === 'function' && !mindmapModule.isRootLinksVisible()) {
    rootLinksLabel = t('project-detail:mindmap.rootLinksHidden');
  }

  return '<div class="notes-section mindmap-section" id="mindmapSection">' +
    '<div class="section-header">' +
      '<span class="section-title">' + svgIcon('mindmap') + ' Mind Map</span>' +
      '<div style="display:flex;gap:8px">' +
        '<button class="btn btn-sm btn-secondary" id="btnMmRootLinks" onclick="window._toggleMindMapRootLinks(this)">' + escapeHTML(rootLinksLabel) + '</button>' +
        '<button class="btn btn-sm btn-secondary" onclick="window._refreshMindMap()">' + escapeHTML(t('common:actions.refresh')) + '</button>' +
        '<button class="btn btn-sm btn-secondary mm-more-btn" id="btnMmMenu" onclick="window._openMindMapMenu(this, event)" title="' + escapeHTML(t('project-detail:mindmap.menuTitle')) + '" aria-label="' + escapeHTML(t('project-detail:mindmap.menuTitle')) + '">' + svgIcon('ellipsis', 'sm') + '</button>' +
      '</div>' +
    '</div>' +
    '<div class="mm-toolbar">' +
      '<div class="notes-search-wrap mm-search-wrap">' +
        svgIcon('search', 'sm') +
        '<input class="form-input notes-search" id="mmSearch" placeholder="' + escapeHTML(t('project-detail:mindmap.searchPlaceholder')) + '" autocomplete="off" spellcheck="false">' +
        '<span class="mm-search-count" id="mmSearchCount"></span>' +
        '<kbd>Ctrl K</kbd>' +
      '</div>' +
    '</div>' +
    '<div id="' + containerId + '" class="mindmap-host">' + mindmapHTML + '</div>' +
  '</div>';
}

// Блок Mind Map фиксируем по высоте окна: страница не прокручивается,
// полотно карты занимает всё оставшееся место под шапкой секции.
var mindmapFitTimers = [];
var mindmapFitBound = false;
var mindmapFitObserver = null;

function clearMindmapFitTimers() {
  mindmapFitTimers.forEach(function(timer) { clearTimeout(timer); });
  mindmapFitTimers = [];
}

function fitMindmapSection() {
  var section = document.getElementById('mindmapSection');
  if (!section) return;
  // В полноэкранном режиме размеры задаёт CSS (position: fixed; inset: 0)
  if (section.classList.contains('mm-fullscreen')) return;

  var rect = section.getBoundingClientRect();
  if (!rect.width) return;

  var container = section.closest ? section.closest('.container') : null;
  // Гасим нижние отступы страницы, иначе под блоком остаётся пустая полоса.
  if (container) container.style.paddingBottom = '0px';
  var mainEl = section.closest ? section.closest('.app-main') : null;
  if (mainEl) {
    mainEl.style.paddingBottom = '0px';
    mainEl.style.marginBottom = '0px';
  }

  var docEl = document.documentElement;
  var viewportHeight = docEl && docEl.clientHeight ? docEl.clientHeight : window.innerHeight;
  var scrollTop = window.scrollY || window.pageYOffset || 0;
  var top = rect.top + scrollTop;

  var bottomGap = 10;
  var minHeight = 260;
  var maxHeight = 2600;

  function applyHeight(value) {
    var clamped = Math.max(minHeight, Math.min(maxHeight, Math.floor(value)));
    section.style.height = clamped + 'px';
    return clamped;
  }

  function documentOverflow() {
    return docEl ? docEl.scrollHeight - docEl.clientHeight : 0;
  }

  var height = applyHeight(viewportHeight - top - bottomGap);

  // Добиваем блок до низа окна, если координаты «поймали» его до стабилизации.
  var bottom = section.getBoundingClientRect().bottom + scrollTop;
  var rest = viewportHeight + scrollTop - bottom;
  if (rest > bottomGap + 2) {
    var grown = applyHeight(height + rest - bottomGap);
    if (documentOverflow() > 1) {
      applyHeight(height);
    } else {
      height = grown;
    }
  }

  // Если страница всё-таки прокручивается — подрезаем блок.
  var overflow = documentOverflow();
  if (overflow > 0) {
    applyHeight(height - overflow);
  }
}

function scheduleFitMindmapSection() {
  clearMindmapFitTimers();
  [0, 60, 180, 400, 800, 1400].forEach(function(delay) {
    mindmapFitTimers.push(setTimeout(fitMindmapSection, delay));
  });
}

function ensureMindmapFitEvents() {
  if (mindmapFitBound) return;
  function refit() {
    if (document.getElementById('mindmapSection')) scheduleFitMindmapSection();
  }
  window.addEventListener('resize', refit);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', refit);
  }
  // Масштаб интерфейса и появление полос прокрутки меняют область просмотра
  // без события resize на window — подстраховываемся наблюдателем.
  if (typeof window.ResizeObserver === 'function') {
    var main = document.querySelector('.app-main');
    if (main) {
      mindmapFitObserver = new window.ResizeObserver(function() { refit(); });
      mindmapFitObserver.observe(main);
    }
  }
  mindmapFitBound = true;
}

window._toggleMindMapRootLinks = function(btn) {
  var mod = window._mindmapModule;
  if (!mod || typeof mod.toggleRootLinks !== 'function') return;
  var on = mod.toggleRootLinks();
  if (btn) btn.textContent = on ? t('project-detail:mindmap.rootLinks') : t('project-detail:mindmap.rootLinksHidden');
};

window._openMindMapMenu = function(btn, e) {
  var mod = window._mindmapModule;
  if (!mod || typeof mod.openMindMapMenu !== 'function') return;
  mod.openMindMapMenu(btn, e);
};

window._refreshMindMap = function() {
  var container = document.getElementById('mindmapContainer');
  var mod = window._mindmapModule;
  if (!container || !mod || !currentProjectData) return;
  var proj = currentProjectData;
  var redraw = function() {
    if (store.currentView !== 'detail' || store.currentDetailTab !== 'mindmap' ||
        String(store.currentProjectId) !== String(proj.id)) return;
    var el = document.getElementById('mindmapContainer');
    if (!el || !el.isConnected) return;
    el.innerHTML = mod.renderMindMap('mindmapContainer', proj);
    if (typeof mod.mountMindMap === 'function') mod.mountMindMap('mindmapContainer', proj);
  };
  if (typeof mod.flushMindMapSaves === 'function') {
    mod.flushMindMapSaves().then(redraw, redraw);
  } else {
    redraw();
  }
};

window._refreshDetail = refreshDetail;

function syncTabIndicator() {
  const wrap = document.querySelector('.detail-tabs');
  if (!wrap) return;
  const indicator = wrap.querySelector('.detail-tab-indicator');
  const active = wrap.querySelector('.detail-tab.active');
  if (!indicator || !active) return;

  const target = {
    tab: active.dataset.tab,
    left: active.offsetLeft,
    width: active.offsetWidth
  };
  const prev = tabIndicatorState;
  const animate = !!prev && prev.tab !== target.tab && prev.width > 0;

  if (animate) {
    // Новый DOM после ре-рендера ставим на прежнее место, чтобы полоска
    // продолжила движение из старой позиции, а не появлялась сразу на новой.
    indicator.classList.remove('is-ready');
    indicator.style.width = prev.width + 'px';
    indicator.style.transform = 'translateX(' + prev.left + 'px)';
    void indicator.offsetWidth;
    indicator.classList.add('is-ready');
    requestAnimationFrame(function() {
      indicator.style.width = target.width + 'px';
      indicator.style.transform = 'translateX(' + target.left + 'px)';
    });
  } else {
    indicator.classList.remove('is-ready');
    indicator.style.width = target.width + 'px';
    indicator.style.transform = 'translateX(' + target.left + 'px)';
  }

  tabIndicatorState = target;
}

function bindDetailEvents(proj) {
  const tabContentForErrors = document.getElementById('tabContent');
  if (tabContentForErrors) {
    tabContentForErrors.addEventListener('error', function(e) {
      const img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      const fallback = img.getAttribute('data-full-src');
      if (fallback) {
        img.removeAttribute('data-full-src');
        img.src = fallback;
      }
    }, true);
  }

  const btnBack = document.getElementById('btnGoBack');
  if (btnBack) btnBack.addEventListener('click', () => {
    if (store.currentProjectId) autostartedProjects.delete(store.currentProjectId);
    store.currentView = 'list';
    store.currentProjectId = null;
    import('../app.js').then(m => m.render());
  });

  document.querySelectorAll('.detail-tab').forEach(tab => {
    tab.addEventListener('click', async () => {
      store.currentDetailTab = tab.dataset.tab;
      saveProjectTab(proj.id, store.currentDetailTab);
      // Обновляем активный класс на кнопках вкладок
      document.querySelectorAll('.detail-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.tab === store.currentDetailTab);
      });
      if (store.currentDetailTab === 'activity') {
        syncTabIndicator();
        initActivityTab(proj);
      } else {
        disconnectActivityObserver();
        const { render } = await import('../app.js');
        render();
      }
    });
  });
  syncTabIndicator();

  bindRefsNavigation(document.getElementById('tabContent'), navigateToRef);

  const btnEdit = document.getElementById('btnEditProject');
  if (btnEdit) btnEdit.addEventListener('click', async () => {
    const { openEditProjectModal } = await import('./modal-edit.js');
    openEditProjectModal(proj.id, refreshDetail);
  });

  const btnFav = document.getElementById('btnToggleFavorite');
  if (btnFav) btnFav.addEventListener('click', async () => {
    try {
      const next = !isProjectFavorite(proj);
      await setProjectFavorite(proj, next);
      if (!isFolderView()) syncProjectIntoStore(proj);
      const { render } = await import('../app.js');
      await render();
    } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
  });

  const btnPin = document.getElementById('btnTogglePin');
  if (btnPin) btnPin.addEventListener('click', async () => {
    try {
      const next = !isProjectPinned(proj);
      const inFolder = isFolderView();
      await setProjectPinned(proj, next);
      if (!inFolder) syncProjectIntoStore(proj);
      const { render } = await import('../app.js');
      await render();
      if (inFolder) {
        showToast(t(next ? 'common:contextMenu.pinnedInFolder' : 'common:contextMenu.unpinnedInFolder'));
      } else {
        showToast(t(next ? 'common:contextMenu.pinned' : 'common:contextMenu.unpinned'));
      }
    } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
  });

  const btnArchive = document.getElementById('btnToggleArchive');
  if (btnArchive) btnArchive.addEventListener('click', async () => {
    try {
      const isArchived = proj.status === 'archive';
      const prev = proj.archived_from;
      const nextStatus = isArchived
        ? ((prev && prev !== 'archive' && CONFIG.STATUSES.indexOf(prev) !== -1) ? prev : 'active')
        : 'archive';
      await api.updateProject(proj.id, { status: nextStatus });
      store.showArchive = !isArchived;
      // Чтобы после возврата к списку не остались фильтры от прежнего раздела
      store.searchQuery = '';
      store.filterTag = '';
      store.filterFavorite = false;
      store.filterStatus = '';
      store.filterPriority = '';
      await refreshDetail();
      showToast(isArchived ? t('common:contextMenu.restoredFromArchive') : t('common:contextMenu.archived'));
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
    }
  });

  const btnDel = document.getElementById('btnDeleteProject');
  if (btnDel) btnDel.addEventListener('click', async () => {
    const { requirePassword } = await import('../security.js');
    if (!(await requirePassword(t('common:contextMenu.trashPrompt')))) return;
    const { openModal } = await import('./modal.js');
    const body = `
      <p>${escapeHTML(t('common:contextMenu.trashBody', { name: proj.name }))}</p>
      <div class="form-row">
        <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
        <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('common:contextMenu.toTrash'))}</button>
      </div>
    `;
    openModal(t('common:contextMenu.trashTitle'), body, async () => {
      try {
        await api.deleteProject(proj.id);
        store.currentView = 'list';
        store.currentProjectId = null;
        const { loadProjects, render } = await import('../app.js');
        await loadProjects();
        render();
        showToast(t('common:contextMenu.movedToTrash'));
      } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
      return true;
    });
  });

  const btnAddNote = document.getElementById('btnAddNote');
  if (btnAddNote) btnAddNote.addEventListener('click', async () => {
    const { openAddNoteModal } = await import('./modal-forms.js');
    openAddNoteModal(proj.id, refreshDetail);
  });

  const btnAddChecklist = document.getElementById('btnAddChecklist');
  if (btnAddChecklist) btnAddChecklist.addEventListener('click', async () => {
    const { openAddChecklistModal } = await import('./modal-forms.js');
    openAddChecklistModal(proj.id, refreshDetail);
  });

  const btnAddChecklistCategory = document.getElementById('btnAddChecklistCategory');
  if (btnAddChecklistCategory) btnAddChecklistCategory.addEventListener('click', async () => {
    const { openChecklistCategoryModal } = await import('./modal-forms.js');
    openChecklistCategoryModal(proj.id, refreshDetail);
  });

  document.querySelectorAll('.checklist-item-clickable').forEach(el => {
    el.addEventListener('click', async () => {
      if (el.dataset.busy === '1') return;
      const itemId = parseInt(el.dataset.itemId);
      const item = (currentProjectData?.checklist || []).find(i => i.id === itemId);
      if (!item) return;

      const prev = item.done;
      const next = !prev;
      // Обновляем состояние на месте: полный ре-рендер приложения
      // вызывал заметное мерцание страницы.
      item.done = next;
      setChecklistItemState(el, next);
      updateChecklistStats();
      applyChecklistView();

      el.dataset.busy = '1';
      try {
        await api.updateChecklistItem(proj.id, itemId, { done: next });
      } catch (err) {
        item.done = prev;
        setChecklistItemState(el, prev);
        updateChecklistStats();
        applyChecklistView();
        showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      } finally {
        delete el.dataset.busy;
      }
    });
  });

  document.querySelectorAll('.btn-task-menu').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const itemId = parseInt(btn.dataset.itemId);
      const item = (currentProjectData?.checklist || []).find(i => i.id === itemId);
      if (item) openTaskContextMenu(e, proj, item);
    });
  });

  document.querySelectorAll('.btn-subtask-menu').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const itemId = parseInt(btn.dataset.itemId);
      const subId = parseInt(btn.dataset.subId);
      const item = (currentProjectData?.checklist || []).find(i => i.id === itemId);
      const sub = item ? (item.subtasks || []).find(s => s.id === subId) : null;
      if (sub) openSubtaskContextMenu(e, proj, item, sub);
    });
  });

  const checklistRoot = document.getElementById('checklistCategories');
  if (checklistRoot) {
    checklistRoot.addEventListener('contextmenu', (e) => {
      const categoryHead = e.target.closest('.checklist-category-head');
      if (categoryHead && checklistRoot.contains(categoryHead)) {
        e.preventDefault();
        e.stopPropagation();
        openCategoryContextMenu(e, proj, categoryHead);
        return;
      }

      const subRow = e.target.closest('.subtask-item');
      if (subRow && checklistRoot.contains(subRow)) {
        const itemId = parseInt(subRow.dataset.itemId);
        const subId = parseInt(subRow.dataset.subId);
        const item = (currentProjectData?.checklist || []).find(i => i.id === itemId);
        const sub = item ? (item.subtasks || []).find(s => s.id === subId) : null;
        if (!sub) return;
        e.preventDefault();
        e.stopPropagation();
        openSubtaskContextMenu(e, proj, item, sub);
        return;
      }

      const row = e.target.closest('.checklist-item');
      if (!row || !checklistRoot.contains(row)) return;
      const itemId = parseInt(row.dataset.itemId);
      const item = (currentProjectData?.checklist || []).find(i => i.id === itemId);
      if (!item) return;
      e.preventDefault();
      e.stopPropagation();
      openTaskContextMenu(e, proj, item);
    });
  }

  document.querySelectorAll('.subtask-item').forEach(el => {
    el.addEventListener('click', async (e) => {
      if (e.target.closest('button')) return;
      if (el.dataset.busy === '1') return;
      const itemId = parseInt(el.dataset.itemId);
      const subId = parseInt(el.dataset.subId);
      const item = (currentProjectData?.checklist || []).find(i => i.id === itemId);
      const sub = item ? (item.subtasks || []).find(s => s.id === subId) : null;
      if (!sub) return;

      const prev = sub.done;
      const next = !prev;
      sub.done = next;
      setSubtaskState(el, next);
      updateSubtaskCount(el);

      el.dataset.busy = '1';
      try {
        await api.updateSubtask(proj.id, itemId, subId, { done: next });
      } catch (err) {
        sub.done = prev;
        setSubtaskState(el, prev);
        updateSubtaskCount(el);
        showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      } finally {
        delete el.dataset.busy;
      }
    });
  });

  const btnAddMilestone = document.getElementById('btnAddMilestone');
  if (btnAddMilestone) btnAddMilestone.addEventListener('click', async () => {
    const { openAddMilestoneModal } = await import('./modal-forms.js');
    openAddMilestoneModal(proj.id, refreshDetail);
  });

  document.querySelectorAll('.btn-edit-milestone').forEach(btn => {
    btn.addEventListener('click', async () => {
      const milestone = (currentProjectData?.milestones || []).find(m => String(m.id) === btn.dataset.id);
      if (!milestone) return;
      const { openAddMilestoneModal } = await import('./modal-forms.js');
      openAddMilestoneModal(proj.id, refreshDetail, milestone);
    });
  });

  document.querySelectorAll('.btn-delete-milestone').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await api.deleteMilestone(proj.id, parseInt(btn.dataset.id));
        await refreshDetail();
      } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
    });
  });

  const btnAddVersion = document.getElementById('btnAddVersion');
  if (btnAddVersion) btnAddVersion.addEventListener('click', async () => {
    const { openAddVersionModal } = await import('./modal-forms.js');
    openAddVersionModal(proj.id, refreshDetail);
  });

  document.querySelectorAll('.btn-edit-version').forEach(btn => {
    btn.addEventListener('click', async () => {
      const version = (currentProjectData?.versions || []).find(v => String(v.id) === btn.dataset.id);
      if (!version) return;
      const { openAddVersionModal } = await import('./modal-forms.js');
      openAddVersionModal(proj.id, refreshDetail, version);
    });
  });

  document.querySelectorAll('.btn-delete-version').forEach(btn => {
    btn.addEventListener('click', async () => {
      const version = (currentProjectData?.versions || []).find(v => String(v.id) === btn.dataset.id);
      const { openModal } = await import('./modal.js');
      const body = `
        <p>${escapeHTML(t('project-detail:modal.deleteVersion.body', { name: version ? version.number : '' }))}</p>
        <div class="form-row">
          <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
          <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('project-detail:action.delete'))}</button>
        </div>
      `;
      openModal(t('project-detail:modal.deleteVersion.title'), body, async () => {
        try {
          await api.deleteVersion(proj.id, btn.dataset.id);
          await refreshDetail();
          showToast(t('project-detail:toast.versionDeleted'));
        } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
        return true;
      });
    });
  });

  const btnAddComment = document.getElementById('btnAddComment');
  if (btnAddComment) btnAddComment.addEventListener('click', async () => {
    const { openAddCommentModal } = await import('./modal-forms.js');
    openAddCommentModal(proj.id, refreshDetail);
  });

  document.querySelectorAll('.btn-edit-comment').forEach(btn => {
    btn.addEventListener('click', async () => {
      const comment = (currentProjectData?.comments || []).find(c => String(c.id) === btn.dataset.id);
      if (!comment) return;
      const { openAddCommentModal } = await import('./modal-forms.js');
      openAddCommentModal(proj.id, refreshDetail, comment);
    });
  });

  document.querySelectorAll('.btn-delete-comment').forEach(btn => {
    btn.addEventListener('click', async () => {
      const { openModal } = await import('./modal.js');
      const body = `
        <p>${escapeHTML(t('project-detail:modal.deleteComment.body'))}</p>
        <div class="form-row">
          <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
          <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('project-detail:action.delete'))}</button>
        </div>
      `;
      openModal(t('project-detail:modal.deleteComment.title'), body, async () => {
        try {
          await api.deleteComment(proj.id, btn.dataset.id);
          await refreshDetail();
          showToast(t('project-detail:toast.commentDeleted'));
        } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
        return true;
      });
    });
  });

  // ===== ФОТО =====
  const btnUploadPhotos = document.getElementById('btnUploadPhotos');
  if (btnUploadPhotos) {
    btnUploadPhotos.addEventListener('click', function() {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.onchange = async function() {
        if (!input.files.length) return;
        try {
          await api.uploadPhotos(proj.id, Array.from(input.files));
          await refreshDetail();
          showToast(t('project-detail:toast.photosUploaded'));
        } catch (err) {
          showToast(t('project-detail:toast.uploadFailed'), true);
        }
      };
      input.click();
    });
  }

  document.querySelectorAll('.photo-card').forEach(function(card) {
    card.addEventListener('click', function() {
      var photoId = parseInt(card.dataset.photoId);
      openPhotoViewer(proj, photoId);
    });
  });

  document.querySelectorAll('.btn-delete-photo').forEach(function(btn) {
    btn.addEventListener('click', async function(e) {
      e.stopPropagation();
      var photoId = parseInt(btn.dataset.photoId);
      const { openModal } = await import('./modal.js');
      const body = `
        <p>${escapeHTML(t('project-detail:modal.deletePhoto.body'))}</p>
        <div class="form-row">
          <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
          <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('project-detail:action.delete'))}</button>
        </div>
      `;
      openModal(t('project-detail:modal.deletePhoto.title'), body, async () => {
        try {
          await api.deletePhoto(proj.id, photoId);
          await refreshDetail();
          showToast(t('project-detail:toast.photoDeleted'));
        } catch (err) {
          showToast(getErrorMessage(err, t, t('common:actions.error')), true);
        }
        return true;
      });
    });
  });

  // ===== ФАЙЛЫ =====
  const btnUploadFiles = document.getElementById('btnUploadFiles');
  if (btnUploadFiles) {
    btnUploadFiles.addEventListener('click', function() {
      var input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.onchange = async function() {
        if (!input.files.length) return;
        try {
          await api.uploadFiles(proj.id, Array.from(input.files));
          await refreshDetail();
          showToast(t('project-detail:toast.filesUploaded'));
        } catch (err) {
          showToast(t('project-detail:toast.uploadFailed'), true);
        }
      };
      input.click();
    });
  }

  bindFilesTab(proj);
  bindAttachmentChips();
  bindNotesView();
  bindChecklistView();
  if (store.currentDetailTab === 'scripts') bindScriptsTab(proj, { refresh: refreshDetail });
  if (store.currentDetailTab === 'git') bindGitTab(proj, { refresh: refreshDetail });
  if (store.currentDetailTab === 'mindmap') {
    ensureMindmapFitEvents();
    fitMindmapSection();
    scheduleFitMindmapSection();
    var mmMod = window._mindmapModule;
    if (mmMod && typeof mmMod.mountMindMap === 'function') {
      mmMod.mountMindMap('mindmapContainer', proj);
    }
  }

  // ===== ЗАМЕТКИ: сворачивание =====
  document.querySelectorAll('.note-expand').forEach(btn => {
    btn.addEventListener('click', () => {
      const body = btn.closest('.note-card')?.querySelector('.note-body');
      if (!body) return;
      const collapsed = body.classList.toggle('collapsed');
      btn.innerHTML = svgIcon(collapsed ? 'chevron-down' : 'chevron-up', 'sm') +
        ' ' + escapeHTML(t(collapsed ? 'project-detail:notes.expand' : 'project-detail:notes.collapse'));
    });
  });

  // Ссылки в тексте заметок открываем через выбранный в настройках браузер.
  const notesListEl = document.getElementById('notesList');
  if (notesListEl) {
    notesListEl.addEventListener('contextmenu', function(e) {
      const card = e.target.closest('.note-card');
      if (!card) return;
      const note = (currentProjectData?.notes || []).find(n => String(n.id) === String(card.dataset.noteId));
      if (!note) return;
      openNoteContextMenu(e, proj, note, card);
    });

    notesListEl.addEventListener('click', function(e) {
      const link = e.target.closest('.note-body a[href]');
      if (!link) return;
      const href = link.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(href)) return;
      e.preventDefault();
      e.stopPropagation();
      openExternalLink(href).catch(function() {
        showToast(t('project-detail:toast.linkFailed'), true);
      });
    });
  }

  if (store.currentDetailTab === 'activity') {
    initActivityTab(proj);
  }

  revealPendingRefTarget(proj);
}

const REF_TABS = {
  note: 'notes',
  checklist: 'checklist',
  milestone: 'milestones',
  version: 'versions',
  file: 'files',
  fsfile: 'files'
};

export async function navigateToRef(type, id) {
  if (id == null) return;
  const kind = type === 'task' ? 'checklist' : type;
  const tab = REF_TABS[kind];
  if (!tab) return;

  const seq = ++refRevealSeq;
  // Сбрасываем фильтры вкладки, иначе целевая запись может быть скрыта поиском/папкой.
  if (kind === 'note') {
    notesView.search = '';
    notesView.tags = [];
  } else if (kind === 'checklist') {
    checklistView.search = '';
    checklistView.category = 'all';
    checklistView.hideDone = false;
  } else if (kind === 'fsfile') {
    store.pendingFilePreview = String(id);
  }

  pendingRefTarget = { type: kind, id: String(id), seq: seq };
  store.currentDetailTab = tab;
  const { render } = await import('../app.js');
  await render();
}

function revealPendingRefTarget(proj) {
  const target = pendingRefTarget;
  if (!target) return;
  pendingRefTarget = null;
  setTimeout(() => {
    if (!target || target.seq !== refRevealSeq) return;
    if (store.currentView !== 'detail' || store.currentDetailTab !== REF_TABS[target.type] ||
        String(store.currentProjectId) !== String(proj.id)) return;
    revealRefTarget(proj, target);
  }, 40);
}

function findRefElement(selector, datasetKey, value) {
  const els = document.querySelectorAll(selector);
  for (let i = 0; i < els.length; i++) {
    if (String(els[i].dataset[datasetKey]) === String(value)) return els[i];
  }
  return null;
}

function waitForRefElement(finder, timeout, interval) {
  return new Promise(resolve => {
    const start = Date.now();
    function tick() {
      let found = null;
      try { found = finder(); } catch (e) {}
      if (found) { resolve(found); return; }
      if (Date.now() - start >= timeout) { resolve(null); return; }
      setTimeout(tick, interval || 80);
    }
    tick();
  });
}

function focusRefTarget(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  flashRefTarget(el);
}

async function revealFsFileTarget(proj, target) {
  const row = await waitForRefElement(() => {
    if (target.seq !== refRevealSeq) return null;
    return findRefElement('#fileTree .tree-row[data-type="file"]', 'path', target.id);
  }, 4500, 80);

  if (target.seq !== refRevealSeq) return;
  if (store.currentView !== 'detail' || store.currentDetailTab !== 'files' ||
      String(store.currentProjectId) !== String(proj.id)) return;
  if (!row) {
    showToast(t('project-detail:ref.fileNotFound'), true);
    return;
  }
  focusRefTarget(row);
  const preview = document.getElementById('filePreview');
  if (preview) flashRefTarget(preview);
}

function revealRefTarget(proj, target) {
  const id = target.id;
  if (target.type === 'note') {
    const card = findRefElement('.note-card', 'noteId', id);
    if (!card) { showToast(t('project-detail:ref.noteNotFound'), true); return; }
    const expand = card.querySelector('.note-expand');
    if (expand && card.querySelector('.note-body.collapsed')) expand.click();
    focusRefTarget(card);
    return;
  }

  if (target.type === 'checklist') {
    const item = findRefElement('.checklist-item', 'itemId', id);
    if (!item) { showToast(t('project-detail:ref.taskNotFound'), true); return; }
    const group = item.closest('.checklist-category');
    if (group) {
      group.classList.remove('collapsed');
      const key = group.dataset.categoryKey;
      if (key) checklistView.collapsed[key] = false;
      saveChecklistCollapsed(checklistViewProjectId);
    }
    const itemGroup = item.closest('.checklist-group');
    if (itemGroup && itemGroup.classList.contains('subtasks-collapsed')) {
      const toggle = item.querySelector('.subtask-toggle');
      if (toggle) toggle.click();
    }
    focusRefTarget(item);
    return;
  }

  if (target.type === 'milestone') {
    const card = findRefElement('.version-card', 'milestoneId', id);
    if (!card) { showToast(t('project-detail:ref.milestoneNotFound'), true); return; }
    focusRefTarget(card);
    return;
  }

  if (target.type === 'version') {
    const card = findRefElement('.version-card', 'versionId', id);
    if (!card) { showToast(t('project-detail:ref.versionNotFound'), true); return; }
    focusRefTarget(card);
    return;
  }

  if (target.type === 'file') {
    const row = findRefElement('.uploaded-file-row', 'fileId', id);
    if (!row) { showToast(t('project-detail:ref.fileNotFound'), true); return; }
    focusRefTarget(row);
    return;
  }

  if (target.type === 'fsfile') {
    revealFsFileTarget(proj, target);
  }
}

function flashRefTarget(el) {
  if (!el) return;
  // Перезапускаем анимацию, даже если цель уже была подсвечена.
  document.querySelectorAll('.ref-flash').forEach(other => {
    if (other !== el) {
      other.classList.remove('ref-flash');
      if (other._refFlashTimer) { clearTimeout(other._refFlashTimer); other._refFlashTimer = null; }
    }
  });
  el.classList.remove('ref-flash');
  void el.offsetWidth;
  el.classList.add('ref-flash');
  if (el._refFlashTimer) clearTimeout(el._refFlashTimer);
  el._refFlashTimer = setTimeout(() => {
    el._refFlashTimer = null;
    el.classList.remove('ref-flash');
  }, 2400);
}

function openPhotoViewer(proj, photoId) {
  var photos = proj.photos || [];
  var index = -1;
  for (var i = 0; i < photos.length; i++) {
    if (photos[i].id === photoId) { index = i; break; }
  }
  if (index < 0) return;

  var viewer = document.createElement('div');
  viewer.className = 'photo-viewer';
  viewer.innerHTML = '<img src="/uploads/photos/' + photos[index].filename + '" alt="">' +
    '<div class="photo-viewer-controls">' +
      '<button class="btn btn-sm btn-secondary" id="photoPrev">' + escapeHTML(t('project-detail:photoViewer.prev')) + '</button>' +
      '<span style="color:#fff;font-size:13px">' + format.formatNumber(index + 1) + ' / ' + format.formatNumber(photos.length) + '</span>' +
      '<button class="btn btn-sm btn-secondary" id="photoNext">' + escapeHTML(t('project-detail:photoViewer.next')) + '</button>' +
      '<button class="btn btn-sm btn-danger" id="photoDelete">' + svgIcon('trash', 'sm') + '</button>' +
      '<button class="btn btn-sm btn-secondary" id="photoClose">' + escapeHTML(t('common:actions.close')) + '</button>' +
    '</div>';
  document.body.appendChild(viewer);

  var close = function() { viewer.remove(); };
  viewer.querySelector('#photoClose').addEventListener('click', close);
  viewer.addEventListener('click', function(e) { if (e.target === viewer) close(); });

  viewer.querySelector('#photoPrev').addEventListener('click', function(e) {
    e.stopPropagation();
    close();
    if (index > 0) openPhotoViewer(proj, photos[index - 1].id);
  });

  viewer.querySelector('#photoNext').addEventListener('click', function(e) {
    e.stopPropagation();
    close();
    if (index < photos.length - 1) openPhotoViewer(proj, photos[index + 1].id);
  });

  viewer.querySelector('#photoDelete').addEventListener('click', async function(e) {
    e.stopPropagation();
    try {
      await api.deletePhoto(proj.id, photoId);
      close();
      refreshDetail();
      showToast(t('project-detail:toast.photoDeleted'));
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
    }
  });

  document.addEventListener('keydown', function escH(e) {
    if (e.key === 'Escape') {
      close();
      document.removeEventListener('keydown', escH);
    }
  });
}

async function refreshDetail() {
  try {
    // Сначала дожидаемся сохранения Mind Map, иначе прочитаем из БД старые координаты
    const mm = window._mindmapModule;
    if (mm && typeof mm.flushMindMapSaves === 'function') {
      await mm.flushMindMapSaves();
    }
    const data = await api.getProject(store.currentProjectId);
    currentProjectData = data.project;
    syncProjectIntoStore(currentProjectData);
    const { render } = await import('../app.js');
    await render();
  } catch (err) { console.error(err); }
}

// Обновляем запись проекта в списке, чтобы карточки не показывали устаревшие данные
// (например, только что добавленный тег) после редактирования со страницы проекта.
function syncProjectIntoStore(proj) {
  if (!proj || !proj.id) return;
  const lists = [store.projects, store.trashProjects];
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    if (!Array.isArray(list)) continue;
    const idx = list.findIndex(p => p.id === proj.id);
    if (idx !== -1) list[idx] = Object.assign({}, list[idx], proj);
  }
}

function renderNotesTab(proj) {
  const notes = proj.notes || [];

  // Собираем все теги для фильтра
  const tagMap = {};
  notes.forEach(n => (n.tags || []).forEach(t => { tagMap[t.toLowerCase()] = tagMap[t.toLowerCase()] || t; }));
  const allTags = format.sort(Object.keys(tagMap).map(k => tagMap[k]));

  const sortOptions = [
    { v: 'new', l: t('project-detail:notes.sort.new') },
    { v: 'old', l: t('project-detail:notes.sort.old') },
    { v: 'title', l: t('project-detail:notes.sort.title') }
  ];

  const tagFilterHTML = allTags.length ? `
    <div class="notes-tags-filter" id="notesTagFilter">
      ${allTags.map(t => `<button class="tag-chip tag-chip-filter ${notesView.tags.includes(t.toLowerCase()) ? 'active' : ''}" data-tag="${escapeHTML(t.toLowerCase())}" style="--tag-color:${tagColor(t)}">${escapeHTML(t)}</button>`).join('')}
    </div>` : '';

  let notesHTML = '';
  if (notes.length) {
    notesHTML = notes.map(n => renderNoteCard(n, proj)).join('');
  } else {
    notesHTML = '<p class="notes-empty">' + escapeHTML(t('project-detail:notes.empty')) + '</p>';
  }

  const toolbarHTML = notes.length ? `
    <div class="notes-toolbar">
      <div class="notes-search-wrap">
        ${svgIcon('search', 'sm')}
        <input class="form-input notes-search" id="notesSearch" placeholder="${escapeHTML(t('project-detail:notes.searchPlaceholder'))}" value="${escapeHTML(notesView.search)}">
        <kbd>Ctrl K</kbd>
      </div>
      <select class="form-select notes-sort" id="notesSort">
        ${sortOptions.map(o => `<option value="${o.v}" ${notesView.sort === o.v ? 'selected' : ''}>${escapeHTML(o.l)}</option>`).join('')}
      </select>
    </div>
    ${tagFilterHTML}
  ` : '';

  return `
    <div class="notes-section">
      <div class="section-header">
        <span class="section-title">${svgIcon('note')} ${escapeHTML(t('project-detail:notes.title'))} ${notes.length ? `<span class="section-count">${format.formatNumber(notes.length)}</span>` : ''}</span>
        <button class="btn btn-sm btn-primary" id="btnAddNote">${svgIcon('plus', 'sm')} ${escapeHTML(t('project-detail:action.add'))}</button>
      </div>
      ${toolbarHTML}
      <div class="notes-list" id="notesList">
        ${notesHTML}
        ${notes.length ? `<p class="notes-empty notes-no-results" id="notesNoResults" style="display:none">${escapeHTML(t('project-detail:notes.noResults'))}</p>` : ''}
      </div>
    </div>
  `;
}

function renderNoteCard(n, proj) {
  const text = n.text || '';
  const collapsed = text.length > 320;
  const updated = n.updated_at && n.updated_at !== n.created_at;
  const timeLabel = updated
    ? t('project-detail:notes.updated', { date: formatDate(n.updated_at) })
    : formatDate(n.created_at);
  const timeTitle = t('project-detail:notes.createdTitle', { date: formatDate(n.created_at) }) +
    (updated ? '\n' + t('project-detail:notes.updatedTitle', { date: formatDate(n.updated_at) }) : '');

  const tagsHTML = (n.tags && n.tags.length) ? `
    <div class="note-tags">
      ${n.tags.map(t => `<span class="tag-chip" style="--tag-color:${tagColor(t)}">${escapeHTML(t)}</span>`).join('')}
    </div>` : '';

  const linksHTML = refsChipsHTML(n, proj, { showNotes: false });

  return `
    <div class="note-card ${n.pinned ? 'pinned' : ''}"
         data-note-id="${n.id}"
         data-title="${escapeHTML((n.title || '').toLowerCase())}"
         data-tags="${(n.tags || []).map(t => t.toLowerCase()).join('|')}"
         data-created="${n.created_at || ''}"
         data-updated="${n.updated_at || ''}"
         data-pinned="${n.pinned ? 1 : 0}">
      <div class="note-top">
        <span class="note-title">${svgIcon('note', 'sm')} ${escapeHTML(n.title || t('project-detail:notes.untitled'))}</span>
        ${n.pinned ? `<span class="note-pinned-mark" title="${escapeHTML(t('project-detail:notes.pinnedTitle'))}">${svgIcon('pin', 'sm')}</span>` : ''}
        <span class="note-time" title="${escapeHTML(timeTitle)}">${escapeHTML(timeLabel)}</span>
      </div>
      ${tagsHTML}
      <div class="note-body ${collapsed ? 'collapsed' : ''}">${renderMarkdown(text)}</div>
      ${collapsed ? `<button class="note-expand" data-note-id="${n.id}">${svgIcon('chevron-down', 'sm')} ${escapeHTML(t('project-detail:notes.expand'))}</button>` : ''}
      ${renderAttachmentChips(n.attachments, proj)}
      ${linksHTML}
    </div>
  `;
}

// Применяет поиск/сортировку/фильтр тегов к текущему DOM списка заметок
function applyNotesView() {
  const list = document.getElementById('notesList');
  if (!list) return;
  clearSearchHighlights(list);
  const cards = Array.from(list.querySelectorAll('.note-card'));
  const q = notesView.search.trim().toLowerCase();
  const activeTags = notesView.tags;

  let visible = 0;
  cards.forEach(card => {
    const title = card.dataset.title || '';
    const bodyText = (card.querySelector('.note-body')?.textContent || '').toLowerCase();
    const tags = (card.dataset.tags || '');
    const matchSearch = !q || title.includes(q) || bodyText.includes(q);
    const matchTags = activeTags.every(t => tags.split('|').includes(t));
    if (matchSearch && matchTags) { card.style.display = ''; visible++; }
    else { card.style.display = 'none'; }
  });

  // Сортировка
  const sorted = cards.slice().sort((a, b) => {
    const pa = parseInt(a.dataset.pinned, 10), pb = parseInt(b.dataset.pinned, 10);
    if (pa !== pb) return pb - pa;
    if (notesView.sort === 'title') {
      return format.compare(a.dataset.title || '', b.dataset.title || '');
    }
    const ca = a.dataset.created || '', cb = b.dataset.created || '';
    return notesView.sort === 'old' ? ca.localeCompare(cb) : cb.localeCompare(ca);
  });
  sorted.forEach(card => list.appendChild(card));

  // Подсвечиваем совпадения в заголовке и тексте видимых заметок
  if (q) {
    sorted.forEach(card => {
      if (card.style.display === 'none') return;
      highlightSearchInElement(card.querySelector('.note-title'), q);
      highlightSearchInElement(card.querySelector('.note-body'), q);
    });
  }

  const noRes = document.getElementById('notesNoResults');
  if (noRes) noRes.style.display = (!cards.length || visible) ? 'none' : '';
}

function bindNotesView() {
  const search = document.getElementById('notesSearch');
  if (search) {
    search.addEventListener('input', () => { notesView.search = search.value; applyNotesView(); });
  }
  const sort = document.getElementById('notesSort');
  if (sort) {
    sort.addEventListener('change', () => { notesView.sort = sort.value; applyNotesView(); });
  }
  const tagFilter = document.getElementById('notesTagFilter');
  if (tagFilter) {
    tagFilter.addEventListener('click', (e) => {
      const chip = e.target.closest('.tag-chip-filter');
      if (!chip) return;
      const tag = chip.dataset.tag;
      const idx = notesView.tags.indexOf(tag);
      if (idx === -1) notesView.tags.push(tag); else notesView.tags.splice(idx, 1);
      chip.classList.toggle('active');
      applyNotesView();
    });
  }
  applyNotesView();
}

function renderChecklistTab(proj) {
  const items = proj.checklist || [];
  const categories = proj.checklistCategories || [];
  const doneCount = items.filter(i => i.done).length;

  const validFilters = ['all', 'uncat'].concat(categories.map(c => String(c.id)));
  if (!validFilters.includes(checklistView.category)) checklistView.category = 'all';

  const categoryOptions = [
    `<option value="all" ${checklistView.category === 'all' ? 'selected' : ''}>${escapeHTML(t('project-detail:checklist.allFolders'))}</option>`,
    ...categories.map(c => `<option value="${c.id}" ${checklistView.category === String(c.id) ? 'selected' : ''}>${escapeHTML(c.name)}</option>`),
    `<option value="uncat" ${checklistView.category === 'uncat' ? 'selected' : ''}>${escapeHTML(t('project-detail:checklist.uncategorized'))}</option>`
  ].join('');

  const categoryIds = new Set(categories.map(c => String(c.id)));
  let groupsHTML = '';
  categories.forEach(cat => {
    groupsHTML += renderChecklistCategory(cat, items.filter(i => String(i.category_id || '') === String(cat.id)), proj);
  });
  groupsHTML += renderChecklistCategory(null, items.filter(i => !i.category_id || !categoryIds.has(String(i.category_id))), proj);

  const toolbarHTML = items.length || categories.length ? `
    <div class="checklist-toolbar">
      <div class="notes-search-wrap checklist-search-wrap">
        ${svgIcon('search', 'sm')}
        <input class="form-input notes-search" id="checklistSearch" placeholder="${escapeHTML(t('project-detail:checklist.searchPlaceholder'))}" value="${escapeHTML(checklistView.search)}">
        <kbd>Ctrl K</kbd>
      </div>
      <select class="form-select notes-sort" id="checklistCategoryFilter">${categoryOptions}</select>
      <label class="checklist-hide-done" title="${escapeHTML(t('project-detail:checklist.hideDoneTitle'))}">
        <input type="checkbox" id="checklistHideDone" ${checklistView.hideDone ? 'checked' : ''}>
        <span>${escapeHTML(t('project-detail:checklist.hideDone'))}</span>
      </label>
    </div>
  ` : '';

  return `
    <div class="notes-section">
      <div class="section-header">
        <span class="section-title">${svgIcon('check')} ${escapeHTML(t('project-detail:checklist.title'))} <span class="checklist-total-count">${items.length ? `(${format.formatNumber(doneCount)}/${format.formatNumber(items.length)})` : ''}</span></span>
        <div class="checklist-header-actions">
          <button class="btn btn-sm btn-secondary" id="btnAddChecklistCategory">${svgIcon('folder', 'sm')} ${escapeHTML(t('project-detail:checklist.folder'))}</button>
          <button class="btn btn-sm btn-primary" id="btnAddChecklist">${svgIcon('plus', 'sm')} ${escapeHTML(t('project-detail:action.add'))}</button>
        </div>
      </div>
      ${toolbarHTML}
      <div class="checklist-categories" id="checklistCategories" data-total="${items.length}">
        ${groupsHTML}
        <p class="notes-empty checklist-no-results" id="checklistNoResults" style="display:none">${escapeHTML(t('project-detail:checklist.noResults'))}</p>
        ${!items.length && !categories.length ? `<div class="checklist-empty-state">
          <p>${escapeHTML(t('project-detail:checklist.empty'))}</p>
        </div>` : ''}
      </div>
    </div>
  `;
}

function renderChecklistCategory(cat, items, proj) {
  const key = cat ? String(cat.id) : 'uncat';
  const collapsed = !!checklistView.collapsed[key];
  const done = items.filter(i => i.done).length;
  const pct = items.length ? Math.round(done / items.length * 100) : 0;
  const color = cat ? (cat.color || 'var(--accent)') : 'var(--text-tertiary)';
  const name = cat ? cat.name : t('project-detail:checklist.uncategorized');

  const itemsHTML = items.length
    ? `<div class="checklist-items${items.length > 1 ? ' is-grouped' : ''}">${items.map((item, idx) => renderChecklistItem(item, proj, idx === 0)).join('')}</div>`
    : '<p class="checklist-category-empty">' + escapeHTML(t('project-detail:checklist.emptyCategory')) + '</p>';

  return `
    <div class="checklist-category ${collapsed ? 'collapsed' : ''}" data-category-key="${key}" style="--category-color:${color}">
      <div class="checklist-category-head" title="${escapeHTML(t(cat ? 'project-detail:checklist.categoryMenuHint' : 'project-detail:checklist.categoryAddHint'))}">
        <button class="checklist-category-toggle" type="button" aria-label="${escapeHTML(t('project-detail:checklist.collapseFolder'))}">
          ${svgIcon('chevron-down', 'sm')}
        </button>
        <span class="checklist-category-dot"></span>
        <span class="checklist-category-name">${escapeHTML(name)}</span>
        <span class="checklist-category-progress"><span style="width:${pct}%"></span></span>
        <span class="checklist-category-count">${format.formatNumber(done)}/${format.formatNumber(items.length)}</span>
        ${cat ? `<button class="delete-checklist-btn checklist-category-add btn-add-checklist-in-cat" data-cat-id="${cat.id}" title="${escapeHTML(t('project-detail:checklist.addToFolder'))}" aria-label="${escapeHTML(t('project-detail:checklist.addToFolder'))}">${svgIcon('plus', 'sm')}</button>` : ''}
      </div>
      <div class="checklist-category-body">
        ${itemsHTML}
      </div>
    </div>
  `;
}

function renderChecklistItem(item, proj, isFirstVisible) {
  const subs = item.subtasks || [];
  const subDone = subs.filter(s => s.done).length;
  const categoryKey = item.category_id ? String(item.category_id) : 'uncat';
  const searchText = [item.text].concat(subs.map(s => s.text)).join(' ').toLowerCase();
  const subtasksCollapsed = subs.length > 0 && isSubtasksCollapsed(item.id);
  const subsHTML = subs.map(s => `
    <div class="subtask-item ${s.done ? 'checked' : ''}" data-sub-id="${s.id}" data-item-id="${item.id}">
      <input type="checkbox" ${s.done ? 'checked' : ''} tabindex="-1">
      <span class="subtask-text">${escapeHTML(s.text)}</span>
      <button class="subtask-btn btn-subtask-menu" data-sub-id="${s.id}" data-item-id="${item.id}" title="${escapeHTML(t('project-detail:checklist.subtaskActions'))}" aria-label="${escapeHTML(t('project-detail:checklist.subtaskActions'))}">${svgIcon('ellipsis', 'sm')}</button>
    </div>
  `).join('');

  return `
    <div class="checklist-group${isFirstVisible ? ' is-first-visible' : ''}${subtasksCollapsed ? ' subtasks-collapsed' : ''}" data-category="${categoryKey}" data-item-id="${item.id}">
      <div class="checklist-item checklist-item-clickable ${item.done ? 'checked' : ''}"
           data-item-id="${item.id}" data-category="${categoryKey}" data-done="${item.done ? 1 : 0}" data-search="${escapeHTML(searchText)}">
        <input type="checkbox" ${item.done ? 'checked' : ''} tabindex="-1">
        <span class="checklist-item-text">${escapeHTML(item.text)}</span>
        <span class="checklist-item-meta">
          ${item.priority ? `<span class="priority-badge priority-${item.priority}">${item.priority.toUpperCase()}</span>` : ''}
          ${subs.length ? `<button type="button" class="subtask-toggle ${subtasksCollapsed ? 'collapsed' : ''}"
            data-item-id="${item.id}" aria-expanded="${subtasksCollapsed ? 'false' : 'true'}"
            title="${escapeHTML(t(subtasksCollapsed ? 'project-detail:checklist.subtasksShow' : 'project-detail:checklist.subtasksHide'))}">${svgIcon('chevron-down', 'sm')}<span class="subtask-count">${format.formatNumber(subDone)}/${format.formatNumber(subs.length)}</span></button>` : ''}
        </span>
        <button class="delete-checklist-btn btn-task-menu" data-item-id="${item.id}" title="${escapeHTML(t('project-detail:checklist.taskActions'))}" aria-label="${escapeHTML(t('project-detail:checklist.taskActions'))}">${svgIcon('ellipsis', 'sm')}</button>
      </div>
      ${renderAttachmentChips(item.attachments, proj)}
      ${subs.length ? `<div class="subtasks">${subsHTML}</div>` : ''}
    </div>
  `;
}

function setChecklistItemState(el, done) {
  el.classList.toggle('checked', !!done);
  el.dataset.done = done ? '1' : '0';
  const checkbox = el.querySelector('input[type="checkbox"]');
  if (checkbox) checkbox.checked = !!done;
}

function setSubtaskState(el, done) {
  el.classList.toggle('checked', !!done);
  const checkbox = el.querySelector('input[type="checkbox"]');
  if (checkbox) checkbox.checked = !!done;
}

function updateChecklistStats() {
  const container = document.getElementById('checklistCategories');
  const proj = currentProjectData;
  if (!container || !proj) return;

  const items = proj.checklist || [];
  const doneCount = items.filter(i => i.done).length;
  const section = container.closest('.notes-section');
  const totalCount = section ? section.querySelector('.checklist-total-count') : null;
  if (totalCount) totalCount.textContent = items.length ? `(${doneCount}/${items.length})` : '';

  // Держим статистику карточки проекта в списке в актуальном состоянии,
  // чтобы после возврата не показывался старый прогресс.
  const stored = (store.projects || []).find(p => p.id === proj.id);
  if (stored) {
    stored.stats = stored.stats || {};
    stored.stats.checklistDone = doneCount;
    stored.stats.checklistTotal = items.length;
  }

  container.querySelectorAll('.checklist-category').forEach(group => {
    let total = 0;
    let done = 0;
    group.querySelectorAll('.checklist-item').forEach(el => {
      total++;
      if (el.dataset.done === '1') done++;
    });
    const count = group.querySelector('.checklist-category-count');
    if (count) count.textContent = done + '/' + total;
    const bar = group.querySelector('.checklist-category-progress > span');
    if (bar) bar.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  });
}

function updateSubtaskCount(scope) {
  const group = scope.closest('.checklist-group');
  if (!group) return;
  const countEl = group.querySelector('.checklist-item .subtask-count');
  if (!countEl) return;
  const total = group.querySelectorAll('.subtask-item').length;
  const done = group.querySelectorAll('.subtask-item.checked').length;
  countEl.textContent = done + '/' + total;
}

function applyChecklistView() {
  const container = document.getElementById('checklistCategories');
  if (!container) return;
  clearSearchHighlights(container);
  const query = checklistView.search.trim().toLowerCase();
  const filter = checklistView.category;
  const total = parseInt(container.dataset.total || '0', 10);
  let visible = 0;
  let shownGroups = 0;

  container.querySelectorAll('.checklist-category').forEach(group => {
    const key = group.dataset.categoryKey;
    const matchCategory = filter === 'all' || filter === key;
    let groupVisible = 0;
    let firstVisible = true;

    group.querySelectorAll('.checklist-group').forEach(itemGroup => {
      const item = itemGroup.querySelector('.checklist-item');
      if (!item) return;
      const searchText = item.dataset.search || '';
      const isDone = item.dataset.done === '1';
      const show = matchCategory
        && (!query || searchText.includes(query))
        && (!checklistView.hideDone || !isDone);
      const titleText = item.querySelector('.checklist-item-text');
      const titleMatches = !!query && !!titleText && titleText.textContent.toLowerCase().includes(query);
      itemGroup.style.display = show ? '' : 'none';
      itemGroup.classList.toggle('is-first-visible', show && firstVisible);
      // Во время поиска раскрываем подзадачи, если совпадение есть только
      // внутри них, иначе найденный текст останется невидимым.
      itemGroup.classList.toggle('subtasks-search-open', !!query && show && !titleMatches);
      if (show) {
        firstVisible = false;
        groupVisible++;
        if (query) {
          highlightSearchInElement(itemGroup.querySelector('.checklist-item-text'), query);
          itemGroup.querySelectorAll('.subtask-text').forEach(el => highlightSearchInElement(el, query));
        }
      }
    });

    const showEmptyCategory = matchCategory && !query && !checklistView.hideDone && key !== 'uncat';
    const showGroup = matchCategory && (groupVisible || showEmptyCategory);
    group.style.display = showGroup ? '' : 'none';
    if (showGroup) shownGroups++;
    visible += groupVisible;
  });

  const noResults = document.getElementById('checklistNoResults');
  if (noResults) noResults.style.display = (visible || shownGroups || !total) ? 'none' : '';
}

function bindChecklistView() {
  const search = document.getElementById('checklistSearch');
  if (search) {
    search.addEventListener('input', () => {
      checklistView.search = search.value;
      applyChecklistView();
    });
  }

  const filter = document.getElementById('checklistCategoryFilter');
  if (filter) {
    filter.addEventListener('change', () => {
      checklistView.category = filter.value;
      applyChecklistView();
    });
  }

  const hideDone = document.getElementById('checklistHideDone');
  if (hideDone) {
    hideDone.addEventListener('change', () => {
      checklistView.hideDone = hideDone.checked;
      applyChecklistView();
    });
  }

  document.querySelectorAll('.btn-add-checklist-in-cat').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const project = currentProjectData;
      if (!project) return;
      const { openAddChecklistModal } = await import('./modal-forms.js');
      openAddChecklistModal(project.id, refreshDetail, null, btn.dataset.catId);
    });
  });

  document.querySelectorAll('.checklist-category-head').forEach(head => {
    head.addEventListener('click', async (e) => {
      const group = head.closest('.checklist-category');
      if (!group) return;
      const key = group.dataset.categoryKey;
      checklistView.collapsed[key] = !checklistView.collapsed[key];
      group.classList.toggle('collapsed', checklistView.collapsed[key]);
      saveChecklistCollapsed(checklistViewProjectId);
    });
  });

  document.querySelectorAll('.subtask-toggle').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const itemId = parseInt(btn.dataset.itemId);
      if (!itemId) return;
      const group = btn.closest('.checklist-group');
      if (!group) return;
      const key = subtaskCollapseKey(itemId);
      const collapsed = !checklistView.collapsed[key];
      checklistView.collapsed[key] = collapsed;
      group.classList.toggle('subtasks-collapsed', collapsed);
      group.classList.remove('subtasks-search-open');
      btn.classList.toggle('collapsed', collapsed);
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      btn.title = t(collapsed ? 'project-detail:checklist.subtasksShow' : 'project-detail:checklist.subtasksHide');
      saveChecklistCollapsed(checklistViewProjectId);
    });
  });

  applyChecklistView();
}

function openSubtaskModalForItem(proj, itemId) {
  import('./modal-forms.js').then(({ openAddSubtaskModal }) => {
    openAddSubtaskModal(proj.id, itemId, async () => {
      // После добавления показываем новую подзадачу, даже если задача была свёрнута.
      checklistView.collapsed[subtaskCollapseKey(itemId)] = false;
      saveChecklistCollapsed(checklistViewProjectId);
      await refreshDetail();
    });
  }).catch((err) => showToast(getErrorMessage(err, t, t('common:actions.error')), true));
}

function showContextMenuWithHighlight(e, menuItems, targetEl) {
  import('./context-menu.js').then(({ showMenu }) => {
    showMenu(e, menuItems, {
      onClose: () => { if (targetEl) targetEl.classList.remove('is-context-target'); }
    });
    document.querySelectorAll('.is-context-target').forEach(node => node.classList.remove('is-context-target'));
    if (targetEl) targetEl.classList.add('is-context-target');
  }).catch((err) => showToast(getErrorMessage(err, t, t('common:actions.error')), true));
}

function openTaskContextMenu(e, proj, item) {
  const subs = item.subtasks || [];
  const categories = proj.checklistCategories || [];
  const targetEl = e.target.closest('.checklist-item');

  const menuItems = [
    { label: t('project-detail:menu.addSubtask'), icon: 'plus', action: () => openSubtaskModalForItem(proj, item.id) },
    { label: t('common:actions.edit'), icon: 'edit', action: () => editChecklistItem(proj, item) },
    { separator: true },
    { label: t('project-detail:menu.copyText'), icon: 'copy', action: () => copyTaskToClipboard(item, false) }
  ];

  if (subs.length) {
    menuItems.push({ label: t('project-detail:menu.copyWithSubtasks'), icon: 'copy', action: () => copyTaskToClipboard(item, true) });
  }

  menuItems.push(
    { label: t('project-detail:menu.duplicateTask'), icon: 'duplicate', action: () => duplicateChecklistItem(proj, item) }
  );

  if (categories.length) {
    menuItems.push({
      label: t('project-detail:menu.moveToFolder'),
      icon: 'folder',
      children: buildMoveToFolderItems(proj, item, categories)
    });
  }

  menuItems.push(
    { separator: true },
    { label: t('project-detail:action.delete'), icon: 'trash', danger: true, action: () => deleteChecklistItemFromMenu(proj, item) }
  );

  showContextMenuWithHighlight(e, menuItems, targetEl);
}

async function editChecklistItem(proj, item) {
  const { openAddChecklistModal } = await import('./modal-forms.js');
  openAddChecklistModal(proj.id, refreshDetail, item);
}

// ============ КОНТЕКСТНОЕ МЕНЮ ЗАМЕТОК ============

function openNoteContextMenu(e, proj, note, card) {
  const menuItems = [
    {
      label: t(note.pinned ? 'common:contextMenu.unpin' : 'common:contextMenu.pin'),
      icon: 'pin',
      action: () => toggleNotePinned(proj, note)
    },
    { label: t('common:actions.edit'), icon: 'edit', action: () => editNoteFromMenu(proj, note) },
    { label: t('project-detail:menu.copyText'), icon: 'copy', action: () => copyNoteText(note) },
    { separator: true },
    { label: t('project-detail:action.delete'), icon: 'trash', danger: true, action: () => deleteNoteFromMenu(proj, note) }
  ];

  showContextMenuWithHighlight(e, menuItems, card || e.target.closest('.note-card'));
}

async function toggleNotePinned(proj, note) {
  try {
    await api.updateNote(proj.id, note.id, { pinned: !note.pinned });
    note.pinned = !note.pinned;
    await refreshDetail();
    showToast(t(note.pinned ? 'project-detail:toast.notePinned' : 'project-detail:toast.noteUnpinned'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function editNoteFromMenu(proj, note) {
  const { openAddNoteModal } = await import('./modal-forms.js');
  openAddNoteModal(proj.id, refreshDetail, note);
}

async function copyNoteText(note) {
  try {
    await navigator.clipboard.writeText(note.text || '');
    showToast(t('project-detail:toast.copiedText'));
  } catch (err) {
    showToast(t('project-detail:toast.copyFailed'), true);
  }
}

async function deleteNoteFromMenu(proj, note) {
  const noteTitle = note.title || t('project-detail:notes.untitled');
  const { openModal } = await import('./modal.js');
  const body = `
    <p>${escapeHTML(t('project-detail:modal.deleteNote.body', { name: noteTitle }))}</p>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('project-detail:action.delete'))}</button>
    </div>
  `;
  openModal(t('project-detail:modal.deleteNote.title'), body, async () => {
    try {
      await api.deleteNote(proj.id, note.id);
      await refreshDetail();
    } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
    return true;
  });
}

function openSubtaskContextMenu(e, proj, item, sub) {
  const targetEl = e.target.closest('.subtask-item');
  const menuItems = [
    {
      label: t(sub.done ? 'project-detail:menu.markUndone' : 'project-detail:menu.markDone'),
      icon: 'check',
      action: () => toggleSubtaskFromMenu(proj, item, sub)
    },
    { separator: true },
    { label: t('common:actions.edit'), icon: 'edit', action: () => editSubtask(proj, item, sub) },
    { label: t('project-detail:menu.copyText'), icon: 'copy', action: () => copyPlainText(sub.text || '') },
    { label: t('project-detail:menu.duplicateSubtask'), icon: 'duplicate', action: () => duplicateSubtask(proj, item, sub) },
    { separator: true },
    { label: t('project-detail:action.delete'), icon: 'trash', danger: true, action: () => deleteSubtaskFromMenu(proj, item, sub) }
  ];

  showContextMenuWithHighlight(e, menuItems, targetEl);
}

function openCategoryContextMenu(e, proj, headEl) {
  const group = headEl.closest('.checklist-category');
  const key = group ? group.dataset.categoryKey : '';
  const categories = proj.checklistCategories || [];
  const category = key && key !== 'uncat'
    ? categories.find(c => String(c.id) === String(key))
    : null;

  const menuItems = [
    {
      label: t('project-detail:menu.addTask'),
      icon: 'plus',
      action: async () => {
        const { openAddChecklistModal } = await import('./modal-forms.js');
        openAddChecklistModal(proj.id, refreshDetail, null, category ? category.id : null);
      }
    }
  ];

  if (category) {
    menuItems.push(
      { separator: true },
      {
        label: t('project-detail:menu.editFolder'),
        icon: 'edit',
        action: async () => {
          const { openChecklistCategoryModal } = await import('./modal-forms.js');
          openChecklistCategoryModal(proj.id, refreshDetail, category);
        }
      },
      { label: t('project-detail:menu.deleteFolder'), icon: 'trash', danger: true, action: () => deleteChecklistCategory(proj, category) }
    );
  }

  showContextMenuWithHighlight(e, menuItems, group);
}

async function deleteChecklistCategory(proj, category) {
  const { openModal } = await import('./modal.js');
  const body = `
    <p>${escapeHTML(t('project-detail:modal.deleteFolder.body', { name: category.name }))}</p>
    <p style="font-size:12.5px;color:var(--text-secondary)">${escapeHTML(t('project-detail:modal.deleteFolder.warning'))}</p>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('project-detail:action.delete'))}</button>
    </div>
  `;
  openModal(t('project-detail:modal.deleteFolder.title'), body, async () => {
    try {
      await api.deleteChecklistCategory(proj.id, category.id);
      showToast(t('project-detail:toast.folderDeleted'));
      await refreshDetail();
    } catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
    return true;
  });
}

async function editSubtask(proj, item, sub) {
  const { openAddSubtaskModal } = await import('./modal-forms.js');
  openAddSubtaskModal(proj.id, item.id, refreshDetail, sub);
}

async function duplicateSubtask(proj, item, sub) {
  try {
    const added = await api.addSubtask(proj.id, item.id, { text: (sub.text || '') + ' ' + t('project-detail:copySuffix') });
    const newSubId = added && added.subtask ? added.subtask.id : null;
    if (sub.done && newSubId) {
      await api.updateSubtask(proj.id, item.id, newSubId, { done: true });
    }
    await refreshDetail();
    showToast(t('project-detail:toast.subtaskDuplicated'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function toggleSubtaskFromMenu(proj, item, sub) {
  try {
    await api.updateSubtask(proj.id, item.id, sub.id, { done: !sub.done });
    await refreshDetail();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function deleteSubtaskFromMenu(proj, item, sub) {
  try {
    await api.deleteSubtask(proj.id, item.id, sub.id);
    await refreshDetail();
    showToast(t('project-detail:toast.subtaskDeleted'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function copyTaskToClipboard(item, includeSubtasks) {
  let text = item.text || '';
  if (includeSubtasks) {
    const subs = item.subtasks || [];
    if (subs.length) {
      text += '\n' + subs.map(s => `- [${s.done ? 'x' : ' '}] ${s.text}`).join('\n');
    }
  }
  await copyPlainText(text);
}

async function copyPlainText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      copyTextFallback(text);
    }
    showToast(t('project-detail:toast.copied'));
  } catch (err) {
    try {
      copyTextFallback(text);
      showToast(t('project-detail:toast.copied'));
    } catch (fallbackErr) {
      showToast(t('project-detail:toast.copyFailed'), true);
    }
  }
}

function copyTextFallback(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  const copied = document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('copy failed');
}

async function duplicateChecklistItem(proj, item) {
  try {
    const created = await api.addChecklistItem(proj.id, {
      text: (item.text || '') + ' ' + t('project-detail:copySuffix'),
      priority: item.priority || 'p3',
      category_id: item.category_id != null ? item.category_id : null,
      attachments: Array.isArray(item.attachments) ? item.attachments : []
    });
    const newItemId = created && created.item ? created.item.id : null;
    if (newItemId) {
      for (const sub of item.subtasks || []) {
        const added = await api.addSubtask(proj.id, newItemId, { text: sub.text });
        const newSubId = added && added.subtask ? added.subtask.id : null;
        if (sub.done && newSubId) {
          await api.updateSubtask(proj.id, newItemId, newSubId, { done: true });
        }
      }
    }
    await refreshDetail();
    showToast(t('project-detail:toast.taskDuplicated'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

function buildMoveToFolderItems(proj, item, categories) {
  const currentId = item.category_id != null ? String(item.category_id) : '';
  return [
    {
      label: t('project-detail:checklist.uncategorized'),
      icon: 'folder',
      checked: !currentId,
      action: () => moveChecklistItem(proj, item, null)
    }
  ].concat(categories.map(category => ({
    label: escapeHTML(category.name),
    icon: 'folder',
    checked: currentId === String(category.id),
    action: () => moveChecklistItem(proj, item, category.id)
  })));
}

async function moveChecklistItem(proj, item, categoryId) {
  const currentId = item.category_id != null ? String(item.category_id) : '';
  const nextId = categoryId != null ? String(categoryId) : '';
  if (currentId === nextId) return;
  try {
    await api.updateChecklistItem(proj.id, item.id, { category_id: categoryId });
    await refreshDetail();
    showToast(t('project-detail:toast.taskMoved'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function deleteChecklistItemFromMenu(proj, item) {
  try {
    await api.deleteChecklistItem(proj.id, item.id);
    await refreshDetail();
    showToast(t('project-detail:toast.taskDeleted'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

function renderMilestonesTab(proj) {
  const milestones = proj.milestones || [];
  let html = '';
  if (milestones.length) {
    html = milestones.map(m => `
      <div class="version-card" data-milestone-id="${m.id}" style="display:flex;align-items:center;gap:12px">
        <div class="version-dot" style="background:var(--purple)"></div>
        <div class="version-info" style="flex:1">
          <div class="ver-number">${svgIcon('flag', 'sm')} ${escapeHTML(m.title)}</div>
          ${m.description ? `<div class="ver-desc">${escapeHTML(m.description)}</div>` : ''}
        </div>
        ${m.created_at ? `<div class="ver-date" style="font-size:11px;color:var(--text-tertiary);white-space:nowrap">${formatDate(m.created_at)}</div>` : ''}
        <div class="version-actions">
          <button class="btn btn-xs btn-secondary btn-edit-milestone" data-id="${m.id}" title="${escapeHTML(t('common:actions.edit'))}">${svgIcon('edit', 'sm')}</button>
          <button class="btn btn-xs btn-danger btn-delete-milestone" data-id="${m.id}" title="${escapeHTML(t('project-detail:action.delete'))}">${svgIcon('trash', 'sm')}</button>
        </div>
      </div>
    `).join('');
  } else {
    html = '<p style="color:var(--text-secondary);font-size:13px">' + escapeHTML(t('project-detail:milestones.empty')) + '</p>';
  }

  return `
    <div class="notes-section">
      <div class="section-header">
        <span class="section-title">${svgIcon('flag')} ${escapeHTML(t('project-detail:milestones.title'))}</span>
        <button class="btn btn-sm btn-primary" id="btnAddMilestone">${svgIcon('plus', 'sm')} ${escapeHTML(t('project-detail:action.add'))}</button>
      </div>
      ${html}
    </div>
  `;
}

function builtinText(value, fallback) {
  if (typeof value === 'string' && value.indexOf('builtin:') === 0) {
    const key = 'builtins:' + value.slice('builtin:'.length);
    if (has(key)) return t(key);
    return fallback || '';
  }
  return value || fallback || '';
}

function renderVersionsTab(proj) {
  const versions = proj.versions || [];
  let html = '';
  if (versions.length) {
        html = versions.map(v => {
        const parts = (v.number || '0.0.0').split('.');
        const isMajor = parts[1] === '0' && parts[2] === '0';
        const isMinor = parts[2] === '0' && !isMajor;
        const dotClass = isMajor ? 'major' : isMinor ? 'minor' : 'patch';
        const refsHTML = refsChipsHTML(v, proj);
        const versionDescription = builtinText(v.description, '');
        return `
            <div class="version-card" data-version-id="${v.id}" style="display:flex;align-items:center;gap:12px">
            <div class="version-dot ${dotClass}"></div>
            <div class="version-info" style="flex:1">
                <div class="ver-number">v${v.number}</div>
                ${versionDescription ? `<div class="ver-desc">${escapeHTML(versionDescription)}</div>` : ''}
                ${refsHTML}
            </div>
            <div class="ver-date" style="font-size:11px;color:var(--text-tertiary);white-space:nowrap">${formatDate(v.date)}</div>
            <div class="version-actions">
              <button class="btn btn-xs btn-secondary btn-edit-version" data-id="${v.id}" title="${escapeHTML(t('common:actions.edit'))}">${svgIcon('edit', 'sm')}</button>
              <button class="btn btn-xs btn-danger btn-delete-version" data-id="${v.id}" title="${escapeHTML(t('project-detail:action.delete'))}">${svgIcon('trash', 'sm')}</button>
            </div>
            </div>
        `;
        }).join('');
  } else {
    html = '<p style="color:var(--text-secondary);font-size:13px">' + escapeHTML(t('project-detail:versions.empty')) + '</p>';
  }

  return `
    <div class="notes-section">
      <div class="section-header">
        <span class="section-title">${svgIcon('git-branch')} ${escapeHTML(t('project-detail:versions.title'))}</span>
        <button class="btn btn-sm btn-primary" id="btnAddVersion">${svgIcon('plus', 'sm')} ${escapeHTML(t('project-detail:versions.add'))}</button>
      </div>
      ${html}
    </div>
  `;
}

function renderPhotosTab(proj) {
  var photos = proj.photos || [];
  if (!photos.length) {
    return '<div class="notes-section">' +
      '<div class="section-header">' +
        '<span class="section-title">' + svgIcon('image') + ' ' + escapeHTML(t('project-detail:photos.title', { count: format.formatNumber(0) })) + '</span>' +
        '<button class="btn btn-sm btn-primary" id="btnUploadPhotos">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('project-detail:action.add')) + '</button>' +
      '</div>' +
      '<p style="color:var(--text-secondary);font-size:13px">' + escapeHTML(t('project-detail:photos.empty')) + '</p>' +
    '</div>';
  }

  var html = '<div class="notes-section">' +
    '<div class="section-header">' +
      '<span class="section-title">' + svgIcon('image') + ' ' + escapeHTML(t('project-detail:photos.title', { count: format.formatNumber(photos.length) })) + '</span>' +
      '<button class="btn btn-sm btn-primary" id="btnUploadPhotos">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('project-detail:action.add')) + '</button>' +
    '</div>' +
    '<div class="photo-grid">';

  var unsupported = ['gif', 'svg', 'avif', 'ico', 'tiff', 'tif'];

  for (var i = 0; i < photos.length; i++) {
    var ph = photos[i];
    var ext = (ph.filename.split('.').pop() || '').toLowerCase();
    var full = '/uploads/photos/' + ph.filename;
    var src = unsupported.includes(ext) ? full : '/uploads/photos/thumb_' + ph.filename + '.jpg';
    var fallbackAttr = src === full ? '' : ' data-full-src="' + escapeHTML(full) + '"';
    html += '<div class="photo-card" data-photo-id="' + ph.id + '">' +
      '<img src="' + escapeHTML(src) + '"' + fallbackAttr + ' alt="' + escapeHTML(ph.original_name || t('project-detail:photos.alt')) + '" loading="lazy" decoding="async">' +
      '<div class="photo-info">' +
        '<span>' + escapeHTML((ph.original_name || '').slice(0, 15)) + '</span>' +
        '<button class="btn btn-xs btn-delete-photo" data-photo-id="' + ph.id + '" style="color:var(--red)">' + svgIcon('trash', 'sm') + '</button>' +
      '</div>' +
    '</div>';
  }

  html += '</div></div>';
  return html;
}

function renderCommentsTab(proj) {
  const comments = proj.comments || [];
  let html = '';
  if (comments.length) {
    html = comments.map(c => `
    <div class="activity-item comment-item" data-comment-id="${c.id}" style="display:flex;align-items:center;gap:10px">
        <div class="activity-icon" style="background:var(--accent-light);color:var(--accent);width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0">${svgIcon('message-square', 'sm')}</div>
        <div class="activity-content" style="flex:1;font-size:13px;line-height:1.4"><strong>${escapeHTML(builtinText(c.author, t('project-detail:comments.anonymous')))}</strong><br>${escapeHTML(c.text)}</div>
        <div class="activity-time" style="margin-top:0;margin-left:auto;font-size:10px;color:var(--text-tertiary);white-space:nowrap">${formatDate(c.created_at)}</div>
        <div class="comment-actions">
          <button class="btn btn-xs btn-tertiary btn-edit-comment" data-id="${c.id}" title="${escapeHTML(t('common:actions.edit'))}">${svgIcon('edit', 'sm')}</button>
          <button class="btn btn-xs btn-danger btn-delete-comment" data-id="${c.id}" title="${escapeHTML(t('project-detail:action.delete'))}">${svgIcon('trash', 'sm')}</button>
        </div>
    </div>
    `).join('');
  } else {
    html = '<p style="color:var(--text-secondary);font-size:13px">' + escapeHTML(t('project-detail:comments.empty')) + '</p>';
  }

  return `
    <div class="notes-section">
      <div class="section-header">
        <span class="section-title">${svgIcon('message-square')} ${escapeHTML(t('project-detail:comments.title'))}</span>
        <button class="btn btn-sm btn-primary" id="btnAddComment">${svgIcon('plus', 'sm')} ${escapeHTML(t('project-detail:action.add'))}</button>
      </div>
      ${html}
    </div>
  `;
}

// Иконка, цвета и подпись для каждого типа события в журнале активности
const ACTIVITY_META = {
  created:           { icon: 'plus',           color: 'var(--accent)', light: 'var(--accent-light)' },
  edited:            { icon: 'edit',           color: 'var(--orange)', light: 'var(--orange-light)' },
  folder_set:        { icon: 'folder',         color: 'var(--accent)', light: 'var(--accent-light)' },
  note_add:          { icon: 'note',           color: 'var(--accent)', light: 'var(--accent-light)' },
  note_edit:         { icon: 'edit',           color: 'var(--accent)', light: 'var(--accent-light)' },
  note_delete:       { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  version_add:       { icon: 'git-branch',     color: 'var(--purple)', light: 'var(--purple-light)' },
  checklist_add:     { icon: 'check',          color: 'var(--green)',  light: 'var(--green-light)' },
  checklist_toggle:  { icon: 'check',          color: 'var(--green)',  light: 'var(--green-light)' },
  checklist_delete:  { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  category_add:      { icon: 'folder',         color: 'var(--green)',  light: 'var(--green-light)' },
  category_edit:     { icon: 'edit',           color: 'var(--orange)', light: 'var(--orange-light)' },
  category_delete:   { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  milestone_add:     { icon: 'flag',           color: 'var(--purple)', light: 'var(--purple-light)' },
  comment_add:       { icon: 'message-square', color: 'var(--accent)', light: 'var(--accent-light)' },
  comment_edit:      { icon: 'edit',           color: 'var(--accent)', light: 'var(--accent-light)' },
  comment_delete:    { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  photos_add:        { icon: 'image',          color: 'var(--purple)', light: 'var(--purple-light)' },
  photo_delete:      { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  files_add:         { icon: 'upload',         color: 'var(--accent)', light: 'var(--accent-light)' },
  file_delete:       { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  script_add:        { icon: 'terminal',       color: 'var(--accent)', light: 'var(--accent-light)' },
  script_edit:       { icon: 'edit',           color: 'var(--accent)', light: 'var(--accent-light)' },
  script_delete:     { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  script_run:        { icon: 'play',           color: 'var(--green)',  light: 'var(--green-light)' },
  script_stop:       { icon: 'stop',           color: 'var(--orange)', light: 'var(--orange-light)' },
  script_autostart:  { icon: 'terminal',       color: 'var(--accent)', light: 'var(--accent-light)' },
  trashed:           { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  restored:          { icon: 'undo',           color: 'var(--green)',  light: 'var(--green-light)' },
  archived:          { icon: 'archive',        color: 'var(--text-secondary)', light: 'var(--surface-3)' },
  unarchived:        { icon: 'undo',           color: 'var(--green)',  light: 'var(--green-light)' },
  deleted_permanent: { icon: 'trash',          color: 'var(--red)',    light: 'var(--red-light)' },
  import:            { icon: 'database',       color: 'var(--accent)', light: 'var(--accent-light)' }
};

// ==================== Лог активности ====================

const ACTIVITY_CATEGORIES = [
  { id: 'all' },
  { id: 'project' },
  { id: 'notes' },
  { id: 'tasks' },
  { id: 'files' },
  { id: 'scripts' },
  { id: 'comments' }
];

const ACTIVITY_CAT_TYPES = {
  project: ['created', 'edited', 'folder_set', 'version_add', 'archived', 'unarchived', 'trashed', 'restored', 'deleted_permanent', 'import'],
  notes: ['note_add', 'note_edit', 'note_delete'],
  tasks: ['checklist_add', 'checklist_toggle', 'checklist_delete', 'milestone_add', 'category_add', 'category_edit', 'category_delete'],
  files: ['files_add', 'file_delete', 'photos_add', 'photo_delete'],
  scripts: ['script_add', 'script_edit', 'script_delete', 'script_run', 'script_stop', 'script_autostart'],
  comments: ['comment_add', 'comment_edit', 'comment_delete']
};

const ACTIVITY_DANGER_TYPES = [
  'trashed', 'deleted_permanent', 'note_delete', 'file_delete',
  'photo_delete', 'script_delete', 'comment_delete', 'checklist_delete', 'category_delete'
];

const ACTIVITY_TYPE_CAT = {};
Object.keys(ACTIVITY_CAT_TYPES).forEach(function(cat) {
  ACTIVITY_CAT_TYPES[cat].forEach(function(type) { ACTIVITY_TYPE_CAT[type] = cat; });
});

// Категории для фильтров во множественном числе ('notes'), а классы
// оформления — в единственном ('evt-note'), поэтому нужен явный маппинг.
const ACTIVITY_CAT_TONE = {
  project: 'project',
  notes: 'note',
  tasks: 'task',
  files: 'file',
  scripts: 'script',
  comments: 'comment'
};

function activityVisual(type) {
  const known = Object.prototype.hasOwnProperty.call(ACTIVITY_META, type);
  const meta = known ? ACTIVITY_META[type] : { icon: 'activity' };
  const cat = ACTIVITY_TYPE_CAT[type] || 'project';
  const tone = ACTIVITY_DANGER_TYPES.indexOf(type) !== -1
    ? 'danger'
    : (ACTIVITY_CAT_TONE[cat] || 'project');
  const label = t(known
    ? 'project-detail:activity.type.' + type
    : 'project-detail:activity.type.unknown');
  return { icon: meta.icon, label: label, cat: cat, tone: tone };
}

function parseActivityDate(iso) {
  if (!iso) return new Date(NaN);
  if (iso.indexOf('T') !== -1 || iso.indexOf('Z') !== -1 || iso.indexOf('+') !== -1) return new Date(iso);
  return new Date(String(iso).replace(' ', 'T') + 'Z');
}

function activityDayKey(iso) {
  const d = parseActivityDate(iso);
  if (isNaN(d.getTime())) return 'zzz';
  return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
}

function activityDayLabel(iso) {
  const d = parseActivityDate(iso);
  if (isNaN(d.getTime())) return t('project-detail:activity.day.earlier');
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return t('common:date.today');
  if (diff === 1) return t('common:date.yesterday');
  return format.formatDateOnly(d, {
    day: 'numeric', month: 'long',
    year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
  });
}

function activityClock(iso) {
  const d = parseActivityDate(iso);
  if (isNaN(d.getTime())) return '';
  return format.formatTime(d, { hour: '2-digit', minute: '2-digit' });
}

function activityRelative(iso) {
  const d = parseActivityDate(iso);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return t('common:time.justNowLower');
  if (diff < 3600000) {
    return t('project-detail:activity.relative.minutes', { count: Math.floor(diff / 60000) });
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayDiff = Math.round((today - day) / 86400000);
  if (dayDiff === 0) {
    return t('project-detail:activity.relative.hours', { count: Math.floor(diff / 3600000) });
  }
  if (dayDiff === 1) return t('project-detail:activity.relative.yesterday');
  return t('project-detail:activity.relative.days', { days: dayDiff });
}

const ACTIVITY_PAGE_SIZE = 50;
const activityCache = new Map();
let activityState = null;
let activityRequestSeq = 0;
let activityObserver = null;
let activitySearchTimer = null;
let activityHotkeyBound = false;

function createActivityState(projectId) {
  return {
    projectId: projectId,
    filter: 'all',
    query: '',
    draft: '',
    items: [],
    total: 0,
    hasMore: false,
    cursor: null,
    typeCounts: {},
    loaded: false,
    loading: false,
    loadingMore: false,
    updatedAt: 0,
    renderedCount: 0,
    lastDayKey: null,
    requestSeq: 0
  };
}

function activityTotalCount(state) {
  const keys = Object.keys(state.typeCounts || {});
  if (!keys.length) return state.total || 0;
  let sum = 0;
  keys.forEach(function(key) { sum += Number(state.typeCounts[key]) || 0; });
  return sum;
}

function activityCategoryCounts(state) {
  const counts = {};
  const tc = state.typeCounts || {};
  Object.keys(tc).forEach(function(type) {
    const cat = ACTIVITY_TYPE_CAT[type] || 'project';
    counts[cat] = (counts[cat] || 0) + (Number(tc[type]) || 0);
  });
  return counts;
}

function activityQueryOptions(state, extra) {
  const types = state.filter === 'all' ? null : ACTIVITY_CAT_TYPES[state.filter];
  return Object.assign({
    limit: ACTIVITY_PAGE_SIZE,
    types: types,
    q: state.query.trim()
  }, extra || {});
}

function activityUpdatedLabel(state) {
  if (state.loading) return t('project-detail:activity.updatedRefreshing');
  if (!state.updatedAt) return t('project-detail:activity.updatedLoading');
  const d = new Date(state.updatedAt);
  return t('project-detail:activity.updatedAt', {
    time: format.formatTime(d, { hour: '2-digit', minute: '2-digit' })
  });
}

function renderActivityFilters(state) {
  const counts = activityCategoryCounts(state);
  const hasCounts = Object.keys(state.typeCounts || {}).length > 0;
  const all = activityTotalCount(state);
  return ACTIVITY_CATEGORIES.map(function(cat) {
    const count = cat.id === 'all' ? all : (counts[cat.id] || 0);
    return '<button class="log-chip' + (state.filter === cat.id ? ' active' : '') + '" data-cat="' + cat.id + '">' +
      escapeHTML(t('project-detail:activity.category.' + cat.id)) +
      (hasCounts ? '<span class="count">' + format.formatNumber(count) + '</span>' : '') +
    '</button>';
  }).join('');
}

function activitySkeletonHTML() {
  let rows = '';
  for (let i = 0; i < 7; i++) {
    rows += '<div class="sk-row">' +
      '<span class="sk-badge"></span>' +
      '<div class="sk-lines">' +
        '<span class="sk-line w' + ((i % 3) + 1) + '"></span>' +
        '<span class="sk-line short"></span>' +
      '</div>' +
    '</div>';
  }
  return '<div class="activity-skeleton">' + rows + '</div>';
}

function activityEmptyHTML(state) {
  if (state.query || state.filter !== 'all') {
    return '<div class="activity-empty-state">' +
      '<span class="activity-empty-icon">' + svgIcon('search', 'lg') + '</span>' +
      '<p>' + escapeHTML(t('project-detail:activity.empty.noResults')) + '</p>' +
      '<span class="activity-empty-sub">' + escapeHTML(t('project-detail:activity.empty.searchHint')) + '</span>' +
      '<div><button class="btn btn-sm btn-secondary" id="btnResetActivityFilter" type="button">' + svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('project-detail:activity.empty.reset')) + '</button></div>' +
    '</div>';
  }
  return '<div class="activity-empty-state">' +
    '<span class="activity-empty-icon">' + svgIcon('activity', 'lg') + '</span>' +
    '<p>' + escapeHTML(t('project-detail:activity.empty.noRecords')) + '</p>' +
    '<span class="activity-empty-sub">' + escapeHTML(t('project-detail:activity.empty.noRecordsHint')) + '</span>' +
  '</div>';
}

function renderActivityGroupsHTML(items, startDayKey, query) {
  let html = '';
  let lastKey = startDayKey || null;
  let i = 0;
  while (i < items.length) {
    const item = items[i];
    const key = activityDayKey(item.timestamp);
    if (key !== lastKey) {
      lastKey = key;
      let count = 0;
      while (i + count < items.length && activityDayKey(items[i + count].timestamp) === key) count++;
      html += '<div class="tl-day">' +
        '<span class="tl-day-label">' + escapeHTML(activityDayLabel(item.timestamp)) + '</span>' +
        '<span class="tl-day-line"></span>' +
        '<span class="tl-day-count">' + count + '</span>' +
      '</div>';
    }
    const meta = activityVisual(item.type);
    html += '<div class="tl-item" data-activity-id="' + item.id + '">' +
      '<span class="tl-badge evt-' + meta.tone + '">' + svgIcon(meta.icon, 'sm') + '</span>' +
      '<div class="tl-body">' +
        '<div class="tl-detail">' + highlightText(item.detail || meta.label, query) + '</div>' +
        '<div class="tl-meta">' +
          '<span class="tl-type evt-color-' + meta.tone + '">' + escapeHTML(meta.label) + '</span>' +
          '<span class="tl-sep"></span>' +
          '<span>' + escapeHTML(activityRelative(item.timestamp)) + '</span>' +
        '</div>' +
      '</div>' +
      '<time class="tl-time" title="' + escapeHTML(format.formatDateTime(parseActivityDate(item.timestamp), { dateStyle: 'medium', timeStyle: 'short' })) + '">' + escapeHTML(activityClock(item.timestamp)) + '</time>' +
    '</div>';
    i++;
  }
  return { html: html, lastKey: lastKey };
}

function renderActivityBody(state) {
  if (state.items && state.items.length) {
    return renderActivityGroupsHTML(state.items, null, state.query).html;
  }
  if (!state.loaded || state.loading) return activitySkeletonHTML();
  return activityEmptyHTML(state);
}

function renderActivityShell(state) {
  state = state || createActivityState(null);
  const total = activityTotalCount(state);
  return '<div class="notes-section activity-panel">' +
    '<div class="section-header">' +
      '<span class="section-title">' + svgIcon('activity') + ' ' + escapeHTML(t('project-detail:activity.title')) +
        '<span class="section-count" id="activityTotal">' + format.formatNumber(total) + '</span>' +
      '</span>' +
      '<button class="btn btn-sm btn-secondary btn-refresh" id="btnRefreshActivity" title="' + escapeHTML(t('project-detail:activity.refreshTitle')) + '">' +
        svgIcon('refresh', 'sm') + ' ' + escapeHTML(t('common:actions.refresh')) +
      '</button>' +
    '</div>' +
    '<div class="notes-toolbar log-toolbar-search">' +
      '<div class="notes-search-wrap log-search-wrap">' +
        svgIcon('search', 'sm') +
        '<input class="form-input notes-search" type="text" id="activitySearch" placeholder="' + escapeHTML(t('project-detail:activity.searchPlaceholder')) + '" value="' + escapeHTML(state.draft || '') + '" autocomplete="off" spellcheck="false">' +
        '<kbd>Ctrl K</kbd>' +
      '</div>' +
    '</div>' +
    '<div class="log-filters" id="activityFilters">' + renderActivityFilters(state) + '</div>' +
    '<div class="activity-timeline" id="activityList">' + renderActivityBody(state) + '</div>' +
    '<div class="activity-sentinel" id="activitySentinel" hidden></div>' +
  '</div>';
}

function nextActivityCursor(items) {
  if (!items || !items.length) return null;
  const last = items[items.length - 1];
  if (last.timestamp == null || last.id == null) return null;
  return { timestamp: String(last.timestamp), id: last.id };
}

function updateActivityCounters(state) {
  const totalEl = document.getElementById('activityTotal');
  if (totalEl) totalEl.textContent = String(activityTotalCount(state));
  const refreshBtn = document.getElementById('btnRefreshActivity');
  if (refreshBtn) refreshBtn.title = t('project-detail:activity.refreshTitleWithStatus', { status: activityUpdatedLabel(state) });
  const filtersEl = document.getElementById('activityFilters');
  if (filtersEl) {
    // Не перерисовываем фильтры без нужды: иначе при каждой подгрузке
    // сбрасывается горизонтальная прокрутка ряда категорий.
    const signature = state.filter + '|' + JSON.stringify(state.typeCounts || {});
    if (filtersEl.dataset.signature !== signature) {
      filtersEl.innerHTML = renderActivityFilters(state);
      filtersEl.dataset.signature = signature;
    }
  }
}

function updateActivitySentinel(state) {
  const sentinel = document.getElementById('activitySentinel');
  if (!sentinel) return;
  if (state.loading || !state.hasMore || !state.items.length) {
    sentinel.hidden = true;
    sentinel.innerHTML = '';
    return;
  }
  sentinel.hidden = false;
  sentinel.innerHTML = state.loadingMore
    ? '<span class="activity-spinner"></span><span>' + escapeHTML(t('project-detail:activity.loadingMore')) + '</span>'
    : '';
}

function renderActivityList(state) {
  const list = document.getElementById('activityList');
  if (!list) return;
  if (!state.items.length) {
    list.innerHTML = activityEmptyHTML(state);
    state.renderedCount = 0;
    state.lastDayKey = null;
    return;
  }
  const rendered = renderActivityGroupsHTML(state.items, null, state.query);
  list.innerHTML = rendered.html;
  state.renderedCount = state.items.length;
  state.lastDayKey = rendered.lastKey;
}

function appendActivityItems(state, items) {
  if (!items || !items.length) return;
  const list = document.getElementById('activityList');
  if (!list) return;

  // Если новая порция начинается в тот же день, что и последняя
  // показанная запись, её заголовок уже есть — увеличим счётчик дня.
  let continuingStartDay = 0;
  if (state.lastDayKey) {
    while (continuingStartDay < items.length &&
      activityDayKey(items[continuingStartDay].timestamp) === state.lastDayKey) {
      continuingStartDay++;
    }
  }
  const countEls = list.querySelectorAll('.tl-day-count');
  const lastCountEl = countEls.length ? countEls[countEls.length - 1] : null;

  const rendered = renderActivityGroupsHTML(items, state.lastDayKey, state.query);
  if (!rendered.html) return;
  const placeholder = list.querySelector('.activity-skeleton, .activity-empty-state');
  if (placeholder) list.innerHTML = '';
  list.insertAdjacentHTML('beforeend', rendered.html);

  if (continuingStartDay > 0 && lastCountEl) {
    const current = parseInt(lastCountEl.textContent, 10) || 0;
    lastCountEl.textContent = String(current + continuingStartDay);
  }

  state.lastDayKey = rendered.lastKey;
  state.renderedCount = state.items.length;
}

function disconnectActivityObserver() {
  if (activityObserver) {
    activityObserver.disconnect();
    activityObserver = null;
  }
}

function setupActivityObserver() {
  disconnectActivityObserver();
  const sentinel = document.getElementById('activitySentinel');
  if (!sentinel || typeof IntersectionObserver === 'undefined') return;
  activityObserver = new IntersectionObserver(function(entries) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].isIntersecting) {
        maybeLoadMoreActivity();
        break;
      }
    }
  }, { rootMargin: '500px 0px' });
  activityObserver.observe(sentinel);
}

function maybeLoadMoreActivity() {
  const state = activityState;
  if (!state || state.projectId == null) return;
  if (store.currentDetailTab !== 'activity') return;
  if (!state.hasMore || state.loading || state.loadingMore) return;
  const sentinel = document.getElementById('activitySentinel');
  if (!sentinel || sentinel.hidden) return;
  const rect = sentinel.getBoundingClientRect();
  if (rect.top <= window.innerHeight + 500) loadActivityMore();
}

async function loadActivityFirstPage(proj) {
  const state = activityState;
  if (!state || state.projectId !== proj.id || state.loading) return;

  const seq = ++activityRequestSeq;
  state.requestSeq = seq;
  state.loading = true;
  state.loaded = false;
  state.items = [];
  state.cursor = null;
  state.hasMore = false;
  state.renderedCount = 0;
  state.lastDayKey = null;

  const list = document.getElementById('activityList');
  if (list) list.innerHTML = activitySkeletonHTML();
  updateActivityCounters(state);
  updateActivitySentinel(state);

  try {
    const data = await api.getActivity(proj.id, activityQueryOptions(state));
    if (activityState !== state || state.projectId !== proj.id || state.requestSeq !== seq) return;

    const items = data.activity || [];
    state.items = items;
    state.total = typeof data.total === 'number' ? data.total : items.length;
    state.hasMore = !!data.hasMore && items.length > 0;
    state.cursor = nextActivityCursor(items);
    if (!state.cursor) state.hasMore = false;
    state.typeCounts = data.typeCounts || state.typeCounts;
    state.loading = false;
    state.loaded = true;
    state.updatedAt = Date.now();

    renderActivityList(state);
    updateActivityCounters(state);
    updateActivitySentinel(state);
    setTimeout(maybeLoadMoreActivity, 80);
  } catch (e) {
    if (activityState !== state || state.requestSeq !== seq) return;
    state.loading = false;
    state.loaded = true;
    const listEl = document.getElementById('activityList');
    if (listEl) listEl.innerHTML = '<p class="activity-empty">' + escapeHTML(t('project-detail:activity.error.load')) + '</p>';
    updateActivityCounters(state);
    updateActivitySentinel(state);
    showToast(t('project-detail:activity.error.load'), true);
  }
}

async function loadActivityMore() {
  const state = activityState;
  if (!state || !state.hasMore || state.loading || state.loadingMore || !state.cursor) return;

  const seq = ++activityRequestSeq;
  state.requestSeq = seq;
  state.loadingMore = true;
  updateActivitySentinel(state);

  const cursor = state.cursor;

  try {
    const data = await api.getActivity(state.projectId, activityQueryOptions(state, {
      before: cursor.timestamp,
      beforeId: cursor.id
    }));
    if (activityState !== state || state.requestSeq !== seq) return;

    const items = data.activity || [];
    if (typeof data.total === 'number') state.total = data.total;
    state.hasMore = !!data.hasMore && items.length > 0;

    const next = nextActivityCursor(items);
    if (next) state.cursor = next;
    else state.hasMore = false;

    const known = {};
    state.items.forEach(function(item) { known[item.id] = true; });
    const fresh = items.filter(function(item) { return !known[item.id]; });
    if (fresh.length) {
      state.items = state.items.concat(fresh);
      appendActivityItems(state, fresh);
    }
    if (data.typeCounts) state.typeCounts = data.typeCounts;

    updateActivityCounters(state);
    updateActivitySentinel(state);
    setTimeout(maybeLoadMoreActivity, 80);
  } catch (e) {
    state.hasMore = false;
    updateActivitySentinel(state);
    showToast(t('project-detail:activity.error.loadMore'), true);
  } finally {
    if (activityState === state && state.requestSeq === seq) {
      state.loadingMore = false;
      updateActivitySentinel(state);
    }
  }
}

async function refreshActivity(proj) {
  const state = activityState;
  if (!state || state.projectId !== proj.id || state.loading) return;

  const seq = ++activityRequestSeq;
  state.requestSeq = seq;
  state.loadingMore = false;

  const btn = document.getElementById('btnRefreshActivity');
  if (btn) {
    btn.classList.add('is-loading');
    btn.disabled = true;
  }

  try {
    // Перечитываем первую страницу (не больше 200 записей) и добавляем
    // только новые события. Уже загруженная история остаётся на месте.
    const limit = Math.min(Math.max(state.items.length, ACTIVITY_PAGE_SIZE), 200);
    const data = await api.getActivity(proj.id, activityQueryOptions(state, { limit: limit }));
    if (activityState !== state || state.projectId !== proj.id || state.requestSeq !== seq) return;

    const fetched = data.activity || [];
    const known = {};
    const fetchedById = {};
    fetched.forEach(function(item) {
      fetchedById[item.id] = item;
    });
    // Обновляем текст у уже показанных записей (например, старые записи
    // задач приходят с восстановленным полным текстом).
    state.items.forEach(function(item) {
      const upd = fetchedById[item.id];
      if (upd && upd.detail !== item.detail) item.detail = upd.detail;
    });
    state.items.forEach(function(item) { known[item.id] = true; });
    const fresh = fetched.filter(function(item) { return !known[item.id]; });

    const list = document.getElementById('activityList');
    const beforeHeight = list ? list.scrollHeight : 0;
    const listTop = list ? list.getBoundingClientRect().top + window.scrollY : 0;
    const atTop = window.scrollY < listTop + 60;

    state.items = fresh.concat(state.items);
    state.total = typeof data.total === 'number' ? data.total : state.total;
    state.typeCounts = data.typeCounts || state.typeCounts;
    state.updatedAt = Date.now();
    state.loaded = true;
    state.cursor = nextActivityCursor(state.items);
    state.hasMore = state.items.length < state.total;
    if (!state.cursor) state.hasMore = false;

    renderActivityList(state);
    updateActivityCounters(state);
    updateActivitySentinel(state);

    // Если пользователь читал середину ленты, компенсируем высоту новых
    // записей сверху, чтобы список не «прыгал».
    if (!atTop && fresh.length && list) {
      const delta = list.scrollHeight - beforeHeight;
      if (delta > 0) window.scrollBy(0, delta);
    }

    showToast(fresh.length
      ? t('project-detail:activity.refreshed', { count: fresh.length })
      : t('project-detail:activity.noNewEvents'));
    setTimeout(maybeLoadMoreActivity, 80);
  } catch (e) {
    showToast(t('project-detail:activity.error.refresh'), true);
  } finally {
    if (btn) {
      btn.classList.remove('is-loading');
      btn.disabled = false;
    }
  }
}

function resetActivityTab(proj, opts) {
  const state = activityState;
  if (!state) return;
  state.items = [];
  state.total = 0;
  state.cursor = null;
  state.hasMore = false;
  state.loaded = false;
  state.loading = false;
  state.loadingMore = false;
  state.renderedCount = 0;
  state.lastDayKey = null;

  const tabContent = document.getElementById('tabContent');
  if (!tabContent) return;
  tabContent.innerHTML = renderActivityShell(state);
  bindActivityTab(proj);
  if (opts && opts.keepSearchFocus) {
    const input = document.getElementById('activitySearch');
    if (input) {
      input.focus();
      const value = input.value;
      try { input.setSelectionRange(value.length, value.length); } catch (e) {}
    }
  }
  loadActivityFirstPage(proj);
}

function bindActivityHotkey() {
  if (activityHotkeyBound) return;
  activityHotkeyBound = true;
  document.addEventListener('keydown', function(e) {
    const mod = e.ctrlKey || e.metaKey;
    // e.code не зависит от раскладки: Ctrl+K срабатывает и на русской.
    const isK = e.code === 'KeyK' || (!e.code && (e.key === 'k' || e.key === 'K'));
    if (mod && isK) {
      const input = document.getElementById('activitySearch');
      if (!input || store.currentDetailTab !== 'activity') return;
      e.preventDefault();
      input.focus();
      input.select();
      return;
    }
    if (e.key === 'Escape' && document.activeElement && document.activeElement.id === 'activitySearch') {
      const input = document.activeElement;
      if (!input.value) {
        input.blur();
        return;
      }
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

function bindActivityTab(proj) {
  const filtersEl = document.getElementById('activityFilters');
  if (filtersEl && !filtersEl.dataset.bound) {
    filtersEl.dataset.bound = '1';
    filtersEl.addEventListener('click', function(e) {
      const chip = e.target.closest('.log-chip');
      if (!chip || !activityState || activityState.projectId !== proj.id) return;
      const cat = chip.dataset.cat;
      if (!cat || activityState.filter === cat) return;
      activityState.filter = cat;
      resetActivityTab(proj);
    });
  }

  const listEl = document.getElementById('activityList');
  if (listEl && !listEl.dataset.bound) {
    listEl.dataset.bound = '1';
    listEl.addEventListener('click', function(e) {
      const resetBtn = e.target.closest('#btnResetActivityFilter');
      if (!resetBtn || !activityState) return;
      activityState.filter = 'all';
      activityState.query = '';
      activityState.draft = '';
      resetActivityTab(proj);
    });
  }

  const searchInput = document.getElementById('activitySearch');
  if (searchInput) {
    if (activityState && searchInput.value !== activityState.draft) {
      searchInput.value = activityState.draft || '';
    }
    searchInput.addEventListener('input', function() {
      clearTimeout(activitySearchTimer);
      const value = searchInput.value;
      if (activityState) activityState.draft = value;
      activitySearchTimer = setTimeout(function() {
        if (!activityState || activityState.projectId !== proj.id) return;
        if (activityState.query === value) return;
        activityState.query = value;
        resetActivityTab(proj, { keepSearchFocus: true });
      }, 260);
    });
  }

  const refreshBtn = document.getElementById('btnRefreshActivity');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', function() { refreshActivity(proj); });
  }

  bindActivityHotkey();
  setupActivityObserver();
}

function initActivityTab(proj) {
  if (!proj || !proj.id) return;
  const tabContent = document.getElementById('tabContent');
  if (!tabContent) return;

  clearTimeout(activitySearchTimer);

  let state = activityCache.get(proj.id);
  if (!state) {
    state = createActivityState(proj.id);
    activityCache.set(proj.id, state);
  }
  activityState = state;

  tabContent.innerHTML = renderActivityShell(state);
  bindActivityTab(proj);

  if (!state.loaded && !state.loading) {
    loadActivityFirstPage(proj);
  } else {
    updateActivityCounters(state);
    updateActivitySentinel(state);
    setTimeout(maybeLoadMoreActivity, 60);
  }
}

function renderFilesTab(proj) {
  var folder = proj.folder_path || '';
  var uploaded = proj.files || [];
  var pinned = parseMindmapFiles(proj.mindmap_files);
  var usage = fileUsageIndex(proj);

  var html = '<div class="notes-section">';

  html += '<div class="section-header">';
  html += '<span class="section-title">' + svgIcon('folder') + ' ' + escapeHTML(t('project-detail:files.title')) + '</span>';
  html += '<div class="files-actions">';
  html += '<button class="btn btn-sm btn-primary" id="btnPickFolder">' + svgIcon('folder', 'sm') + ' ' + escapeHTML(t(folder ? 'project-detail:files.changeFolder' : 'project-detail:files.chooseFolder')) + '</button>';
  if (folder) {
    html += '<button class="btn btn-sm btn-secondary btn-dropdown" id="btnOpenVscode" title="' + escapeHTML(t('project-detail:files.editorTitle')) + '">' + svgIcon('code', 'sm') + ' ' + escapeHTML(t('project-detail:files.editor')) + ' ' + svgIcon('chevron-down', 'sm') + '</button>';
    html += '<button class="btn btn-sm btn-secondary" id="btnOpenExplorer">' + svgIcon('external-link', 'sm') + ' ' + escapeHTML(t('project-detail:files.explorer')) + '</button>';
  }
  html += '</div></div>';

  if (folder) {
    html += '<div class="folder-current">' + svgIcon('folder-open', 'sm') + ' <span class="folder-path">' + escapeHTML(folder) + '</span></div>';
    var savedTreeWidth = loadFilesTreeWidth();
    var layoutStyle = savedTreeWidth ? ' style="--file-tree-w:' + Math.round(savedTreeWidth) + 'px"' : '';
    html += '<div class="files-layout" id="filesLayout"' + layoutStyle + '>';
    html += '<div class="file-tree" id="fileTree" role="tree" aria-label="' + escapeHTML(t('project-detail:files.treeAria')) + '"><p class="fp-empty">' + escapeHTML(t('common:loading')) + '</p></div>';
    html += '<div class="files-resizer" id="filesResizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="' + escapeHTML(t('project-detail:files.resizeAria')) + '" title="' + escapeHTML(t('project-detail:files.resizeTitle')) + '"></div>';
    html += '<div class="file-preview" id="filePreview"><p class="fp-empty">' + escapeHTML(t('project-detail:files.previewHint')) + '</p></div>';
    html += '</div>';
  } else {
    html += '<div class="folder-empty">' + svgIcon('folder', 'lg') +
      '<p>' + escapeHTML(t('project-detail:files.noFolder')) + '</p>' +
      '<p class="fp-sub">' + escapeHTML(t('project-detail:files.noFolderHint')) + '</p>' +
    '</div>';
  }

  html += '<div class="section-subheader">' +
    '<span>' + svgIcon('upload', 'sm') + ' ' + escapeHTML(t('project-detail:files.uploaded', { count: format.formatNumber(uploaded.length) })) + '</span>' +
    '<button class="btn btn-sm btn-secondary" id="btnUploadFiles">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('project-detail:files.upload')) + '</button>' +
  '</div>';

  if (uploaded.length) {
    for (var i = 0; i < uploaded.length; i++) {
      var f = uploaded[i];
      var uMap = hasUploadFile(pinned, f.id);
      var uNote = !!usage.noteUpload[f.id];
      var uCheck = !!usage.checkUpload[f.id];
      html += '<div class="uploaded-file-row" data-file-id="' + f.id + '"' +
        ' data-usage-map="' + (uMap ? '1' : '') + '" data-usage-note="' + (uNote ? '1' : '') + '" data-usage-check="' + (uCheck ? '1' : '') + '">' +
        '<span>' + fileIcon(f.original_name, 'sm') + '</span>' +
        '<a href="/uploads/files/' + f.filename + '" target="_blank">' + escapeHTML(f.original_name) + '</a>' +
        '<span class="file-size">' + formatFileSize(f.size) + '</span>' +
        usageBadgesHTML(uMap, uNote, uCheck) +
      '</div>';
    }
  } else {
    html += '<p class="fp-empty" style="padding:4px 0">' + escapeHTML(t('project-detail:files.emptyUploaded')) + '</p>';
  }

  html += '</div>';
  return html;
}

function isHtmlExt(name) {
  var m = String(name || '').match(/\.([a-z0-9]+)$/i);
  var ext = m ? m[1].toLowerCase() : '';
  return ext === 'html' || ext === 'htm' || ext === 'xhtml';
}

// ==================== Файлы: последний открытый файл ====================

function filesLastKey(projectId) {
  return FILES_LAST_FILE_PREFIX + projectId;
}

function loadLastFile(projectId, folder) {
  try {
    var raw = localStorage.getItem(filesLastKey(projectId));
    if (!raw) return '';
    var data = JSON.parse(raw);
    if (!data || !data.path) return '';
    if ((data.folder || '') !== (folder || '')) return '';
    return data.path;
  } catch (e) {
    return '';
  }
}

function saveLastFile(projectId, folder, relPath) {
  if (!projectId || !relPath) return;
  try {
    localStorage.setItem(filesLastKey(projectId), JSON.stringify({
      folder: folder || '',
      path: relPath
    }));
  } catch (e) { /* localStorage может быть недоступен */ }
}

function clearLastFile(projectId) {
  try { localStorage.removeItem(filesLastKey(projectId)); } catch (e) { /* */ }
}

// ==================== Файлы: плоское дерево + виртуализация ====================

function newFileTreeState(projectId, folder, project) {
  return {
    projectId: projectId || null,
    folder: folder || '',
    dirs: new Map(),
    sigs: new Map(),
    expanded: new Set(),
    loading: new Set(),
    loadPromises: new Map(),
    errors: new Map(),
    rows: [],
    rowsDirty: true,
    activePath: '',
    previewToken: 0,
    scrollTop: 0,
    rootLoaded: false,
    rootLoading: false,
    rootPromise: null,
    rootError: '',
    renderFrame: 0,
    renderedFirst: -1,
    renderedLast: -1,
    metaProject: null,
    metaMindmap: null,
    metaPinned: [],
    metaUsage: null,
    project: project || null
  };
}

function fileTreeProjectId(projectId, folder, project) {
  if (fileTreeState.projectId !== projectId) {
    fileTreeState = newFileTreeState(projectId, folder, project);
  } else if (folder !== undefined && fileTreeState.folder !== (folder || '')) {
    fileTreeState = newFileTreeState(projectId, folder, project);
  } else if (project) {
    fileTreeState.project = project;
  }
  return fileTreeState;
}

function buildFileTreeRows() {
  var st = fileTreeState;
  var rows = [];

  function walk(path, depth) {
    var entries = st.dirs.get(path);
    if (!entries) return;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      rows.push({ entry: entry, depth: depth });
      if (entry.type !== 'dir' || !st.expanded.has(entry.path)) continue;
      if (st.dirs.has(entry.path)) {
        walk(entry.path, depth + 1);
      } else if (st.loading.has(entry.path)) {
        rows.push({ loading: true, depth: depth + 1, path: entry.path });
      } else if (st.errors.has(entry.path)) {
        rows.push({ error: true, depth: depth + 1, path: entry.path, message: st.errors.get(entry.path) });
      }
    }
  }

  walk('', 0);
  st.rows = rows;
  return rows;
}

function fileTreeRowHTML(item, pinned, usage) {
  var st = fileTreeState;
  var pad = 8 + (item.depth || 0) * 14;

  if (item.loading) {
    return '<div class="tree-row tree-loading" style="padding-left:' + pad + 'px">' +
      '<span class="tree-arrow"></span><span class="tree-name">' + escapeHTML(t('common:loading')) + '</span></div>';
  }
  if (item.error) {
    return '<div class="tree-row tree-error" data-type="retry" data-path="' + escapeHTML(item.path) + '"' +
      ' style="padding-left:' + pad + 'px" title="' + escapeHTML(t('project-detail:files.retryTitle')) + '">' +
      '<span class="tree-arrow"></span>' + svgIcon('alert', 'sm') +
      '<span class="tree-name">' + escapeHTML(fileTreeErrorText(item.message)) + '</span></div>';
  }

  var entry = item.entry;
  var pathAttr = escapeHTML(entry.path);

  if (entry.type === 'dir') {
    var isOpen = st.expanded.has(entry.path);
    var arrow = entry.hasChildren
      ? svgIcon(isOpen ? 'chevron-down' : 'chevron-right', 'sm')
      : '';
    return '<div class="tree-row tree-dir' + (isOpen ? ' expanded' : '') + '"' +
      ' data-type="dir" data-path="' + pathAttr + '"' +
      ' style="padding-left:' + pad + 'px" role="treeitem" aria-level="' + ((item.depth || 0) + 1) + '"' +
      ' aria-expanded="' + (isOpen ? 'true' : 'false') + '">' +
      '<span class="tree-arrow">' + arrow + '</span>' +
      svgIcon('folder', 'sm') + '<span class="tree-name">' + escapeHTML(entry.name) + '</span>' +
    '</div>';
  }

  var isActive = entry.path === st.activePath;
  return '<div class="tree-row tree-file' + (isActive ? ' active' : '') + '"' +
    ' data-type="file" data-path="' + pathAttr + '"' +
    ' style="padding-left:' + pad + 'px" role="treeitem" aria-level="' + ((item.depth || 0) + 1) + '">' +
    '<span class="tree-arrow"></span>' +
    fileIcon(entry.name, 'sm') +
    '<span class="tree-name">' + escapeHTML(entry.name) + '</span>' +
    usageBadgesHTML(
      hasPathFile(pinned, entry.path),
      !!usage.notePath[entry.path],
      !!usage.checkPath[entry.path]
    ) +
  '</div>';
}

function fileTreeRender(projectId, opts) {
  var container = document.getElementById('fileTree');
  if (!container) return;
  var st = fileTreeState;
  if (st.projectId !== projectId) return;

  var wasDirty = st.rowsDirty;
  if (wasDirty) {
    buildFileTreeRows();
    st.rowsDirty = false;
  }

  if (st.rootError && !st.rootLoaded) {
    container.innerHTML = '<p class="fp-empty tree-empty">' + escapeHTML(fileTreeErrorText(st.rootError)) + '</p>';
    return;
  }
  if (!st.rootLoaded) {
    container.innerHTML = '<p class="fp-empty tree-empty">' + escapeHTML(t('common:loading')) + '</p>';
    return;
  }
  if (!st.rows.length) {
    container.innerHTML = '<p class="fp-empty tree-empty">' + escapeHTML(t('project-detail:files.treeEmpty')) + '</p>';
    return;
  }

  var viewportHeight = Math.max(container.clientHeight || 0, 460);
  var savedScroll = container.scrollTop;
  var scrollTop = (opts && typeof opts.scrollTop === 'number') ? opts.scrollTop : savedScroll;
  var first = Math.floor(Math.max(0, scrollTop - 4) / FILE_ROW_HEIGHT) - FILE_TREE_OVERSCAN;
  first = Math.max(0, first);
  var last = Math.ceil((scrollTop + viewportHeight) / FILE_ROW_HEIGHT) + FILE_TREE_OVERSCAN;
  last = Math.min(st.rows.length, last);
  if (last <= first) {
    first = 0;
    last = Math.min(st.rows.length, 30);
  }

  var sameRange = st.renderedFirst === first && st.renderedLast === last;
  if (!wasDirty && sameRange && !(opts && typeof opts.scrollTop === 'number')) return;
  st.renderedFirst = first;
  st.renderedLast = last;

  var proj = currentProjectData || st.project || {};
  if (st.metaProject !== proj || st.metaMindmap !== proj.mindmap_files) {
    st.metaProject = proj;
    st.metaMindmap = proj.mindmap_files;
    st.metaPinned = parseMindmapFiles(proj.mindmap_files);
    st.metaUsage = fileUsageIndex(proj);
  }
  var pinned = st.metaPinned || [];
  var usage = st.metaUsage || { notePath: {}, checkPath: {} };
  var rowsHTML = '';
  for (var i = first; i < last; i++) {
    rowsHTML += fileTreeRowHTML(st.rows[i], pinned, usage);
  }

  container.innerHTML =
    '<div class="tree-spacer" style="height:' + (st.rows.length * FILE_ROW_HEIGHT) + 'px">' +
      '<div class="tree-window" style="transform:translateY(' + (first * FILE_ROW_HEIGHT) + 'px)">' +
        rowsHTML +
      '</div>' +
    '</div>';

  if (opts && typeof opts.scrollTop === 'number') {
    if (container.scrollTop !== opts.scrollTop) container.scrollTop = opts.scrollTop;
  } else if (container.scrollTop !== savedScroll) {
    container.scrollTop = savedScroll;
  }
}

function fileTreeBind(projectId) {
  var container = document.getElementById('fileTree');
  if (!container || container.dataset.treeBound === '1') return;
  container.dataset.treeBound = '1';
  fileTreeState.renderedFirst = -1;
  fileTreeState.renderedLast = -1;

  container.addEventListener('click', function(e) {
    var row = e.target.closest ? e.target.closest('.tree-row') : null;
    if (!row || !container.contains(row)) return;
    var type = row.dataset.type;
    if (type === 'dir') fileTreeToggleDir(projectId, row.dataset.path);
    else if (type === 'retry') fileTreeRetryDir(projectId, row.dataset.path);
    else if (type === 'file') openFilePathPreview(projectId, row.dataset.path);
  });

  container.addEventListener('scroll', function() {
    var st = fileTreeState;
    if (st.projectId !== projectId) return;
    st.scrollTop = container.scrollTop;
    if (st.renderFrame) return;
    st.renderFrame = requestAnimationFrame(function() {
      st.renderFrame = 0;
      if (!container.isConnected) return;
      fileTreeRender(projectId);
    });
  }, { passive: true });
}

function fileTreeInit(projectId) {
  var st = fileTreeState;
  if (st.rootLoaded) return Promise.resolve(true);
  if (st.rootLoading && st.rootPromise) return st.rootPromise;

  st.rootLoading = true;
  st.rootError = '';
  st.rowsDirty = true;
  fileTreeRender(projectId);

  var promise = api.getFileTree(projectId, '').then(function(data) {
    if (fileTreeState !== st) return false;
    st.dirs.set('', data.entries || []);
    st.sigs.set('', treeSignature(data.entries));
    st.rootLoaded = true;
    st.rootLoading = false;
    st.rootPromise = null;
    st.rowsDirty = true;
    return true;
  }).catch(function(err) {
    if (fileTreeState !== st) return false;
    st.rootError = err || { message: t('common:actions.error') };
    st.rootLoading = false;
    st.rootPromise = null;
    return false;
  });

  st.rootPromise = promise;
  return promise;
}

function fileTreeLoadDir(projectId, path) {
  var st = fileTreeState;
  if (!path) return Promise.resolve(true);
  if (st.dirs.has(path)) return Promise.resolve(true);
  if (st.loading.has(path)) return st.loadPromises.get(path) || Promise.resolve(false);

  st.loading.add(path);
  st.errors.delete(path);
  st.rowsDirty = true;
  fileTreeRender(projectId);

  var promise = api.getFileTree(projectId, path).then(function(data) {
    if (fileTreeState !== st) return false;
    st.dirs.set(path, data.entries || []);
    st.sigs.set(path, treeSignature(data.entries));
    return true;
  }).catch(function(err) {
    if (fileTreeState !== st) return false;
    st.errors.set(path, err || { message: t('common:actions.error') });
    return false;
  }).then(function(ok) {
    if (fileTreeState === st) {
      st.loading.delete(path);
      st.loadPromises.delete(path);
      st.rowsDirty = true;
      if (st.expanded.has(path) || st.errors.has(path)) fileTreeRender(projectId);
    }
    return ok;
  });

  st.loadPromises.set(path, promise);
  return promise;
}

function fileTreeToggleDir(projectId, path) {
  if (!path) return;
  var st = fileTreeState;
  if (st.expanded.has(path)) {
    st.expanded.delete(path);
    st.rowsDirty = true;
    fileTreeRender(projectId);
    return;
  }
  st.expanded.add(path);
  st.errors.delete(path);
  st.rowsDirty = true;
  fileTreeRender(projectId);
  if (!st.dirs.has(path)) fileTreeLoadDir(projectId, path);
}

function fileTreeRetryDir(projectId, path) {
  var st = fileTreeState;
  if (!path) return;
  st.errors.delete(path);
  st.expanded.add(path);
  st.rowsDirty = true;
  if (st.dirs.has(path)) {
    fileTreeRender(projectId);
    return;
  }
  fileTreeLoadDir(projectId, path);
}

async function fileTreeReveal(projectId, relPath, opts) {
  var st = fileTreeState;
  var segs = String(relPath || '').split('/').filter(Boolean);
  if (!segs.length) return false;

  var loaded = await fileTreeInit(projectId);
  if (!loaded || fileTreeState !== st) return false;

  var prefix = '';
  for (var i = 0; i < segs.length - 1; i++) {
    prefix = prefix ? prefix + '/' + segs[i] : segs[i];
    st.expanded.add(prefix);
    if (!st.dirs.has(prefix)) {
      var ok = await fileTreeLoadDir(projectId, prefix);
      if (!ok || fileTreeState !== st) return false;
    }
  }

  buildFileTreeRows();
  st.rowsDirty = false;
  var index = -1;
  for (var j = 0; j < st.rows.length; j++) {
    var row = st.rows[j];
    if (row.entry && row.entry.type === 'file' && row.entry.path === relPath) {
      index = j;
      break;
    }
  }
  if (index === -1) return false;

  st.activePath = relPath;
  var container = document.getElementById('fileTree');
  if (container) {
    // Сначала перерисовываем список, чтобы высота spacer'а соответствовала
    // новому набору строк — иначе scrollTop обрежется старым максимумом.
    fileTreeRender(projectId);
    var target = Math.max(0, index * FILE_ROW_HEIGHT - Math.round((container.clientHeight - FILE_ROW_HEIGHT) / 2));
    container.scrollTop = target;
    st.scrollTop = container.scrollTop;
    fileTreeRender(projectId, { scrollTop: container.scrollTop });
  } else {
    fileTreeRender(projectId);
  }

  var opened = await openFilePathPreview(projectId, relPath, { silent: !!(opts && opts.silent) });
  if (!opened && st.activePath === relPath) st.activePath = '';
  if (fileTreeState === st) fileTreeRender(projectId);
  return opened;
}

async function fileTreeAttach(proj) {
  if (!proj || !proj.folder_path) return;
  var folder = proj.folder_path;
  var st = fileTreeProjectId(proj.id, folder, proj);
  var container = document.getElementById('fileTree');
  if (!container) return;

  fileTreeBind(proj.id);

  var loaded = await fileTreeInit(proj.id);
  if (fileTreeState !== st) return;
  // Рисуем сразу нужное окно по сохранённой прокрутке, чтобы не мигало «сверху».
  fileTreeRender(proj.id, { scrollTop: st.scrollTop || 0 });
  if (container.isConnected && container.scrollTop !== (st.scrollTop || 0)) {
    container.scrollTop = st.scrollTop || 0;
  }

  // Приоритет: переход из Mind Map → открытый в этой сессии файл → сохранённый.
  var pending = store.pendingFilePreview;
  if (pending) store.pendingFilePreview = null;
  var target = pending || st.activePath || loadLastFile(proj.id, folder);
  var silent = !pending && !st.activePath;

  if (target && loaded) {
    var opened = await fileTreeReveal(proj.id, target, { silent: silent });
    if (!opened) {
      if (st.activePath === target) st.activePath = '';
      if (silent) clearLastFile(proj.id);
      fileTreeRender(proj.id);
    }
  }

  startFilesWatch(proj.id);
}

async function openFilePathPreview(projectId, relPath, opts) {
  var panel = document.getElementById('filePreview');
  if (!panel) return false;
  var st = fileTreeProjectId(projectId);
  st.activePath = relPath || '';
  var token = (st.previewToken || 0) + 1;
  st.previewToken = token;
  var container = document.getElementById('fileTree');
  if (container) {
    container.querySelectorAll('.tree-row.active').forEach(function(r) { r.classList.remove('active'); });
    container.querySelectorAll('.tree-row[data-type="file"]').forEach(function(r) {
      if (r.dataset.path === relPath) r.classList.add('active');
    });
  }

  var name = String(relPath || '').split('/').pop() || relPath;
  panel.classList.remove('preview-code-mode');
  panel.innerHTML = '<p class="fp-empty">' + escapeHTML(t('common:loading')) + '</p>';
  try {
    const info = await api.readFile(projectId, relPath);
    if (fileTreeState !== st || st.previewToken !== token) return false;
    renderFilePreview(panel, projectId, relPath, name, info);
    var proj = currentProjectData || st.project || {};
    saveLastFile(projectId, proj.folder_path || st.folder || '', relPath);
    return true;
  } catch (err) {
    if (fileTreeState !== st || st.previewToken !== token) return false;
    if (opts && opts.silent) {
      panel.innerHTML = '<p class="fp-empty">' + escapeHTML(t('project-detail:files.previewHint')) + '</p>';
    } else {
      panel.innerHTML = '<p class="fp-empty">' + escapeHTML(getErrorMessage(err, t, t('common:actions.error'))) + '</p>';
    }
    return false;
  }
}

function renderCodeBlock(text, lines, ext) {
  var lineCount = lines.length;
  var numbers = '';
  for (var i = 1; i <= lineCount; i++) {
    numbers += (i === 1 ? '' : '\n') + i;
  }
  return '<div class="preview-code-block">' +
    '<pre class="preview-gutter" aria-hidden="true">' + numbers + '</pre>' +
    '<div class="preview-code-scroll"><pre class="preview-code">' + highlightCode(text, ext) + '</pre></div>' +
  '</div>';
}

// Номера строк живут в отдельной колонке: синхронизируем только вертикальный
// скролл, чтобы при горизонтальной прокрутке код не заезжал под цифры.
//
// Ширина прокрутки считается один раз по самой широкой строке всего файла.
// Раньше она пересчитывалась по видимым строкам, из-за чего горизонтальный
// скроллбар появлялся на широких строках и пропадал на коротких — то есть
// мелькал при вертикальной прокрутке. Теперь, если в файле есть широкие
// строки, полоса видна сразу и всегда.
function bindCodeScroll(panel, lines) {
  var scroll = panel.querySelector('.preview-code-scroll');
  if (!scroll) return;
  var gutter = panel.querySelector('.preview-gutter');
  var code = panel.querySelector('.preview-code');
  if (!gutter || !code) return;

  var sync = function() {
    if (gutter.scrollTop !== scroll.scrollTop) gutter.scrollTop = scroll.scrollTop;
  };

  var cs = getComputedStyle(code);
  var tabSize = parseInt(cs.tabSize, 10);
  if (!tabSize || tabSize < 1) tabSize = 4;

  var ctx = null;
  try {
    ctx = document.createElement('canvas').getContext('2d');
    if (ctx) {
      ctx.font = (cs.fontStyle && cs.fontStyle !== 'normal' ? cs.fontStyle + ' ' : '') +
        (cs.fontWeight || '400') + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    }
  } catch (e) { ctx = null; }

  // Ширина одного «столбца» моноширинного шрифта. measureText для каждой
  // строки здесь не нужен: ширина строки = число колонок × ширина символа.
  var charWidth = 0;
  if (ctx) {
    try { charWidth = ctx.measureText('M').width; } catch (e) { charWidth = 0; }
  }
  if (!charWidth || !isFinite(charWidth)) {
    charWidth = (parseFloat(cs.fontSize) || 12) * 0.6;
  }

  // Символы CJK, эмодзи и прочие широкие глифы занимают две колонки.
  function isWideCode(c) {
    return (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f000 && c <= 0x1faff);
  }

  var NON_ASCII = /[^\x00-\x7f]/;
  var maxColumns = 0;
  for (var i = 0; i < lines.length; i++) {
    var line = String(lines[i] == null ? '' : lines[i]).replace(/\r$/, '');
    var cols;
    if (line.indexOf('\t') === -1 && !NON_ASCII.test(line)) {
      cols = line.length;
    } else {
      cols = 0;
      for (var k = 0; k < line.length; k++) {
        var c = line.charCodeAt(k);
        if (c === 9) cols += tabSize - (cols % tabSize);
        else cols += isWideCode(c) ? 2 : 1;
      }
    }
    if (cols > maxColumns) maxColumns = cols;
  }

  // 1px запаса, чтобы последний символ не обрезался округлением.
  var maxContent = Math.ceil(maxColumns * charWidth);

  var lastBar = -1;
  var raf = 0;

  function updateLimit() {
    if (!scroll.isConnected) return;
    var limit = Math.max(scroll.clientWidth, maxContent + 21);
    if (code._limitWidth !== limit) {
      code._limitWidth = limit;
      code.style.width = limit + 'px';
    }

    // Классический горизонтальный скроллбар забирает высоту у кода. Даём
    // номерам такую же «подложку», чтобы в конце файла они не отставали.
    var bar = scroll.offsetHeight - scroll.clientHeight;
    if (bar !== lastBar) {
      lastBar = bar;
      gutter.style.paddingBottom = bar > 0 ? bar + 'px' : '0px';
    }

    var maxLeft = Math.max(0, limit - scroll.clientWidth);
    if (scroll.scrollLeft > maxLeft) scroll.scrollLeft = maxLeft;
    sync();
  }

  function scheduleLimit() {
    if (raf) return;
    raf = requestAnimationFrame(function() {
      raf = 0;
      updateLimit();
    });
  }

  // Ширина больше не зависит от вертикальной позиции — при скролле нужно
  // только синхронизировать номера строк.
  scroll.addEventListener('scroll', sync, { passive: true });

  // Колесо над номерами должно прокручивать сам код.
  gutter.addEventListener('wheel', function(e) {
    scroll.scrollTop += e.deltaY;
    scroll.scrollLeft += e.deltaX;
    e.preventDefault();
  }, { passive: false });

  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(function() {
      if (!scroll.isConnected) {
        ro.disconnect();
        ro = null;
        return;
      }
      scheduleLimit();
    });
    try { ro.observe(scroll, { box: 'border-box' }); } catch (e) { ro.observe(scroll); }
  }

  updateLimit();
  scheduleLimit();
}

async function renderFilePreview(panel, projectId, relPath, name, info, opts) {
  var hideName = !!(opts && opts.hideName);
  var isCode = info.type === 'text' && !info.tooLarge;
  panel.classList.toggle('preview-code-mode', isCode);
  var browserBtn = isHtmlExt(name)
    ? '<button class="btn btn-xs btn-secondary" data-act="browser" title="' + escapeHTML(t('project-detail:files.openInBrowserTitle')) + '">' + svgIcon('globe', 'sm') + ' ' + escapeHTML(t('project-detail:files.browser')) + '</button>'
    : '';

  var head = '<div class="preview-head">' +
    (hideName ? '' : '<span class="preview-name">' + fileIcon(name, 'sm') + ' ' + escapeHTML(name) + '</span>') +
    '<span class="preview-size">' + formatFileSize(info.size) + '</span>' +
    '<div class="preview-actions">' +
      browserBtn +
      '<button class="btn btn-xs btn-secondary btn-dropdown" data-act="editor" title="' + escapeHTML(t('project-detail:files.editorTitle')) + '">' + svgIcon('code', 'sm') + ' ' + escapeHTML(t('project-detail:files.editor')) + ' ' + svgIcon('chevron-down', 'sm') + '</button>' +
      '<button class="btn btn-xs btn-secondary" data-act="explorer" title="' + escapeHTML(t('project-detail:files.explorerTitle')) + '">' + svgIcon('external-link', 'sm') + '</button>' +
    '</div>' +
  '</div>';

  if (info.type === 'text') {
    if (info.tooLarge) {
      panel.innerHTML = head + '<p class="fp-empty">' + escapeHTML(t('project-detail:files.tooLarge', { size: formatFileSize(info.size) })) + '</p>';
    } else {
      var codeText = String(info.content || '');
      var codeLines = codeText.split('\n');
      panel.innerHTML = head + '<div class="preview-code-body">' + renderCodeBlock(codeText, codeLines, info.ext) + '</div>';
      bindCodeScroll(panel, codeLines);
    }
  } else if (info.type === 'image') {
    panel.innerHTML = head + '<div class="preview-image"><p class="fp-empty">' + escapeHTML(t('common:loading')) + '</p></div>';
    try {
      const blob = await api.readFileRaw(projectId, relPath);
      var wrap = panel.querySelector('.preview-image');
      if (wrap) wrap.innerHTML = '<img src="' + URL.createObjectURL(blob) + '" alt="">';
    } catch (e) {
      panel.innerHTML = head + '<p class="fp-empty">' + escapeHTML(t('project-detail:files.imageFailed')) + '</p>';
    }
  } else {
    panel.innerHTML = head + '<p class="fp-empty">' +
      escapeHTML(t('project-detail:files.previewUnavailable', { ext: info.ext || '?' })) +
      '<br>' + escapeHTML(t('project-detail:files.openExternal')) + '</p>';
  }

  panel.querySelectorAll('[data-act]').forEach(function(btn) {
    btn.addEventListener('click', async function() {
      if (btn.dataset.act === 'editor') { showEditorMenu(btn, projectId, relPath); return; }
      try {
        const r = await api.openPath(projectId, relPath, btn.dataset.act);
        showToast(r.message || t('project-detail:toast.opened'));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      }
    });
  });

}


function openProjectFileInBrowser(projectId, relPath) {
  api.openPath(projectId, relPath, 'browser').then(function(r) {
    showToast((r && r.message) || t('project-detail:toast.openedInBrowser'));
  }).catch(function(err) {
    showToast(getErrorMessage(err, t, t('project-detail:toast.browserFailed')), true);
  });
}

function showFilesContextMenu(e, items) {
  e.preventDefault();
  e.stopPropagation();
  var old = document.querySelector('.context-menu');
  if (old) old.remove();
  var menu = document.createElement('div');
  menu.className = 'context-menu';
  var closing = false;
  function close(immediate) {
    document.removeEventListener('click', close);
    document.removeEventListener('keydown', onKey);
    if (immediate === true) { menu.remove(); return; }
    if (closing) return;
    closing = true;
    menu.classList.add('closing');
    setTimeout(function() { menu.remove(); }, 140);
  }
  items.forEach(function(it) {
    if (it.separator) {
      var s = document.createElement('div');
      s.className = 'context-menu-separator';
      menu.appendChild(s);
      return;
    }
    var el = document.createElement('div');
    el.className = 'context-menu-item' + (it.danger ? ' danger' : '');
    el.innerHTML = (it.icon ? svgIcon(it.icon, 'sm') + ' ' : '') + escapeHTML(it.label);
    el.addEventListener('click', function(ev) {
      ev.stopPropagation();
      close();
      it.action();
    });
    menu.appendChild(el);
  });
  menu.style.left = Math.min(e.clientX, window.innerWidth - 240) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - items.length * 40 - 20) + 'px';
  document.body.appendChild(menu);
  function onKey(ev) { if (ev.key === 'Escape') close(); }
  setTimeout(function() {
    document.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
  }, 0);
}

// Индекс использования файлов в заметках и задачах чеклиста
function fileUsageIndex(proj) {
  var acc = { noteUpload: {}, notePath: {}, checkUpload: {}, checkPath: {} };
  function scan(list, tag) {
    (list || []).forEach(function(item) {
      parseAttachments(item && item.attachments).forEach(function(a) {
        if (a.kind === 'upload') acc[tag + 'Upload'][a.id] = true;
        else if (a.kind === 'path') acc[tag + 'Path'][a.path] = true;
      });
    });
  }
  scan(proj.notes, 'note');
  scan(proj.checklist, 'check');
  return acc;
}

function usageBadgesHTML(map, note, check) {
  var h = '';
  if (map) h += '<span class="usage-badge usage-map" title="' + escapeHTML(t('project-detail:files.onMap')) + '">' + svgIcon('mindmap', 'sm') + '</span>';
  if (note) h += '<span class="usage-badge usage-note" title="' + escapeHTML(t('project-detail:files.inNote')) + '">' + svgIcon('note', 'sm') + '</span>';
  if (check) h += '<span class="usage-badge usage-check" title="' + escapeHTML(t('project-detail:files.inTask')) + '">' + svgIcon('check', 'sm') + '</span>';
  return h ? '<span class="file-badges">' + h + '</span>' : '';
}

function applyRowUsageBadges(row) {
  var existing = row.querySelector('.file-badges');
  if (existing) existing.remove();
  var html = usageBadgesHTML(
    row.dataset.usageMap === '1',
    row.dataset.usageNote === '1',
    row.dataset.usageCheck === '1'
  );
  if (html) row.insertAdjacentHTML('beforeend', html);
}

function setRowMapBadge(row, on) {
  row.dataset.usageMap = on ? '1' : '';
  applyRowUsageBadges(row);
}

async function toggleMapFile(proj, entry) {
  var list = parseMindmapFiles(proj.mindmap_files);
  var added = entry.kind === 'upload' ? toggleUploadFile(list, entry.id) : togglePathFile(list, entry.path);
  try {
    await api.updateProject(proj.id, { mindmap_files: JSON.stringify(list) });
    proj.mindmap_files = JSON.stringify(list);

    // Обновляем индикатор «на карте» в списке/дереве
    if (entry.kind === 'upload') {
      var urow = document.querySelector('.uploaded-file-row[data-file-id="' + entry.id + '"]');
      if (urow) setRowMapBadge(urow, added);
    } else {
      document.querySelectorAll('#fileTree .tree-row[data-type="file"]').forEach(function(r) {
        if (r.dataset.path === entry.path) setRowMapBadge(r, added);
      });
    }

    showToast(t(added ? 'project-detail:toast.fileAddedToMap' : 'project-detail:toast.fileRemovedFromMap'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function deleteUploadedFile(proj, fileId, name) {
  const { openModal } = await import('./modal.js');
  var body = '<p>' + escapeHTML(t('project-detail:modal.deleteFile.body', { name: name })) + '</p>' +
    '<div class="form-row">' +
      '<button class="btn btn-secondary modal-close-x">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
      '<button class="btn btn-danger" id="modalSaveBtn">' + escapeHTML(t('project-detail:action.delete')) + '</button>' +
    '</div>';
  openModal(t('project-detail:modal.deleteFile.title'), body, async function() {
    try {
      await api.deleteFile(proj.id, fileId);
      await refreshDetail();
      showToast(t('project-detail:toast.fileDeleted'));
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
    }
    return true;
  });
}

function bindAttachmentChips() {
  document.querySelectorAll('.attach-chip').forEach(chip => {
    chip.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (chip.dataset.kind === 'upload') {
        if (chip.dataset.url) window.open(chip.dataset.url, '_blank');
      } else if (chip.dataset.kind === 'path') {
        var p = chip.dataset.path || '';
        openAttachmentPreview(store.currentProjectId, p, p.split('/').pop());
      }
    });
  });
}

function openAttachmentPreview(projectId, relPath, name) {
  var existing = document.getElementById('attachPreviewOverlay');
  if (existing) existing.remove();

  var overlay = document.createElement('div');
  overlay.className = 'attach-preview-overlay';
  overlay.id = 'attachPreviewOverlay';
  overlay.innerHTML =
    '<div class="attach-preview-card">' +
      '<div class="attach-preview-bar">' +
        '<span class="attach-preview-title">' + fileIcon(name || relPath, 'sm') + ' ' + escapeHTML(name || relPath) + '</span>' +
        '<button type="button" class="btn btn-icon attach-preview-close">' + svgIcon('x', 'sm') + '</button>' +
      '</div>' +
      '<div class="file-preview attach-preview-body"><p class="fp-empty">' + escapeHTML(t('common:loading')) + '</p></div>' +
    '</div>';
  document.body.appendChild(overlay);

  var onKey = function(e) { if (e.key === 'Escape') close(); };
  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  }
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('click', function(e) { if (e.target === overlay) close(); });
  overlay.querySelector('.attach-preview-close').addEventListener('click', close);

  var panel = overlay.querySelector('.attach-preview-body');
  api.readFile(projectId, relPath)
    .then(function(info) { renderFilePreview(panel, projectId, relPath, name || relPath, info, { hideName: true }); })
    .catch(function(err) { panel.innerHTML = '<p class="fp-empty">' + escapeHTML(getErrorMessage(err, t, t('common:actions.error'))) + '</p>'; });
}

function setupFilesResizer() {
  var layout = document.getElementById('filesLayout');
  var resizer = document.getElementById('filesResizer');
  var tree = document.getElementById('fileTree');
  if (!layout || !resizer || !tree) return;

  var clampWidth = function(px) {
    var total = layout.getBoundingClientRect().width;
    var divider = resizer.offsetWidth || 10;
    var max = Math.max(FILES_TREE_MIN_WIDTH, total - FILES_PREVIEW_MIN_WIDTH - divider);
    return Math.min(Math.max(px, FILES_TREE_MIN_WIDTH), max);
  };

  var setWidth = function(px, persist) {
    var width = clampWidth(px);
    layout.style.setProperty('--file-tree-w', Math.round(width) + 'px');
    if (persist) saveFilesTreeWidth(width);
    return width;
  };

  var saved = loadFilesTreeWidth();
  if (saved) setWidth(saved, false);

  var dragging = false;
  var startX = 0;
  var startWidth = 0;
  var lastWidth = saved || tree.getBoundingClientRect().width;

  var stopDrag = function() {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
    document.body.classList.remove('files-resizing');
    saveFilesTreeWidth(lastWidth);
  };

  resizer.addEventListener('pointerdown', function(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    startX = e.clientX;
    startWidth = tree.getBoundingClientRect().width;
    lastWidth = startWidth;
    resizer.classList.add('dragging');
    document.body.classList.add('files-resizing');
    try { resizer.setPointerCapture(e.pointerId); } catch (err) {}
  });

  resizer.addEventListener('pointermove', function(e) {
    if (!dragging) return;
    lastWidth = setWidth(startWidth + (e.clientX - startX), false);
  });

  resizer.addEventListener('pointerup', stopDrag);
  resizer.addEventListener('pointercancel', stopDrag);
  resizer.addEventListener('lostpointercapture', stopDrag);

  resizer.addEventListener('dblclick', function() {
    try { localStorage.removeItem(FILES_TREE_WIDTH_KEY); } catch (e) {}
    layout.style.removeProperty('--file-tree-w');
  });

  resizer.addEventListener('keydown', function(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    var step = e.shiftKey ? 60 : 20;
    lastWidth = setWidth(tree.getBoundingClientRect().width + (e.key === 'ArrowRight' ? step : -step), true);
  });

  var onResize = function() {
    if (!layout.isConnected) {
      window.removeEventListener('resize', onResize);
      return;
    }
    if (layout.style.getPropertyValue('--file-tree-w')) {
      setWidth(tree.getBoundingClientRect().width, false);
    }
  };
  window.addEventListener('resize', onResize);
}

function bindFilesTab(proj) {
  stopFilesWatch();
  setupFilesResizer();

  var pick = document.getElementById('btnPickFolder');
  if (pick) pick.addEventListener('click', async () => {
    const bridge = window.nexhub;
    if (!bridge || typeof bridge.pickFolder !== 'function') {
      // В браузере нативного диалога нет — оставляем старый выбор папки.
      const { openFolderPicker } = await import('./folder-picker.js');
      openFolderPicker(proj.id, proj.folder_path || '', async () => {
        clearLastFile(proj.id);
        await refreshDetail();
      });
      return;
    }
    let selected = null;
    try {
      selected = await bridge.pickFolder(proj.folder_path || '');
    } catch (err) {
      showToast(t('project-detail:toast.pickFolderFailed'));
      return;
    }
    if (!selected) return;
    try {
      await api.setFolder(proj.id, selected);
      clearLastFile(proj.id);
      showToast(t('project-detail:toast.folderUpdated'));
      await refreshDetail();
    } catch (err) {
      showToast(getErrorMessage(err, t, t('project-detail:toast.folderSaveFailed')));
    }
  });

  var openVs = document.getElementById('btnOpenVscode');
  if (openVs) openVs.addEventListener('click', function() { showEditorMenu(openVs, proj.id, ''); });

  var openExplorer = document.getElementById('btnOpenExplorer');
  if (openExplorer) openExplorer.addEventListener('click', async () => {
    try { const r = await api.openPath(proj.id, '', 'explorer'); showToast(r.message || t('project-detail:toast.opened')); }
    catch (err) { showToast(getErrorMessage(err, t, t('common:actions.error')), true); }
  });

  // ПКМ по загруженным файлам
  document.querySelectorAll('.uploaded-file-row').forEach(function(row) {
    row.addEventListener('contextmenu', function(e) {
      var fileId = parseInt(row.dataset.fileId);
      var file = (proj.files || []).filter(function(x) { return x.id === fileId; })[0];
      if (!file) return;
      var onMap = hasUploadFile(parseMindmapFiles(proj.mindmap_files), fileId);
      var items = [
        { label: t(onMap ? 'project-detail:menu.removeFromMap' : 'project-detail:menu.addToMap'), icon: 'mindmap',
          action: function() { toggleMapFile(proj, { kind: 'upload', id: fileId }); } },
        { label: t('project-detail:menu.openInNewTab'), icon: 'external-link',
          action: function() { window.open('/uploads/files/' + file.filename, '_blank'); } }
      ];
      if (isHtmlExt(file.original_name)) {
        items.push({ label: t('project-detail:menu.openInBrowser'), icon: 'globe',
          action: function() {
            api.openUploadInBrowser('/uploads/files/' + file.filename).then(function(ok) {
              showToast(ok ? t('project-detail:toast.openedInBrowser') : t('project-detail:toast.browserFailed'), !ok);
            }).catch(function() {
              showToast(t('project-detail:toast.browserFailed'), true);
            });
          } });
      }
      items.push({ separator: true });
      items.push({ label: t('project-detail:action.delete'), icon: 'trash', danger: true,
        action: function() { deleteUploadedFile(proj, fileId, file.original_name); } });
      showFilesContextMenu(e, items);
    });
  });

  // ПКМ по файлам из папки проекта
  var treeEl = document.getElementById('fileTree');
  if (treeEl && !treeEl.dataset.ctxBound) {
    treeEl.dataset.ctxBound = '1';
    treeEl.addEventListener('contextmenu', function(e) {
      var row = e.target.closest && e.target.closest('.tree-row');
      if (!row || row.dataset.type !== 'file') return;
      var path = row.dataset.path;
      var nameEl = row.querySelector('.tree-name');
      var name = nameEl ? nameEl.textContent : path;
      var onMap = hasPathFile(parseMindmapFiles(proj.mindmap_files), path);
      var items = [
        { label: t(onMap ? 'project-detail:menu.removeFromMap' : 'project-detail:menu.addToMap'), icon: 'mindmap',
          action: function() { toggleMapFile(proj, { kind: 'path', path: path }); } },
        { label: t('project-detail:menu.open'), icon: 'external-link',
          action: function() { openFilePathPreview(proj.id, path); } }
      ];
      if (isHtmlExt(name) || isHtmlExt(path)) {
        items.push({ label: t('project-detail:menu.openInBrowser'), icon: 'globe',
          action: function() { openProjectFileInBrowser(proj.id, path); } });
      }
      showFilesContextMenu(e, items);
    });
  }

  // Дерево: ленивая загрузка, восстановление последнего файла и переход из Mind Map
  if (proj.folder_path) {
    fileTreeAttach(proj);
  } else if (store.pendingFilePreview) {
    store.pendingFilePreview = null;
  }
}

// Автообновление дерева файлов: следим за папкой проекта и подгружаем
// изменения без кнопки «Обновить».
function treeSignature(entries) {
  return JSON.stringify((entries || []).map(function(e) {
    return [e.name, e.type, e.hasChildren ? 1 : 0, e.size || 0];
  }));
}

function stopFilesWatch() {
  if (filesWatch.timer) clearInterval(filesWatch.timer);
  filesWatch.timer = null;
  filesWatch.projectId = null;
  filesWatch.busy = false;
}

function startFilesWatch(projectId) {
  stopFilesWatch();
  if (!projectId || !document.getElementById('fileTree')) return;
  filesWatch.projectId = projectId;
  filesWatch.timer = setInterval(function() {
    var tree = document.getElementById('fileTree');
    if (!tree || !tree.isConnected) { stopFilesWatch(); return; }
    if (document.hidden || filesWatch.busy) return;
    filesWatch.busy = true;
    refreshFileTree(projectId).catch(function() {}).then(function() {
      filesWatch.busy = false;
    });
  }, FILES_WATCH_INTERVAL);
}

async function refreshFileTree(projectId) {
  var container = document.getElementById('fileTree');
  if (!container || !container.isConnected) return;
  var st = fileTreeState;
  if (st.projectId !== projectId) return;

  if (!st.rootLoaded) {
    await fileTreeInit(projectId);
    if (fileTreeState === st) fileTreeRender(projectId);
    return;
  }

  // Проверяем корень и все уже загруженные папки (как и раньше — только их).
  var paths = [''];
  st.dirs.forEach(function(_entries, path) {
    if (path !== '') paths.push(path);
  });

  var changed = false;
  for (var i = 0; i < paths.length; i++) {
    var path = paths[i];
    var data;
    try {
      data = await api.getFileTree(projectId, path);
    } catch (err) {
      if (path === '') return; // папка проекта недоступна — ждём следующего тика
      continue;
    }
    if (fileTreeState !== st) return;
    var sig = treeSignature(data.entries);
    if (st.sigs.get(path) !== sig) {
      st.sigs.set(path, sig);
      st.dirs.set(path, data.entries || []);
      changed = true;
    }
  }

  if (!changed) return;
  st.rowsDirty = true;
  fileTreeRender(projectId);
}
