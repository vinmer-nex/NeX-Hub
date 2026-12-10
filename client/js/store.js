var themeMode = localStorage.getItem('themeMode') || (localStorage.getItem('theme') === 'dark' ? 'dark' : 'light');
var prefersDark = typeof window !== 'undefined' && window.matchMedia &&
  window.matchMedia('(prefers-color-scheme: dark)').matches;

var store = {
  projects: [],
  trashProjects: [],
  folders: [],
  currentFolderId: null,
  currentView: 'list',
  currentProjectId: null,
  currentDetailTab: 'notes',
  pendingDetailTab: null,
  currentSettingsTab: 'profile',
  pendingScriptId: null,
  searchQuery: '',
  sortOrder: 'newest',
  filterTag: '',
  filterStatus: '',
  filterFavorite: false,
  filterPriority: '',
  showTrash: false,
  showArchive: false,
  selectionMode: false,
  selectedIds: [],
  themeMode: themeMode,
  isDark: themeMode === 'dark' || (themeMode === 'system' && prefersDark),
  accent: localStorage.getItem('accent') || 'clay',
  corners: localStorage.getItem('corners') || 'default',
  density: localStorage.getItem('density') || 'default',
  uiScale: parseInt(localStorage.getItem('uiScale'), 10) || 100,
  fontFamily: localStorage.getItem('fontFamily') || 'system',
  sidebarCollapsed: localStorage.getItem('sidebarCollapsed') === '1',
  runtimeCollapsed: localStorage.getItem('runtimeCollapsed') === '1',
  hasPin: false,
  autoLockMinutes: 0,
  protectDangerous: false,
  remember: false,
  locked: false
};

if (store.isDark) {
  document.documentElement.classList.add('dark-theme');
  document.body.classList.add('dark-theme');
}

export default store;