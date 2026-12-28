import store from '../store.js';
import CONFIG from '../config.js';
import api from '../api.js';
import { svgIcon, escapeHTML, formatDate, formatDateShort, formatDateAbsolute, formatDateFull, showToast, projectAvatar } from '../utils/dom.js';
import { highlightText } from '../utils/format.js';
import { initHoverTooltips } from '../utils/hover-tooltip.js';
import { isProjectPinned, isProjectFavorite } from '../utils/pins.js';
import { renderNotificationButton, bindNotificationButton } from '../notifications.js';
import { renderUpdateButton } from './update.js';
import { t, format, has } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

var searchTimer = null;

// Стабильные значения статусов → ключи каталога. Русские подписи из
// CONFIG.STATUS_LABELS в данных и разметке не используются.
var STATUS_KEYS = {
  active: 'common:status.active',
  paused: 'common:status.paused',
  done: 'common:status.done',
  archive: 'common:status.archive'
};

function statusLabel(status) {
  var key = STATUS_KEYS[status];
  return key ? t(key) : (status || '');
}

export function renderProjectList() {
  var projects = getFilteredProjects();
  var allTags = getAllTags();
  var currentFolder = getCurrentFolder();

  if (projects.length === 0 && !store.searchQuery && !store.filterTag && !store.filterFavorite && !store.filterStatus && !store.filterPriority && !store.showTrash && !store.showArchive && !store.currentFolderId) {
    var emptyHTML = renderEmptyState();
    setTimeout(function() { bindListEvents(); }, 0);
    return emptyHTML;
  }

  var html = '';

  if (store.showTrash) {
    html += '<button class="detail-back" id="btnExitTrash">' + svgIcon('chevron-left', 'sm') + ' ' + escapeHTML(t('projects:head.backToProjects')) + '</button>';
    html += '<div class="trash-head">';
    html += '<span class="trash-head-icon">' + svgIcon('trash') + '</span>';
    html += '<div>';
    html += '<h2 class="trash-head-title">' + escapeHTML(t('projects:head.trashTitle')) + '</h2>';
    html += '<p class="trash-head-sub">' + escapeHTML(t('projects:head.trashSubtitle')) + '</p>';
    html += '</div>';
    html += '</div>';
  } else if (store.showArchive) {
    html += '<button class="detail-back" id="btnExitArchive">' + svgIcon('chevron-left', 'sm') + ' ' + escapeHTML(t('projects:head.backToProjects')) + '</button>';
    html += '<div class="trash-head archive-head">';
    html += '<span class="trash-head-icon archive-head-icon">' + svgIcon('archive') + '</span>';
    html += '<div>';
    html += '<h2 class="trash-head-title">' + escapeHTML(t('projects:head.archiveTitle')) + '</h2>';
    html += '<p class="trash-head-sub">' + escapeHTML(t('projects:head.archiveSubtitle')) + '</p>';
    html += '</div>';
    html += '</div>';
  } else if (currentFolder) {
    var folderVisibleCount = (currentFolder.projectIds || []).filter(function(id) {
      for (var pi = 0; pi < store.projects.length; pi++) {
        if (store.projects[pi].id === id && !store.projects[pi].deleted_at && store.projects[pi].status !== 'archive') return true;
      }
      return false;
    }).length;
    html += '<button class="detail-back" id="btnExitFolder">' + svgIcon('chevron-left', 'sm') + ' ' + escapeHTML(t('projects:head.allProjects')) + '</button>';
    html += '<div class="folder-view-head">';
    html += '<span class="folder-view-icon" style="color:' + escapeHTML(currentFolder.color || '#0071e3') + '">' + svgIcon('folder') + '</span>';
    html += '<div class="folder-view-text">';
    html += '<h2 class="folder-view-title">' + escapeHTML(currentFolder.name) + '</h2>';
    html += '<p class="folder-view-sub">' + escapeHTML(t('projects:folder.count', { count: folderVisibleCount })) + '</p>';
    html += '</div>';
    html += '<div class="folder-view-actions">';
    html += '<button class="btn btn-sm btn-secondary" id="folderAddProjectsBtn">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('projects:folder.addProjects')) + '</button>';
    html += '<button class="btn-icon" id="folderMoreBtn" title="' + escapeHTML(t('projects:folder.actionsTitle')) + '">' + svgIcon('ellipsis') + '</button>';
    html += '</div>';
    html += '</div>';
  }

  if (store.selectionMode) {
    html += renderSelectionBar();
  } else {
    html += '<div class="toolbar">';
    html += '<div class="toolbar-left">';
    html += '<div class="search-wrapper">';
    html += '<span class="search-icon">' + svgIcon('search', 'sm') + '</span>';
    html += '<input class="search-input" type="text" placeholder="' + escapeHTML(t('projects:search.placeholder')) + '" value="' + escapeHTML(store.searchQuery) + '" id="searchInput">';
    if (store.searchQuery) {
      html += '<button type="button" class="search-clear visible" id="searchClear">' + svgIcon('x', 'sm') + '</button>';
    }
    html += '</div>';
    html += '<button class="sort-btn" id="sortBtn">' + svgIcon('chevron-down', 'sm') + ' ' + escapeHTML(getSortLabel()) + '</button>';
    html += '<button class="view-btn ' + (store.filterFavorite ? 'active' : '') + '" id="favoriteFilterBtn">' + svgIcon(store.filterFavorite ? 'star-filled' : 'star', 'sm') + ' ' + escapeHTML(t('projects:filters.favorite')) + '</button>';
    if (!store.showArchive && store.filterStatus) {
      html += '<button class="view-btn active" id="clearStatusFilter" title="' + escapeHTML(t('projects:filters.clearStatus')) + '">' + escapeHTML(statusLabel(store.filterStatus)) + ' ' + svgIcon('x', 'sm') + '</button>';
    }
    if (store.filterPriority) {
      html += '<button class="view-btn active" id="clearPriorityFilter" title="' + escapeHTML(t('projects:filters.clearPriority')) + '">' + escapeHTML(String(store.filterPriority).toUpperCase()) + ' ' + svgIcon('x', 'sm') + '</button>';
    }
    html += '</div>';
    html += '<div class="toolbar-right">';
    html += '<span id="projectsCount" style="font-size:12px;color:var(--text-tertiary)">' + escapeHTML(projectsCountLabel(projects.length)) + '</span>';
    html += renderUpdateButton();
    html += renderNotificationButton();
    if (!store.showTrash && !store.showArchive) {
      html += '<button class="btn-icon" id="btnSaveFile" data-hover-tip="' + escapeHTML(t('projects:toolbar.saveTooltip')) + '" aria-label="' + escapeHTML(t('projects:toolbar.saveTooltip')) + '">' + svgIcon('save') + '</button>';
    }
    if (store.hasPin) {
      html += '<button class="btn-icon" id="btnLockNow" data-hover-tip="' + escapeHTML(t('projects:toolbar.lock')) + '" aria-label="' + escapeHTML(t('projects:toolbar.lock')) + '">' + svgIcon('lock') + '</button>';
    }
    html += '</div>';
    html += '</div>';
  }

  if (!store.showTrash && !store.selectionMode && allTags.length > 0) {
    html += '<div class="tags-bar">';
    html += '<span class="tags-bar-label">' + escapeHTML(t('projects:tags.label')) + '</span>';
    html += '<div class="tags-bar-scroll">';
    for (var i = 0; i < allTags.length; i++) {
      var tag = allTags[i];
      var activeClass = store.filterTag === tag ? ' active' : '';
      var count = 0;
      for (var j = 0; j < store.projects.length; j++) {
        var tp = store.projects[j];
        if (tp.deleted_at) continue;
        if (currentFolder && !store.showArchive && !store.showTrash && (currentFolder.projectIds || []).indexOf(tp.id) === -1) continue;
        if (store.showArchive ? tp.status !== 'archive' : tp.status === 'archive') continue;
        if ((tp.tags || []).indexOf(tag) !== -1) count++;
      }
      html += '<span class="tag-chip' + activeClass + '" data-tag="' + escapeHTML(tag) + '">' + escapeHTML(tag) + '<span class="tag-count">' + format.formatNumber(count) + '</span></span>';
    }
    if (store.filterTag) {
      html += '<span class="tag-chip" style="border-color:var(--red);color:var(--red)" id="clearTagFilter">✕ ' + escapeHTML(t('projects:tags.clear')) + '</span>';
    }
    html += '</div>';
    html += '</div>';
  }

  html += '<div id="projectsResults">' + renderResults(projects) + '</div>';

  setTimeout(function() { bindListEvents(); }, 0);

  return html;
}

