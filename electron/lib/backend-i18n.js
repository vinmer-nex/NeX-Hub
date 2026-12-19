'use strict';

// Backend i18n helpers (stage 12).
//
// This module is intentionally free of Electron and database imports so plain
// Node tests can require it directly. Main-process code can use it before the
// async i18n runtime has finished loading; catalogs are read synchronously from
// `client/locales/ru` (and any other locale that exists) with a `ru` fallback.

const fs = require('fs');
const path = require('path');
const { IntlMessageFormat } = require('intl-messageformat');

const FALLBACK_LOCALE = 'ru';
const LOCALES_DIR = path.join(__dirname, '..', '..', 'client', 'locales');

let localeOverride = null;
const catalogCache = new Map();
const formatterCache = new Map();

function setLocale(locale) {
  localeOverride = locale ? String(locale) : null;
  return getLocale();
}

function resetLocale() {
  localeOverride = null;
  return getLocale();
}

function getLocale() {
  if (localeOverride) return localeOverride;
  if (process.versions && process.versions.electron) {
    try {
      const main = require('../i18n');
      if (main && typeof main.getLocale === 'function') {
        const locale = main.getLocale();
        if (locale) return String(locale);
      }
    } catch (e) {
      // The main runtime may not be initialized yet (tests, early startup).
    }
  }
  return FALLBACK_LOCALE;
}

function localeChain(locale) {
  const raw = String(locale || FALLBACK_LOCALE).trim().replace(/_/g, '-');
  const chain = [];
  if (raw) {
    chain.push(raw);
    const base = raw.split('-')[0].toLowerCase();
    if (base && chain.indexOf(base) === -1) chain.push(base);
  }
  if (chain.indexOf(FALLBACK_LOCALE) === -1) chain.push(FALLBACK_LOCALE);
  return chain;
}

function readCatalog(locale, namespace) {
  const key = locale + '\u0000' + namespace;
  if (catalogCache.has(key)) return catalogCache.get(key);
  let data = {};
  const file = path.join(LOCALES_DIR, locale, namespace + '.json');
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
    }
  } catch (e) {
    data = {};
  }
  catalogCache.set(key, data);
  return data;
}

function lookupEntry(key, locale) {
  const colon = String(key || '').indexOf(':');
  if (colon <= 0) return null;
  const namespace = key.slice(0, colon);
  const messageKey = key.slice(colon + 1);
  if (!namespace || !messageKey) return null;
  const chain = localeChain(locale || getLocale());
  for (const item of chain) {
    const catalog = readCatalog(item, namespace);
    const entry = catalog[messageKey];
    if (entry && typeof entry === 'object' && typeof entry.message === 'string') {
      return { locale: item, message: entry.message };
    }
  }
  return null;
}

function fallbackInterpolate(message, params) {
  const values = params && typeof params === 'object' ? params : {};
  return String(message).replace(/\{([A-Za-z0-9_]+)\}/g, function(match, name) {
    if (Object.prototype.hasOwnProperty.call(values, name) && values[name] != null) {
      return String(values[name]);
    }
    return match;
  });
}

function t(key, params, locale) {
  const entry = lookupEntry(key, locale);
  if (!entry) return String(key);
  const values = params && typeof params === 'object' ? params : {};
  const cacheKey = entry.locale + '\u0000' + key + '\u0000' + entry.message;
  let formatter = formatterCache.get(cacheKey);
  if (!formatter) {
    try {
      formatter = new IntlMessageFormat(entry.message, entry.locale);
      formatterCache.set(cacheKey, formatter);
    } catch (e) {
      return fallbackInterpolate(entry.message, values);
    }
  }
  try {
    const formatted = formatter.format(values);
    return Array.isArray(formatted) ? formatted.join('') : String(formatted);
  } catch (e) {
    return fallbackInterpolate(entry.message, values);
  }
}

function has(key, locale) {
  return Boolean(lookupEntry(key, locale));
}

/* ============================= Ошибки ============================= */

function def(namespace, key, category, status, extra) {
  return Object.assign({ namespace: namespace, key: key, category: category, status: status }, extra || {});
}

