const { createRouter } = require('../router');
const controller = require('../controllers/folderController');
const backend = require('../lib/backend-i18n');

const router = createRouter();

function authMiddleware(req, res, next) {
  if (!req.user || !req.user.id) {
    return backend.sendErrorCode(res, 'AUTH_REQUIRED');
  }
  next();
}

router.use(authMiddleware);

router.get('/', controller.list);
router.post('/', controller.create);
router.put('/:id', controller.update);
router.delete('/:id', controller.remove);

router.post('/:id/projects', controller.addProjects);
router.put('/:id/projects', controller.setProjects);
router.put('/:id/projects/:projectId', controller.updateProjectFlags);
router.delete('/:id/projects/:projectId', controller.removeProject);

module.exports = router;
