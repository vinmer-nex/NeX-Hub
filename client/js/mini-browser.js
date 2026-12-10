/* Панель управления NeX Browser: вкладки, адресная строка, состояние страницы. */

import store from './store.js';
import { applyAppearance } from './appearance.js';

(function() {
  // Масштаб интерфейса к панели браузера не применяем: она должна совпадать
  // по высоте с областью страницы, которую выделяет Electron.
  function syncAppearance() {
    store.themeMode = localStorage.getItem('themeMode') || 'light';
    store.accent = localStorage.getItem('accent') || 'clay';
    store.corners = localStorage.getItem('corners') || 'default';
    store.density = localStorage.getItem('density') || 'default';
    store.fontFamily = localStorage.getItem('fontFamily') || 'system';
    store.uiScale = 100;
    applyAppearance();
  }

  syncAppearance();

  // Если тему/акцент поменяли в главном окне — обновляем и панель браузера.
  window.addEventListener('storage', function(e) {
    if (!e.key) return;
    if (['themeMode', 'accent', 'corners', 'density', 'uiScale', 'fontFamily'].indexOf(e.key) !== -1) {
      syncAppearance();
    }
  });

  const api = window.nexhubBrowser;

  const chromeEl = document.getElementById('mbChrome');
  const tabsEl = document.getElementById('mbTabs');
  const newTabBtn = document.getElementById('mbNewTab');
  const addr = document.getElementById('mbAddress');
  const form = document.getElementById('mbAddressForm');
  const backBtn = document.getElementById('mbBack');
  const forwardBtn = document.getElementById('mbForward');
  const reloadBtn = document.getElementById('mbReload');
  const devToolsBtn = document.getElementById('mbDevTools');
  const externalBtn = document.getElementById('mbExternal');
  const bookmarkBtn = document.getElementById('mbBookmark');
  const securityEl = document.getElementById('mbSecurity');
  const downloadsBtn = document.getElementById('mbDownloads');
  const downloadsBadge = document.getElementById('mbDownloadsBadge');
  const menuBtn = document.getElementById('mbMenu');
  const toastEl = document.getElementById('mbToast');
  const errorEl = document.getElementById('mbError');
  const newTabPage = document.getElementById('mbNewTabPage');
  const newTabTiles = document.getElementById('mbNewTabTiles');
  const newTabBookmarks = document.getElementById('mbNewTabBookmarks');
  const newTabEmpty = document.getElementById('mbNewTabEmpty');
  const findBar = document.getElementById('mbFindBar');
  const findInput = document.getElementById('mbFindInput');
  const findCount = document.getElementById('mbFindCount');
  const findPrev = document.getElementById('mbFindPrev');
  const findNext = document.getElementById('mbFindNext');
  const findClose = document.getElementById('mbFindClose');
  const zoomBtn = document.getElementById('mbZoom');
  const permissionsBtn = document.getElementById('mbPermissions');

  const ICONS = {
    secure: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2.4"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/></svg>',
    insecure: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="7.5" x2="12" y2="13"/><circle cx="12" cy="16.4" r=".9" fill="currentColor" stroke="none"/></svg>',
    local: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><polyline points="14 3 14 8 19 8"/></svg>',
    none: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18z"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><line x1="12" y1="9" x2="12" y2="13.4"/><circle cx="12" cy="17.2" r=".9" fill="currentColor" stroke="none"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="16.2" y1="16.2" x2="21" y2="21"/></svg>',
    crash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v6"/><path d="M12 16v6"/><path d="M4.9 4.9 9 9"/><path d="M15 15l4.1 4.1"/><path d="M2 12h6"/><path d="M16 12h6"/><path d="M4.9 19.1 9 15"/><path d="M15 9l4.1-4.1"/></svg>',
    offline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 1.5l21 21"/><path d="M8.5 8.6A8.4 8.4 0 0 1 12 8c4.1 0 7.6 2.5 9 6"/><path d="M5.1 10.6A9.9 9.9 0 0 0 3 14"/><path d="M8.9 14.3a5.6 5.6 0 0 1 8.4 1.6"/><circle cx="12" cy="19" r="1.3" fill="currentColor" stroke="none"/></svg>'
  };

  const ICON_AUDIBLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3v6h3.5L11 19z"/><path d="M15.2 9.6a4 4 0 0 1 0 4.8"/><path d="M18 7a7.6 7.6 0 0 1 0 10"/></svg>';
  const ICON_MUTED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6.5 9H3v6h3.5L11 19z"/><line x1="16.5" y1="9.5" x2="21" y2="14"/><line x1="21" y1="9.5" x2="16.5" y2="14"/></svg>';

  const state = {
    tabs: [],
    activeId: null,
    url: '',
    title: '',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    devTools: false,
    targetLabel: 'системном браузере',
    secure: 'none',
    bookmarked: false,
    favicon: '',
    crashed: false,
    error: null,
    certError: null,
    downloads: { count: 0, progress: 0 },
    panelOpen: false,
    panelKind: '',
    suggestItems: [],
    suggestIndex: -1,
    suggestSource: 'address',
    suggestUpdatedQuery: '',
    zoomPercent: 100,
    mediaGranted: false,
    findOpen: false
  };

  let lastActiveId = null;
  let toastTimer = null;
  let suggestTimer = null;
  let chromeRaf = 0;
  let dragTabId = null;
  let dropTarget = null;

  // Узлы вкладок переиспользуются между обновлениями состояния.
  const tabNodes = new Map();
  const failedFavicons = new Set();
  let previewTimer = null;
  let previewTabId = null;

  const tabstripEl = tabsEl.closest('.mb-tabstrip') || tabsEl;

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function(ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function displayUrl(url) {
    if (!url || url === 'about:blank' || url.indexOf('chrome-error://') === 0) return '';

    if (/^file:\/\//i.test(url)) {
      let value = url;
      try { value = decodeURIComponent(url); } catch (e) {}
      // file:///C:/dir/index.html -> C:/dir/index.html
      return value.replace(/^file:\/\//i, '').replace(/^\/([a-zA-Z]:[\\/])/, '$1');
    }

    return url;
  }

  function hostOf(url) {
    try {
      return new URL(url).host || url;
    } catch (e) {
      return String(url || '');
    }
  }

  function currentTab() {
    return state.tabs.find(function(tab) { return tab.id === state.activeId; }) || null;
  }

  function anchorRect(element) {
    const rect = element.getBoundingClientRect();
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      w: Math.round(rect.width),
      h: Math.round(rect.height)
    };
  }

  /* ============================== Вкладки ============================== */

  function tabIconKey(tab) {
    if (tab.crashed) return 'crash';
    if (tab.loading) return 'loading';
    if (tab.muted) return 'muted';
    if (tab.audible) return 'audio';
    if (tab.favicon && !failedFavicons.has(tab.favicon)) return 'favicon:' + tab.favicon;
    return 'dot';
  }

  function buildTabIcon(tab, el) {
    const key = tabIconKey(tab);
    if (el._iconKey === key) return;
    el._iconKey = key;

    let node;
    if (key === 'crash') {
      node = document.createElement('span');
      node.className = 'mb-tab-dot is-crashed';
    } else if (key === 'loading') {
      node = document.createElement('span');
      node.className = 'mb-tab-spinner';
    } else if (key === 'muted' || key === 'audio') {
      node = document.createElement('span');
      node.className = 'mb-tab-audio' + (key === 'muted' ? ' is-muted' : '');
      node.innerHTML = key === 'muted' ? ICON_MUTED : ICON_AUDIBLE;
      node.title = key === 'muted' ? 'Включить звук вкладки' : 'Выключить звук вкладки (Ctrl+M)';
    } else if (key.indexOf('favicon:') === 0) {
      node = document.createElement('img');
      node.className = 'mb-tab-favicon';
      node.alt = '';
      node.draggable = false;
      node.src = tab.favicon;
      node.addEventListener('error', function() {
        if (el._iconKey !== key) return;
        if (failedFavicons.size > 200) failedFavicons.clear();
        failedFavicons.add(tab.favicon);
        el._iconKey = '';
        buildTabIcon(tab, el);
      });
    } else {
      node = document.createElement('span');
      node.className = 'mb-tab-dot';
    }

    const current = el.querySelector('.mb-tab-favicon, .mb-tab-dot, .mb-tab-spinner, .mb-tab-audio');
    if (current) el.replaceChild(node, current);
    else el.insertBefore(node, el.firstChild);
  }

  function updateTabElement(el, tab) {
    const active = tab.id === state.activeId;
    el.classList.toggle('is-active', active);
    el.classList.toggle('is-crashed', !!(tab.crashed || tab.hasError));
    el.setAttribute('aria-selected', active ? 'true' : 'false');

    const label = tab.title || 'Новая вкладка';
    // Своя подсказка-превью уже показывает заголовок, поэтому нативную
    // подсказку вкладки убираем, чтобы они не появлялись одновременно.
    if (el.title) el.removeAttribute('title');
    if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);

    const titleEl = el.querySelector('.mb-tab-title');
    if (titleEl && titleEl.textContent !== label) titleEl.textContent = label;

    buildTabIcon(tab, el);
  }

  function createTabElement(tab) {
    const el = document.createElement('div');
    el.className = 'mb-tab';
    el.dataset.id = tab.id;
    el.setAttribute('role', 'tab');
    el.draggable = true;

    const title = document.createElement('span');
    title.className = 'mb-tab-title';
    el.appendChild(title);

    const close = document.createElement('button');
    close.className = 'mb-tab-close';
    close.type = 'button';
    close.title = 'Закрыть вкладку (Ctrl+W)';
    close.setAttribute('aria-label', 'Закрыть вкладку');
    close.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    el.appendChild(close);

    updateTabElement(el, tab);
    return el;
  }

  function renderTabs() {
    const wanted = new Set();
    state.tabs.forEach(function(tab) { wanted.add(tab.id); });

    tabNodes.forEach(function(el, id) {
      if (wanted.has(id)) return;
      el.remove();
      tabNodes.delete(id);
    });

    // Переставляем только реально смещённые узлы: полная перерисовка ленты
    // на каждое событие страницы заставляла вкладки мигать и перезагружать
    // иконки.
    let cursor = tabsEl.firstElementChild;
    state.tabs.forEach(function(tab) {
      let el = tabNodes.get(tab.id);
      if (!el) {
        el = createTabElement(tab);
        tabNodes.set(tab.id, el);
      } else {
        updateTabElement(el, tab);
      }

      if (el === cursor) {
        cursor = cursor.nextElementSibling;
      } else {
        tabsEl.insertBefore(el, cursor);
      }
    });

    if (state.activeId && state.activeId !== lastActiveId) {
      const active = tabNodes.get(state.activeId);
      if (active && typeof active.scrollIntoView === 'function') {
        active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    lastActiveId = state.activeId;

    const activeTab = currentTab();
    const title = activeTab && activeTab.title ? activeTab.title : (state.title || 'NeX Browser');
    document.title = title === 'NeX Browser' ? title : title + ' — NeX Browser';
  }

  function tabElements() {
    return Array.prototype.filter.call(tabsEl.children, function(child) {
      return child.classList && child.classList.contains('mb-tab');
    });
  }

  function lastTabElement() {
    const tabs = tabElements();
    return tabs.length ? tabs[tabs.length - 1] : null;
  }

  function setDropTarget(tabEl, after) {
    dropTarget = tabEl ? { id: tabEl.dataset.id, after: !!after } : null;
    tabElements().forEach(function(child) {
      child.classList.toggle('is-drop-before', !!tabEl && child === tabEl && !after);
      child.classList.toggle('is-drop-after', !!tabEl && child === tabEl && !!after);
    });
  }

  function clearDragState() {
    dragTabId = null;
    dropTarget = null;
    tabElements().forEach(function(child) {
      child.classList.remove('is-drop-before', 'is-drop-after', 'is-dragging');
    });
  }

  tabsEl.addEventListener('click', function(e) {
    const tabEl = e.target.closest('.mb-tab');
    if (!tabEl) return;
    if (e.target.closest('.mb-tab-close')) {
      e.stopPropagation();
      if (api) api.closeTab(tabEl.dataset.id);
      return;
    }
    // Клик по динамику переключает звук, не активируя вкладку.
    if (e.target.closest('.mb-tab-audio')) {
      e.stopPropagation();
      if (api) {
        const tab = state.tabs.find(function(item) { return item.id === tabEl.dataset.id; });
        api.tabMuted(tabEl.dataset.id, !(tab && tab.muted));
      }
      return;
    }
    if (api) api.activateTab(tabEl.dataset.id);
  });

  tabsEl.addEventListener('auxclick', function(e) {
    if (e.button !== 1) return;
    const tabEl = e.target.closest('.mb-tab');
    if (!tabEl) return;
    e.preventDefault();
    if (api) api.closeTab(tabEl.dataset.id);
  });

  tabsEl.addEventListener('dragstart', function(e) {
    const tabEl = e.target.closest('.mb-tab');
    if (!tabEl) return;
    hideTabPreview();
    dragTabId = tabEl.dataset.id;
    tabEl.classList.add('is-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', dragTabId); } catch (err) {}
    }
  });

  tabsEl.addEventListener('dragover', function(e) {
    if (!dragTabId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';

    const tabEl = e.target.closest('.mb-tab');

    // Курсор на «плюсе» или справа от последней вкладки — вставка в конец.
    if (!tabEl) {
      const last = lastTabElement();
      if (last && last.dataset.id !== dragTabId) setDropTarget(last, true);
      else setDropTarget(null, false);
      return;
    }

    if (tabEl.dataset.id === dragTabId) {
      setDropTarget(null, false);
      return;
    }

    const rect = tabEl.getBoundingClientRect();
    setDropTarget(tabEl, e.clientX > rect.left + rect.width / 2);
  });

  tabsEl.addEventListener('dragleave', function(e) {
    if (!dragTabId) return;
    if (e.relatedTarget && tabsEl.contains(e.relatedTarget)) return;
    setDropTarget(null, false);
  });

  tabsEl.addEventListener('drop', function(e) {
    if (!dragTabId) return;
    e.preventDefault();
    if (dropTarget && dropTarget.id !== dragTabId) {
      if (api) api.moveTab(dragTabId, dropTarget.id, dropTarget.after);
    }
    clearDragState();
  });

  tabsEl.addEventListener('dragend', clearDragState);

  // «Плюс» и свободное место справа находятся вне прокручиваемой ленты:
  // сброс на них вставляет перетаскиваемую вкладку в конец.
  tabstripEl.addEventListener('dragover', function(e) {
    if (!dragTabId) return;
    if (tabsEl.contains(e.target)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const last = lastTabElement();
    if (last && last.dataset.id !== dragTabId) setDropTarget(last, true);
    else setDropTarget(null, false);
  });

  tabstripEl.addEventListener('drop', function(e) {
    if (!dragTabId) return;
    if (tabsEl.contains(e.target)) return;
    e.preventDefault();
    if (dropTarget && dropTarget.id !== dragTabId) {
      if (api) api.moveTab(dragTabId, dropTarget.id, dropTarget.after);
    }
    clearDragState();
  });

  newTabBtn.addEventListener('click', function() {
    if (api) api.newTab();
  });

  /* ==================== Прокрутка и превью вкладок ==================== */

  // Колесо мыши листает ленту вкладок, когда их больше, чем помещается.
  tabsEl.addEventListener('wheel', function(e) {
    if (e.ctrlKey) return;
    const max = tabsEl.scrollWidth - tabsEl.clientWidth;
    if (max <= 0) return;

    const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (!raw) return;

    e.preventDefault();
    hideTabPreview();
    // Открытое меню вкладки не должно «висеть» при прокрутке ленты.
    if (state.panelOpen && state.panelKind === 'context') closePanel();

    const step = e.deltaMode === 1
      ? raw * 24
      : e.deltaMode === 2
        ? raw * tabsEl.clientWidth
        : raw;

    tabsEl.scrollLeft = Math.min(Math.max(tabsEl.scrollLeft + step, 0), max);
  }, { passive: false });

  function hideTabPreview() {
    clearTimeout(previewTimer);
    previewTimer = null;
    if (previewTabId == null) return;
    previewTabId = null;
    if (api && typeof api.tabPreview === 'function') api.tabPreview({ tabId: null });
  }

  function scheduleTabPreview(tabEl) {
    clearTimeout(previewTimer);
    const id = tabEl.dataset.id;
    // Превью нужно только для фоновых вкладок: активная и так видна.
    if (id === state.activeId) {
      hideTabPreview();
      return;
    }
    previewTimer = setTimeout(function() {
      previewTimer = null;
      if (!api || typeof api.tabPreview !== 'function') return;
      if (dragTabId) return;
      if (!tabEl.isConnected) return;
      previewTabId = id;
      api.tabPreview({ tabId: id, anchor: anchorRect(tabEl) });
    }, 280);
  }

  tabsEl.addEventListener('mouseover', function(e) {
    const tabEl = e.target.closest('.mb-tab');
    if (!tabEl) return;
    if (e.relatedTarget && tabEl.contains(e.relatedTarget)) return;
    scheduleTabPreview(tabEl);
  });

  tabsEl.addEventListener('mouseout', function(e) {
    const tabEl = e.target.closest('.mb-tab');
    if (!tabEl) return;
    if (e.relatedTarget && tabEl.contains(e.relatedTarget)) return;
    hideTabPreview();
  });

  tabstripEl.addEventListener('mouseleave', hideTabPreview);
  window.addEventListener('blur', hideTabPreview);

  // ПКМ по вкладке: рисуем ту же панель, что и контекстное меню страницы,
  // только собранную в main-процессе для конкретной вкладки.
  tabsEl.addEventListener('contextmenu', function(e) {
    const tabEl = e.target.closest('.mb-tab');
    if (!tabEl) return;
    e.preventDefault();
    hideTabPreview();
    if (!api || typeof api.tabContextMenu !== 'function') return;

    state.panelOpen = true;
    state.panelKind = 'context';
    state.suggestItems = [];
    state.suggestIndex = -1;

    api.tabContextMenu(tabEl.dataset.id, {
      x: Math.round(e.clientX),
      y: Math.round(e.clientY)
    });
  });

  /* =========================== Адрес и статус ========================== */

  let securityKey = '';

  function renderSecurity() {
    // На пустой вкладке индикатора соединения нет, но левый край адресной
    // строки не должен пустовать — показываем значок поиска.
    if (isBlankState()) {
      if (securityKey === 'blank') return;
      securityKey = 'blank';
      securityEl.className = 'mb-security is-none';
      securityEl.innerHTML = ICONS.search;
      securityEl.title = 'Поиск в интернете или адрес сайта';
      return;
    }

    let mode = state.secure;
    let title = '';
    let icon = ICONS.none;

    if (state.certError) {
      mode = 'warning';
      icon = ICONS.warning;
      title = 'Сертификат сайта недействителен';
    } else if (state.secure === 'secure') {
      icon = ICONS.secure;
      title = 'Защищённое соединение (HTTPS)';
    } else if (state.secure === 'insecure') {
      icon = ICONS.insecure;
      title = 'Соединение не защищено (HTTP)';
    } else if (state.secure === 'local') {
      icon = ICONS.local;
      title = 'Локальный файл';
    }

    const key = mode + '|' + title;
    if (securityKey === key) return;
    securityKey = key;

    securityEl.className = 'mb-security is-' + mode;
    securityEl.innerHTML = icon;
    securityEl.title = title;
  }

  function renderBookmark() {
    const blank = isBlankState();
    bookmarkBtn.hidden = blank;
    bookmarkBtn.classList.toggle('is-active', !!state.bookmarked);
    bookmarkBtn.setAttribute('aria-pressed', state.bookmarked ? 'true' : 'false');
    bookmarkBtn.title = state.bookmarked ? 'Убрать из закладок (Ctrl+D)' : 'Добавить в закладки (Ctrl+D)';
  }

  function renderZoom() {
    const percent = Number(state.zoomPercent) || 100;
    zoomBtn.hidden = percent === 100;
    zoomBtn.textContent = percent + '%';
    zoomBtn.title = 'Масштаб ' + percent + '% — сбросить (Ctrl+0)';
  }

  function renderPermissions() {
    permissionsBtn.hidden = !state.mediaGranted;
    permissionsBtn.title = state.mediaGranted
      ? 'Сайту разрешён доступ к камере и микрофону — изменить'
      : 'Доступ сайта';
  }

  function renderLoading() {
    document.body.classList.toggle('is-loading', !!state.loading);
    backBtn.disabled = !state.canGoBack;
    forwardBtn.disabled = !state.canGoForward;
    reloadBtn.title = state.loading ? 'Остановить загрузку' : 'Перезагрузить (Ctrl+R)';
    reloadBtn.setAttribute('aria-label', reloadBtn.title);
    devToolsBtn.classList.toggle('is-active', !!state.devTools);
    devToolsBtn.setAttribute('aria-pressed', state.devTools ? 'true' : 'false');
    externalBtn.title = 'Открыть в ' + state.targetLabel;
    externalBtn.setAttribute('aria-label', externalBtn.title);
  }

  function renderDownloads() {
    const count = state.downloads && state.downloads.count ? state.downloads.count : 0;
    const progress = state.downloads && state.downloads.progress ? state.downloads.progress : 0;
    downloadsBadge.hidden = count <= 0;
    downloadsBadge.textContent = count > 0 ? String(count) : '';
    downloadsBtn.title = count > 0 ? 'Загрузки: ' + count + ' активных' : 'Загрузки';
    downloadsBtn.classList.toggle('has-progress', count > 0 && progress > 0 && progress < 1);
    downloadsBtn.style.setProperty('--mb-download-progress', String(Math.round(progress * 100)) + '%');
  }

  let errorKey = '';

  function renderError() {
    const hasError = !!(state.error || state.certError || state.crashed);
    if (!hasError) {
      if (errorKey) {
        errorKey = '';
        errorEl.innerHTML = '';
      }
      errorEl.hidden = true;
      return;
    }

    const host = hostOf((state.certError && state.certError.url) || state.url);
    let title = '';
    let message = '';
    let icon = ICONS.offline;
    let actions = '';
    let detail = '';

    if (state.certError) {
      title = 'Сертификат сайта недействителен';
      message = 'Соединение с ' + host + ' не защищено. Сайт может выдавать себя за другой. Не вводите здесь пароли и данные карт.';
      icon = ICONS.warning;
      detail = state.certError.error;
      actions =
        '<button class="mb-error-btn is-danger" type="button" data-error-action="proceed">Перейти всё равно</button>' +
        '<button class="mb-error-btn is-ghost" type="button" data-error-action="external">Открыть в ' + escapeHTML(state.targetLabel) + '</button>' +
        '<button class="mb-error-btn is-ghost" type="button" data-error-action="copy">Скопировать адрес</button>';
    } else if (state.crashed) {
      title = 'Страница перестала отвечать';
      message = 'Процесс страницы завершился. Можно перезагрузить вкладку — остальные вкладки не затронуты.';
      icon = ICONS.crash;
      actions =
        '<button class="mb-error-btn" type="button" data-error-action="retry">Перезагрузить</button>' +
        '<button class="mb-error-btn is-ghost" type="button" data-error-action="copy">Скопировать адрес</button>';
    } else if (state.error) {
      title = state.error.title || 'Не удалось загрузить страницу';
      message = state.error.message || 'Проверьте адрес и подключение к сети.';
      detail = state.error.detail || '';
      actions =
        '<button class="mb-error-btn" type="button" data-error-action="retry">Повторить</button>' +
        '<button class="mb-error-btn is-ghost" type="button" data-error-action="external">Открыть в ' + escapeHTML(state.targetLabel) + '</button>' +
        '<button class="mb-error-btn is-ghost" type="button" data-error-action="copy">Скопировать адрес</button>';
    }

    if (state.canGoBack) {
      actions += '<button class="mb-error-btn is-ghost" type="button" data-error-action="back">Назад</button>';
    }

    errorEl.hidden = false;

    // Перерисовываем разметку только при реальном изменении ошибки: раньше
    // она пересобиралась на каждое событие страницы.
    const key = [title, message, detail, host, state.canGoBack ? '1' : '0', state.targetLabel].join('\u0001');
    if (errorKey === key) return;
    errorKey = key;

    errorEl.innerHTML =
      '<div class="mb-error-inner">' +
        '<div class="mb-error-icon">' + icon + '</div>' +
        '<h1 class="mb-error-title">' + escapeHTML(title) + '</h1>' +
        '<p class="mb-error-host">' + escapeHTML(host) + '</p>' +
        '<p class="mb-error-message">' + escapeHTML(message) + '</p>' +
        '<div class="mb-error-actions">' + actions + '</div>' +
        (detail
          ? '<details class="mb-error-details"><summary>Технические подробности</summary><code>' + escapeHTML(detail) + '</code></details>'
          : '') +
      '</div>';
  }

  errorEl.addEventListener('click', function(e) {
    const button = e.target.closest('[data-error-action]');
    if (!button) return;
    const action = button.dataset.errorAction;
    if (!api) return;

    if (action === 'retry') api.retry();
    else if (action === 'proceed') api.proceedUnsafe();
    else if (action === 'external') api.openExternal();
    else if (action === 'copy') api.copyUrl();
    else if (action === 'back') api.back();
  });

  function showToast(text) {
    if (!text) return;
    toastEl.hidden = false;
    toastEl.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function() {
      toastEl.hidden = true;
    }, 1800);
  }

  function isBlankState() {
    return (!state.url || state.url === 'about:blank') &&
      !state.error && !state.certError && !state.crashed;
  }

  let newTabData = null;
  let newTabDataAt = 0;
  let newTabRequest = null;

  function tileItemHTML(item) {
    const title = item.title || item.host || item.url || '';
    const letter = String(item.host || title || '?').replace(/^www\./i, '').charAt(0).toUpperCase() || '?';
    const icon = item.favicon
      ? '<img class="mb-tile-favicon" src="' + escapeHTML(item.favicon) + '" alt="" data-letter="' + escapeHTML(letter) + '">'
      : '<span class="mb-tile-favicon is-letter">' + escapeHTML(letter) + '</span>';
    return '' +
      '<button class="mb-tile" type="button" data-url="' + escapeHTML(item.url || '') + '" title="' + escapeHTML(title) + '">' +
        icon +
        '<span class="mb-tile-title">' + escapeHTML(title) + '</span>' +
      '</button>';
  }

  function bookmarkChipHTML(item) {
    const title = item.title || hostOf(item.url);
    return '' +
      '<button class="mb-bookmark-chip" type="button" data-url="' + escapeHTML(item.url || '') + '" title="' + escapeHTML(item.url || '') + '">' +
        (item.favicon ? '<img class="mb-bookmark-favicon" src="' + escapeHTML(item.favicon) + '" alt="">' : '<span class="mb-bookmark-favicon is-empty"></span>') +
        '<span class="mb-bookmark-title">' + escapeHTML(title) + '</span>' +
      '</button>';
  }

  function wireTileFavicons(container) {
    container.querySelectorAll('img.mb-tile-favicon, img.mb-bookmark-favicon').forEach(function(img) {
      img.addEventListener('error', function() {
        const span = document.createElement('span');
        if (img.classList.contains('mb-bookmark-favicon')) {
          span.className = 'mb-bookmark-favicon is-empty';
        } else {
          span.className = 'mb-tile-favicon is-letter';
          span.textContent = img.dataset.letter || '?';
        }
        img.replaceWith(span);
      });
    });
  }

  function renderNewTabData() {
    if (!newTabTiles || !newTabBookmarks) return;

    const top = newTabData && Array.isArray(newTabData.top) ? newTabData.top : [];
    const marks = newTabData && Array.isArray(newTabData.bookmarks) ? newTabData.bookmarks : [];

    newTabTiles.hidden = !top.length;
    newTabTiles.innerHTML = top.length
      ? '<div class="mb-newtab-section">Недавно посещённые</div><div class="mb-tile-grid">' +
          top.map(tileItemHTML).join('') + '</div>'
      : '';

    newTabBookmarks.hidden = !marks.length;
    newTabBookmarks.innerHTML = marks.length
      ? '<div class="mb-newtab-section">Закладки</div><div class="mb-bookmark-row">' +
          marks.map(bookmarkChipHTML).join('') + '</div>'
      : '';

    if (newTabEmpty) newTabEmpty.hidden = !!(top.length || marks.length);

    wireTileFavicons(newTabTiles);
    wireTileFavicons(newTabBookmarks);
  }

  function loadNewTabData(force) {
    if (!api || typeof api.newTabData !== 'function') return;
    if (newTabRequest) return;
    if (!force && newTabData && Date.now() - newTabDataAt < 30000) {
      renderNewTabData();
      return;
    }

    newTabRequest = api.newTabData().then(function(data) {
      newTabRequest = null;
      newTabData = data || null;
      newTabDataAt = Date.now();
      renderNewTabData();
    }).catch(function() {
      newTabRequest = null;
    });
  }

  let newTabShown = false;

  function renderNewTabPage() {
    const blank = isBlankState();
    const wasShown = newTabShown;
    newTabShown = blank;
    newTabPage.hidden = !blank;
    if (!blank) return;
    // При входе на пустую вкладку обновляем историю, а пока она открыта —
    // обходимся кэшем, чтобы не дёргать main-процесс на каждое обновление.
    loadNewTabData(!wasShown);
  }

  function navigateFromNewTab(e) {
    const button = e.target.closest('[data-url]');
    if (!button || !api) return;
    const url = button.dataset.url;
    if (!url) return;
    newTabPage.hidden = true;
    api.navigate(url);
  }

  if (newTabTiles) newTabTiles.addEventListener('click', navigateFromNewTab);
  if (newTabBookmarks) newTabBookmarks.addEventListener('click', navigateFromNewTab);

  function isAddressActive() {
    return document.activeElement === addr && document.hasFocus();
  }

  /* ============================== Состояние ============================ */

  function applyTabs(payload) {
    if (!payload || typeof payload !== 'object') return;

    const previousActive = state.activeId;
    state.tabs = Array.isArray(payload.tabs) ? payload.tabs : [];
    state.activeId = payload.activeId || null;
    if (payload.downloads) state.downloads = payload.downloads;

    renderTabs();
    renderDownloads();

    const active = currentTab();

    // При смене вкладки сразу подставляем её данные, не дожидаясь browser:state,
    // иначе в адресной строке и наложениях остаётся состояние прошлой вкладки.
    if (state.activeId !== previousActive) {
      state.url = active ? active.url || '' : '';
      state.title = active ? active.title || '' : '';
      state.loading = active ? !!active.loading : false;
      state.crashed = active ? !!active.crashed : false;
      state.favicon = active ? active.favicon || '' : '';
      state.error = null;
      state.certError = null;
      state.zoomPercent = 100;
      state.mediaGranted = false;
      if (!isAddressActive()) addr.value = displayUrl(state.url);
      renderLoading();
      renderSecurity();
      renderBookmark();
      renderZoom();
      renderPermissions();
      renderError();
      renderNewTabPage();
    }
  }

  function applyState(next) {
    if (!next || typeof next !== 'object') return;

    if (next.tabId && next.tabId !== state.activeId) return;

    if (typeof next.url === 'string' && next.url.indexOf('chrome-error://') !== 0) {
      state.url = next.url;
    }
    if (typeof next.title === 'string') state.title = next.title;
    if (typeof next.loading === 'boolean') state.loading = next.loading;
    if (typeof next.canGoBack === 'boolean') state.canGoBack = next.canGoBack;
    if (typeof next.canGoForward === 'boolean') state.canGoForward = next.canGoForward;
    if (typeof next.devTools === 'boolean') state.devTools = next.devTools;
    if (typeof next.targetLabel === 'string' && next.targetLabel) state.targetLabel = next.targetLabel;
    if (typeof next.secure === 'string') state.secure = next.secure;
    if (Number.isFinite(Number(next.zoomPercent))) state.zoomPercent = Number(next.zoomPercent);
    state.mediaGranted = !!next.mediaGranted;
    if (typeof next.bookmarked === 'boolean') state.bookmarked = next.bookmarked;
    if (typeof next.favicon === 'string') state.favicon = next.favicon;
    state.crashed = !!next.crashed;
    state.error = next.error || null;
    state.certError = next.certError || null;

    if (!isAddressActive()) {
      addr.value = displayUrl(state.url);
    }

    renderLoading();
    renderSecurity();
    renderBookmark();
    renderZoom();
    renderPermissions();
    renderError();
    renderNewTabPage();
    renderDownloads();

    if (state.title) document.title = state.title + ' — NeX Browser';
  }

  /* ============================ Предложения =========================== */

  // Адресная строка работает как единый омнибокс: локальные подсказки,
  // подсказки поисковика, стрелки и Enter.
  const omniboxes = {
    address: { input: addr, form: form }
  };

  function closePanel() {
    clearTimeout(suggestTimer);
    const wasOpen = state.panelOpen;
    state.panelOpen = false;
    state.panelKind = '';
    state.suggestItems = [];
    state.suggestIndex = -1;
    state.suggestUpdatedQuery = '';
    if (wasOpen && api) api.closePanel();
  }

  function submitOmnibox(source) {
    const box = omniboxes[source];
    if (!box) return;

    if (state.suggestSource === source && state.suggestIndex >= 0 &&
        state.suggestItems[state.suggestIndex]) {
      openSuggestion(state.suggestItems[state.suggestIndex], source);
      return;
    }

    const value = box.input.value.trim();
    if (!value) return;

    state.suggestItems = [];
    state.suggestIndex = -1;
    if (api) api.navigate(value);
    closePanel();
    box.input.blur();
  }

  function openSuggestion(item, source) {
    if (!item) return;
    if (item.tabId && api) api.activateTab(item.tabId);
    else if (item.url && api) api.navigate(item.url);
    state.suggestItems = [];
    state.suggestIndex = -1;
    closePanel();
    const box = omniboxes[source] || omniboxes[state.suggestSource];
    if (box) {
      box.input.blur();
    }
  }

  async function requestSuggestions(value, source) {
    if (!api) return;
    const box = omniboxes[source];
    if (!box) return;

    // Помечаем панель открытой заранее: асинхронные подсказки поисковика
    // могут прийти раньше ответа invoke.
    state.panelOpen = true;
    state.panelKind = 'suggestions';
    state.suggestSource = source;

    const anchor = anchorRect(box.form);
    let result = null;
    try {
      result = await api.openPanel('suggestions', value, anchor);
    } catch (e) {
      if (state.suggestSource === source && state.panelKind === 'suggestions' &&
          !state.suggestItems.length) {
        state.panelOpen = false;
        state.panelKind = '';
      }
      return;
    }

    if (box.input.value.trim() !== value) return;
    if (state.panelKind !== 'suggestions' || state.suggestSource !== source) return;

    // Пока шёл invoke, мог прийти асинхронный список подсказок поисковика —
    // в нём те же строки плюс удалённые, поэтому локальный ответ уже не нужен.
    if (state.suggestUpdatedQuery === value) return;

    const items = result && Array.isArray(result.items) ? result.items : [];
    state.suggestItems = items;
    state.suggestIndex = -1;
    if (!items.length) {
      state.panelOpen = false;
      state.panelKind = '';
    }
  }

  function bindOmnibox(source) {
    const box = omniboxes[source];
    if (!box) return;
    const input = box.input;

    box.form.addEventListener('submit', function(e) {
      e.preventDefault();
      submitOmnibox(source);
    });

    input.addEventListener('focus', function() {
      // Подсказки принадлежат тому полю, в котором набирают: при переходе
      // к другому полю старый список закрываем, чтобы он не висел под ним.
      if (state.panelOpen && state.suggestSource !== source) closePanel();
      if (source === 'address' && typeof input.select === 'function') input.select();
    });

    input.addEventListener('input', function() {
      state.suggestSource = source;
      state.suggestIndex = -1;
      state.suggestUpdatedQuery = '';
      clearTimeout(suggestTimer);

      const value = input.value.trim();
      if (!value) {
        state.suggestItems = [];
        closePanel();
        return;
      }

      suggestTimer = setTimeout(function() {
        requestSuggestions(value, source);
      }, 130);
    });

    input.addEventListener('keydown', function(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (state.suggestSource !== source || !state.suggestItems.length) return;
        e.preventDefault();
        const length = state.suggestItems.length;
        state.suggestIndex = e.key === 'ArrowDown'
          ? (state.suggestIndex + 1) % length
          : (state.suggestIndex - 1 + length) % length;
        if (api) api.highlightSuggestion(state.suggestIndex);
        return;
      }

      if (e.key === 'Escape') {
        if (state.panelOpen && state.suggestSource === source) {
          e.preventDefault();
          closePanel();
        }
        if (source === 'address') {
          e.preventDefault();
          input.value = displayUrl(state.url);
          if (typeof input.select === 'function') input.select();
        }
      }
    });
  }

  bindOmnibox('address');

  document.addEventListener('mousedown', function(e) {
    if (!state.panelOpen) return;

    // По вкладке клик обрабатывают сама вкладка и её контекстное меню:
    // закрывать панель здесь нельзя, иначе она захлопнется перед открытием.
    if (e.target.closest('.mb-tab')) return;
    if (e.target.closest('[data-panel-trigger]')) return;

    const inOmnibox = e.target.closest('.mb-address');
    // Поля поиска не закрывают свои же подсказки, но чужое меню — закрывают.
    if (inOmnibox && state.panelKind === 'suggestions') return;

    closePanel();
  });

  /* ============================ Поиск на странице ====================== */

  let findTimer = null;

  function hideFindBar() {
    state.findOpen = false;
    findBar.hidden = true;
    findInput.value = '';
    findCount.textContent = '0/0';
    findCount.classList.remove('is-empty');
  }

  function openFindBar() {
    state.findOpen = true;
    findBar.hidden = false;
    findCount.classList.remove('is-empty');
    findInput.focus();
    if (typeof findInput.select === 'function') findInput.select();
    scheduleChromeHeight();
    // Строка поиска уже могла быть открыта с прошлым запросом — повторяем его.
    if (findInput.value) runFind(true, false);
  }

  function closeFindBar() {
    if (!state.findOpen) return;
    hideFindBar();
    if (api) api.stopFind();
    scheduleChromeHeight();
  }

  function runFind(forward, findNext) {
    if (!api || typeof api.find !== 'function') return;
    const query = findInput.value;
    if (!query) {
      if (typeof api.stopFind === 'function') api.stopFind();
      findCount.textContent = '0/0';
      findCount.classList.remove('is-empty');
      return;
    }
    api.find(query, { forward: forward !== false, findNext: !!findNext });
  }

  function stepFind(direction) {
    runFind(direction > 0, true);
  }

  function applyFindResult(payload) {
    if (!payload || payload.tabId !== state.activeId) return;
    if (!state.findOpen) return;
    const matches = Number(payload.matches) || 0;
    const active = Number(payload.activeMatchOrdinal) || 0;
    findCount.textContent = matches ? active + '/' + matches : '0/0';
    findCount.classList.toggle('is-empty', !matches && !!findInput.value.trim());
  }

  findInput.addEventListener('input', function() {
    clearTimeout(findTimer);
    if (!findInput.value) {
      runFind(true, false);
      return;
    }
    findTimer = setTimeout(function() {
      runFind(true, false);
    }, 110);
  });

  findPrev.addEventListener('click', function() { stepFind(-1); });
  findNext.addEventListener('click', function() { stepFind(1); });
  findClose.addEventListener('click', function() { closeFindBar(); });

  document.addEventListener('keydown', function(e) {
    const mod = e.ctrlKey || e.metaKey;
    // code не зависит от раскладки: Ctrl+F работает и в русской.
    if (mod && !e.shiftKey && (e.code === 'KeyF' || String(e.key).toLowerCase() === 'f')) {
      e.preventDefault();
      openFindBar();
      return;
    }

    if (state.findOpen && document.activeElement === findInput) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFindBar();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        stepFind(e.shiftKey ? -1 : 1);
        return;
      }
    }

    if (e.key !== 'Escape') return;
    if (state.panelOpen) {
      e.preventDefault();
      closePanel();
    } else if (state.findOpen) {
      e.preventDefault();
      closeFindBar();
    } else if (state.loading && document.activeElement !== addr &&
               document.activeElement !== findInput) {
      if (api) api.stop();
    }
  });

  /* ============================== Кнопки ============================== */

  backBtn.addEventListener('click', function() {
    if (api && state.canGoBack) api.back();
  });

  forwardBtn.addEventListener('click', function() {
    if (api && state.canGoForward) api.forward();
  });

  reloadBtn.addEventListener('click', function() {
    if (!api) return;
    if (state.loading) api.stop();
    else api.reload();
  });

  externalBtn.addEventListener('click', function() {
    if (api) api.openExternal();
  });

  devToolsBtn.addEventListener('click', function() {
    if (api) api.toggleDevTools();
  });

  bookmarkBtn.addEventListener('click', async function() {
    if (!api) return;
    const result = await api.toggleBookmark({
      url: state.url,
      title: state.title,
      favicon: state.favicon
    });

    if (result && result.error) {
      showToast(result.error);
      return;
    }
    if (result) {
      state.bookmarked = !!result.bookmarked;
      renderBookmark();
      showToast(state.bookmarked ? 'Добавлено в закладки' : 'Удалено из закладок');
    }
  });

  zoomBtn.addEventListener('click', function() {
    if (api && typeof api.zoom === 'function') api.zoom('reset');
  });

  permissionsBtn.addEventListener('click', function() {
    togglePanel('permissions', permissionsBtn);
  });

  function togglePanel(kind, trigger) {
    clearTimeout(suggestTimer);
    hideTabPreview();
    if (state.panelOpen && state.panelKind === kind) {
      closePanel();
      return;
    }
    state.panelOpen = true;
    state.panelKind = kind;
    state.suggestItems = [];
    state.suggestIndex = -1;
    if (api) api.openPanel(kind, '', anchorRect(trigger));
  }

  menuBtn.addEventListener('click', function() {
    togglePanel('menu', menuBtn);
  });

  downloadsBtn.addEventListener('click', function() {
    togglePanel('downloads', downloadsBtn);
  });

  /* ============================ Высота панели ========================= */

  function scheduleChromeHeight() {
    if (chromeRaf) return;
    chromeRaf = requestAnimationFrame(function() {
      chromeRaf = 0;
      if (api) api.chromeHeight(Math.round(chromeEl.getBoundingClientRect().height));
    });
  }

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(scheduleChromeHeight).observe(chromeEl);
  }
  window.addEventListener('resize', scheduleChromeHeight);
  scheduleChromeHeight();

  /* ============================== События ============================= */

  if (api) {
    if (typeof api.onTabs === 'function') api.onTabs(applyTabs);
    if (typeof api.onState === 'function') api.onState(applyState);

    if (typeof api.onDownloads === 'function') {
      api.onDownloads(function(payload) {
        const items = payload && Array.isArray(payload.items) ? payload.items : [];
        const active = items.filter(function(item) { return !item.done; });
        let received = 0;
        let total = 0;
        active.forEach(function(item) {
          received += item.receivedBytes || 0;
          total += item.totalBytes || 0;
        });
        state.downloads = {
          count: active.length,
          progress: total ? Math.min(1, received / total) : 0
        };
        renderDownloads();
      });
    }

    if (typeof api.onCommand === 'function') {
      api.onCommand(function(command) {
        if (!command) return;
        const type = typeof command === 'string' ? command : command.type;
        if (type === 'focusAddress') {
          addr.focus();
          if (typeof addr.select === 'function') addr.select();
        } else if (type === 'syncAddress') {
          addr.value = displayUrl(state.url);
        } else if (type === 'openFind') {
          openFindBar();
        }
      });
    }

    if (typeof api.onPanelClosed === 'function') {
      api.onPanelClosed(function() {
        // Панель могла закрыться из main (потеря фокуса, Esc страницы):
        // отменяем отложенный запрос, чтобы она не открылась снова сама.
        clearTimeout(suggestTimer);
        state.panelOpen = false;
        state.panelKind = '';
        state.suggestItems = [];
        state.suggestIndex = -1;
        state.suggestUpdatedQuery = '';
      });
    }

    // Подсказки поисковика приходят после локальных: обновляем список,
    // чтобы стрелки и Enter выбирали те же строки, что видит пользователь.
    if (typeof api.onSuggestions === 'function') {
      api.onSuggestions(function(payload) {
        if (!payload || !Array.isArray(payload.items)) return;
        if (state.panelKind !== 'suggestions') return;
        const box = omniboxes[state.suggestSource];
        if (!box) return;
        const query = String(payload.query || '');
        if (box.input.value.trim() !== query) return;
        state.suggestUpdatedQuery = query;
        state.suggestItems = payload.items;
        state.suggestIndex = -1;
      });
    }

    if (typeof api.onNotice === 'function') {
      api.onNotice(function(payload) {
        if (payload && payload.text) showToast(payload.text);
      });
    }

    if (typeof api.onFindResult === 'function') api.onFindResult(applyFindResult);
    if (typeof api.onFindClosed === 'function') api.onFindClosed(hideFindBar);
  }

  renderLoading();
  renderSecurity();
  renderBookmark();
  renderZoom();
  renderPermissions();
  renderDownloads();
  renderError();
})();
