const authRoutes = require('./routes/auth');
const projectRoutes = require('./routes/projects');
const folderRoutes = require('./routes/folders');
const apiRoutes = require('./routes/api');

// Общий список роутов для IPC (окно приложения) и локального HTTP API.
module.exports = [
  { prefix: '/auth', router: authRoutes },
  { prefix: '/projects', router: projectRoutes },
  { prefix: '/folders', router: folderRoutes },
  { prefix: '/api', router: apiRoutes }
];
