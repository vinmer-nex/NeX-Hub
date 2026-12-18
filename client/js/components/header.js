import store from '../store.js';
import auth from '../auth.js';
import api from '../api.js';
import { svgIcon, userAvatar, escapeHTML, showToast, formatRelativeTime } from '../utils/dom.js';
import { getActiveRuns, getRuntimeLimit, stopActiveRun, clearActiveRuns } from '../script-runtime.js';
import { getApiPresence } from '../api-presence.js';
import { showMenu } from './context-menu.js';
import { initSidebarTooltips, hideSidebarTooltip } from '../utils/sidebar-tooltip.js';
import { closePanel as closeNotificationPanel } from '../notifications.js';
import { t, format } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

function escapeAttr(value) {
  return escapeHTML(value).replace(/"/g, '&quot;');
}

function runtimeStartedLabel(ts) {
  if (!ts) return '';
  var time = format.formatTime(ts, { fallback: '' });
  if (!time) return '';
  return t('shell:sidebar.runtime.startedAt', { time: time });
}

function renderRuntimeGroups(runs) {
  var groups = [];
  var byId = {};

  runs.forEach(function(run) {
    var projectId = String(run.projectId);
    var group = byId[projectId];
    if (!group) {
      group = { projectId: projectId, projectName: '', runs: [] };
      byId[projectId] = group;
      groups.push(group);
    }
    if (!group.projectName && run.projectName) group.projectName = run.projectName;
    group.runs.push(run);
  });

  return groups.map(function(group) {
    var project = (store.projects || []).find(function(item) {
      return String(item.id) === group.projectId;
    });
    var projectName = (project && project.name) || group.projectName || t('shell:sidebar.runtime.projectFallback');

    var rows = group.runs.map(function(run) {
      var projectAttr = escapeHTML(String(run.projectId));
      var scriptAttr = escapeHTML(String(run.scriptId));
      var scriptName = run.scriptName || t('shell:sidebar.runtime.scriptFallback');
      return '<div class="runtime-script" data-project-id="' + projectAttr + '" data-script-id="' + scriptAttr + '" role="button" tabindex="0">' +
        '<span class="runtime-dot"></span>' +
        '<span class="runtime-script-name">' + escapeHTML(scriptName) + '</span>' +
        '<span class="runtime-script-time">' + escapeHTML(runtimeStartedLabel(run.startedAt)) + '</span>' +
        '<button class="runtime-stop" type="button" data-project-id="' + projectAttr + '" data-script-id="' + scriptAttr + '">' + svgIcon('stop', 'sm') + '</button>' +
      '</div>';
    }).join('');

    return '<div class="runtime-group">' +
      '<div class="runtime-project" data-project-id="' + escapeHTML(group.projectId) + '" role="button" tabindex="0">' +
        '<span class="runtime-project-ico">' + svgIcon('folder', 'sm') + '</span>' +
        '<span class="runtime-project-name">' + escapeHTML(projectName) + '</span>' +
        '<span class="runtime-project-count">' + escapeHTML(format.formatNumber(group.runs.length)) + '</span>' +
      '</div>' +
      rows +
    '</div>';
  }).join('');
}

function renderRuntimeSection() {
  var runs = getActiveRuns();
  if (!runs.length) return '';

  var limit = getRuntimeLimit();
  var count = runs.length;
  var countLabel = limit > 0
    ? format.formatNumber(count) + '/' + format.formatNumber(limit)
    : format.formatNumber(count);
  var collapsed = store.runtimeCollapsed ? ' is-collapsed' : '';

  return '<div class="sidebar-runtime' + collapsed + '" id="sidebarRuntime">' +
    '<button class="runtime-head" id="runtimeToggle" type="button" data-tip="' + escapeAttr(t('shell:sidebar.runtime.title')) + '">' +
      '<span class="runtime-head-ico">' + svgIcon('terminal', 'sm') + '</span>' +
      '<span class="runtime-label-text">' + escapeHTML(t('shell:sidebar.runtime.label')) + '</span>' +
      '<span class="runtime-count">' + escapeHTML(countLabel) + '</span>' +
      '<span class="runtime-chevron">' + svgIcon('chevron-down', 'sm') + '</span>' +
    '</button>' +
    '<div class="runtime-groups">' + renderRuntimeGroups(runs) + '</div>' +
  '</div>' +
  '<div class="nav-sep"></div>';
}

export function updateRuntimeSection() {
  var host = document.getElementById('sidebarRuntimeHost');
  if (!host) return;
  host.innerHTML = renderRuntimeSection();
}

function apiPresenceView(presence) {
  var client = presence.clients && presence.clients.length ? presence.clients[0] : null;
  var name = (client && client.name) || t('shell:sidebar.api.localName');
  var version = client && client.version ? ' ' + client.version : '';
  var time = formatRelativeTime(presence.lastActivityAt);
  var clientLabel = name + version;
  var tip = time
    ? t('shell:sidebar.api.tooltipWithTime', { client: clientLabel, time: time })
    : t('shell:sidebar.api.tooltipNoTime', { client: clientLabel });
  return { name: name, time: time, tip: tip };
}

function renderApiPresence() {
  var presence = getApiPresence();
  if (!presence || !presence.visible) return '';

  var view = apiPresenceView(presence);

  return '<button class="sidebar-api' + (presence.active ? ' is-active' : '') + '" id="sidebarApi" type="button" data-tip="' + escapeAttr(view.tip) + '" aria-label="' + escapeAttr(view.tip) + '">' +
    '<span class="sidebar-api-dot"></span>' +
    '<span class="sidebar-api-name">' + escapeHTML(view.name) + '</span>' +
    '<span class="sidebar-api-time">' + escapeHTML(view.time) + '</span>' +
  '</button>';
}

export function updateApiPresence() {
  var host = document.getElementById('sidebarApiHost');
  if (!host) return;

  var presence = getApiPresence();
  var btn = host.querySelector('.sidebar-api');

  // Периодическое обновление времени не должно пересоздавать кнопку,
  // иначе при наведении пропадает подсказка.
  if (btn && presence && presence.visible) {
    var view = apiPresenceView(presence);

    var nameEl = btn.querySelector('.sidebar-api-name');
    var timeEl = btn.querySelector('.sidebar-api-time');
    if (nameEl) nameEl.textContent = view.name;
    if (timeEl) timeEl.textContent = view.time;
    btn.classList.toggle('is-active', !!presence.active);
    btn.setAttribute('data-tip', view.tip);
    btn.setAttribute('aria-label', view.tip);
    return;
  }

  host.innerHTML = renderApiPresence();
}

export function renderHeader() {
  if (!auth.isLoggedIn()) return '';
  // Настройки открываются на весь экран: сайдбар в этом режиме скрыт.
  if (store.currentView === 'settings') return '';

  var folderActive = !store.showTrash && !store.showArchive && !!store.currentFolderId &&
    (store.currentView === 'list' || store.currentView === 'detail');
  var activeView = folderActive
    ? 'folder'
    : (store.showTrash
      ? 'trash'
      : (store.showArchive ? 'archive' : (store.currentView === 'detail' ? 'list' : store.currentView)));
  var navClass = function(view) {
    return 'nav-item' + (activeView === view ? ' active' : '');
  };

  var collapsed = store.sidebarCollapsed;
  var archiveCount = (store.projects || []).filter(function(p) {
    return !p.deleted_at && p.status === 'archive';
  }).length;
  var trashCount = (store.trashProjects || []).length;

  var projectById = {};
  (store.projects || []).forEach(function(p) {
    if (!p.deleted_at) projectById[p.id] = p;
  });

  var foldersHTML = '';
  foldersHTML += '<div class="nav-label nav-label-row">';
  foldersHTML += '<span>' + escapeHTML(t('shell:sidebar.folders')) + '</span>';
  foldersHTML += '<button class="nav-add" id="btnAddFolder" type="button">' + svgIcon('plus', 'sm') + '</button>';
  foldersHTML += '</div>';

  var folders = store.folders || [];
  if (folders.length) {
    for (var fi = 0; fi < folders.length; fi++) {
      var folder = folders[fi];
      var folderCount = (folder.projectIds || []).filter(function(id) {
        var p = projectById[id];
        return p && p.status !== 'archive';
      }).length;
      var isActive = folderActive && store.currentFolderId === folder.id;
      foldersHTML += '<button class="nav-item folder-item' + (isActive ? ' active' : '') + '" data-folder-id="' + escapeHTML(folder.id) + '" data-tip="' + escapeHTML(folder.name) + '">';
      foldersHTML += '<span class="folder-ico" style="color:' + escapeHTML(folder.color || '#0071e3') + '">' + svgIcon('folder') + '</span>';
      foldersHTML += '<span>' + escapeHTML(folder.name) + '</span>';
      foldersHTML += '<span class="count">' + escapeHTML(format.formatNumber(folderCount)) + '</span>';
      foldersHTML += '</button>';
    }
  } else {
    foldersHTML += '<button class="nav-folder-empty" id="btnAddFolderEmpty" type="button" data-tip="' + escapeAttr(t('shell:sidebar.folder.create')) + '">' + svgIcon('plus', 'sm') + ' <span>' + escapeHTML(t('shell:sidebar.folder.create')) + '</span></button>';
  }

  var toggleTip = collapsed ? t('shell:sidebar.toggleExpand') : t('shell:sidebar.toggleCollapse');
  var archiveCountText = archiveCount ? '<span class="count">' + escapeHTML(format.formatNumber(archiveCount)) + '</span>' : '';
  var trashCountText = trashCount ? '<span class="count">' + escapeHTML(format.formatNumber(trashCount)) + '</span>' : '';

  return `
    <aside class="sidebar${collapsed ? ' collapsed' : ''}">
      <div class="sidebar-actions">
        <button class="btn btn-primary btn-block" id="btnCreate" data-tip="${escapeAttr(t('shell:sidebar.createProject'))}">
          ${svgIcon('plus', 'sm')} <span>${escapeHTML(t('shell:sidebar.createProject'))}</span>
        </button>
        <button class="sidebar-toggle" id="btnSidebarToggle" type="button" data-tip="${escapeAttr(toggleTip)}">
          ${svgIcon('panel-left', 'sm')}
        </button>
      </div>
      <nav class="nav">
        <div class="nav-label">${escapeHTML(t('shell:sidebar.nav.main'))}</div>
        <button class="${navClass('list')}" id="btnList" data-tip="${escapeAttr(t('shell:sidebar.nav.projects'))}">
          ${svgIcon('folder')} <span>${escapeHTML(t('shell:sidebar.nav.projects'))}</span>
        </button>
        <button class="${navClass('dashboard')}" id="btnDashboard" data-tip="${escapeAttr(t('shell:sidebar.nav.dashboard'))}">
          ${svgIcon('bar-chart')} <span>${escapeHTML(t('shell:sidebar.nav.dashboard'))}</span>
        </button>
        <button class="${navClass('calendar')}" id="btnCalendar" data-tip="${escapeAttr(t('shell:sidebar.nav.calendar'))}">
          ${svgIcon('calendar')} <span>${escapeHTML(t('shell:sidebar.nav.calendar'))}</span>
        </button>
        <button class="${navClass('kanban')}" id="btnKanban" data-tip="${escapeAttr(t('shell:sidebar.nav.kanban'))}">
          ${svgIcon('columns')} <span>${escapeHTML(t('shell:sidebar.nav.kanban'))}</span>
        </button>
        <button class="${navClass('archive')}" id="btnArchive" data-tip="${escapeAttr(t('shell:sidebar.nav.archive'))}">
          ${svgIcon('archive')} <span>${escapeHTML(t('shell:sidebar.nav.archive'))}</span>
          ${archiveCountText}
        </button>
        <button class="${navClass('trash')}" id="btnTrash" data-tip="${escapeAttr(t('shell:sidebar.nav.trash'))}">
          ${svgIcon('trash')} <span>${escapeHTML(t('shell:sidebar.nav.trash'))}</span>
          ${trashCountText}
        </button>
        <div class="nav-sep"></div>
        <div id="sidebarRuntimeHost">${renderRuntimeSection()}</div>
        ${foldersHTML}
      </nav>
      <div class="sidebar-foot">
        <div id="sidebarApiHost">${renderApiPresence()}</div>
        <div class="profile-wrap">
          <div class="profile-menu" role="menu">
            <button class="profile-menu-item" id="btnSettings" role="menuitem">
              ${svgIcon('settings', 'sm')} <span>${escapeHTML(t('shell:sidebar.nav.settings'))}</span>
            </button>
            <button class="profile-menu-item danger" id="btnLogout" role="menuitem">
              ${svgIcon('log-out', 'sm')} <span>${escapeHTML(t('shell:sidebar.nav.logout'))}</span>
            </button>
          </div>
          <button class="user-card" id="btnProfile">
            ${userAvatar(auth.user)}
            <span class="user-name">${escapeHTML((auth.user && auth.user.username) || t('shell:sidebar.profileFallback'))}</span>
            <span class="user-more">${svgIcon('ellipsis', 'sm')}</span>
          </button>
        </div>
      </div>
    </aside>
  `;
}

export function bindHeaderEvents() {
  initSidebarTooltips();
  hideSidebarTooltip();
  // data-tip остаётся визуальной подсказкой, aria-label — доступным именем
  // для иконочного режима, где подписи скрыты.
  document.querySelectorAll('.sidebar [data-tip]').forEach(function(el) {
    const text = el.getAttribute('data-tip');
    if (text) el.setAttribute('aria-label', text);
  });
  const btnList = document.getElementById('btnList');
  const btnDashboard = document.getElementById('btnDashboard');
  const btnCalendar = document.getElementById('btnCalendar');
  const btnKanban = document.getElementById('btnKanban');
  const btnArchive = document.getElementById('btnArchive');
  const btnTrash = document.getElementById('btnTrash');
  const btnSettings = document.getElementById('btnSettings');
  const btnLogout = document.getElementById('btnLogout');
  const btnCreate = document.getElementById('btnCreate');
  const btnSidebarToggle = document.getElementById('btnSidebarToggle');
  const btnAddFolder = document.getElementById('btnAddFolder');
  const btnAddFolderEmpty = document.getElementById('btnAddFolderEmpty');
  const apiHost = document.getElementById('sidebarApiHost');
  const folderItems = document.querySelectorAll('.folder-item[data-folder-id]');

  bindRuntimeEvents();

  if (apiHost) apiHost.addEventListener('click', () => openSettings('integrations'));

  if (btnAddFolder) btnAddFolder.addEventListener('click', openCreateFolder);
  if (btnAddFolderEmpty) btnAddFolderEmpty.addEventListener('click', openCreateFolder);

  for (const folderItem of folderItems) {
    const folderId = folderItem.dataset.folderId;
    if (!folderId) continue;

    folderItem.addEventListener('click', () => openFolder(folderId));

    folderItem.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openFolderMenu(e, folderId);
    });

    folderItem.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      folderItem.classList.add('drop-target');
    });

    folderItem.addEventListener('dragleave', () => {
      folderItem.classList.remove('drop-target');
    });

    folderItem.addEventListener('drop', async (e) => {
      e.preventDefault();
      folderItem.classList.remove('drop-target');
      const ids = readDraggedProjectIds(e);
      if (!ids.length) return;
      const { addProjectsToFolder } = await import('./folders.js');
      await addProjectsToFolder(folderId, ids);
    });
  }

  if (btnSidebarToggle) btnSidebarToggle.addEventListener('click', () => {
    store.sidebarCollapsed = !store.sidebarCollapsed;
    localStorage.setItem('sidebarCollapsed', store.sidebarCollapsed ? '1' : '0');
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.classList.toggle('collapsed', store.sidebarCollapsed);
    btnSidebarToggle.dataset.tip = store.sidebarCollapsed ? t('shell:sidebar.toggleExpand') : t('shell:sidebar.toggleCollapse');
    btnSidebarToggle.setAttribute('aria-label', btnSidebarToggle.dataset.tip);
    hideSidebarTooltip();
  });

  if (btnList) btnList.addEventListener('click', () => {
    store.showTrash = false;
    store.showArchive = false;
    store.currentFolderId = null;
    switchView('list');
  });
  if (btnDashboard) btnDashboard.addEventListener('click', () => {
    store.showTrash = false;
    store.showArchive = false;
    switchView('dashboard');
  });
  if (btnCalendar) btnCalendar.addEventListener('click', () => {
    store.showTrash = false;
    store.showArchive = false;
    switchView('calendar');
  });
  if (btnKanban) btnKanban.addEventListener('click', () => {
    store.showTrash = false;
    store.showArchive = false;
    switchView('kanban');
  });

  if (btnArchive) {
    btnArchive.addEventListener('click', async () => {
      store.showTrash = false;
      store.showArchive = true;
      store.currentFolderId = null;
      store.currentView = 'list';
      store.currentProjectId = null;
      store.filterFavorite = false;
      store.filterStatus = '';
      store.filterPriority = '';
      store.searchQuery = '';
      store.filterTag = '';
      store.selectionMode = false;
      store.selectedIds = [];
      const { render } = await import('../app.js');
      render();
    });
  }

  if (btnTrash) {
    btnTrash.addEventListener('click', async () => {
      store.showTrash = true;
      store.showArchive = false;
      store.currentFolderId = null;
      store.currentView = 'list';
      store.currentProjectId = null;
      store.filterFavorite = false;
      store.filterStatus = '';
      store.filterPriority = '';
      store.searchQuery = '';
      store.filterTag = '';
      store.selectionMode = false;
      store.selectedIds = [];
      const { render } = await import('../app.js');
      render();
    });
  }

  if (btnSettings) btnSettings.addEventListener('click', () => openSettings());

  if (btnLogout) btnLogout.addEventListener('click', () => {
    auth.logout().then(() => {
      clearActiveRuns();
      closeNotificationPanel();
      return import('./login.js').then(m => m.renderLoginScreen());
    });
  });

  if (btnCreate) btnCreate.addEventListener('click', async () => {
    const { openCreateProjectModal } = await import('./modal.js');
    const { loadProjects, render } = await import('../app.js');
    const folderId = store.currentFolderId;
    openCreateProjectModal(async (created) => {
      if (folderId && created && created.id) {
        try { await api.addProjectsToFolder(folderId, [created.id]); } catch (e) { /* */ }
      }
      await loadProjects();
      store.showTrash = false;
      store.showArchive = false;
      render();
    });
  });
}

