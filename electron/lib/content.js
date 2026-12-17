const db = require('../db');
const runner = require('../scripts/runner');
const session = require('../session');
const refs = require('./refs');
const backend = require('./backend-i18n');

const PRIORITIES = ['p0', 'p1', 'p2', 'p3', 'p4'];
const PROJECT_STATUSES = ['active', 'paused', 'done', 'archive'];

// Общие операции с данными для быстрого захвата, локального REST API и MCP.
// Контроллеры работают с req/res и рассчитаны на IPC — здесь чистые функции,
// которые принимают userId и возвращают обычные объекты.

function validation(code, params, options) {
  return backend.backendError(code, params || {}, options || {});
}

function notFound(code, params, options) {
  return backend.backendError(code, params || {}, options || {});
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch (e) {
    return fallback;
  }
}

function toBool(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function clampInt(value, fallback, min, max) {
  const parsed = parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function truncateText(value, max) {
  const text = String(value === null || value === undefined ? '' : value);
  const limit = Math.max(0, parseInt(max, 10) || 0);
  if (!limit) return { text: '', truncated: text.length > 0, length: text.length };
  if (text.length <= limit) return { text: text, truncated: false, length: text.length };
  return { text: text.slice(0, limit), truncated: true, length: text.length };
}

// Фрагмент текста вокруг первого совпадения: в результатах поиска модель
// видит контекст, а не только начало строки.
function matchSnippet(value, query, max) {
  const text = String(value === null || value === undefined ? '' : value);
  const limit = Math.max(20, parseInt(max, 10) || 0);
  const needle = String(query === null || query === undefined ? '' : query).trim();
  if (!text) return { text: '', truncated: false };
  if (text.length <= limit) return { text: text, truncated: false };

  const at = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (at === -1) return { text: text.slice(0, limit), truncated: true };

  const pad = Math.max(0, Math.floor((limit - needle.length) / 2));
  let start = Math.max(0, at - pad);
  let end = Math.min(text.length, start + limit);
  start = Math.max(0, end - limit);

  return {
    text: (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''),
    truncated: true
  };
}

function logActivity(userId, projectId, type, detail) {
  db.prepare(
    'INSERT INTO activity_log (user_id, project_id, type, detail) VALUES (?, ?, ?, ?)'
  ).run(userId, projectId || null, type, detail);
}

function projectSummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    status: row.status,
    priority: row.priority,
    color: row.color,
    favorite: !!row.favorite,
    pinned: !!row.pinned,
    deadline: row.deadline || null,
    folder_path: row.folder_path || '',
    created_at: row.created_at || null,
    tags: parseJson(row.tags, [])
  };
}

function listProjects(userId) {
  const rows = db.prepare(
    'SELECT * FROM projects WHERE user_id = ? AND deleted_at IS NULL ' +
    'ORDER BY pinned DESC, created_at DESC'
  ).all(userId);
  return rows.map(projectSummary);
}

function getProjectRow(userId, projectId) {
  return db.prepare(
    'SELECT * FROM projects WHERE id = ? AND user_id = ? AND deleted_at IS NULL'
  ).get(String(projectId || ''), userId);
}

function resolveProject(userId, projectId) {
  if (projectId) {
    const project = getProjectRow(userId, projectId);
    if (!project) throw notFound('PROJECT_NOT_FOUND');
    return project;
  }
  const project = db.prepare(
    'SELECT * FROM projects WHERE user_id = ? AND deleted_at IS NULL ' +
    'ORDER BY pinned DESC, created_at DESC LIMIT 1'
  ).get(userId);
  if (!project) throw validation('PROJECT_CREATE_FIRST');
  return project;
}

function createProject(userId, data) {
  const input = data || {};
  const name = normalizeText(input.name, 200);
  if (!name) throw validation('PROJECT_NAME_REQUIRED', {}, { field: 'name' });

  const status = input.status === undefined || input.status === null ? 'active' : normalizeStatus(input.status);
  const priority = input.priority === undefined || input.priority === null ? 'p3' : normalizePriority(input.priority);
  const version = input.version === undefined || input.version === null || input.version === ''
    ? '1.0.0'
    : String(input.version).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw validation('PROJECT_VERSION_FORMAT', {}, { field: 'version' });

  const id = 'proj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const description = input.description === undefined ? '' : normalizeText(input.description, 10000);
  const tags = input.tags === undefined ? [] : sanitizeTags(input.tags);
  const color = normalizeColor(input.color, '#0071e3');
  const deadline = normalizeDate(input.deadline, 'deadline');
  const startDate = normalizeDate(
    input.startDate !== undefined ? input.startDate : input.start_date,
    'startDate'
  );
  const folderPath = normalizeFolderPath(
    input.folderPath !== undefined ? input.folderPath : input.folder_path
  );
  const estimatedHours = normalizeHours(
    input.estimatedHours !== undefined ? input.estimatedHours : input.estimated_hours
  );

  db.transaction(function() {
    db.prepare(
      'INSERT INTO projects (id, user_id, name, description, logo, tags, status, priority, color, deadline, start_date, estimated_hours, folder_path) ' +
      'VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id, userId, name, description, JSON.stringify(tags), status, priority, color,
      deadline, startDate, estimatedHours, folderPath
    );

    if (status === 'archive') {
      db.prepare("UPDATE projects SET archived_at = CURRENT_TIMESTAMP, archived_from = 'active' WHERE id = ?").run(id);
    }

    const versionId = 'ver_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    db.prepare('INSERT INTO versions (id, project_id, number, description) VALUES (?, ?, ?, ?)')
      .run(versionId, id, version, backend.BUILTIN_IDS.VERSION_INITIAL);

    logActivity(userId, id, 'created', backend.t('events-projects:activity.created'));
  })();

  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  return { project: projectViewSummary(row) };
}

function updateProject(userId, projectRef, data) {
  const project = resolveProjectRef(userId, projectRef);
  if (!project) throw validation('PROJECT_ID_REQUIRED', {}, { field: 'projectId' });
  const input = data || {};
  const sets = [];
  const params = [];

  function set(column, value) {
    sets.push(column + ' = ?');
    params.push(value);
  }

  if (input.name !== undefined) {
    const name = normalizeText(input.name, 200);
    if (!name) throw validation('PROJECT_NAME_EMPTY', {}, { field: 'name' });
    set('name', name);
  }
  if (input.description !== undefined) set('description', normalizeText(input.description, 10000));
  if (input.priority !== undefined) set('priority', normalizePriority(input.priority));
  if (input.color !== undefined) set('color', normalizeColor(input.color, project.color));
  if (input.deadline !== undefined) set('deadline', normalizeDate(input.deadline, 'deadline'));
  if (input.startDate !== undefined || input.start_date !== undefined) {
    set('start_date', normalizeDate(
      input.startDate !== undefined ? input.startDate : input.start_date,
      'startDate'
    ));
  }
  if (input.estimatedHours !== undefined || input.estimated_hours !== undefined) {
    set('estimated_hours', normalizeHours(
      input.estimatedHours !== undefined ? input.estimatedHours : input.estimated_hours
    ));
  }
  if (input.folderPath !== undefined || input.folder_path !== undefined) {
    set('folder_path', normalizeFolderPath(
      input.folderPath !== undefined ? input.folderPath : input.folder_path
    ));
  }
  if (input.tags !== undefined) set('tags', JSON.stringify(sanitizeTags(input.tags)));
  if (input.favorite !== undefined) set('favorite', toBool(input.favorite) ? 1 : 0);
  if (input.pinned !== undefined) set('pinned', toBool(input.pinned) ? 1 : 0);

  const wasArchived = project.status === 'archive';
  const nextStatus = input.status === undefined ? project.status : normalizeStatus(input.status);
  const willArchive = nextStatus === 'archive';

  if (input.status !== undefined) {
    set('status', nextStatus);
    if (willArchive && !wasArchived) {
      set('archived_at', new Date().toISOString());
      set('archived_from', project.status || 'active');
    } else if (!willArchive && wasArchived) {
      set('archived_at', null);
      set('archived_from', null);
    }
  }

  if (!sets.length) {
    throw validation('PROJECT_NO_CHANGES');
  }

  const updateStmt = db.prepare('UPDATE projects SET ' + sets.join(', ') + ' WHERE id = ?');
  updateStmt.run.apply(updateStmt, params.concat([project.id]));

  if (willArchive && !wasArchived) {
    try { runner.stopProject(project.id); } catch (e) { /* скрипты могли уже завершиться */ }
    logActivity(userId, project.id, 'archived', backend.t('events-projects:activity.archived'));
  } else if (!willArchive && wasArchived) {
    logActivity(userId, project.id, 'unarchived', backend.t('events-projects:activity.unarchived'));
  } else {
    logActivity(userId, project.id, 'edited', backend.t('events-projects:activity.edited'));
  }

  const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id);
  return { project: projectViewSummary(row) };
}

