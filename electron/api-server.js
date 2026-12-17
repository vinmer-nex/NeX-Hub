const http = require('http');
const crypto = require('crypto');
const { app, BrowserWindow } = require('electron');
const settings = require('./app-settings');
const session = require('./session');
const content = require('./lib/content');
const { dispatch } = require('./router');
const localRoutes = require('./routes/local');
const backend = require('./lib/backend-i18n');

const DEFAULT_PORT = 45917;
const BODY_LIMIT = 1024 * 1024;
// Версия по умолчанию и список поддерживаемых: initialize отвечает версией
// клиента, если она есть в списке, иначе — актуальной версией сервера.
const MCP_VERSION = '2025-06-18';
const SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const localMounts = [{ prefix: '/v1', router: localRoutes }];

let server = null;
let serverPort = 0;
let serverError = '';
let serverErrorCode = '';
let startedAt = 0;

// Присутствие клиентов. HTTP не даёт надёжного события «отключился»,
// поэтому храним последнюю активность и показываем «недавно обращался».
const PRESENCE_ACTIVE_MS = 60 * 1000;
const PRESENCE_VISIBLE_MS = 30 * 60 * 1000;
const PRESENCE_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
const PRESENCE_CLIENT_LIMIT = 5;
const PRESENCE_CLIENT_MAX = 20;

const presence = {
  mcpRequests: 0,
  restRequests: 0,
  lastMcpAt: 0,
  lastRestAt: 0,
  activeClientKey: '',
  clients: new Map()
};

let presenceEmitTimer = null;

function appVersion() {
  try {
    return app.getVersion();
  } catch (e) {
    try { return require('../package.json').version; } catch (err) { return '1.0.0'; }
  }
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function ensureToken() {
  let token = settings.get('api_token');
  if (!token) {
    token = generateToken();
    settings.set('api_token', token);
  }
  return token;
}

function getToken() {
  return ensureToken();
}

// Модель доступа локального REST/MCP API: один Bearer-токен даёт полный
// доступ к данным пользователя, который сейчас авторизован в приложении
// (включая сессию «запомнить меня»). Скоупов у токена нет; отзыв — кнопка
// перегенерации токена (regenerateToken) или выход из аккаунта.

function configuredPort() {
  const value = parseInt(settings.get('api_port') || '', 10);
  if (!value || value < 1024 || value > 65535) return DEFAULT_PORT;
  return value;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (!left.length || left.length !== right.length) return false;
  try {
    return crypto.timingSafeEqual(left, right);
  } catch (e) {
    return false;
  }
}

function isEnabled() {
  return settings.getBool('api_enabled', false);
}

function sanitizeClientPart(value, fallback) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  return (text || fallback).slice(0, 80);
}

function prunePresenceClients(now) {
  for (const entry of Array.from(presence.clients.entries())) {
    const key = entry[0];
    const client = entry[1];
    if (now - client.lastSeenAt > PRESENCE_CLIENT_TTL_MS) {
      presence.clients.delete(key);
      if (presence.activeClientKey === key) presence.activeClientKey = '';
    }
  }

  if (presence.clients.size <= PRESENCE_CLIENT_MAX) return;
  const ordered = Array.from(presence.clients.entries()).sort(function(a, b) {
    return b[1].lastSeenAt - a[1].lastSeenAt;
  });
  ordered.slice(PRESENCE_CLIENT_MAX).forEach(function(item) {
    presence.clients.delete(item[0]);
    if (presence.activeClientKey === item[0]) presence.activeClientKey = '';
  });
}

function noteMcpClient(clientInfo) {
  const info = clientInfo && typeof clientInfo === 'object' ? clientInfo : {};
  const name = sanitizeClientPart(info.name, backend.t('errors:api.mcp_client_default'));
  const version = sanitizeClientPart(info.version, '');
  const key = name + '\u0000' + version;
  const now = Date.now();

  let client = presence.clients.get(key);
  if (!client) {
    client = { name: name, version: version, firstSeenAt: now, lastSeenAt: now, requests: 0 };
    presence.clients.set(key, client);
  }
  client.lastSeenAt = now;
  presence.activeClientKey = key;
  prunePresenceClients(now);
  emitPresence();
}

function recordMcpRequest() {
  presence.mcpRequests += 1;
  presence.lastMcpAt = Date.now();
  emitPresence();
}

// HTTP-транспорт stateless, поэтому вызов инструмента относим к последнему
// клиенту, приславшему initialize. Для индикатора присутствия этого достаточно.
function noteToolCall() {
  const client = presence.activeClientKey ? presence.clients.get(presence.activeClientKey) : null;
  if (!client) return;
  client.lastSeenAt = Date.now();
  client.requests += 1;
  emitPresence();
}

