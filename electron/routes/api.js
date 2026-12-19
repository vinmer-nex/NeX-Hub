const { createRouter } = require('../router');
const apiServer = require('../api-server');
const tray = require('../tray');
const backend = require('../lib/backend-i18n');
const gitController = require('../controllers/gitController');

const router = createRouter();

function requireUser(req, res, next) {
  if (!req.user || !req.user.id) {
    return backend.sendErrorCode(res, 'AUTH_REQUIRED');
  }
  next();
}

router.use(requireUser);

function handle(fn) {
  return async function(req, res) {
    try {
      await fn(req, res);
    } catch (e) {
      backend.sendCaughtError(res, e, { logLabel: 'api settings error:' });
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

router.get('/git-author', gitController.getAuthorSettings);
router.put('/git-author', gitController.saveAuthorSettings);

module.exports = router;
