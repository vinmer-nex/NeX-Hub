import store from '../store.js';
import api from '../api.js';
import CONFIG from '../config.js';
import { svgIcon, showToast, escapeHTML } from '../utils/dom.js';
import { isProjectPinned, isProjectFavorite, isFolderView, setProjectPinned, setProjectFavorite } from '../utils/pins.js';
import { openModal } from './modal.js';
import { t } from '../i18n/runtime.mjs';
import { getErrorMessage } from '../utils/errors.mjs';

const STATUS_KEYS = {
  active: 'common:status.active',
  paused: 'common:status.paused',
  done: 'common:status.done'
};

let contextMenuEl = null;
let contextMenuOnClose = null;

export function showMenu(e, items, options) {
  if (!e || !Array.isArray(items) || !items.length) return;

  e.preventDefault();
  e.stopPropagation();
  hideContextMenu(true);
  document.querySelectorAll('.context-menu.closing').forEach(el => el.remove());

  contextMenuOnClose = options && typeof options.onClose === 'function' ? options.onClose : null;

  document.body.style.userSelect = 'none';
  setTimeout(() => { document.body.style.userSelect = ''; }, 100);

  contextMenuEl = document.createElement('div');
  contextMenuEl.className = 'context-menu';

  // Подменю может быть готовым массивом пунктов или функцией, которая
  // загружает их лениво при первом наведении (например, скрипты проекта).
  const populateSubmenu = (submenu, children) => {
    submenu.innerHTML = '';
    const list = (Array.isArray(children) ? children : []).filter(Boolean);

    // Если хотя бы у одного пункта есть иконка, резервируем колонку под
    // иконки у всех пунктов — тогда подписи выстроены ровно.
    const hasIcons = list.some(child => !child.separator && child.icon);

    list.forEach(child => {
      if (child.separator) {
        const sep = document.createElement('div');
        sep.className = 'context-menu-separator';
        submenu.appendChild(sep);
        return;
      }

      const childEl = document.createElement('div');
      childEl.className = 'context-menu-item' +
        (child.danger ? ' danger' : '') +
        (child.disabled ? ' disabled' : '');

      // Галочка стоит в отдельной колонке у правого края, поэтому она не
      // сдвигает текст и не «прыгает» от пункта к пункту.
      childEl.innerHTML =
        (hasIcons ? `<span class="context-menu-icon">${child.icon ? svgIcon(child.icon, 'sm') : ''}</span>` : '') +
        `<span class="context-menu-label">${child.label}</span>` +
        (child.checked ? '<span class="context-menu-check">✓</span>' : '');

      submenu.appendChild(childEl);
      if (child.disabled) return;

      childEl.addEventListener('click', (ev) => {
        ev.stopPropagation();
        hideContextMenu();
        if (child.action) child.action();
      });
    });
  };

  items.forEach(item => {
    if (item.separator) {
      const sep = document.createElement('div');
      sep.className = 'context-menu-separator';
      contextMenuEl.appendChild(sep);
    } else if (item.children) {
      const parent = document.createElement('div');
      parent.className = 'context-menu-item';
      parent.innerHTML = `${item.icon ? svgIcon(item.icon, 'sm') : ''} <span class="context-menu-label">${item.label}</span><span class="context-menu-arrow">▸</span>`;

      // Подменю кладём в корень меню, а не внутрь пункта: у .context-menu-item
      // стоит overflow:hidden, из-за которого подменю обрезалось и не было видно.
      const submenu = document.createElement('div');
      submenu.className = 'context-menu context-submenu';
      submenu.style.position = 'absolute';
      submenu.style.zIndex = '1';
      submenu.style.display = 'none';

      populateSubmenu(submenu, Array.isArray(item.children) ? item.children : []);

      let closeTimer = null;
      let childrenLoaded = typeof item.children !== 'function';
      let childrenLoading = false;

      const positionSubmenu = () => {
        const pad = 8;
        const menuRect = contextMenuEl.getBoundingClientRect();
        submenu.style.maxHeight = Math.max(80, window.innerHeight - pad * 2) + 'px';
        submenu.style.overflowY = 'auto';

        const subWidth = submenu.offsetWidth;
        const subHeight = submenu.offsetHeight;

        // Позиция считается от корневого меню (оно position:fixed и является
        // offsetParent для абсолютного подменю).
        let left = parent.offsetLeft + parent.offsetWidth - 4;
        let top = parent.offsetTop;

        if (menuRect.left + left + subWidth > window.innerWidth - pad) {
          left = parent.offsetLeft - subWidth + 4;
          if (menuRect.left + left < pad) left = pad - menuRect.left;
        }
        if (menuRect.top + top + subHeight > window.innerHeight - pad) {
          top = parent.offsetTop + parent.offsetHeight - subHeight;
          if (menuRect.top + top < pad) top = pad - menuRect.top;
        }

        submenu.style.left = Math.round(left) + 'px';
        submenu.style.top = Math.round(top) + 'px';
      };

      const loadChildren = async () => {
        if (childrenLoaded || childrenLoading) return;
        childrenLoading = true;
        populateSubmenu(submenu, [{ label: t('common:loading'), disabled: true }]);
        positionSubmenu();

        try {
          const children = await item.children();
          if (!submenu.isConnected) return;
          populateSubmenu(submenu, children);
          childrenLoaded = true;
        } catch (err) {
          if (!submenu.isConnected) return;
          // Оставляем childrenLoaded = false, чтобы при следующем наведении
          // попробовать ещё раз.
          populateSubmenu(submenu, [{ label: t('common:contextMenu.loadFailed'), disabled: true }]);
        } finally {
          childrenLoading = false;
          if (submenu.isConnected && submenu.style.display !== 'none') positionSubmenu();
        }
      };

      const openSubmenu = () => {
        clearTimeout(closeTimer);
        // Одновременно показываем только одно подменю, иначе при быстром
        // переведении курсора «Статус» и «Ещё» накладываются друг на друга.
        contextMenuEl.querySelectorAll('.context-submenu').forEach(other => {
          if (other !== submenu) other.style.display = 'none';
        });
        submenu.style.display = 'block';
        positionSubmenu();
        loadChildren();
      };
      const scheduleClose = () => {
        clearTimeout(closeTimer);
        closeTimer = setTimeout(() => { submenu.style.display = 'none'; }, 140);
      };

      parent.addEventListener('mouseenter', openSubmenu);
      parent.addEventListener('mouseleave', scheduleClose);
      parent.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (submenu.style.display === 'none') openSubmenu();
        else submenu.style.display = 'none';
      });
      submenu.addEventListener('mouseenter', openSubmenu);
      submenu.addEventListener('mouseleave', scheduleClose);

      contextMenuEl.appendChild(parent);
      contextMenuEl.appendChild(submenu);
    } else {
      const mi = document.createElement('div');
      mi.className = 'context-menu-item' +
        (item.danger ? ' danger' : '') +
        (item.disabled ? ' disabled' : '');
      mi.innerHTML = `${item.icon ? svgIcon(item.icon, 'sm') : ''} ${item.label}`;
      if (!item.disabled) {
        mi.addEventListener('click', (ev) => {
          ev.stopPropagation();
          hideContextMenu();
          if (item.action) item.action();
        });
      }
      contextMenuEl.appendChild(mi);
    }
  });

  document.body.appendChild(contextMenuEl);

  // Позиционируем по фактическим размерам меню, чтобы оно не уходило за экран
  const pad = 8;
  const menuW = contextMenuEl.offsetWidth;
  const menuH = contextMenuEl.offsetHeight;
  let x = e.clientX;
  let y = e.clientY;
  if (x + menuW > window.innerWidth - pad) x = window.innerWidth - menuW - pad;
  if (x < pad) x = pad;
  if (y + menuH > window.innerHeight - pad) y = window.innerHeight - menuH - pad;
  if (y < pad) y = pad;
  contextMenuEl.style.left = x + 'px';
  contextMenuEl.style.top = y + 'px';

  setTimeout(() => {
    document.addEventListener('click', hideContextMenu, { once: true });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') hideContextMenu();
    }, { once: true });
  }, 0);
}

