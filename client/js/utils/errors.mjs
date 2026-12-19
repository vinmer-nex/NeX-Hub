/**
 * Shared UI error helpers (stage 14).
 *
 * The module is DOM-free ESM so it can be exercised in plain Node tests.
 * Translations are resolved through the caller's `t(key, params)` so every
 * screen uses the active language and can re-render after a live switch.
 *
 * Contract:
 * - Known backend error codes are translated through the `errors*` catalogs.
 * - Field ids are stable ASCII ids; their labels live in `errors-ui:field.<id>`.
 * - Unknown codes and legacy errors without a code fall back to the stored
 *   legacy text and log a warning instead of breaking the UI.
 * - Technical details (`detail`), hints and candidates are exposed separately
 *   and only rendered inside collapsible details, never as the main message.
 */

export const ERROR_KEYS = Object.freeze({
  "SERVER_ERROR": "errors:server",
  "NOT_FOUND": "errors:not_found",
  "BAD_REQUEST": "errors:bad_request",
  "INVALID_URL": "errors:invalid_url",
  "INVALID_JSON": "errors:invalid_json",
  "PAYLOAD_TOO_LARGE": "errors:payload_too_large",
  "VALIDATION_FAILED": "errors:validation_failed",
  "INVALID_LANGUAGE_MODE": "errors:invalid_language_mode",
  "PORT_INVALID": "errors:port_invalid",
  "AUTH_REQUIRED": "errors:auth.required",
  "AUTH_LOGIN_REQUIRED": "errors:auth.login_required",
  "AUTH_TOKEN_REQUIRED": "errors:auth.token_required",
  "AUTH_INVALID_CREDENTIALS": "errors:auth.invalid_credentials",
  "AUTH_INVALID_RECOVERY_CODE": "errors:auth.invalid_recovery_code",
  "AUTH_INVALID_CURRENT_PASSWORD": "errors:auth.invalid_current_password",
  "AUTH_ACCOUNT_NOT_FOUND": "errors:auth.account_not_found",
  "AUTH_INVALID_PASSWORD": "errors:auth.invalid_password",
  "AUTH_INVALID_PIN": "errors:auth.invalid_pin",
  "AUTH_INVALID_ACCOUNT": "errors:auth.invalid_account",
  "AUTH_LOGIN_EMPTY": "errors:auth.login_empty",
  "AUTH_PASSWORD_TOO_SHORT": "errors:auth.password_too_short",
  "AUTH_CREDENTIALS_REQUIRED": "errors:auth.credentials_required",
  "AUTH_USER_EXISTS": "errors:auth.user_exists",
  "AUTH_USERNAME_TAKEN": "errors:auth.username_taken",
  "AUTH_RECOVERY_LOGIN_REQUIRED": "errors:auth.recovery_login_required",
  "AUTH_NAME_REQUIRED": "errors:auth.name_required",
  "AUTH_NAME_TOO_LONG": "errors:auth.name_too_long",
  "AUTH_PIN_FORMAT": "errors:auth.pin_format",
  "AUTH_AVATAR_FILE_REQUIRED": "errors:auth.avatar_file_required",
  "AUTH_AVATAR_TYPES": "errors:auth.avatar_types",
  "AUTH_AVATAR_TOO_LARGE": "errors:auth.avatar_too_large",
  "AUTH_AUTO_LOCK_INVALID": "errors:auth.auto_lock_invalid",
  "SHELL_UNKNOWN": "errors:shell.unknown",
  "SHELL_NOT_FOUND": "errors:shell.not_found",
  "BROWSER_NOT_FOUND": "errors:browser.not_found",
  "INVALID_UPLOAD": "errors:upload.invalid_path",
  "INVALID_UPLOAD_FIELD": "errors:upload.invalid_field",
  "UPLOAD_FAILED": "errors:upload.failed",
  "API_ADDRESS_INVALID": "errors:api.address_invalid",
  "API_MCP_POST_ONLY": "errors:api.mcp_post_only",
  "API_METHOD_NOT_ALLOWED": "errors:api.method_not_allowed",
  "API_SERVER_CREATE_FAILED": "errors:api.server_create_failed",
  "API_PORT_BUSY": "errors:api.port_busy",
  "API_START_FAILED": "errors:api.start_failed",
  "MCP_UNKNOWN_TOOL": "errors:mcp.unknown_tool",
  "MCP_INVALID_ARGS": "errors:mcp.invalid_args",
  "MCP_PROJECT_ID_REQUIRED": "errors:mcp.project_id_required",
  "MCP_ARG_TYPE": "errors:mcp.arg.type",
  "MCP_ARG_ENUM": "errors:mcp.arg.enum",
  "MCP_ARG_MIN_LENGTH": "errors:mcp.arg.min_length",
  "MCP_ARG_MAX_LENGTH": "errors:mcp.arg.max_length",
  "MCP_ARG_PATTERN": "errors:mcp.arg.pattern",
  "MCP_ARG_MINIMUM": "errors:mcp.arg.minimum",
  "MCP_ARG_MAXIMUM": "errors:mcp.arg.maximum",
  "MCP_ARG_REQUIRED": "errors:mcp.arg.required",
  "MCP_ARG_UNKNOWN": "errors:mcp.arg.unknown",
  "PROJECT_NOT_FOUND": "errors-projects:project.not_found",
  "PROJECT_NAME_REQUIRED": "errors-projects:project.name_required",
  "PROJECT_NAME_EMPTY": "errors-projects:project.name_empty",
  "PROJECT_VERSION_FORMAT": "errors-projects:project.version_format",
  "PROJECT_NO_CHANGES": "errors-projects:project.no_changes",
  "PROJECT_STATUS_INVALID": "errors-projects:project.status_invalid",
  "PROJECT_PRIORITY_INVALID": "errors-projects:project.priority_invalid",
  "PROJECT_DATE_INVALID": "errors-projects:project.date_invalid",
  "PROJECT_COLOR_INVALID": "errors-projects:project.color_invalid",
  "PROJECT_HOURS_INVALID": "errors-projects:project.hours_invalid",
  "PROJECT_CREATE_FIRST": "errors-projects:project.create_first",
  "PROJECT_ID_REQUIRED": "errors-projects:project.id_required",
  "PROJECT_ID_REQUIRED_MCP": "errors-projects:project.id_required",
  "PROJECT_NOT_FOUND_BY_NAME": "errors-projects:project.not_found_by_name",
  "PROJECT_AMBIGUOUS": "errors-projects:project.ambiguous",
  "PROJECT_IMPORT_LIST_REQUIRED": "errors-projects:project.import_list_required",
  "PROJECT_IMPORT_MISSING_ID": "errors-projects:project.import_missing_id",
  "FOLDER_ENTITY_NOT_FOUND": "errors-projects:folder.not_found",
  "FOLDER_NAME_REQUIRED": "errors-projects:folder.name_required",
  "FOLDER_NAME_TOO_LONG": "errors-projects:folder.name_too_long",
  "FOLDER_PROJECT_NOT_FOUND": "errors-projects:folder.project_not_found",
  "FOLDER_DELETED": "errors-projects:folder.deleted",
  "FS_FOLDER_NOT_FOUND": "errors-projects:fs.folder_not_found",
  "FS_FOLDER_NOT_SELECTED": "errors-projects:fs.folder_not_selected",
  "FS_FOLDER_READ_FAILED": "errors-projects:fs.folder_read_failed",
  "FS_FOLDER_NOT_EXISTS": "errors-projects:fs.folder_not_exists",
  "FS_INVALID_PATH": "errors-projects:fs.invalid_path",
  "FS_PATH_NOT_FOUND": "errors-projects:fs.path_not_found",
  "FS_FILE_NOT_FOUND": "errors-projects:fs.file_not_found",
  "FS_SELECT_FILE": "errors-projects:fs.select_file",
  "FS_OPEN_BROWSER_FAILED": "errors-projects:fs.open_browser_failed",
  "FS_EDITOR_NOT_FOUND": "errors-projects:fs.editor_not_found",
  "FS_EDITOR_MISSING": "errors-projects:fs.editor_missing",
  "FS_EDITOR_START_FAILED": "errors-projects:fs.editor_start_failed",
  "FS_OPEN_EXPLORER_FAILED": "errors-projects:fs.open_explorer_failed",
  "NOTE_NOT_FOUND": "errors-projects:note.not_found",
  "NOTE_NOT_FOUND_BY_ID": "errors-projects:note.not_found_by_id",
  "NOTE_ID_REQUIRED": "errors-projects:note.id_required",
  "NOTE_TEXT_REQUIRED": "errors-projects:note.text_required",
  "NOTE_NO_CHANGES": "errors-projects:note.no_changes",
  "VERSION_NOT_FOUND": "errors-projects:version.not_found",
  "TASK_NOT_FOUND": "errors-projects:task.not_found",
  "TASK_NOT_FOUND_BY_ID": "errors-projects:task.not_found_by_id",
  "TASK_ID_INVALID": "errors-projects:task.id_invalid",
  "TASK_TEXT_REQUIRED": "errors-projects:task.text_required",
  "TASK_NO_CHANGES": "errors-projects:task.no_changes",
  "CATEGORY_NOT_FOUND": "errors-projects:category.not_found",
  "CATEGORY_NOT_FOUND_BY_ID": "errors-projects:category.not_found_by_id",
  "CATEGORY_NOT_FOUND_BY_NAME": "errors-projects:category.not_found_by_name",
  "CATEGORY_AMBIGUOUS": "errors-projects:category.ambiguous",
  "CATEGORY_EXISTS": "errors-projects:category.exists",
  "CATEGORY_ID_REQUIRED": "errors-projects:category.id_required",
  "CATEGORY_ID_INVALID": "errors-projects:category.id_invalid",
  "CATEGORY_NAME_REQUIRED": "errors-projects:category.name_required",
  "CATEGORY_NAME_EMPTY": "errors-projects:category.name_empty",
  "CATEGORY_POSITION_INVALID": "errors-projects:category.position_invalid",
  "CATEGORY_NO_CHANGES": "errors-projects:category.no_changes",
  "SUBTASK_NOT_FOUND": "errors-projects:subtask.not_found",
  "SUBTASK_TEXT_REQUIRED": "errors-projects:subtask.text_required",
  "MILESTONE_NOT_FOUND": "errors-projects:milestone.not_found",
  "MILESTONE_TITLE_REQUIRED": "errors-projects:milestone.title_required",
  "COMMENT_NOT_FOUND": "errors-projects:comment.not_found",
  "COMMENT_TEXT_REQUIRED": "errors-projects:comment.text_required",
  "PHOTO_NOT_FOUND": "errors-projects:photo.not_found",
  "FILE_NOT_FOUND": "errors-projects:file.not_found",
  "FILES_NOT_UPLOADED": "errors-projects:files.not_uploaded",
  "GIT_STATE": "errors-git:state.generic",
  "GIT_NO_FOLDER": "errors-git:state.no_folder",
  "GIT_INVALID_FOLDER": "errors-git:state.invalid_folder",
  "GIT_MISSING": "errors-git:state.git_missing",
  "GIT_TIMEOUT": "errors-git:state.timeout",
  "GIT_NOT_REPO": "errors-git:state.not_repo",
  "GIT_READ_FAILED": "errors-git:state.read_failed",
  "GIT_INVALID_HASH": "errors-git:commit.invalid_hash",
  "GIT_COMMIT_NOT_FOUND": "errors-git:commit.not_found",
  "GIT_FILE_NOT_SELECTED": "errors-git:files.not_selected",
  "GIT_COMMIT_MESSAGE_REQUIRED": "errors-git:commit.message_required",
  "GIT_AUTHOR_MISSING": "errors-git:commit.author_missing",
  "GIT_AUTHOR_NAME_REQUIRED": "errors-git:author.name_required",
  "GIT_AUTHOR_EMAIL_REQUIRED": "errors-git:author.email_required",
  "GIT_AUTHOR_NAME_INVALID": "errors-git:author.name_invalid",
  "GIT_AUTHOR_EMAIL_INVALID": "errors-git:author.email_invalid",
  "GIT_REMOTE_NOT_CONFIGURED": "errors-git:remote.not_configured",
  "GIT_NO_UPSTREAM": "errors-git:remote.no_upstream",
  "GIT_DETACHED_HEAD": "errors-git:remote.detached_head",
  "GIT_NO_COMMITS": "errors-git:commit.no_commits",
  "GIT_INVALID_BRANCH": "errors-git:branch.invalid_name",
  "GIT_STASH_FAILED": "errors-git:branch.stash_failed",
  "GIT_UNKNOWN_OPERATION": "errors-git:operation.unknown",
  "GIT_CONFLICTS_UNRESOLVED": "errors-git:operation.conflicts_unresolved",
  "GIT_FAILED": "errors-git:operation.failed",
  "GIT_INIT_MISSING": "errors-git:state.git_missing",
  "SCRIPT_NOT_FOUND": "errors-scripts:script.not_found",
  "SCRIPT_PROJECT_NOT_FOUND": "errors-scripts:script.project_not_found",
  "SCRIPT_NAME_REQUIRED": "errors-scripts:script.name_required",
  "SCRIPT_COMMAND_REQUIRED": "errors-scripts:script.command_required",
  "SCRIPT_COMMAND_EMPTY": "errors-scripts:script.command_empty",
  "SCRIPT_COMMAND_TOO_LONG": "errors-scripts:script.command_too_long",
  "SCRIPT_WORKDIR_NOT_RELATIVE": "errors-scripts:script.workdir_not_relative",
  "SCRIPT_WORKDIR_OUTSIDE": "errors-scripts:script.workdir_outside",
  "SCRIPT_WORKDIR_MISSING": "errors-scripts:script.workdir_missing",
  "SCRIPT_SHELL_UNKNOWN": "errors-scripts:script.shell_unknown",
  "SCRIPT_ENV_KEY_INVALID": "errors-scripts:script.env_key_invalid",
  "SCRIPT_LIST_REQUIRED": "errors-scripts:import.list_required",
  "SCRIPT_SELECT_AT_LEAST_ONE": "errors-scripts:import.select_at_least_one",
  "SCRIPT_IMPORT_LIMIT": "errors-scripts:import.limit",
  "SCRIPT_ORDER_REQUIRED": "errors-scripts:reorder.order_required",
  "SCRIPT_ORDER_INCOMPLETE": "errors-scripts:reorder.order_incomplete",
  "SCRIPT_ORDER_INVALID": "errors-scripts:reorder.order_invalid",
  "SCRIPT_FOLDER_NOT_SELECTED": "errors-scripts:script.folder_not_selected",
  "SCRIPT_ALREADY_RUNNING": "errors-scripts:run.already_running",
  "SCRIPT_SPAWN_FAILED": "errors-scripts:run.spawn_failed",
  "SCRIPT_STOP_FAILED": "errors-scripts:run.stop_failed",
  "SCRIPT_STOP_TIMEOUT": "errors-scripts:run.stop_timeout",
  "SCRIPT_TERMINAL_UNAVAILABLE": "errors-scripts:terminal.unavailable",
  "PROJECT_FOLDER_MISSING": "errors-scripts:project.folder_missing",
  "PROJECT_FOLDER_NOT_SELECTED": "errors-scripts:project.folder_not_selected",
  "SHELL_SPAWN_FAILED": "errors-scripts:shell.spawn_failed",
  "SHELL_NOT_FOUND_SCRIPT": "errors-scripts:shell.not_found",
  "BROWSER_BOOKMARK_UNSUPPORTED": "errors-browser:bookmark.unsupported",
  "BROWSER_ADDRESS_INVALID": "errors-browser:address.invalid"
});

