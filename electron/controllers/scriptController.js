const path = require('path');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const runner = require('../scripts/runner');
const discover = require('../scripts/discover');
const shells = require('../lib/shells');
const session = require('../session');
const backend = require('../lib/backend-i18n');

const MAX_NAME = 80;
const MAX_COMMAND = 4000;
const MAX_ENV_KEYS = 50;
const MAX_ENV_VALUE = 2000;
const MAX_IMPORT = 500;

function logActivity(userId, projectId, type, detail) {
  db.prepare(
    'INSERT INTO activity_log (user_id, project_id, type, detail) VALUES (?, ?, ?, ?)'
  ).run(userId, projectId, type, detail);
}

function getOwnedProject(req) {
  return db.prepare('SELECT id, name, folder_path FROM projects WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
}

function getOwnedScript(req) {
  return db.prepare(
    'SELECT s.* FROM project_scripts s ' +
    'JOIN projects p ON p.id = s.project_id ' +
    'WHERE s.id = ? AND s.project_id = ? AND p.user_id = ?'
  ).get(req.params.scriptId, req.params.id, req.user.id);
}

function parseEnv(raw) {
  if (!raw) return {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function serializeScript(row) {
  return {
    ...row,
    env: parseEnv(row.env),
    confirm: !!row.confirm,
    auto_start: !!row.auto_start,
    favorite: !!row.favorite,
    running: runner.isRunning(row.project_id, row.id),
    runId: runner.getRunId(row.project_id, row.id)
  };
}

function sanitizeName(value) {
  return String(value == null ? '' : value).trim().slice(0, MAX_NAME);
}

function sanitizeCommand(value) {
  return String(value == null ? '' : value).trim().slice(0, MAX_COMMAND);
}

function sanitizeWorkdir(value) {
  const raw = String(value == null ? '' : value).trim().replace(/\\/g, '/');
  if (!raw || raw === '.') return '';
  if (path.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    throw backend.backendError('SCRIPT_WORKDIR_NOT_RELATIVE', {}, { field: 'workdir' });
  }
  const parts = raw.split('/').filter(function(part) { return part && part !== '.'; });
  if (parts.indexOf('..') !== -1) {
    throw backend.backendError('SCRIPT_WORKDIR_OUTSIDE', {}, { field: 'workdir' });
  }
  return parts.join('/');
}

function sanitizeShell(value) {
  const shell = String(value == null ? '' : value).trim();
  if (!shell) return '';
  if (!shells.isKnownShellId(shell)) {
    throw backend.backendError('SCRIPT_SHELL_UNKNOWN', {}, { field: 'shell' });
  }
  return shell;
}

function sanitizeEnv(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const out = {};
  const keys = Object.keys(source).slice(0, MAX_ENV_KEYS);
  for (const key of keys) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw backend.backendError('SCRIPT_ENV_KEY_INVALID', { key: key }, { field: 'env' });
    }
    const raw = source[key];
    if (raw === null || raw === undefined) continue;
    out[key] = String(raw).slice(0, MAX_ENV_VALUE);
  }
  return out;
}

function boolValue(value, fallback) {
  if (value === undefined) return fallback;
  return value ? 1 : 0;
}

function sendError(res, err) {
  return backend.sendCaughtError(res, err, { logLabel: 'script error:' });
}

function list(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const rows = db.prepare(
      'SELECT * FROM project_scripts WHERE project_id = ? ORDER BY position ASC, created_at ASC'
    ).all(project.id).map(serializeScript);

    res.json({ scripts: rows });
  } catch (err) {
    sendError(res, err);
  }
}

function getExistingCommandKeys(projectId) {
  const rows = db.prepare('SELECT command, workdir FROM project_scripts WHERE project_id = ?').all(projectId);
  const keys = new Set();
  rows.forEach(function(row) {
    keys.add(discover.normalizeKey(row.command, row.workdir));
  });
  return keys;
}

