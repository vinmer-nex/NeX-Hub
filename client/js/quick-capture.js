import { accentPalette } from './appearance.js';
import { initI18n, t, onLanguageChanged } from './i18n/runtime.mjs';
import { getErrorMessage } from './utils/errors.mjs';

const bridge = window.nexhubQuickCapture;

const ui = {
  close: document.getElementById('qcClose'),
  open: document.getElementById('qcOpen'),
  save: document.getElementById('qcSave'),
  text: document.getElementById('qcText'),
  project: document.getElementById('qcProject'),
  folder: document.getElementById('qcFolder'),
  folderRow: document.getElementById('qcFolderRow'),
  priority: document.getElementById('qcPriority'),
  priorityRow: document.getElementById('qcPriorityRow'),
  status: document.getElementById('qcStatus'),
  kinds: Array.from(document.querySelectorAll('.qc-kind'))
};

const state = {
  kind: 'note',
  context: null,
  saving: false,
  closeTimer: null,
  folderProjectId: null,
  status: { key: null, params: null, raw: '', type: '', error: null, fallbackKey: '' }
};

function isDark() {
  return document.documentElement.classList.contains('dark-theme');
}

// Тема и акцент живут в localStorage основного окна. Перечитываем их при
// каждом показе, чтобы свёрнутое окно захвата не отставало от настроек.
function applyTheme() {
  let dark = false;
  try {
    const mode = localStorage.getItem('themeMode');
    const legacy = localStorage.getItem('theme');
    if (mode === 'dark') dark = true;
    else if (mode === 'light') dark = false;
    else if (mode === 'system') {
      dark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } else {
      dark = legacy === 'dark';
    }
  } catch (e) {
    dark = document.documentElement.classList.contains('dark-theme');
  }

  document.documentElement.classList.toggle('dark-theme', dark);
  document.body.classList.toggle('dark-theme', dark);
  document.documentElement.style.backgroundColor = dark ? '#0b0b0c' : '#f2f0ea';
}

// Акцент берём из localStorage основного окна и считаем по той же формуле,
// что и главное окно (включая осветление кастомного цвета в тёмной теме).
function applyAccent() {
  const id = localStorage.getItem('accent') || 'clay';
  const palette = accentPalette(id, isDark());
  if (!palette) return;

  const vars = {
    '--accent': palette.accent,
    '--accent-hover': palette.hover,
    '--accent-light': palette.light
  };
  const targets = [document.documentElement.style, document.body.style];
  targets.forEach(function(target) {
    Object.keys(vars).forEach(function(key) {
      target.setProperty(key, vars[key]);
    });
  });
}

function applyI18nAttributes(scope) {
  if (!scope) return;
  if (scope.nodeType === 1) applyI18nToElement(scope);
  if (scope.querySelectorAll) {
    scope.querySelectorAll('[data-i18n], [data-i18n-title], [data-i18n-aria-label], [data-i18n-placeholder]')
      .forEach(applyI18nToElement);
  }
}

function applyI18nToElement(el) {
  if (!el || el.nodeType !== 1) return;
  const textKey = el.getAttribute('data-i18n');
  if (textKey) el.textContent = t(textKey);
  const titleKey = el.getAttribute('data-i18n-title');
  if (titleKey) el.title = t(titleKey);
  const ariaKey = el.getAttribute('data-i18n-aria-label');
  if (ariaKey) el.setAttribute('aria-label', t(ariaKey));
  const placeholderKey = el.getAttribute('data-i18n-placeholder');
  if (placeholderKey) el.setAttribute('placeholder', t(placeholderKey));
}

function renderStatus() {
  if (!ui.status) return;
  const status = state.status;
  let message = status.raw || '';
  if (status.key) {
    message = t(status.key, status.params || undefined);
  } else if (status.error) {
    message = getErrorMessage(status.error, t, status.fallbackKey ? t(status.fallbackKey) : '');
  }
  ui.status.textContent = message;
  ui.status.className = 'qc-status' + (status.type ? ' ' + status.type : '');
}

function setStatusKey(key, params, type) {
  state.status = {
    key: key || null,
    params: params || null,
    raw: '',
    type: type || '',
    error: null,
    fallbackKey: ''
  };
  renderStatus();
}

function setStatusRaw(message, type) {
  state.status = {
    key: null,
    params: null,
    raw: message || '',
    type: type || '',
    error: null,
    fallbackKey: ''
  };
  renderStatus();
}

