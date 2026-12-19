import { createErrorFromResponse } from './utils/errors.mjs';
import { t } from './i18n/runtime.mjs';

// ID проектов и сущностей непрозрачны и могут содержать символы вроде '%',
// поэтому в URL их всегда кодируем (сервер декодирует сегменты обратно).
const enc = (value) => encodeURIComponent(String(value));

// Один 401 должен один раз вернуть на экран входа, а не рендерить его
// повторно из каждого параллельного/фонового запроса.
let authRedirectInFlight = false;

async function handleUnauthorized() {
  if (authRedirectInFlight) return;
  const authMod = (await import('./auth.js')).default;
  // Пользователь уже разлогинен (например, идёт вход) — не трогаем экран.
  if (!authMod || !authMod.isLoggedIn()) return;
  authRedirectInFlight = true;
  try {
    authMod.logoutLocal();
    const { renderLoginScreen } = await import('./components/login.js');
    renderLoginScreen();
  } finally {
    authRedirectInFlight = false;
  }
}

class API {
  // Ждём, пока main зарегистрирует IPC-хендлеры. Нужно потому, что окно
  // стартует раньше бэкенда и renderer может обратиться к IPC первым.
  async whenReady() {
    if (!window.nexhub || typeof window.nexhub.whenReady !== 'function') return;
    try {
      await window.nexhub.whenReady();
    } catch (e) {
      // Бэкенд сообщил об ошибке старта — дальше обычные запросы вернут её же.
    }
  }

  async request(method, path, body = null, upload = null) {
    if (!window.nexhub || !window.nexhub.request) {
      throw createErrorFromResponse(0, null, t('errors-ui:client.notElectron'));
    }
    let res;
    try {
      res = await window.nexhub.request(method, path, body, upload);
    } catch (err) {
      throw createErrorFromResponse(0, null, (err && err.message) || t('errors-ui:client.serverError'));
    }
    const status = res ? res.status : 0;
    const data = res ? res.body : null;
    if (status >= 400) {
      if (status === 401) {
        await handleUnauthorized();
      }
      throw createErrorFromResponse(status, data, t('errors-ui:client.serverError'));
    }
    return data;
  }

  // Проекты
  getProjects(params = {}) {
    const q = new URLSearchParams(params).toString();
    return this.request('GET', `/projects${q ? '?' + q : ''}`);
  }

  getBoard() {
    return this.request('GET', '/projects/board');
  }

  getProject(id) {
    return this.request('GET', `/projects/${enc(id)}`);
  }

  exportProjects() {
    return this.request('GET', '/projects/export');
  }

  createProject(projectData) {
    return this.request('POST', '/projects', projectData);
  }

  updateProject(id, projectData) {
    return this.request('PUT', `/projects/${enc(id)}`, projectData);
  }

  deleteProject(id, permanent = false) {
    return this.request('DELETE', `/projects/${enc(id)}?permanent=${permanent}`);
  }

  // Папки
  getFolders() {
    return this.request('GET', '/folders');
  }

  createFolder(folderData) {
    return this.request('POST', '/folders', folderData);
  }

  updateFolder(id, folderData) {
    return this.request('PUT', `/folders/${enc(id)}`, folderData);
  }

  deleteFolder(id) {
    return this.request('DELETE', `/folders/${enc(id)}`);
  }

  addProjectsToFolder(id, projectIds) {
    return this.request('POST', `/folders/${enc(id)}/projects`, { projectIds });
  }

  setFolderProjects(id, projectIds) {
    return this.request('PUT', `/folders/${enc(id)}/projects`, { projectIds });
  }

  removeProjectFromFolder(id, projectId) {
    return this.request('DELETE', `/folders/${enc(id)}/projects/${enc(projectId)}`);
  }

  updateFolderProject(id, projectId, data) {
    return this.request('PUT', `/folders/${enc(id)}/projects/${enc(projectId)}`, data || {});
  }

  // Заметки
  addNote(projectId, noteData) {
    return this.request('POST', `/projects/${enc(projectId)}/notes`, noteData);
  }

  updateNote(projectId, noteId, noteData) {
    return this.request('PUT', `/projects/${enc(projectId)}/notes/${enc(noteId)}`, noteData);
  }