export function showContextMenu(e, projectId, options) {
  let proj = null;
  if (store.showTrash) {
    proj = store.trashProjects.find(p => p.id === projectId);
  } else {
    proj = store.projects.find(p => p.id === projectId);
  }
  if (!proj) {
    if (options && typeof options.onClose === 'function') options.onClose();
    return;
  }

  let items = [];

  if (store.showTrash) {
    // Меню для корзины
    items = [
      { label: t('common:contextMenu.restore'), icon: 'undo', action: () => restoreFromTrash(projectId) },
      { label: t('common:contextMenu.select'), icon: 'check', action: () => startSelection(projectId) },
      { separator: true },
      { label: t('common:contextMenu.deleteForever'), icon: 'trash', danger: true, action: () => permanentlyDelete(projectId, proj) }
    ];
  } else if (store.showArchive) {
    // Меню для архива
    items = [
      { label: t('common:actions.open'), icon: 'folder', action: () => openProjectFromMenu(projectId) },
      { label: t('common:actions.edit'), icon: 'edit', action: () => editProjectFromMenu(projectId) },
      { label: t('common:contextMenu.restoreFromArchive'), icon: 'undo', action: () => restoreFromArchive(projectId) },
      { label: t('common:contextMenu.select'), icon: 'check', action: () => startSelection(projectId) },
      { separator: true },
      { label: t('common:contextMenu.toTrash'), icon: 'trash', danger: true, action: () => moveToTrash(projectId, proj) }
    ];
  } else {
    // Обычное меню: основные действия держим на виду, остальное — в подменю.
    const folderContext = isFolderView();
    const favorite = isProjectFavorite(proj);
    const pinned = isProjectPinned(proj);

    const extraItems = [
      {
        label: favorite ? t('common:contextMenu.removeFavorite') : t('common:contextMenu.addFavorite'),
        icon: favorite ? 'star-filled' : 'star',
        action: () => toggleFavoriteFromMenu(projectId)
      },
      { label: t('common:contextMenu.toFolder'), icon: 'folder', action: () => openProjectFoldersMenu(projectId) }
    ];

    if (store.currentFolderId) {
      extraItems.push({ label: t('common:contextMenu.removeFromFolder'), icon: 'x', action: () => removeFromCurrentFolder(projectId) });
    }

    extraItems.push(
      { label: t('common:contextMenu.toArchive'), icon: 'archive', action: () => archiveProject(projectId) },
      { label: t('common:contextMenu.duplicate'), icon: 'duplicate', action: () => duplicateProjectFromMenu(projectId) },
      { label: t('common:contextMenu.select'), icon: 'check', action: () => startSelection(projectId) }
    );

    items = [
      { label: t('common:actions.open'), icon: 'folder', action: () => openProjectFromMenu(projectId) },
      { label: t('common:contextMenu.scripts'), icon: 'terminal', children: () => buildScriptsSubmenu(projectId) },
      { label: t('common:actions.edit'), icon: 'edit', action: () => editProjectFromMenu(projectId) },
      {
        label: pinned
          ? (folderContext ? t('common:contextMenu.unpinFolder') : t('common:contextMenu.unpin'))
          : (folderContext ? t('common:contextMenu.pinFolder') : t('common:contextMenu.pin')),
        icon: 'pin',
        action: () => togglePinnedFromMenu(projectId)
      },
      { label: t('common:contextMenu.status'), icon: 'clock', children: [
        { label: t(STATUS_KEYS.active), checked: proj.status === 'active', action: () => changeStatusFromMenu(projectId, 'active') },
        { label: t(STATUS_KEYS.paused), checked: proj.status === 'paused', action: () => changeStatusFromMenu(projectId, 'paused') },
        { label: t(STATUS_KEYS.done), checked: proj.status === 'done', action: () => changeStatusFromMenu(projectId, 'done') }
      ]},
      { label: t('common:contextMenu.more'), icon: 'ellipsis', children: extraItems },
      { separator: true },
      { label: t('common:contextMenu.toTrash'), icon: 'trash', danger: true, action: () => moveToTrash(projectId, proj) }
    ];
  }

  showMenu(e, items, options);
}

