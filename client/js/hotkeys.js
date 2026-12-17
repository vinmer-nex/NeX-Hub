/* Централизованные горячие клавиши NeX Hub. */

import { t } from './i18n/runtime.mjs';

const STORAGE_KEY = 'nexhub.hotkeys.v1';

export const HOTKEY_GROUPS = [
  { id: 'general', get label() { return t('shell:hotkeys.group.general'); } },
  { id: 'navigation', get label() { return t('shell:hotkeys.group.navigation'); } },
  { id: 'project', get label() { return t('shell:hotkeys.group.project'); } }
];

const HOTKEY_DEFS = [
  { id: 'new-project', labelKey: 'shell:hotkeys.action.new-project.label', descKey: 'shell:hotkeys.action.new-project.desc', group: 'general', defaultCombo: 'Ctrl+N' },
  { id: 'focus-search', labelKey: 'shell:hotkeys.action.focus-search.label', descKey: 'shell:hotkeys.action.focus-search.desc', group: 'general', defaultCombo: 'Ctrl+F' },
  { id: 'save-form', labelKey: 'shell:hotkeys.action.save-form.label', descKey: 'shell:hotkeys.action.save-form.desc', group: 'general', defaultCombo: 'Ctrl+Enter', allowInModal: true, allowInInput: true },
  { id: 'open-settings', labelKey: 'shell:hotkeys.action.open-settings.label', descKey: 'shell:hotkeys.action.open-settings.desc', group: 'general', defaultCombo: 'Ctrl+,' },
  { id: 'toggle-sidebar', labelKey: 'shell:hotkeys.action.toggle-sidebar.label', descKey: 'shell:hotkeys.action.toggle-sidebar.desc', group: 'general', defaultCombo: 'Ctrl+B' },
  { id: 'go-projects', labelKey: 'shell:hotkeys.action.go-projects.label', descKey: 'shell:hotkeys.action.go-projects.desc', group: 'navigation', defaultCombo: 'Ctrl+1' },
  { id: 'go-dashboard', labelKey: 'shell:hotkeys.action.go-dashboard.label', descKey: 'shell:hotkeys.action.go-dashboard.desc', group: 'navigation', defaultCombo: 'Ctrl+2' },
  { id: 'go-calendar', labelKey: 'shell:hotkeys.action.go-calendar.label', descKey: 'shell:hotkeys.action.go-calendar.desc', group: 'navigation', defaultCombo: 'Ctrl+3' },
  { id: 'go-kanban', labelKey: 'shell:hotkeys.action.go-kanban.label', descKey: 'shell:hotkeys.action.go-kanban.desc', group: 'navigation', defaultCombo: 'Ctrl+4' },
  { id: 'go-back', labelKey: 'shell:hotkeys.action.go-back.label', descKey: 'shell:hotkeys.action.go-back.desc', group: 'navigation', defaultCombo: 'Alt+ArrowLeft' },
  { id: 'new-note', labelKey: 'shell:hotkeys.action.new-note.label', descKey: 'shell:hotkeys.action.new-note.desc', group: 'project', defaultCombo: 'Ctrl+Shift+N' },
  { id: 'new-task', labelKey: 'shell:hotkeys.action.new-task.label', descKey: 'shell:hotkeys.action.new-task.desc', group: 'project', defaultCombo: 'Ctrl+Shift+T' },
  { id: 'new-version', labelKey: 'shell:hotkeys.action.new-version.label', descKey: 'shell:hotkeys.action.new-version.desc', group: 'project', defaultCombo: 'Ctrl+Shift+V' },
  { id: 'new-comment', labelKey: 'shell:hotkeys.action.new-comment.label', descKey: 'shell:hotkeys.action.new-comment.desc', group: 'project', defaultCombo: 'Ctrl+Shift+M' }
];

export const HOTKEY_ACTIONS = HOTKEY_DEFS.map(function(def) {
  return {
    id: def.id,
    group: def.group,
    defaultCombo: def.defaultCombo,
    allowInModal: def.allowInModal,
    allowInInput: def.allowInInput,
    get label() { return t(def.labelKey); },
    get desc() { return t(def.descKey); }
  };
});