function recordRestRequest() {
  presence.restRequests += 1;
  presence.lastRestAt = Date.now();
  emitPresence();
}

function resetPresence() {
  presence.mcpRequests = 0;
  presence.restRequests = 0;
  presence.lastMcpAt = 0;
  presence.lastRestAt = 0;
  presence.activeClientKey = '';
  presence.clients.clear();
  emitPresence(true);
}

function presenceSnapshot() {
  const now = Date.now();
  prunePresenceClients(now);

  const running = !!(server && server.listening);
  const lastActivityAt = Math.max(presence.lastMcpAt, presence.lastRestAt);
  const clients = Array.from(presence.clients.values())
    .sort(function(a, b) { return b.lastSeenAt - a.lastSeenAt; })
    .slice(0, PRESENCE_CLIENT_LIMIT)
    .map(function(client) {
      return {
        name: client.name,
        version: client.version,
        firstSeenAt: client.firstSeenAt,
        lastSeenAt: client.lastSeenAt,
        requests: client.requests
      };
    });

  return {
    running: running,
    active: running && lastActivityAt > 0 && now - lastActivityAt < PRESENCE_ACTIVE_MS,
    visible: running && lastActivityAt > 0 && now - lastActivityAt < PRESENCE_VISIBLE_MS,
    lastActivityAt: lastActivityAt || null,
    mcp: {
      requests: presence.mcpRequests,
      lastActivityAt: presence.lastMcpAt || null
    },
    rest: {
      requests: presence.restRequests,
      lastActivityAt: presence.lastRestAt || null
    },
    clients: clients
  };
}

function sendPresence() {
  const snapshot = presenceSnapshot();
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    try {
      if (!win.isDestroyed()) win.webContents.send('nexhub:api:presence', snapshot);
    } catch (e) {}
  }
}

function emitPresence(immediate) {
  if (immediate) {
    if (presenceEmitTimer) {
      clearTimeout(presenceEmitTimer);
      presenceEmitTimer = null;
    }
    sendPresence();
    return;
  }

  if (presenceEmitTimer) return;
  presenceEmitTimer = setTimeout(function() {
    presenceEmitTimer = null;
    sendPresence();
  }, 150);
  if (presenceEmitTimer && typeof presenceEmitTimer.unref === 'function') {
    presenceEmitTimer.unref();
  }
}

function sendJson(res, status, body) {
  const payload = body === undefined ? null : body;
  const text = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(text));
  res.end(text);
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-NexHub-Token, Mcp-Session-Id');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function readBody(req) {
  return new Promise(function(resolve, reject) {
    let size = 0;
    let settled = false;
    const chunks = [];

    function fail(err) {
      if (settled) return;
      settled = true;
      reject(err);
    }

    req.on('data', function(chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        const err = backend.backendError('PAYLOAD_TOO_LARGE', { limitMb: BODY_LIMIT / (1024 * 1024) });
        chunks.length = 0;
        fail(err);
        // Не дочитываем гигантское тело: соединение закроется после 413.
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function() {
      if (settled) return;
      settled = true;
      if (!chunks.length) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(backend.backendError('INVALID_JSON'));
      }
    });
    req.on('error', fail);
  });
}

function sendBodyError(res, err) {
  if (err && err.code === 'PAYLOAD_TOO_LARGE') {
    // Отдаём 413, но не оставляем keep-alive соединение открытым: клиент
    // мог ещё слать данные, которые мы уже не читаем.
    res.setHeader('Connection', 'close');
    res.on('finish', function() {
      if (res.socket && typeof res.socket.destroy === 'function') res.socket.destroy();
    });
    sendJson(res, 413, backend.toErrorBody(err));
    return;
  }
  const normalized = err && backend.getErrorDefinition(err.code) ? err : backend.backendError('BAD_REQUEST');
  sendJson(res, backend.getStatusCode(normalized), backend.toErrorBody(normalized));
}

function requestToken(req) {
  const header = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  const custom = req.headers['x-nexhub-token'];
  if (custom) return String(custom).trim();
  return '';
}

/* ============================== MCP ============================== */

const PRIORITY_ENUM = ['p0', 'p1', 'p2', 'p3', 'p4'];
const PROJECT_STATUS_ENUM = ['active', 'paused', 'done', 'archive'];
const SEARCH_TYPE_ENUM = ['project', 'note', 'task'];

