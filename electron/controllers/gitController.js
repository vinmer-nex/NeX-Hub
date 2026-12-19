const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const db = require('../db');
const appSettings = require('../app-settings');
const backend = require('../lib/backend-i18n');

// Git вызывается только из главного процесса, аргументы собираются здесь.
// Из renderer приходят лишь id проекта, путь из status, имя ветки и текст коммита.
const TIMEOUT = 12000;
const NETWORK_TIMEOUT = 120000;
const MAX_BUFFER = 16 * 1024 * 1024;
const MAX_LOG_LIMIT = 100;
const DEFAULT_LOG_LIMIT = 30;
const MAX_DIFF_BYTES = 1024 * 1024;
const AUTHOR_NAME_KEY = 'git_author_name';
const AUTHOR_EMAIL_KEY = 'git_author_email';
const AUTHOR_NAME_MAX = 100;
const AUTHOR_EMAIL_MAX = 254;
const AUTHOR_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const AUTHOR_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+$/;

// Версия git не меняется за время жизни процесса — незачем запускать её на каждый статус.
let cachedGitVersion = null;

const GIT_STATE_CODES = {
  no_folder: 'GIT_NO_FOLDER',
  invalid_folder: 'GIT_INVALID_FOLDER',
  git_missing: 'GIT_MISSING',
  not_repo: 'GIT_NOT_REPO',
  timeout: 'GIT_TIMEOUT',
  error: 'GIT_READ_FAILED'
};

class GitStateError extends Error {
  constructor(state, message, extra) {
    const opts = Object.assign({}, extra || {});
    const code = opts.code && backend.getErrorDefinition(opts.code) ? opts.code : (GIT_STATE_CODES[state] || 'GIT_READ_FAILED');
    super(backend.translateError(code));
    this.name = 'GitStateError';
    this.state = state;
    this.code = code;
    this.category = backend.getErrorDefinition(code).category;
    this.status = 400;
    this.params = {};
    this.extra = { state: state };
    if (opts.detail !== undefined && opts.detail !== null) this.detail = String(opts.detail);
  }
}

function toGitBackendError(err) {
  if (err instanceof GitStateError) return err;
  if (err && err.code === 'GIT_MISSING') {
    return backend.backendError('GIT_MISSING', {}, { status: 400, extra: { state: 'error' } });
  }
  if (err && err.code === 'GIT_TIMEOUT') {
    return backend.backendError('GIT_TIMEOUT', {}, { status: 400, detail: cleanGitMessage(err), extra: { state: 'error' } });
  }
  if (err && (err.code === 'GIT_FAILED' || err.stderr !== undefined)) {
    return backend.backendError('GIT_FAILED', {}, { status: 400, detail: cleanGitMessage(err), extra: { state: 'error' } });
  }
  return backend.backendError('SERVER_ERROR', {}, { status: 500, detail: err && err.message ? err.message : '', extra: { state: 'error' } });
}

function gitBinary() {
  return process.env.NEXHUB_GIT_PATH || process.env.GIT_PATH || 'git';
}

function cleanGitMessage(err) {
  let text = String((err && (err.stderr || err.message)) || '').trim();
  if (!text) text = backend.translateError('GIT_FAILED');
  if (text.length > 1600) text = text.slice(0, 1600) + '…';
  return text;
}

function runGit(cwd, args, options) {
  options = options || {};
  const fullArgs = ['-c', 'core.quotepath=false', '-c', 'color.ui=false'].concat(args);
  return new Promise(function(resolve, reject) {
    execFile(gitBinary(), fullArgs, {
      cwd: cwd,
      timeout: options.timeout || TIMEOUT,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        GIT_TERMINAL_PROMPT: '0',
        GIT_PAGER: 'cat',
        GIT_OPTIONAL_LOCKS: '0',
        LC_ALL: 'C.UTF-8',
        LANG: 'C.UTF-8'
      }, options.env || {})
    }, function(err, stdout, stderr) {
      if (!err) return resolve(String(stdout || ''));
      const failure = new Error(cleanGitMessage(err));
      failure.code = err.code === 'ENOENT' ? 'GIT_MISSING' : (err.killed ? 'GIT_TIMEOUT' : 'GIT_FAILED');
      failure.stderr = String(stderr || '');
      failure.stdout = String(stdout || '');
      failure.exitCode = typeof err.code === 'number' ? err.code : null;
      reject(failure);
    });
  });
}

function git(cwd, args, options) {
  return runGit(cwd, args, options);
}

function normalizeAuthorInput(input) {
  const source = input || {};
  const name = String(source.name == null ? '' : source.name).trim();
  const email = String(source.email == null ? '' : source.email).trim();
  if (!name && !email) return { empty: true, name: '', email: '' };
  if (!name) return { error: { field: 'name', code: 'GIT_AUTHOR_NAME_REQUIRED' } };
  if (!email) return { error: { field: 'email', code: 'GIT_AUTHOR_EMAIL_REQUIRED' } };
  if (name.length > AUTHOR_NAME_MAX || AUTHOR_CONTROL_RE.test(name) || /[<>]/.test(name)) {
    return { error: { field: 'name', code: 'GIT_AUTHOR_NAME_INVALID' } };
  }
  if (email.length > AUTHOR_EMAIL_MAX || AUTHOR_CONTROL_RE.test(email) || !AUTHOR_EMAIL_RE.test(email)) {
    return { error: { field: 'email', code: 'GIT_AUTHOR_EMAIL_INVALID' } };
  }
  return { name: name, email: email };
}

function getStoredAuthor() {
  return {
    name: String(appSettings.get(AUTHOR_NAME_KEY) || '').trim(),
    email: String(appSettings.get(AUTHOR_EMAIL_KEY) || '').trim()
  };
}

async function readGitConfigAuthor(root) {
  const cwd = root || os.tmpdir();
  const values = await Promise.all([
    git(cwd, ['config', '--get', 'user.name'])
      .then(function(out) { return String(out || '').trim(); })
      .catch(function() { return ''; }),
    git(cwd, ['config', '--get', 'user.email'])
      .then(function(out) { return String(out || '').trim(); })
      .catch(function() { return ''; })
  ]);
  return { name: values[0], email: values[1] };
}

function buildAuthorState(stored, gitConfig) {
  const hasStored = !!(stored.name && stored.email);
  const hasGit = !!(gitConfig.name && gitConfig.email);
  let source = 'none';
  let effectiveName = '';
  let effectiveEmail = '';
  if (hasStored) {
    source = 'app';
    effectiveName = stored.name;
    effectiveEmail = stored.email;
  } else if (hasGit) {
    source = 'git';
    effectiveName = gitConfig.name;
    effectiveEmail = gitConfig.email;
  }
  return {
    author: { name: stored.name, email: stored.email },
    gitConfig: { name: gitConfig.name, email: gitConfig.email },
    effective: { name: effectiveName, email: effectiveEmail, source: source }
  };
}

