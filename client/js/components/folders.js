import store from '../store.js';
import api from '../api.js';
import CONFIG from '../config.js';
import { svgIcon, escapeHTML, showToast } from '../utils/dom.js';
import { openModal } from './modal.js';

function findFolder(folderId) {
  var folders = store.folders || [];
  for (var i = 0; i < folders.length; i++) {
    if (folders[i].id === folderId) return folders[i];
  }
  return null;
}

async function refreshApp() {
  const { loadProjects, render } = await import('../app.js');
  await loadProjects();
  render();
}

function colorOptionsHTML(selected) {
  return CONFIG.COLORS.map(function(color, index) {
    var active = (selected ? selected === color : index === 0) ? ' selected' : '';
    return '<span class="color-option' + active + '" style="background:' + color + '" data-color="' + color + '"></span>';
  }).join('');
}

function wireColorPicker(overlay) {
  var options = overlay.querySelector('#folderColorOptions');
  var hidden = overlay.querySelector('#folderColor');
  if (!options || !hidden) return;

  options.addEventListener('click', function(e) {
    var option = e.target.closest ? e.target.closest('.color-option') : null;
    if (!option) return;
    options.querySelectorAll('.color-option').forEach(function(el) { el.classList.remove('selected'); });
    option.classList.add('selected');
    hidden.value = option.dataset.color;
  });
}

function folderBody(name, color) {
  return `
    <div class="form-group">
      <label class="form-label">Название папки <span class="req">*</span></label>
      <input class="form-input" id="folderName" maxlength="80" placeholder="Например, Работа" value="${escapeHTML(name || '')}" autofocus>
    </div>
    <div class="form-group">
      <span class="form-label">Цвет</span>
      <div class="color-options" id="folderColorOptions">${colorOptionsHTML(color)}</div>
      <input type="hidden" id="folderColor" value="${escapeHTML(color || CONFIG.COLORS[0])}">
    </div>
  `;
}

const FOLDER_MODAL_FOOTER = `
  <button class="btn btn-secondary modal-close-x" type="button">Отмена</button>
  <button class="btn btn-primary" id="modalSaveBtn" type="button">Сохранить</button>
`;

export function openCreateFolderModal(onCreated) {
  const overlay = openModal('Новая папка', folderBody('', CONFIG.COLORS[0]), async (el) => {
    const name = el.querySelector('#folderName').value.trim();
    if (!name) {
      showToast('Введите название папки', true);
      return false;
    }

    try {
      await api.createFolder({
        name: name,
        color: el.querySelector('#folderColor').value
      });
      showToast('Папка создана');
      await refreshApp();
      if (onCreated) await onCreated();
      return true;
    } catch (err) {
      showToast(err.message || 'Ошибка', true);
      return false;
    }
  }, {
    subtitle: 'Соберите проекты по направлениям',
    footer: FOLDER_MODAL_FOOTER
  });

  wireColorPicker(overlay);
  const input = overlay.querySelector('#folderName');
  if (input) setTimeout(function() { input.focus(); input.select(); }, 30);
}

export function openEditFolderModal(folderId) {
  const folder = findFolder(folderId);
  if (!folder) return;

  const overlay = openModal('Изменить папку', folderBody(folder.name, folder.color), async (el) => {
    const name = el.querySelector('#folderName').value.trim();
    if (!name) {
      showToast('Введите название папки', true);
      return false;
    }

    try {
      await api.updateFolder(folder.id, {
        name: name,
        color: el.querySelector('#folderColor').value
      });
      await refreshApp();
      showToast('Папка обновлена');
      return true;
    } catch (err) {
      showToast(err.message || 'Ошибка', true);
      return false;
    }
  }, {
    footer: FOLDER_MODAL_FOOTER
  });

  wireColorPicker(overlay);
  const input = overlay.querySelector('#folderName');
  if (input) setTimeout(function() { input.focus(); input.select(); }, 30);
}