function renderResults(projects) {
  var html = '';
  if (projects.length === 0) {
    html += '<div class="empty-state">';
    if (store.showTrash) {
      html += '<p class="empty-state-text empty-state-text-lg">' + escapeHTML(t('projects:empty.trash')) + '</p>';
    } else if (store.showArchive) {
      var hasArchiveFilters = store.searchQuery || store.filterTag || store.filterFavorite || store.filterPriority;
      html += '<p class="empty-state-text empty-state-text-lg">' + escapeHTML(hasArchiveFilters ? t('projects:empty.notFound') : t('projects:empty.archiveEmpty')) + '</p>';
      if (hasArchiveFilters) {
        html += '<button class="btn btn-sm btn-secondary" id="clearAllFilters">' + escapeHTML(t('projects:empty.resetFilters')) + '</button>';
      }
    } else if (store.currentFolderId) {
      var hasFolderFilters = store.searchQuery || store.filterTag || store.filterFavorite || store.filterPriority || store.filterStatus;
      if (hasFolderFilters) {
        html += '<p class="empty-state-text empty-state-text-lg">' + escapeHTML(t('projects:empty.notFound')) + '</p>';
        html += '<button class="btn btn-sm btn-secondary" id="clearAllFilters">' + escapeHTML(t('projects:empty.resetFilters')) + '</button>';
      } else {
        html += '<p class="empty-state-text empty-state-text-lg">' + escapeHTML(t('projects:empty.folderEmpty')) + '</p>';
        html += '<button class="btn btn-sm btn-secondary" id="folderEmptyAdd">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('projects:folder.addProjects')) + '</button>';
      }
    } else {
      html += '<p class="empty-state-text">' + escapeHTML(t('projects:empty.notFound')) + '</p>';
      html += '<button class="btn btn-sm btn-secondary" id="clearAllFilters">' + escapeHTML(t('projects:empty.resetFilters')) + '</button>';
    }
    html += '</div>';
  } else {
    html += '<div class="projects-grid">';
    for (var k = 0; k < projects.length; k++) {
      html += renderProjectCard(projects[k]);
    }
    html += '</div>';
  }
  return html;
}