const TOOLS = [
  {
    name: 'get_context',
    description: 'Start here. Returns the current user, project and task counts, open tasks by priority, overdue projects, running scripts and recent activity in one compact call.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'list_projects',
    description: 'List NeX Hub projects compactly with counts. Supports filters and pagination. Returns { total, hasMore, limit, offset, items }.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: PROJECT_STATUS_ENUM, description: 'Filter by project status' },
        favorite: { type: 'boolean', description: 'true = only favorites, false = only non-favorites' },
        query: { type: 'string', description: 'Filter by project name, description or folder path' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Page size (default 20)' },
        offset: { type: 'integer', minimum: 0, default: 0, description: 'Number of projects to skip' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'find_projects',
    description: 'Find projects by name, description or folder path. Use this when you know a project name but not its opaque id.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'Part of the project name, description or folder path' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'create_project',
    description: 'Create a NeX Hub project with its initial version (default 1.0.0). The folder is not created on disk; folderPath is only a stored path. Ask the user before creating a project they did not explicitly request.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Project name' },
        description: { type: 'string', maxLength: 10000 },
        status: { type: 'string', enum: PROJECT_STATUS_ENUM, default: 'active' },
        priority: { type: 'string', enum: PRIORITY_ENUM, default: 'p3' },
        color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description: 'Accent color, #RRGGBB' },
        deadline: { type: ['string', 'null'], description: 'Deadline as YYYY-MM-DD' },
        startDate: { type: ['string', 'null'], description: 'Start date as YYYY-MM-DD' },
        estimatedHours: { type: ['number', 'null'], minimum: 0 },
        folderPath: { type: 'string', description: 'Stored project folder path (optional)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Up to 20 short tags' },
        version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+$', default: '1.0.0' }
      },
      required: ['name'],
      additionalProperties: false
    }
  },
  {
    name: 'update_project',
    description: 'Update a project by id or exact name. Omit a field to keep it unchanged; pass null to clear description, deadline, startDate, estimatedHours or folderPath. Use status "archive" to archive (running scripts stop) and "active"/"paused"/"done" to unarchive. Ask the user before changing a project they did not explicitly mention.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact project name' },
        name: { type: 'string', minLength: 1, maxLength: 200 },
        description: { type: ['string', 'null'], maxLength: 10000, description: 'null clears it' },
        status: { type: 'string', enum: PROJECT_STATUS_ENUM },
        priority: { type: 'string', enum: PRIORITY_ENUM },
        color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
        deadline: { type: ['string', 'null'], description: 'Deadline as YYYY-MM-DD, null clears it' },
        startDate: { type: ['string', 'null'], description: 'Start date as YYYY-MM-DD, null clears it' },
        estimatedHours: { type: ['number', 'null'], minimum: 0, description: 'null clears it' },
        folderPath: { type: ['string', 'null'], description: 'null clears it' },
        tags: { type: 'array', items: { type: 'string' } },
        favorite: { type: 'boolean' },
        pinned: { type: 'boolean' }
      },
      required: ['projectId'],
      additionalProperties: false
    }
  },
  {
    name: 'get_project',
    description: 'Get one project by id or exact name. By default returns metadata, counts, folders (categories) with open/done counts, open tasks (up to taskLimit) and scripts; notes are included only when requested. Every task has categoryId and categoryName (null = no folder). Filter tasks with category or categoryId. Note text is truncated to textPreview characters.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact project name' },
        include: {
          type: 'array',
          items: { type: 'string', enum: ['tasks', 'notes', 'scripts'] },
          default: ['tasks', 'scripts'],
          description: 'Sections to include. Default: ["tasks", "scripts"]'
        },
        taskLimit: { type: 'integer', minimum: 0, maximum: 100, default: 20 },
        noteLimit: { type: 'integer', minimum: 0, maximum: 50, default: 5 },
        textPreview: { type: 'integer', minimum: 0, maximum: 2000, default: 400, description: 'Max characters of note text (0 = no text)' },
        includeDone: { type: 'boolean', default: false, description: 'Include completed tasks' },
        category: { type: 'string', description: 'Only tasks from this folder (exact name, case-insensitive). Pass "null" for tasks without a folder' },
        categoryId: { type: ['integer', 'null'], description: 'Only tasks from this folder id (see categories). null = tasks without a folder' }
      },
      required: ['projectId'],
      additionalProperties: false
    }
  },
  {
    name: 'search',
    description: 'Search projects, notes and tasks. By default results from all three types are interleaved so no type starves the others. Use types/projectId to narrow the search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'Search text' },
        types: {
          type: 'array',
          items: { type: 'string', enum: SEARCH_TYPE_ENUM },
          description: 'Restrict result types. Default: all'
        },
        projectId: { type: 'string', description: 'Limit search to one project (id or exact name)' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'Max results' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'list_tasks',
    description: 'List checklist tasks. Only open tasks are returned by default. Every task has categoryId and categoryName (null = no folder). Supports project, folder, priority, done and text filters with pagination. Returns { total, hasMore, limit, offset, tasks }.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact name' },
        includeDone: { type: 'boolean', default: false, description: 'Include completed tasks' },
        done: { type: 'boolean', description: 'Explicit filter: true = only done, false = only open (overrides includeDone)' },
        priority: { type: 'string', enum: PRIORITY_ENUM, description: 'Filter by priority' },
        category: { type: 'string', description: 'Filter by folder name (exact, case-insensitive). Pass "null" for tasks without a folder. Use categoryId when names repeat.' },
        categoryId: { type: ['integer', 'null'], description: 'Filter by folder id (see list_categories). null = tasks without a folder' },
        query: { type: 'string', description: 'Filter task text' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
        offset: { type: 'integer', minimum: 0, default: 0 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_categories',
    description: 'List task folders (checklist categories) with open/done task counts. Optionally for one project. Returns { total, categories }. Use ids from here for categoryId filters and task updates.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact project name (optional)' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'create_category',
    description: 'Create a task folder (checklist category) in a project. Folder names must be unique within the project. Returns { category } with openTasks and doneTasks counts.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact project name' },
        name: { type: 'string', minLength: 1, maxLength: 80 },
        color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description: 'Folder color, #RRGGBB' }
      },
      required: ['projectId', 'name'],
      additionalProperties: false
    }
  },
  {
    name: 'update_category',
    description: 'Rename a task folder, change its color or position. Omit a field to keep it unchanged. Get folder ids from list_categories or get_project.',
    inputSchema: {
      type: 'object',
      properties: {
        categoryId: { type: 'integer', minimum: 1 },
        name: { type: 'string', minLength: 1, maxLength: 80 },
        color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
        position: { type: 'integer', minimum: 0, description: 'Sort order among folders' }
      },
      required: ['categoryId'],
      additionalProperties: false
    }
  },
  {
    name: 'delete_category',
    description: 'Delete a task folder. Tasks in it are kept and become uncategorized (movedTasks tells how many). Cannot be undone. Ask the user before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        categoryId: { type: 'integer', minimum: 1 }
      },
      required: ['categoryId'],
      additionalProperties: false
    }
  },
  {
    name: 'create_note',
    description: 'Create a note in NeX Hub. projectId may be an id or exact project name; if omitted, the newest pinned project is used and the response echoes it — pass projectId explicitly when you know the target.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 20000, description: 'Note text (markdown)' },
        title: { type: 'string', maxLength: 120, description: 'Optional title; first line is used by default' },
        projectId: { type: 'string', description: 'Project id or exact project name' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Up to 20 short tags' },
        pinned: { type: 'boolean', default: false }
      },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'update_note',
    description: 'Update a note by id: title, text, tags, pinned flag or language. Omit a field to keep it unchanged. Get note ids from get_project with include ["notes"] or from search. Ask the user before changing a note they did not explicitly mention.',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: { type: 'string', minLength: 1, description: 'Note id (from get_project or search)' },
        title: { type: 'string', maxLength: 120 },
        text: { type: 'string', maxLength: 20000, description: 'New note text; replaces the whole text' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Replaces all tags' },
        pinned: { type: 'boolean' },
        language: { type: 'string', maxLength: 40, description: 'Code block language, e.g. javascript' }
      },
      required: ['noteId'],
      additionalProperties: false
    }
  },
  {
    name: 'create_task',
    description: 'Create a checklist task. projectId may be an id or exact project name; if omitted, the newest pinned project is used and the response echoes it — pass projectId explicitly when you know the target. Use categoryId or categoryName to put the task into a folder. Priority defaults to p3.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 4000, description: 'Task text' },
        priority: { type: 'string', enum: PRIORITY_ENUM, description: 'Task priority (default p3)' },
        projectId: { type: 'string', description: 'Project id or exact project name' },
        categoryId: { type: 'integer', description: 'Folder id (see list_categories)' },
        categoryName: { type: 'string', description: 'Folder name (exact, case-insensitive)' }
      },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'update_task',
    description: 'Update one task by id: text, priority, done flag and/or folder. Omit a field to keep it unchanged. Set categoryId to null to move the task out of its folder. Ask the user before changing data they did not explicitly ask to change.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'integer', description: 'Task id (from list_tasks or get_project)' },
        text: { type: 'string', minLength: 1, maxLength: 4000, description: 'New task text' },
        priority: { type: 'string', enum: PRIORITY_ENUM, description: 'New priority' },
        done: { type: 'boolean', description: 'true = completed, false = open' },
        categoryId: { type: ['integer', 'null'], description: 'Folder id; null removes the folder' },
        categoryName: { type: 'string', description: 'Folder name (exact, case-insensitive)' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'complete_task',
    description: 'Mark a task as done (default) or reopen it with done: false. Ask the user before changing a task they did not explicitly mention.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'integer', description: 'Task id' },
        done: { type: 'boolean', default: true, description: 'true = completed (default), false = reopen' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'delete_task',
    description: 'Permanently delete a task and its subtasks. This cannot be undone. Always ask the user for explicit confirmation before calling.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'integer', description: 'Task id' }
      },
      required: ['taskId'],
      additionalProperties: false
    }
  },
  {
    name: 'list_scripts',
    description: 'List project scripts and whether they are running. projectId may be an id or exact project name.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'Project id or exact project name' } },
      additionalProperties: false
    }
  },
  {
    name: 'list_ports',
    description: 'List ports opened by running scripts, with local URLs. projectId may be an id or exact project name.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'Project id or exact project name' } },
      additionalProperties: false
    }
  },
  {
    name: 'run_script',
    description: 'Start a project script. Ask the user for confirmation before running a script.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact project name' },
        scriptId: { type: 'string' }
      },
      required: ['projectId', 'scriptId'],
      additionalProperties: false
    }
  },
  {
    name: 'stop_script',
    description: 'Stop a running project script. Ask the user for confirmation before stopping a script.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id or exact project name' },
        scriptId: { type: 'string' }
      },
      required: ['projectId', 'scriptId'],
      additionalProperties: false
    }
  },
  {
    name: 'list_activity',
    description: 'Recent activity across projects.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max entries (1-100)' } },
      additionalProperties: false
    }
  }
];