async function resolveAuthorRoot(req) {
  const projectId = req && req.query && req.query.projectId ? String(req.query.projectId) : '';
  if (!projectId || !req.user || !req.user.id) return '';
  try {
    const project = db.prepare('SELECT id, name, folder_path FROM projects WHERE id = ? AND user_id = ?')
      .get(projectId, req.user.id);
    if (!project) return '';
    const info = await repoInfo(project);
    return info.root;
  } catch (e) {
    return '';
  }
}

function getStoredAuthorEnv() {
  const author = getStoredAuthor();
  if (!author.name || !author.email) return null;
  return {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email
  };
}

function gitOptionsWithAuthor(extra) {
  const opts = Object.assign({}, extra || {});
  const env = getStoredAuthorEnv();
  if (env) opts.env = Object.assign({}, opts.env || {}, env);
  return opts;
}

function isAuthorIdentityError(err) {
  const raw = String((err && (err.stderr || err.message)) || '');
  return /Author identity unknown|unable to auto-detect email|empty ident name|Please tell me who you are/i.test(raw);
}

async function getAuthorSettings(req, res) {
  try {
    const stored = getStoredAuthor();
    const gitConfig = await readGitConfigAuthor(await resolveAuthorRoot(req));
    res.json(buildAuthorState(stored, gitConfig));
  } catch (err) {
    backend.sendCaughtError(res, err, { logLabel: 'git author read error:' });
  }
}

async function saveAuthorSettings(req, res) {
  try {
    const normalized = normalizeAuthorInput(req.body || {});
    if (normalized.error) {
      return backend.sendErrorCode(res, normalized.error.code, {}, { field: normalized.error.field });
    }
    if (normalized.empty) {
      appSettings.set(AUTHOR_NAME_KEY, null);
      appSettings.set(AUTHOR_EMAIL_KEY, null);
    } else {
      appSettings.set(AUTHOR_NAME_KEY, normalized.name);
      appSettings.set(AUTHOR_EMAIL_KEY, normalized.email);
    }
    const stored = getStoredAuthor();
    const gitConfig = await readGitConfigAuthor(await resolveAuthorRoot(req));
    res.json(buildAuthorState(stored, gitConfig));
  } catch (err) {
    backend.sendCaughtError(res, err, { logLabel: 'git author save error:' });
  }
}

