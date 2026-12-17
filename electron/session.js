const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('./db');
const shells = require('./lib/shells');
const browsers = require('./lib/browsers');
const runner = require('./scripts/runner');
const backend = require('./lib/backend-i18n');

let currentUserId = null;

// ===== Глобальные настройки приложения (app_settings) =====

function getSetting(key) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setSetting(key, value) {
  if (value === null || value === undefined) {
    db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
    return;
  }
  db.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function requireCurrentUser() {
  if (!currentUserId) throw err('AUTH_REQUIRED');
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUserId);
  if (!row) {
    currentUserId = null;
    throw err('AUTH_REQUIRED');
  }
  return row;
}

function normalizeCode(s) {
  return String(s || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

function err(code, params, options) {
  return backend.backendError(code, params || {}, options || {});
}

function deniedPassword(field) {
  return backend.backendError('AUTH_INVALID_PASSWORD', {}, {
    category: 'DENIED',
    status: 400,
    field: field || 'password'
  });
}

/* ============================= Аватар ============================= */

const AVATAR_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
const AVATAR_MAX_BYTES = 8 * 1024 * 1024;

function avatarFilePath(avatar) {
  if (!avatar || typeof avatar !== 'string') return null;
  const marker = '/uploads/avatars/';
  if (avatar.indexOf(marker) !== 0) return null;
  const name = avatar.slice(marker.length);
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) return null;
  return path.join(process.env.UPLOADS_PATH || './uploads', 'avatars', name);
}

function deleteAvatarFile(avatar) {
  const full = avatarFilePath(avatar);
  if (!full) return;
  try {
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch (e) {
    // файл мог быть уже удалён
  }
}

function discardUploadedFiles(files) {
  (Array.isArray(files) ? files : []).forEach(file => {
    const full = file && file.path;
    if (!full) return;
    try {
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } catch (e) {
      // файл мог быть уже удалён
    }
  });
}

function setAvatar({ files } = {}) {
  const current = requireCurrentUser();
  const list = (Array.isArray(files) ? files : []).filter(Boolean);
  const file = list[0];

  if (!file || !file.filename) {
    discardUploadedFiles(list);
    throw err('AUTH_AVATAR_FILE_REQUIRED', {}, { field: 'avatar' });
  }
  if (list.length > 1) discardUploadedFiles(list.slice(1));

  const ext = path.extname(String(file.originalname || file.filename || '')).slice(1).toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();
  const size = Number(file.size) || 0;

  if (!AVATAR_EXTS.has(ext) || (mime && !mime.startsWith('image/'))) {
    discardUploadedFiles([file]);
    throw err('AUTH_AVATAR_TYPES', {}, { field: 'avatar' });
  }
  if (size > AVATAR_MAX_BYTES) {
    discardUploadedFiles([file]);
    throw err('AUTH_AVATAR_TOO_LARGE', {}, { field: 'avatar' });
  }

  const previous = current.avatar;
  const avatar = '/uploads/avatars/' + file.filename;
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, current.id);
  deleteAvatarFile(previous);

  const user = db.prepare(
    'SELECT id, username, avatar, email, created_at FROM users WHERE id = ?'
  ).get(current.id);
  return { user };
}

function removeAvatar() {
  const current = requireCurrentUser();
  db.prepare('UPDATE users SET avatar = NULL WHERE id = ?').run(current.id);
  deleteAvatarFile(current.avatar);

  const user = db.prepare(
    'SELECT id, username, avatar, email, created_at FROM users WHERE id = ?'
  ).get(current.id);
  return { user };
}

function generateRecoveryCode() {
  const raw = crypto.randomBytes(10).toString('hex').toUpperCase();
  const groups = [];
  for (let i = 0; i < raw.length; i += 5) {
    groups.push(raw.slice(i, i + 5));
  }
  return groups.join('-');
}

function listAccounts() {
  return db.prepare(
    'SELECT id, username, avatar, created_at FROM users ORDER BY username COLLATE NOCASE'
  ).all();
}

function getCurrentUser() {
  if (!currentUserId) return null;
  const user = db.prepare(
    'SELECT id, username, avatar, email, created_at FROM users WHERE id = ?'
  ).get(currentUserId);
  if (!user) {
    currentUserId = null;
    return null;
  }
  return user;
}

function createAccount({ username, password } = {}) {
  const name = String(username || '').trim();
  if (!name) throw err('AUTH_LOGIN_EMPTY', {}, { field: 'username' });
  if (!password || String(password).length < 3) {
    throw err('AUTH_PASSWORD_TOO_SHORT', {}, { field: 'password' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(name);
  if (existing) throw err('AUTH_USER_EXISTS', {}, { field: 'username' });

  const passwordHash = bcrypt.hashSync(String(password), 10);
  const recoveryCode = generateRecoveryCode();
  const recoveryHash = bcrypt.hashSync(normalizeCode(recoveryCode), 10);

  const result = db.prepare(
    'INSERT INTO users (username, password_hash, recovery_hash, email) VALUES (?, ?, ?, NULL)'
  ).run(name, passwordHash, recoveryHash);

  currentUserId = Number(result.lastInsertRowid);
  const user = db.prepare('SELECT id, username, avatar FROM users WHERE id = ?').get(currentUserId);

  return { user, recoveryCode };
}

function login({ username, password, remember } = {}) {
  const name = String(username || '').trim();
  if (!name || !password) throw err('AUTH_CREDENTIALS_REQUIRED', {}, {
    fieldErrors: [
      { field: 'username', code: 'AUTH_CREDENTIALS_REQUIRED' },
      { field: 'password', code: 'AUTH_CREDENTIALS_REQUIRED' }
    ]
  });

  const row = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(name);
  if (!row) throw err('AUTH_INVALID_CREDENTIALS');

  const valid = bcrypt.compareSync(String(password), row.password_hash);
  if (!valid) throw err('AUTH_INVALID_CREDENTIALS');

  currentUserId = row.id;
  if (remember) setSetting('remember_user_id', String(row.id));
  else setSetting('remember_user_id', null);

  const user = db.prepare('SELECT id, username, email, avatar FROM users WHERE id = ?').get(row.id);
  return { user };
}

function logout() {
  currentUserId = null;
  setSetting('remember_user_id', null);
}

function resetPassword({ username, recoveryCode, newPassword } = {}) {
  const name = String(username || '').trim();
  if (!name) throw err('AUTH_RECOVERY_LOGIN_REQUIRED', {}, { field: 'username' });
  if (!newPassword || String(newPassword).length < 3) {
    throw err('AUTH_PASSWORD_TOO_SHORT', {}, { field: 'newPassword' });
  }

  const row = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(name);
  if (!row || !row.recovery_hash) throw err('AUTH_INVALID_RECOVERY_CODE', {}, { field: 'recoveryCode' });

  const valid = bcrypt.compareSync(normalizeCode(recoveryCode), row.recovery_hash);
  if (!valid) throw err('AUTH_INVALID_RECOVERY_CODE', {}, { field: 'recoveryCode' });

  const passwordHash = bcrypt.hashSync(String(newPassword), 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, row.id);

  return { ok: true };
}

function changePassword({ currentPassword, newPassword } = {}) {
  if (!currentUserId) throw err('AUTH_REQUIRED');
  if (!newPassword || String(newPassword).length < 3) {
    throw err('AUTH_PASSWORD_TOO_SHORT', {}, { field: 'newPassword' });
  }

  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUserId);
  if (!row) throw err('AUTH_REQUIRED');

  const valid = bcrypt.compareSync(String(currentPassword || ''), row.password_hash);
  if (!valid) throw err('AUTH_INVALID_CURRENT_PASSWORD', {}, { field: 'currentPassword' });

  const passwordHash = bcrypt.hashSync(String(newPassword), 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, row.id);
  return { ok: true };
}

function updateAccount({ id, username, currentPassword, newPassword } = {}) {
  const current = requireCurrentUser();
  const targetId = id === undefined || id === null || id === '' ? current.id : parseInt(id, 10);
  if (!targetId) throw err('AUTH_INVALID_ACCOUNT', {}, { field: 'id' });

  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!row) throw err('AUTH_ACCOUNT_NOT_FOUND');

  const valid = bcrypt.compareSync(String(currentPassword || ''), row.password_hash);
  if (!valid) throw err('AUTH_INVALID_PASSWORD', {}, { field: 'currentPassword' });

  const name = String(username || '').trim();
  if (!name) throw err('AUTH_NAME_REQUIRED', {}, { field: 'username' });
  if (name.length > 64) throw err('AUTH_NAME_TOO_LONG', {}, { field: 'username' });

  const clash = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?').get(name, targetId);
  if (clash) throw err('AUTH_USERNAME_TAKEN', {}, { field: 'username' });

  let passwordHash = row.password_hash;
  if (newPassword !== undefined && newPassword !== null && String(newPassword) !== '') {
    if (String(newPassword).length < 3) throw err('AUTH_PASSWORD_TOO_SHORT', {}, { field: 'newPassword' });
    passwordHash = bcrypt.hashSync(String(newPassword), 10);
  }

  db.prepare('UPDATE users SET username = ?, password_hash = ? WHERE id = ?').run(name, passwordHash, targetId);

  const user = db.prepare('SELECT id, username, avatar, email, created_at FROM users WHERE id = ?').get(targetId);
  return { user };
}

function regenerateRecovery({ password } = {}) {
  if (!currentUserId) throw err('AUTH_REQUIRED');

  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUserId);
  if (!row) throw err('AUTH_REQUIRED');

  const valid = bcrypt.compareSync(String(password || ''), row.password_hash);
  if (!valid) throw err('AUTH_INVALID_PASSWORD', {}, { field: 'password' });

  const recoveryCode = generateRecoveryCode();
  const recoveryHash = bcrypt.hashSync(normalizeCode(recoveryCode), 10);
  db.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').run(recoveryHash, row.id);

  return { recoveryCode };
}

function deleteAccount({ password } = {}) {
  if (!currentUserId) throw err('AUTH_REQUIRED');

  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUserId);
  if (!row) throw err('AUTH_REQUIRED');

  const valid = bcrypt.compareSync(String(password || ''), row.password_hash);
  if (!valid) throw err('AUTH_INVALID_PASSWORD', {}, { field: 'password' });

  db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
  deleteAvatarFile(row.avatar);
  currentUserId = null;
  setSetting('remember_user_id', null);
  return { ok: true };
}