const ERROR_DEFINITIONS = Object.freeze({
  // ---- Общие, сервер, аутентификация ----
  SERVER_ERROR: def('errors', 'server', 'SERVER', 500),
  NOT_FOUND: def('errors', 'not_found', 'NOT_FOUND', 404),
  BAD_REQUEST: def('errors', 'bad_request', 'VALIDATION', 400),
  INVALID_URL: def('errors', 'invalid_url', 'VALIDATION', 400),
  INVALID_JSON: def('errors', 'invalid_json', 'VALIDATION', 400),
  PAYLOAD_TOO_LARGE: def('errors', 'payload_too_large', 'VALIDATION', 413),
  VALIDATION_FAILED: def('errors', 'validation_failed', 'VALIDATION', 400),
  INVALID_LANGUAGE_MODE: def('errors', 'invalid_language_mode', 'VALIDATION', 400),
  PORT_INVALID: def('errors', 'port_invalid', 'VALIDATION', 400),

  AUTH_REQUIRED: def('errors', 'auth.required', 'AUTH', 401),
  AUTH_LOGIN_REQUIRED: def('errors', 'auth.login_required', 'AUTH', 401),
  AUTH_TOKEN_REQUIRED: def('errors', 'auth.token_required', 'AUTH', 401),
  AUTH_INVALID_CREDENTIALS: def('errors', 'auth.invalid_credentials', 'AUTH', 401),
  AUTH_INVALID_RECOVERY_CODE: def('errors', 'auth.invalid_recovery_code', 'AUTH', 401),
  AUTH_INVALID_CURRENT_PASSWORD: def('errors', 'auth.invalid_current_password', 'AUTH', 401),
  AUTH_ACCOUNT_NOT_FOUND: def('errors', 'auth.account_not_found', 'AUTH', 401),
  AUTH_INVALID_PASSWORD: def('errors', 'auth.invalid_password', 'AUTH', 401),
  AUTH_INVALID_PIN: def('errors', 'auth.invalid_pin', 'DENIED', 400),
  AUTH_INVALID_ACCOUNT: def('errors', 'auth.invalid_account', 'VALIDATION', 400),
  AUTH_LOGIN_EMPTY: def('errors', 'auth.login_empty', 'VALIDATION', 400),
  AUTH_PASSWORD_TOO_SHORT: def('errors', 'auth.password_too_short', 'VALIDATION', 400),
  AUTH_CREDENTIALS_REQUIRED: def('errors', 'auth.credentials_required', 'VALIDATION', 400),
  AUTH_USER_EXISTS: def('errors', 'auth.user_exists', 'CONFLICT', 409),
  AUTH_USERNAME_TAKEN: def('errors', 'auth.username_taken', 'CONFLICT', 409),
  AUTH_RECOVERY_LOGIN_REQUIRED: def('errors', 'auth.recovery_login_required', 'VALIDATION', 400),
  AUTH_NAME_REQUIRED: def('errors', 'auth.name_required', 'VALIDATION', 400),
  AUTH_NAME_TOO_LONG: def('errors', 'auth.name_too_long', 'VALIDATION', 400),
  AUTH_PIN_FORMAT: def('errors', 'auth.pin_format', 'VALIDATION', 400),
  AUTH_AVATAR_FILE_REQUIRED: def('errors', 'auth.avatar_file_required', 'VALIDATION', 400),
  AUTH_AVATAR_TYPES: def('errors', 'auth.avatar_types', 'VALIDATION', 400),
  AUTH_AVATAR_TOO_LARGE: def('errors', 'auth.avatar_too_large', 'VALIDATION', 400),
  AUTH_AUTO_LOCK_INVALID: def('errors', 'auth.auto_lock_invalid', 'VALIDATION', 400),
  SHELL_UNKNOWN: def('errors', 'shell.unknown', 'VALIDATION', 400),
  SHELL_NOT_FOUND: def('errors', 'shell.not_found', 'VALIDATION', 400),
  BROWSER_NOT_FOUND: def('errors', 'browser.not_found', 'VALIDATION', 400),
  INVALID_UPLOAD: def('errors', 'upload.invalid_path', 'VALIDATION', 400),
  INVALID_UPLOAD_FIELD: def('errors', 'upload.invalid_field', 'VALIDATION', 400),
  UPLOAD_FAILED: def('errors', 'upload.failed', 'VALIDATION', 400),

  API_ADDRESS_INVALID: def('errors', 'api.address_invalid', 'VALIDATION', 400),
  API_MCP_POST_ONLY: def('errors', 'api.mcp_post_only', 'VALIDATION', 405),
  API_METHOD_NOT_ALLOWED: def('errors', 'api.method_not_allowed', 'VALIDATION', 405),
  API_SERVER_CREATE_FAILED: def('errors', 'api.server_create_failed', 'SERVER', 500),
  API_PORT_BUSY: def('errors', 'api.port_busy', 'CONFLICT', 409),
  API_START_FAILED: def('errors', 'api.start_failed', 'SERVER', 500),
  MCP_UNKNOWN_TOOL: def('errors', 'mcp.unknown_tool', 'VALIDATION', 400, { hint: 'errors:mcp.hint_tools' }),
  MCP_INVALID_ARGS: def('errors', 'mcp.invalid_args', 'VALIDATION', 400, { hint: 'errors:mcp.hint_args' }),
  MCP_PROJECT_ID_REQUIRED: def('errors', 'mcp.project_id_required', 'VALIDATION', 400, { hint: 'errors:mcp.hint_project' }),
  MCP_ARG_TYPE: def('errors', 'mcp.arg.type', 'VALIDATION', 400),
  MCP_ARG_ENUM: def('errors', 'mcp.arg.enum', 'VALIDATION', 400),
  MCP_ARG_MIN_LENGTH: def('errors', 'mcp.arg.min_length', 'VALIDATION', 400),
  MCP_ARG_MAX_LENGTH: def('errors', 'mcp.arg.max_length', 'VALIDATION', 400),
  MCP_ARG_PATTERN: def('errors', 'mcp.arg.pattern', 'VALIDATION', 400),
  MCP_ARG_MINIMUM: def('errors', 'mcp.arg.minimum', 'VALIDATION', 400),
  MCP_ARG_MAXIMUM: def('errors', 'mcp.arg.maximum', 'VALIDATION', 400),
  MCP_ARG_REQUIRED: def('errors', 'mcp.arg.required', 'VALIDATION', 400),
  MCP_ARG_UNKNOWN: def('errors', 'mcp.arg.unknown', 'VALIDATION', 400),

  // ---- Проекты, папки, сущности проекта ----
  PROJECT_NOT_FOUND: def('errors-projects', 'project.not_found', 'NOT_FOUND', 404),
  PROJECT_NAME_REQUIRED: def('errors-projects', 'project.name_required', 'VALIDATION', 400),
  PROJECT_NAME_EMPTY: def('errors-projects', 'project.name_empty', 'VALIDATION', 400),
  PROJECT_VERSION_FORMAT: def('errors-projects', 'project.version_format', 'VALIDATION', 400),
  PROJECT_NO_CHANGES: def('errors-projects', 'project.no_changes', 'VALIDATION', 400),
  PROJECT_STATUS_INVALID: def('errors-projects', 'project.status_invalid', 'VALIDATION', 400),
  PROJECT_PRIORITY_INVALID: def('errors-projects', 'project.priority_invalid', 'VALIDATION', 400),
  PROJECT_DATE_INVALID: def('errors-projects', 'project.date_invalid', 'VALIDATION', 400),
  PROJECT_COLOR_INVALID: def('errors-projects', 'project.color_invalid', 'VALIDATION', 400),
  PROJECT_HOURS_INVALID: def('errors-projects', 'project.hours_invalid', 'VALIDATION', 400),
  PROJECT_CREATE_FIRST: def('errors-projects', 'project.create_first', 'VALIDATION', 400),
  PROJECT_ID_REQUIRED: def('errors-projects', 'project.id_required', 'VALIDATION', 400),
  PROJECT_ID_REQUIRED_MCP: def('errors-projects', 'project.id_required', 'VALIDATION', 400, { hint: 'errors:mcp.hint_project' }),
  PROJECT_NOT_FOUND_BY_NAME: def('errors-projects', 'project.not_found_by_name', 'NOT_FOUND', 404),
  PROJECT_AMBIGUOUS: def('errors-projects', 'project.ambiguous', 'VALIDATION', 400, { hint: 'errors-projects:project.hint_use_candidates' }),
  PROJECT_IMPORT_LIST_REQUIRED: def('errors-projects', 'project.import_list_required', 'VALIDATION', 400),
  PROJECT_IMPORT_MISSING_ID: def('errors-projects', 'project.import_missing_id', 'VALIDATION', 400),

  FOLDER_ENTITY_NOT_FOUND: def('errors-projects', 'folder.not_found', 'NOT_FOUND', 404),
  FOLDER_NAME_REQUIRED: def('errors-projects', 'folder.name_required', 'VALIDATION', 400),
  FOLDER_NAME_TOO_LONG: def('errors-projects', 'folder.name_too_long', 'VALIDATION', 400),
  FOLDER_PROJECT_NOT_FOUND: def('errors-projects', 'folder.project_not_found', 'NOT_FOUND', 404),
  FOLDER_DELETED: def('errors-projects', 'folder.deleted', 'VALIDATION', 400),
  FS_FOLDER_NOT_FOUND: def('errors-projects', 'fs.folder_not_found', 'VALIDATION', 400),
  FS_FOLDER_NOT_SELECTED: def('errors-projects', 'fs.folder_not_selected', 'VALIDATION', 400),
  FS_FOLDER_READ_FAILED: def('errors-projects', 'fs.folder_read_failed', 'SERVER', 500),
  FS_FOLDER_NOT_EXISTS: def('errors-projects', 'fs.folder_not_exists', 'VALIDATION', 400),
  FS_INVALID_PATH: def('errors-projects', 'fs.invalid_path', 'VALIDATION', 400),
  FS_PATH_NOT_FOUND: def('errors-projects', 'fs.path_not_found', 'NOT_FOUND', 404),
  FS_FILE_NOT_FOUND: def('errors-projects', 'fs.file_not_found', 'NOT_FOUND', 404),
  FS_SELECT_FILE: def('errors-projects', 'fs.select_file', 'VALIDATION', 400),
  FS_OPEN_BROWSER_FAILED: def('errors-projects', 'fs.open_browser_failed', 'VALIDATION', 400),
  FS_EDITOR_NOT_FOUND: def('errors-projects', 'fs.editor_not_found', 'VALIDATION', 400),
  FS_EDITOR_MISSING: def('errors-projects', 'fs.editor_missing', 'VALIDATION', 400),
  FS_EDITOR_START_FAILED: def('errors-projects', 'fs.editor_start_failed', 'SERVER', 500),
  FS_OPEN_EXPLORER_FAILED: def('errors-projects', 'fs.open_explorer_failed', 'SERVER', 500),

  NOTE_NOT_FOUND: def('errors-projects', 'note.not_found', 'NOT_FOUND', 404),
  NOTE_NOT_FOUND_BY_ID: def('errors-projects', 'note.not_found_by_id', 'NOT_FOUND', 404),
  NOTE_ID_REQUIRED: def('errors-projects', 'note.id_required', 'VALIDATION', 400),
  NOTE_TEXT_REQUIRED: def('errors-projects', 'note.text_required', 'VALIDATION', 400),
  NOTE_NO_CHANGES: def('errors-projects', 'note.no_changes', 'VALIDATION', 400),
  VERSION_NOT_FOUND: def('errors-projects', 'version.not_found', 'NOT_FOUND', 404),
  TASK_NOT_FOUND: def('errors-projects', 'task.not_found', 'NOT_FOUND', 404),
  TASK_NOT_FOUND_BY_ID: def('errors-projects', 'task.not_found_by_id', 'NOT_FOUND', 404),
  TASK_ID_INVALID: def('errors-projects', 'task.id_invalid', 'VALIDATION', 400),
  TASK_TEXT_REQUIRED: def('errors-projects', 'task.text_required', 'VALIDATION', 400),
  TASK_NO_CHANGES: def('errors-projects', 'task.no_changes', 'VALIDATION', 400),
  CATEGORY_NOT_FOUND: def('errors-projects', 'category.not_found', 'NOT_FOUND', 404),
  CATEGORY_NOT_FOUND_BY_ID: def('errors-projects', 'category.not_found_by_id', 'NOT_FOUND', 404),
  CATEGORY_NOT_FOUND_BY_NAME: def('errors-projects', 'category.not_found_by_name', 'VALIDATION', 400),
  CATEGORY_AMBIGUOUS: def('errors-projects', 'category.ambiguous', 'VALIDATION', 400),
  CATEGORY_EXISTS: def('errors-projects', 'category.exists', 'VALIDATION', 400, { hint: 'errors-projects:category.hint_rename' }),
  CATEGORY_ID_REQUIRED: def('errors-projects', 'category.id_required', 'VALIDATION', 400),
  CATEGORY_ID_INVALID: def('errors-projects', 'category.id_invalid', 'VALIDATION', 400),
  CATEGORY_NAME_REQUIRED: def('errors-projects', 'category.name_required', 'VALIDATION', 400),
  CATEGORY_NAME_EMPTY: def('errors-projects', 'category.name_empty', 'VALIDATION', 400),
  CATEGORY_POSITION_INVALID: def('errors-projects', 'category.position_invalid', 'VALIDATION', 400),
  CATEGORY_NO_CHANGES: def('errors-projects', 'category.no_changes', 'VALIDATION', 400),
  SUBTASK_NOT_FOUND: def('errors-projects', 'subtask.not_found', 'NOT_FOUND', 404),
  SUBTASK_TEXT_REQUIRED: def('errors-projects', 'subtask.text_required', 'VALIDATION', 400),
  MILESTONE_NOT_FOUND: def('errors-projects', 'milestone.not_found', 'NOT_FOUND', 404),
  MILESTONE_TITLE_REQUIRED: def('errors-projects', 'milestone.title_required', 'VALIDATION', 400),
  COMMENT_NOT_FOUND: def('errors-projects', 'comment.not_found', 'NOT_FOUND', 404),
  COMMENT_TEXT_REQUIRED: def('errors-projects', 'comment.text_required', 'VALIDATION', 400),
  PHOTO_NOT_FOUND: def('errors-projects', 'photo.not_found', 'NOT_FOUND', 404),
  FILE_NOT_FOUND: def('errors-projects', 'file.not_found', 'NOT_FOUND', 404),
  FILES_NOT_UPLOADED: def('errors-projects', 'files.not_uploaded', 'VALIDATION', 400),

  // ---- Git ----
  GIT_STATE: def('errors-git', 'state.generic', 'VALIDATION', 400),
  GIT_NO_FOLDER: def('errors-git', 'state.no_folder', 'VALIDATION', 400),
  GIT_INVALID_FOLDER: def('errors-git', 'state.invalid_folder', 'VALIDATION', 400),
  GIT_MISSING: def('errors-git', 'state.git_missing', 'VALIDATION', 400),
  GIT_TIMEOUT: def('errors-git', 'state.timeout', 'VALIDATION', 400),
  GIT_NOT_REPO: def('errors-git', 'state.not_repo', 'VALIDATION', 400),
  GIT_READ_FAILED: def('errors-git', 'state.read_failed', 'SERVER', 500),
  GIT_INVALID_HASH: def('errors-git', 'commit.invalid_hash', 'VALIDATION', 400),
  GIT_COMMIT_NOT_FOUND: def('errors-git', 'commit.not_found', 'NOT_FOUND', 404),
  GIT_FILE_NOT_SELECTED: def('errors-git', 'files.not_selected', 'VALIDATION', 400),
  GIT_COMMIT_MESSAGE_REQUIRED: def('errors-git', 'commit.message_required', 'VALIDATION', 400),
  GIT_AUTHOR_MISSING: def('errors-git', 'commit.author_missing', 'VALIDATION', 400),
  GIT_AUTHOR_NAME_REQUIRED: def('errors-git', 'author.name_required', 'VALIDATION', 400),
  GIT_AUTHOR_EMAIL_REQUIRED: def('errors-git', 'author.email_required', 'VALIDATION', 400),
  GIT_AUTHOR_NAME_INVALID: def('errors-git', 'author.name_invalid', 'VALIDATION', 400),
  GIT_AUTHOR_EMAIL_INVALID: def('errors-git', 'author.email_invalid', 'VALIDATION', 400),
  GIT_REMOTE_NOT_CONFIGURED: def('errors-git', 'remote.not_configured', 'VALIDATION', 400),
  GIT_NO_UPSTREAM: def('errors-git', 'remote.no_upstream', 'VALIDATION', 400),
  GIT_DETACHED_HEAD: def('errors-git', 'remote.detached_head', 'VALIDATION', 400),
  GIT_NO_COMMITS: def('errors-git', 'commit.no_commits', 'VALIDATION', 400),
  GIT_UNDO_IN_PROGRESS: def('errors-git', 'commit.undo_in_progress', 'VALIDATION', 400),
  GIT_UNDO_NOT_HEAD: def('errors-git', 'commit.undo_not_head', 'VALIDATION', 400),
  GIT_INVALID_BRANCH: def('errors-git', 'branch.invalid_name', 'VALIDATION', 400),
  GIT_STASH_FAILED: def('errors-git', 'branch.stash_failed', 'VALIDATION', 400),
  GIT_UNKNOWN_OPERATION: def('errors-git', 'operation.unknown', 'VALIDATION', 400),
  GIT_CONFLICTS_UNRESOLVED: def('errors-git', 'operation.conflicts_unresolved', 'VALIDATION', 400),
  GIT_FAILED: def('errors-git', 'operation.failed', 'VALIDATION', 400),
  GIT_INIT_MISSING: def('errors-git', 'state.git_missing', 'VALIDATION', 400),

  // ---- Скрипты и оболочки ----
  SCRIPT_NOT_FOUND: def('errors-scripts', 'script.not_found', 'NOT_FOUND', 404),
  SCRIPT_PROJECT_NOT_FOUND: def('errors-scripts', 'script.project_not_found', 'NOT_FOUND', 404),
  SCRIPT_NAME_REQUIRED: def('errors-scripts', 'script.name_required', 'VALIDATION', 400),
  SCRIPT_COMMAND_REQUIRED: def('errors-scripts', 'script.command_required', 'VALIDATION', 400),
  SCRIPT_COMMAND_EMPTY: def('errors-scripts', 'script.command_empty', 'VALIDATION', 400),
  SCRIPT_COMMAND_TOO_LONG: def('errors-scripts', 'script.command_too_long', 'VALIDATION', 400),
  SCRIPT_WORKDIR_NOT_RELATIVE: def('errors-scripts', 'script.workdir_not_relative', 'VALIDATION', 400),
  SCRIPT_WORKDIR_OUTSIDE: def('errors-scripts', 'script.workdir_outside', 'VALIDATION', 400),
  SCRIPT_WORKDIR_MISSING: def('errors-scripts', 'script.workdir_missing', 'VALIDATION', 400),
  SCRIPT_SHELL_UNKNOWN: def('errors-scripts', 'script.shell_unknown', 'VALIDATION', 400),
  SCRIPT_ENV_KEY_INVALID: def('errors-scripts', 'script.env_key_invalid', 'VALIDATION', 400),
  SCRIPT_LIST_REQUIRED: def('errors-scripts', 'import.list_required', 'VALIDATION', 400),
  SCRIPT_SELECT_AT_LEAST_ONE: def('errors-scripts', 'import.select_at_least_one', 'VALIDATION', 400),
  SCRIPT_IMPORT_LIMIT: def('errors-scripts', 'import.limit', 'VALIDATION', 400),
  SCRIPT_ORDER_REQUIRED: def('errors-scripts', 'reorder.order_required', 'VALIDATION', 400),
  SCRIPT_ORDER_INCOMPLETE: def('errors-scripts', 'reorder.order_incomplete', 'VALIDATION', 400),
  SCRIPT_ORDER_INVALID: def('errors-scripts', 'reorder.order_invalid', 'VALIDATION', 400),
  SCRIPT_FOLDER_NOT_SELECTED: def('errors-scripts', 'script.folder_not_selected', 'VALIDATION', 400),
  SCRIPT_ALREADY_RUNNING: def('errors-scripts', 'run.already_running', 'CONFLICT', 409),
  SCRIPT_SPAWN_FAILED: def('errors-scripts', 'run.spawn_failed', 'VALIDATION', 400),
  SCRIPT_STOP_FAILED: def('errors-scripts', 'run.stop_failed', 'VALIDATION', 400),
  SCRIPT_STOP_TIMEOUT: def('errors-scripts', 'run.stop_timeout', 'VALIDATION', 400),
  SCRIPT_TERMINAL_UNAVAILABLE: def('errors-scripts', 'terminal.unavailable', 'VALIDATION', 400),
  PROJECT_FOLDER_MISSING: def('errors-scripts', 'project.folder_missing', 'VALIDATION', 400),
  PROJECT_FOLDER_NOT_SELECTED: def('errors-scripts', 'project.folder_not_selected', 'VALIDATION', 400),
  SHELL_SPAWN_FAILED: def('errors-scripts', 'shell.spawn_failed', 'VALIDATION', 400),
  SHELL_NOT_FOUND_SCRIPT: def('errors-scripts', 'shell.not_found', 'VALIDATION', 400),

  // ---- Браузер ----
  BROWSER_BOOKMARK_UNSUPPORTED: def('errors-browser', 'bookmark.unsupported', 'VALIDATION', 400),
  BROWSER_ADDRESS_INVALID: def('errors-browser', 'address.invalid', 'VALIDATION', 400)
});