export function openDeleteFolderModal(folderId) {
  const folder = findFolder(folderId);
  if (!folder) return;

  const body = `
    <p>Удалить папку <strong>${escapeHTML(folder.name)}</strong>?</p>
    <p class="folder-modal-hint">Проекты останутся на месте — удалится только папка.</p>
    <div class="form-row">
      <button class="btn btn-secondary modal-close-x" type="button">Отмена</button>
      <button class="btn btn-danger" id="modalSaveBtn" type="button">Удалить папку</button>
    </div>
  `;

  openModal('Удалить папку', body, async () => {
    try {
      await api.deleteFolder(folder.id);
      if (store.currentFolderId === folder.id) store.currentFolderId = null;
      await refreshApp();
      showToast('Папка удалена');
      return true;
    } catch (err) {
      showToast(err.message || 'Ошибка', true);
      return false;
    }
  });
}

export function openProjectFoldersModal(projectId) {
  const project = (store.projects || []).find(function(p) { return p.id === projectId; });
  if (!project) return;

  const folders = store.folders || [];
  let rows = '';

  if (folders.length) {
    rows = folders.map(function(folder) {
      const checked = (folder.projectIds || []).indexOf(projectId) !== -1;
      return `
        <label class="folder-check-row">
          <input type="checkbox" data-folder-id="${escapeHTML(folder.id)}"${checked ? ' checked' : ''}>
          <span class="folder-check-dot" style="background:${escapeHTML(folder.color || '#0071e3')}"></span>
          <span class="folder-check-name">${escapeHTML(folder.name)}</span>
        </label>
      `;
    }).join('');
  } else {
    rows = '<p class="folder-modal-empty">Папок пока нет.</p>';
  }

  const body = `
    <div class="folder-picker-project">
      <span class="folder-picker-project-name">${escapeHTML(project.name || 'Без названия')}</span>
      <span class="folder-picker-project-hint">Отметьте папки, где должен быть проект</span>
    </div>
    <div class="folder-check-list">${rows}</div>
    <button class="btn btn-sm btn-secondary folder-create-inline" id="folderCreateFromPicker" type="button">
      ${svgIcon('plus', 'sm')} Новая папка
    </button>
  `;

  const overlay = openModal('Папки проекта', body, async () => {
    try {
      const changed = [];
      overlay.querySelectorAll('#folderProjectList input, .folder-check-list input[type="checkbox"]').forEach(function(input) {
        const folderId = input.dataset.folderId;
        const folder = findFolder(folderId);
        if (!folder) return;
        const wasIn = (folder.projectIds || []).indexOf(projectId) !== -1;
        const willBeIn = input.checked;
        if (wasIn === willBeIn) return;
        let ids = (folder.projectIds || []).slice();
        if (willBeIn) ids.push(projectId);
        else ids = ids.filter(function(id) { return id !== projectId; });
        changed.push(api.setFolderProjects(folderId, ids));
      });

      await Promise.all(changed);
      await refreshApp();
      showToast(changed.length ? 'Папки проекта обновлены' : 'Изменений нет');
      return true;
    } catch (err) {
      showToast(err.message || 'Ошибка', true);
      return false;
    }
  }, {
    subtitle: 'Проект может находиться сразу в нескольких папках',
    footer: FOLDER_MODAL_FOOTER
  });

  const createBtn = overlay.querySelector('#folderCreateFromPicker');
  if (createBtn) {
    createBtn.addEventListener('click', function() {
      openCreateFolderModal(function() {
        openProjectFoldersModal(projectId);
      });
    });
  }
}