function deleteAccountById({ id, password } = {}) {
  const targetId = parseInt(id, 10);
  if (!targetId) throw err('AUTH_INVALID_ACCOUNT', {}, { field: 'id' });

  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!row) throw err('AUTH_ACCOUNT_NOT_FOUND');

  const valid = bcrypt.compareSync(String(password || ''), row.password_hash);
  if (!valid) throw err('AUTH_INVALID_PASSWORD', {}, { field: 'password' });

  db.prepare('DELETE FROM users WHERE id = ?').run(row.id);
  deleteAvatarFile(row.avatar);
  if (currentUserId === row.id) {
    currentUserId = null;
    setSetting('remember_user_id', null);
  }
  return { ok: true };
}

/* ============================= Безопасность ============================= */

function getSecurity() {
  const pin = getSetting('pin_hash');
  return {
    hasPin: !!pin,
    autoLockMinutes: parseInt(getSetting('auto_lock_minutes') || '0', 10) || 0,
    protectDangerous: (getSetting('protect_dangerous') || '0') === '1',
    remember: !!getSetting('remember_user_id')
  };
}

function setPin({ currentPassword, pin } = {}) {
  const row = requireCurrentUser();
  const valid = bcrypt.compareSync(String(currentPassword || ''), row.password_hash);
  if (!valid) throw deniedPassword('currentPassword');

  const code = String(pin || '').trim();
  if (!/^\d{4,8}$/.test(code)) throw err('AUTH_PIN_FORMAT', {}, { field: 'pin' });

  setSetting('pin_hash', bcrypt.hashSync(code, 10));
  return { ok: true };
}

