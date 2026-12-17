const db = require('../db');
const backend = require('../lib/backend-i18n');
const { sendErrorCode } = backend;

function newFolderId() {
  return 'fold_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
}

function normalizeColor(raw, fallback) {
  const color = String(raw || '');
  return /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : (fallback || '#0071e3');
}

function getOwnedFolder(id, userId) {
  return db.prepare('SELECT * FROM folders WHERE id = ? AND user_id = ?').get(id, userId);
}

function listProjectRows(folderId, userId) {
  return db.prepare(`
    SELECT fp.project_id, fp.pinned, fp.favorite
    FROM folder_projects fp
    JOIN projects p ON p.id = fp.project_id
    WHERE fp.folder_id = ? AND p.user_id = ? AND p.deleted_at IS NULL
    ORDER BY fp.position ASC, fp.created_at ASC
  `).all(folderId, userId);
}

function folderPayload(folder, userId) {
  const rows = listProjectRows(folder.id, userId);
  const pinnedIds = [];
  const favoriteIds = [];

  rows.forEach(function(row) {
    if (row.pinned) pinnedIds.push(row.project_id);
    if (row.favorite) favoriteIds.push(row.project_id);
  });

  return {
    ...folder,
    projectIds: rows.map(row => row.project_id),
    // Закрепление и избранное внутри папки не зависят от таких же
    // отметок проекта в общем списке.
    pinnedIds,
    favoriteIds
  };
}

function getValidProjectIds(rawIds, userId) {
  const seen = new Set();
  const result = [];
  if (!Array.isArray(rawIds)) return result;

  const exists = db.prepare(
    'SELECT id FROM projects WHERE id = ? AND user_id = ? AND deleted_at IS NULL'
  );

  rawIds.forEach(raw => {
    const id = String(raw == null ? '' : raw);
    if (!id || seen.has(id)) return;
    if (!exists.get(id, userId)) return;
    seen.add(id);
    result.push(id);
  });

  return result;
}