export function openFolderProjectsModal(folderId) {
  const folder = findFolder(folderId);
  if (!folder) return;

  const projects = (store.projects || []).filter(function(p) {
    return !p.deleted_at && p.status !== 'archive';
  });

  let rows = '';
  if (projects.length) {
    rows = projects.map(function(project) {
      const checked = (folder.projectIds || []).indexOf(project.id) !== -1;
      return `
        <label class="folder-check-row">
          <input type="checkbox" value="${escapeHTML(project.id)}"${checked ? ' checked' : ''}>
          <span class="folder-check-dot" style="background:${escapeHTML(project.color || '#0071e3')}"></span>
          <span class="folder-check-name">${escapeHTML(project.name || 'Без названия')}</span>
          <span class="folder-check-meta">${escapeHTML(CONFIG.STATUS_LABELS[project.status] || project.status || '')}</span>
        </label>
      `;
    }).join('');
  } else {
    rows = '<p class="folder-modal-empty">Нет доступных проектов.</p>';
  }

  const body = `
    <div class="folder-picker-head">
      <input class="form-input" id="folderProjectSearch" placeholder="Поиск проекта...">
      <button class="btn btn-sm btn-secondary" id="folderProjectToggleAll" type="button">Выбрать все</button>
    </div>
    <div class="folder-check-list folder-check-list-tall" id="folderProjectList">${rows}</div>
  `;

  const overlay = openModal('Проекты в папке', body, async () => {
    const available = {};
    projects.forEach(function(project) { available[project.id] = true; });

    // Сохраняем проекты, которых нет в списке (например, архивные),
    // чтобы редактирование папки не выкидывало их из неё.
    const ids = (folder.projectIds || []).filter(function(id) { return !available[id]; });

    overlay.querySelectorAll('#folderProjectList input[type="checkbox"]:checked').forEach(function(input) {
      if (input.value) ids.push(input.value);
    });

    try {
      await api.setFolderProjects(folder.id, ids);
      await refreshApp();
      showToast('Папка обновлена');
      return true;
    } catch (err) {
      showToast(err.message || 'Ошибка', true);
      return false;
    }
  }, {
    subtitle: escapeHTML(folder.name),
    footer: FOLDER_MODAL_FOOTER
  });

  const search = overlay.querySelector('#folderProjectSearch');
  if (search) {
    search.addEventListener('input', function() {
      const q = search.value.trim().toLowerCase();
      overlay.querySelectorAll('#folderProjectList .folder-check-row').forEach(function(row) {
        const nameEl = row.querySelector('.folder-check-name');
        const name = nameEl ? nameEl.textContent.toLowerCase() : '';
        row.style.display = !q || name.indexOf(q) !== -1 ? '' : 'none';
      });
    });
  }

  const toggleAll = overlay.querySelector('#folderProjectToggleAll');
  if (toggleAll) {
    toggleAll.addEventListener('click', function() {
      const visible = [];
      overlay.querySelectorAll('#folderProjectList .folder-check-row').forEach(function(row) {
        if (row.style.display !== 'none') visible.push(row);
      });
      const allChecked = visible.length > 0 && visible.every(function(row) {
        const input = row.querySelector('input[type="checkbox"]');
        return input && input.checked;
      });
      visible.forEach(function(row) {
        const input = row.querySelector('input[type="checkbox"]');
        if (input) input.checked = !allChecked;
      });
      toggleAll.textContent = allChecked ? 'Выбрать все' : 'Снять выбор';
    });
  }
}