function removePin({ password } = {}) {
  const row = requireCurrentUser();
  const valid = bcrypt.compareSync(String(password || ''), row.password_hash);
  if (!valid) throw deniedPassword('password');

  setSetting('pin_hash', null);
  return { ok: true };
}

function verifyPin({ pin } = {}) {
  const stored = getSetting('pin_hash');
  if (!stored) return { ok: true, hasPin: false };

  const valid = bcrypt.compareSync(String(pin || ''), stored);
  if (!valid) throw err('AUTH_INVALID_PIN', {}, { field: 'pin' });
  return { ok: true, hasPin: true };
}

function verifyPassword({ password } = {}) {
  const row = requireCurrentUser();
  const valid = bcrypt.compareSync(String(password || ''), row.password_hash);
  if (!valid) throw deniedPassword('password');
  return { ok: true };
}

function getDefaultShellId() {
  const stored = getSetting('script_shell') || 'auto';
  return shells.isKnownShellId(stored) ? stored : 'auto';
}

function getTerminalSettings(refresh) {
  requireCurrentUser();
  const list = shells.detectShells(!!refresh);
  const shell = getDefaultShellId();
  return {
    shell: shell,
    shells: list,
    missing: shell !== 'auto' && !shells.isAvailable(shell)
  };
}