// Подсказки для MCP-клиентов: что читает, что меняет и что удаляет.
// Клиенты (Claude, Cursor, Inspector) используют их для авто-подтверждений.
const TOOL_HINTS = {
  get_context:     { title: 'Get context', readOnly: true },
  list_projects:   { title: 'List projects', readOnly: true },
  find_projects:   { title: 'Find projects', readOnly: true },
  create_project:  { title: 'Create project' },
  update_project:  { title: 'Update project', destructive: true },
  get_project:     { title: 'Get project', readOnly: true },
  search:          { title: 'Search', readOnly: true },
  list_tasks:      { title: 'List tasks', readOnly: true },
  list_categories: { title: 'List task folders', readOnly: true },
  create_category: { title: 'Create task folder' },
  update_category: { title: 'Update task folder', destructive: true },
  delete_category: { title: 'Delete task folder', destructive: true, idempotent: true },
  create_note:     { title: 'Create note' },
  update_note:     { title: 'Update note', destructive: true },
  create_task:     { title: 'Create task' },
  update_task:     { title: 'Update task', destructive: true },
  complete_task:   { title: 'Complete task', destructive: true, idempotent: true },
  delete_task:     { title: 'Delete task', destructive: true, idempotent: true },
  list_scripts:    { title: 'List scripts', readOnly: true },
  list_ports:      { title: 'List ports', readOnly: true },
  run_script:      { title: 'Run script', openWorld: true },
  stop_script:     { title: 'Stop script', destructive: true, openWorld: true },
  list_activity:   { title: 'List activity', readOnly: true }
};