function bindRuntimeEvents() {
  const host = document.getElementById('sidebarRuntimeHost');
  if (!host) return;

  host.addEventListener('click', function(e) {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;

    const stopBtn = target.closest('.runtime-stop');
    if (stopBtn) {
      e.preventDefault();
      e.stopPropagation();
      stopRuntimeScript(stopBtn);
      return;
    }

    const toggle = target.closest('#runtimeToggle');
    if (toggle) {
      e.preventDefault();
      if (store.sidebarCollapsed) {
        expandSidebar();
        return;
      }
      store.runtimeCollapsed = !store.runtimeCollapsed;
      localStorage.setItem('runtimeCollapsed', store.runtimeCollapsed ? '1' : '0');
      const section = document.getElementById('sidebarRuntime');
      if (section) section.classList.toggle('is-collapsed', store.runtimeCollapsed);
      return;
    }

    const scriptRow = target.closest('.runtime-script');
    if (scriptRow) {
      openRuntimeProject(scriptRow.dataset.projectId, scriptRow.dataset.scriptId);
      return;
    }

    const projectRow = target.closest('.runtime-project');
    if (projectRow) openRuntimeProject(projectRow.dataset.projectId, null);
  });

  host.addEventListener('keydown', function(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('.runtime-stop')) return;
    const row = target.closest('.runtime-script, .runtime-project');
    if (!row) return;
    e.preventDefault();
    openRuntimeProject(row.dataset.projectId, row.dataset.scriptId || null);
  });
}

