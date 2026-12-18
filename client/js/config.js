const CONFIG = {
  IS_ELECTRON: !!(typeof window !== 'undefined' && window.nexhub && window.nexhub.isElectron),
  MAX_LOGO_SIZE: 150 * 1024,
  MAX_PHOTO_SIZE: 500 * 1024,
  COLORS: ['#0071e3', '#ff3b30', '#34c759', '#ff9500', '#af52de', '#ff2d55', '#5856d6', '#00c7be', '#ffcc00'],
  STATUSES: ['active', 'paused', 'done', 'archive'],
  STATUS_LABELS: { active: 'active', paused: 'paused', done: 'done', archive: 'archive' },
  PRIORITIES: ['p0', 'p1', 'p2', 'p3', 'p4'],
  PRIORITY_LABELS: { p0: 'p0', p1: 'p1', p2: 'p2', p3: 'p3', p4: 'p4' },
  DEFAULT_TEMPLATES: [
    { id: 'builtin:template.web', name: '', description: '', tags: ['web', 'fullstack'], status: 'active' },
    { id: 'builtin:template.mobile', name: '', description: '', tags: ['mobile', 'app'], status: 'active' },
    { id: 'builtin:template.design', name: '', description: '', tags: ['design'], status: 'active' },
    { id: 'builtin:template.research', name: '', description: '', tags: ['research'], status: 'paused' }
  ]
};

export default CONFIG;