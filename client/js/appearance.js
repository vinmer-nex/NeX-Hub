import store from './store.js';

export const THEME_MODES = [
  { id: 'light', label: 'light', icon: 'sun' },
  { id: 'dark', label: 'dark', icon: 'moon' },
  { id: 'system', label: 'system', icon: 'monitor' }
];

export const ACCENTS = [
  { id: 'clay', label: 'clay', light: { accent: '#a45f2c', hover: '#81461f', light: 'rgba(164,95,44,.10)' }, dark: { accent: '#d59a63', hover: '#e0ad7d', light: 'rgba(213,154,99,.12)' } },
  { id: 'blue', label: 'blue', light: { accent: '#2f6df6', hover: '#1f57d6', light: '#eaf0ff' }, dark: { accent: '#4b84ff', hover: '#6f9bff', light: 'rgba(75,132,255,.14)' } },
  { id: 'purple', label: 'purple', light: { accent: '#7a45d6', hover: '#6a38c2', light: '#f0eafa' }, dark: { accent: '#a97cf0', hover: '#bc93f7', light: 'rgba(169,124,240,.14)' } },
  { id: 'green', label: 'green', light: { accent: '#1a9e57', hover: '#158048', light: '#e6f5ed' }, dark: { accent: '#3ed07f', hover: '#5adb92', light: 'rgba(62,208,127,.14)' } },
  { id: 'teal', label: 'teal', light: { accent: '#0aa2b5', hover: '#088a9b', light: '#e0f6f9' }, dark: { accent: '#2ec7d9', hover: '#4fd3e2', light: 'rgba(46,199,217,.14)' } },
  { id: 'orange', label: 'orange', light: { accent: '#c9770a', hover: '#ac6508', light: '#fbf0dd' }, dark: { accent: '#e0a33a', hover: '#eab35a', light: 'rgba(224,163,58,.14)' } },
  { id: 'pink', label: 'pink', light: { accent: '#d6336c', hover: '#bd2a5e', light: '#fde9f0' }, dark: { accent: '#ff6ba1', hover: '#ff86b3', light: 'rgba(255,107,161,.14)' } },
  { id: 'red', label: 'red', light: { accent: '#db3b34', hover: '#c22f29', light: '#fceae9' }, dark: { accent: '#ff6b63', hover: '#ff8880', light: 'rgba(255,107,99,.14)' } },
  { id: 'graphite', label: 'graphite', light: { accent: '#556070', hover: '#454f5d', light: '#eef0f4' }, dark: { accent: '#9aa3b2', hover: '#b3bcc9', light: 'rgba(154,163,178,.16)' } }
];

export const CORNERS = [
  { id: 'sharp', label: 'sharp', vars: { '--radius-xs': '2px', '--radius-sm': '3px', '--radius': '4px', '--radius-lg': '6px', '--radius-xl': '8px', '--radius-2xl': '10px' } },
  { id: 'default', label: 'default', vars: { '--radius-xs': '6px', '--radius-sm': '8px', '--radius': '9px', '--radius-lg': '12px', '--radius-xl': '16px', '--radius-2xl': '22px' } },
  { id: 'round', label: 'round', vars: { '--radius-xs': '10px', '--radius-sm': '14px', '--radius': '18px', '--radius-lg': '24px', '--radius-xl': '30px', '--radius-2xl': '40px' } }
];

export const DENSITIES = [
  { id: 'compact', label: 'compact' },
  { id: 'default', label: 'default' },
  { id: 'spacious', label: 'spacious' }
];

export const SCALES = [90, 100, 110, 125];