  deleteNote(projectId, noteId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/notes/${enc(noteId)}`);
  }

  // Версии
  addVersion(projectId, versionData) {
    return this.request('POST', `/projects/${enc(projectId)}/versions`, versionData);
  }

  updateVersion(projectId, versionId, versionData) {
    return this.request('PUT', `/projects/${enc(projectId)}/versions/${enc(versionId)}`, versionData);
  }

  deleteVersion(projectId, versionId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/versions/${enc(versionId)}`);
  }

  // Категории чеклиста
  addChecklistCategory(projectId, categoryData) {
    return this.request('POST', `/projects/${enc(projectId)}/checklist-categories`, categoryData);
  }

  updateChecklistCategory(projectId, categoryId, categoryData) {
    return this.request('PUT', `/projects/${enc(projectId)}/checklist-categories/${enc(categoryId)}`, categoryData);
  }

  deleteChecklistCategory(projectId, categoryId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/checklist-categories/${enc(categoryId)}`);
  }

  // Чеклист
  addChecklistItem(projectId, itemData) {
    return this.request('POST', `/projects/${enc(projectId)}/checklist`, itemData);
  }

  updateChecklistItem(projectId, itemId, itemData) {
    return this.request('PUT', `/projects/${enc(projectId)}/checklist/${enc(itemId)}`, itemData);
  }

  deleteChecklistItem(projectId, itemId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/checklist/${enc(itemId)}`);
  }

  addSubtask(projectId, checklistItemId, subtaskData) {
    return this.request('POST', `/projects/${enc(projectId)}/checklist/${enc(checklistItemId)}/subtasks`, subtaskData);
  }

  updateSubtask(projectId, checklistItemId, subtaskId, subtaskData) {
    return this.request('PUT', `/projects/${enc(projectId)}/checklist/${enc(checklistItemId)}/subtasks/${enc(subtaskId)}`, subtaskData);
  }

  deleteSubtask(projectId, checklistItemId, subtaskId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/checklist/${enc(checklistItemId)}/subtasks/${enc(subtaskId)}`);
  }

  // Вехи
  addMilestone(projectId, milestoneData) {
    return this.request('POST', `/projects/${enc(projectId)}/milestones`, milestoneData);
  }

  updateMilestone(projectId, milestoneId, milestoneData) {
    return this.request('PUT', `/projects/${enc(projectId)}/milestones/${enc(milestoneId)}`, milestoneData);
  }

  deleteMilestone(projectId, milestoneId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/milestones/${enc(milestoneId)}`);
  }

  // Комментарии
  addComment(projectId, commentData) {
    return this.request('POST', `/projects/${enc(projectId)}/comments`, commentData);
  }

  updateComment(projectId, commentId, commentData) {
    return this.request('PUT', `/projects/${enc(projectId)}/comments/${enc(commentId)}`, commentData);
  }

  deleteComment(projectId, commentId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/comments/${enc(commentId)}`);
  }

  // Фото
  async uploadPhotos(projectId, files) {
    const items = await Promise.all(Array.from(files).map(async f => ({
      name: f.name, type: f.type || '', size: f.size,
      data: new Uint8Array(await f.arrayBuffer())
    })));
    return this.request('POST', `/projects/${enc(projectId)}/photos`, null, { field: 'photos', files: items });
  }

  deletePhoto(projectId, photoId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/photos/${enc(photoId)}`);
  }

  // Файлы
  async uploadFiles(projectId, files) {
    const items = await Promise.all(Array.from(files).map(async f => ({
      name: f.name, type: f.type || '', size: f.size,
      data: new Uint8Array(await f.arrayBuffer())
    })));
    return this.request('POST', `/projects/${enc(projectId)}/files`, null, { field: 'files', files: items });
  }

  deleteFile(projectId, fileId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/files/${enc(fileId)}`);
  }

  // Папка проекта / дерево файлов
  browseFs(fsPath) {
    const q = fsPath ? '?path=' + encodeURIComponent(fsPath) : '';
    return this.request('GET', `/projects/fs/browse${q}`);
  }

  getEditors(refresh) {
    return this.request('GET', '/projects/fs/editors' + (refresh ? '?refresh=1' : ''));
  }

  setFolder(projectId, folderPath) {
    return this.request('PUT', `/projects/${enc(projectId)}/folder`, { folderPath });
  }

  getFileTree(projectId, relPath) {
    const q = relPath ? '?path=' + encodeURIComponent(relPath) : '';
    return this.request('GET', `/projects/${enc(projectId)}/tree${q}`);
  }

  readFile(projectId, relPath) {
    return this.request('GET', `/projects/${enc(projectId)}/file?path=${encodeURIComponent(relPath)}`);
  }

  async readFileRaw(projectId, relPath) {
    let res;
    try {
      res = await window.nexhub.request('GET', `/projects/${enc(projectId)}/file?raw=1&path=${encodeURIComponent(relPath)}`);
    } catch (err) {
      throw createErrorFromResponse(0, null, (err && err.message) || t('errors-ui:client.fileReadFailed'));
    }
    if (!res || res.status >= 400) {
      throw createErrorFromResponse(res ? res.status : 0, res ? res.body : null, t('errors-ui:client.fileReadFailed'));
    }
    const b = res.body;
    const bytes = b.buffer instanceof Uint8Array ? b.buffer : new Uint8Array(b.buffer);
    return new Blob([bytes], { type: b.mime || 'application/octet-stream' });
  }

  openPath(projectId, relPath, target, editor) {
    return this.request('POST', `/projects/${enc(projectId)}/open`, {
      path: relPath || '',
      target: target || 'explorer',
      editor: editor || ''
    });
  }

  // Git
  gitStatus(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/git/status`);
  }

  gitLog(projectId, options) {
    options = options || {};
    const params = new URLSearchParams();
    if (options.limit) params.set('limit', String(options.limit));
    if (options.skip) params.set('skip', String(options.skip));
    if (options.q) params.set('q', options.q);
    const qs = params.toString();
    return this.request('GET', `/projects/${enc(projectId)}/git/log${qs ? '?' + qs : ''}`);
  }

  gitCommitDetail(projectId, hash) {
    return this.request('GET', `/projects/${enc(projectId)}/git/log/${enc(hash)}`);
  }

  gitDiff(projectId, filePath, staged) {
    const qs = '?path=' + encodeURIComponent(filePath) + (staged ? '&staged=1' : '');
    return this.request('GET', `/projects/${enc(projectId)}/git/diff${qs}`);
  }

  gitCommitFileDiff(projectId, hash, filePath) {
    const qs = '?hash=' + encodeURIComponent(hash) + '&path=' + encodeURIComponent(filePath);
    return this.request('GET', `/projects/${enc(projectId)}/git/commit-diff${qs}`);
  }

  gitStage(projectId, payload) {
    return this.request('POST', `/projects/${enc(projectId)}/git/stage`, payload || {});
  }

  gitUnstage(projectId, payload) {
    return this.request('POST', `/projects/${enc(projectId)}/git/unstage`, payload || {});
  }

  gitDiscard(projectId, payload) {
    return this.request('POST', `/projects/${enc(projectId)}/git/discard`, payload || {});
  }

  gitCommit(projectId, message) {
    return this.request('POST', `/projects/${enc(projectId)}/git/commit`, { message });
  }

  gitUndoCommit(projectId, hash) {
    return this.request('POST', `/projects/${enc(projectId)}/git/undo-commit`, { hash });
  }

  gitFetch(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/git/fetch`);
  }

  gitPull(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/git/pull`);
  }

  gitPush(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/git/push`);
  }

  gitRevert(projectId, hash) {
    return this.request('POST', `/projects/${enc(projectId)}/git/revert`, { hash });
  }

  gitSwitchBranch(projectId, branch, stash) {
    return this.request('POST', `/projects/${enc(projectId)}/git/switch`, { branch, stash: !!stash });
  }

  gitCreateBranch(projectId, branch) {
    return this.request('POST', `/projects/${enc(projectId)}/git/branch`, { branch });
  }

  gitRemoteBranches(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/git/remote-branches`);
  }

  gitTags(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/git/tags`);
  }

  gitInit(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/git/init`);
  }

  gitTrust(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/git/trust`);
  }

  gitAbort(projectId, operation) {
    return this.request('POST', `/projects/${enc(projectId)}/git/abort`, { operation });
  }

  gitContinue(projectId, operation) {
    return this.request('POST', `/projects/${enc(projectId)}/git/continue`, { operation });
  }

  getGitAuthor(projectId) {
    const qs = projectId ? '?projectId=' + enc(projectId) : '';
    return this.request('GET', `/api/git-author${qs}`);
  }

  updateGitAuthor(data, projectId) {
    const qs = projectId ? '?projectId=' + enc(projectId) : '';
    return this.request('PUT', `/api/git-author${qs}`, data || {});
  }

  openUploadInBrowser(url) {
    if (!window.nexhub || typeof window.nexhub.openUploadInBrowser !== 'function') {
      return Promise.resolve(false);
    }
    return window.nexhub.openUploadInBrowser(url);
  }

  // Скрипты проекта
  getActiveScripts() {
    return this.request('GET', '/projects/scripts/active');
  }

  getScripts(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/scripts`);
  }

  discoverScripts(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/scripts/discover`);
  }

  importScripts(projectId, scripts) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/import`, { scripts });
  }

  createScript(projectId, script) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts`, script);
  }

  updateScript(projectId, scriptId, script) {
    return this.request('PUT', `/projects/${enc(projectId)}/scripts/${enc(scriptId)}`, script);
  }

  deleteScript(projectId, scriptId) {
    return this.request('DELETE', `/projects/${enc(projectId)}/scripts/${enc(scriptId)}`);
  }

  runScript(projectId, scriptId) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/${enc(scriptId)}/run`);
  }

  restartScript(projectId, scriptId) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/${enc(scriptId)}/restart`);
  }

  stopScript(projectId, scriptId) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/${enc(scriptId)}/stop`);
  }

  reorderScripts(projectId, order) {
    return this.request('PUT', `/projects/${enc(projectId)}/scripts/reorder`, { order });
  }

  stopAllScripts(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/stop-all`);
  }

  runConsoleCommand(projectId, payload) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/console`, payload);
  }

  resetConsoleTerminal(projectId, scriptId) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/console/reset`, { scriptId });
  }

  autostartScripts(projectId) {
    return this.request('POST', `/projects/${enc(projectId)}/scripts/autostart`);
  }

  getScriptStatus(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/scripts/status`);
  }

  getScriptPorts(projectId) {
    return this.request('GET', `/projects/${enc(projectId)}/scripts/ports`);
  }

  // Трей, быстрый захват и локальный API
  getDesktopSettings() {
    return this.request('GET', '/api/desktop');
  }

  updateDesktopSettings(data) {
    return this.request('PUT', '/api/desktop', data);
  }

  getApiSettings() {
    return this.request('GET', '/api/settings');
  }

  updateApiSettings(data) {
    return this.request('PUT', '/api/settings', data);
  }

  regenerateApiToken() {
    return this.request('POST', '/api/settings/token');
  }

  // Терминал
  getTerminalSettings(refresh) {
    return this.request('GET', '/auth/terminal' + (refresh ? '?refresh=1' : ''));
  }

  updateTerminalSettings(shell) {
    return this.request('PUT', '/auth/terminal', { shell });
  }

  // Ссылки и мини-браузер
  getBrowserSettings(refresh) {
    return this.request('GET', '/auth/browser' + (refresh ? '?refresh=1' : ''));
  }

  updateBrowserSettings(target) {
    return this.request('PUT', '/auth/browser', { target });
  }

  // Активность (limit + курсор для подгрузки старых записей)
  getActivity(projectId, options) {
    options = options || {};
    const params = new URLSearchParams();
    if (options.limit) params.set('limit', String(options.limit));
    if (options.before) params.set('before', options.before);
    if (options.beforeId != null) params.set('beforeId', String(options.beforeId));
    if (options.q) params.set('q', options.q);
    if (Array.isArray(options.types) && options.types.length) params.set('types', options.types.join(','));
    const qs = params.toString();
    return this.request('GET', `/projects/${enc(projectId)}/activity` + (qs ? '?' + qs : ''));
  }

  // Глобальная лента активности (все проекты) — для дашборда
  getRecentActivity(limit = 20) {
    return this.request('GET', `/projects/activity?limit=${limit}`);
  }

  // Последняя активность по каждому проекту — для индикатора «застоя» на Kanban
  getLastActivity() {
    return this.request('GET', '/projects/last-activity');
  }

  // Импорт
  importProjects(projects) {
    return this.request('POST', '/projects/import', { projects });
  }
}

const api = new API();
export default api;