function toPosix(value) {
  return String(value || '').split(path.sep).join('/');
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function getProject(req) {
  return db.prepare('SELECT id, name, folder_path FROM projects WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
}

async function folderExists(folder) {
  try {
    const stat = await fs.promises.stat(folder);
    return stat.isDirectory();
  } catch (e) {
    return false;
  }
}

// Определяет корень репозитория и то, как папка проекта соотносится с ним.
async function repoInfo(project) {
  const folder = project && project.folder_path ? path.resolve(project.folder_path) : '';
  if (!folder) {
    throw new GitStateError('no_folder');
  }
  if (!(await folderExists(folder))) {
    throw new GitStateError('invalid_folder');
  }

  let rootOut;
  try {
    rootOut = await git(folder, ['rev-parse', '--show-toplevel']);
  } catch (err) {
    if (err.code === 'GIT_MISSING') {
      throw new GitStateError('git_missing');
    }
    if (err.code === 'GIT_TIMEOUT') {
      throw new GitStateError('error', '', { code: 'GIT_TIMEOUT', detail: cleanGitMessage(err) });
    }
    if (/not a git repository/i.test(err.message)) {
      throw new GitStateError('not_repo');
    }
    throw new GitStateError('error', '', { code: 'GIT_READ_FAILED', detail: cleanGitMessage(err) });
  }

  const root = path.resolve(String(rootOut || '').trim());
  if (!root) {
    throw new GitStateError('not_repo');
  }

  const folderRel = toPosix(path.relative(root, folder));
  const folderInRepo = folderRel === '' ||
    (folderRel !== '..' && !folderRel.startsWith('../') && !path.isAbsolute(folderRel));
  const repoRel = toPosix(path.relative(folder, root));

  return {
    folder: folder,
    root: root,
    repoName: path.basename(root),
    folderInRepo: folderInRepo,
    folderPrefix: folderInRepo ? folderRel.replace(/\/+$/, '') : '',
    repoInFolderPrefix: folderInRepo ? '' : repoRel.replace(/\/+$/, '')
  };
}

// Путь из git (от корня репозитория) -> путь относительно папки проекта.
// Нужен только для кнопки «Открыть в редакторе» (существующий роут проекта).
function repoPathToProjectRel(repoPath, info) {
  const p = String(repoPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!p) return '';
  if (info.folderInRepo) {
    if (!info.folderPrefix) return p;
    if (p === info.folderPrefix) return '';
    if (p.startsWith(info.folderPrefix + '/')) return p.slice(info.folderPrefix.length + 1);
    return null;
  }
  const base = info.repoInFolderPrefix;
  return base ? base + '/' + p : p;
}

function sanitizeRepoPath(raw) {
  let value = String(raw == null ? '' : raw).replace(/\\/g, '/');
  if (!value || value.length > 1000 || value.indexOf('\0') !== -1) return null;
  if (value.charAt(0) === '/' || /^[a-zA-Z]:/.test(value)) return null;
  const normalized = path.posix.normalize(value);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized;
}

function sanitizeRepoPaths(input) {
  const list = Array.isArray(input) ? input : [input];
  const out = [];
  for (const item of list) {
    const safe = sanitizeRepoPath(item);
    if (safe && out.indexOf(safe) === -1) out.push(safe);
  }
  return out;
}

function parseStatusV2(text) {
  const headers = {};
  const records = [];
  const tokens = String(text || '').split('\0');

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;

    if (token.charAt(0) === '#') {
      const match = /^#\s+(\S+)\s?(.*)$/.exec(token);
      if (match) headers[match[1]] = match[2];
      continue;
    }
    if (token.charAt(0) === '1') {
      const parts = token.split(' ');
      if (parts.length >= 9) records.push({ kind: 1, xy: parts[1], path: parts.slice(8).join(' ') });
      continue;
    }
    if (token.charAt(0) === '2') {
      const parts = token.split(' ');
      if (parts.length >= 10) records.push({ kind: 2, xy: parts[1], path: parts.slice(9).join(' ') });
      // В режиме -z исходный путь идёт отдельным токеном.
      if (i + 1 < tokens.length) i++;
      continue;
    }
    if (token.charAt(0) === 'u') {
      const parts = token.split(' ');
      if (parts.length >= 11) records.push({ kind: 'u', xy: parts[1], path: parts.slice(10).join(' ') });
      continue;
    }
    if (token.charAt(0) === '?') {
      records.push({ kind: '?', xy: '??', path: token.slice(2) });
      continue;
    }
  }

  return { headers: headers, records: records };
}

function normNumstatPath(raw) {
  let p = String(raw || '').trim();
  if (!p) return p;
  const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(p);
  if (brace) {
    return (brace[1] + brace[3] + brace[4]).replace(/\/{2,}/g, '/');
  }
  const arrow = p.lastIndexOf(' => ');
  if (arrow !== -1) return p.slice(arrow + 4).trim().replace(/^\/+/, '');
  return p;
}

function parseNumstat(text) {
  const map = new Map();
  String(text || '').split('\n').forEach(function(line) {
    if (!line) return;
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
    if (!match) return;
    const p = normNumstatPath(match[3]);
    const binary = match[1] === '-';
    map.set(p, {
      add: binary ? 0 : parseInt(match[1], 10) || 0,
      del: binary ? 0 : parseInt(match[2], 10) || 0,
      binary: binary
    });
  });
  return map;
}

function statsFor(map, filePath) {
  const found = map.get(filePath) || map.get(normNumstatPath(filePath));
  if (!found) return { add: 0, del: 0, binary: false };
  return { add: found.add, del: found.del, binary: found.binary };
}

function mapStatusChar(ch) {
  switch (ch) {
    case 'A': return 'A';
    case 'M': return 'M';
    case 'D': return 'D';
    case 'R':
    case 'C': return 'R';
    case 'T': return 'M';
    case 'U': return 'U';
    default: return 'M';
  }
}

function parseBranchTrack(track) {
  const text = String(track || '');
  const result = { ahead: 0, behind: 0 };
  const ahead = /ahead (\d+)/.exec(text);
  const behind = /behind (\d+)/.exec(text);
  if (ahead) result.ahead = parseInt(ahead[1], 10) || 0;
  if (behind) result.behind = parseInt(behind[1], 10) || 0;
  return result;
}

async function listBranches(root) {
  let out = '';
  try {
    out = await git(root, [
      'for-each-ref', 'refs/heads', '--sort=-committerdate',
      '--format=%(refname:short)%1f%(objectname:short)%1f%(HEAD)%1f%(upstream:short)%1f%(upstream:track)%1f%(committerdate:unix)'
    ]);
  } catch (e) {
    return [];
  }

  return out.split('\n').filter(Boolean).map(function(line) {
    const parts = line.split('\x1f');
    const track = parseBranchTrack(parts[4]);
    return {
      name: parts[0],
      shortHash: parts[1],
      current: parts[2] === '*',
      upstream: parts[3] || '',
      ahead: track.ahead,
      behind: track.behind,
      timestamp: parseInt(parts[5], 10) || 0
    };
  });
}

function remoteWebInfo(url) {
  const raw = String(url || '').trim();
  if (!raw) return { web: '', provider: '', host: '' };

  let host = '';
  let pathPart = '';
  const scp = /^[\w.-]+@([^:]+):(.+)$/.exec(raw);
  if (scp) {
    host = scp[1];
    pathPart = scp[2];
  } else {
    try {
      const parsed = new URL(raw);
      host = parsed.hostname;
      pathPart = parsed.pathname;
    } catch (e) {
      const match = /^(?:ssh|git|https?):\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(raw);
      if (match) {
        host = match[1];
        pathPart = match[2];
      }
    }
  }

  if (!host) return { web: '', provider: '', host: '' };
  const cleanPath = String(pathPart || '').replace(/^\/+/, '').replace(/\.git$/i, '');
  const provider = host.indexOf('github.com') !== -1 ? 'github' :
    host.indexOf('gitlab') !== -1 ? 'gitlab' :
      host.indexOf('bitbucket') !== -1 ? 'bitbucket' : '';
  return {
    web: cleanPath ? 'https://' + host + '/' + cleanPath : 'https://' + host,
    provider: provider,
    host: host
  };
}

async function detectOperation(root) {
  let gitDir = '';
  try {
    gitDir = String(await git(root, ['rev-parse', '--git-dir'])).trim();
  } catch (e) {
    return null;
  }
  if (!gitDir) return null;
  const dir = path.isAbsolute(gitDir) ? gitDir : path.resolve(root, gitDir);
  const exists = function(name) {
    try { return fs.existsSync(path.join(dir, name)); } catch (e) { return false; }
  };
  if (exists('rebase-merge') || exists('rebase-apply')) return 'rebase';
  if (exists('MERGE_HEAD')) return 'merge';
  if (exists('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (exists('REVERT_HEAD')) return 'revert';
  return null;
}

async function collectStatus(project) {
  const info = await repoInfo(project);
  const root = info.root;

  const results = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '-uall', '-z']),
    git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(function() { return ''; }),
    git(root, ['remote']).catch(function() { return ''; }),
    (cachedGitVersion !== null
      ? Promise.resolve(cachedGitVersion)
      : git(root, ['--version']).then(function(out) {
        cachedGitVersion = String(out || '');
        return cachedGitVersion;
      }).catch(function() { return ''; })),
    detectOperation(root)
  ]);

  const statusOut = results[0];
  const symRef = String(results[1] || '').trim();
  const remoteNames = String(results[2] || '').split('\n').map(function(x) { return x.trim(); }).filter(Boolean);
  const versionOut = String(results[3] || '').trim();
  const operation = results[4] || null;

  const parsed = parseStatusV2(statusOut);
  const headers = parsed.headers;
  const hasRecords = parsed.records.length > 0;

  const numstat = hasRecords
    ? await Promise.all([
      git(root, ['diff', '--numstat', '--no-color']).catch(function() { return ''; }),
      git(root, ['diff', '--cached', '--numstat', '--no-color']).catch(function() { return ''; })
    ])
    : ['', ''];
  const workStats = parseNumstat(numstat[0]);
  const stagedStats = parseNumstat(numstat[1]);

  const files = [];
  let conflictCount = 0;

  parsed.records.forEach(function(record) {
    if (record.kind === '?') {
      files.push({
        path: record.path,
        status: '?',
        staged: false,
        untracked: true,
        conflict: false,
        add: 0,
        del: 0,
        binary: false
      });
      return;
    }
    if (record.kind === 'u') {
      conflictCount += 1;
      files.push({
        path: record.path,
        status: 'U',
        staged: false,
        untracked: false,
        conflict: true,
        add: 0,
        del: 0,
        binary: false
      });
      return;
    }

    const x = record.xy.charAt(0);
    const y = record.xy.charAt(1);
    if (x !== '.') {
      const stats = statsFor(stagedStats, record.path);
      files.push({
        path: record.path,
        status: mapStatusChar(x),
        staged: true,
        untracked: false,
        conflict: false,
        add: stats.add,
        del: stats.del,
        binary: stats.binary
      });
    }
    if (y !== '.') {
      const stats = statsFor(workStats, record.path);
      files.push({
        path: record.path,
        status: mapStatusChar(y),
        staged: false,
        untracked: false,
        conflict: false,
        add: stats.add,
        del: stats.del,
        binary: stats.binary
      });
    }
  });

  files.sort(function(a, b) {
    if (a.staged !== b.staged) return a.staged ? -1 : 1;
    if (a.untracked !== b.untracked) return a.untracked ? 1 : -1;
    return a.path.localeCompare(b.path, 'ru');
  });
  files.forEach(function(file) {
    file.openPath = repoPathToProjectRel(file.path, info);
  });

  const branchHead = headers['branch.head'] || symRef || '';
  const detached = branchHead === '(detached)' || (!symRef && !!headers['branch.head']);
  const oid = headers['branch.oid'] || '';
  const hasCommits = !!oid && oid !== '(initial)';
  const upstream = headers['branch.upstream'] || '';
  const ab = /^\+(\d+)\s+-(\d+)$/.exec(headers['branch.ab'] || '');
  const ahead = ab ? parseInt(ab[1], 10) || 0 : 0;
  const behind = ab ? parseInt(ab[2], 10) || 0 : 0;

  let remote = null;
  if (remoteNames.length) {
    const upstreamRemote = upstream ? upstream.slice(0, upstream.indexOf('/') === -1 ? upstream.length : upstream.indexOf('/')) : '';
    const remoteName = remoteNames.indexOf(upstreamRemote) !== -1 ? upstreamRemote :
      (remoteNames.indexOf('origin') !== -1 ? 'origin' : remoteNames[0]);
    let remoteUrl = '';
    try {
      remoteUrl = String(await git(root, ['remote', 'get-url', remoteName])).trim();
    } catch (e) { /* remote без URL — работаем как с локальным */ }
    const web = remoteWebInfo(remoteUrl);
    remote = {
      name: remoteName,
      url: remoteUrl,
      web: web.web,
      provider: web.provider,
      host: web.host
    };
  }

  const branches = await listBranches(root);
  const unique = new Set(files.map(function(f) { return f.path; }));

  return {
    state: 'ok',
    folderPath: info.folder,
    root: root,
    repoName: info.repoName,
    branch: detached ? '' : branchHead,
    detached: detached,
    head: hasCommits ? oid : '',
    shortHead: hasCommits ? oid.slice(0, 7) : '',
    hasCommits: hasCommits,
    upstream: upstream,
    ahead: ahead,
    behind: behind,
    operation: operation,
    gitVersion: versionOut.replace(/^git version\s+/i, ''),
    remote: remote,
    remotes: remoteNames,
    branches: branches,
    files: files,
    conflicts: files.filter(function(f) { return f.conflict; }).map(function(f) { return f.path; }),
    counts: {
      files: unique.size,
      staged: files.filter(function(f) { return f.staged; }).length,
      unstaged: files.filter(function(f) { return !f.staged && !f.untracked && !f.conflict; }).length,
      untracked: files.filter(function(f) { return f.untracked; }).length,
      conflicts: conflictCount
    },
    clean: files.length === 0
  };
}