export function openBulkFoldersModal(projectIds) {
  if (!projectIds || !projectIds.length) return;

  const folders = store.folders || [];
  const selectedSet = {};
  projectIds.forEach(function(id) { selectedSet[id] = true; });
  let rows = '';

  if (folders.length) {
    rows = folders.map(function(folder) {
      const folderIds = folder.projectIds || [];
      const inCount = projectIds.filter(function(id) {
        return folderIds.indexOf(id) !== -1;
      }).length;
      const allIn = inCount === projectIds.length;
      const someIn = inCount > 0 && !allIn;
      return `
        <label class="folder-check-row">
          <input type="checkbox" data-folder-id="${escapeHTML(folder.id)}"${allIn ? ' checked' : ''}${someIn ? ' data-indeterminate="1"' : ''}>
          <span class="folder-check-dot" style="background:${escapeHTML(folder.color || '#0071e3')}"></span>
          <span class="folder-check-name">${escapeHTML(folder.name)}</span>
          <span class="folder-check-meta">${inCount}/${projectIds.length}</span>
        </label>
      `;
    }).join('');
  } else {
    rows = '<p class="folder-modal-empty">Папок пока нет.</p>';
  }

  const body = `
    <p class="folder-modal-hint">Выбрано проектов: <strong>${projectIds.length}</strong>. Отметьте папки, где они должны находиться.</p>
    <div class="folder-check-list">${rows}</div>
    <button class="btn btn-sm btn-secondary folder-create-inline" id="bulkFolderCreate" type="button">
      ${svgIcon('plus', 'sm')} Новая папка
    </button>
  `;

  const overlay = openModal('Добавить в папки', body, async () => {
    const updates = [];

    overlay.querySelectorAll('.folder-check-list input[type="checkbox"]').forEach(function(input) {
      const folderId = input.dataset.folderId;
      if (!folderId) return;

      // Частичное состояние (проекты есть только в некоторых папках)
      // не трогаем, пока пользователь явно не кликнул по чекбоксу.
      if (input.indeterminate) return;

      const folder = findFolder(folderId);
      if (!folder) return;

      const currentIds = (folder.projectIds || []).slice();

      if (input.checked) {
        const hasAll = projectIds.every(function(id) { return currentIds.indexOf(id) !== -1; });
        if (hasAll) return;
        projectIds.forEach(function(id) {
          if (currentIds.indexOf(id) === -1) currentIds.push(id);
        });
      } else {
        const withoutSelected = currentIds.filter(function(id) { return !selectedSet[id]; });
        if (withoutSelected.length === currentIds.length) return;
        currentIds.length = 0;
        Array.prototype.push.apply(currentIds, withoutSelected);
      }

      updates.push(api.setFolderProjects(folderId, currentIds));
    });

    if (!updates.length) {
      showToast('Изменений нет');
      return true;
    }

    try {
      await Promise.all(updates);
      store.selectionMode = false;
      store.selectedIds = [];
      await refreshApp();
      showToast(projectIds.length === 1 ? 'Проект перемещён в папки' : 'Проекты перемещены в папки');
      return true;
    } catch (err) {
      showToast(err.message || 'Ошибка', true);
      return false;
    }
  }, {
    subtitle: 'Можно выбрать несколько папок',
    footer: FOLDER_MODAL_FOOTER
  });

  overlay.querySelectorAll('.folder-check-list input[data-indeterminate="1"]').forEach(function(input) {
    input.indeterminate = true;
    input.addEventListener('change', function() {
      input.indeterminate = false;
    });
  });

  const createBtn = overlay.querySelector('#bulkFolderCreate');
  if (createBtn) {
    createBtn.addEventListener('click', function() {
      openCreateFolderModal(function() {
        openBulkFoldersModal(projectIds);
      });
    });
  }
}

export async function addProjectsToFolder(folderId, projectIds) {
  const folder = findFolder(folderId);
  if (!folder || !projectIds || !projectIds.length) return;

  const existing = {};
  (folder.projectIds || []).forEach(function(id) { existing[id] = true; });
  const newIds = projectIds.filter(function(id) { return !existing[id]; });

  if (!newIds.length) {
    showToast('Проекты уже в папке «' + folder.name + '»');
    return;
  }

  try {
    await api.addProjectsToFolder(folderId, newIds);
    await refreshApp();
    showToast(newIds.length === 1
      ? 'Проект добавлен в папку «' + folder.name + '»'
      : 'Проекты добавлены в папку «' + folder.name + '»');
  } catch (err) {
    showToast(err.message || 'Ошибка', true);
  }
}