function normalizeText(value, max) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (text.length > max) return text.slice(0, max);
  return text;
}

function normalizeStatus(value) {
  const status = String(value === null || value === undefined ? '' : value).trim();
  if (PROJECT_STATUSES.indexOf(status) === -1) {
    throw validation('PROJECT_STATUS_INVALID', { status: status, allowed: PROJECT_STATUSES.join(', ') }, { field: 'status' });
  }
  return status;
}

function normalizePriority(value) {
  const priority = String(value === null || value === undefined ? '' : value).trim();
  if (PRIORITIES.indexOf(priority) === -1) {
    throw validation('PROJECT_PRIORITY_INVALID', { priority: priority, allowed: PRIORITIES.join(', ') }, { field: 'priority' });
  }
  return priority;
}

// Даты проекта — ISO-день или ISO-датавремя. null/'' очищают поле.
function normalizeDate(value, field) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}([T ].*)?$/.test(text)) {
    throw validation('PROJECT_DATE_INVALID', { value: text }, { field: field || 'date' });
  }
  return text;
}

function normalizeColor(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const text = String(value).trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(text)) {
    throw validation('PROJECT_COLOR_INVALID', { value: text }, { field: 'color' });
  }
  return text.toLowerCase();
}

function normalizeHours(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw validation('PROJECT_HOURS_INVALID', {}, { field: 'estimatedHours' });
  }
  return parsed;
}

function normalizeFolderPath(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, 2000);
}

function sanitizeTags(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().slice(0, 32);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 20) break;
  }
  return out;
}

function noteTitle(text) {
  const first = String(text || '').split(/\r?\n/).map(function(line) {
    return line.trim();
  }).find(function(line) { return !!line; });
  return (first || backend.t('builtins:note.quick')).slice(0, 120);
}

function noteView(row, textLimit) {
  const preview = truncateText(row.text || '', textLimit === undefined ? 1000 : textLimit);
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name || '',
    title: row.title || backend.t('builtins:note.untitled'),
    text: preview.text,
    textTruncated: preview.truncated,
    textLength: preview.length,
    language: row.language || '',
    pinned: !!row.pinned,
    tags: parseJson(row.tags, []),
    created_at: row.created_at || null,
    updated_at: row.updated_at || null
  };
}

function createNote(userId, projectId, data) {
  const project = resolveProject(userId, projectId);
  const input = data || {};
  const text = normalizeText(input.text, 20000);
  if (!text) throw validation('NOTE_TEXT_REQUIRED', {}, { field: 'text' });

  const title = normalizeText(input.title, 120) || noteTitle(text);
  const id = 'note_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
  const tags = sanitizeTags(input.tags);
  const pinned = toBool(input.pinned) ? 1 : 0;

  db.prepare(
    'INSERT INTO notes (id, project_id, title, text, language, attachments, pinned, tags, links) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id, project.id, title, text, 'markdown',
    JSON.stringify([]), pinned, JSON.stringify(tags), '[]'
  );

  logActivity(userId, project.id, 'note_add', backend.t('events-projects:activity.noteAdd', { title }));

  const row = db.prepare(
    'SELECT n.*, p.name AS project_name FROM notes n JOIN projects p ON p.id = n.project_id WHERE n.id = ?'
  ).get(id);

  return {
    note: noteView(row, 2000),
    project: projectSummary(project)
  };
}

function findNote(userId, noteId) {
  const id = String(noteId === null || noteId === undefined ? '' : noteId).trim();
  if (!id) throw validation('NOTE_ID_REQUIRED', {}, { field: 'noteId' });
  const row = db.prepare(
    'SELECT n.*, p.name AS project_name FROM notes n JOIN projects p ON p.id = n.project_id ' +
    'WHERE n.id = ? AND p.user_id = ? AND p.deleted_at IS NULL'
  ).get(id, userId);
  if (!row) throw notFound('NOTE_NOT_FOUND_BY_ID', { id: id });
  return row;
}

function updateNote(userId, noteId, data) {
  const note = findNote(userId, noteId);
  const input = data || {};
  const sets = [];
  const params = [];

  function set(column, value) {
    sets.push(column + ' = ?');
    params.push(value);
  }

  if (input.title !== undefined) set('title', normalizeText(input.title, 120));
  if (input.text !== undefined) set('text', normalizeText(input.text, 20000));
  if (input.language !== undefined) {
    const language = normalizeText(input.language, 40);
    if (language) set('language', language);
  }
  if (input.tags !== undefined) set('tags', JSON.stringify(sanitizeTags(input.tags)));
  if (input.pinned !== undefined) set('pinned', toBool(input.pinned) ? 1 : 0);

  if (!sets.length) {
    throw validation('NOTE_NO_CHANGES');
  }
  sets.push('updated_at = CURRENT_TIMESTAMP');

  const stmt = db.prepare('UPDATE notes SET ' + sets.join(', ') + ' WHERE id = ?');
  stmt.run.apply(stmt, params.concat([note.id]));

  logActivity(userId, note.project_id, 'note_edit', backend.t('events-projects:activity.noteEditTitle', { title: String(note.title || backend.t('events-projects:activity.noteUntitled')).slice(0, 80) }));

  return {
    note: noteView(findNote(userId, note.id), 2000),
    project: projectSummary(getProjectRow(userId, note.project_id))
  };
}

function categoryCandidate(row) {
  return {
    id: row.id,
    name: row.name + (row.project_name ? ' — ' + row.project_name : ''),
    projectId: row.project_id,
    projectName: row.project_name || ''
  };
}

// Кандидаты для ошибки: папки, чьё имя содержит введённый текст.
function categoryCandidates(userId, text, limit) {
  const like = String(text || '').trim();
  if (!like) return [];
  const max = clampInt(limit, 10, 1, 50);
  const rows = db.prepare(
    'SELECT c.id, c.project_id, c.name, p.name AS project_name ' +
    'FROM checklist_categories c JOIN projects p ON p.id = c.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL AND contains_ci(c.name, ?) = 1 ' +
    'ORDER BY c.name ASC, c.position ASC LIMIT ?'
  ).all(userId, like, max);
  return rows.map(categoryCandidate);
}

function categorySummary(row) {
  const item = {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name || '',
    name: row.name,
    color: row.color || '',
    position: Number(row.position) || 0
  };
  if (row.open_tasks !== undefined) item.openTasks = Number(row.open_tasks) || 0;
  if (row.done_tasks !== undefined) item.doneTasks = Number(row.done_tasks) || 0;
  return item;
}