// ==================== обработчики ====================

function stateResponse(err, project) {
  const payload = {
    state: (err && err.state) || 'error',
    message: err instanceof GitStateError ? err.message : backend.translateError('GIT_READ_FAILED'),
    code: err instanceof GitStateError ? err.code : 'GIT_READ_FAILED',
    params: {},
    folderPath: project && project.folder_path ? project.folder_path : ''
  };
  if (err && !(err instanceof GitStateError) && (err.stderr !== undefined || err.code)) {
    payload.detail = cleanGitMessage(err);
  }
  return payload;
}

function action(handler) {
  return async function(req, res) {
    let project = null;
    try {
      project = getProject(req);
      if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
      const info = await repoInfo(project);
      await handler(req, res, project, info);
    } catch (err) {
      if (!(err instanceof GitStateError)) console.error('git action error:', err && err.message);
      const wrapped = toGitBackendError(err);
      backend.sendCaughtError(res, wrapped, { log: false });
    }
  };
}

async function getStatus(req, res) {
  let project = null;
  try {
    project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    const data = await collectStatus(project);
    res.json(data);
  } catch (err) {
    if (!(err instanceof GitStateError)) console.error('git status error:', err && err.message);
    res.json(stateResponse(err, project));
  }
}

function hasHead(root) {
  return git(root, ['rev-parse', '--verify', '-q', 'HEAD'])
    .then(function(out) { return !!String(out || '').trim(); })
    .catch(function() { return false; });
}

async function readLog(root, limit, skip) {
  const count = limit + 1;
  const headerOut = await git(root, [
    'log', '-n', String(count), '--skip=' + String(skip),
    '--no-color', '--date=iso-strict',
    '--pretty=format:%x1e%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%at%x1f%D%x1f%P%x1f%s'
  ]);
  const statsOut = await git(root, [
    'log', '-n', String(count), '--skip=' + String(skip),
    '--no-color', '--numstat', '--pretty=format:%x1e%H'
  ]).catch(function() { return ''; });

  const statsByHash = new Map();
  String(statsOut || '').split('\x1e').forEach(function(chunk) {
    if (!chunk) return;
    const lines = chunk.split('\n');
    const hash = (lines.shift() || '').trim();
    if (!hash) return;
    let add = 0;
    let del = 0;
    let fileCount = 0;
    let binary = 0;
    lines.forEach(function(line) {
      const match = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (!match) return;
      fileCount += 1;
      if (match[1] === '-' || match[2] === '-') {
        binary += 1;
        return;
      }
      add += parseInt(match[1], 10) || 0;
      del += parseInt(match[2], 10) || 0;
    });
    statsByHash.set(hash, { add: add, del: del, files: fileCount, binary: binary });
  });

  const commits = String(headerOut || '').split('\x1e').filter(Boolean).map(function(chunk) {
    const parts = chunk.split('\x1f');
    const hash = parts[0] || '';
    const refsRaw = parts[6] || '';
    const refs = refsRaw.split(',').map(function(x) { return x.trim(); }).filter(Boolean);
    const tags = refs.filter(function(ref) { return ref.indexOf('tag: ') === 0; })
      .map(function(ref) { return ref.slice(5).trim(); });
    const stat = statsByHash.get(hash) || { add: 0, del: 0, files: 0, binary: 0 };
    const parents = (parts[7] || '').split(' ').filter(Boolean);
    const headRef = refs.some(function(ref) { return ref === 'HEAD' || ref.indexOf('HEAD -> ') === 0; });
    return {
      hash: hash,
      shortHash: parts[1] || hash.slice(0, 7),
      author: parts[2] || '',
      email: parts[3] || '',
      date: parts[4] || '',
      timestamp: parseInt(parts[5], 10) || 0,
      refs: refs,
      tags: tags,
      branches: refs.filter(function(ref) { return ref.indexOf('tag: ') !== 0 && ref.indexOf('HEAD') !== 0; }),
      isHead: headRef,
      isMerge: parents.length > 1,
      parents: parents,
      message: parts.slice(8).join('\x1f') || '',
      additions: stat.add,
      deletions: stat.del,
      filesCount: stat.files,
      binaryFiles: stat.binary
    };
  });

  return { commits: commits, hasMore: commits.length > limit };
}

