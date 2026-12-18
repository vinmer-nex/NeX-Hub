import auth from './auth.js';
import api from './api.js';
import store from './store.js';
import { $, showToast } from './utils/dom.js';
import { renderHeader, bindHeaderEvents, updateRuntimeSection, updateApiPresence } from './components/header.js';
import { refreshActiveRuns } from './script-runtime.js';
import { refreshApiPresence } from './api-presence.js';
import { renderLoginScreen, rerenderLogin } from './components/login.js';
import { renderProjectList } from './components/project-list.js';
import { renderProjectDetail, clearDetailCache } from './components/project-detail.js';
import { renderDashboard } from './components/dashboard.js';
import { renderCalendar } from './components/calendar.js';
import { renderKanban } from './components/kanban.js';
import { renderSettings } from './components/settings.js';
import { renderUpdateBanner, initUpdates } from './components/update.js';
import { loadSvgIcons } from './icons.js';
import { applyAppearance, getVisibleProjectTabs } from './appearance.js';
import security from './security.js';
import { initHotkeys } from './hotkeys.js';
import { initNotifications, loadNotifications } from './notifications.js';
import { initI18n, t, onLanguageChanged } from './i18n/runtime.mjs';

window.store = store;

// Смена языка приходит из main-процесса. Каталоги к этому моменту уже
// подменены адаптером, поэтому достаточно перерисовать текущий экран:
// store хранит проект, вкладку, поиск и фильтры, а модалки живут вне #app.
onLanguageChanged(function () {
  try {
    if (!auth.isLoggedIn()) {
      // Экран входа перерисовывается отдельно: он сохраняет режим, введённые
      // поля, фокус и позицию курсора.
      rerenderLogin();
      return;
    }
    const currentScroll = document.querySelector('.app-main');
    const scrollTop = currentScroll ? currentScroll.scrollTop : 0;
    Promise.resolve(render()).then(function () {
      const nextScroll = document.querySelector('.app-main');
      if (nextScroll && scrollTop) nextScroll.scrollTop = scrollTop;
    }).catch(function (error) {
      console.error('language re-render failed:', error);
    });
  } catch (error) {
    console.error('language re-render failed:', error);
  }
});

window.addEventListener('nexhub:script-runtime-changed', function() {
  updateRuntimeSection();
});

window.addEventListener('nexhub:api-presence-changed', function() {
  updateApiPresence();
});

// Сверяем список запущенных скриптов при возврате в окно — на случай пропущенных событий.
window.addEventListener('focus', function() {
  if (!auth.isLoggedIn()) return;
  refreshActiveRuns();
  loadNotifications();
});

// Навигация из меню трея: «Открыть консоль» и «Настройки».
export async function navigateFromDesktop(payload) {
  if (!payload || !auth.isLoggedIn()) return;

  if (payload.view === 'detail' && payload.projectId) {
    store.currentProjectId = payload.projectId;
    store.currentView = 'detail';
    store.currentDetailTab = payload.tab || 'notes';
    store.pendingDetailTab = payload.tab || null;
    store.pendingScriptId = payload.scriptId || null;
    store.searchQuery = '';
    await render();
    return;
  }

  if (payload.view === 'settings') {
    store.currentView = 'settings';
    store.currentProjectId = null;
    if (payload.tab) store.currentSettingsTab = payload.tab;
    await render();
    return;
  }

  if (payload.view) {
    store.currentView = payload.view;
    store.currentProjectId = null;
    await render();
  }
}

if (window.nexhub && typeof window.nexhub.onNavigate === 'function') {
  window.nexhub.onNavigate(function(payload) {
    navigateFromDesktop(payload);
  });
}

// Запись из быстрого захвата уже сохранена в базе — обновляем открытый экран,
// чтобы она сразу появилась в заметках или чек-листе.
if (window.nexhub && typeof window.nexhub.onQuickCaptureSaved === 'function') {
  window.nexhub.onQuickCaptureSaved(async function(saved) {
    if (!auth.isLoggedIn() || !saved) return;

    const projectName = saved.projectName || 'NeX Hub';
    const toastText = saved.kind === 'task'
      ? t('shell:quickCapture.savedTask', { projectName })
      : t('shell:quickCapture.savedNote', { projectName });
    showToast(toastText);

    try {
      await loadProjects();
    } catch (e) { /* список проектов обновится при следующем рендере */ }

    // Детальную карточку не перерисовываем: в ней может быть несохранённый
    // текст. Запись появится при следующем открытии вкладки.
    if (store.currentView !== 'detail') {
      await render();
    }
  });
}