function list(req, res) {
  try {
    const userId = req.user.id;
    const folders = db.prepare(
      'SELECT * FROM folders WHERE user_id = ? ORDER BY position ASC, created_at ASC'
    ).all(userId);

    res.json({ folders: folders.map(folder => folderPayload(folder, userId)) });
  } catch (err) {
    console.error('folders.list error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function create(req, res) {
  try {
    const userId = req.user.id;
    const name = String((req.body && req.body.name) || '').trim();
    if (!name) return sendErrorCode(res, 'FOLDER_NAME_REQUIRED', {}, { field: 'name' });
    if (name.length > 80) return sendErrorCode(res, 'FOLDER_NAME_TOO_LONG', {}, { field: 'name' });

    const color = normalizeColor(req.body && req.body.color, '#0071e3');
    const posRow = db.prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next FROM folders WHERE user_id = ?'
    ).get(userId);
    const id = newFolderId();

    db.prepare(
      'INSERT INTO folders (id, user_id, name, color, position) VALUES (?, ?, ?, ?, ?)'
    ).run(id, userId, name, color, posRow.next);

    const folder = getOwnedFolder(id, userId);
    res.status(201).json({ folder: folderPayload(folder, userId) });
  } catch (err) {
    console.error('folders.create error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function update(req, res) {
  try {
    const userId = req.user.id;
    const folder = getOwnedFolder(req.params.id, userId);
    if (!folder) return sendErrorCode(res, 'FOLDER_ENTITY_NOT_FOUND');

    const body = req.body || {};
    const name = body.name !== undefined ? String(body.name).trim() : folder.name;
    if (!name) return sendErrorCode(res, 'FOLDER_NAME_REQUIRED', {}, { field: 'name' });
    if (name.length > 80) return sendErrorCode(res, 'FOLDER_NAME_TOO_LONG', {}, { field: 'name' });
    const color = body.color !== undefined ? normalizeColor(body.color, folder.color) : folder.color;

    db.prepare('UPDATE folders SET name = ?, color = ? WHERE id = ?').run(name, color, folder.id);

    const updated = getOwnedFolder(folder.id, userId);
    res.json({ folder: folderPayload(updated, userId) });
  } catch (err) {
    console.error('folders.update error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function remove(req, res) {
  try {
    const userId = req.user.id;
    const folder = getOwnedFolder(req.params.id, userId);
    if (!folder) return sendErrorCode(res, 'FOLDER_ENTITY_NOT_FOUND');

    db.prepare('DELETE FROM folders WHERE id = ? AND user_id = ?').run(folder.id, userId);
    res.json({ message: backend.t('errors-projects:folder.deleted'), code: 'FOLDER_DELETED' });
  } catch (err) {
    console.error('folders.remove error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function addProjects(req, res) {
  try {
    const userId = req.user.id;
    const folder = getOwnedFolder(req.params.id, userId);
    if (!folder) return sendErrorCode(res, 'FOLDER_ENTITY_NOT_FOUND');

    const ids = getValidProjectIds(req.body && req.body.projectIds, userId);
    if (!ids.length) return res.json({ folder: folderPayload(folder, userId) });

    const posRow = db.prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next FROM folder_projects WHERE folder_id = ?'
    ).get(folder.id);
    let pos = posRow.next;

    const insert = db.prepare(`
      INSERT OR IGNORE INTO folder_projects (folder_id, project_id, position)
      VALUES (?, ?, ?)
    `);

    db.transaction(() => {
      ids.forEach(projectId => {
        const result = insert.run(folder.id, projectId, pos);
        if (result.changes) pos += 1;
      });
    })();

    res.json({ folder: folderPayload(folder, userId) });
  } catch (err) {
    console.error('folders.addProjects error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function setProjects(req, res) {
  try {
    const userId = req.user.id;
    const folder = getOwnedFolder(req.params.id, userId);
    if (!folder) return sendErrorCode(res, 'FOLDER_ENTITY_NOT_FOUND');

    const ids = getValidProjectIds(req.body && req.body.projectIds, userId);
    const previous = db.prepare(
      'SELECT project_id, pinned, favorite FROM folder_projects WHERE folder_id = ?'
    ).all(folder.id);
    const flags = new Map(previous.map(row => [row.project_id, row]));
    const insert = db.prepare(`
      INSERT OR IGNORE INTO folder_projects (folder_id, project_id, position, pinned, favorite)
      VALUES (?, ?, ?, ?, ?)
    `);

    db.transaction(() => {
      db.prepare('DELETE FROM folder_projects WHERE folder_id = ?').run(folder.id);
      ids.forEach((projectId, index) => {
        const saved = flags.get(projectId);
        insert.run(folder.id, projectId, index, saved ? saved.pinned : 0, saved ? saved.favorite : 0);
      });
    })();

    res.json({ folder: folderPayload(folder, userId) });
  } catch (err) {
    console.error('folders.setProjects error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function removeProject(req, res) {
  try {
    const userId = req.user.id;
    const folder = getOwnedFolder(req.params.id, userId);
    if (!folder) return sendErrorCode(res, 'FOLDER_ENTITY_NOT_FOUND');

    db.prepare(
      'DELETE FROM folder_projects WHERE folder_id = ? AND project_id = ?'
    ).run(folder.id, req.params.projectId);

    res.json({ folder: folderPayload(folder, userId) });
  } catch (err) {
    console.error('folders.removeProject error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

function updateProjectFlags(req, res) {
  try {
    const userId = req.user.id;
    const folder = getOwnedFolder(req.params.id, userId);
    if (!folder) return sendErrorCode(res, 'FOLDER_ENTITY_NOT_FOUND');

    const projectId = String(req.params.projectId || '');
    const exists = db.prepare(
      'SELECT 1 FROM folder_projects WHERE folder_id = ? AND project_id = ?'
    ).get(folder.id, projectId);
    if (!exists) return sendErrorCode(res, 'FOLDER_PROJECT_NOT_FOUND');

    const body = req.body || {};
    const fields = [];
    const values = [];

    if (body.pinned !== undefined) {
      fields.push('pinned = ?');
      values.push(body.pinned ? 1 : 0);
    }
    if (body.favorite !== undefined) {
      fields.push('favorite = ?');
      values.push(body.favorite ? 1 : 0);
    }

    if (fields.length) {
      values.push(folder.id, projectId);
      db.prepare(
        'UPDATE folder_projects SET ' + fields.join(', ') + ' WHERE folder_id = ? AND project_id = ?'
      ).run(...values);
    }

    res.json({ folder: folderPayload(folder, userId) });
  } catch (err) {
    console.error('folders.updateProjectFlags error:', err);
    sendErrorCode(res, 'SERVER_ERROR');
  }
}

module.exports = {
  list,
  create,
  update,
  remove,
  addProjects,
  setProjects,
  removeProject,
  updateProjectFlags
};