function getErrorDefinition(code) {
  return ERROR_DEFINITIONS[code] || null;
}

function translateError(code, params, locale) {
  const definition = ERROR_DEFINITIONS[code];
  if (!definition) return t('errors:server', params, locale);
  return t(definition.namespace + ':' + definition.key, params || {}, locale);
}

function makeFieldError(field, code, params) {
  const id = String(field || '').trim();
  if (!id) throw new Error('Field error requires a stable field id');
  if (!Object.prototype.hasOwnProperty.call(ERROR_DEFINITIONS, code)) {
    throw new Error('Unknown backend field error code: ' + code);
  }
  return {
    field: id,
    code: code,
    params: sanitizeParams(params)
  };
}

function sanitizeParams(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
  const out = {};
  Object.keys(params).forEach(function(key) {
    const value = params[key];
    if (value === undefined) return;
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value;
    } else if (Array.isArray(value)) {
      out[key] = value.filter(function(item) {
        return item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean';
      });
    }
  });
  return out;
}

function normalizeFieldErrors(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(function(item) {
    return item && typeof item === 'object' && typeof item.field === 'string' && typeof item.code === 'string';
  }).map(function(item) {
    return makeFieldError(item.field, item.code, item.params);
  });
}

class BackendError extends Error {
  constructor(code, params, options) {
    const definition = ERROR_DEFINITIONS[code];
    if (!definition) throw new Error('Unknown backend error code: ' + code);
    const opts = options || {};
    const resolvedParams = sanitizeParams(params);
    const locale = opts.locale || getLocale();
    super(translateError(code, resolvedParams, locale));
    this.name = 'BackendError';
    this.code = code;
    this.category = opts.category || definition.category;
    this.status = opts.status || definition.status;
    this.params = resolvedParams;
    let fields = normalizeFieldErrors(opts.fieldErrors);
    if (opts.field) {
      fields = fields.concat([makeFieldError(opts.field, opts.fieldCode || code, opts.fieldParams || resolvedParams)]);
    }
    this.fieldErrors = fields;
    const hintKey = opts.hintKey || definition.hint;
    this.hintParams = opts.hintParams || resolvedParams;
    if (hintKey) {
      this.hint = t(hintKey, this.hintParams, locale);
      this.hintKey = hintKey;
    } else if (opts.hint) {
      this.hint = String(opts.hint);
    }
    if (opts.candidates !== undefined) this.candidates = opts.candidates;
    if (opts.detail !== undefined && opts.detail !== null) this.detail = String(opts.detail);
    if (opts.extra && typeof opts.extra === 'object') this.extra = Object.assign({}, opts.extra);
    if (opts.runId !== undefined) {
      this.runId = opts.runId;
      this.extra = Object.assign({}, this.extra || {}, { runId: opts.runId });
    }
  }
}