function updateTerminalSettings({ shell } = {}) {
  requireCurrentUser();
  const id = String(shell || 'auto');
  if (!shells.isKnownShellId(id)) throw err('SHELL_UNKNOWN', {}, { field: 'shell' });
  if (id !== 'auto' && !shells.isAvailable(id)) {
    throw err('SHELL_NOT_FOUND', { shell: id }, { field: 'shell' });
  }
  setSetting('script_shell', id);
  return getTerminalSettings(false);
}

// ===== Ссылки и мини-браузер =====

function getLinkTarget() {
  const stored = getSetting('link_open_target') || 'internal';
  return stored;
}

function getBrowserSettings(refresh) {
  requireCurrentUser();
  const list = browsers.detectBrowsers(!!refresh);
  const target = getLinkTarget();
  const missing = target !== 'internal' && target !== 'system' && !browsers.isAvailable(target);
  return {
    target: target,
    browsers: list,
    missing: missing
  };
}

function updateBrowserSettings({ target } = {}) {
  requireCurrentUser();
  const id = String(target || 'internal');
  if (id !== 'internal' && id !== 'system' && !browsers.isAvailable(id)) {
    throw err('BROWSER_NOT_FOUND', { target: id }, { field: 'target' });
  }
  setSetting('link_open_target', id);
  return getBrowserSettings(false);
}

function updateSecurity({ autoLockMinutes, protectDangerous } = {}) {
  requireCurrentUser();

  if (autoLockMinutes !== undefined) {
    const minutes = parseInt(autoLockMinutes, 10);
    if (isNaN(minutes) || minutes < 0) throw err('AUTH_AUTO_LOCK_INVALID', {}, { field: 'autoLockMinutes' });
    setSetting('auto_lock_minutes', String(minutes));
  }
  if (protectDangerous !== undefined) {
    setSetting('protect_dangerous', protectDangerous ? '1' : '0');
  }
  return getSecurity();
}

/* ============================= Статистика и данные ============================= */

const PROJECTS_SUBQUERY = '(SELECT id FROM projects WHERE user_id = ?)';