async function stopRuntimeScript(button) {
  const projectId = button.dataset.projectId;
  const scriptId = button.dataset.scriptId;
  if (!projectId || !scriptId) return;

  button.classList.add('is-stopping');
  try {
    await stopActiveRun(projectId, scriptId);
    showToast(t('shell:sidebar.runtime.stopping'));
  } catch (err) {
    button.classList.remove('is-stopping');
    showToast(getErrorMessage(err, t, t('shell:sidebar.runtime.stopFailed')), true);
  }
}

function expandSidebar() {
  store.sidebarCollapsed = false;
  localStorage.setItem('sidebarCollapsed', '0');
  const sidebar = document.querySelector('.sidebar');
  if (sidebar) sidebar.classList.remove('collapsed');
  const toggle = document.getElementById('btnSidebarToggle');
  if (toggle) {
    toggle.dataset.tip = t('shell:sidebar.toggleCollapse');
    toggle.setAttribute('aria-label', t('shell:sidebar.toggleCollapse'));
  }
  hideSidebarTooltip();
}

async function openRuntimeProject(projectId, scriptId) {
  if (!projectId) return;

  store.currentProjectId = projectId;
  store.currentView = 'detail';
  store.currentDetailTab = 'scripts';
  store.pendingDetailTab = 'scripts';
  store.pendingScriptId = scriptId || null;
  store.currentFolderId = null;
  store.showTrash = false;
  store.showArchive = false;
  store.filterFavorite = false;
  store.filterStatus = '';
  store.filterPriority = '';
  store.searchQuery = '';
  store.filterTag = '';
  store.selectionMode = false;
  store.selectedIds = [];

  const { render } = await import('../app.js');
  render();
}