async function getLog(req, res) {
  try {
    const project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    const info = await repoInfo(project);

    const limit = Math.min(MAX_LOG_LIMIT, Math.max(1, parseInt(req.query.limit, 10) || DEFAULT_LOG_LIMIT));
    const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
    const query = String(req.query.q || '').trim().slice(0, 120);

    if (!(await hasHead(info.root))) {
      return res.json({ state: 'empty', commits: [], hasMore: false, root: info.root });
    }

    if (query) {
      const data = await readLog(info.root, 300, 0);
      const needle = query.toLowerCase();
      const filtered = data.commits.filter(function(commit) {
        const text = (String(commit.message || '') + ' ' +
          String(commit.author || '') + ' ' +
          (commit.tags || []).join(' ')).toLowerCase();
        return text.indexOf(needle) !== -1 ||
          String(commit.hash || '').toLowerCase().indexOf(needle) === 0 ||
          String(commit.shortHash || '').toLowerCase().indexOf(needle) === 0;
      });
      return res.json({
        state: 'ok',
        commits: filtered.slice(0, limit),
        hasMore: filtered.length > limit,
        total: filtered.length,
        root: info.root
      });
    }

    const data = await readLog(info.root, limit, skip);
    res.json({ state: 'ok', commits: data.commits.slice(0, limit), hasMore: data.hasMore, root: info.root });
  } catch (err) {
    if (!(err instanceof GitStateError)) console.error('git log error:', err && err.message);
    const wrapped = toGitBackendError(err);
    res.status(backend.getStatusCode(wrapped)).json(Object.assign(backend.toErrorBody(wrapped), { state: (err && err.state) || 'error' }));
  }
}

async function getCommit(req, res) {
  try {
    const project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    const info = await repoInfo(project);
    const hash = String(req.params.hash || '').trim();
    if (!/^[0-9a-f]{4,40}$/i.test(hash)) return backend.sendErrorCode(res, 'GIT_INVALID_HASH', {}, { field: 'hash' });

    const show = await git(info.root, [
      'show', '-s', '--no-color', '--date=iso-strict',
      '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%at%x1f%D%x1f%P%x1f%B',
      hash
    ]).catch(function() { return ''; });
    if (!show) return backend.sendErrorCode(res, 'GIT_COMMIT_NOT_FOUND');

    const parts = show.split('\x1f');
    const refsRaw = parts[6] || '';
    const refs = refsRaw.split(',').map(function(x) { return x.trim(); }).filter(Boolean);
    const parents = (parts[7] || '').split(' ').filter(Boolean);
    const body = parts.slice(8).join('\x1f').replace(/\s+$/, '');
    const subject = body.split('\n')[0] || '';

    const nameStatus = await git(info.root, [
      'show', '--no-color', '--name-status', '--format=', '--find-renames', '-M', hash
    ]).catch(function() { return ''; });
    const numstat = await git(info.root, [
      'show', '--no-color', '--numstat', '--format=', '--find-renames', '-M', hash
    ]).catch(function() { return ''; });

    const statsMap = parseNumstat(numstat);
    const files = [];
    String(nameStatus || '').split('\n').forEach(function(line) {
      if (!line) return;
      const cols = line.split('\t');
      if (cols.length < 2) return;
      const code = cols[0].charAt(0);
      const filePath = cols[cols.length - 1];
      const stats = statsFor(statsMap, filePath);
      files.push({
        status: mapStatusChar(code),
        rawStatus: code,
        path: filePath,
        add: stats.add,
        del: stats.del,
        binary: stats.binary,
        openPath: repoPathToProjectRel(filePath, info)
      });
    });
    // Если name-status не дал строк (например, merge без изменений),
    // используем numstat как источник имён.
    if (!files.length) {
      statsMap.forEach(function(stats, filePath) {
        files.push({
          status: 'M',
          rawStatus: 'M',
          path: filePath,
          add: stats.add,
          del: stats.del,
          binary: stats.binary,
          openPath: repoPathToProjectRel(filePath, info)
        });
      });
    }

    res.json({
      commit: {
        hash: parts[0] || hash,
        shortHash: parts[1] || hash.slice(0, 7),
        author: parts[2] || '',
        email: parts[3] || '',
        date: parts[4] || '',
        timestamp: parseInt(parts[5], 10) || 0,
        refs: refs,
        tags: refs.filter(function(ref) { return ref.indexOf('tag: ') === 0; })
          .map(function(ref) { return ref.slice(5).trim(); }),
        isMerge: parents.length > 1,
        subject: subject,
        body: body,
        files: files
      }
    });
  } catch (err) {
    if (!(err instanceof GitStateError)) console.error('git commit error:', err && err.message);
    const wrapped = toGitBackendError(err);
    backend.sendCaughtError(res, wrapped, { log: false });
  }
}

function makeSyntheticDiff(absPath, repoPath) {
  let stat;
  try { stat = fs.statSync(absPath); } catch (e) { return { note: backend.t('errors-git:note.file_not_found') }; }
  if (!stat.isFile()) return { note: backend.t('errors-git:note.not_file') };
  if (stat.size > MAX_DIFF_BYTES) {
    return { note: backend.t('errors-git:note.too_large', { sizeKb: Math.round(stat.size / 1024) }) };
  }
  let buffer;
  try { buffer = fs.readFileSync(absPath); } catch (e) { return { note: backend.t('errors-git:note.unreadable') }; }
  if (buffer.indexOf(0) !== -1) {
    return { binary: true, note: backend.t('errors-git:note.binary') };
  }
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const limit = 400;
  const shown = lines.slice(0, limit);
  const body = shown.map(function(line) { return '+' + line; }).join('\n');
  return {
    diff: '@@ -0,0 +1,' + lines.length + ' @@\n' + body,
    untracked: true,
    truncated: lines.length > limit,
    note: lines.length > limit ? backend.t('errors-git:note.truncated', { limit: limit, total: lines.length }) : '',
    path: repoPath
  };
}