export const ERROR_HINT_KEYS = Object.freeze({
  "MCP_UNKNOWN_TOOL": "errors:mcp.hint_tools",
  "MCP_INVALID_ARGS": "errors:mcp.hint_args",
  "MCP_PROJECT_ID_REQUIRED": "errors:mcp.hint_project",
  "PROJECT_ID_REQUIRED_MCP": "errors:mcp.hint_project",
  "PROJECT_AMBIGUOUS": "errors-projects:project.hint_use_candidates",
  "CATEGORY_EXISTS": "errors-projects:category.hint_rename"
});

export const FIELD_KEYS = Object.freeze({
  autoLockMinutes: 'errors-ui:field.autoLockMinutes',
  avatar: 'errors-ui:field.avatar',
  branch: 'errors-ui:field.branch',
  categoryId: 'errors-ui:field.categoryId',
  color: 'errors-ui:field.color',
  command: 'errors-ui:field.command',
  currentPassword: 'errors-ui:field.currentPassword',
  date: 'errors-ui:field.date',
  email: 'errors-ui:field.email',
  env: 'errors-ui:field.env',
  estimatedHours: 'errors-ui:field.estimatedHours',
  hash: 'errors-ui:field.hash',
  id: 'errors-ui:field.id',
  message: 'errors-ui:field.message',
  name: 'errors-ui:field.name',
  newPassword: 'errors-ui:field.newPassword',
  noteId: 'errors-ui:field.noteId',
  number: 'errors-ui:field.number',
  operation: 'errors-ui:field.operation',
  order: 'errors-ui:field.order',
  password: 'errors-ui:field.password',
  pin: 'errors-ui:field.pin',
  port: 'errors-ui:field.port',
  position: 'errors-ui:field.position',
  priority: 'errors-ui:field.priority',
  projectId: 'errors-ui:field.projectId',
  projects: 'errors-ui:field.projects',
  recoveryCode: 'errors-ui:field.recoveryCode',
  scripts: 'errors-ui:field.scripts',
  shell: 'errors-ui:field.shell',
  status: 'errors-ui:field.status',
  target: 'errors-ui:field.target',
  taskId: 'errors-ui:field.taskId',
  text: 'errors-ui:field.text',
  title: 'errors-ui:field.title',
  username: 'errors-ui:field.username',
  version: 'errors-ui:field.version',
  workdir: 'errors-ui:field.workdir',
  arguments: 'errors-ui:field.arguments'
});