export const FONTS = [
  { id: 'system', label: 'system', stack: "'Geist', 'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, Roboto, 'Helvetica Neue', Arial, sans-serif" },
  { id: 'arial', label: 'arial', stack: "Arial, 'Helvetica Neue', Helvetica, sans-serif" },
  { id: 'verdana', label: 'verdana', stack: "Verdana, Geneva, Tahoma, sans-serif" },
  { id: 'tahoma', label: 'tahoma', stack: "Tahoma, Verdana, 'Segoe UI', sans-serif" },
  { id: 'trebuchet', label: 'trebuchet', stack: "'Trebuchet MS', 'Lucida Grande', 'Lucida Sans Unicode', sans-serif" },
  { id: 'calibri', label: 'calibri', stack: "Calibri, Candara, 'Segoe UI', sans-serif" },
  { id: 'georgia', label: 'georgia', stack: "Georgia, 'Times New Roman', serif" },
  { id: 'cambria', label: 'cambria', stack: "Cambria, Georgia, 'Times New Roman', serif" },
  { id: 'times', label: 'times', stack: "'Times New Roman', Times, serif" },
  { id: 'serif', label: 'serif', stack: "Georgia, 'Times New Roman', 'Noto Serif', serif" },
  { id: 'consolas', label: 'consolas', stack: "Consolas, 'Courier New', monospace" },
  { id: 'mono', label: 'mono', stack: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Courier New', monospace" }
];

// Вкладки внутри проекта: порядок и подписи для настроек видимости
export const PROJECT_TABS = [
  { id: 'notes', label: 'notes', icon: 'note' },
  { id: 'checklist', label: 'checklist', icon: 'check' },
  { id: 'milestones', label: 'milestones', icon: 'flag' },
  { id: 'versions', label: 'versions', icon: 'git-branch' },
  { id: 'photos', label: 'photos', icon: 'image' },
  { id: 'comments', label: 'comments', short: 'comments', icon: 'message-square' },
  { id: 'mindmap', label: 'mindmap', icon: 'mindmap' },
  { id: 'activity', label: 'activity', icon: 'activity' },
  { id: 'files', label: 'files', icon: 'folder' },
  { id: 'scripts', label: 'scripts', icon: 'terminal' },
  { id: 'git', label: 'git', icon: 'git-commit' }
];

const PROJECT_TABS_KEY = 'projectTabs';
const PROJECT_TABS_NEW_KEY = 'projectTabs.newTabsShown';
const PROJECT_TAB_IDS = PROJECT_TABS.map(function(tab) { return tab.id; });

export function getVisibleProjectTabs() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(PROJECT_TABS_KEY) || 'null');
  } catch (e) { /* повреждённое значение — показываем все */ }
  if (!Array.isArray(saved) || !saved.length) return PROJECT_TAB_IDS.slice();
  // Git появился позже остальных вкладок: показываем его тем, кто уже сохранял
  // набор вкладок, ровно один раз. Дальше решает пользователь в настройках.
  try {
    if (!localStorage.getItem(PROJECT_TABS_NEW_KEY)) {
      localStorage.setItem(PROJECT_TABS_NEW_KEY, '1');
      if (saved.indexOf('git') === -1) {
        saved = PROJECT_TAB_IDS.filter(function(id) {
          return saved.indexOf(id) !== -1 || id === 'git';
        });
        localStorage.setItem(PROJECT_TABS_KEY, JSON.stringify(saved));
      }
    }
  } catch (e) { /* localStorage недоступен — вернём сохранённый набор как есть */ }
  const allowed = {};
  saved.forEach(function(id) { allowed[id] = true; });
  // Сохраняем порядок вкладок из PROJECT_TABS, отбрасывая неизвестные id
  const ids = PROJECT_TAB_IDS.filter(function(id) { return allowed[id]; });
  return ids.length ? ids : PROJECT_TAB_IDS.slice();
}

export function setVisibleProjectTabs(ids) {
  const allowed = {};
  (ids || []).forEach(function(id) { allowed[id] = true; });
  let next = PROJECT_TAB_IDS.filter(function(id) { return allowed[id]; });
  if (!next.length) next = ['notes'];
  try {
    localStorage.setItem(PROJECT_TABS_KEY, JSON.stringify(next));
  } catch (e) { /* localStorage может быть недоступен */ }
  return next;
}

