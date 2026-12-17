import test from 'node:test';
import assert from 'node:assert/strict';
import { loadI18nFromDisk } from '../../client/js/i18n/node.mjs';
import { createFormatters } from '../../client/js/i18n/format.mjs';
import {
  ERROR_KEYS,
  FIELD_KEYS,
  createErrorFromResponse,
  getErrorMessage,
  getFieldErrors,
  formatFieldErrors,
  getErrorHint,
  getErrorCandidates,
  getErrorDetail,
  getErrorDetails,
  formatErrorDetails,
  renderErrorBlockHTML,
  isFolderMissingError
} from '../../client/js/utils/errors.mjs';
import {
  normalizeNotificationDescriptor,
  normalizeNotificationItem,
  renderNotificationDescriptor,
  renderNotificationItem,
  renderNotificationTime
} from '../../client/js/utils/notifications-render.mjs';

const i18n = await loadI18nFromDisk({ mode: 'production', locale: 'ru' });
const t = i18n.t;
const format = i18n.format;

async function captureWarnings(fn) {
  const original = console.warn;
  const warnings = [];
  console.warn = (...args) => { warnings.push(args); };
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return warnings;
}

test('transport error keeps legacy text and structured fields', () => {
  const err = createErrorFromResponse(400, {
    error: 'legacy message',
    message: 'legacy message',
    code: 'VALIDATION_FAILED',
    params: { count: 2 },
    fieldErrors: [{ field: 'name', code: 'PROJECT_NAME_REQUIRED', params: {} }],
    hint: 'legacy hint',
    candidates: [{ id: 'p1', name: 'App' }],
    detail: 'stack: internal'
  }, 'fallback');
  assert.equal(err instanceof Error, true);
  assert.equal(err.message, 'legacy message');
  assert.equal(err.error, 'legacy message');
  assert.equal(err.status, 400);
  assert.equal(err.code, 'VALIDATION_FAILED');
  assert.deepEqual(err.params, { count: 2 });
  assert.equal(err.fieldErrors.length, 1);
  assert.equal(err.hint, 'legacy hint');
  assert.deepEqual(err.candidates, [{ id: 'p1', name: 'App' }]);
  assert.equal(err.detail, 'stack: internal');
  assert.equal(isFolderMissingError(err), false);
});

test('known error codes translate through errors* catalogs with params and field labels', async () => {
  const notFound = createErrorFromResponse(404, { error: 'Not found', code: 'NOT_FOUND', params: {} });
  assert.equal(getErrorMessage(notFound, t), 'Не найдено');

  const invalidInput = createErrorFromResponse(400, {
    error: 'legacy validation',
    code: 'VALIDATION_FAILED',
    params: {},
    fieldErrors: [
      { field: 'name', code: 'PROJECT_NAME_REQUIRED', params: {} },
      { field: 'text', code: 'TASK_TEXT_REQUIRED', params: {} }
    ]
  });
  const message = getErrorMessage(invalidInput, t);
  assert.equal(message, 'Название: Название обязательно; Текст: Текст задачи обязателен');
  const fields = getFieldErrors(invalidInput, t);
  assert.deepEqual(fields.map((item) => item.label), ['Название', 'Текст']);
  assert.equal(formatFieldErrors(invalidInput, t), message);

  await captureWarnings(() => {
    const unknownField = createErrorFromResponse(400, {
      error: 'legacy',
      code: 'BAD_REQUEST',
      params: {},
      fieldErrors: [{ field: 'custom_field', code: 'UNKNOWN_FIELD_CODE', message: 'raw field text' }]
    });
    assert.equal(getFieldErrors(unknownField, t)[0].label, 'custom_field');
  });
});

test('legacy and unknown codes fall back to stored text and log without throwing', async () => {
  const warnings = await captureWarnings(() => {
    const legacy = createErrorFromResponse(403, { error: 'Доступ запрещён без кода' }, 'fallback');
    assert.equal(getErrorMessage(legacy, t), 'Доступ запрещён без кода');

    const unknown = createErrorFromResponse(500, {
      error: 'Старый текст ошибки',
      code: 'TOTALLY_UNKNOWN_CODE',
      params: { x: 1 }
    });
    assert.equal(getErrorMessage(unknown, t), 'Старый текст ошибки');

    const plain = new Error('raw local error');
    assert.equal(getErrorMessage(plain, t), 'raw local error');

    const stringFailure = getErrorMessage('string failure', t);
    assert.equal(stringFailure, 'string failure');
  });
  assert.equal(warnings.length >= 3, true);
});