for (const tool of TOOLS) {
  const hint = TOOL_HINTS[tool.name] || {};
  tool.title = hint.title || tool.name;
  tool.annotations = {
    readOnlyHint: !!hint.readOnly,
    destructiveHint: !!hint.destructive,
    idempotentHint: !!hint.idempotent,
    openWorldHint: !!hint.openWorld
  };
}

const TOOL_BY_NAME = new Map(TOOLS.map(function(tool) { return [tool.name, tool]; }));

function requireUser() {
  const user = session.getCurrentUser();
  if (!user) throw backend.backendError('AUTH_LOGIN_REQUIRED');
  return user;
}

function resolveProjectId(userId, ref, required) {
  const project = content.resolveProjectRef(userId, ref);
  if (!project) {
    if (!required) return undefined;
    throw backend.backendError('PROJECT_ID_REQUIRED_MCP', {}, { field: 'projectId' });
  }
  return project.id;
}

function typeMatches(value, type) {
  switch (type) {
    case 'null': return value === null;
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'string': return typeof value === 'string';
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    default: return true;
  }
}

function fieldIdFromPath(path) {
  let field = String(path || 'arguments');
  if (field === 'arguments') return 'arguments';
  if (field.indexOf('arguments.') === 0) field = field.slice('arguments.'.length);
  return field || 'arguments';
}