// ============ БЫСТРЫЙ ЗАПУСК СКРИПТОВ ============

async function buildScriptsSubmenu(projectId) {
  const proj = store.projects.find(p => p.id === projectId);
  if (!proj) return [];

  const openSection = {
    label: t('common:contextMenu.openScriptsSection'),
    icon: 'terminal',
    action: () => openScriptsTab(projectId)
  };

  // Без папки проекта команда не сможет выполниться — предупреждаем сразу,
  // а не после ошибки запуска.
  if (!proj.folder_path) {
    return [
      { label: t('common:contextMenu.chooseFolderFirst'), icon: 'alert', disabled: true },
      openSection
    ];
  }

  // В списке проектов уже есть количество скриптов — если их нет, не делаем
  // лишний запрос к API.
  if (proj.counts && Number(proj.counts.scripts) === 0) {
    return [
      { label: t('common:contextMenu.noScripts'), icon: 'terminal', disabled: true },
      openSection
    ];
  }

  let scripts;
  try {
    const data = await api.getScripts(projectId);
    scripts = data && Array.isArray(data.scripts) ? data.scripts : [];
  } catch (err) {
    return [{ label: t('common:contextMenu.scriptsLoadFailed'), icon: 'alert', disabled: true }];
  }

  if (!scripts.length) {
    return [
      { label: t('common:contextMenu.noScripts'), icon: 'terminal', disabled: true },
      openSection
    ];
  }

  const items = scripts.map(script => {
    const running = !!script.running;
    const name = escapeHTML(script.name || script.command || t('common:contextMenu.scriptDefaultName'));
    return {
      label: running ? t('common:contextMenu.scriptRestart', { name }) : name,
      icon: running ? 'refresh' : 'play',
      action: running
        ? () => restartScriptFromMenu(projectId, script)
        : () => runScriptFromMenu(projectId, script)
    };
  });

  if (scripts.some(script => script.running)) {
    items.push({ separator: true });
    items.push({
      label: t('common:contextMenu.stopAllScripts'),
      icon: 'stop',
      action: () => stopAllScriptsFromMenu(projectId)
    });
  }

  items.push({ separator: true });
  items.push(openSection);
  return items;
}