function backendError(code, params, options) {
  return new BackendError(code, params, options);
}

function getStatusCode(err) {
  if (err && typeof err.status === 'number') return err.status;
  if (err && typeof err.code === 'string' && ERROR_DEFINITIONS[err.code]) {
    return ERROR_DEFINITIONS[err.code].status;
  }
  const category = err && (err.category || err.code);
  if (category === 'AUTH') return 401;
  if (category === 'VALIDATION' || category === 'DENIED') return 400;
  if (category === 'CONFLICT') return 409;
  if (category === 'NOT_FOUND') return 404;
  if (category === 'PAYLOAD_TOO_LARGE') return 413;
  if (category === 'ALREADY_RUNNING') return 409;
  if (category === 'FOLDER_MISSING' || category === 'INVALID_WORKDIR' ||
      category === 'INVALID_COMMAND' || category === 'SHELL_MISSING' ||
      category === 'SPAWN_FAILED' || category === 'STOP_TIMEOUT') return 400;
  return 500;
}

function toErrorBody(err, options) {
  const opts = options || {};
  const locale = opts.locale || getLocale();
  if (err instanceof BackendError) {
    const body = {
      error: translateError(err.code, err.params, locale),
      code: err.code,
      params: sanitizeParams(err.params)
    };
    if (err.fieldErrors && err.fieldErrors.length) {
      body.fieldErrors = err.fieldErrors.map(function(item) {
        return { field: item.field, code: item.code, params: sanitizeParams(item.params) };
      });
    }
    if (err.hintKey && has(err.hintKey, locale)) body.hint = t(err.hintKey, err.hintParams || err.params || {}, locale);
    else if (err.hint) body.hint = err.hint;
    if (Array.isArray(err.candidates)) body.candidates = err.candidates;
    if (err.detail !== undefined && err.detail !== null) body.detail = String(err.detail);
    if (err.extra) Object.assign(body, err.extra);
    return body;
  }

  const code = err && typeof err.code === 'string' && ERROR_DEFINITIONS[err.code] ? err.code : 'SERVER_ERROR';
  const definition = ERROR_DEFINITIONS[code];
  let params = err && err.params && typeof err.params === 'object' ? sanitizeParams(err.params) : {};
  const body = {
    error: translateError(code, params, locale),
    code: code,
    params: params
  };
  if (err && Array.isArray(err.fieldErrors) && err.fieldErrors.length) {
    body.fieldErrors = normalizeFieldErrors(err.fieldErrors).map(function(item) {
      return { field: item.field, code: item.code, params: sanitizeParams(item.params) };
    });
  } else if (err && err.field) {
    body.fieldErrors = [makeFieldError(err.field, code, params)];
  }
  if (err && err.hintKey && has(err.hintKey, locale)) {
    body.hint = t(err.hintKey, err.hintParams || params, locale);
  } else if (err && err.hint) {
    body.hint = String(err.hint);
  } else if (definition && definition.hint) {
    body.hint = t(definition.hint, params, locale);
  }
  if (err && Array.isArray(err.candidates)) body.candidates = err.candidates;
  if (err && err.detail !== undefined && err.detail !== null) body.detail = String(err.detail);
  if (err && err.extra && typeof err.extra === 'object') Object.assign(body, err.extra);
  if (err && code === 'SERVER_ERROR') {
    // Never expose raw error text / stack / SQL / filesystem paths.
    body.error = translateError('SERVER_ERROR', {}, locale);
  }
  return body;
}