const GENERIC_CODES = new Set(['VALIDATION_FAILED', 'BAD_REQUEST', 'MCP_INVALID_ARGS']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeParams(params) {
  if (!isPlainObject(params)) return {};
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
    return item && typeof item === 'object' && typeof item.field === 'string' && item.field.trim();
  }).map(function(item) {
    return {
      field: item.field,
      code: typeof item.code === 'string' ? item.code : '',
      params: sanitizeParams(item.params),
      message: typeof item.message === 'string' ? item.message : ''
    };
  });
}

function legacyText(error) {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  if (typeof error !== 'object') return String(error);
  if (typeof error.error === 'string' && error.error) return error.error;
  if (typeof error.message === 'string' && error.message) return error.message;
  return '';
}

function logFallback(reason, error) {
  if (typeof console === 'undefined' || typeof console.warn !== 'function') return;
  const code = error && typeof error === 'object' && error.code ? String(error.code) : '';
  console.warn('[i18n] error fallback (' + reason + ')' + (code ? ' [' + code + ']' : ''), error);
}

function safeTranslate(t, key, params) {
  if (typeof t !== 'function' || !key) return null;
  try {
    const value = t(key, params && typeof params === 'object' ? params : {});
    if (typeof value !== 'string' || !value || value === key) return null;
    return value;
  } catch (e) {
    return null;
  }
}