// Diff одного файла в конкретном коммите: для обычных коммитов — git show,
// для merge-коммитов — diff с первым родителем. Путь приходит из списка
// файлов коммита и проверяется так же, как в getDiff.
async function getCommitDiff(req, res) {
  try {
    const project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    const info = await repoInfo(project);

    const hash = String(req.query.hash || '').trim();
    if (!/^[0-9a-f]{4,40}$/i.test(hash)) return backend.sendErrorCode(res, 'GIT_INVALID_HASH', {}, { field: 'hash' });
    const safePath = sanitizeRepoPath(req.query.path);
    if (!safePath) return backend.sendErrorCode(res, 'FS_INVALID_PATH');

    const full = String(await git(info.root, ['rev-parse', '--verify', hash + '^{commit}'])
      .catch(function() { return ''; })).trim();
    if (!full) return backend.sendErrorCode(res, 'GIT_COMMIT_NOT_FOUND');

    const parentsLine = String(await git(info.root, ['rev-list', '--parents', '-n', '1', full])).trim();
    const parents = parentsLine.split(/\s+/).filter(Boolean).slice(1);

    const base = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '-U3', '-M'];
    const args = parents.length > 1
      ? ['diff'].concat(base, [parents[0], full, '--', safePath])
      : ['show', '--format=', '--root'].concat(base, [full, '--', safePath]);

    const raw = await git(info.root, args);

    if (!raw.trim()) {
      return res.json({ diff: '', note: backend.t('errors-git:note.no_commit_changes'), path: safePath, hash: full });
    }
    if (/^Binary files /m.test(raw) || /^GIT binary patch$/m.test(raw)) {
      return res.json({ binary: true, note: backend.t('errors-git:note.binary'), path: safePath, hash: full });
    }

    res.json({ diff: raw, path: safePath, hash: full });
  } catch (err) {
    if (!(err instanceof GitStateError)) console.error('git commit diff error:', err && err.message);
    const wrapped = toGitBackendError(err);
    backend.sendCaughtError(res, wrapped, { log: false });
  }
}

async function getDiff(req, res) {
  try {
    const project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    const info = await repoInfo(project);

    const safePath = sanitizeRepoPath(req.query.path);
    if (!safePath) return backend.sendErrorCode(res, 'FS_INVALID_PATH');
    const staged = req.query.staged === '1' || req.query.staged === 'true';

    const args = ['diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '-U3'];
    if (staged) args.push('--cached');
    args.push('--', safePath);

    let raw = '';
    try {
      raw = await git(info.root, args);
    } catch (err) {
      return backend.sendErrorCode(res, 'GIT_FAILED', {}, { detail: cleanGitMessage(err) });
    }

    if (!raw.trim()) {
      const untracked = await git(info.root, ['ls-files', '--others', '--exclude-standard', '--', safePath])
        .then(function(out) { return !!String(out || '').trim(); })
        .catch(function() { return false; });
      if (untracked && !staged) {
        const abs = path.resolve(info.root, safePath);
        if (!isInside(info.root, abs)) return backend.sendErrorCode(res, 'FS_INVALID_PATH');
        return res.json(makeSyntheticDiff(abs, safePath));
      }
      return res.json({ diff: '', note: staged ? backend.t('errors-git:note.no_staged_changes') : backend.t('errors-git:note.no_working_changes') });
    }

    if (/^Binary files /m.test(raw) || /^GIT binary patch$/m.test(raw)) {
      return res.json({ binary: true, note: backend.t('errors-git:note.binary'), path: safePath });
    }

    res.json({ diff: raw, path: safePath, staged: staged });
  } catch (err) {
    if (!(err instanceof GitStateError)) console.error('git diff error:', err && err.message);
    const wrapped = toGitBackendError(err);
    backend.sendCaughtError(res, wrapped, { log: false });
  }
}

const stageFile = action(async function(req, res, project, info) {
  const all = req.body && req.body.all === true;
  const paths = sanitizeRepoPaths(req.body ? (req.body.paths || req.body.path) : null);
  if (!all && !paths.length) return backend.sendErrorCode(res, 'GIT_FILE_NOT_SELECTED');

  const args = ['add', '-A', '--'];
  if (all) args.push('.');
  else args.push.apply(args, paths);
  await git(info.root, args);
  res.json({ message: backend.t(all ? 'events-git:action.stagedAll' : 'events-git:action.stagedFile') });
});

const unstageFile = action(async function(req, res, project, info) {
  const all = req.body && req.body.all === true;
  const paths = sanitizeRepoPaths(req.body ? (req.body.paths || req.body.path) : null);
  if (!all && !paths.length) return backend.sendErrorCode(res, 'GIT_FILE_NOT_SELECTED');

  try {
    if (all) {
      await git(info.root, ['reset', '-q']);
    } else {
      await git(info.root, ['restore', '--staged', '--'].concat(paths));
    }
  } catch (err) {
    // На пустом репозитории HEAD ещё нет — снимаем файлы с индекса вручную.
    if (all) {
      await git(info.root, ['rm', '-r', '--cached', '--ignore-unmatch', '-q', '--', '.']);
    } else {
      await git(info.root, ['rm', '--cached', '--ignore-unmatch', '-q', '--'].concat(paths));
    }
  }
  res.json({ message: backend.t(all ? 'events-git:action.unstagedAll' : 'events-git:action.unstagedFile') });
});

// Отмена изменений в выбранных файлах: подготовленные возвращаются к HEAD,
// новые файлы удаляются с диска. Пути приходят из status и проверяются на выход
// за пределы репозитория.
const discardChanges = action(async function(req, res, project, info) {
  const paths = sanitizeRepoPaths(req.body ? (req.body.paths || req.body.path) : null);
  if (!paths.length) return backend.sendErrorCode(res, 'GIT_FILE_NOT_SELECTED');

  const hasCommits = await hasHead(info.root);
  // Windows ограничивает длину командной строки, поэтому большие наборы
  // (например, «Отменить все» в репозитории на 16 000 файлов) режем на пачки.
  const CHUNK = 100;
  const chunks = [];
  for (let i = 0; i < paths.length; i += CHUNK) chunks.push(paths.slice(i, i + CHUNK));

  // Что лежит в HEAD — то можно восстановить. Остальное (новые файлы)
  // придётся удалить с диска. Считаем это до любых изменений индекса.
  const inHead = new Set();
  if (hasCommits) {
    for (const part of chunks) {
      const out = await git(info.root, ['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--'].concat(part))
        .catch(function() { return ''; });
      String(out || '').split('\0').filter(Boolean).forEach(function(p) { inHead.add(p); });
    }
  }

  const restorePaths = paths.filter(function(p) { return inHead.has(p); });
  const removePaths = paths.filter(function(p) { return !inHead.has(p); });

  // checkout HEAD обновляет и индекс, и рабочее дерево: снимает подготовку
  // и возвращает файл к последнему коммиту.
  for (let i = 0; i < restorePaths.length; i += CHUNK) {
    await git(info.root, ['checkout', 'HEAD', '--'].concat(restorePaths.slice(i, i + CHUNK)));
  }

  // Новые файлы убираем из индекса (если попали туда) и удаляем с диска.
  for (let i = 0; i < removePaths.length; i += CHUNK) {
    await git(info.root, ['rm', '--cached', '--ignore-unmatch', '-q', '--'].concat(removePaths.slice(i, i + CHUNK)))
      .catch(function() { /* на пустом репозитории индекса может не быть */ });
  }

  for (const rel of removePaths) {
    const abs = path.resolve(info.root, rel);
    if (!isInside(info.root, abs)) continue;
    try {
      await fs.promises.rm(abs, { force: true });
    } catch (e) {
      // Файла уже нет — отменять нечего.
    }
  }

  res.json({ message: backend.t('events-git:action.discarded') });
});

const commit = action(async function(req, res, project, info) {
  const message = String((req.body && req.body.message) || '').trim().slice(0, 5000);
  if (!message) return backend.sendErrorCode(res, 'GIT_COMMIT_MESSAGE_REQUIRED', {}, { field: 'message' });

  try {
    await git(info.root, ['commit', '-m', message], gitOptionsWithAuthor());
  } catch (err) {
    if (isAuthorIdentityError(err)) {
      return backend.sendErrorCode(res, 'GIT_AUTHOR_MISSING');
    }
    throw err;
  }
  res.json({ message: backend.t('events-git:action.committed') });
});

const fetchRemote = action(async function(req, res, project, info) {
  const remotes = String(await git(info.root, ['remote'])).split('\n').filter(Boolean);
  if (!remotes.length) return backend.sendErrorCode(res, 'GIT_REMOTE_NOT_CONFIGURED');

  await git(info.root, ['fetch', '--prune'], { timeout: NETWORK_TIMEOUT });
  res.json({ message: backend.t('events-git:action.fetched') });
});

const pullRemote = action(async function(req, res, project, info) {
  const upstream = await currentUpstream(info.root);
  if (!upstream) return backend.sendErrorCode(res, 'GIT_NO_UPSTREAM');

  await git(info.root, ['pull', '--ff-only'], { timeout: NETWORK_TIMEOUT });
  res.json({ message: backend.t('events-git:action.pulled') });
});

const pushRemote = action(async function(req, res, project, info) {
  const upstream = await currentUpstream(info.root);
  let args = ['push'];
  if (!upstream) {
    const remotes = String(await git(info.root, ['remote'])).split('\n').filter(Boolean);
    if (!remotes.length) return backend.sendErrorCode(res, 'GIT_REMOTE_NOT_CONFIGURED');
    const branch = String(await git(info.root, ['symbolic-ref', '--short', '-q', 'HEAD'])).trim();
    if (!branch) return backend.sendErrorCode(res, 'GIT_DETACHED_HEAD');
    const remoteName = remotes.indexOf('origin') !== -1 ? 'origin' : remotes[0];
    args = ['push', '-u', remoteName, branch];
  }

  await git(info.root, args, { timeout: NETWORK_TIMEOUT });
  res.json({ message: backend.t('events-git:action.pushed') });
});

// Отмена последнего коммита: изменения возвращаются в рабочую папку
// (mixed reset), чтобы их можно было снова подготовить и закоммитить.
const undoCommit = action(async function(req, res, project, info) {
  const hash = String((req.body && req.body.hash) || '').trim();
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) return backend.sendErrorCode(res, 'GIT_INVALID_HASH', {}, { field: 'hash' });
  if (!(await hasHead(info.root))) return backend.sendErrorCode(res, 'GIT_NO_COMMITS');

  const operation = await detectOperation(info.root);
  if (operation) return backend.sendErrorCode(res, 'GIT_UNDO_IN_PROGRESS');

  const head = String(await git(info.root, ['rev-parse', 'HEAD'])).trim().toLowerCase();
  if (!head.startsWith(hash.toLowerCase())) return backend.sendErrorCode(res, 'GIT_UNDO_NOT_HEAD');

  const parentsLine = String(await git(info.root, ['rev-list', '--parents', '-n', '1', 'HEAD'])).trim();
  const parentCount = parentsLine.split(/\s+/).filter(Boolean).length - 1;
  if (parentCount > 0) {
    await git(info.root, ['reset', '--mixed', 'HEAD~1']);
  } else {
    // Первый коммит: удаляем ссылку и очищаем индекс, файлы остаются на диске.
    await git(info.root, ['update-ref', '-d', 'HEAD']);
    await git(info.root, ['read-tree', '--empty']);
  }
  res.json({ message: backend.t('events-git:action.commitUndone') });
});

