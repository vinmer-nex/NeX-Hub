const { createRouter } = require('../router');
const apiServer = require('../api-server');
const tray = require('../tray');

const router = createRouter();

function requireUser(req, res, next) {
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'Требуется авторизация' });
  }
  next();
}

router.use(requireUser);

function handle(fn) {
  return async function(req, res) {
    try {
      await fn(req, res);
    } catch (e) {
      if (e && e.code === 'VALIDATION') return res.status(400).json({ error: e.message });
      if (e && e.code === 'AUTH') return res.status(401).json({ error: e.message });
      console.error('api settings error:', e);
      res.status(500).json({ error: 'Ошибка сервера' });
    }
  };
}

router.get('/settings', handle(async function(req, res) {
  res.json({ api: apiServer.getState() });
}));

router.put('/settings', handle(async function(req, res) {
  const state = await apiServer.applySettings(req.body || {});
  res.json({ api: state });
}));

router.post('/settings/token', handle(async function(req, res) {
  const token = apiServer.regenerateToken();
  res.json({ api: apiServer.getState(), token: token });
}));

router.get('/desktop', handle(async function(req, res) {
  res.json(tray.getState());
}));

router.put('/desktop', handle(async function(req, res) {
  res.json(tray.applySettings(req.body || {}));
}));

module.exports = router;