async function runScriptFromMenu(projectId, script) {
  if (script.confirm) {
    const ok = await confirmScriptRun(script);
    if (!ok) return;
  }
  try {
    await api.runScript(projectId, script.id);
    showToast(t('common:contextMenu.scriptRunToast', { name: script.name }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:contextMenu.scriptRunFailed')), true);
  }
}

async function restartScriptFromMenu(projectId, script) {
  try {
    await api.restartScript(projectId, script.id);
    showToast(t('common:contextMenu.scriptRestartToast', { name: script.name }));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:contextMenu.scriptRestartFailed')), true);
  }
}

async function stopAllScriptsFromMenu(projectId) {
  try {
    await api.stopAllScripts(projectId);
    showToast(t('common:contextMenu.scriptStopAllToast'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:contextMenu.scriptStopFailed')), true);
  }
}

async function openScriptsTab(projectId) {
  store.currentProjectId = projectId;
  store.currentView = 'detail';
  store.currentDetailTab = 'scripts';
  const { render } = await import('../app.js');
  render();
}

function confirmScriptRun(script) {
  return new Promise(resolve => {
    const body =
      '<p class="script-confirm-text">' + escapeHTML(t('common:contextMenu.scriptConfirm', { name: script.name })) + '</p>' +
      '<pre class="script-confirm-command">' + escapeHTML(script.command || '') + '</pre>';
    const overlay = openModal(t('common:contextMenu.scriptConfirmTitle'), body, null, {
      footer:
        '<button class="btn btn-secondary" id="ctxScriptCancel" type="button">' + escapeHTML(t('common:actions.cancel')) + '</button>' +
        '<button class="btn btn-primary" id="ctxScriptOk" type="button">' + escapeHTML(t('common:actions.start')) + '</button>'
    });
    const done = value => {
      overlay.remove();
      resolve(value);
    };
    overlay.querySelector('#ctxScriptCancel').addEventListener('click', () => done(false));
    overlay.querySelector('#ctxScriptOk').addEventListener('click', () => done(true));
  });
}

function hideContextMenu(immediate) {
  const el = contextMenuEl;
  const onClose = contextMenuOnClose;
  contextMenuEl = null;
  contextMenuOnClose = null;
  if (onClose) {
    try { onClose(); } catch (err) { /* */ }
  }
  if (!el) return;
  if (immediate === true) {
    el.remove();
    return;
  }
  if (el.classList.contains('closing')) return;
  el.classList.add('closing');
  setTimeout(() => el.remove(), 140);
}

// ============ ОБЫЧНЫЕ ДЕЙСТВИЯ ============

async function startSelection(id) {
  store.selectionMode = true;
  store.selectedIds = [id];
  const { render } = await import('../app.js');
  render();
}

async function openProjectFromMenu(id) {
  store.currentProjectId = id;
  store.currentView = 'detail';
  store.currentDetailTab = 'notes';
  const { render } = await import('../app.js');
  render();
}

async function editProjectFromMenu(id) {
  const { openEditProjectModal } = await import('./modal-edit.js');
  const { loadProjects, render } = await import('../app.js');
  openEditProjectModal(id, async () => {
    await loadProjects();
    render();
  });
}

async function duplicateProjectFromMenu(id) {
  const proj = store.projects.find(p => p.id === id);
  if (!proj) return;
  try {
    await api.createProject({
      name: t('common:contextMenu.duplicateName', { name: proj.name || t('common:untitled') }),
      description: proj.description,
      tags: proj.tags || [],
      status: proj.status,
      priority: proj.priority,
      color: proj.color,
      deadline: proj.deadline,
      startDate: proj.start_date,
      estimatedHours: proj.estimated_hours
    });
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    render();
    showToast(t('common:contextMenu.projectDuplicated'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function toggleFavoriteFromMenu(id) {
  const proj = store.projects.find(p => p.id === id);
  if (!proj) return;
  const next = !isProjectFavorite(proj);
  try {
    await setProjectFavorite(proj, next);
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    render();
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function togglePinnedFromMenu(id) {
  const proj = store.projects.find(p => p.id === id);
  if (!proj) return;
  const next = !isProjectPinned(proj);
  const inFolder = isFolderView();
  try {
    await setProjectPinned(proj, next);
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    render();
    if (inFolder) {
      showToast(next ? t('common:contextMenu.pinnedInFolder') : t('common:contextMenu.unpinnedInFolder'));
    } else {
      showToast(next ? t('common:contextMenu.pinned') : t('common:contextMenu.unpinned'));
    }
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function openProjectFoldersMenu(id) {
  const { openProjectFoldersModal } = await import('./folders.js');
  openProjectFoldersModal(id);
}

async function removeFromCurrentFolder(id) {
  const folderId = store.currentFolderId;
  if (!folderId) return;
  try {
    await api.removeProjectFromFolder(folderId, id);
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    render();
    showToast(t('common:contextMenu.removedFromFolder'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function changeStatusFromMenu(id, status) {
  try {
    await api.updateProject(id, { status });
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    render();
    showToast(t('common:contextMenu.statusChanged'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function archiveProject(id) {
  try {
    await api.updateProject(id, { status: 'archive' });
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    store.showArchive = false;
    render();
    showToast(t('common:contextMenu.archived'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function restoreFromArchive(id) {
  const proj = store.projects.find(p => p.id === id);
  const prev = proj && proj.archived_from;
  const status = (prev && prev !== 'archive' && CONFIG.STATUSES.indexOf(prev) !== -1) ? prev : 'active';
  try {
    await api.updateProject(id, { status });
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    store.showArchive = true;
    render();
    showToast(t('common:contextMenu.restoredFromArchive'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

// ============ КОРЗИНА ============

async function moveToTrash(id, proj) {
  const { requirePassword } = await import('../security.js');
  if (!(await requirePassword(t('common:contextMenu.trashPrompt')))) return;

  const body = `
    <p>${escapeHTML(t('common:contextMenu.trashBody', { name: proj.name || t('common:untitled') }))}</p>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('common:contextMenu.toTrash'))}</button>
    </div>
  `;

  openModal(t('common:contextMenu.trashTitle'), body, async () => {
    try {
      await api.deleteProject(id);
      const { loadProjects, render } = await import('../app.js');
      await loadProjects();
      render();
      showToast(t('common:contextMenu.movedToTrash'));
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
    }
    return true;
  });
}

async function restoreFromTrash(id) {
  try {
    await api.deleteProject(id);
    const { loadProjects, render } = await import('../app.js');
    await loadProjects();
    store.showTrash = true;
    store.showArchive = false;
    render();
    showToast(t('common:contextMenu.restored'));
  } catch (err) {
    showToast(getErrorMessage(err, t, t('common:actions.error')), true);
  }
}

async function permanentlyDelete(id, proj) {
  const { requirePassword } = await import('../security.js');
  if (!(await requirePassword(t('common:contextMenu.deletePrompt')))) return;

  const body = `
    <p>${escapeHTML(t('common:contextMenu.deleteBody', { name: proj.name || t('common:untitled') }))}</p>
    <p style="font-size:12px;color:var(--text-secondary)">${escapeHTML(t('common:contextMenu.deleteWarning'))}</p>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x">${escapeHTML(t('common:actions.cancel'))}</button>
      <button class="btn btn-danger" id="modalSaveBtn">${escapeHTML(t('common:contextMenu.deleteForever'))}</button>
    </div>
  `;

  openModal(t('common:contextMenu.deleteTitle'), body, async () => {
    try {
      await api.deleteProject(id, true);
      const { loadProjects, render } = await import('../app.js');
      await loadProjects();
      store.showTrash = true;
      store.showArchive = false;
      render();
      showToast(t('common:contextMenu.deleted'));
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
    }
    return true;
  });
}