export function resetVisibleProjectTabs() {
  try {
    localStorage.removeItem(PROJECT_TABS_KEY);
  } catch (e) { /* localStorage может быть недоступен */ }
}

// Свой акцентный цвет: хранится как #rrggbb, акцент получает id 'custom'.
const CUSTOM_ACCENT_KEY = 'customAccentColor';
const CUSTOM_ACCENT_FALLBACK = '#a45f2c';

export function normalizeHex(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) {
    return '#' + v.slice(1).split('').map(function(ch) { return ch + ch; }).join('');
  }
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  return null;
}

export function getCustomAccentColor() {
  try { return normalizeHex(localStorage.getItem(CUSTOM_ACCENT_KEY)); }
  catch (e) { return null; }
}

function hexToRgb(hex) {
  const h = normalizeHex(hex) || CUSTOM_ACCENT_FALLBACK;
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16)
  };
}

function mixHex(hex, target, amount) {
  const a = hexToRgb(hex);
  const b = hexToRgb(target);
  const t = Math.min(1, Math.max(0, amount));
  const c = [
    Math.round(a.r + (b.r - a.r) * t),
    Math.round(a.g + (b.g - a.g) * t),
    Math.round(a.b + (b.b - a.b) * t)
  ];
  return '#' + c.map(function(n) { return n.toString(16).padStart(2, '0'); }).join('');
}

function rgbaHex(hex, alpha) {
  const c = hexToRgb(hex);
  return 'rgba(' + c.r + ',' + c.g + ',' + c.b + ',' + alpha + ')';
}

// В тёмной теме свой цвет слегка высветляем, чтобы он читался на графите.
function customAccentPalette(hex, dark) {
  if (dark) {
    const accent = mixHex(hex, '#ffffff', 0.28);
    return {
      accent: accent,
      hover: mixHex(hex, '#ffffff', 0.42),
      light: rgbaHex(accent, 0.14)
    };
  }
  return {
    accent: hex,
    hover: mixHex(hex, '#000000', 0.22),
    light: rgbaHex(hex, 0.10)
  };
}

// Палитра для выбранного акцента. Одна и та же функция используется и в
// основном окне, и в окне быстрого захвата, чтобы цвета не расходились.
export function accentPalette(accentId, dark) {
  if (accentId === 'custom') {
    const custom = getCustomAccentColor();
    if (custom) return customAccentPalette(custom, dark);
  }
  const acc = ACCENTS.find(function(a) { return a.id === accentId; }) || ACCENTS[0];
  return dark ? acc.dark : acc.light;
}

// Убираем настройки из предыдущих версий (свой шрифт и свой акцентный цвет)
function cleanupLegacyAppearance() {
  try {
    localStorage.removeItem('nexhubCustomFont');
    localStorage.removeItem('customAccent');
    if (localStorage.getItem('fontFamily') === 'custom') {
      localStorage.setItem('fontFamily', 'system');
      store.fontFamily = 'system';
    }
    if (localStorage.getItem('accent') === 'custom' && !getCustomAccentColor()) {
      localStorage.setItem('accent', 'clay');
      store.accent = 'clay';
    }
    // Один раз переводим оформление на новый скин: старый «синий по умолчанию»
    // становится глиной. Явно выбранные другие акценты не трогаем.
    if (!localStorage.getItem('unslopSkin')) {
      if (!localStorage.getItem('accent') || localStorage.getItem('accent') === 'blue') {
        localStorage.setItem('accent', 'clay');
        store.accent = 'clay';
      }
      localStorage.setItem('unslopSkin', '1');
    }
  } catch (e) { /* localStorage может быть недоступен */ }
}

cleanupLegacyAppearance();