function applySearch() {
  var projects = getFilteredProjects();
  var results = document.getElementById('projectsResults');
  if (results) {
    results.innerHTML = renderResults(projects);
    bindResultEvents();
  }
  var count = document.getElementById('projectsCount');
  if (count) count.textContent = projectsCountLabel(projects.length);
  var clear = document.getElementById('searchClear');
  if (store.searchQuery && !clear) {
    var wrap = document.querySelector('.search-wrapper');
    if (wrap) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-clear visible';
      btn.id = 'searchClear';
      btn.innerHTML = svgIcon('x', 'sm');
      wrap.appendChild(btn);
    }
  } else if (!store.searchQuery && clear) {
    clear.remove();
  }
}

function onSearchClear() {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  store.searchQuery = '';
  var input = document.getElementById('searchInput');
  if (input) {
    input.value = '';
    input.focus();
  }
  applySearch();
}

function renderSelectionBar() {
  var count = store.selectedIds.length;
  var list = store.showTrash ? store.trashProjects : getFilteredProjects();
  var total = list.length;
  var allSelected = total > 0 && count === total;
  var disabled = count === 0 ? ' disabled' : '';

  var html = '';
  html += '<div class="selection-bar">';
  html += '<div class="selection-info">';
  html += '<span class="selection-badge">' + format.formatNumber(count) + '</span> <span>' + escapeHTML(t('projects:selection.selected')) + '</span>';
  html += '</div>';
  html += '<div class="selection-actions">';
  html += '<button class="btn btn-sm btn-secondary" id="selectAllBtn">' + escapeHTML(allSelected ? t('projects:selection.deselectAll') : t('projects:selection.selectAll')) + '</button>';

  if (store.showTrash) {
    html += '<button class="btn btn-sm btn-secondary" id="bulkRestoreBtn"' + disabled + '>' + svgIcon('undo', 'sm') + ' ' + escapeHTML(t('projects:selection.restore')) + '</button>';
    html += '<button class="btn btn-sm btn-danger" id="bulkDeleteBtn"' + disabled + '>' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('projects:selection.deleteForever')) + '</button>';
  } else if (store.showArchive) {
    html += '<button class="btn btn-sm btn-secondary" id="bulkUnarchiveBtn"' + disabled + '>' + svgIcon('undo', 'sm') + ' ' + escapeHTML(t('projects:selection.unarchive')) + '</button>';
    html += '<button class="btn btn-sm btn-danger" id="bulkTrashBtn"' + disabled + '>' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('projects:selection.toTrash')) + '</button>';
  } else {
    html += '<select class="form-select selection-status" id="bulkStatus"' + disabled + '>';
    html += '<option value="">' + escapeHTML(t('projects:selection.changeStatus')) + '</option>';
    html += '<option value="active">' + escapeHTML(t('common:status.active')) + '</option>';
    html += '<option value="paused">' + escapeHTML(t('common:status.paused')) + '</option>';
    html += '<option value="done">' + escapeHTML(t('common:status.done')) + '</option>';
    html += '<option value="archive">' + escapeHTML(t('common:status.archive')) + '</option>';
    html += '</select>';
    html += '<button class="btn btn-sm btn-secondary" id="bulkFolderBtn"' + disabled + '>' + svgIcon('folder', 'sm') + ' ' + escapeHTML(t('projects:selection.toFolder')) + '</button>';
    html += '<button class="btn btn-sm btn-danger" id="bulkTrashBtn"' + disabled + '>' + svgIcon('trash', 'sm') + ' ' + escapeHTML(t('projects:selection.toTrash')) + '</button>';
  }

  html += '<button class="btn btn-sm btn-tertiary" id="cancelSelection">' + escapeHTML(t('projects:selection.cancel')) + '</button>';
  html += '</div></div>';
  return html;
}

function renderNow() {
  import('../app.js').then(function(m) { m.render(); });
}

function toggleSelected(id) {
  var i = store.selectedIds.indexOf(id);
  if (i === -1) store.selectedIds.push(id);
  else store.selectedIds.splice(i, 1);
  if (store.selectedIds.length === 0) {
    exitSelection();
    return;
  }
  renderNow();
}

function exitSelection() {
  store.selectionMode = false;
  store.selectedIds = [];
  renderNow();
}

function toggleSelectAll() {
  var list = store.showTrash ? store.trashProjects : getFilteredProjects();
  var ids = list.map(function(p) { return p.id; });
  var allSelected = ids.length > 0 && ids.every(function(id) { return store.selectedIds.indexOf(id) !== -1; });
  if (allSelected) {
    exitSelection();
    return;
  }
  store.selectedIds = ids;
  renderNow();
}

async function reloadList(keepTrash, keepArchive) {
  var app = await import('../app.js');
  await app.loadProjects();
  store.showTrash = !!keepTrash;
  store.showArchive = !!keepArchive;
  store.selectionMode = false;
  store.selectedIds = [];
  app.render();
}