function errorResponse(code, params, options) {
  const err = new BackendError(code, params, options);
  return toErrorBody(err, options);
}

function sendErrorCode(res, code, params, options) {
  const opts = options || {};
  const err = new BackendError(code, params, opts);
  const status = opts.status || err.status;
  res.status(status).json(toErrorBody(err, opts));
  return res;
}

function sendCaughtError(res, err, options) {
  const opts = options || {};
  const status = opts.status || getStatusCode(err);
  if (status >= 500 && opts.log !== false) {
    console.error(opts.logLabel || 'backend error:', err);
  }
  const body = toErrorBody(err, opts);
  res.status(status).json(body);
  return res;
}

/* ============================= Уведомления ============================= */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const NOTIFICATION_SCHEMAS = Object.freeze({
  capture: {
    required: ['kind'],
    params: {
      kind: { type: 'enum', values: ['task', 'note'] },
      title: { type: 'string', optional: true, max: 200 },
      projectName: { type: 'string', optional: true, max: 200 },
      projectId: { type: 'id', optional: true },
      itemId: { type: 'id', optional: true }
    }
  },
  'script.exit': {
    required: ['failed', 'scriptId', 'projectId'],
    params: {
      failed: { type: 'boolean' },
      scriptId: { type: 'id' },
      projectId: { type: 'id' },
      scriptName: { type: 'string', optional: true, max: 200 },
      projectName: { type: 'string', optional: true, max: 200 },
      exitCode: { type: 'number', optional: true },
      durationMs: { type: 'number', optional: true, min: 0 },
      runId: { type: 'id', optional: true }
    }
  },
  'update.available': {
    required: [],
    params: {
      version: { type: 'string', optional: true, max: 80 }
    }
  },
  deadline: {
    required: ['projectId', 'dueDate', 'diffDays'],
    params: {
      projectId: { type: 'id' },
      projectName: { type: 'string', optional: true, max: 200 },
      dueDate: { type: 'isoDate' },
      diffDays: { type: 'integer' }
    }
  }
});