let firstInitDone = false;

async function init() {
  // Язык и каталоги — до первой отрисовки рабочего интерфейса.
  await initI18n();
  const loadingText = document.getElementById('loading-text');
  if (loadingText) loadingText.textContent = t('system:app.loading');

  loadSvgIcons();
  applyAppearance();
  initUpdates();
  initHotkeys(handleHotkeyAction);
  initNotifications();
  document.addEventListener('keydown', handleKeydown);

  // Окно стартует параллельно с бэкендом — дожидаемся регистрации IPC.
  await api.whenReady();

  const isFirstInit = !firstInitDone;
  firstInitDone = true;

  const ok = await auth.checkSession();
  if (ok) {
    await security.load();

    // Данные грузим параллельно, но экран остаётся экраном загрузки:
    // если включён PIN, сначала показываем окно блокировки и только
    // после разблокировки отрисовываем проекты.
    const projectsPromise = loadProjects();
    if (store.hasPin && isFirstInit) await security.lockNow();
    await projectsPromise;

    await refreshActiveRuns();
    await refreshApiPresence();
    await loadNotifications();
    if (window.nexhub && window.nexhub.notifications && window.nexhub.notifications.check) {
      try { await window.nexhub.notifications.check(); } catch (e) { /* напоминания не критичны */ }
      await loadNotifications();
    }
    await render();
    security.startIdleWatch();
  } else {
    renderLoginScreen();
  }

  const loading = $('#loading-screen');
  if (loading) loading.style.display = 'none';
}

async function loadProjects() {
  try {
    var params = {};
    if (store.sortOrder) params.sort = store.sortOrder;
    var results = await Promise.all([
      api.getProjects(params),
      (async function() {
        // Загружаем удалённые проекты для корзины
        try {
          return await api.getProjects({ deleted: 'true' });
        } catch (e) {
          return null;
        }
      })(),
      (async function() {
        try {
          return await api.getFolders();
        } catch (e) {
          return null;
        }
      })()
    ]);
    var data = results[0];
    var trashData = results[1];
    var foldersData = results[2];
    store.projects = data.projects;
    store.trashProjects = trashData ? trashData.projects : [];
    store.folders = foldersData && foldersData.folders ? foldersData.folders : [];
    if (store.currentFolderId && !store.folders.some(function(f) { return f.id === store.currentFolderId; })) {
      store.currentFolderId = null;
    }
  } catch (err) {
    console.error('Ошибка загрузки проектов:', err);
  }
}

async function render() {
  const app = $('#app');
  if (!app) return;

  // Перед заменой DOM сохраняем камеру Mind Map и снимаем его слушатели,
  // чтобы они не оставались висеть после ухода с вкладки.
  var mmMod = window._mindmapModule;
  if (mmMod && typeof mmMod.unmountMindMap === 'function') {
    try { mmMod.unmountMindMap(); } catch (e) {}
  }

  if (store.currentView !== 'detail') clearDetailCache();

  const prevActive = document.activeElement;
  const prevId = prevActive && prevActive.id ? prevActive.id : null;
  const prevSelStart = prevActive && prevActive.selectionStart != null ? prevActive.selectionStart : null;
  const prevSelEnd = prevActive && prevActive.selectionEnd != null ? prevActive.selectionEnd : null;

  const headerHTML = renderHeader();
  let contentHTML = '';

  switch (store.currentView) {
    case 'list':
      contentHTML = renderProjectList();
      break;
    case 'detail':
      contentHTML = await renderProjectDetail();
      break;
    case 'dashboard':
      contentHTML = await renderDashboard();
      break;
    case 'calendar':
      contentHTML = renderCalendar();
      break;
    case 'kanban':
      contentHTML = await renderKanban(); 
      break;
    case 'settings':
      contentHTML = renderSettings();
      break;
  }

  app.innerHTML = `
    <div class="app-shell">
      ${headerHTML}
      <main class="app-main">
        ${renderUpdateBanner()}
        <div class="container">${contentHTML}</div>
      </main>
    </div>
  `;

  if (prevId) {
    const el = document.getElementById(prevId);
    if (el && el.focus && el !== document.activeElement) {
      el.focus();
      if (prevSelStart != null && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(prevSelStart, prevSelEnd != null ? prevSelEnd : prevSelStart); } catch (e) {}
      }
    }
  }

  bindHeaderEvents();
}