// Принимает id папки или её точное имя (без учёта регистра).
// null / '' / 'null' означают «без папки». Неизвестное имя — ошибка с кандидатами,
// неоднозначное имя — ошибка со списком папок: фильтр по имени намеренно точный,
// иначе «1.1.0» захватывал бы «1.1.0 Сделано».
function resolveCategoryId(userId, projectId, ref) {
  if (ref === null || ref === undefined || ref === '' || ref === 'null') return null;

  const asNumber = Number(ref);
  if (Number.isInteger(asNumber) && asNumber > 0) {
    const params = [asNumber, userId];
    let sql = 'SELECT c.id FROM checklist_categories c JOIN projects p ON p.id = c.project_id ' +
      'WHERE c.id = ? AND p.user_id = ? AND p.deleted_at IS NULL';
    if (projectId) {
      sql += ' AND c.project_id = ?';
      params.push(projectId);
    }
    const stmt = db.prepare(sql);
    const row = stmt.get.apply(stmt, params);
    if (!row) throw notFound('CATEGORY_NOT_FOUND');
    return row.id;
  }

  const name = String(ref).trim();
  if (!name) return null;

  const params = [userId];
  let sql = 'SELECT c.id, c.project_id, c.name, p.name AS project_name ' +
    'FROM checklist_categories c JOIN projects p ON p.id = c.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL';
  if (projectId) {
    sql += ' AND c.project_id = ?';
    params.push(projectId);
  }
  sql += ' ORDER BY c.position ASC';
  const stmt = db.prepare(sql);
  const wanted = name.toLowerCase();
  const matches = stmt.all.apply(stmt, params).filter(function(row) {
    return String(row.name || '').trim().toLowerCase() === wanted;
  });

  if (!matches.length) {
    const candidates = categoryCandidates(userId, name, 10);
    throw validation('CATEGORY_NOT_FOUND_BY_NAME', { name: name }, {
      candidates: candidates,
      hintKey: candidates.length ? 'errors-projects:category.hint_exact' : 'errors-projects:category.hint_list'
    });
  }
  if (matches.length > 1) {
    throw validation('CATEGORY_AMBIGUOUS', { name: name }, {
      candidates: matches.map(categoryCandidate),
      hintKey: 'errors-projects:category.hint_ambiguous'
    });
  }
  return matches[0].id;
}

function listCategories(userId, projectId) {
  let project = null;
  if (projectId !== undefined && projectId !== null && projectId !== '') {
    project = resolveProjectRef(userId, projectId);
    if (!project) throw notFound('PROJECT_NOT_FOUND');
  }

  const params = [userId];
  let sql = 'SELECT c.id, c.project_id, c.name, c.color, c.position, p.name AS project_name, ' +
    'SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END) AS open_tasks, ' +
    'SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END) AS done_tasks ' +
    'FROM checklist_categories c JOIN projects p ON p.id = c.project_id ' +
    'LEFT JOIN checklist_items t ON t.category_id = c.id AND t.project_id = c.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL';
  if (project) {
    sql += ' AND c.project_id = ?';
    params.push(project.id);
  }
  sql += ' GROUP BY c.id ORDER BY p.name ASC, c.position ASC, c.id ASC';

  const stmt = db.prepare(sql);
  return stmt.all.apply(stmt, params).map(categorySummary);
}

function getCategoryRow(userId, categoryId) {
  const id = parseInt(categoryId, 10);
  if (!Number.isInteger(id) || id <= 0) throw validation('CATEGORY_ID_INVALID', {}, { field: 'categoryId' });
  const row = db.prepare(
    'SELECT c.*, p.name AS project_name FROM checklist_categories c JOIN projects p ON p.id = c.project_id ' +
    'WHERE c.id = ? AND p.user_id = ? AND p.deleted_at IS NULL'
  ).get(id, userId);
  if (!row) throw notFound('CATEGORY_NOT_FOUND_BY_ID', { id: id }, { field: 'categoryId' });
  return row;
}

function getCategorySummary(userId, categoryId) {
  const row = db.prepare(
    'SELECT c.id, c.project_id, c.name, c.color, c.position, p.name AS project_name, ' +
    'SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END) AS open_tasks, ' +
    'SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END) AS done_tasks ' +
    'FROM checklist_categories c JOIN projects p ON p.id = c.project_id ' +
    'LEFT JOIN checklist_items t ON t.category_id = c.id AND t.project_id = c.project_id ' +
    'WHERE c.id = ? AND p.user_id = ? AND p.deleted_at IS NULL GROUP BY c.id'
  ).get(parseInt(categoryId, 10), userId);
  return row ? categorySummary(row) : null;
}

// Имена папок сравниваем в JS: SQLite lower() не понимает кириллицу.
function assertCategoryNameFree(projectId, name, exceptId) {
  const wanted = name.toLowerCase();
  const rows = db.prepare('SELECT id, name FROM checklist_categories WHERE project_id = ?').all(projectId);
  const clash = rows.find(function(row) {
    if (exceptId !== undefined && Number(row.id) === Number(exceptId)) return false;
    return String(row.name || '').trim().toLowerCase() === wanted;
  });
  if (clash) {
    throw validation('CATEGORY_EXISTS', { name: name, categoryId: clash.id }, {
      hintKey: 'errors-projects:category.hint_rename'
    });
  }
}

function createCategory(userId, projectRef, data) {
  const project = resolveProjectRef(userId, projectRef);
  if (!project) throw validation('PROJECT_ID_REQUIRED', {}, { field: 'projectId' });
  const input = data || {};
  const name = normalizeText(input.name, 80);
  if (!name) throw validation('CATEGORY_NAME_REQUIRED', {}, { field: 'name' });
  assertCategoryNameFree(project.id, name);

  const color = normalizeColor(input.color, '#2f6df6');
  const max = Number(db.prepare(
    'SELECT COALESCE(MAX(position), -1) AS pos FROM checklist_categories WHERE project_id = ?'
  ).get(project.id).pos);

  const result = db.prepare(
    'INSERT INTO checklist_categories (project_id, name, color, position) VALUES (?, ?, ?, ?)'
  ).run(project.id, name, color, max + 1);

  logActivity(userId, project.id, 'category_add', backend.t('events-projects:activity.categoryAdd', { name }));
  return {
    category: getCategorySummary(userId, result.lastInsertRowid),
    project: projectSummary(project)
  };
}

function updateCategory(userId, categoryId, data) {
  const category = getCategoryRow(userId, categoryId);
  const input = data || {};
  const sets = [];
  const params = [];
  let label = category.name;

  function set(column, value) {
    sets.push(column + ' = ?');
    params.push(value);
  }

  if (input.name !== undefined) {
    const name = normalizeText(input.name, 80);
    if (!name) throw validation('CATEGORY_NAME_EMPTY', {}, { field: 'name' });
    assertCategoryNameFree(category.project_id, name, category.id);
    set('name', name);
    label = name;
  }
  if (input.color !== undefined) set('color', normalizeColor(input.color, category.color));
  if (input.position !== undefined) {
    const position = parseInt(input.position, 10);
    if (!Number.isInteger(position) || position < 0) {
      throw validation('CATEGORY_POSITION_INVALID', {}, { field: 'position' });
    }
    set('position', position);
  }

  if (!sets.length) throw validation('CATEGORY_NO_CHANGES');

  const stmt = db.prepare('UPDATE checklist_categories SET ' + sets.join(', ') + ' WHERE id = ?');
  stmt.run.apply(stmt, params.concat([category.id]));

  logActivity(userId, category.project_id, 'category_edit', backend.t('events-projects:activity.categoryEdit', { name: label }));
  return {
    category: getCategorySummary(userId, category.id),
    project: projectSummary(getProjectRow(userId, category.project_id))
  };
}