test('hints, candidates and raw details are separate from the main message', () => {
  const err = createErrorFromResponse(400, {
    error: 'legacy',
    code: 'MCP_INVALID_ARGS',
    params: { count: 1 },
    hint: 'legacy hint',
    candidates: [{ id: 'p1', name: 'App' }, 'second'],
    detail: 'RAW_STACK_TRACE_LINE'
  });
  assert.equal(getErrorMessage(err, t), 'Некорректные аргументы');
  const expectedHint = 'Проверьте обязательные поля и типы в схеме инструмента (tools/list).';
  assert.equal(getErrorHint(err, t), expectedHint);
  assert.equal(JSON.stringify(getErrorCandidates(err)), JSON.stringify([{ id: 'p1', name: 'App' }, 'second']));
  assert.equal(getErrorDetail(err), 'RAW_STACK_TRACE_LINE');
  const details = getErrorDetails(err, t);
  assert.equal(details.hint, expectedHint);
  assert.equal(details.detail, 'RAW_STACK_TRACE_LINE');
  const text = formatErrorDetails(err, t);
  assert.match(text, /Проверьте обязательные поля/);
  assert.match(text, /App \(p1\)/);
  assert.match(text, /RAW_STACK_TRACE_LINE/);

  const block = renderErrorBlockHTML(err, t);
  const beforeDetails = block.split('<details')[0];
  assert.equal(beforeDetails.includes('RAW_STACK_TRACE_LINE'), false);
  assert.equal(beforeDetails.includes('Проверьте обязательные поля'), false);
  assert.match(block, /<details class="error-details">/);
  assert.match(block, /RAW_STACK_TRACE_LINE/);

  const xss = renderErrorBlockHTML(createErrorFromResponse(400, {
    error: 'bad <script>',
    code: 'MCP_INVALID_ARGS',
    params: { count: 1 },
    detail: '<img src=x>'
  }), t);
  assert.equal(xss.includes('<script>'), false);
  assert.equal(xss.includes('<img'), false);
});

test('folder_missing legacy and structured variants are recognised', () => {
  const legacy = new Error('folder_missing');
  assert.equal(isFolderMissingError(legacy), true);
  const structured = createErrorFromResponse(400, {
    error: 'folder_missing',
    message: 'Папка проекта не найдена',
    code: 'PROJECT_FOLDER_MISSING'
  });
  assert.equal(isFolderMissingError(structured), true);
  assert.equal(getErrorMessage(structured, t), 'Папка проекта не найдена. Выберите её заново во вкладке «Файлы».');
});

test('every error and field key referenced by UI helpers exists in ru catalogs', () => {
  for (const code of Object.keys(ERROR_KEYS)) {
    assert.equal(i18n.has(ERROR_KEYS[code]), true, code + ' -> ' + ERROR_KEYS[code]);
  }
  for (const [id, key] of Object.entries(FIELD_KEYS)) {
    assert.equal(i18n.has(key), true, id + ' -> ' + key);
  }
  for (const key of ['errors-ui:hint', 'errors-ui:candidates', 'errors-ui:technicalDetail', 'errors-ui:details']) {
    assert.equal(i18n.has(key), true, key);
  }
});

test('notification descriptors render from params and keep legacy entries readable', () => {
  const deadline = {
    id: 'n1',
    type: 'deadline',
    title: 'Старое название',
    body: 'Старое тело',
    createdAt: Date.now() - 5 * 60 * 1000,
    descriptor: {
      type: 'deadline',
      params: { projectId: 'p1', projectName: 'Проект', dueDate: '2026-12-18', diffDays: 1 }
    }
  };
  const stored = normalizeNotificationItem(deadline);
  assert.deepEqual(stored.descriptor, deadline.descriptor);
  const ru = renderNotificationItem(stored, { t, format });
  assert.equal(ru.title, 'Дедлайн завтра');
  assert.equal(ru.body, 'Проект · 18 декабря');

  const enT = (key, params) => {
    const template = {
      'events-projects:deadline.tomorrow': 'Deadline tomorrow',
      'events-projects:deadline.body': '{projectName} · {dueDate}'
    }[key];
    if (!template) return key;
    return template.replace(/\{(\w+)\}/g, (m, name) => String(params && params[name] !== undefined ? params[name] : m));
  };
  const en = renderNotificationItem(stored, { t: enT, format: createFormatters('en') });
  assert.equal(en.title, 'Deadline tomorrow');
  assert.equal(en.body, 'Проект · December 18');

  const legacy = normalizeNotificationItem({
    id: 'n2',
    type: 'update',
    title: 'Сохранённый заголовок',
    body: 'Сохранённое тело',
    createdAt: 10
  });
  assert.deepEqual(renderNotificationItem(legacy, { t, format }), {
    title: 'Сохранённый заголовок',
    body: 'Сохранённое тело'
  });

  const emptyLegacy = normalizeNotificationItem({ id: 'n3', type: 'unknown', title: '', body: '' });
  assert.equal(renderNotificationItem(emptyLegacy, { t, format }).title, 'Уведомление');

  const invalid = normalizeNotificationItem({
    id: 'n4',
    type: 'capture',
    title: 'Старый текст',
    body: 'Старое тело',
    descriptor: { type: 'unknown', params: {} }
  });
  assert.equal(invalid.descriptor, null);
  assert.equal(renderNotificationItem(invalid, { t, format }).title, 'Старый текст');

  const script = renderNotificationDescriptor({
    type: 'script.exit',
    params: { failed: true, projectId: 'p1', scriptId: 's1', scriptName: 'build', projectName: 'App', exitCode: 2 }
  }, t, format);
  assert.deepEqual(script, { title: 'Скрипт завершился с ошибкой', body: 'build · App · код 2' });

  assert.equal(normalizeNotificationDescriptor({ type: 'capture', params: { kind: 'bogus' } }), null);
});

test('notification relative time follows the active formatter and ru/en locales', () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const item = { id: 'n1', createdAt: now - 5 * 60 * 1000 };
  const ru = renderNotificationTime(item, format, now);
  assert.match(ru, /5 минут/);
  const en = renderNotificationTime(item, createFormatters('en'), now);
  assert.match(en, /5 minutes/);
  const legacyStyle = renderNotificationTime(item, () => '5 минут назад');
  assert.equal(legacyStyle, '5 минут назад');
});