function clickById(id) {
  const el = document.getElementById(id);
  if (el) el.click();
}

function focusActiveSearch() {
  let id = '';
  if (store.currentView === 'list') id = 'searchInput';
  else if (store.currentView === 'kanban') id = 'kbSearch';
  else if (store.currentView === 'calendar') id = 'calSearch';
  else if (store.currentView === 'detail') {
    if (store.currentDetailTab === 'notes') id = 'notesSearch';
    else if (store.currentDetailTab === 'checklist') id = 'checklistSearch';
    else if (store.currentDetailTab === 'activity') id = 'activitySearch';
    else if (store.currentDetailTab === 'mindmap') id = 'mmSearch';
  }
  const input = id ? document.getElementById(id) : null;
  if (!input) return;
  input.focus();
  if (typeof input.select === 'function') input.select();
}

function hotkeyGoBack() {
  const selectors = ['#btnGoBack', '#btnSettingsBack', '#calBackToList', '#btnBackToList', '#btnExitTrash', '#btnExitArchive'];
  for (let i = 0; i < selectors.length; i++) {
    const el = document.querySelector(selectors[i]);
    if (el) { el.click(); return; }
  }
  if (store.currentView === 'settings') clickById('btnList');
}

async function openProjectAction(tab, buttonId) {
  if (store.currentView !== 'detail' || !store.currentProjectId) return;
  if (getVisibleProjectTabs().indexOf(tab) === -1) {
    showToast(t('shell:detail.tabHidden'), true);
    return;
  }
  if (store.currentDetailTab !== tab) {
    store.currentDetailTab = tab;
    await render();
  }
  // Даём bindDetailEvents() из project-detail.js повесить обработчики.
  setTimeout(function() {
    const btn = document.getElementById(buttonId);
    if (btn) btn.click();
  }, 0);
}

function handleHotkeyAction(id) {
  switch (id) {
    case 'new-project':
      clickById('btnCreate');
      break;
    case 'save-form': {
      const overlays = document.querySelectorAll('.modal-overlay');
      const top = overlays[overlays.length - 1];
      const save = top ? top.querySelector('#modalSaveBtn') : null;
      if (save) save.click();
      break;
    }
    case 'focus-search':
      focusActiveSearch();
      break;
    case 'open-settings':
      clickById('btnSettings');
      break;
    case 'toggle-sidebar':
      clickById('btnSidebarToggle');
      break;
    case 'go-projects':
      clickById('btnList');
      break;
    case 'go-dashboard':
      clickById('btnDashboard');
      break;
    case 'go-calendar':
      clickById('btnCalendar');
      break;
    case 'go-kanban':
      clickById('btnKanban');
      break;
    case 'go-back':
      hotkeyGoBack();
      break;
    case 'new-note':
      openProjectAction('notes', 'btnAddNote');
      break;
    case 'new-task':
      openProjectAction('checklist', 'btnAddChecklist');
      break;
    case 'new-version':
      openProjectAction('versions', 'btnAddVersion');
      break;
    case 'new-comment':
      openProjectAction('comments', 'btnAddComment');
      break;
  }
}

function handleKeydown(e) {
  if (e.key !== 'Escape') return;

  // Если открыта модалка, её собственный обработчик закроет верхнее окно.
  if (document.querySelector('.modal-overlay')) return;

  if (store.selectionMode) {
    store.selectionMode = false;
    store.selectedIds = [];
    render();
    return;
  }
  if (store.currentView !== 'list') {
    store.currentView = 'list';
    store.currentProjectId = null;
    render();
  }
}

export { render, loadProjects, store };
export default init;

document.addEventListener('DOMContentLoaded', init);