function discoverCommands(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    if (!project.folder_path) {
      return backend.sendErrorCode(res, 'SCRIPT_FOLDER_NOT_SELECTED');
    }

    const result = discover.scanFolder(project.folder_path);
    const existing = getExistingCommandKeys(project.id);
    const commands = result.commands.map(function(item) {
      return {
        ...item,
        duplicate: existing.has(discover.normalizeKey(item.command, item.workdir))
      };
    });

    res.json({
      folder: result.folder,
      commands: commands,
      scanned: result.scanned
    });
  } catch (err) {
    sendError(res, err);
  }
}

function importMany(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const input = req.body && Array.isArray(req.body.scripts) ? req.body.scripts : null;
    if (!input) {
      throw backend.backendError('SCRIPT_LIST_REQUIRED', {}, { field: 'scripts' });
    }
    if (!input.length) {
      throw backend.backendError('SCRIPT_SELECT_AT_LEAST_ONE', {}, { field: 'scripts' });
    }
    if (input.length > MAX_IMPORT) {
      throw backend.backendError('SCRIPT_IMPORT_LIMIT', { max: MAX_IMPORT }, { field: 'scripts' });
    }

    const existing = getExistingCommandKeys(project.id);
    let position = db.prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM project_scripts WHERE project_id = ?'
    ).get(project.id).pos;

    const insert = db.prepare(`
      INSERT INTO project_scripts
        (id, project_id, name, command, workdir, shell, env, confirm, auto_start, favorite, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const createdIds = [];
    let skipped = 0;

    db.transaction(function() {
      for (const raw of input) {
        const item = raw && typeof raw === 'object' ? raw : {};
        const name = sanitizeName(item.name);
        const command = sanitizeCommand(item.command);
        if (!name || !command) {
          skipped += 1;
          continue;
        }

        let workdir = '';
        let shell = '';
        try {
          workdir = sanitizeWorkdir(item.workdir);
          shell = sanitizeShell(item.shell);
        } catch (e) {
          skipped += 1;
          continue;
        }

        const key = discover.normalizeKey(command, workdir);
        if (existing.has(key)) {
          skipped += 1;
          continue;
        }

        const id = uuidv4();
        insert.run(
          id, project.id, name, command, workdir, shell,
          '{}', 1, 0, 0, position
        );
        position += 1;
        existing.add(key);
        createdIds.push(id);
      }
    })();

    if (createdIds.length) {
      logActivity(req.user.id, project.id, 'script_add', backend.t('events-scripts:activity.imported', { count: createdIds.length }));
    }

    const created = createdIds.map(function(id) {
      return serializeScript(db.prepare('SELECT * FROM project_scripts WHERE id = ?').get(id));
    });

    res.status(created.length ? 201 : 200).json({
      scripts: created,
      skipped: skipped
    });
  } catch (err) {
    sendError(res, err);
  }
}

function create(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const body = req.body || {};
    const name = sanitizeName(body.name);
    const command = sanitizeCommand(body.command);
    if (!name) return backend.sendErrorCode(res, 'SCRIPT_NAME_REQUIRED', {}, { field: 'name' });
    if (!command) return backend.sendErrorCode(res, 'SCRIPT_COMMAND_REQUIRED', {}, { field: 'command' });

    const workdir = sanitizeWorkdir(body.workdir);
    const shell = sanitizeShell(body.shell);
    const env = sanitizeEnv(body.env);
    const autoStart = boolValue(body.auto_start, 0);
    const confirm = autoStart ? 0 : boolValue(body.confirm, 1);
    const favorite = boolValue(body.favorite, 0);
    const position = db.prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM project_scripts WHERE project_id = ?'
    ).get(project.id).pos;

    const id = uuidv4();
    db.prepare(`
      INSERT INTO project_scripts
        (id, project_id, name, command, workdir, shell, env, confirm, auto_start, favorite, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, project.id, name, command, workdir, shell, JSON.stringify(env),
      confirm, autoStart, favorite, position
    );

    logActivity(req.user.id, project.id, 'script_add', backend.t('events-scripts:activity.scriptAdd', { name }));

    const row = db.prepare('SELECT * FROM project_scripts WHERE id = ?').get(id);
    res.status(201).json({ script: serializeScript(row) });
  } catch (err) {
    sendError(res, err);
  }
}