export function isKnownErrorCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_KEYS, code);
}

export function isFolderMissingError(error) {
  if (!error || typeof error !== 'object') return false;
  return error.message === 'folder_missing' ||
    error.error === 'folder_missing' ||
    error.code === 'PROJECT_FOLDER_MISSING';
}

/**
 * Build an Error from an HTTP/IPC response body while keeping the legacy
 * `error`/`message` fields and all structured error fields.
 */
export function createErrorFromResponse(status, data, fallback) {
  const body = isPlainObject(data) ? data : {};
  const code = typeof body.code === 'string' ? body.code : '';
  const error = new Error(
    (typeof body.error === 'string' && body.error) ||
    (typeof body.message === 'string' && body.message) ||
    fallback ||
    ''
  );
  error.name = code ? 'ApiError' : 'Error';
  error.status = Number(status) || 0;
  error.error = error.message;
  error.code = code;
  error.params = sanitizeParams(body.params);
  error.fieldErrors = normalizeFieldErrors(body.fieldErrors);
  if (typeof body.hint === 'string' && body.hint) error.hint = body.hint;
  if (Array.isArray(body.candidates)) error.candidates = body.candidates.slice();
  if (body.detail !== undefined && body.detail !== null) error.detail = String(body.detail);
  if (body.data !== undefined) error.data = body.data;
  return error;
}