function validateParamValue(spec, value) {
  if (spec.type === 'boolean') return typeof value === 'boolean';
  if (spec.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (spec.min !== undefined && value < spec.min) return false;
    return true;
  }
  if (spec.type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (spec.type === 'enum') return typeof value === 'string' && spec.values.indexOf(value) !== -1;
  if (spec.type === 'isoDate') return typeof value === 'string' && ISO_DATE_RE.test(value);
  if (spec.type === 'id') {
    if (typeof value === 'number') return Number.isFinite(value);
    // Project/entity IDs are opaque: they may contain '%', spaces and other
    // characters from imported data. Only size and control chars are checked.
    return typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= 200 &&
      !/[\u0000-\u001F]/.test(value);
  }
  if (spec.type === 'string') {
    if (typeof value !== 'string') return false;
    if (!value.trim()) return false;
    if (spec.max && value.length > spec.max) return false;
    return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value);
  }
  return false;
}

function validateNotificationDescriptor(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'DESCRIPTOR_INVALID' };
  }
  const type = input.type;
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(NOTIFICATION_SCHEMAS, type)) {
    return { ok: false, code: 'DESCRIPTOR_UNKNOWN_TYPE' };
  }
  const rawParams = input.params;
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return { ok: false, code: 'DESCRIPTOR_PARAMS_INVALID' };
  }
  const schema = NOTIFICATION_SCHEMAS[type];
  for (const key of Object.keys(rawParams)) {
    if (!Object.prototype.hasOwnProperty.call(schema.params, key)) {
      return { ok: false, code: 'DESCRIPTOR_PARAM_UNKNOWN', field: key };
    }
  }
  for (const key of schema.required) {
    if (rawParams[key] === undefined || rawParams[key] === null) {
      return { ok: false, code: 'DESCRIPTOR_PARAM_REQUIRED', field: key };
    }
  }
  const params = {};
  for (const key of Object.keys(rawParams)) {
    const value = rawParams[key];
    if (value === undefined || (value === null && !schema.required.includes(key))) continue;
    if (!validateParamValue(schema.params[key], value)) {
      return { ok: false, code: 'DESCRIPTOR_PARAM_INVALID', field: key };
    }
    params[key] = value;
  }
  return { ok: true, descriptor: { type: type, params: params } };
}

function normalizeNotificationDescriptor(input) {
  const result = validateNotificationDescriptor(input);
  return result.ok ? result.descriptor : null;
}

function makeNotificationDescriptor(type, params) {
  const result = validateNotificationDescriptor({ type: type, params: params || {} });
  if (!result.ok) {
    const err = new Error('Invalid notification descriptor: ' + result.code +
      (result.field ? ' (' + result.field + ')' : ''));
    err.code = result.code;
    err.field = result.field;
    throw err;
  }
  return result.descriptor;
}

function formatDeadlineDate(rawDate, locale) {
  const match = ISO_DATE_RE.exec(String(rawDate || ''));
  if (!match) return String(rawDate || '');
  const parts = match[0].split('-').map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  if (isNaN(date.getTime()) ||
      date.getFullYear() !== parts[0] ||
      date.getMonth() !== parts[1] - 1 ||
      date.getDate() !== parts[2]) return String(rawDate || '');
  const tag = String(locale || getLocale());
  try {
    return new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long' }).format(date);
  } catch (e) {
    return String(rawDate || '');
  }
}