function setStatusError(error, fallbackKey) {
  state.status = {
    key: null,
    params: null,
    raw: '',
    type: 'error',
    error: error || null,
    fallbackKey: fallbackKey || ''
  };
  renderStatus();
}

function clearStatus() {
  setStatusRaw('', '');
}

function clearCloseTimer() {
  if (state.closeTimer) {
    clearTimeout(state.closeTimer);
    state.closeTimer = null;
  }
}

function projectOptions() {
  const context = state.context;
  if (!context || !context.user) {
    return [{ value: '', label: t('quick-capture:project.signInOption') }];
  }
  const projects = Array.isArray(context.projects) ? context.projects : [];
  if (!projects.length) {
    return [{ value: '', label: t('quick-capture:project.noProjectsOption') }];
  }
  return projects.map(function(project) {
    return { value: project.id, label: project.name };
  });
}

function currentProject() {
  const context = state.context || {};
  const projects = Array.isArray(context.projects) ? context.projects : [];
  const id = ui.project ? ui.project.value : '';
  return projects.find(function(project) { return String(project.id) === String(id); }) || null;
}

function renderFolders() {
  if (!ui.folder) return;
  const context = state.context || {};
  const project = currentProject();
  const categories = project && Array.isArray(project.categories) ? project.categories : [];
  const previous = ui.folder.value;
  const projectId = project ? String(project.id) : '';
  const projectChanged = projectId !== state.folderProjectId;
  const remembered = context.lastCategories && projectId
    ? context.lastCategories[projectId]
    : null;

  ui.folder.innerHTML = '';

  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = categories.length
    ? t('quick-capture:folder.noFolder')
    : t('quick-capture:folder.noFoldersInProject');
  ui.folder.appendChild(empty);

  categories.forEach(function(category) {
    const el = document.createElement('option');
    el.value = String(category.id);
    el.textContent = category.name;
    ui.folder.appendChild(el);
  });

  // При смене проекта папка из прошлого проекта не должна «переезжать»:
  // берём запомненную папку именно этого проекта.
  const wanted = projectChanged ? remembered : (previous || remembered);
  if (wanted && categories.some(function(category) { return String(category.id) === String(wanted); })) {
    ui.folder.value = String(wanted);
  } else {
    ui.folder.value = '';
  }
  state.folderProjectId = projectId;

  ui.folder.disabled = !(context.user && project);
}

function renderProjects() {
  if (!ui.project) return;
  const previous = ui.project.value;
  const context = state.context || {};
  const options = projectOptions();

  ui.project.innerHTML = '';
  options.forEach(function(option) {
    const el = document.createElement('option');
    el.value = option.value;
    el.textContent = option.label;
    ui.project.appendChild(el);
  });

  const wanted = previous || context.defaultProjectId;
  if (wanted && options.some(function(option) { return option.value === wanted; })) {
    ui.project.value = wanted;
  } else if (options.length) {
    ui.project.value = options[0].value;
  }

  const editable = !!(context.user && options.length && options[0].value);
  ui.project.disabled = !editable;
  ui.save.disabled = !editable || state.saving;
  ui.open.disabled = !editable;

  renderFolders();
}

function setPriority(value) {
  if (!ui.priority) return;
  const allowed = ['p0', 'p1', 'p2', 'p3', 'p4'];
  ui.priority.value = allowed.indexOf(value) !== -1 ? value : 'p3';
}