// Отмена коммита создаёт новый обратный коммит и не переписывает историю.
// При конфликтах git оставляет состояние revert — его можно завершить или
// прервать через существующие действия вкладки Git.
const revertCommit = action(async function(req, res, project, info) {
  const hash = String((req.body && req.body.hash) || '').trim();
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) return backend.sendErrorCode(res, 'GIT_INVALID_HASH', {}, { field: 'hash' });
  if (!(await hasHead(info.root))) return backend.sendErrorCode(res, 'GIT_NO_COMMITS');

  const revertOpts = gitOptionsWithAuthor();
  try {
    await git(info.root, ['revert', '--no-edit', hash], revertOpts);
  } catch (err) {
    if (isAuthorIdentityError(err)) return backend.sendErrorCode(res, 'GIT_AUTHOR_MISSING');
    throw err;
  }
  res.json({ message: backend.t('events-git:action.reverted') });
});

async function currentUpstream(root) {
  try {
    const out = String(await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).trim();
    return out || '';
  } catch (e) {
    return '';
  }
}

async function validateBranchName(root, name) {
  const value = String(name || '').trim();
  if (!value || value.length > 200) return null;
  try {
    const out = String(await git(root, ['check-ref-format', '--branch', value])).trim();
    return out || null;
  } catch (e) {
    return null;
  }
}

const switchBranch = action(async function(req, res, project, info) {
  const branch = await validateBranchName(info.root, req.body && req.body.branch);
  if (!branch) return backend.sendErrorCode(res, 'GIT_INVALID_BRANCH', {}, { field: 'branch' });

  const current = String(await git(info.root, ['symbolic-ref', '--short', '-q', 'HEAD'])).trim();
  if (current === branch) return res.json({ message: backend.t('events-git:action.branchAlreadyActive'), branch: branch });

  const dirty = String(await git(info.root, ['status', '--porcelain'])).trim() !== '';
  const useStash = !!(req.body && req.body.stash) && dirty;
  let stashed = false;

  if (useStash) {
    try {
      await git(info.root, ['stash', 'push', '-u', '-m', 'NeX Hub: auto-stash before switching to ' + branch]);
      stashed = true;
    } catch (err) {
      return backend.sendErrorCode(res, 'GIT_STASH_FAILED', {}, { detail: cleanGitMessage(err) });
    }
  }

  try {
    try {
      await git(info.root, ['switch', branch]);
    } catch (err) {
      if (/not a git command/i.test(err.message)) {
        await git(info.root, ['checkout', branch]);
      } else {
        throw err;
      }
    }
  } catch (err) {
    if (stashed) {
      try { await git(info.root, ['stash', 'pop']); } catch (e) { /* остаётся в stash */ }
    }
    return backend.sendErrorCode(res, 'GIT_FAILED', {}, { detail: cleanGitMessage(err) });
  }

  if (stashed) {
    try {
      await git(info.root, ['stash', 'pop']);
    } catch (err) {
      return res.json({
        message: backend.t('events-git:action.branchSwitchedStash', { branch: branch }),
        branch: branch,
        warn: true,
        stashConflict: true
      });
    }
    return res.json({ message: backend.t('events-git:action.branchSwitchedStashRestored', { branch: branch }), branch: branch });
  }

  res.json({ message: backend.t('events-git:action.branchSwitched', { branch: branch }), branch: branch });
});