function prefersDark() {
  return typeof window !== 'undefined' && window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveIsDark() {
  if (store.themeMode === 'dark') return true;
  if (store.themeMode === 'light') return false;
  return prefersDark();
}

function applyScale(scale) {
  const factor = (Number(scale) || 100) / 100;
  const body = document.body;
  if (window.nexhub && typeof window.nexhub.setZoomFactor === 'function') {
    body.style.zoom = '';
    try { window.nexhub.setZoomFactor(factor); } catch (e) { /* вне Electron */ }
    return;
  }
  body.style.zoom = factor === 1 ? '' : String(factor);
}

export function applyAppearance() {
  if (typeof document === 'undefined') return;
  const dark = resolveIsDark();
  store.isDark = dark;
  document.documentElement.classList.toggle('dark-theme', dark);
  document.body.classList.toggle('dark-theme', dark);
  document.documentElement.style.backgroundColor = dark ? '#0b0b0c' : '#f2f0ea';

  const c = accentPalette(store.accent, dark);
  const st = document.body.style;
  st.setProperty('--accent', c.accent);
  st.setProperty('--accent-hover', c.hover);
  st.setProperty('--accent-light', c.light);

  const corner = CORNERS.find(x => x.id === store.corners) || CORNERS[1];
  Object.keys(corner.vars).forEach(k => st.setProperty(k, corner.vars[k]));

  const font = FONTS.find(f => f.id === store.fontFamily) || FONTS[0];
  st.setProperty('--font-family', font.stack);

  document.body.classList.remove('density-compact', 'density-spacious');
  if (store.density === 'compact') document.body.classList.add('density-compact');
  else if (store.density === 'spacious') document.body.classList.add('density-spacious');

  applyScale(store.uiScale);
}

export function setThemeMode(mode) {
  store.themeMode = mode;
  localStorage.setItem('themeMode', mode);
  applyAppearance();
}

export function setAccent(id) {
  store.accent = id;
  localStorage.setItem('accent', id);
  applyAppearance();
}

export function setCustomAccent(hex) {
  const color = normalizeHex(hex);
  if (!color) return false;
  try { localStorage.setItem(CUSTOM_ACCENT_KEY, color); } catch (e) { /* localStorage может быть недоступен */ }
  store.accent = 'custom';
  localStorage.setItem('accent', 'custom');
  applyAppearance();
  return true;
}

export function setCorners(id) {
  store.corners = id;
  localStorage.setItem('corners', id);
  applyAppearance();
}

export function setDensity(id) {
  store.density = id;
  localStorage.setItem('density', id);
  applyAppearance();
}

export function setScale(value) {
  store.uiScale = Number(value) || 100;
  localStorage.setItem('uiScale', String(store.uiScale));
  applyAppearance();
}

export function setFont(id) {
  store.fontFamily = id;
  localStorage.setItem('fontFamily', id);
  applyAppearance();
}

export function resetAppearance() {
  store.themeMode = 'light';
  store.accent = 'clay';
  store.corners = 'default';
  store.density = 'default';
  store.uiScale = 100;
  store.fontFamily = 'system';
  try {
    localStorage.setItem('themeMode', 'light');
    localStorage.setItem('accent', 'clay');
    localStorage.setItem('corners', 'default');
    localStorage.setItem('density', 'default');
    localStorage.setItem('uiScale', '100');
    localStorage.setItem('fontFamily', 'system');
    localStorage.removeItem(CUSTOM_ACCENT_KEY);
    localStorage.removeItem(PROJECT_TABS_KEY);
    localStorage.removeItem(PROJECT_TABS_NEW_KEY);
  } catch (e) { /* localStorage может быть недоступен */ }
  applyAppearance();
}

if (typeof window !== 'undefined' && window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = () => { if (store.themeMode === 'system') applyAppearance(); };
  if (mq.addEventListener) mq.addEventListener('change', onChange);
  else if (mq.addListener) mq.addListener(onChange);
}

export default {
  THEME_MODES, ACCENTS, CORNERS, DENSITIES, SCALES, FONTS, PROJECT_TABS,
  applyAppearance, resolveIsDark,
  setThemeMode, setAccent, setCustomAccent, setCorners, setDensity, setScale, setFont,
  resetAppearance,
  getCustomAccentColor, normalizeHex, accentPalette,
  getVisibleProjectTabs, setVisibleProjectTabs, resetVisibleProjectTabs
};