function setKind(kind) {
  state.kind = kind === 'task' ? 'task' : 'note';
  ui.kinds.forEach(function(button) {
    const active = button.dataset.kind === state.kind;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  if (ui.priorityRow) ui.priorityRow.hidden = state.kind !== 'task';
  if (ui.folderRow) ui.folderRow.hidden = state.kind !== 'task';
  if (ui.text) {
    ui.text.placeholder = state.kind === 'task'
      ? t('quick-capture:placeholder.task')
      : t('quick-capture:placeholder.note');
  }
}

function updateEmptyState() {
  const context = state.context;
  if (!context) {
    setStatusKey('quick-capture:status.loading');
    return;
  }
  if (!context.user) {
    setStatusKey('quick-capture:status.signInRequired', null, 'error');
    return;
  }
  if (!context.projects || !context.projects.length) {
    setStatusKey('quick-capture:status.createProject', null, 'error');
    return;
  }
  setStatusKey('quick-capture:status.willSaveToProject');
}

async function refreshContext() {
  if (!bridge) {
    setStatusKey('quick-capture:status.bridgeUnavailable', null, 'error');
    return;
  }

  try {
    const context = await bridge.getContext();
    state.context = context || null;
    renderProjects();
    if (context && context.lastKind) setKind(context.lastKind);
    if (context && context.lastPriority) setPriority(context.lastPriority);
    updateEmptyState();
  } catch (err) {
    state.context = null;
    renderProjects();
    setStatusError(err, 'quick-capture:status.loadProjectsFailed');
  }
}

async function save() {
  if (state.saving) return;
  if (!state.context || !state.context.user) {
    setStatusKey('quick-capture:status.signInRequired', null, 'error');
    return;
  }

  const text = ui.text ? ui.text.value.trim() : '';
  if (!text) {
    setStatusKey('quick-capture:status.enterText', null, 'error');
    if (ui.text) ui.text.focus();
    return;
  }

  if (!ui.project || !ui.project.value) {
    setStatusKey('quick-capture:status.chooseProject', null, 'error');
    return;
  }

  state.saving = true;
  ui.save.disabled = true;
  setStatusKey('quick-capture:status.saving');

  try {
    const response = await bridge.submit({
      kind: state.kind,
      projectId: ui.project.value,
      text: text,
      priority: state.kind === 'task' && ui.priority ? ui.priority.value : undefined,
      categoryId: state.kind === 'task' && ui.folder ? (ui.folder.value || null) : undefined
    });

    if (!response || !response.ok) {
      if (response && response.error) setStatusError(response.error, 'quick-capture:status.saveFailed');
      else setStatusKey('quick-capture:status.saveFailed', null, 'error');
      return;
    }

    const result = response.result || {};
    if (ui.text) ui.text.value = '';
    if (result.projectName) {
      setStatusKey(
        state.kind === 'task'
          ? 'quick-capture:status.savedTaskInProject'
          : 'quick-capture:status.savedNoteInProject',
        { projectName: String(result.projectName) },
        'ok'
      );
    } else {
      setStatusKey(
        state.kind === 'task'
          ? 'quick-capture:status.savedTask'
          : 'quick-capture:status.savedNote',
        null,
        'ok'
      );
    }

    clearCloseTimer();
    state.closeTimer = setTimeout(function() {
      if (bridge) bridge.close();
    }, 550);
  } catch (err) {
    setStatusError(err, 'quick-capture:status.saveFailed');
  } finally {
    state.saving = false;
    if (ui.text && ui.text.value.trim()) {
      ui.save.disabled = false;
    }
  }
}

function closeWindow() {
  clearCloseTimer();
  if (bridge) bridge.close();
}

function openInHub() {
  const context = state.context;
  const projectId = (ui.project && ui.project.value) || (context && context.defaultProjectId) || null;
  const payload = projectId
    ? { view: 'detail', projectId: projectId, tab: state.kind === 'task' ? 'checklist' : 'notes' }
    : { view: 'list' };
  clearCloseTimer();
  if (bridge) bridge.openMain(payload);
  else closeWindow();
}

function handleShow() {
  clearCloseTimer();
  applyTheme();
  applyAccent();
  clearStatus();
  setKind(state.kind);
  refreshContext().then(function() {
    if (ui.text) {
      ui.text.focus();
      const end = ui.text.value.length;
      if (typeof ui.text.setSelectionRange === 'function') ui.text.setSelectionRange(end, end);
    }
  });
}

function refreshLanguage() {
  applyI18nAttributes(document);
  renderProjects();
  setKind(state.kind);
  renderStatus();
}

function bindEvents() {
  if (ui.close) ui.close.addEventListener('click', closeWindow);
  if (ui.open) ui.open.addEventListener('click', openInHub);
  if (ui.save) ui.save.addEventListener('click', save);

  ui.kinds.forEach(function(button) {
    button.addEventListener('click', function() {
      setKind(button.dataset.kind);
      if (ui.text) ui.text.focus();
    });
  });

  if (ui.project) {
    ui.project.addEventListener('change', renderFolders);
  }

  if (ui.text) {
    ui.text.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        save();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeWindow();
      }
    });
    ui.text.addEventListener('input', function() {
      clearCloseTimer();
      if (!state.saving && ui.save) ui.save.disabled = !ui.text.value.trim();
      if (ui.status && ui.status.classList.contains('ok')) clearStatus();
    });
  }

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeWindow();
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  });

  if (bridge && typeof bridge.onShow === 'function') bridge.onShow(handleShow);
}

async function init() {
  await initI18n();
  onLanguageChanged(refreshLanguage);
  applyI18nAttributes(document);
  applyTheme();
  applyAccent();
  bindEvents();
  setKind(state.kind);
  refreshContext().then(function() {
    if (ui.text) ui.text.focus();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