export function normalizeError(error, fallback) {
  if (error && typeof error === 'object') return error;
  return createErrorFromResponse(0, null, error != null ? String(error) : (fallback || ''));
}

export function getFieldLabel(field, t) {
  const id = typeof field === 'string' ? field : String(field || '');
  if (!id) return '';
  const key = FIELD_KEYS[id];
  if (key) {
    const label = safeTranslate(t, key);
    if (label) return label;
  }
  return id;
}

function resolveKnownMessage(code, params, t) {
  if (!isKnownErrorCode(code)) return null;
  return safeTranslate(t, ERROR_KEYS[code], sanitizeParams(params));
}

/**
 * Localized field validation errors. The form can place each item next to the
 * matching input; when it cannot, callers render the returned list together.
 */
export function getFieldErrorItems(error, t) {
  if (!error || typeof error !== 'object') return [];
  const list = normalizeFieldErrors(error.fieldErrors);
  if (!list.length) return [];
  const topParams = sanitizeParams(error.params);
  return list.map(function(item) {
    const params = Object.assign({}, topParams, item.params);
    let message = item.code ? resolveKnownMessage(item.code, params, t) : null;
    if (!message && item.message) {
      message = item.message;
      logFallback('legacy field error', { code: item.code, field: item.field });
    } else if (!message) {
      message = legacyText(error) || item.code || '';
      logFallback('unknown field error code', { code: item.code, field: item.field });
    }
    return {
      field: item.field,
      label: getFieldLabel(item.field, t),
      code: item.code,
      params: params,
      message: message
    };
  });
}

