const { BrowserWindow } = require('electron');
const settings = require('./app-settings');
const session = require('./session');
const content = require('./lib/content');
const db = require('./db');
const backend = require('./lib/backend-i18n');

const LAST_PROJECT_KEY = 'quick_capture_last_project_id';
const LAST_KIND_KEY = 'quick_capture_last_kind';
const LAST_PRIORITY_KEY = 'quick_capture_last_priority';
const LAST_CATEGORIES_KEY = 'quick_capture_last_categories';
const PRIORITIES = ['p0', 'p1', 'p2', 'p3', 'p4'];

function normalizePriority(value) {
  return PRIORITIES.indexOf(value) !== -1 ? value : 'p3';
}

function lastPriority() {
  return normalizePriority(settings.get(LAST_PRIORITY_KEY));
}

function lastCategories() {
  const raw = settings.get(LAST_CATEGORIES_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function rememberCategory(projectId, categoryId) {
  if (!projectId) return;
  const map = lastCategories();
  if (categoryId) map[String(projectId)] = String(categoryId);
  else delete map[String(projectId)];
  settings.set(LAST_CATEGORIES_KEY, JSON.stringify(map));
}

// Папки чек-листа принадлежат проекту. Загружаем их пачкой, чтобы выбор
// папки в быстром захвате не делал отдельный запрос на каждый проект.
function projectCategories(projects) {
  const result = {};
  const ids = (projects || []).map(function(project) { return String(project.id); });
  if (!ids.length) return result;

  const placeholders = ids.map(function() { return '?'; }).join(',');
  const rows = db.prepare(
    'SELECT id, project_id, name, color FROM checklist_categories ' +
    'WHERE project_id IN (' + placeholders + ') ORDER BY position ASC, id ASC'
  ).all(...ids);
  rows.forEach(function(row) {
    const key = String(row.project_id);
    if (!result[key]) result[key] = [];
    result[key].push({ id: String(row.id), name: row.name, color: row.color || '' });
  });
  return result;
}

function authError() {
  return backend.backendError('AUTH_REQUIRED');
}

function getContext() {
  const user = session.getCurrentUser();
  if (!user) {
    return {
      user: null,
      projects: [],
      defaultProjectId: null,
      lastKind: settings.get(LAST_KIND_KEY) || 'note',
      lastPriority: lastPriority()
    };
  }

  const list = content.listProjects(user.id);
  const categories = projectCategories(list);
  const projects = list.map(function(project) {
    return {
      ...project,
      categories: categories[String(project.id)] || []
    };
  });
  const lastId = settings.get(LAST_PROJECT_KEY);
  const known = projects.some(function(project) { return String(project.id) === String(lastId); });
  const defaultProjectId = known ? String(lastId) : (projects[0] ? projects[0].id : null);

  return {
    user: {
      id: user.id,
      username: user.username,
      avatar: user.avatar || null
    },
    projects: projects,
    defaultProjectId: defaultProjectId,
    lastCategories: lastCategories(),
    lastKind: settings.get(LAST_KIND_KEY) || 'note',
    lastPriority: lastPriority()
  };
}

function broadcast(payload) {
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    try {
      if (!win.isDestroyed()) win.webContents.send('nexhub:quick-capture:saved', payload);
    } catch (e) {}
  }
}

function submit(payload) {
  const user = session.getCurrentUser();
  if (!user) throw authError();

  const body = payload || {};
  const kind = body.kind === 'task' ? 'task' : 'note';
  const projectId = body.projectId || settings.get(LAST_PROJECT_KEY) || null;

  let result;
  let priority = null;
  let categoryId = null;
  if (kind === 'task') {
    priority = body.priority ? normalizePriority(body.priority) : lastPriority();
    result = content.createTask(user.id, projectId, {
      text: body.text,
      priority: priority,
      category_id: body.categoryId
    });
    // content.createTask возвращает задачу в camelCase (categoryId), а старый
    // вариант со snake_case оставляем как запасной.
    const savedCategory = result.task.categoryId != null
      ? result.task.categoryId
      : result.task.category_id;
    categoryId = savedCategory != null ? String(savedCategory) : null;
    rememberCategory(result.project.id, categoryId);
  } else {
    result = content.createNote(user.id, projectId, { text: body.text, title: body.title });
  }

  settings.set(LAST_PROJECT_KEY, result.project.id);
  settings.set(LAST_KIND_KEY, kind);
  if (priority) settings.set(LAST_PRIORITY_KEY, priority);

  const saved = {
    ok: true,
    kind: kind,
    projectId: result.project.id,
    projectName: result.project.name,
    itemId: kind === 'task' ? result.task.id : result.note.id,
    title: kind === 'task' ? result.task.text : result.note.title
  };
  if (priority) saved.priority = priority;
  if (kind === 'task') saved.categoryId = categoryId;

  broadcast(saved);
  try {
    require('./notifications').pushCapture(saved);
  } catch (e) {
    // Уведомление не должно мешать сохранению записи.
  }
  return saved;
}

module.exports = { getContext, submit };