function getStats() {
  const row = requireCurrentUser();
  const uid = row.id;

  const sub = PROJECTS_SUBQUERY;

  const r = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM projects WHERE user_id = ? AND deleted_at IS NULL) AS projects,
      (SELECT COUNT(*) FROM projects WHERE user_id = ? AND deleted_at IS NOT NULL) AS trash,
      (SELECT COUNT(*) FROM notes WHERE project_id IN ${sub}) AS notes,
      (SELECT COUNT(*) FROM versions WHERE project_id IN ${sub}) AS versions,
      (SELECT COUNT(*) FROM checklist_items WHERE project_id IN ${sub}) AS checklist,
      (SELECT COUNT(*) FROM checklist_items WHERE done = 1 AND project_id IN ${sub}) AS "checklistDone",
      (SELECT COUNT(*) FROM milestones WHERE project_id IN ${sub}) AS milestones,
      (SELECT COUNT(*) FROM comments WHERE project_id IN ${sub}) AS comments,
      (SELECT COUNT(*) FROM photos WHERE project_id IN ${sub}) AS photos,
      (SELECT COUNT(*) FROM files WHERE project_id IN ${sub}) AS files,
      (SELECT COALESCE(SUM(size), 0) FROM files WHERE project_id IN ${sub}) AS file_bytes,
      (SELECT COALESCE(SUM(size), 0) FROM photos WHERE project_id IN ${sub}) AS photo_bytes
  `).get(uid, uid, uid, uid, uid, uid, uid, uid, uid, uid, uid, uid);

  const stats = {
    projects: r.projects,
    trash: r.trash,
    notes: r.notes,
    versions: r.versions,
    checklist: r.checklist,
    checklistDone: r.checklistDone,
    milestones: r.milestones,
    comments: r.comments,
    photos: r.photos,
    files: r.files,
    createdAt: row.created_at || null
  };

  stats.storageBytes = (r.file_bytes || 0) + (r.photo_bytes || 0);

  return stats;
}

function resetData({ password } = {}) {
  const row = requireCurrentUser();
  const valid = bcrypt.compareSync(String(password || ''), row.password_hash);
  if (!valid) throw deniedPassword('password');

  const projects = db.prepare('SELECT id FROM projects WHERE user_id = ?').all(row.id);
  const uploadsPath = process.env.UPLOADS_PATH || './uploads';
  let removedFiles = 0;

  const removeFile = (sub, filename) => {
    if (!filename) return;
    const full = path.join(uploadsPath, sub, filename);
    try {
      if (fs.existsSync(full)) { fs.unlinkSync(full); removedFiles++; }
    } catch (e) { /* файл мог быть уже удалён */ }
  };

  for (const p of projects) {
    runner.stopProject(p.id);
    db.prepare('SELECT filename FROM photos WHERE project_id = ?').all(p.id)
      .forEach(ph => removeFile('photos', ph.filename));
    db.prepare('SELECT filename FROM files WHERE project_id = ?').all(p.id)
      .forEach(f => removeFile('files', f.filename));
  }

  db.prepare('DELETE FROM projects WHERE user_id = ?').run(row.id);

  return { ok: true, projects: projects.length, files: removedFiles };
}

/* ============================= «Запомнить меня» ============================= */

function setRemember(id) {
  setSetting('remember_user_id', id === null || id === undefined ? null : String(id));
}

function restoreSession() {
  if (currentUserId) return getCurrentUser();

  const stored = getSetting('remember_user_id');
  if (!stored) return null;

  const id = parseInt(stored, 10);
  if (!id) { setSetting('remember_user_id', null); return null; }

  const row = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!row) { setSetting('remember_user_id', null); return null; }

  currentUserId = id;
  return getCurrentUser();
}

module.exports = {
  listAccounts,
  getCurrentUser,
  createAccount,
  login,
  logout,
  resetPassword,
  changePassword,
  updateAccount,
  regenerateRecovery,
  deleteAccount,
  deleteAccountById,
  setAvatar,
  removeAvatar,
  discardUploadedFiles,
  normalizeCode,
  getSecurity,
  setPin,
  removePin,
  verifyPin,
  verifyPassword,
  updateSecurity,
  getDefaultShellId,
  getTerminalSettings,
  updateTerminalSettings,
  getLinkTarget,
  getBrowserSettings,
  updateBrowserSettings,
  getStats,
  resetData,
  setRemember,
  restoreSession
};
