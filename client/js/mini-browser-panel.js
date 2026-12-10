/* Содержимое выпадающей панели NeX Browser: меню, история, закладки, загрузки,
   подсказки адресной строки. */

import store from './store.js';
import { applyAppearance } from './appearance.js';

(function() {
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

  window.addEventListener('storage', function(e) {
    if (!e.key) return;
    if (['themeMode', 'accent', 'corners', 'density', 'uiScale', 'fontFamily'].indexOf(e.key) !== -1) {
      syncAppearance();
    }
  });

  const api = window.nexhubPanel;
  const root = document.getElementById('mbpRoot');

  const state = {
    kind: '',
    data: null,
    highlight: -1,
    query: ''
  };

  let queryTimer = null;
  let restoreQueryFocus = false;
  let sizeFrame = 0;
  let reportedHeight = 0;

  // Сообщаем main-процессу фактическую высоту содержимого, чтобы панель
  // подстраивалась под список, а не висела пустым прямоугольником.
  function reportSize() {
    if (!api || typeof api.resize !== 'function') return;
    const box = root.firstElementChild;
    if (!box) return;

    // Высота панели равна высоте содержимого: списки ограничены CSS,
    // а длинные подсказки/меню сами задают нужный размер.
    const height = Math.ceil(box.getBoundingClientRect().height);

    if (height <= 0) return;
    if (Math.abs(height - reportedHeight) < 2) return;
    reportedHeight = height;
    api.resize(height);
  }

  function scheduleSize() {
    if (sizeFrame) return;
    sizeFrame = requestAnimationFrame(function() {
      sizeFrame = 0;
      reportSize();
    });
  }

  // В ужатом по высоте списке подсказок выделенная стрелками строка должна
  // оставаться видимой — прокручиваем список к ней.
  function ensureActiveSuggestionVisible() {
    const active = root.querySelector('.mbp-suggest.is-active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function(ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function hostOf(url) {
    try {
      return new URL(url).host || url;
    } catch (e) {
      return String(url || '');
    }
  }

  function formatTime(value) {
    if (!value) return '';
    const raw = String(value);
    // SQLite CURRENT_TIMESTAMP хранит UTC без суффикса — добавляем Z, чтобы
    // время отображалось в часовом поясе пользователя.
    const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)
      ? raw.replace(' ', 'T')
      : raw.replace(' ', 'T') + 'Z';
    const date = new Date(iso);
    if (isNaN(date.getTime())) return '';

    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);

    if (sameDay) {
      return 'Сегодня, ' + date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    }
    if (date.toDateString() === yesterday.toDateString()) {
      return 'Вчера, ' + date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    }
    return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  }

  function formatBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return bytes + ' Б';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' КБ';
    if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' ГБ';
  }

  function faviconHTML(item) {
    if (item && item.favicon) {
      return '<img class="mbp-favicon" src="' + escapeHTML(item.favicon) + '" alt="">';
    }
    return '<span class="mbp-favicon is-empty"></span>';
  }

  const ICON_SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/></svg>';
  const ICON_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.1-1.1"/></svg>';

  function suggestionIcon(item) {
    if (item && (item.kind === 'search' || item.kind === 'search-query')) {
      return '<span class="mbp-suggest-icon">' + ICON_SEARCH + '</span>';
    }
    if (item && item.kind === 'url') {
      return '<span class="mbp-suggest-icon">' + ICON_LINK + '</span>';
    }
    return faviconHTML(item);
  }

  function headerHTML(title, withSearch, placeholder, withBack) {
    const back = withBack === false
      ? ''
      : '<button class="mbp-back" type="button" data-action="open-kind" data-kind="menu" title="Назад" aria-label="Назад">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 6 9 12 15 18"/></svg>' +
        '</button>';

    return '' +
      '<div class="mbp-head">' +
        back +
        '<span class="mbp-title">' + escapeHTML(title) + '</span>' +
        '<button class="mbp-close" type="button" data-action="close" title="Закрыть" aria-label="Закрыть">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
        '</button>' +
      '</div>' +
      (withSearch
        ? '<div class="mbp-search-wrap">' +
            '<input class="mbp-search" type="text" data-role="query" placeholder="' + escapeHTML(placeholder) + '" value="' + escapeHTML(state.query) + '">' +
          '</div>'
        : '');
  }

  function menuHTML(data) {
    let engines = '';
    (data.engines || []).forEach(function(engine) {
      engines += '<option value="' + escapeHTML(engine.id) + '"' +
        (engine.id === data.searchEngine ? ' selected' : '') + '>' + escapeHTML(engine.label) + '</option>';
    });

    return '' +
      '<div class="mbp">' +
        '<div class="mbp-head"><span class="mbp-title">NeX Browser</span>' +
          '<button class="mbp-close" type="button" data-action="close" aria-label="Закрыть">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="mbp-section">' +
          '<button class="mbp-row" type="button" data-action="open-kind" data-kind="history">' +
            '<span class="mbp-row-label">История</span><span class="mbp-count">' + (data.history || 0) + '</span>' +
          '</button>' +
          '<button class="mbp-row" type="button" data-action="open-kind" data-kind="bookmarks">' +
            '<span class="mbp-row-label">Закладки</span><span class="mbp-count">' + (data.bookmarks || 0) + '</span>' +
          '</button>' +
          '<button class="mbp-row" type="button" data-action="open-kind" data-kind="downloads">' +
            '<span class="mbp-row-label">Загрузки</span><span class="mbp-count">' + (data.downloads || 0) + '</span>' +
          '</button>' +
          (data.siteOrigin
            ? '<button class="mbp-row" type="button" data-action="site-permissions">' +
                '<span class="mbp-row-label">Доступы сайта</span>' +
              '</button>'
            : '') +
        '</div>' +
        '<div class="mbp-section">' +
          '<label class="mbp-label" for="mbpEngine">Поиск в адресной строке</label>' +
          '<select class="mbp-select" id="mbpEngine" data-role="engine">' + engines + '</select>' +
        '</div>' +
        '<div class="mbp-section">' +
          (data.currentUrl
            ? '<button class="mbp-row" type="button" data-action="copy-url" data-url="' + escapeHTML(data.currentUrl) + '">' +
                '<span class="mbp-row-label">Скопировать адрес страницы</span>' +
              '</button>' +
              '<button class="mbp-row" type="button" data-action="open-external" data-url="' + escapeHTML(data.currentUrl) + '">' +
                '<span class="mbp-row-label">Открыть в ' + escapeHTML(data.targetLabel || 'браузере') + '</span>' +
              '</button>'
            : '') +
          '<button class="mbp-row is-danger" type="button" data-action="clear-history" data-confirm="0">' +
            '<span class="mbp-row-label">Очистить историю</span>' +
          '</button>' +
          (data.trustedCerts
            ? '<button class="mbp-row is-danger" type="button" data-action="certs-reset" data-confirm="0">' +
                '<span class="mbp-row-label">Доверие к сертификатам</span>' +
                '<span class="mbp-count">' + data.trustedCerts + '</span>' +
              '</button>'
            : '') +
        '</div>' +
      '</div>';
  }

  function permissionsHTML(data) {
    if (data.mode === 'manage') {
      const decisions = data.decisions || {};
      const labels = data.labels || {};
      let rows = '';
      Object.keys(decisions).forEach(function(permission) {
        const decision = decisions[permission];
        rows += '' +
          '<div class="mbp-perm-row">' +
            '<span class="mbp-perm-label">' + escapeHTML(labels[permission] || permission) + '</span>' +
            '<span class="mbp-perm-state ' + (decision === 'allow' ? 'is-allow' : 'is-deny') + '">' +
              (decision === 'allow' ? 'Разрешено' : 'Запрещено') +
            '</span>' +
          '</div>';
      });
      if (!rows) rows = '<div class="mbp-empty">Пока нет сохранённых доступов</div>';

      return '' +
        '<div class="mbp">' +
          headerHTML('Доступ сайта', false, '', false) +
          '<div class="mbp-section">' +
            '<div class="mbp-perm-origin">' + escapeHTML(data.origin || '') + '</div>' +
            rows +
          '</div>' +
          '<div class="mbp-section">' +
            '<button class="mbp-row is-danger" type="button" data-action="permission-forget" data-origin="' + escapeHTML(data.origin || '') + '">' +
              '<span class="mbp-row-label">Сбросить доступ для сайта</span>' +
            '</button>' +
          '</div>' +
        '</div>';
    }

    const label = data.label || 'Доступ';
    return '' +
      '<div class="mbp">' +
        headerHTML('Запрос разрешения', false, '', false) +
        '<div class="mbp-section">' +
          '<div class="mbp-perm-origin">' + escapeHTML(data.origin || '') + '</div>' +
          '<p class="mbp-perm-question">Сайт запрашивает: <strong>' + escapeHTML(label) + '</strong></p>' +
          '<label class="mbp-perm-remember">' +
            '<input type="checkbox" data-role="remember" checked> Запомнить для этого сайта' +
          '</label>' +
        '</div>' +
        '<div class="mbp-perm-actions">' +
          '<button class="mbp-perm-btn is-ghost" type="button" data-action="permission-answer" data-allow="0">Блокировать</button>' +
          '<button class="mbp-perm-btn" type="button" data-action="permission-answer" data-allow="1">Разрешить</button>' +
        '</div>' +
      '</div>';
  }

  function suggestionHTML(item, index) {
    const kindLabel = item.kind === 'tab'
      ? 'Вкладка'
      : item.kind === 'bookmark'
        ? 'Закладка'
        : (item.kind === 'search' || item.kind === 'search-query')
          ? 'Поиск'
          : item.kind === 'url'
            ? 'Адрес'
            : 'История';
    return '' +
      '<button class="mbp-suggest' + (state.highlight === index ? ' is-active' : '') + '" type="button" ' +
        'data-action="suggestion" data-index="' + index + '">' +
        suggestionIcon(item) +
        '<span class="mbp-suggest-text">' +
          '<span class="mbp-suggest-title">' + escapeHTML(item.title || item.url) + '</span>' +
          '<span class="mbp-suggest-url">' + escapeHTML(item.subtitle || item.url) + '</span>' +
        '</span>' +
        '<span class="mbp-suggest-kind">' + kindLabel + '</span>' +
      '</button>';
  }

  function contextHTML(data) {
    let rows = '';
    (data.items || []).forEach(function(item) {
      if (item.separator) {
        rows += '<div class="mbp-ctx-sep"></div>';
        return;
      }
      rows += '' +
        '<button class="mbp-ctx-item' + (item.danger ? ' is-danger' : '') + '" type="button"' +
          (item.enabled === false ? ' disabled' : '') +
          ' data-action="context" data-id="' + escapeHTML(item.id) + '">' +
          '<span class="mbp-ctx-label">' + escapeHTML(item.label) + '</span>' +
          (item.hint ? '<span class="mbp-ctx-hint">' + escapeHTML(item.hint) + '</span>' : '') +
        '</button>';
    });
    return '<div class="mbp mbp-context">' + rows + '</div>';
  }

  function listHTML(title, items, options) {
    const withSearch = options.withSearch;
    let rows = '';

    items.forEach(function(item) {
      if (options.kind === 'history') {
        rows += '' +
          '<div class="mbp-item">' +
            '<button class="mbp-item-main" type="button" data-action="navigate" data-url="' + escapeHTML(item.url) + '">' +
              faviconHTML(item) +
              '<span class="mbp-item-text">' +
                '<span class="mbp-item-title">' + escapeHTML(item.title || hostOf(item.url)) + '</span>' +
                '<span class="mbp-item-url">' + escapeHTML(item.url) + '</span>' +
              '</span>' +
            '</button>' +
            '<span class="mbp-item-time">' + escapeHTML(formatTime(item.lastVisit)) + '</span>' +
            '<button class="mbp-item-remove" type="button" data-action="history-remove" data-id="' + item.id + '" title="Удалить из истории" aria-label="Удалить из истории">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
            '</button>' +
          '</div>';
      } else {
        rows += '' +
          '<div class="mbp-item">' +
            '<button class="mbp-item-main" type="button" data-action="navigate" data-url="' + escapeHTML(item.url) + '">' +
              faviconHTML(item) +
              '<span class="mbp-item-text">' +
                '<span class="mbp-item-title">' + escapeHTML(item.title || hostOf(item.url)) + '</span>' +
                '<span class="mbp-item-url">' + escapeHTML(item.url) + '</span>' +
              '</span>' +
            '</button>' +
            '<button class="mbp-item-remove" type="button" data-action="bookmark-remove" data-id="' + item.id + '" title="Удалить закладку" aria-label="Удалить закладку">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
            '</button>' +
          '</div>';
      }
    });

    if (!items.length) {
      rows = '<div class="mbp-empty">' + escapeHTML(options.emptyText) + '</div>';
    }

    return '' +
      '<div class="mbp">' +
        headerHTML(title, withSearch, options.placeholder || 'Поиск') +
        '<div class="mbp-list">' + rows + '</div>' +
      '</div>';
  }

  function downloadRow(item) {
    const total = Number(item.totalBytes) || 0;
    const received = Number(item.receivedBytes) || 0;
    const percent = total ? Math.min(100, Math.round(received / total * 100)) : 0;
    const active = !item.done;
    const status = active
      ? (item.paused
        ? 'Приостановлено'
        : (total ? formatBytes(received) + ' из ' + formatBytes(total) : formatBytes(received)) +
          (item.speed ? ' · ' + formatBytes(item.speed) + '/с' : ''))
      : item.state === 'completed'
        ? 'Готово · ' + formatBytes(received)
        : item.state === 'cancelled'
          ? 'Отменено'
          : 'Прервано';

    let actions = '';
    if (active) {
      actions += '<button class="mbp-chip" type="button" data-action="download" data-id="' + escapeHTML(item.id) + '" data-op="' + (item.paused ? 'resume' : 'pause') + '">' +
        (item.paused ? 'Продолжить' : 'Пауза') + '</button>';
      actions += '<button class="mbp-chip" type="button" data-action="download" data-id="' + escapeHTML(item.id) + '" data-op="cancel">Отменить</button>';
    } else if (item.savePath) {
      actions += '<button class="mbp-chip" type="button" data-action="download" data-id="' + escapeHTML(item.id) + '" data-op="open">Открыть</button>';
      actions += '<button class="mbp-chip" type="button" data-action="download" data-id="' + escapeHTML(item.id) + '" data-op="show">В папке</button>';
    }

    return '' +
      '<div class="mbp-download">' +
        '<div class="mbp-download-head">' +
          '<span class="mbp-download-name" title="' + escapeHTML(item.filename) + '">' + escapeHTML(item.filename) + '</span>' +
          '<span class="mbp-download-status">' + escapeHTML(status) + '</span>' +
        '</div>' +
        (active
          ? '<div class="mbp-progress"><span style="width:' + (total ? percent : 12) + '%' + (total ? '' : ';animation:mbp-pulse 1.1s ease-in-out infinite') + '"></span></div>'
          : '') +
        '<div class="mbp-download-actions">' + actions + '</div>' +
      '</div>';
  }

  function downloadsHTML(items) {
    let rows = '';
    items.forEach(function(item) {
      rows += downloadRow(item);
    });
    if (!items.length) {
      rows = '<div class="mbp-empty">Пока нет загрузок</div>';
    }

    return '' +
      '<div class="mbp">' +
        headerHTML('Загрузки', false, '', false) +
        '<div class="mbp-list">' + rows + '</div>' +
      '</div>';
  }

  function render() {
    if (!state.data) return;

    const kind = state.data.kind;
    let html = '';

    if (kind === 'menu') {
      html = menuHTML(state.data);
    } else if (kind === 'history') {
      html = listHTML('История', state.data.items || [], {
        kind: 'history',
        withSearch: true,
        placeholder: 'Поиск по истории',
        emptyText: 'История пуста'
      });
    } else if (kind === 'bookmarks') {
      html = listHTML('Закладки', state.data.items || [], {
        kind: 'bookmarks',
        withSearch: true,
        placeholder: 'Поиск по закладкам',
        emptyText: 'Закладок пока нет'
      });
    } else if (kind === 'downloads') {
      html = downloadsHTML(state.data.items || []);
    } else if (kind === 'suggestions') {
      const items = state.data.items || [];
      html = '<div class="mbp mbp-suggestions">' + items.map(suggestionHTML).join('') + '</div>';
    } else if (kind === 'context') {
      html = contextHTML(state.data);
    } else if (kind === 'permissions') {
      html = permissionsHTML(state.data);
    }

    const activeRole = document.activeElement && document.activeElement.getAttribute
      ? document.activeElement.getAttribute('data-role')
      : null;
    const selectionStart = document.activeElement && typeof document.activeElement.selectionStart === 'number'
      ? document.activeElement.selectionStart
      : null;

    root.innerHTML = html;
    wireFavicons();

    // Список подсказок может оказаться выше свободного места под полем:
    // ограничиваем панель по высоте, а прокрутка остаётся внутри списка.
    const box = root.firstElementChild;
    if (box) {
      const cap = kind === 'suggestions' ? Number(state.data.maxHeight) : 0;
      box.style.maxHeight = cap > 0 ? Math.round(cap) + 'px' : '';
    }

    // Возвращаем фокус в поиск после перерисовки.
    if ((restoreQueryFocus || activeRole === 'query') && state.data.kind !== 'suggestions') {
      const input = root.querySelector('[data-role="query"]');
      if (input) {
        input.focus();
        const position = selectionStart == null ? input.value.length : selectionStart;
        try { input.setSelectionRange(position, position); } catch (e) {}
      }
    }
    restoreQueryFocus = false;

    const close = root.querySelector('.mbp-close');
    if (close && state.data.kind === 'suggestions') close.remove();

    // Сообщаем высоту сразу: у фоновой страницы requestAnimationFrame
    // может откладываться, а панель должна открыться нужного размера.
    reportSize();
    scheduleSize();

    if (state.data.kind === 'suggestions' && state.highlight >= 0) {
      ensureActiveSuggestionVisible();
    }
  }

  function wireFavicons() {
    root.querySelectorAll('img.mbp-favicon').forEach(function(img) {
      img.addEventListener('error', function() {
        const fallback = document.createElement('span');
        fallback.className = 'mbp-favicon is-empty';
        img.replaceWith(fallback);
      });
    });
  }

  /* ============================== Действия ============================= */

  root.addEventListener('click', function(e) {
    if (!api) return;
    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;

    const action = actionEl.dataset.action;

    if (action === 'close') {
      api.close();
      return;
    }

    if (action === 'open-kind') {
      api.action({ type: 'open-kind', kind: actionEl.dataset.kind });
      return;
    }

    if (action === 'site-permissions') {
      api.action({ type: 'site-permissions' });
      return;
    }

    if (action === 'navigate') {
      api.action({ type: 'navigate', url: actionEl.dataset.url });
      return;
    }

    if (action === 'suggestion') {
      const index = Number(actionEl.dataset.index);
      const item = state.data && state.data.items ? state.data.items[index] : null;
      if (!item) return;
      api.action(item.tabId
        ? { type: 'navigate', tabId: item.tabId }
        : { type: 'navigate', url: item.url });
      return;
    }

    if (action === 'context') {
      api.action({ type: 'context', id: actionEl.dataset.id });
      return;
    }

    if (action === 'history-remove') {
      api.action({ type: 'history-remove', id: Number(actionEl.dataset.id) });
      return;
    }

    if (action === 'bookmark-remove') {
      api.action({ type: 'bookmark-remove', id: Number(actionEl.dataset.id) });
      return;
    }

    if (action === 'clear-history') {
      if (actionEl.dataset.confirm !== '1') {
        actionEl.dataset.confirm = '1';
        actionEl.classList.add('is-armed');
        const label = actionEl.querySelector('.mbp-row-label');
        if (label) label.textContent = 'Точно очистить историю?';
        return;
      }
      api.action({ type: 'history-clear' });
      return;
    }

    if (action === 'certs-reset') {
      if (actionEl.dataset.confirm !== '1') {
        actionEl.dataset.confirm = '1';
        actionEl.classList.add('is-armed');
        const label = actionEl.querySelector('.mbp-row-label');
        if (label) label.textContent = 'Сбросить доверие к сертификатам?';
        return;
      }
      api.action({ type: 'certs-reset' });
      return;
    }

    if (action === 'permission-answer') {
      const rememberEl = root.querySelector('[data-role="remember"]');
      api.action({
        type: 'permission-answer',
        allow: actionEl.dataset.allow === '1',
        remember: !rememberEl || !!rememberEl.checked
      });
      return;
    }

    if (action === 'permission-forget') {
      api.action({ type: 'permission-forget', origin: actionEl.dataset.origin });
      return;
    }

    if (action === 'download') {
      api.action({ type: 'download', id: actionEl.dataset.id, op: actionEl.dataset.op });
      return;
    }

    if (action === 'open-external') {
      api.action({ type: 'open-external', url: actionEl.dataset.url });
      return;
    }

    if (action === 'copy-url') {
      api.action({ type: 'copy-url', url: actionEl.dataset.url });
      return;
    }
  });

  root.addEventListener('input', function(e) {
    if (!api) return;
    const target = e.target;

    if (target.getAttribute('data-role') === 'query') {
      clearTimeout(queryTimer);
      const value = target.value;
      state.query = value;
      queryTimer = setTimeout(function() {
        restoreQueryFocus = true;
        api.action({ type: 'query', query: value });
      }, 180);
      return;
    }
  });

  root.addEventListener('change', function(e) {
    if (!api) return;
    const target = e.target;
    if (target.getAttribute('data-role') === 'engine') {
      api.action({ type: 'search-engine', id: target.value });
    }
  });

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && api) {
      e.preventDefault();
      api.close();
    }
  });

  if (api) {
    api.onData(function(data) {
      if (!data || typeof data !== 'object') return;

      const kindChanged = state.kind !== data.kind;
      state.kind = data.kind || '';
      state.data = data;
      if (kindChanged) {
        state.highlight = -1;
        state.query = data.query || '';
      } else if (typeof data.query === 'string' && !state.query) {
        state.query = data.query;
      }

      // Панель могли закрыть и открыть заново: main сбрасывает свою высоту
      // к значению по умолчанию, поэтому размер нужно сообщить ещё раз,
      // даже если содержимое осталось прежним.
      reportedHeight = 0;
      render();
    });

    api.onHighlight(function(payload) {
      state.highlight = payload && Number.isFinite(Number(payload.index)) ? Number(payload.index) : -1;
      root.querySelectorAll('.mbp-suggest').forEach(function(row) {
        row.classList.toggle('is-active', Number(row.dataset.index) === state.highlight);
      });
      ensureActiveSuggestionVisible();
    });
  }
})();