function renderNotificationDescriptor(input, locale) {
  const descriptor = normalizeNotificationDescriptor(input);
  if (!descriptor) return null;
  const targetLocale = locale || getLocale();
  const params = descriptor.params;

  if (descriptor.type === 'capture') {
    const isTask = params.kind === 'task';
    const title = t(isTask ? 'events-projects:capture.taskTitle' : 'events-projects:capture.noteTitle', {}, targetLocale);
    const bodyParams = { title: params.title || '', projectName: params.projectName || '' };
    let bodyKey = '';
    if (bodyParams.title && bodyParams.projectName) bodyKey = 'events-projects:capture.bodyBoth';
    else if (bodyParams.title) bodyKey = 'events-projects:capture.bodyTitle';
    else if (bodyParams.projectName) bodyKey = 'events-projects:capture.bodyProject';
    const body = bodyKey ? t(bodyKey, bodyParams, targetLocale) : '';
    return { title: title, body: body };
  }

  if (descriptor.type === 'script.exit') {
    const failed = params.failed === true;
    const title = t(failed ? 'events-scripts:script.exit.failedTitle' : 'events-scripts:script.exit.successTitle', {}, targetLocale);
    const scriptName = params.scriptName || t('events-scripts:script.exit.untitledName', {}, targetLocale);
    const projectName = params.projectName || '';
    const hasProject = Boolean(projectName);
    const hasCode = failed && params.exitCode !== undefined && params.exitCode !== null;
    const durationSeconds = !failed && typeof params.durationMs === 'number'
      ? Math.max(1, Math.round(params.durationMs / 1000))
      : null;
    const hasDuration = durationSeconds !== null;
    const formatParams = {
      scriptName: scriptName,
      projectName: projectName,
      exitCode: hasCode ? params.exitCode : '',
      seconds: hasDuration ? durationSeconds : 0
    };
    let bodyKey;
    if (failed) {
      if (hasProject && hasCode) bodyKey = 'events-scripts:script.exit.failedBodyProjectCode';
      else if (hasProject) bodyKey = 'events-scripts:script.exit.failedBodyProject';
      else if (hasCode) bodyKey = 'events-scripts:script.exit.failedBodyCode';
      else bodyKey = 'events-scripts:script.exit.failedBody';
    } else if (hasProject && hasDuration) bodyKey = 'events-scripts:script.exit.successBodyProjectDuration';
    else if (hasProject) bodyKey = 'events-scripts:script.exit.successBodyProject';
    else if (hasDuration) bodyKey = 'events-scripts:script.exit.successBodyDuration';
    else bodyKey = 'events-scripts:script.exit.successBody';
    const body = t(bodyKey, formatParams, targetLocale);
    return { title: title, body: body };
  }

  if (descriptor.type === 'update.available') {
    const title = t('events:update.available.title', {}, targetLocale);
    const body = params.version
      ? t('events:update.available.bodyVersion', { version: params.version }, targetLocale)
      : t('events:update.available.body', {}, targetLocale);
    return { title: title, body: body };
  }

  if (descriptor.type === 'deadline') {
    const diff = Number(params.diffDays);
    let titleKey = 'events-projects:deadline.soon';
    if (diff < 0) titleKey = 'events-projects:deadline.overdue';
    else if (diff === 0) titleKey = 'events-projects:deadline.today';
    else if (diff === 1) titleKey = 'events-projects:deadline.tomorrow';
    const title = t(titleKey, {}, targetLocale);
    const dueDate = formatDeadlineDate(params.dueDate, targetLocale);
    const body = params.projectName
      ? t('events-projects:deadline.body', { projectName: params.projectName, dueDate: dueDate }, targetLocale)
      : t('events-projects:deadline.bodyDate', { dueDate: dueDate }, targetLocale);
    return { title: title, body: body };
  }

  return null;
}

function deriveLegacyDescriptor(item) {
  if (!item || typeof item !== 'object') return null;
  const action = item.action && typeof item.action === 'object' ? item.action : null;

  if (item.type === 'update') {
    const body = String(item.body || '');
    const match = /Версия\s+([^\s]+)\s+уже готова/.exec(body);
    const version = match ? match[1] : '';
    return normalizeNotificationDescriptor({ type: 'update.available', params: version ? { version: version } : {} });
  }

  if (item.type === 'capture') {
    const isTask = action && action.tab === 'checklist';
    const isNote = action && action.tab === 'notes';
    if (!isTask && !isNote) return null;
    const body = String(item.body || '');
    const pieces = body ? body.split(' · ') : [];
    const params = { kind: isTask ? 'task' : 'note' };
    if (action && action.projectId) params.projectId = String(action.projectId);
    if (pieces.length === 1) params.title = pieces[0];
    else if (pieces.length === 2) {
      params.title = pieces[0];
      params.projectName = pieces[1];
    } else if (pieces.length > 2) {
      params.title = pieces[0];
      params.projectName = pieces.slice(1).join(' · ');
    }
    const dedupe = String(item.dedupeKey || '');
    if (dedupe.indexOf('capture:') === 0) params.itemId = dedupe.slice(8);
    return normalizeNotificationDescriptor({ type: 'capture', params: params });
  }

  if (item.type === 'script' && action && action.projectId && action.scriptId) {
    const body = String(item.body || '');
    const pieces = body ? body.split(' · ') : [];
    const failed = /ошибк/i.test(String(item.title || ''));
    const params = {
      failed: failed,
      projectId: String(action.projectId),
      scriptId: String(action.scriptId)
    };
    if (pieces[0]) params.scriptName = pieces[0];
    if (pieces[1]) params.projectName = pieces[1];
    return normalizeNotificationDescriptor({ type: 'script.exit', params: params });
  }

  return null;
}

function migrateNotificationHistory(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(function(item) {
    return item && typeof item === 'object' && item.id;
  }).map(function(item) {
    const copy = Object.assign({}, item);
    if (copy.descriptor !== undefined) {
      const normalized = normalizeNotificationDescriptor(copy.descriptor);
      if (normalized) copy.descriptor = normalized;
      else delete copy.descriptor;
    }
    if (!copy.descriptor) {
      const derived = deriveLegacyDescriptor(copy);
      if (derived) copy.descriptor = derived;
    }
    return copy;
  });
}

/* ============================= Встроенные сущности ============================= */

const BUILTIN_IDS = Object.freeze({
  COMMENT_AUTHOR_ANONYMOUS: 'builtin:comment.authorAnonymous',
  VERSION_INITIAL: 'builtin:version.initial',
  PLACE_HOME: 'builtin:place.home',
  PLACE_DESKTOP: 'builtin:place.desktop',
  PLACE_DOCUMENTS: 'builtin:place.documents',
  PLACE_DOWNLOADS: 'builtin:place.downloads',
  PLACE_PICTURES: 'builtin:place.pictures',
  PLACE_VIDEOS: 'builtin:place.videos',
  PLACE_MUSIC: 'builtin:place.music',
  PLACE_DESKTOP_ONEDRIVE: 'builtin:place.desktopOneDrive',
  PLACE_DOCUMENTS_ONEDRIVE: 'builtin:place.documentsOneDrive',
  TEMPLATE_WEB: 'builtin:template.web',
  TEMPLATE_MOBILE: 'builtin:template.mobile',
  TEMPLATE_DESIGN: 'builtin:template.design',
  TEMPLATE_RESEARCH: 'builtin:template.research'
});