const SYSTEM_SHORTCUT_DEFS = [
  { labelKey: 'shell:hotkeys.system.close.label', descKey: 'shell:hotkeys.system.close.desc', combo: 'Escape' },
  { labelKey: 'shell:hotkeys.system.link.label', descKey: 'shell:hotkeys.system.link.desc', combo: 'Ctrl+K' },
  { labelKey: 'shell:hotkeys.system.stage.label', descKey: 'shell:hotkeys.system.stage.desc', combo: 'Ctrl+A' },
  { labelKey: 'shell:hotkeys.system.refresh.label', descKey: 'shell:hotkeys.system.refresh.desc', combo: 'R' }
];

export const SYSTEM_SHORTCUTS = SYSTEM_SHORTCUT_DEFS.map(function(def) {
  return {
    combo: def.combo,
    get label() { return t(def.labelKey); },
    get desc() { return t(def.descKey); }
  };
});

const SPECIAL_KEYS = {
  Escape: 'Escape',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  Space: 'Space',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`'
};

const MODIFIER_CODES = {
  ControlLeft: 1, ControlRight: 1,
  ShiftLeft: 1, ShiftRight: 1,
  AltLeft: 1, AltRight: 1,
  MetaLeft: 1, MetaRight: 1,
  OSLeft: 1, OSRight: 1
};

const RESERVED_COMBOS = {
  'Ctrl+A': 1,
  'Ctrl+R': 1,
  'Ctrl+Shift+R': 1,
  'Ctrl+W': 1,
  'Ctrl+Shift+I': 1,
  'Ctrl+Shift+J': 1,
  'F12': 1
};

const RESERVED_PLAIN_KEYS = {
  Escape: 1, Tab: 1, Enter: 1, Space: 1, Backspace: 1, Delete: 1
};

// В русской раскладке запятая, точка и т.п. вводятся с Shift.
// Считаем такие сочетания эквивалентными, чтобы Ctrl+, работал в любой раскладке.
const PUNCTUATION_KEYS = {
  '-': 1, '=': 1, '[': 1, ']': 1, '\\': 1, ';': 1, "'": 1,
  ',': 1, '.': 1, '/': 1, '`': 1, Plus: 1
};

function comboWithoutShift(combo) {
  if (!combo) return '';
  const parts = combo.split('+');
  if (parts.length < 2 || parts.indexOf('Shift') === -1) return '';
  const key = parts[parts.length - 1];
  if (!PUNCTUATION_KEYS[key]) return '';
  return parts.filter(function(part) { return part !== 'Shift'; }).join('+');
}

function comboVariants(combo) {
  if (!combo) return [];
  const variants = [combo];
  const withoutShift = comboWithoutShift(combo);
  if (withoutShift) variants.push(withoutShift);
  return variants;
}

function sameCombo(a, b) {
  const left = comboVariants(a);
  const right = comboVariants(b);
  for (let i = 0; i < left.length; i++) {
    if (right.indexOf(left[i]) !== -1) return true;
  }
  return false;
}

let actionHandler = null;
let listenerAttached = false;
let recording = false;

function readSaved() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (e) {
    return {};
  }
}

function writeSaved(map) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch (e) {}
}

function normalizeStoredCombo(combo) {
  if (typeof combo !== 'string' || !combo.trim()) return '';
  const parts = combo.split('+').map(function(part) { return part.trim(); }).filter(Boolean);
  const mods = [];
  let key = '';
  parts.forEach(function(part) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta') {
      if (mods.indexOf('Ctrl') === -1) mods.push('Ctrl');
    } else if (lower === 'alt' || lower === 'option') {
      if (mods.indexOf('Alt') === -1) mods.push('Alt');
    } else if (lower === 'shift') {
      if (mods.indexOf('Shift') === -1) mods.push('Shift');
    } else {
      key = part;
    }
  });
  if (!key) return '';
  const ordered = [];
  if (mods.indexOf('Ctrl') !== -1) ordered.push('Ctrl');
  if (mods.indexOf('Alt') !== -1) ordered.push('Alt');
  if (mods.indexOf('Shift') !== -1) ordered.push('Shift');
  ordered.push(key);
  return ordered.join('+');
}

export function getShortcutMap() {
  const saved = readSaved();
  const map = {};
  HOTKEY_ACTIONS.forEach(function(action) {
    map[action.id] = Object.prototype.hasOwnProperty.call(saved, action.id)
      ? normalizeStoredCombo(saved[action.id])
      : action.defaultCombo;
  });
  return map;
}

export function getShortcut(id) {
  return getShortcutMap()[id] || '';
}

export function setShortcut(id, combo) {
  const map = getShortcutMap();
  map[id] = normalizeStoredCombo(combo);
  writeSaved(map);
}

