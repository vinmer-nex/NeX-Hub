import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const backend = require(path.join(ROOT, 'electron', 'lib', 'backend-i18n.js'));

function mockRes() {
  const out = { status: null, body: null };
  return {
    out,
    status(code) { out.status = code; return this; },
    json(body) { out.body = body; return this; }
  };
}

test('every registered error code has a catalog key in ru/errors*.json', () => {
  for (const [code, def] of Object.entries(backend.ERROR_DEFINITIONS)) {
    assert.equal(typeof def.key, 'string', code + ' has no key');
    assert.equal(backend.has(def.namespace + ':' + def.key), true, code + ' missing ' + def.namespace + ':' + def.key);
  }
});

test('error responses keep legacy error and add code, params and fieldErrors', () => {
  const res = mockRes();
  backend.sendErrorCode(res, 'NOTE_TEXT_REQUIRED', {}, { field: 'text' });
  assert.equal(res.out.status, 400);
  assert.equal(res.out.body.code, 'NOTE_TEXT_REQUIRED');
  assert.equal(res.out.body.error, 'Текст заметки пуст');
  assert.deepEqual(res.out.body.params, {});
  assert.deepEqual(res.out.body.fieldErrors, [
    { field: 'text', code: 'NOTE_TEXT_REQUIRED', params: {} }
  ]);
});

test('params stay data-only and sanitized', () => {
  const body = backend.errorResponse('PROJECT_STATUS_INVALID', {
    status: 'legacy',
    allowed: 'active, paused, done, archive',
    nested: { secret: 'SQL' },
    fn: () => {}
  });
  assert.equal(body.code, 'PROJECT_STATUS_INVALID');
  assert.deepEqual(body.params, { status: 'legacy', allowed: 'active, paused, done, archive' });
  assert.match(body.error, /legacy/);
  assert.equal(body.error.includes('SQL'), false);
});

test('multiple field errors use VALIDATION_FAILED with stable field ids', () => {
  const err = backend.backendError('VALIDATION_FAILED', {}, {
    fieldErrors: [
      { field: 'name', code: 'PROJECT_NAME_REQUIRED' },
      { field: 'priority', code: 'PROJECT_PRIORITY_INVALID', params: { priority: 'x', allowed: 'p0-p4' } }
    ]
  });
  const body = backend.toErrorBody(err);
  assert.equal(body.code, 'VALIDATION_FAILED');
  assert.equal(body.error, 'Проверьте введённые данные');
  assert.deepEqual(body.fieldErrors, [
    { field: 'name', code: 'PROJECT_NAME_REQUIRED', params: {} },
    { field: 'priority', code: 'PROJECT_PRIORITY_INVALID', params: { priority: 'x', allowed: 'p0-p4' } }
  ]);
});

test('raw errors are hidden as SERVER_ERROR without stack, SQL or paths', () => {
  const body = backend.toErrorBody(new Error('SQLITE_ERROR: SELECT * FROM /home/user/secret.db'));
  assert.equal(body.code, 'SERVER_ERROR');
  assert.equal(body.error, 'Ошибка сервера');
  assert.deepEqual(body.params, {});
  assert.equal(JSON.stringify(body).includes('SQLITE'), false);
  assert.equal(JSON.stringify(body).includes('/home/user'), false);

  const legacyCategory = backend.toErrorBody({ code: 'AUTH' });
  assert.equal(legacyCategory.code, 'SERVER_ERROR');
  assert.equal(legacyCategory.error, 'Ошибка сервера');
});

test('detail is preserved only when explicitly passed and never enters error text', () => {
  const withDetail = backend.toErrorBody(backend.backendError('GIT_FAILED', {}, {
    detail: 'fatal: not a git repository /tmp/repo'
  }));
  assert.equal(withDetail.code, 'GIT_FAILED');
  assert.equal(withDetail.error, 'Git завершился с ошибкой');
  assert.equal(withDetail.detail, 'fatal: not a git repository /tmp/repo');
  assert.equal(withDetail.error.includes('fatal'), false);
});

test('hint, candidates and extra compatibility fields are preserved', () => {
  const err = backend.backendError('PROJECT_AMBIGUOUS', { name: 'App' }, {
    candidates: [{ id: 'p1', name: 'App' }],
    runId: 'run_7'
  });
  const body = backend.toErrorBody(err);
  assert.equal(body.code, 'PROJECT_AMBIGUOUS');
  assert.equal(body.params.name, 'App');
  assert.deepEqual(body.candidates, [{ id: 'p1', name: 'App' }]);
  assert.equal(body.runId, 'run_7');
  assert.match(body.hint, /кандидатов/i);

  const noHint = backend.toErrorBody(backend.backendError('SCRIPT_NOT_FOUND'));
  assert.equal(noHint.hint, undefined);
});

test('categories and statuses map to HTTP statuses', () => {
  assert.equal(backend.getStatusCode(backend.backendError('AUTH_REQUIRED')), 401);
  assert.equal(backend.getStatusCode(backend.backendError('PROJECT_NOT_FOUND')), 404);
  assert.equal(backend.getStatusCode(backend.backendError('SCRIPT_ALREADY_RUNNING')), 409);
  assert.equal(backend.getStatusCode(backend.backendError('PAYLOAD_TOO_LARGE')), 413);
  assert.equal(backend.getStatusCode(backend.backendError('SERVER_ERROR')), 500);
  assert.equal(backend.getStatusCode(new Error('x')), 500);
  assert.equal(backend.getStatusCode({ category: 'DENIED' }), 400);
  assert.equal(backend.getStatusCode({ code: 'AUTH' }), 401);
});

test('browser load errors and notices are structured and localized', () => {
  const load = backend.browserLoadError(-105);
  assert.equal(load.code, 'BROWSER_LOAD_HOST_NOT_FOUND');
  assert.equal(load.title, 'Не удалось найти сайт');
  assert.deepEqual(load.params, {});
  assert.equal(backend.browserLoadError(-9999).code, 'BROWSER_LOAD_FAILED');

  const cert = backend.browserCertificateError('ERR_CERT_DATE_INVALID');
  assert.equal(cert.code, 'BROWSER_CERTIFICATE_ERROR');
  assert.equal(cert.detail, 'ERR_CERT_DATE_INVALID');

  const notice = backend.browserNotice('BROWSER_DOWNLOAD_STARTED', { filename: 'file.zip' });
  assert.equal(notice.code, 'BROWSER_DOWNLOAD_STARTED');
  assert.equal(notice.text, 'Загрузка: file.zip');
  assert.equal(backend.browserNotice('BROWSER_UNKNOWN', {}).code, 'BROWSER_UNKNOWN');
});

test('locale override changes translated text and reset restores fallback', () => {
  backend.setLocale('en');
  // en catalogs intentionally empty until stage 14, so ru fallback is used.
  assert.equal(backend.translateError('NOTE_TEXT_REQUIRED'), 'Текст заметки пуст');
  backend.setLocale('ru');
  assert.equal(backend.translateError('NOTE_TEXT_REQUIRED'), 'Текст заметки пуст');
  backend.resetLocale();
});