function update(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const script = getOwnedScript(req);
    if (!script) return backend.sendErrorCode(res, 'SCRIPT_NOT_FOUND');

    const body = req.body || {};
    const name = body.name !== undefined ? sanitizeName(body.name) : script.name;
    const command = body.command !== undefined ? sanitizeCommand(body.command) : script.command;
    if (!name) return backend.sendErrorCode(res, 'SCRIPT_NAME_REQUIRED', {}, { field: 'name' });
    if (!command) return backend.sendErrorCode(res, 'SCRIPT_COMMAND_REQUIRED', {}, { field: 'command' });

    const workdir = body.workdir !== undefined ? sanitizeWorkdir(body.workdir) : script.workdir;
    const shell = body.shell !== undefined ? sanitizeShell(body.shell) : script.shell;
    const env = body.env !== undefined ? sanitizeEnv(body.env) : parseEnv(script.env);
    const autoStart = boolValue(body.auto_start, script.auto_start);
    const confirm = autoStart ? 0 : boolValue(body.confirm, script.confirm);
    const favorite = boolValue(body.favorite, script.favorite);

    db.prepare(`
      UPDATE project_scripts SET
        name = ?, command = ?, workdir = ?, shell = ?, env = ?,
        confirm = ?, auto_start = ?, favorite = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      name, command, workdir, shell, JSON.stringify(env),
      confirm, autoStart, favorite, script.id
    );

    logActivity(req.user.id, project.id, 'script_edit', backend.t('events-scripts:activity.scriptEdit', { name }));

    const row = db.prepare('SELECT * FROM project_scripts WHERE id = ?').get(script.id);
    res.json({ script: serializeScript(row) });
  } catch (err) {
    sendError(res, err);
  }
}

function remove(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const script = getOwnedScript(req);
    if (!script) return backend.sendErrorCode(res, 'SCRIPT_NOT_FOUND');

    runner.stopScript(project.id, script.id);
    db.prepare('DELETE FROM project_scripts WHERE id = ?').run(script.id);
    logActivity(req.user.id, project.id, 'script_delete', backend.t('events-scripts:activity.scriptDelete', { name: script.name }));

    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
}

function run(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const script = getOwnedScript(req);
    if (!script) return backend.sendErrorCode(res, 'SCRIPT_NOT_FOUND');

    const result = runner.start(project, script, { defaultShell: session.getDefaultShellId() });
    logActivity(req.user.id, project.id, 'script_run', backend.t('events-scripts:activity.scriptRun', { name: script.name }));

    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
}

// Команда из встроенного терминала в консоли скриптов.
function runConsole(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    if (!project.folder_path) {
      return backend.sendErrorCode(res, 'SCRIPT_FOLDER_NOT_SELECTED');
    }

    const body = req.body || {};
    const command = sanitizeCommand(body.command);
    if (!command) return backend.sendErrorCode(res, 'SCRIPT_COMMAND_REQUIRED', {}, { field: 'command' });

    const workdir = sanitizeWorkdir(body.workdir);
    const shell = sanitizeShell(body.shell);
    const scriptId = body.scriptId ? String(body.scriptId) : null;

    const result = runner.sendConsoleCommand(project, {
      command: command,
      workdir: workdir,
      shell: shell,
      scriptId: scriptId,
      defaultShell: session.getDefaultShellId()
    });

    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
}

function resetConsole(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const body = req.body || {};
    const scriptId = body.scriptId ? String(body.scriptId) : null;
    const stopped = runner.stopTerminal(project.id, scriptId);

    res.json({ ok: true, stopped: stopped });
  } catch (err) {
    sendError(res, err);
  }
}

function reorder(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const order = req.body && Array.isArray(req.body.order) ? req.body.order.map(String) : null;
    if (!order) {
      throw backend.backendError('SCRIPT_ORDER_REQUIRED', {}, { field: 'order' });
    }

    const existing = db.prepare('SELECT id FROM project_scripts WHERE project_id = ?')
      .all(project.id)
      .map(function(row) { return String(row.id); });
    const existingSet = new Set(existing);
    const seen = new Set();

    if (order.length !== existing.length) {
      throw backend.backendError('SCRIPT_ORDER_INCOMPLETE', {}, { field: 'order' });
    }

    for (const id of order) {
      if (seen.has(id) || !existingSet.has(id)) {
        throw backend.backendError('SCRIPT_ORDER_INVALID', {}, { field: 'order' });
      }
      seen.add(id);
    }

    const update = db.prepare(
      'UPDATE project_scripts SET position = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?'
    );
    db.transaction(function() {
      order.forEach(function(id, index) {
        update.run(index, id, project.id);
      });
    })();

    logActivity(req.user.id, project.id, 'script_edit', backend.t('events-scripts:activity.reorder'));

    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
}

async function restart(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const script = getOwnedScript(req);
    if (!script) return backend.sendErrorCode(res, 'SCRIPT_NOT_FOUND');

    const result = await runner.restart(project, script, { defaultShell: session.getDefaultShellId() });
    logActivity(req.user.id, project.id, 'script_run', backend.t('events-scripts:activity.restart', { name: script.name }));

    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
}

function stop(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const script = getOwnedScript(req);
    if (!script) return backend.sendErrorCode(res, 'SCRIPT_NOT_FOUND');

    const stopped = runner.stopScript(project.id, script.id);
    if (stopped) {
      logActivity(req.user.id, project.id, 'script_stop', backend.t('events-scripts:activity.scriptStop', { name: script.name }));
    }

    res.json({ ok: true, stopped: stopped });
  } catch (err) {
    sendError(res, err);
  }
}

function stopAll(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const count = runner.stopProject(project.id);
    if (count) {
      logActivity(req.user.id, project.id, 'script_stop', backend.t('events-scripts:activity.stopAll', { count }));
    }

    res.json({ ok: true, stopped: count });
  } catch (err) {
    sendError(res, err);
  }
}

function status(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    res.json({ runs: runner.getActive(project.id) });
  } catch (err) {
    sendError(res, err);
  }
}

async function ports(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const list = await runner.getPorts(project.id);
    res.json({ ports: list });
  } catch (err) {
    console.error('ports detection error:', err);
    res.json({ ports: [] });
  }
}

function active(req, res) {
  try {
    const projects = db.prepare('SELECT id, name FROM projects WHERE user_id = ?').all(req.user.id);
    const byId = new Map(projects.map(function(project) {
      return [String(project.id), project];
    }));

    const runs = runner.getAllActive()
      .filter(function(run) { return byId.has(String(run.projectId)); })
      .map(function(run) {
        const project = byId.get(String(run.projectId));
        return { ...run, projectName: project ? project.name : '' };
      })
      .sort(function(a, b) { return (a.startedAt || 0) - (b.startedAt || 0); });

    res.json({ runs: runs, maxRuns: runner.getMaxRuns() });
  } catch (err) {
    sendError(res, err);
  }
}

function autostart(req, res) {
  try {
    const project = getOwnedProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');

    const scripts = db.prepare(
      'SELECT * FROM project_scripts WHERE project_id = ? AND auto_start = 1 ORDER BY position ASC, created_at ASC'
    ).all(project.id);

    const started = [];
    const errors = [];

    for (const script of scripts) {
      if (runner.isRunning(project.id, script.id)) continue;
      try {
        const result = runner.start(project, script, { defaultShell: session.getDefaultShellId() });
        started.push({ scriptId: script.id, name: script.name, runId: result.runId });
        logActivity(req.user.id, project.id, 'script_autostart', backend.t('events-scripts:activity.autostart', { name: script.name }));
      } catch (e) {
        errors.push({ scriptId: script.id, name: script.name, code: (e && e.code) || 'SERVER_ERROR', error: e.message || String(e) });
      }
    }

    res.json({ started: started, errors: errors });
  } catch (err) {
    sendError(res, err);
  }
}

module.exports = {
  list,
  discover: discoverCommands,
  importMany,
  create,
  update,
  remove,
  reorder,
  run,
  runConsole,
  resetConsole,
  restart,
  stop,
  stopAll,
  status,
  ports,
  active,
  autostart
};