function deleteCategory(userId, categoryId) {
  const category = getCategoryRow(userId, categoryId);
  const snapshot = categorySummary(category);
  let moved = 0;

  db.transaction(function() {
    moved = db.prepare(
      'UPDATE checklist_items SET category_id = NULL WHERE category_id = ? AND project_id = ?'
    ).run(category.id, category.project_id).changes;
    db.prepare('DELETE FROM checklist_categories WHERE id = ?').run(category.id);
    logActivity(userId, category.project_id, 'category_delete', backend.t('events-projects:activity.categoryDelete', { name: category.name }));
  })();

  return {
    deleted: true,
    category: snapshot,
    movedTasks: moved,
    project: projectSummary(getProjectRow(userId, category.project_id))
  };
}

function createTask(userId, projectId, data) {
  const project = resolveProject(userId, projectId);
  const input = data || {};
  const text = normalizeText(input.text, 4000);
  if (!text) throw validation('TASK_TEXT_REQUIRED', {}, { field: 'text' });

  const priority = input.priority === undefined || input.priority === null || input.priority === ''
    ? 'p3'
    : normalizePriority(input.priority);
  const categoryRef = input.categoryId !== undefined
    ? input.categoryId
    : (input.categoryName !== undefined ? input.categoryName : input.category_id);
  const categoryId = resolveCategoryId(userId, project.id, categoryRef);
  const maxPos = db.prepare(
    'SELECT COALESCE(MAX(position), -1) AS pos FROM checklist_items WHERE project_id = ?'
  ).get(project.id).pos;

  const result = db.prepare(
    'INSERT INTO checklist_items (project_id, text, priority, done, position, attachments, category_id) ' +
    'VALUES (?, ?, ?, 0, ?, NULL, ?)'
  ).run(project.id, text, priority, maxPos + 1, categoryId);

  logActivity(userId, project.id, 'checklist_add', backend.t('events-projects:activity.checklistAdd', { text: text.slice(0, 120) }));

  return {
    task: taskView(findTask(userId, Number(result.lastInsertRowid))),
    project: projectSummary(project)
  };
}

function getProject(userId, projectId) {
  const project = getProjectRow(userId, projectId);
  if (!project) throw notFound('PROJECT_NOT_FOUND');

  const notes = db.prepare(
    'SELECT id, title, text, language, pinned, tags, created_at, updated_at ' +
    'FROM notes WHERE project_id = ? ORDER BY pinned DESC, created_at DESC LIMIT 100'
  ).all(project.id).map(function(note) {
    return {
      ...note,
      pinned: !!note.pinned,
      tags: parseJson(note.tags, [])
    };
  });

  const tasks = db.prepare(
    'SELECT id, text, priority, done, position, category_id FROM checklist_items ' +
    'WHERE project_id = ? ORDER BY done ASC, position ASC LIMIT 300'
  ).all(project.id).map(function(task) {
    return { ...task, done: !!task.done };
  });

  const scripts = db.prepare(
    'SELECT * FROM project_scripts WHERE project_id = ? ORDER BY position ASC, created_at ASC'
  ).all(project.id).map(function(script) {
    return {
      id: script.id,
      name: script.name,
      command: script.command,
      workdir: script.workdir,
      shell: script.shell,
      favorite: !!script.favorite,
      running: runner.isRunning(project.id, script.id),
      runId: runner.getRunId(project.id, script.id)
    };
  });

  const summary = projectSummary(project);
  summary.counts = {
    notes: notes.length,
    tasks: tasks.length,
    tasksDone: tasks.filter(function(task) { return task.done; }).length,
    scripts: scripts.length
  };

  return { project: summary, notes: notes, tasks: tasks, scripts: scripts };
}

function listTasks(userId, projectId, options) {
  const opts = options || {};
  const includeDone = opts.includeDone !== false;
  const limit = Math.min(Math.max(parseInt(opts.limit, 10) || 200, 1), 500);

  let sql = 'SELECT t.id, t.project_id, t.text, t.priority, t.done, t.position, p.name AS project_name ' +
    'FROM checklist_items t JOIN projects p ON p.id = t.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL';
  const params = [userId];

  if (projectId) {
    const project = getProjectRow(userId, projectId);
    if (!project) throw notFound('PROJECT_NOT_FOUND');
    sql += ' AND t.project_id = ?';
    params.push(project.id);
  }
  if (!includeDone) sql += ' AND t.done = 0';

  sql += ' ORDER BY t.done ASC, t.position ASC LIMIT ?';
  params.push(limit);

  const stmt = db.prepare(sql);
  const rows = stmt.all.apply(stmt, params);
  return rows.map(function(task) {
    return { ...task, done: !!task.done };
  });
}

function search(userId, query, limit) {
  const q = String(query || '').trim();
  if (!q) return [];
  const max = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
  const results = [];

  db.prepare(
    'SELECT id, name, description FROM projects ' +
    'WHERE user_id = ? AND deleted_at IS NULL AND (contains_ci(name, ?) = 1 OR contains_ci(description, ?) = 1) ' +
    'ORDER BY pinned DESC, created_at DESC LIMIT ?'
  ).all(userId, q, q, max).forEach(function(row) {
    results.push({
      type: 'project',
      id: row.id,
      projectId: row.id,
      projectName: row.name,
      title: row.name,
      snippet: String(row.description || '').slice(0, 240)
    });
  });

  if (results.length < max) {
    db.prepare(
      'SELECT n.id, n.project_id, n.title, n.text, p.name AS project_name FROM notes n ' +
      'JOIN projects p ON p.id = n.project_id ' +
      'WHERE p.user_id = ? AND p.deleted_at IS NULL AND (contains_ci(n.title, ?) = 1 OR contains_ci(n.text, ?) = 1) ' +
      'ORDER BY n.created_at DESC LIMIT ?'
    ).all(userId, q, q, max - results.length).forEach(function(row) {
      results.push({
        type: 'note',
        id: row.id,
        projectId: row.project_id,
        projectName: row.project_name,
        title: row.title || backend.t('builtins:note.untitled'),
        snippet: String(row.text || '').slice(0, 240)
      });
    });
  }

  if (results.length < max) {
    db.prepare(
      'SELECT t.id, t.project_id, t.text, t.done, p.name AS project_name FROM checklist_items t ' +
      'JOIN projects p ON p.id = t.project_id ' +
      'WHERE p.user_id = ? AND p.deleted_at IS NULL AND contains_ci(t.text, ?) = 1 ' +
      'ORDER BY t.done ASC, t.position ASC LIMIT ?'
    ).all(userId, q, max - results.length).forEach(function(row) {
      results.push({
        type: 'task',
        id: row.id,
        projectId: row.project_id,
        projectName: row.project_name,
        title: row.text,
        snippet: row.done ? backend.t('builtins:task.done') : backend.t('builtins:task.open')
      });
    });
  }

  return results;
}

function listScripts(userId, projectId) {
  let sql = 'SELECT s.*, p.name AS project_name FROM project_scripts s ' +
    'JOIN projects p ON p.id = s.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL';
  const params = [userId];

  if (projectId) {
    const project = getProjectRow(userId, projectId);
    if (!project) throw notFound('PROJECT_NOT_FOUND');
    sql += ' AND s.project_id = ?';
    params.push(project.id);
  }

  sql += ' ORDER BY s.favorite DESC, s.position ASC, s.created_at ASC';
  const stmt = db.prepare(sql);
  const rows = stmt.all.apply(stmt, params);
  return rows.map(function(row) {
    return {
      id: row.id,
      project_id: row.project_id,
      project_name: row.project_name,
      name: row.name,
      command: row.command,
      workdir: row.workdir,
      shell: row.shell,
      favorite: !!row.favorite,
      running: runner.isRunning(row.project_id, row.id),
      runId: runner.getRunId(row.project_id, row.id)
    };
  });
}