function validateValue(value, schema, path, errors) {
  if (!schema || typeof schema !== 'object' || errors.length >= 10) return;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matches = types.some(function(type) { return typeMatches(value, type); });
    if (!matches) {
      errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_TYPE', params: { types: types.join(' | ') } });
      return;
    }
  }

  if (value === null || value === undefined) return;

  if (Array.isArray(schema.enum) && schema.enum.indexOf(value) === -1) {
    errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_ENUM', params: { allowed: schema.enum.join(', ') } });
    return;
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_MIN_LENGTH', params: { min: schema.minLength } });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_MAX_LENGTH', params: { max: schema.maxLength } });
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_PATTERN', params: { pattern: schema.pattern } });
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_MINIMUM', params: { min: schema.minimum } });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push({ field: fieldIdFromPath(path), code: 'MCP_ARG_MAXIMUM', params: { max: schema.maximum } });
    }
  }

  if (Array.isArray(value) && schema.items) {
    value.forEach(function(item, index) {
      validateValue(item, schema.items, path + '[' + index + ']', errors);
    });
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const properties = schema.properties || {};
    if (Array.isArray(schema.required)) {
      schema.required.forEach(function(key) {
        if (value[key] === undefined) {
          errors.push({ field: fieldIdFromPath(path + '.' + key), code: 'MCP_ARG_REQUIRED', params: {} });
        }
      });
    }
    Object.keys(value).forEach(function(key) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        validateValue(value[key], properties[key], path + '.' + key, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({ field: fieldIdFromPath(path + '.' + key), code: 'MCP_ARG_UNKNOWN', params: {} });
      }
    });
  }
}

function validateArgs(schema, args) {
  const errors = [];
  validateValue(args, schema, 'arguments', errors);
  return errors.slice(0, 10);
}

async function callTool(name, args) {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) {
    throw backend.backendError('MCP_UNKNOWN_TOOL', { name: name || '—' });
  }

  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const problems = validateArgs(tool.inputSchema, input);
  if (problems.length) {
    throw backend.backendError('MCP_INVALID_ARGS', { count: problems.length }, {
      fieldErrors: problems,
      detail: problems.map(function(item) {
        return item.field + ': ' + backend.translateError(item.code, item.params);
      }).join('; ')
    });
  }

  const user = requireUser();

  switch (name) {
    case 'get_context':
      return content.getContext(user);
    case 'list_projects':
      return content.listProjectsPage(user.id, input);
    case 'find_projects':
      return content.findProjects(user.id, input.query, input.limit);
    case 'create_project':
      return content.createProject(user.id, input);
    case 'update_project':
      return content.updateProject(user.id, input.projectId, input);
    case 'get_project':
      return content.getProjectView(user.id, input.projectId, input);
    case 'search':
      return content.searchAll(user.id, input.query, input);
    case 'list_tasks':
      return content.listTasksPage(user.id, input);
    case 'list_categories': {
      const categories = content.listCategories(user.id, input.projectId);
      return { total: categories.length, categories: categories };
    }
    case 'create_category':
      return content.createCategory(user.id, input.projectId, input);
    case 'update_category':
      return content.updateCategory(user.id, input.categoryId, input);
    case 'delete_category':
      return content.deleteCategory(user.id, input.categoryId);
    case 'create_note':
      return content.createNote(user.id, resolveProjectId(user.id, input.projectId, false), input);
    case 'update_note':
      return content.updateNote(user.id, input.noteId, input);
    case 'create_task':
      return content.createTask(user.id, resolveProjectId(user.id, input.projectId, false), input);
    case 'update_task':
      return content.updateTask(user.id, input.taskId, input);
    case 'complete_task':
      return content.completeTask(user.id, input.taskId, input.done);
    case 'delete_task':
      return content.deleteTask(user.id, input.taskId);
    case 'list_scripts':
      return content.listScripts(user.id, resolveProjectId(user.id, input.projectId, false));
    case 'list_ports':
      return content.listPorts(user.id, resolveProjectId(user.id, input.projectId, false));
    case 'run_script':
      return content.runScript(user.id, resolveProjectId(user.id, input.projectId, true), input.scriptId);
    case 'stop_script':
      return content.stopScript(user.id, resolveProjectId(user.id, input.projectId, true), input.scriptId);
    case 'list_activity':
      return content.listActivity(user.id, input.limit);
    default: {
      throw backend.backendError('MCP_UNKNOWN_TOOL', { name: name });
    }
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id, result: result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code: code, message: message } };
}