export function formatFieldErrors(error, t) {
  return getFieldErrorItems(error, t).map(function(item) {
    return item.label ? item.label + ': ' + item.message : item.message;
  }).join('; ');
}

export function getFieldErrors(error, t) {
  return getFieldErrorItems(error, t).map(function(item) {
    return {
      field: item.field,
      label: item.label,
      code: item.code,
      params: item.params,
      message: item.message
    };
  });
}

/**
 * Main user-facing error text.
 *
 * `options.includeFields === false` keeps the base message only (the caller
 * renders the field list separately, e.g. in a form block). Otherwise, when the
 * backend error is a generic validation failure with field errors, the list is
 * composed from localized field labels and messages.
 */
export function getErrorMessage(error, t, fallback, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (error == null) return fallback || '';
  if (typeof error === 'string') {
    logFallback('legacy string error', error);
    return error;
  }
  if (typeof error !== 'object') return fallback || String(error);

  const code = typeof error.code === 'string' ? error.code : '';
  const params = sanitizeParams(error.params);
  let message = null;

  if (code) {
    if (isKnownErrorCode(code)) {
      message = safeTranslate(t, ERROR_KEYS[code], params);
      if (!message) logFallback('missing catalog translation', error);
    } else {
      logFallback('unknown error code', error);
    }
  } else {
    logFallback('legacy error without code', error);
  }

  const items = getFieldErrorItems(error, t);
  const includeFields = opts.includeFields !== false &&
    items.length > 0 &&
    (!message || GENERIC_CODES.has(code) || items.length > 1);

  if (includeFields) {
    const formatted = items.map(function(item) {
      return item.label ? item.label + ': ' + item.message : item.message;
    }).join('; ');
    if (formatted) return formatted;
  }

  if (message) return message;

  const legacy = legacyText(error);
  if (legacy) return legacy;
  if (fallback) return fallback;
  if (typeof t === 'function') {
    const generic = safeTranslate(t, 'common:actions.error');
    if (generic) return generic;
  }
  return '';
}

export function getErrorHint(error, t) {
  if (!error || typeof error !== 'object') return '';
  const code = typeof error.code === 'string' ? error.code : '';
  if (code && ERROR_HINT_KEYS[code]) {
    const translated = safeTranslate(t, ERROR_HINT_KEYS[code], sanitizeParams(error.params));
    if (translated) return translated;
  }
  if (typeof error.hint === 'string' && error.hint) return error.hint;
  return '';
}