function runScript(userId, projectId, scriptId) {
  const project = getProjectRow(userId, projectId);
  if (!project) throw notFound('PROJECT_NOT_FOUND');

  const script = db.prepare(
    'SELECT * FROM project_scripts WHERE id = ? AND project_id = ?'
  ).get(String(scriptId || ''), project.id);
  if (!script) throw notFound('SCRIPT_NOT_FOUND');

  const result = runner.start(project, script, { defaultShell: session.getDefaultShellId() });
  logActivity(userId, project.id, 'script_run', backend.t('events-scripts:activity.apiScriptRun', { name: script.name }));
  return { ok: true, scriptId: script.id, name: script.name, ...result };
}

function stopScript(userId, projectId, scriptId) {
  const project = getProjectRow(userId, projectId);
  if (!project) throw notFound('PROJECT_NOT_FOUND');

  const script = db.prepare(
    'SELECT id, name FROM project_scripts WHERE id = ? AND project_id = ?'
  ).get(String(scriptId || ''), project.id);
  if (!script) throw notFound('SCRIPT_NOT_FOUND');

  const stopped = runner.stopScript(project.id, script.id);
  if (stopped) logActivity(userId, project.id, 'script_stop', backend.t('events-scripts:activity.apiScriptStop', { name: script.name }));
  return { ok: true, stopped: stopped };
}

async function listPorts(userId, projectId) {
  if (projectId) {
    const project = getProjectRow(userId, projectId);
    if (!project) throw notFound('PROJECT_NOT_FOUND');
    return (await runner.getPorts(project.id)).map(function(entry) {
      return { projectId: project.id, projectName: project.name, ...entry };
    });
  }

  const projects = db.prepare(
    'SELECT id, name FROM projects WHERE user_id = ? AND deleted_at IS NULL'
  ).all(userId);

  const result = [];
  for (const project of projects) {
    const ports = await runner.getPorts(project.id);
    ports.forEach(function(entry) {
      result.push({ projectId: project.id, projectName: project.name, ...entry });
    });
  }
  return result;
}

function listActivity(userId, limit) {
  const max = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  return db.prepare(
    'SELECT a.id, a.type, a.detail, a.timestamp, a.project_id, p.name AS project_name ' +
    'FROM activity_log a LEFT JOIN projects p ON p.id = a.project_id ' +
    'WHERE a.user_id = ? ORDER BY a.timestamp DESC, a.id DESC LIMIT ?'
  ).all(userId, max);
}

/* ===================== Компактные представления для MCP ===================== */
// Эти функции не меняют поведение существующего REST API и UI: они отдают
// урезанные и paginated-ответы, чтобы ИИ не тратил контекст на сырые строки БД.

function projectViewSummary(row) {
  const description = truncateText(row.description || '', 500);
  return {
    id: row.id,
    name: row.name,
    description: description.text,
    descriptionTruncated: description.truncated,
    status: row.status,
    priority: row.priority,
    color: row.color || '#0071e3',
    favorite: !!row.favorite,
    pinned: !!row.pinned,
    deadline: row.deadline || null,
    start_date: row.start_date || null,
    estimated_hours: row.estimated_hours === null || row.estimated_hours === undefined
      ? null
      : Number(row.estimated_hours),
    archived_at: row.archived_at || null,
    folder_path: row.folder_path || '',
    tags: parseJson(row.tags, [])
  };
}

function projectCandidate(row) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    priority: row.priority,
    folder_path: row.folder_path || ''
  };
}

function findProjects(userId, query, limit) {
  const q = String(query === null || query === undefined ? '' : query).trim();
  if (!q) return [];
  const max = clampInt(limit, 10, 1, 20);

  const rows = db.prepare(
    'SELECT id, name, description, status, priority, folder_path, pinned, created_at ' +
    'FROM projects ' +
    'WHERE user_id = ? AND deleted_at IS NULL ' +
    'AND (contains_ci(name, ?) = 1 OR contains_ci(description, ?) = 1 OR contains_ci(folder_path, ?) = 1)'
  ).all(userId, q, q, q);

  const lower = q.toLowerCase();
  function score(name) {
    const value = String(name || '').toLowerCase();
    if (value === lower) return 0;
    if (value.indexOf(lower) === 0) return 1;
    if (value.indexOf(lower) !== -1) return 2;
    return 3;
  }

  return rows.sort(function(a, b) {
    return score(a.name) - score(b.name) ||
      (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) ||
      String(a.name || '').localeCompare(String(b.name || ''));
  }).slice(0, max).map(function(row) {
    return {
      ...projectCandidate(row),
      description: truncateText(row.description || '', 200).text
    };
  });
}