function formatToolError(err) {
  const body = backend.toErrorBody(err);
  const code = body.code ? ' [' + body.code + ']' : '';
  let text = backend.t('errors:mcp.error_header') + code + ' ' + body.error;
  if (Array.isArray(body.fieldErrors) && body.fieldErrors.length) {
    text += '\n' + body.fieldErrors.map(function(item) {
      return '- ' + item.field + ': ' + backend.translateError(item.code, item.params);
    }).join('\n');
  }
  if (body.hint) text += '\n' + backend.t('errors:mcp.hint_prefix') + body.hint;
  if (Array.isArray(body.candidates) && body.candidates.length) {
    text += '\n' + backend.t('errors:mcp.candidates_prefix') + '\n' + body.candidates.map(function(candidate) {
      return '- ' + candidate.name + ' (' + candidate.id + ')';
    }).join('\n');
  }
  return text;
}

async function handleRpc(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || !message.method) {
    return rpcError(message && message.id, -32600, 'Invalid Request');
  }

  const hasId = message.id !== undefined && message.id !== null && message.id !== '';
  const id = message.id;
  const method = String(message.method);
  const params = message.params && typeof message.params === 'object' ? message.params : {};

  if (method === 'notifications/initialized' || method === 'initialized') return null;
  // JSON-RPC 2.0: запрос без id — это уведомление, на него не отвечают.
  if (!hasId) return null;

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = SUPPORTED_VERSIONS.indexOf(requested) !== -1 ? requested : MCP_VERSION;
    noteMcpClient(params.clientInfo);
    return rpcResult(id, {
      protocolVersion: protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'nex-hub', version: appVersion() },
      instructions: 'NeX Hub — локальный менеджер проектов. Начните с get_context, чтобы увидеть общую картину. ID проектов непрозрачны: берите их из list_projects, find_projects или search (инструменты также принимают точное имя проекта). Папки задач (категории) смотрите в list_categories или в блоке categories у get_project; у каждой задачи есть categoryId и categoryName. list_tasks по умолчанию возвращает только открытые задачи; для папки используйте category (точное имя) или categoryId, для выполненных — done: true. get_project по умолчанию не включает заметки: передайте include: ["notes"] и при необходимости textPreview. create_project, update_project, create_note, update_note, create_category, update_category, create_task, update_task, complete_task, delete_category и delete_task меняют данные: не запускайте их без явной просьбы, а update_project в статусе archive, delete_category и delete_task — без подтверждения пользователя. Не запускайте и не останавливайте скрипты без явного подтверждения пользователя. Приоритет новой задачи по умолчанию p3. Отвечайте кратко и не пересказывайте весь JSON.'
    });
  }

  if (method === 'ping') return rpcResult(id, {});

  if (method === 'tools/list') {
    return rpcResult(id, { tools: TOOLS });
  }

  if (method === 'tools/call') {
    const toolName = String(params.name || '');
    try {
      const result = await callTool(toolName, params.arguments || {});
      noteToolCall();
      return rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        isError: false
      });
    } catch (err) {
      return rpcResult(id, {
        content: [{ type: 'text', text: formatToolError(err) }],
        isError: true
      });
    }
  }

  return rpcError(id, -32601, 'Method not found: ' + method);
}

async function handleMcp(req, res, body) {
  if (Array.isArray(body) && body.length === 0) {
    sendJson(res, 200, rpcError(null, -32600, 'Invalid Request: empty batch'));
    return;
  }

  const messages = Array.isArray(body) ? body : [body];
  const responses = [];

  for (const message of messages) {
    const response = await handleRpc(message);
    if (response) responses.push(response);
  }

  if (!responses.length) {
    res.statusCode = 202;
    res.end();
    return;
  }

  sendJson(res, 200, Array.isArray(body) ? responses : responses[0]);
}

/* ============================ HTTP server ============================ */

async function handleRequest(req, res) {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  let url;
  try {
    url = new URL(req.url || '/', 'http://127.0.0.1');
  } catch (e) {
    sendJson(res, 400, backend.errorResponse('API_ADDRESS_INVALID'));
    return;
  }

  if (url.pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      app: 'NeX Hub',
      version: appVersion(),
      authRequired: true
    });
    return;
  }

  if (!safeEqual(requestToken(req), getToken())) {
    sendJson(res, 401, backend.errorResponse('AUTH_TOKEN_REQUIRED'));
    return;
  }

  if (url.pathname === '/mcp') {
    if (req.method === 'GET') {
      res.setHeader('Allow', 'POST, OPTIONS');
      sendJson(res, 405, backend.errorResponse('API_MCP_POST_ONLY'));
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      sendJson(res, 405, backend.errorResponse('API_METHOD_NOT_ALLOWED'));
      return;
    }
    try {
      const body = await readBody(req);
      recordMcpRequest();
      await handleMcp(req, res, body);
    } catch (err) {
      sendBodyError(res, err);
    }
    return;
  }

  if (url.pathname === '/v1' || url.pathname.indexOf('/v1/') === 0) {
    const user = session.getCurrentUser();
    if (!user) {
      sendJson(res, 401, backend.errorResponse('AUTH_LOGIN_REQUIRED'));
      return;
    }

    recordRestRequest();

    let body = {};
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
      try {
        body = await readBody(req);
      } catch (err) {
        sendBodyError(res, err);
        return;
      }
    }

    try {
      const result = await dispatch(
        localMounts,
        req.method,
        url.pathname + url.search,
        { body: body, user: user, files: [], headers: req.headers }
      );
      sendJson(res, result.status || 200, result.body);
    } catch (err) {
      console.error('local api dispatch error:', err);
      sendJson(res, 500, backend.errorResponse('SERVER_ERROR'));
    }
    return;
  }

  sendJson(res, 404, backend.errorResponse('NOT_FOUND'));
}

