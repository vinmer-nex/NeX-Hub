/**
 * DOM-free notification rendering helpers (stage 14).
 *
 * Notification history stores a structured `descriptor` (`type` + raw data
 * `params`) next to the legacy `title`/`body`. Rendering happens when the panel
 * is drawn, using the active language so existing entries follow a live switch
 * and relative time is formatted by `format.*`.
 */

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SCHEMAS = Object.freeze({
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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validParam(spec, value) {
  if (!spec) return false;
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

export function normalizeNotificationDescriptor(input) {
  if (!isPlainObject(input)) return null;
  const schema = SCHEMAS[input.type];
  if (!schema) return null;
  if (!isPlainObject(input.params)) return null;
  const raw = input.params;
  for (const key of Object.keys(raw)) {
    if (!Object.prototype.hasOwnProperty.call(schema.params, key)) return null;
  }
  for (const key of schema.required) {
    if (raw[key] === undefined || raw[key] === null) return null;
  }
  const params = {};
  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (value === undefined || (value === null && !schema.required.includes(key))) continue;
    if (!validParam(schema.params[key], value)) return null;
    params[key] = value;
  }
  return { type: input.type, params: params };
}

function tr(t, key, params, fallback) {
  if (typeof t !== 'function') return fallback === undefined ? '' : fallback;
  try {
    const value = t(key, params && typeof params === 'object' ? params : {});
    if (typeof value === 'string' && value && value !== key) return value;
    return fallback === undefined ? '' : fallback;
  } catch (e) {
    return fallback === undefined ? '' : fallback;
  }
}

function formatDeadlineDate(rawDate, format) {
  const value = String(rawDate || '');
  if (!ISO_DATE_RE.test(value)) return value;
  if (!format || typeof format.formatDateOnly !== 'function') return value;
  try {
    return format.formatDateOnly(value, { day: 'numeric', month: 'long', fallback: value });
  } catch (e) {
    return value;
  }
}

/**
 * Render a validated descriptor with the current translator/formatters.
 * Returns `null` when the descriptor is invalid or unknown.
 */
export function renderNotificationDescriptor(descriptor, t, format) {
  const normalized = normalizeNotificationDescriptor(descriptor);
  if (!normalized) return null;
  const type = normalized.type;
  const params = normalized.params;

  if (type === 'capture') {
    const isTask = params.kind === 'task';
    const title = tr(t, isTask ? 'events-projects:capture.taskTitle' : 'events-projects:capture.noteTitle', {});
    const titleValue = params.title || '';
    const projectName = params.projectName || '';
    let bodyKey = '';
    if (titleValue && projectName) bodyKey = 'events-projects:capture.bodyBoth';
    else if (titleValue) bodyKey = 'events-projects:capture.bodyTitle';
    else if (projectName) bodyKey = 'events-projects:capture.bodyProject';
    const body = bodyKey ? tr(t, bodyKey, { title: titleValue, projectName: projectName }) : '';
    return { title: title, body: body };
  }

  if (type === 'script.exit') {
    const failed = params.failed === true;
    const title = tr(t, failed ? 'events-scripts:script.exit.failedTitle' : 'events-scripts:script.exit.successTitle', {});
    const scriptName = params.scriptName || tr(t, 'events-scripts:script.exit.untitledName', {});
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
    return { title: title, body: tr(t, bodyKey, formatParams) };
  }

  if (type === 'update.available') {
    const title = tr(t, 'events:update.available.title', {});
    const body = params.version
      ? tr(t, 'events:update.available.bodyVersion', { version: params.version })
      : tr(t, 'events:update.available.body', {});
    return { title: title, body: body };
  }

  if (type === 'deadline') {
    const diff = Number(params.diffDays);
    let titleKey = 'events-projects:deadline.soon';
    if (diff < 0) titleKey = 'events-projects:deadline.overdue';
    else if (diff === 0) titleKey = 'events-projects:deadline.today';
    else if (diff === 1) titleKey = 'events-projects:deadline.tomorrow';
    const title = tr(t, titleKey, {});
    const dueDate = formatDeadlineDate(params.dueDate, format);
    const body = params.projectName
      ? tr(t, 'events-projects:deadline.body', { projectName: params.projectName, dueDate: dueDate })
      : tr(t, 'events-projects:deadline.bodyDate', { dueDate: dueDate });
    return { title: title, body: body };
  }

  return null;
}

export function normalizeNotificationItem(item, fallbackNow) {
  if (!item || typeof item !== 'object' || !item.id) return null;
  return {
    id: String(item.id),
    type: typeof item.type === 'string' && item.type ? item.type : 'info',
    title: typeof item.title === 'string' ? item.title : '',
    body: typeof item.body === 'string' ? item.body : '',
    descriptor: normalizeNotificationDescriptor(item.descriptor),
    createdAt: Number(item.createdAt) || fallbackNow || Date.now(),
    read: !!item.read,
    userId: item.userId == null ? null : item.userId,
    action: item.action && typeof item.action === 'object' ? item.action : null
  };
}

/**
 * Resolve the visible title/body of a stored notification at display time.
 * Legacy items without a descriptor keep their saved text; items with neither
 * text nor a descriptor get a neutral fallback title.
 */
export function renderNotificationItem(item, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const t = opts.t;
  const format = opts.format;
  const it = item || {};
  const storedTitle = typeof it.title === 'string' ? it.title : '';
  const storedBody = typeof it.body === 'string' ? it.body : '';
  const descriptor = normalizeNotificationDescriptor(it.descriptor);
  if (descriptor) {
    const rendered = renderNotificationDescriptor(descriptor, t, format);
    if (rendered && (rendered.title || rendered.body)) {
      return {
        title: rendered.title || storedTitle || tr(t, 'widgets:notifications.defaultTitle', {}),
        body: rendered.body || storedBody
      };
    }
  }
  return {
    title: storedTitle || tr(t, 'widgets:notifications.defaultTitle', {}),
    body: storedBody
  };
}

export function renderNotificationTime(item, formatOrFn, now) {
  const value = item && item.createdAt !== undefined ? item.createdAt : item;
  try {
    if (typeof formatOrFn === 'function') {
      const legacy = now === undefined ? formatOrFn(value) : formatOrFn(value, now);
      return typeof legacy === 'string' ? legacy : '';
    }
    if (!formatOrFn || typeof formatOrFn.formatRelativeTime !== 'function') return '';
    const relative = formatOrFn.formatRelativeTime(value, now === undefined ? {} : { now: now });
    return typeof relative === 'string' ? relative : '';
  } catch (e) {
    return '';
  }
}

export const NOTIFICATION_TYPES = Object.freeze(Object.keys(SCHEMAS));