const createBranch = action(async function(req, res, project, info) {
  const branch = await validateBranchName(info.root, req.body && req.body.branch);
  if (!branch) return backend.sendErrorCode(res, 'GIT_INVALID_BRANCH', {}, { field: 'branch' });

  try {
    await git(info.root, ['switch', '-c', branch]);
  } catch (err) {
    if (/not a git command/i.test(err.message)) {
      await git(info.root, ['checkout', '-b', branch]);
    } else {
      throw err;
    }
  }
  res.json({ message: backend.t('events-git:action.branchCreated', { branch: branch }), branch: branch });
});

const remoteBranches = action(async function(req, res, project, info) {
  const out = await git(info.root, [
    'for-each-ref', 'refs/remotes', '--sort=-committerdate',
    '--format=%(refname:short)%1f%(objectname:short)%1f%(committerdate:unix)'
  ]);
  const branches = out.split('\n').filter(Boolean).filter(function(line) {
    return line.indexOf('/HEAD\x1f') === -1;
  }).map(function(line) {
    const parts = line.split('\x1f');
    return { name: parts[0], shortHash: parts[1], timestamp: parseInt(parts[2], 10) || 0 };
  });
  res.json({ branches: branches });
});

const listTags = action(async function(req, res, project, info) {
  const out = await git(info.root, [
    'for-each-ref', 'refs/tags', '--sort=-creatordate',
    '--format=%(refname:short)%1f%(objectname:short)%1f%(creatordate:unix)%1f%(subject)'
  ]);
  const tags = out.split('\n').filter(Boolean).map(function(line) {
    const parts = line.split('\x1f');
    return {
      name: parts[0],
      shortHash: parts[1],
      timestamp: parseInt(parts[2], 10) || 0,
      subject: parts.slice(3).join('\x1f') || ''
    };
  });
  res.json({ tags: tags });
});

const abortOperation = action(async function(req, res, project, info) {
  const op = String((req.body && req.body.operation) || '').trim();
  if (['merge', 'rebase', 'cherry-pick', 'revert'].indexOf(op) === -1) {
    return backend.sendErrorCode(res, 'GIT_UNKNOWN_OPERATION', {}, { field: 'operation' });
  }
  await git(info.root, [op, '--abort']);
  res.json({ message: backend.t('events-git:action.operationAborted') });
});

const continueOperation = action(async function(req, res, project, info) {
  const op = String((req.body && req.body.operation) || '').trim();
  if (['merge', 'rebase', 'cherry-pick', 'revert'].indexOf(op) === -1) {
    return backend.sendErrorCode(res, 'GIT_UNKNOWN_OPERATION', {}, { field: 'operation' });
  }

  const conflicts = await git(info.root, ['diff', '--name-only', '--diff-filter=U']).catch(function() { return ''; });
  if (String(conflicts || '').trim()) {
    return backend.sendErrorCode(res, 'GIT_CONFLICTS_UNRESOLVED');
  }

  try {
    await git(info.root, ['-c', 'core.editor=true', op, '--continue'], gitOptionsWithAuthor({ timeout: NETWORK_TIMEOUT }));
  } catch (err) {
    if (isAuthorIdentityError(err)) return backend.sendErrorCode(res, 'GIT_AUTHOR_MISSING');
    throw err;
  }
  res.json({ message: backend.t('events-git:action.operationCompleted') });
});

async function initializeRepository(req, res) {
  try {
    const project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    if (!project.folder_path) return backend.sendErrorCode(res, 'GIT_NO_FOLDER');
    const folder = path.resolve(project.folder_path);
    if (!(await folderExists(folder))) return backend.sendErrorCode(res, 'GIT_INVALID_FOLDER');

    let output = '';
    try {
      output = String(await git(folder, ['rev-parse', '--show-toplevel'])).trim();
    } catch (err) {
      if (err.code === 'GIT_MISSING') return backend.sendErrorCode(res, 'GIT_MISSING');
      if (!/not a git repository/i.test(err.message)) throw err;
    }
    if (output) return res.json({ message: backend.t('events-git:action.repoExists'), root: output });

    await git(folder, ['init']);
    res.json({ message: backend.t('events-git:action.repoInitialized') });
  } catch (err) {
    console.error('git init error:', err && err.message);
    backend.sendErrorCode(res, 'GIT_FAILED', {}, { detail: cleanGitMessage(err) });
  }
}

// Git проверяет владельца корня репозитория, а не папки проекта.
// Поэтому ищем корень вверх по дереву и добавляем в safe.directory оба пути.
function findRepoRoot(folder) {
  let dir = path.resolve(folder);
  for (let i = 0; i < 64; i++) {
    try {
      if (fs.existsSync(path.join(dir, '.git'))) return dir;
    } catch (e) { /* нет доступа — идём выше */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '';
}

async function trustDirectory(req, res) {
  try {
    const project = getProject(req);
    if (!project) return backend.sendErrorCode(res, 'PROJECT_NOT_FOUND');
    if (!project.folder_path) return backend.sendErrorCode(res, 'GIT_NO_FOLDER');
    const folder = path.resolve(project.folder_path);

    const targets = [folder];
    const root = findRepoRoot(folder);
    if (root && path.resolve(root) !== folder) targets.push(path.resolve(root));

    for (const target of targets) {
      await git(folder, ['config', '--global', '--add', 'safe.directory', target.replace(/\\/g, '/')]);
    }
    res.json({
      message: backend.t(targets.length > 1
        ? 'events-git:action.trustedWithRoot'
        : 'events-git:action.trusted')
    });
  } catch (err) {
    console.error('git trust error:', err && err.message);
    backend.sendErrorCode(res, 'GIT_FAILED', {}, { detail: cleanGitMessage(err) });
  }
}

module.exports = {
  getAuthorSettings,
  saveAuthorSettings,
  getStatus,
  getLog,
  getCommit,
  getCommitDiff,
  getDiff,
  stageFile,
  unstageFile,
  discardChanges,
  commit,
  undoCommit,
  fetchRemote,
  pullRemote,
  pushRemote,
  revertCommit,
  switchBranch,
  createBranch,
  remoteBranches,
  listTags,
  abortOperation,
  continueOperation,
  initializeRepository,
  trustDirectory
};