const BUILTIN_KEY_RE = /^builtin:([A-Za-z0-9_.-]+)$/;

// Точные legacy-значения по умолчанию, которые до этапа 12 хранились русским
// текстом. Используются только для миграции/импорта; пользовательские значения
// сюда не входят.
const LEGACY_BUILTIN_VALUES = Object.freeze({
  'comment.authorAnonymous': 'Аноним',
  'version.initial': 'Начальная'
});

function migrateBuiltinValue(value, builtinKey) {
  if (typeof value !== 'string') return value;
  const id = 'builtin:' + builtinKey;
  if (value === id) return value;
  if (Object.prototype.hasOwnProperty.call(LEGACY_BUILTIN_VALUES, builtinKey) &&
      value === LEGACY_BUILTIN_VALUES[builtinKey]) {
    return id;
  }
  return value;
}

function builtinCatalogKey(id) {
  const match = BUILTIN_KEY_RE.exec(String(id || ''));
  if (!match) return null;
  return 'builtins:' + match[1];
}

function translateBuiltin(id, fallback, locale) {
  const key = builtinCatalogKey(id);
  if (!key) return fallback !== undefined ? fallback : String(id || '');
  if (!has(key, locale)) return fallback !== undefined ? fallback : String(id || '');
  return t(key, {}, locale);
}

/* ============================= Браузер ============================= */

const BROWSER_LOAD_ERROR_KEYS = Object.freeze({
  '-105': 'hostNotFound',
  '-106': 'internetDisconnected',
  '-102': 'connectionRefused',
  '-118': 'timeout',
  '-101': 'connectionReset',
  '-109': 'addressUnreachable',
  '-107': 'sslError',
  '-310': 'tooManyRedirects',
  '-6': 'fileNotFound',
  '-2': 'loadFailed',
  '-20': 'blocked'
});

const BROWSER_LOAD_ERROR_CODES = Object.freeze({
  '-105': 'BROWSER_LOAD_HOST_NOT_FOUND',
  '-106': 'BROWSER_LOAD_INTERNET_DISCONNECTED',
  '-102': 'BROWSER_LOAD_CONNECTION_REFUSED',
  '-118': 'BROWSER_LOAD_TIMEOUT',
  '-101': 'BROWSER_LOAD_CONNECTION_RESET',
  '-109': 'BROWSER_LOAD_ADDRESS_UNREACHABLE',
  '-107': 'BROWSER_LOAD_SSL_ERROR',
  '-310': 'BROWSER_LOAD_TOO_MANY_REDIRECTS',
  '-6': 'BROWSER_LOAD_FILE_NOT_FOUND',
  '-2': 'BROWSER_LOAD_FAILED',
  '-20': 'BROWSER_LOAD_BLOCKED'
});

const BROWSER_NOTICE_KEYS = Object.freeze({
  BROWSER_TAB_LIMIT: 'notice.tabLimit',
  BROWSER_BOOKMARK_UNSUPPORTED: 'notice.bookmarkUnsupported',
  BROWSER_BOOKMARK_ADDED: 'notice.bookmarkAdded',
  BROWSER_BOOKMARK_REMOVED: 'notice.bookmarkRemoved',
  BROWSER_HISTORY_CLEARED: 'notice.historyCleared',
  BROWSER_ADDRESS_COPIED: 'notice.addressCopied',
  BROWSER_ADDRESS_INVALID: 'notice.addressInvalid',
  BROWSER_DOWNLOAD_STARTED: 'notice.downloadStarted',
  BROWSER_DOWNLOAD_FINISHED: 'notice.downloadFinished',
  BROWSER_UNKNOWN: 'notice.unknown'
});

function browserLoadError(errorCode, locale) {
  const suffix = BROWSER_LOAD_ERROR_KEYS[String(errorCode)] || 'generic';
  const base = 'errors-browser:load.' + suffix + '.';
  return {
    code: BROWSER_LOAD_ERROR_CODES[String(errorCode)] || 'BROWSER_LOAD_FAILED',
    params: {},
    title: t(base + 'title', {}, locale),
    message: t(base + 'message', {}, locale)
  };
}

function browserCertificateError(detail, locale) {
  return {
    code: 'BROWSER_CERTIFICATE_ERROR',
    params: {},
    title: t('errors-browser:certificate.title', {}, locale),
    message: t('errors-browser:certificate.message', {}, locale),
    detail: detail
  };
}

function browserNotice(code, params, locale) {
  const key = BROWSER_NOTICE_KEYS[code];
  if (!key) return { code: 'BROWSER_UNKNOWN', params: {}, text: t('errors-browser:notice.unknown', {}, locale) };
  const resolved = sanitizeParams(params);
  return {
    code: code,
    params: resolved,
    text: t('errors-browser:' + key, resolved, locale)
  };
}

module.exports = {
  FALLBACK_LOCALE,
  LOCALES_DIR,
  BUILTIN_IDS,
  ERROR_DEFINITIONS,
  NOTIFICATION_SCHEMAS,
  BROWSER_LOAD_ERROR_KEYS,
  BROWSER_LOAD_ERROR_CODES,
  BROWSER_NOTICE_KEYS,
  setLocale,
  resetLocale,
  getLocale,
  t,
  has,
  translateError,
  getErrorDefinition,
  makeFieldError,
  sanitizeParams,
  BackendError,
  backendError,
  getStatusCode,
  toErrorBody,
  errorResponse,
  sendErrorCode,
  sendCaughtError,
  validateNotificationDescriptor,
  normalizeNotificationDescriptor,
  makeNotificationDescriptor,
  renderNotificationDescriptor,
  migrateNotificationHistory,
  formatDeadlineDate,
  LEGACY_BUILTIN_VALUES,
  migrateBuiltinValue,
  builtinCatalogKey,
  translateBuiltin,
  browserLoadError,
  browserCertificateError,
  browserNotice
};