function levenshtein(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (!left.length) return right.length;
  if (!right.length) return left.length;

  let previous = new Array(right.length + 1);
  let current = new Array(right.length + 1);
  for (let j = 0; j <= right.length; j++) previous[j] = j;

  for (let i = 1; i <= left.length; i++) {
    current[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost
      );
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[right.length];
}

function similarProjects(userId, value, limit) {
  const max = clampInt(limit, 5, 1, 20);
  const lower = String(value || '').toLowerCase();
  if (!lower) return [];

  const rows = db.prepare(
    'SELECT * FROM projects WHERE user_id = ? AND deleted_at IS NULL'
  ).all(userId);

  const scored = [];
  rows.forEach(function(row) {
    const name = String(row.name || '');
    const nameLower = name.toLowerCase();
    let score;

    if (nameLower === lower) score = 0;
    else if (nameLower.indexOf(lower) === 0) score = 1;
    else if (nameLower.indexOf(lower) !== -1) score = 2;
    else {
      const ratio = levenshtein(nameLower, lower) / Math.max(nameLower.length, lower.length, 1);
      if (ratio > 0.34) return;
      score = 3 + ratio;
    }

    scored.push({ row: row, score: score });
  });

  return scored.sort(function(a, b) {
    return a.score - b.score ||
      (b.row.pinned ? 1 : 0) - (a.row.pinned ? 1 : 0) ||
      String(a.row.name || '').localeCompare(String(b.row.name || ''));
  }).slice(0, max).map(function(item) {
    return {
      ...projectCandidate(item.row),
      description: truncateText(item.row.description || '', 200).text
    };
  });
}

function resolveProjectRef(userId, ref) {
  const value = String(ref === null || ref === undefined ? '' : ref).trim();
  if (!value) return null;

  const byId = getProjectRow(userId, value);
  if (byId) return byId;

  const rows = db.prepare(
    'SELECT * FROM projects WHERE user_id = ? AND deleted_at IS NULL'
  ).all(userId);
  const lower = value.toLowerCase();
  const exact = rows.filter(function(row) {
    return String(row.name || '').toLowerCase() === lower;
  });

  if (exact.length === 1) return exact[0];

  if (exact.length > 1) {
    throw validation('PROJECT_AMBIGUOUS', { name: value }, {
      hintKey: 'errors-projects:project.hint_use_candidates',
      candidates: exact.map(projectCandidate)
    });
  }

  let suggestions = findProjects(userId, value, 5);
  if (!suggestions.length) suggestions = similarProjects(userId, value, 5);
  throw notFound('PROJECT_NOT_FOUND_BY_NAME', { name: value }, {
    hintKey: suggestions.length ? 'errors-projects:project.hint_candidates' : 'errors-projects:project.hint_list',
    candidates: suggestions
  });
}

function listProjectsPage(userId, options) {
  const opts = options || {};
  const limit = clampInt(opts.limit, 20, 1, 100);
  const offset = clampInt(opts.offset, 0, 0, 1000000);

  const where = ['p.user_id = ?', 'p.deleted_at IS NULL'];
  const params = [userId];

  if (opts.status && PROJECT_STATUSES.indexOf(opts.status) !== -1) {
    where.push('p.status = ?');
    params.push(opts.status);
  }
  if (opts.favorite !== undefined && opts.favorite !== null) {
    where.push('p.favorite = ?');
    params.push(toBool(opts.favorite) ? 1 : 0);
  }
  if (typeof opts.query === 'string' && opts.query.trim()) {
    const q = opts.query.trim();
    where.push('(contains_ci(p.name, ?) = 1 OR contains_ci(p.description, ?) = 1 OR contains_ci(p.folder_path, ?) = 1)');
    params.push(q, q, q);
  }

  const whereSql = 'WHERE ' + where.join(' AND ');
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM projects p ' + whereSql);
  const total = Number(countStmt.get.apply(countStmt, params).n) || 0;

  const rowsStmt = db.prepare(
    'SELECT p.*, ' +
    '(SELECT COUNT(*) FROM checklist_items t WHERE t.project_id = p.id AND t.done = 0) AS open_tasks, ' +
    '(SELECT COUNT(*) FROM checklist_items t WHERE t.project_id = p.id AND t.done = 1) AS done_tasks, ' +
    '(SELECT COUNT(*) FROM notes n WHERE n.project_id = p.id) AS notes_count, ' +
    '(SELECT COUNT(*) FROM project_scripts s WHERE s.project_id = p.id) AS scripts_count ' +
    'FROM projects p ' + whereSql + ' ' +
    'ORDER BY p.pinned DESC, p.created_at DESC LIMIT ? OFFSET ?'
  );
  const rows = rowsStmt.all.apply(rowsStmt, params.concat([limit, offset]));

  const runningCounts = new Map();
  runner.getAllActive().forEach(function(run) {
    const key = String(run.projectId);
    runningCounts.set(key, (runningCounts.get(key) || 0) + 1);
  });

  const items = rows.map(function(row) {
    return {
      id: row.id,
      name: row.name,
      description: truncateText(row.description || '', 200).text,
      status: row.status,
      priority: row.priority,
      favorite: !!row.favorite,
      pinned: !!row.pinned,
      deadline: row.deadline || null,
      folder_path: row.folder_path || '',
      tags: parseJson(row.tags, []),
      counts: {
        openTasks: Number(row.open_tasks) || 0,
        doneTasks: Number(row.done_tasks) || 0,
        notes: Number(row.notes_count) || 0,
        scripts: Number(row.scripts_count) || 0,
        runningScripts: runningCounts.get(String(row.id)) || 0
      }
    };
  });

  return {
    total: total,
    hasMore: offset + items.length < total,
    limit: limit,
    offset: offset,
    items: items
  };
}

function getProjectView(userId, projectId, options) {
  const opts = options || {};
  const project = resolveProjectRef(userId, projectId);
  if (!project) throw validation('PROJECT_ID_REQUIRED', {}, { field: 'projectId' });

  const allowed = ['tasks', 'notes', 'scripts'];
  let include;
  if (Array.isArray(opts.include)) include = opts.include;
  else if (typeof opts.include === 'string') include = [opts.include];
  else include = ['tasks', 'scripts'];
  include = Array.from(new Set(include.map(String).filter(function(item) {
    return allowed.indexOf(item) !== -1;
  })));

  const taskLimit = clampInt(opts.taskLimit, 20, 0, 100);
  const noteLimit = clampInt(opts.noteLimit, 5, 0, 50);
  const textPreview = clampInt(opts.textPreview, 400, 0, 2000);
  const includeDone = toBool(opts.includeDone);

  const countsStmt = db.prepare(
    'SELECT ' +
    '(SELECT COUNT(*) FROM notes WHERE project_id = ?) AS notes, ' +
    '(SELECT COUNT(*) FROM checklist_items WHERE project_id = ?) AS tasks, ' +
    '(SELECT COUNT(*) FROM checklist_items WHERE project_id = ? AND done = 0) AS open_tasks, ' +
    '(SELECT COUNT(*) FROM checklist_items WHERE project_id = ? AND done = 1) AS done_tasks, ' +
    '(SELECT COUNT(*) FROM project_scripts WHERE project_id = ?) AS scripts'
  );
  const counts = countsStmt.get(project.id, project.id, project.id, project.id, project.id);

  const result = {
    project: projectViewSummary(project),
    counts: {
      notes: Number(counts.notes) || 0,
      tasks: Number(counts.tasks) || 0,
      openTasks: Number(counts.open_tasks) || 0,
      doneTasks: Number(counts.done_tasks) || 0,
      scripts: Number(counts.scripts) || 0,
      runningScripts: runner.getActive(project.id).length
    },
    categories: listCategories(userId, project.id)
  };

  const uncategorizedStmt = db.prepare(
    'SELECT ' +
    'SUM(CASE WHEN done = 0 THEN 1 ELSE 0 END) AS open_tasks, ' +
    'SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END) AS done_tasks ' +
    'FROM checklist_items WHERE project_id = ? AND category_id IS NULL'
  );
  const uncategorized = uncategorizedStmt.get(project.id);
  result.uncategorized = {
    openTasks: Number(uncategorized && uncategorized.open_tasks) || 0,
    doneTasks: Number(uncategorized && uncategorized.done_tasks) || 0
  };

  let tasksHasMore = false;
  if (include.indexOf('tasks') !== -1) {
    // Отличаем «фильтр не задан» от «задачи без папки»: null/'null'/'' —
    // это явный запрос задач без категории, а не отсутствие фильтра.
    let categoryApplied = false;
    let categoryFilter = null;
    if (opts.categoryId !== undefined && opts.categoryId !== '') {
      categoryApplied = true;
      categoryFilter = resolveCategoryId(userId, project.id, opts.categoryId);
    } else if (typeof opts.category === 'string' && opts.category.trim()) {
      categoryApplied = true;
      categoryFilter = resolveCategoryId(userId, project.id, opts.category.trim());
    }

    const where = ['t.project_id = ?'];
    const params = [project.id];
    if (!includeDone) where.push('t.done = 0');
    if (categoryApplied) {
      if (categoryFilter === null) {
        where.push('t.category_id IS NULL');
      } else {
        where.push('t.category_id = ?');
        params.push(categoryFilter);
      }
    }
    const whereSql = where.join(' AND ');

    const totalStmt = db.prepare('SELECT COUNT(*) AS n FROM checklist_items t WHERE ' + whereSql);
    const tasksTotal = Number(totalStmt.get.apply(totalStmt, params).n) || 0;

    const tasksStmt = db.prepare(
      'SELECT t.id, t.project_id, t.text, t.priority, t.done, t.category_id, c.name AS category_name ' +
      'FROM checklist_items t ' +
      'LEFT JOIN checklist_categories c ON c.id = t.category_id AND c.project_id = t.project_id ' +
      'WHERE ' + whereSql + ' ' +
      'ORDER BY t.done ASC, t.position ASC LIMIT ?'
    );
    result.tasks = tasksStmt.all.apply(tasksStmt, params.concat([taskLimit])).map(function(task) {
      const preview = truncateText(task.text, 500);
      return {
        id: task.id,
        projectId: task.project_id,
        projectName: project.name,
        text: preview.text,
        textTruncated: preview.truncated,
        textLength: preview.length,
        priority: task.priority,
        done: !!task.done,
        categoryId: task.category_id === null || task.category_id === undefined ? null : Number(task.category_id),
        categoryName: task.category_name || null
      };
    });
    tasksHasMore = taskLimit < tasksTotal;
  }

  let notesHasMore = false;
  if (include.indexOf('notes') !== -1) {
    const notesStmt = db.prepare(
      'SELECT id, project_id, title, text, language, pinned, tags, created_at, updated_at ' +
      'FROM notes WHERE project_id = ? ORDER BY pinned DESC, created_at DESC LIMIT ?'
    );
    result.notes = notesStmt.all(project.id, noteLimit).map(function(note) {
      return noteView({ ...note, project_name: project.name }, textPreview);
    });
    notesHasMore = noteLimit < (Number(counts.notes) || 0);
  }

  if (include.indexOf('scripts') !== -1) {
    result.scripts = listScripts(userId, project.id).map(function(script) {
      return {
        id: script.id,
        name: script.name,
        command: script.command,
        workdir: script.workdir,
        shell: script.shell,
        favorite: script.favorite,
        running: script.running,
        runId: script.runId
      };
    });
  }

  result.hasMore = {
    tasks: include.indexOf('tasks') !== -1 && tasksHasMore,
    notes: include.indexOf('notes') !== -1 && notesHasMore,
    scripts: false
  };

  return result;
}

function listTasksPage(userId, options) {
  const opts = options || {};
  const includeDone = toBool(opts.includeDone);
  const limit = clampInt(opts.limit, 50, 1, 100);
  const offset = clampInt(opts.offset, 0, 0, 1000000);
  const project = opts.projectId ? resolveProjectRef(userId, opts.projectId) : null;

  const where = ['p.user_id = ?', 'p.deleted_at IS NULL'];
  const params = [userId];

  if (project) {
    where.push('t.project_id = ?');
    params.push(project.id);
  }
  if (typeof opts.done === 'boolean') {
    where.push('t.done = ?');
    params.push(opts.done ? 1 : 0);
  } else if (!includeDone) {
    where.push('t.done = 0');
  }
  if (opts.priority && PRIORITIES.indexOf(opts.priority) !== -1) {
    where.push('t.priority = ?');
    params.push(opts.priority);
  }
  if (opts.categoryId !== undefined && opts.categoryId !== '') {
    const categoryId = resolveCategoryId(userId, project ? project.id : null, opts.categoryId);
    if (categoryId === null) {
      where.push('t.category_id IS NULL');
    } else {
      where.push('t.category_id = ?');
      params.push(categoryId);
    }
  } else if (typeof opts.category === 'string' && opts.category.trim()) {
    const categoryId = resolveCategoryId(userId, project ? project.id : null, opts.category.trim());
    if (categoryId === null) {
      where.push('t.category_id IS NULL');
    } else {
      where.push('t.category_id = ?');
      params.push(categoryId);
    }
  }
  if (typeof opts.query === 'string' && opts.query.trim()) {
    where.push('contains_ci(t.text, ?) = 1');
    params.push(opts.query.trim());
  }

  const whereSql = 'WHERE ' + where.join(' AND ');
  const base = 'FROM checklist_items t JOIN projects p ON p.id = t.project_id ' +
    'LEFT JOIN checklist_categories c ON c.id = t.category_id AND c.project_id = t.project_id ';

  const countStmt = db.prepare('SELECT COUNT(*) AS n ' + base + whereSql);
  const total = Number(countStmt.get.apply(countStmt, params).n) || 0;

  const rowsStmt = db.prepare(
    'SELECT t.id, t.project_id, t.text, t.priority, t.done, t.category_id, c.name AS category_name, ' +
    'p.name AS project_name ' +
    base + whereSql + ' ' +
    'ORDER BY p.name COLLATE NOCASE ASC, t.done ASC, t.position ASC, t.id ASC LIMIT ? OFFSET ?'
  );
  const rows = rowsStmt.all.apply(rowsStmt, params.concat([limit, offset]));

  const tasks = rows.map(function(task) {
    const preview = truncateText(task.text, 500);
    return {
      id: task.id,
      projectId: task.project_id,
      projectName: task.project_name,
      text: preview.text,
      textTruncated: preview.truncated,
      textLength: preview.length,
      priority: task.priority,
      done: !!task.done,
      categoryId: task.category_id === null || task.category_id === undefined ? null : Number(task.category_id),
      categoryName: task.category_name || null
    };
  });

  return {
    total: total,
    hasMore: offset + tasks.length < total,
    limit: limit,
    offset: offset,
    tasks: tasks
  };
}

function findTask(userId, taskId) {
  const id = parseInt(taskId, 10);
  if (!Number.isInteger(id) || id <= 0) throw validation('TASK_ID_INVALID', {}, { field: 'taskId' });
  const row = db.prepare(
    'SELECT t.*, p.name AS project_name, c.name AS category_name ' +
    'FROM checklist_items t JOIN projects p ON p.id = t.project_id ' +
    'LEFT JOIN checklist_categories c ON c.id = t.category_id AND c.project_id = t.project_id ' +
    'WHERE t.id = ? AND p.user_id = ? AND p.deleted_at IS NULL'
  ).get(id, userId);
  if (!row) throw notFound('TASK_NOT_FOUND');
  return row;
}

function taskView(row) {
  const preview = truncateText(row.text, 500);
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name || '',
    text: preview.text,
    textTruncated: preview.truncated,
    textLength: preview.length,
    priority: row.priority,
    done: !!row.done,
    categoryId: row.category_id === null || row.category_id === undefined ? null : Number(row.category_id),
    categoryName: row.category_name || null
  };
}