async function openCreateFolder() {
  const { openCreateFolderModal } = await import('./folders.js');
  openCreateFolderModal();
}

async function openFolder(folderId) {
  store.currentFolderId = folderId;
  store.currentView = 'list';
  store.currentProjectId = null;
  store.showTrash = false;
  store.showArchive = false;
  store.filterFavorite = false;
  store.filterStatus = '';
  store.filterPriority = '';
  store.searchQuery = '';
  store.filterTag = '';
  store.selectionMode = false;
  store.selectedIds = [];
  const { render } = await import('../app.js');
  render();
}

async function openFolderMenu(e, folderId) {
  const folder = (store.folders || []).find(f => f.id === folderId);
  if (!folder) return;

  const folderEl = e.target.closest('.folder-item') || document.querySelector('.folder-item[data-folder-id="' + folderId + '"]');
  const clearHighlight = () => { if (folderEl) folderEl.classList.remove('is-context-target'); };

  showMenu(e, [
    { label: t('shell:sidebar.folder.menu.open'), icon: 'folder-open', action: () => openFolder(folderId) },
    { label: t('shell:sidebar.folder.menu.rename'), icon: 'edit', action: async () => {
      const { openEditFolderModal } = await import('./folders.js');
      openEditFolderModal(folderId);
    } },
    { separator: true },
    { label: t('shell:sidebar.folder.menu.delete'), icon: 'trash', danger: true, action: async () => {
      const { openDeleteFolderModal } = await import('./folders.js');
      openDeleteFolderModal(folderId);
    } }
  ], { onClose: clearHighlight });

  document.querySelectorAll('.folder-item.is-context-target').forEach(el => el.classList.remove('is-context-target'));
  if (folderEl) folderEl.classList.add('is-context-target');
}

function readDraggedProjectIds(e) {
  if (!e.dataTransfer) return [];
  let ids = [];
  try {
    const raw = e.dataTransfer.getData('application/x-nexhub-projects');
    if (raw) ids = JSON.parse(raw);
  } catch (err) {
    ids = [];
  }
  if (!Array.isArray(ids) || !ids.length) {
    const text = e.dataTransfer.getData('text/plain') || '';
    ids = text.split(',').map(s => s.trim()).filter(Boolean);
  }
  const seen = {};
  return ids.filter(id => {
    if (!id || seen[id]) return false;
    seen[id] = true;
    return true;
  });
}

async function switchView(view) {
  store.currentView = view;
  store.currentProjectId = null;
  store.currentFolderId = null;
  store.showTrash = false;
  store.showArchive = false;
  store.selectionMode = false;
  store.selectedIds = [];
  const { render } = await import('../app.js');
  render();
}

async function openSettings(tab) {
  store.currentView = 'settings';
  store.currentProjectId = null;
  store.currentFolderId = null;
  store.showTrash = false;
  store.showArchive = false;
  store.selectionMode = false;
  store.selectedIds = [];
  if (tab) store.currentSettingsTab = tab;
  const { render } = await import('../app.js');
  render();
}
