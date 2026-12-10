const { createRouter } = require('../router');
const content = require('../lib/content');

const router = createRouter();

function requireUser(req, res, next) {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Требуется авторизация. Войдите в NeX Hub.' });
  }
  next();
}

router.use(requireUser);

function fail(res, err) {
  const code = err && err.code;
  if (code === 'NOT_FOUND') return res.status(404).json({ error: err.message });
  if (code === 'VALIDATION') return res.status(400).json({ error: err.message });
  if (code === 'AUTH') return res.status(401).json({ error: err.message });
  if (code === 'ALREADY_RUNNING') return res.status(409).json({ error: err.message, runId: err.runId || null });
  if (code === 'FOLDER_MISSING' || code === 'INVALID_WORKDIR' || code === 'INVALID_COMMAND' ||
      code === 'SHELL_MISSING' || code === 'SPAWN_FAILED' || code === 'STOP_TIMEOUT') {
    return res.status(400).json({ error: err.message });
  }
  console.error('local api error:', err);
  return res.status(500).json({ error: 'Ошибка сервера' });
}

router.get('/', function(req, res) {
  res.json({
    name: 'NeX Hub API',
    version: 1,
    endpoints: {
      me: '/v1/me',
      projects: '/v1/projects',
      project: '/v1/projects/:id',
      search: '/v1/search?q=',
      notes: '/v1/notes?projectId=',
      tasks: '/v1/tasks?projectId=',
      scripts: '/v1/scripts?projectId=',
      ports: '/v1/scripts/ports?projectId=',
      activity: '/v1/activity'
    },
    mcp: '/mcp'
  });
});

router.get('/me', function(req, res) {
  res.json({ user: req.user });
});

router.get('/projects', function(req, res) {
  try {
    res.json({ projects: content.listProjects(req.user.id) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/projects/:id', function(req, res) {
  try {
    res.json(content.getProject(req.user.id, req.params.id));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/search', function(req, res) {
  try {
    res.json({ results: content.search(req.user.id, req.query.q, req.query.limit) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/notes', function(req, res) {
  try {
    const projectId = req.query.projectId;
    if (!projectId) return res.status(400).json({ error: 'Укажите projectId' });
    const data = content.getProject(req.user.id, projectId);
    res.json({ notes: data.notes });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/notes', function(req, res) {
  try {
    const body = req.body || {};
    const result = content.createNote(req.user.id, body.projectId, body);
    res.status(201).json(result);
  } catch (err) {
    fail(res, err);
  }
});

router.get('/tasks', function(req, res) {
  try {
    const data = content.listTasks(req.user.id, req.query.projectId, {
      includeDone: req.query.includeDone !== '0',
      limit: req.query.limit
    });
    res.json({ tasks: data });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/tasks', function(req, res) {
  try {
    const body = req.body || {};
    const result = content.createTask(req.user.id, body.projectId, body);
    res.status(201).json(result);
  } catch (err) {
    fail(res, err);
  }
});

router.get('/scripts', function(req, res) {
  try {
    res.json({ scripts: content.listScripts(req.user.id, req.query.projectId) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/scripts/ports', async function(req, res) {
  try {
    res.json({ ports: await content.listPorts(req.user.id, req.query.projectId) });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/scripts/:projectId/:scriptId/run', function(req, res) {
  try {
    res.json(content.runScript(req.user.id, req.params.projectId, req.params.scriptId));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/scripts/:projectId/:scriptId/stop', function(req, res) {
  try {
    res.json(content.stopScript(req.user.id, req.params.projectId, req.params.scriptId));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/activity', function(req, res) {
  try {
    res.json({ activity: content.listActivity(req.user.id, req.query.limit) });
  } catch (err) {
    fail(res, err);
  }
});

module.exports = router;