function updateTask(userId, taskId, data) {
  const task = findTask(userId, taskId);
  const input = data || {};
  const sets = [];
  const params = [];
  let finalText = task.text;

  if (input.text !== undefined) {
    const text = normalizeText(input.text, 4000);
    if (!text) throw validation('TASK_TEXT_REQUIRED', {}, { field: 'text' });
    finalText = text;
    sets.push('text = ?');
    params.push(text);
  }
  if (input.priority !== undefined) {
    if (PRIORITIES.indexOf(input.priority) === -1) {
      throw validation('PROJECT_PRIORITY_INVALID', { priority: String(input.priority), allowed: PRIORITIES.join(', ') }, { field: 'priority' });
    }
    sets.push('priority = ?');
    params.push(input.priority);
  }
  if (input.done !== undefined) {
    sets.push('done = ?');
    params.push(toBool(input.done) ? 1 : 0);
  }
  if (input.categoryId !== undefined || input.categoryName !== undefined) {
    const categoryId = resolveCategoryId(
      userId,
      task.project_id,
      input.categoryId !== undefined ? input.categoryId : input.categoryName
    );
    sets.push('category_id = ?');
    params.push(categoryId);
  }
  if (!sets.length) {
    throw validation('TASK_NO_CHANGES');
  }

  const stmt = db.prepare('UPDATE checklist_items SET ' + sets.join(', ') + ' WHERE id = ?');
  stmt.run.apply(stmt, params.concat([task.id]));

  logActivity(userId, task.project_id, 'checklist_toggle', backend.t('events-projects:activity.checklistToggle', { text: finalText.slice(0, 120) }));
  return { task: taskView(findTask(userId, task.id)) };
}

function completeTask(userId, taskId, done) {
  const target = done === undefined || done === null ? true : toBool(done);
  return updateTask(userId, taskId, { done: target });
}

function deleteTask(userId, taskId) {
  const task = findTask(userId, taskId);
  const snapshot = taskView(task);

  db.transaction(function() {
    db.prepare('DELETE FROM checklist_items WHERE id = ?').run(task.id);
    refs.removeEntityRefs(task.project_id, 'checklist', task.id);
  })();

  logActivity(userId, task.project_id, 'checklist_delete', backend.t('events-projects:activity.checklistDelete', { text: task.text.slice(0, 120) }));
  return { deleted: true, task: snapshot };
}

