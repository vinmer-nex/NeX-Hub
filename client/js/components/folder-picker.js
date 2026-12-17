import api from '../api.js';
import { openModal } from './modal.js';
import { svgIcon, escapeHTML, showToast } from '../utils/dom.js';
import { t, has } from '../i18n/runtime.mjs';
import { getErrorMessage, renderErrorBlockHTML } from '../utils/errors.mjs';

const PLACE_ICONS = {
  home: 'home',
  desktop: 'monitor',
  desktopOneDrive: 'monitor',
  documents: 'folder',
  documentsOneDrive: 'folder',
  downloads: 'download',
  pictures: 'image',
  videos: 'video',
  music: 'music'
};

function placeKeySuffix(id) {
  if (typeof id !== 'string' || id.indexOf('builtin:place.') !== 0) return '';
  return id.slice('builtin:place.'.length);
}

function placeLabel(place) {
  const suffix = placeKeySuffix(place && place.id);
  if (suffix) {
    const key = 'builtins:place.' + suffix;
    if (has(key)) return t(key);
  }
  return (place && place.name) || '';
}

function placeIcon(place) {
  const suffix = placeKeySuffix(place && place.id);
  return svgIcon(PLACE_ICONS[suffix] || 'folder', 'sm');
}

export function openFolderPicker(projectId, currentPath, onSelect) {
  const state = { path: currentPath || '', parent: null, dirs: [], places: [], drives: [] };

  const body = `
    <div class="folder-picker">
      <div class="fp-layout">
        <aside class="fp-side" id="fpSide"></aside>
        <div class="fp-main">
          <div class="fp-toolbar">
            <button type="button" class="btn btn-sm btn-secondary" id="fpUp" title="${escapeHTML(t('errors-ui:folderPicker.up'))}">${svgIcon('arrow-up', 'sm')}</button>
            <input class="form-input fp-path" id="fpPath" type="text" placeholder="${escapeHTML(t('errors-ui:folderPicker.pathPlaceholder'))}" value="${escapeHTML(currentPath || '')}">
            <button type="button" class="btn btn-sm btn-secondary" id="fpGo">${escapeHTML(t('errors-ui:folderPicker.go'))}</button>
          </div>
          <div class="fp-list" id="fpList"></div>
        </div>
      </div>
    </div>
  `;

  const footer = `
    <button class="btn btn-secondary modal-close-x" type="button">${escapeHTML(t('common:actions.cancel'))}</button>
    <button class="btn btn-primary" id="modalSaveBtn" type="button">${escapeHTML(t('errors-ui:folderPicker.select'))}</button>
  `;

  const overlay = openModal(t('errors-ui:folderPicker.title'), body, async () => {
    if (!state.path) {
      showToast(t('errors-ui:folderPicker.choose'), true);
      return false;
    }
    try {
      await api.setFolder(projectId, state.path);
      showToast(t('errors-ui:folderPicker.selected'));
      if (onSelect) await onSelect(state.path);
      return true;
    } catch (err) {
      showToast(getErrorMessage(err, t, t('common:actions.error')), true);
      return false;
    }
  }, { footer });

  const sideEl = overlay.querySelector('#fpSide');
  const listEl = overlay.querySelector('#fpList');
  const pathInput = overlay.querySelector('#fpPath');
  const upBtn = overlay.querySelector('#fpUp');
  const goBtn = overlay.querySelector('#fpGo');

  function navItem(name, p, iconHtml) {
    const active = state.path && p.toLowerCase() === state.path.toLowerCase() ? ' active' : '';
    return '<button type="button" class="fp-nav-item' + active + '" data-path="' + escapeHTML(p) + '">' +
      iconHtml + '<span class="fp-nav-name">' + escapeHTML(name) + '</span>' +
    '</button>';
  }

  function renderSide() {
    let html = '';
    if (state.places && state.places.length) {
      html += '<div class="fp-nav-title">' + escapeHTML(t('errors-ui:folderPicker.quickAccess')) + '</div>';
      html += state.places.map(function(p) { return navItem(placeLabel(p), p.path, placeIcon(p)); }).join('');
    }
    if (state.drives && state.drives.length) {
      html += '<div class="fp-nav-title">' + escapeHTML(t('errors-ui:folderPicker.computer')) + '</div>';
      html += state.drives.map(function(d) { return navItem(d.name, d.path, svgIcon('drive', 'sm')); }).join('');
    }
    sideEl.innerHTML = html;
    sideEl.querySelectorAll('.fp-nav-item').forEach(function(el) {
      el.addEventListener('click', function() { navigate(el.dataset.path); });
    });
  }

  function renderList() {
    if (!state.dirs.length) {
      listEl.innerHTML = '<p class="fp-empty">' + escapeHTML(t('errors-ui:folderPicker.noSubfolders')) + '</p>';
      return;
    }
    listEl.innerHTML = state.dirs.map(function(d) {
      return '<div class="fp-item" data-path="' + escapeHTML(d.path) + '">' +
        svgIcon('folder', 'sm') + ' <span>' + escapeHTML(d.name) + '</span>' +
      '</div>';
    }).join('');
    listEl.querySelectorAll('.fp-item').forEach(function(el) {
      el.addEventListener('click', function() { navigate(el.dataset.path); });
    });
  }

  async function navigate(fsPath) {
    listEl.innerHTML = '<p class="fp-empty">' + escapeHTML(t('common:loading')) + '</p>';
    try {
      const data = await api.browseFs(fsPath);
      state.path = data.path;
      state.parent = data.parent;
      state.dirs = data.dirs || [];
      state.places = data.places || state.places;
      state.drives = data.drives || state.drives;
      pathInput.value = data.path || '';
      upBtn.disabled = !data.parent;
      renderSide();
      renderList();
    } catch (err) {
      listEl.innerHTML = '<div class="fp-empty">' +
        renderErrorBlockHTML(err, t, t('git:error.openFolderFailed')) + '</div>';
    }
  }

  upBtn.addEventListener('click', function() {
    if (state.parent) navigate(state.parent);
  });

  goBtn.addEventListener('click', function() {
    navigate(pathInput.value.trim());
  });

  pathInput.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      navigate(pathInput.value.trim());
    }
  });

  navigate(currentPath || '');
}