export function getErrorCandidates(error) {
  if (!error || typeof error !== 'object' || !Array.isArray(error.candidates)) return [];
  return error.candidates.filter(function(item) {
    return item !== null && item !== undefined && item !== '';
  });
}

export function getErrorDetail(error) {
  if (!error || typeof error !== 'object') return '';
  if (error.detail === undefined || error.detail === null) return '';
  return String(error.detail);
}

export function getErrorDetails(error, t) {
  const hint = getErrorHint(error, t);
  const candidates = getErrorCandidates(error);
  const detail = getErrorDetail(error);
  return { hint: hint, candidates: candidates, detail: detail };
}

export function formatErrorDetails(error, t) {
  const details = getErrorDetails(error, t);
  const lines = [];
  if (details.hint) lines.push(details.hint);
  if (details.candidates.length) {
    lines.push(details.candidates.map(function(candidate) {
      if (candidate && typeof candidate === 'object') {
        const name = candidate.name !== undefined ? String(candidate.name) : '';
        const id = candidate.id !== undefined ? String(candidate.id) : '';
        return name && id ? name + ' (' + id + ')' : (name || id);
      }
      return String(candidate);
    }).join(', '));
  }
  if (details.detail) lines.push(details.detail);
  return lines.join('\n');
}

export function hasErrorDetails(error, t) {
  const details = getErrorDetails(error, t);
  return Boolean(details.hint || details.candidates.length || details.detail);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function labelFor(t, key) {
  return safeTranslate(t, key) || '';
}

/**
 * Collapsible details block (hint, candidates, raw technical detail).
 * Technical detail is only placed here, never in the main message.
 */
export function renderErrorDetailsHTML(error, t, escape) {
  const esc = typeof escape === 'function' ? escape : escapeHtml;
  const details = getErrorDetails(error, t);
  const parts = [];
  if (details.hint) {
    parts.push('<div class="error-detail-row"><b>' + esc(labelFor(t, 'errors-ui:hint')) + '</b> ' +
      esc(details.hint) + '</div>');
  }
  if (details.candidates.length) {
    const list = details.candidates.map(function(candidate) {
      if (candidate && typeof candidate === 'object') {
        const name = candidate.name !== undefined ? String(candidate.name) : '';
        const id = candidate.id !== undefined ? String(candidate.id) : '';
        return '<li>' + esc(name && id ? name + ' (' + id + ')' : (name || id)) + '</li>';
      }
      return '<li>' + esc(candidate) + '</li>';
    }).join('');
    parts.push('<div class="error-detail-row"><b>' + esc(labelFor(t, 'errors-ui:candidates')) + '</b>' +
      '<ul class="error-candidates">' + list + '</ul></div>');
  }
  if (details.detail) {
    parts.push('<div class="error-detail-row"><b>' + esc(labelFor(t, 'errors-ui:technicalDetail')) + '</b>' +
      '<code class="error-detail-code">' + esc(details.detail) + '</code></div>');
  }
  if (!parts.length) return '';
  return '<details class="error-details"><summary>' + esc(labelFor(t, 'errors-ui:details')) +
    '</summary><div class="error-details-body">' + parts.join('') + '</div></details>';
}

/**
 * Complete persistent error block: main message, optional field list and
 * collapsible details. Safe to inject into innerHTML.
 */
export function renderErrorBlockHTML(error, t, fallback, escape) {
  const esc = typeof escape === 'function' ? escape : escapeHtml;
  const message = getErrorMessage(error, t, fallback, { includeFields: false });
  const fields = getFieldErrorItems(error, t);
  const fieldsHtml = fields.length
    ? '<ul class="error-fields">' + fields.map(function(item) {
        const label = item.label ? '<b>' + esc(item.label) + ':</b> ' : '';
        return '<li>' + label + esc(item.message) + '</li>';
      }).join('') + '</ul>'
    : '';
  const detailsHtml = renderErrorDetailsHTML(error, t, esc);
  let html = esc(message || fallback || '');
  if (fieldsHtml) html += fieldsHtml;
  if (detailsHtml) html += detailsHtml;
  return html;
}

export function renderErrorDetails(error, t, escape) {
  return renderErrorDetailsHTML(error, t, escape);
}