/* ============================ Lifecycle ============================ */

function start() {
  if (server && server.listening) return Promise.resolve({ ok: true, port: serverPort });

  ensureToken();
  const port = configuredPort();
  serverError = '';
  serverErrorCode = '';

  return new Promise(function(resolve) {
    let settled = false;
    let srv;

    try {
      srv = http.createServer(function(req, res) {
        handleRequest(req, res).catch(function(err) {
          console.error('api server request error:', err);
          try {
            if (!res.headersSent) sendJson(res, 500, backend.errorResponse('SERVER_ERROR'));
            else res.end();
          } catch (e) {}
        });
      });
    } catch (e) {
      console.error('api server create error:', e);
      serverErrorCode = 'API_SERVER_CREATE_FAILED';
      serverError = backend.translateError(serverErrorCode);
      resolve({ ok: false, error: serverError });
      return;
    }

    function fail(err) {
      if (settled) {
        serverError = err && err.message ? err.message : String(err);
        return;
      }
      settled = true;
      server = null;
      serverPort = 0;
      if (err && err.code === 'EADDRINUSE') {
        serverErrorCode = 'API_PORT_BUSY';
        serverError = backend.translateError(serverErrorCode, { port: port });
      } else {
        console.error('api server start error:', err);
        serverErrorCode = 'API_START_FAILED';
        serverError = backend.translateError(serverErrorCode);
      }
      resolve({ ok: false, error: serverError });
    }

    srv.once('error', fail);
    srv.listen(port, '127.0.0.1', function() {
      if (settled) return;
      settled = true;
      srv.removeListener('error', fail);
      srv.on('error', function(err) {
        serverError = err && err.message ? err.message : String(err);
      });

      server = srv;
      serverPort = port;
      startedAt = Date.now();
      resolve({ ok: true, port: port });
    });
  });
}

function stop() {
  return new Promise(function(resolve) {
    resetPresence();
    startedAt = 0;
    if (!server) {
      serverPort = 0;
      resolve({ ok: true });
      return;
    }
    const srv = server;
    server = null;
    serverPort = 0;
    try {
      srv.close(function() { resolve({ ok: true }); });
    } catch (e) {
      resolve({ ok: true });
    }
  });
}

async function restart() {
  await stop();
  if (!isEnabled()) return getState();
  await start();
  return getState();
}

async function applySettings(patch) {
  const input = patch || {};

  if (input.port !== undefined) {
    const port = parseInt(input.port, 10);
    if (!port || port < 1024 || port > 65535) {
      throw backend.backendError('PORT_INVALID', {}, { field: 'port' });
    }
    settings.set('api_port', String(port));
  }

  if (input.enabled !== undefined) {
    settings.setBool('api_enabled', !!input.enabled);
  }

  if (!isEnabled()) {
    await stop();
    serverError = '';
    serverErrorCode = '';
    return getState();
  }

  const wanted = configuredPort();
  if (server && server.listening && serverPort === wanted) {
    return getState();
  }

  await stop();
  await start();
  return getState();
}

function regenerateToken() {
  const token = generateToken();
  settings.set('api_token', token);
  return token;
}

function getState() {
  const port = server && server.listening ? serverPort : configuredPort();
  const base = 'http://127.0.0.1:' + port;
  return {
    enabled: isEnabled(),
    running: !!(server && server.listening),
    port: port,
    url: base,
    mcpUrl: base + '/mcp',
    token: getToken(),
    error: serverError,
    errorCode: serverErrorCode || '',
    startedAt: startedAt || null,
    version: appVersion(),
    connections: presenceSnapshot()
  };
}

async function init() {
  if (!isEnabled()) return getState();
  const result = await start();
  if (!result.ok) console.error('api server:', result.error);
  return getState();
}

async function shutdown() {
  await stop();
}

module.exports = {
  init,
  start,
  stop,
  restart,
  shutdown,
  getState,
  applySettings,
  regenerateToken,
  ensureToken,
  getToken
};