function searchAll(userId, query, options) {
  const opts = options || {};
  const q = String(query === null || query === undefined ? '' : query).trim();
  if (!q) return [];

  const max = clampInt(opts.limit, 20, 1, 50);
  const allTypes = ['project', 'note', 'task'];
  let types = Array.isArray(opts.types)
    ? opts.types.map(String).filter(function(type) { return allTypes.indexOf(type) !== -1; })
    : allTypes.slice();
  types = Array.from(new Set(types));
  if (!types.length) return [];

  const project = opts.projectId ? resolveProjectRef(userId, opts.projectId) : null;
  const groups = { project: [], note: [], task: [] };

  if (types.indexOf('project') !== -1) {
    const params = [userId, q, q];
    let sql = 'SELECT id, name, description, status, priority FROM projects ' +
      'WHERE user_id = ? AND deleted_at IS NULL ' +
      'AND (contains_ci(name, ?) = 1 OR contains_ci(description, ?) = 1)';
    if (project) {
      sql += ' AND id = ?';
      params.push(project.id);
    }
    sql += ' ORDER BY pinned DESC, created_at DESC LIMIT ?';
    params.push(max);

    const stmt = db.prepare(sql);
    groups.project = stmt.all.apply(stmt, params).map(function(row) {
      const snippet = matchSnippet(row.description || '', q, 240);
      return {
        type: 'project',
        id: row.id,
        projectId: row.id,
        projectName: row.name,
        title: row.name,
        snippet: snippet.text,
        snippetTruncated: snippet.truncated,
        status: row.status,
        priority: row.priority
      };
    });
  }

  if (types.indexOf('note') !== -1) {
    const params = [userId, q, q];
    let sql = 'SELECT n.id, n.project_id, n.title, n.text, COALESCE(n.updated_at, n.created_at) AS touched_at, ' +
      'p.name AS project_name ' +
      'FROM notes n JOIN projects p ON p.id = n.project_id ' +
      'WHERE p.user_id = ? AND p.deleted_at IS NULL ' +
      'AND (contains_ci(n.title, ?) = 1 OR contains_ci(n.text, ?) = 1)';
    if (project) {
      sql += ' AND n.project_id = ?';
      params.push(project.id);
    }
    sql += ' ORDER BY touched_at DESC LIMIT ?';
    params.push(max);

    const stmt = db.prepare(sql);
    groups.note = stmt.all.apply(stmt, params).map(function(row) {
      const snippet = matchSnippet(row.text || '', q, 240);
      return {
        type: 'note',
        id: row.id,
        projectId: row.project_id,
        projectName: row.project_name,
        title: row.title || backend.t('builtins:note.untitled'),
        snippet: snippet.text,
        snippetTruncated: snippet.truncated,
        updatedAt: row.touched_at || null
      };
    });
  }

  if (types.indexOf('task') !== -1) {
    const params = [userId, q];
    let sql = 'SELECT t.id, t.project_id, t.text, t.priority, t.done, c.name AS category_name, ' +
      'p.name AS project_name ' +
      'FROM checklist_items t JOIN projects p ON p.id = t.project_id ' +
      'LEFT JOIN checklist_categories c ON c.id = t.category_id AND c.project_id = t.project_id ' +
      'WHERE p.user_id = ? AND p.deleted_at IS NULL AND contains_ci(t.text, ?) = 1';
    if (project) {
      sql += ' AND t.project_id = ?';
      params.push(project.id);
    }
    sql += ' ORDER BY t.done ASC, t.position ASC LIMIT ?';
    params.push(max);

    const stmt = db.prepare(sql);
    groups.task = stmt.all.apply(stmt, params).map(function(row) {
      const title = truncateText(row.text, 120);
      const snippet = matchSnippet(row.text, q, 200);
      return {
        type: 'task',
        id: row.id,
        projectId: row.project_id,
        projectName: row.project_name,
        title: title.text,
        titleTruncated: title.truncated,
        snippet: snippet.text,
        snippetTruncated: snippet.truncated,
        priority: row.priority,
        done: !!row.done,
        categoryName: row.category_name || null
      };
    });
  }

  const results = [];
  while (results.length < max) {
    let added = false;
    for (const type of allTypes) {
      if (types.indexOf(type) === -1) continue;
      const next = groups[type].shift();
      if (!next) continue;
      results.push(next);
      added = true;
      if (results.length >= max) break;
    }
    if (!added) break;
  }

  return results;
}

function getContext(user) {
  const userId = user && user.id;
  if (!userId) throw backend.backendError('AUTH_REQUIRED');

  const statusRows = db.prepare(
    'SELECT status, COUNT(*) AS n FROM projects WHERE user_id = ? AND deleted_at IS NULL GROUP BY status'
  ).all(userId);
  const byStatus = { active: 0, paused: 0, done: 0, archive: 0 };
  let totalProjects = 0;
  statusRows.forEach(function(row) {
    const count = Number(row.n) || 0;
    totalProjects += count;
    if (byStatus[row.status] !== undefined) byStatus[row.status] = count;
  });

  const overdue = Number(db.prepare(
    "SELECT COUNT(*) AS n FROM projects " +
    "WHERE user_id = ? AND deleted_at IS NULL AND deadline IS NOT NULL AND deadline <> '' " +
    "AND status NOT IN ('done', 'archive') AND date(deadline) < date('now')"
  ).get(userId).n) || 0;

  const taskRows = db.prepare(
    'SELECT t.priority, t.done, COUNT(*) AS n FROM checklist_items t ' +
    'JOIN projects p ON p.id = t.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL GROUP BY t.priority, t.done'
  ).all(userId);
  const openByPriority = { p0: 0, p1: 0, p2: 0, p3: 0, p4: 0 };
  let openTasks = 0;
  let doneTasks = 0;
  taskRows.forEach(function(row) {
    const count = Number(row.n) || 0;
    if (row.done) {
      doneTasks += count;
      return;
    }
    openTasks += count;
    if (openByPriority[row.priority] !== undefined) openByPriority[row.priority] += count;
  });

  const notes = Number(db.prepare(
    'SELECT COUNT(*) AS n FROM notes n JOIN projects p ON p.id = n.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL'
  ).get(userId).n) || 0;

  const scripts = Number(db.prepare(
    'SELECT COUNT(*) AS n FROM project_scripts s JOIN projects p ON p.id = s.project_id ' +
    'WHERE p.user_id = ? AND p.deleted_at IS NULL'
  ).get(userId).n) || 0;

  const projectIds = new Set(db.prepare(
    'SELECT id FROM projects WHERE user_id = ? AND deleted_at IS NULL'
  ).all(userId).map(function(row) { return String(row.id); }));
  const runningScripts = runner.getAllActive().filter(function(run) {
    return projectIds.has(String(run.projectId));
  }).length;

  return {
    user: {
      id: userId,
      username: user.username || ''
    },
    projects: {
      total: totalProjects,
      byStatus: byStatus,
      overdue: overdue
    },
    tasks: {
      open: openTasks,
      done: doneTasks,
      openByPriority: openByPriority
    },
    notes: notes,
    scripts: {
      total: scripts,
      running: runningScripts
    },
    recentActivity: listActivity(userId, 10)
  };
}

module.exports = {
  listProjects,
  getProject,
  resolveProject,
  createNote,
  createTask,
  listTasks,
  search,
  listScripts,
  runScript,
  stopScript,
  listPorts,
  listActivity,
  projectSummary,
  findProjects,
  resolveProjectRef,
  listProjectsPage,
  getProjectView,
  listTasksPage,
  listCategories,
  updateTask,
  completeTask,
  deleteTask,
  searchAll,
  getContext,
  createProject,
  updateProject,
  updateNote,
  createCategory,
  updateCategory,
  deleteCategory
};