export function resetShortcut(id) {
  const action = HOTKEY_ACTIONS.filter(function(item) { return item.id === id; })[0];
  if (!action) return;
  setShortcut(id, action.defaultCombo);
}

export function resetAllShortcuts() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {}
}

export function isShortcutChanged(id) {
  const action = HOTKEY_ACTIONS.filter(function(item) { return item.id === id; })[0];
  return !!action && !sameCombo(getShortcut(id), action.defaultCombo);
}

export function findConflict(combo, excludeId) {
  const normalized = normalizeStoredCombo(combo);
  if (!normalized) return null;
  const map = getShortcutMap();
  for (let i = 0; i < HOTKEY_ACTIONS.length; i++) {
    const action = HOTKEY_ACTIONS[i];
    if (action.id === excludeId) continue;
    if (sameCombo(map[action.id], normalized)) return action;
  }
  return null;
}

export function comboFromEvent(e) {
  if (!e || !e.code) return '';
  if (MODIFIER_CODES[e.code]) return '';

  let key = '';
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
  else if (e.key && e.key.length === 1 && /[^\p{L}\p{N}\s]/u.test(e.key)) key = e.key;
  else if (SPECIAL_KEYS[e.code]) key = SPECIAL_KEYS[e.code];
  else if (/^Numpad[0-9]$/.test(e.code)) key = 'Num' + e.code.slice(6);
  else if (e.key && e.key.length === 1) key = e.key.toUpperCase();
  else key = e.key || '';
  if (!key) return '';
  if (key === '+') key = 'Plus';

  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function formatComboTokens(combo) {
  if (!combo) return [];
  return combo.split('+').map(function(part) {
    return part === 'Plus' ? '+' : part;
  });
}

export function validateCombo(combo) {
  const normalized = normalizeStoredCombo(combo);
  if (!normalized) return t('shell:hotkeys.validation.empty');
  if (RESERVED_COMBOS[normalized]) return t('shell:hotkeys.validation.reserved');
  const parts = normalized.split('+');
  const key = parts[parts.length - 1];
  const hasModifier = parts.length > 1;
  if (key === 'Escape') return t('shell:hotkeys.validation.escapeReserved');
  if (!hasModifier) {
    if (/^[A-Z0-9]$/.test(key)) return t('shell:hotkeys.validation.needModifier');
    if (RESERVED_PLAIN_KEYS[key]) return t('shell:hotkeys.validation.needModifierPlain');
  }
  return '';
}

export function setHotkeysRecording(value) {
  recording = !!value;
}

export function isHotkeysRecording() {
  return recording;
}

function findActionByEvent(e) {
  const pressed = comboFromEvent(e);
  if (!pressed) return null;
  const map = getShortcutMap();
  for (let i = 0; i < HOTKEY_ACTIONS.length; i++) {
    const action = HOTKEY_ACTIONS[i];
    if (sameCombo(map[action.id], pressed)) return action;
  }
  return null;
}

function isEditableTarget(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return !!(target.closest && target.closest('[contenteditable="true"]'));
}

function isCtrlK(e) {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey &&
    (e.code === 'KeyK' || e.key === 'k' || e.key === 'K' || e.key === 'л' || e.key === 'Л');
}

function hasOpenModal() {
  return !!document.querySelector('.modal-overlay');
}

function onKeyDown(e) {
  if (recording || e.repeat || e.isComposing) return;
  let action = findActionByEvent(e);
  // Ctrl+K — быстрый переход к поиску текущего раздела. Это не отдельная
  // настройка, а псевдоним действия «Поиск», поэтому работает и на русской
  // раскладке, где e.key равен «л».
  if (!action && isCtrlK(e) && !hasOpenModal() && !isEditableTarget(e.target)) {
    action = HOTKEY_ACTIONS.filter(function(item) { return item.id === 'focus-search'; })[0] || null;
  }
  if (!action) return;

  if (hasOpenModal() && !action.allowInModal) return;
  if (isEditableTarget(e.target) && !action.allowInInput) return;

  e.preventDefault();
  e.stopPropagation();
  if (actionHandler) actionHandler(action.id, e);
}

export function initHotkeys(handler) {
  actionHandler = typeof handler === 'function' ? handler : null;
  if (listenerAttached) return;
  listenerAttached = true;
  document.addEventListener('keydown', onKeyDown, true);
}