async function bulkChangeStatus(status) {
  var ids = store.selectedIds.slice();
  if (!ids.length) return;
  try {
    for (var i = 0; i < ids.length; i++) {
      await api.updateProject(ids[i], { status: status });
    }
    await reloadList(false, store.showArchive);
    showToast(t('projects:toast.statusChanged', { count: ids.length }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function bulkUnarchive() {
  var ids = store.selectedIds.slice();
  if (!ids.length) return;
  try {
    for (var i = 0; i < ids.length; i++) {
      var proj = store.projects.find(function(p) { return p.id === ids[i]; });
      var prev = proj && proj.archived_from;
      var status = (prev && prev !== 'archive' && CONFIG.STATUSES.indexOf(prev) !== -1) ? prev : 'active';
      await api.updateProject(ids[i], { status: status });
    }
    await reloadList(false, true);
    showToast(t('projects:toast.unarchived', { count: ids.length }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function bulkMoveToTrash() {
  var ids = store.selectedIds.slice();
  if (!ids.length) return;
  var { requirePassword } = await import('../security.js');
  if (!(await requirePassword(t('projects:bulkTrash.prompt')))) return;
  var body = '<p>' + escapeHTML(t('projects:bulkTrash.body', { count: ids.length })) + '</p>' +
    '<div class="form-row">' +
    '<button class="btn btn-secondary modal-close-x">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
    '<button class="btn btn-danger" id="modalSaveBtn">' + escapeHTML(t('projects:bulkTrash.confirm')) + '</button>' +
    '</div>';
  import('./modal.js').then(function(m) {
    m.openModal(escapeHTML(t('projects:bulkTrash.title')), body, async function() {
      try {
        for (var i = 0; i < ids.length; i++) {
          await api.deleteProject(ids[i]);
        }
        await reloadList(false, store.showArchive);
        showToast(t('projects:toast.movedToTrash', { count: ids.length }));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      }
      return true;
    });
  });
}

async function bulkRestore() {
  var ids = store.selectedIds.slice();
  if (!ids.length) return;
  try {
    for (var i = 0; i < ids.length; i++) {
      await api.deleteProject(ids[i]);
    }
    await reloadList(true, false);
    showToast(t('projects:toast.restored', { count: ids.length }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function bulkPermanentDelete() {
  var ids = store.selectedIds.slice();
  if (!ids.length) return;
  var { requirePassword } = await import('../security.js');
  if (!(await requirePassword(t('projects:bulkDelete.prompt')))) return;
  var body = '<p>' + escapeHTML(t('projects:bulkDelete.body', { count: ids.length })) + '</p>' +
    '<p style="font-size:12px;color:var(--text-secondary)">' + escapeHTML(t('projects:bulkDelete.warning')) + '</p>' +
    '<div class="form-row">' +
    '<button class="btn btn-secondary modal-close-x">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
    '<button class="btn btn-danger" id="modalSaveBtn">' + escapeHTML(t('projects:bulkDelete.confirm')) + '</button>' +
    '</div>';
  import('./modal.js').then(function(m) {
    m.openModal(escapeHTML(t('projects:bulkDelete.title')), body, async function() {
      try {
        for (var i = 0; i < ids.length; i++) {
          await api.deleteProject(ids[i], true);
        }
        await reloadList(true, false);
        showToast(t('projects:toast.deleted', { count: ids.length }));
      } catch (err) {
        showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      }
      return true;
    });
  });
}

function bindSelectionEvents() {
  var selectAllBtn = document.getElementById('selectAllBtn');
  if (selectAllBtn) selectAllBtn.addEventListener('click', toggleSelectAll);

  var cancel = document.getElementById('cancelSelection');
  if (cancel) cancel.addEventListener('click', exitSelection);

  var bulkStatus = document.getElementById('bulkStatus');
  if (bulkStatus) bulkStatus.addEventListener('change', function() {
    if (bulkStatus.value) bulkChangeStatus(bulkStatus.value);
  });

  var bulkUnarchiveBtn = document.getElementById('bulkUnarchiveBtn');
  if (bulkUnarchiveBtn) bulkUnarchiveBtn.addEventListener('click', bulkUnarchive);

  var bulkTrashBtn = document.getElementById('bulkTrashBtn');
  if (bulkTrashBtn) bulkTrashBtn.addEventListener('click', bulkMoveToTrash);

  var bulkFolderBtn = document.getElementById('bulkFolderBtn');
  if (bulkFolderBtn) {
    bulkFolderBtn.addEventListener('click', function() {
      var ids = store.selectedIds.slice();
      if (!ids.length) return;
      import('./folders.js').then(function(m) { m.openBulkFoldersModal(ids); });
    });
  }

  var bulkRestoreBtn = document.getElementById('bulkRestoreBtn');
  if (bulkRestoreBtn) bulkRestoreBtn.addEventListener('click', bulkRestore);

  var bulkDeleteBtn = document.getElementById('bulkDeleteBtn');
  if (bulkDeleteBtn) bulkDeleteBtn.addEventListener('click', bulkPermanentDelete);
}

function bindSaveButton() {
  var saveBtn = document.getElementById('btnSaveFile');
  if (saveBtn) {
    saveBtn.addEventListener('click', function(e) {
      e.preventDefault();
      import('../utils/data-io.js').then(function(m) { m.saveProjectsToFile(); });
    });
    saveBtn.addEventListener('contextmenu', function(e) {
      e.preventDefault();
      import('../utils/data-io.js').then(function(m) { m.importProjectsFromFile(); });
    });
  }

  var lockBtn = document.getElementById('btnLockNow');
  if (lockBtn) {
    lockBtn.addEventListener('click', function(e) {
      e.preventDefault();
      import('../security.js').then(function(m) { m.lockNow(); });
    });
  }
}

function bindListEvents() {
  if (store.selectionMode) bindSelectionEvents();
  bindSaveButton();
  bindNotificationButton();
  var searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', function(e) {
      store.searchQuery = e.target.value;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(function() {
        searchTimer = null;
        applySearch();
      }, 120);
    });
  }
  var searchWrap = document.querySelector('.search-wrapper');
  if (searchWrap) {
    searchWrap.addEventListener('mousedown', function(e) {
      if (e.target.closest && e.target.closest('.search-clear')) e.preventDefault();
    });
    searchWrap.addEventListener('click', function(e) {
      if (e.target.closest && e.target.closest('.search-clear')) onSearchClear();
    });
  }

  var sortBtn = document.getElementById('sortBtn');
  if (sortBtn) {
    sortBtn.addEventListener('click', function() {
      var orders = ['newest', 'oldest', 'name', 'deadline'];
      var idx = orders.indexOf(store.sortOrder);
      store.sortOrder = orders[(idx + 1) % orders.length];
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var favBtn = document.getElementById('favoriteFilterBtn');
  if (favBtn) {
    favBtn.addEventListener('click', function() {
      store.filterFavorite = !store.filterFavorite;
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var clearStatus = document.getElementById('clearStatusFilter');
  if (clearStatus) {
    clearStatus.addEventListener('click', function() {
      store.filterStatus = '';
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var clearPriority = document.getElementById('clearPriorityFilter');
  if (clearPriority) {
    clearPriority.addEventListener('click', function() {
      store.filterPriority = '';
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var tagsScroll = document.querySelector('.tags-bar-scroll');
  if (tagsScroll) {
    tagsScroll.addEventListener('wheel', function(e) {
      if (tagsScroll.scrollWidth <= tagsScroll.clientWidth) return;
      if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      tagsScroll.scrollLeft += e.deltaY;
    }, { passive: false });
  }

  var tagChips = document.querySelectorAll('.tag-chip[data-tag]');
  for (var i = 0; i < tagChips.length; i++) {
    (function(chip) {
      chip.addEventListener('click', function() {
        var tag = chip.dataset.tag;
        store.filterTag = store.filterTag === tag ? '' : tag;
        import('../app.js').then(function(m) { m.render(); });
      });
    })(tagChips[i]);
  }

  var clearTag = document.getElementById('clearTagFilter');
  if (clearTag) {
    clearTag.addEventListener('click', function() {
      store.filterTag = '';
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var btnExitTrash = document.getElementById('btnExitTrash');
  if (btnExitTrash) {
    btnExitTrash.addEventListener('click', function() {
      store.showTrash = false;
      store.showArchive = false;
      store.searchQuery = '';
      store.selectionMode = false;
      store.selectedIds = [];
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var btnExitArchive = document.getElementById('btnExitArchive');
  if (btnExitArchive) {
    btnExitArchive.addEventListener('click', function() {
      store.showArchive = false;
      store.searchQuery = '';
      store.filterTag = '';
      store.filterFavorite = false;
      store.filterPriority = '';
      store.selectionMode = false;
      store.selectedIds = [];
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var btnExitFolder = document.getElementById('btnExitFolder');
  if (btnExitFolder) {
    btnExitFolder.addEventListener('click', function() {
      store.currentFolderId = null;
      store.searchQuery = '';
      store.filterTag = '';
      store.filterFavorite = false;
      store.filterPriority = '';
      store.filterStatus = '';
      store.selectionMode = false;
      store.selectedIds = [];
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var folderAddBtn = document.getElementById('folderAddProjectsBtn');
  var folderEmptyAdd = document.getElementById('folderEmptyAdd');
  var openFolderProjects = function() {
    if (!store.currentFolderId) return;
    import('./folders.js').then(function(m) {
      m.openFolderProjectsModal(store.currentFolderId);
    });
  };
  if (folderAddBtn) folderAddBtn.addEventListener('click', openFolderProjects);
  if (folderEmptyAdd) folderEmptyAdd.addEventListener('click', openFolderProjects);

  var folderMoreBtn = document.getElementById('folderMoreBtn');
  if (folderMoreBtn) {
    folderMoreBtn.addEventListener('click', function(e) {
      var folderId = store.currentFolderId;
      if (!folderId) return;
      import('./context-menu.js').then(function(menu) {
        menu.showMenu(e, [
          { label: t('projects:folder.rename'), icon: 'edit', action: function() {
            import('./folders.js').then(function(m) { m.openEditFolderModal(folderId); });
          } },
          { separator: true },
          { label: t('projects:folder.delete'), icon: 'trash', danger: true, action: function() {
            import('./folders.js').then(function(m) { m.openDeleteFolderModal(folderId); });
          } }
        ]);
      });
    });
  }

  bindResultEvents();
}

function bindResultEvents() {
  initHoverTooltips();
  var clearAll = document.getElementById('clearAllFilters');
  if (clearAll) {
    clearAll.addEventListener('click', function() {
      store.filterTag = '';
      store.filterFavorite = false;
      store.filterStatus = '';
      store.filterPriority = '';
      store.searchQuery = '';
      import('../app.js').then(function(m) { m.render(); });
    });
  }

  var cards = document.querySelectorAll('.project-card');
  for (var j = 0; j < cards.length; j++) {
    (function(card) {
      card.addEventListener('click', function() {
        var id = card.dataset.id;
        if (!id) return;
        if (store.selectionMode) {
          toggleSelected(id);
          return;
        }
        if (!store.showTrash) {
          store.currentProjectId = id;
          store.currentView = 'detail';
          store.currentDetailTab = 'notes';
          import('../app.js').then(function(m) { m.render(); });
        }
      });

      card.addEventListener('dragstart', function(e) {
        var id = card.dataset.id;
        if (!id || !e.dataTransfer) return;
        var ids = (store.selectionMode && store.selectedIds.indexOf(id) !== -1 && store.selectedIds.length)
          ? store.selectedIds.slice()
          : [id];
        e.dataTransfer.effectAllowed = 'copy';
        try {
          e.dataTransfer.setData('application/x-nexhub-projects', JSON.stringify(ids));
        } catch (err) { /* */ }
        e.dataTransfer.setData('text/plain', ids.join(','));
        card.classList.add('dragging');
      });

      card.addEventListener('dragend', function() {
        card.classList.remove('dragging');
      });

      card.addEventListener('contextmenu', function(e) {
        e.preventDefault();
        e.stopPropagation();
        var id = card.dataset.id;
        if (id) {
          import('./context-menu.js').then(function(m) { m.showContextMenu(e, id); });
        }
        return false;
      });
    })(cards[j]);
  }

  var templates = document.querySelectorAll('.template-card');
  for (var k = 0; k < templates.length; k++) {
    (function(card) {
      card.addEventListener('click', function() {
        var id = card.dataset.id || '';
        var rawName = card.dataset.name || '';
        var rawDesc = card.dataset.desc || '';
        var labels = templateLabels({ id: id, name: rawName, description: rawDesc });
        var name = labels.name;
        var description = labels.description;
        var tags = card.dataset.tags;
        var status = card.dataset.status;
        if (name) {
          import('../api.js').then(function(apiModule) {
            apiModule.default.createProject({
              name: name,
              description: description,
              tags: tags ? tags.split(',').map(function(t) { return t.trim(); }) : [],
              status: status
            }).then(function() {
              import('../app.js').then(function(m) {
                m.loadProjects().then(function() { m.render(); });
              });
              showToast(t('projects:toast.templateCreated'));
            }).catch(function(err) {
              console.error(err);
            });
          });
        }
      });
    })(templates[k]);
  }

  var emptyBtn = document.getElementById('emptyCreateBtn');
  if (emptyBtn) {
    emptyBtn.addEventListener('click', function() {
      import('./modal.js').then(function(modal) {
        import('../app.js').then(function(app) {
          modal.openCreateProjectModal(function() {
            app.loadProjects().then(function() { app.render(); });
          });
        });
      });
    });
  }
}

export function renderProjectCard(proj) {
  var logoHTML = projectAvatar(proj);
  var stats = proj.stats || {};

  // В списке проектов заметки и чеклист приходят только числами (stats),
  // а после открытия карточки в store может лежать подробный объект с массивами.
  var notesCount = Array.isArray(proj.notes)
    ? proj.notes.length
    : (typeof stats.notes === 'number' ? stats.notes : 0);

  var checklistDone = 0;
  var checklistTotal = 0;
  if (Array.isArray(proj.checklist)) {
    checklistTotal = proj.checklist.length;
    for (var i = 0; i < proj.checklist.length; i++) {
      if (proj.checklist[i].done) checklistDone++;
    }
  } else {
    checklistDone = typeof stats.checklistDone === 'number' ? stats.checklistDone : 0;
    checklistTotal = typeof stats.checklistTotal === 'number' ? stats.checklistTotal : 0;
  }

  var over = proj.deadline && new Date(proj.deadline) < new Date();
  var latestVersion = proj.latestVersion || null;
  var pinned = isProjectPinned(proj);
  var favorite = isProjectFavorite(proj);

  var trashClass = store.showTrash ? ' trashed' : '';
  var archiveClass = store.showArchive ? ' archived' : '';
  var selected = store.selectionMode && store.selectedIds.indexOf(proj.id) !== -1;
  var selectClasses = store.selectionMode ? ' selectable' : '';
  if (selected) selectClasses += ' selected';
  var dragAttr = (!store.showTrash && !store.showArchive) ? ' draggable="true"' : '';

  var html = '';
  html += '<div class="project-card ' + (favorite ? 'favorite' : '') + (pinned ? ' pinned' : '') + trashClass + archiveClass + selectClasses + '" data-id="' + proj.id + '"' + dragAttr + '>';
  html += '<div class="card-color-bar" style="background:' + (proj.color || CONFIG.COLORS[0]) + '"></div>';
  if (store.selectionMode) {
    html += '<span class="card-check">' + (selected ? svgIcon('check', 'sm') : '') + '</span>';
  }
  if (pinned) {
    html += '<span class="card-pin" title="' + escapeHTML(t('projects:card.pinned')) + '">' + svgIcon('pin-filled', 'sm') + '</span>';
  }
  html += '<div class="card-top">';
  html += '<div class="card-logo">' + logoHTML + '</div>';
  html += '<div class="card-info">';
  html += '<h3>' + highlightText(proj.name || t('common:untitled'), store.searchQuery) + '</h3>';
  html += '<div class="card-desc">' + highlightText(proj.description || t('projects:card.noDescription'), store.searchQuery) + '</div>';
  html += '</div></div>';
  html += '<div class="card-meta">';
  html += '<span class="badge badge-default">' + escapeHTML(statusLabel(proj.status)) + '</span>';
  if (store.showArchive && proj.archived_at) {
    html += '<span class="badge badge-default" title="' + escapeHTML(t('projects:card.archiveDate')) + '">' + svgIcon('archive', 'sm') + ' ' + escapeHTML(formatDateShort(proj.archived_at)) + '</span>';
  }
  if (proj.priority) {
    html += '<span class="priority-badge priority-' + proj.priority + '">' + escapeHTML(String(proj.priority).toUpperCase()) + '</span>';
  }
  if (latestVersion) {
    html += '<span class="badge badge-accent">' + svgIcon('git-branch', 'sm') + ' v' + escapeHTML(String(latestVersion)) + '</span>';
  }
  if (notesCount > 0) {
    html += '<span class="badge badge-accent">' + svgIcon('note', 'sm') + ' ' + format.formatNumber(notesCount) + '</span>';
  }
  if (checklistTotal > 0) {
    html += '<span class="badge ' + (checklistDone === checklistTotal ? 'badge-success' : 'badge-default') + '">' + svgIcon('check', 'sm') + ' ' + format.formatNumber(checklistDone) + '/' + format.formatNumber(checklistTotal) + '</span>';
  }
  if (proj.deadline) {
    html += '<span class="badge ' + (over ? 'badge-danger' : '') + '">' + svgIcon('clock', 'sm') + ' ' + escapeHTML(formatDate(proj.deadline)) + '</span>';
  }
  if (proj.tags) {
    for (var j = 0; j < proj.tags.length; j++) {
      html += '<span class="badge badge-default">' + escapeHTML(proj.tags[j]) + '</span>';
    }
  }
  var createdTip = escapeHTML(t('projects:card.created', { date: formatDateFull(proj.created_at) }));
  html += '<span class="card-created" data-hover-tip="' + createdTip + '" aria-label="' + createdTip + '">' + escapeHTML(formatDateAbsolute(proj.created_at)) + '</span>';
  html += '</div></div>';

  return html;
}

function templateLabels(tpl) {
  var id = tpl && tpl.id ? String(tpl.id) : '';
  var prefix = id.indexOf('builtin:') === 0 ? 'builtins:' + id.slice('builtin:'.length) + '.' : '';
  var nameKey = prefix ? prefix + 'name' : '';
  var descKey = prefix ? prefix + 'description' : '';
  return {
    name: nameKey && has(nameKey) ? t(nameKey) : (tpl && tpl.name) || '',
    description: descKey && has(descKey) ? t(descKey) : (tpl && tpl.description) || ''
  };
}

function renderEmptyState() {
  var html = '';
  html += '<div class="empty-state">';
  html += '<div class="empty-top-actions">';
  html += renderUpdateButton();
  html += renderNotificationButton();
  html += '<button class="btn-icon empty-save" id="btnSaveFile" data-hover-tip="' + escapeHTML(t('projects:toolbar.saveTooltip')) + '" aria-label="' + escapeHTML(t('projects:toolbar.saveTooltip')) + '">' + svgIcon('save') + '</button>';
  if (store.hasPin) {
    html += '<button class="btn-icon empty-lock" id="btnLockNow" data-hover-tip="' + escapeHTML(t('projects:toolbar.lock')) + '" aria-label="' + escapeHTML(t('projects:toolbar.lock')) + '">' + svgIcon('lock') + '</button>';
  }
  html += '</div>';
  html += '<div class="empty-icon">' + svgIcon('layers', 'xl') + '</div>';
  html += '<h2>' + escapeHTML(t('projects:empty.noProjects')) + '</h2>';
  html += '<p style="margin-bottom:20px">' + escapeHTML(t('projects:empty.noProjectsHint')) + '</p>';
  html += '<button class="btn btn-primary" id="emptyCreateBtn">' + svgIcon('plus', 'sm') + ' ' + escapeHTML(t('projects:empty.createProject')) + '</button>';
  html += '<div class="templates-grid" style="margin-top:24px">';
  for (var i = 0; i < CONFIG.DEFAULT_TEMPLATES.length; i++) {
    var tpl = CONFIG.DEFAULT_TEMPLATES[i];
    var tplLabels = templateLabels(tpl);
    html += '<div class="template-card" data-id="' + escapeHTML(tpl.id || '') + '" data-name="' + escapeHTML(tpl.name) + '" data-desc="' + escapeHTML(tpl.description) + '" data-tags="' + (tpl.tags || []).join(',') + '" data-status="' + tpl.status + '">';
    html += '<strong>' + escapeHTML(tplLabels.name) + '</strong>';
    html += '<p>' + escapeHTML(tplLabels.description) + '</p>';
    html += '</div>';
  }
  html += '</div></div>';
  return html;
}

function getFilteredProjects() {
  var source;
  if (store.showTrash) {
    source = store.trashProjects;
  } else if (store.showArchive) {
    source = store.projects.filter(function(p) { return !p.deleted_at && p.status === 'archive'; });
  } else {
    source = store.projects.filter(function(p) { return !p.deleted_at && p.status !== 'archive'; });
  }

  if (store.currentFolderId && !store.showTrash && !store.showArchive) {
    var folder = getCurrentFolder();
    var allowedIds = {};
    (folder && folder.projectIds ? folder.projectIds : []).forEach(function(id) {
      allowedIds[id] = true;
    });
    source = source.filter(function(p) { return !!allowedIds[p.id]; });
  }

  var filtered = [];

  for (var i = 0; i < source.length; i++) {
    filtered.push(source[i]);
  }

  if (store.searchQuery) {
    var q = store.searchQuery.toLowerCase();
    filtered = filtered.filter(function(p) {
      if ((p.name || '').toLowerCase().indexOf(q) !== -1) return true;
      if ((p.description || '').toLowerCase().indexOf(q) !== -1) return true;
      if (p.tags) {
        for (var j = 0; j < p.tags.length; j++) {
          if (p.tags[j].toLowerCase().indexOf(q) !== -1) return true;
        }
      }
      return false;
    });
  }

  if (!store.showTrash && store.filterTag) {
    filtered = filtered.filter(function(p) {
      return p.tags && p.tags.indexOf(store.filterTag) !== -1;
    });
  }

  if (!store.showTrash && store.filterFavorite) {
    filtered = filtered.filter(function(p) { return isProjectFavorite(p); });
  }

  if (!store.showTrash && !store.showArchive && store.filterStatus) {
    filtered = filtered.filter(function(p) { return (p.status || 'active') === store.filterStatus; });
  }

  if (!store.showTrash && store.filterPriority) {
    filtered = filtered.filter(function(p) { return p.priority === store.filterPriority; });
  }

  // ===== ИСПРАВЛЕННАЯ СОРТИРОВКА =====
  if (store.sortOrder === 'newest') {
    filtered.sort(function(a, b) {
      var ad = store.showArchive ? (a.archived_at || a.created_at) : a.created_at;
      var bd = store.showArchive ? (b.archived_at || b.created_at) : b.created_at;
      return new Date(bd) - new Date(ad);
    });
  } else if (store.sortOrder === 'oldest') {
    filtered.sort(function(a, b) {
      var ad = store.showArchive ? (a.archived_at || a.created_at) : a.created_at;
      var bd = store.showArchive ? (b.archived_at || b.created_at) : b.created_at;
      return new Date(ad) - new Date(bd);
    });
  } else if (store.sortOrder === 'name') {
    filtered.sort(function(a, b) {
      return format.compare(a.name || '', b.name || '');
    });
  } else if (store.sortOrder === 'deadline') {
    filtered.sort(function(a, b) {
      // Сначала проекты без дедлайна (в конец)
      if (!a.deadline && !b.deadline) return 0;
      if (!a.deadline) return 1;
      if (!b.deadline) return -1;
      return new Date(a.deadline) - new Date(b.deadline);
    });
  } else {
    // По умолчанию — новые
    filtered.sort(function(a, b) {
      var ad = store.showArchive ? (a.archived_at || a.created_at) : a.created_at;
      var bd = store.showArchive ? (b.archived_at || b.created_at) : b.created_at;
      return new Date(bd) - new Date(ad);
    });
  }

  // Закреплённые проекты всегда сверху (в архиве закрепление не влияет).
  // В папке учитываем её собственные закрепления, а не общий список.
  if (!store.showArchive) {
    filtered.sort(function(a, b) {
      return (isProjectPinned(b) ? 1 : 0) - (isProjectPinned(a) ? 1 : 0);
    });
  }

  return filtered;
}

function getCurrentFolder() {
  if (!store.currentFolderId) return null;
  var folders = store.folders || [];
  for (var i = 0; i < folders.length; i++) {
    if (folders[i].id === store.currentFolderId) return folders[i];
  }
  return null;
}

function getAllTags() {
  var tagSet = {};
  var folder = getCurrentFolder();
  var allowed = null;
  if (store.currentFolderId && !store.showTrash && !store.showArchive) {
    allowed = {};
    (folder && folder.projectIds ? folder.projectIds : []).forEach(function(id) { allowed[id] = true; });
  }
  for (var i = 0; i < store.projects.length; i++) {
    var p = store.projects[i];
    if (p.deleted_at) continue;
    if (allowed && !allowed[p.id]) continue;
    if (store.showArchive ? p.status !== 'archive' : p.status === 'archive') continue;
    if (p.tags) {
      for (var j = 0; j < p.tags.length; j++) {
        tagSet[p.tags[j]] = true;
      }
    }
  }
  var tags = format.sort(Object.keys(tagSet));
  return tags;
}

function projectsCountLabel(n) {
  if (store.currentFolderId && !store.showTrash && !store.showArchive) return t('projects:count.inFolder', { count: n });
  if (store.showArchive) return t('projects:count.inArchive', { count: n });
  return t('projects:count.all', { count: n });
}

function getSortLabel() {
  if (store.sortOrder === 'newest') return t('projects:sort.newest');
  if (store.sortOrder === 'oldest') return t('projects:sort.oldest');
  if (store.sortOrder === 'name') return t('projects:sort.name');
  if (store.sortOrder === 'deadline') return t('projects:sort.deadline');
  return t('projects:sort.default');
}
