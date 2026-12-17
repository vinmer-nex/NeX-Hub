import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const backend = require(path.join(ROOT, 'electron', 'lib', 'backend-i18n.js'));

test('descriptor validation accepts data params and rejects formatted or unknown values', () => {
  const ok = backend.validateNotificationDescriptor({
    type: 'deadline',
    params: { projectId: 'p1', projectName: 'Проект', dueDate: '2026-12-18', diffDays: 1 }
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.descriptor.type, 'deadline');

  const formattedDate = backend.validateNotificationDescriptor({
    type: 'deadline',
    params: { projectId: 'p1', dueDate: '18 декабря', diffDays: 1 }
  });
  assert.equal(formattedDate.ok, false);
  assert.equal(formattedDate.code, 'DESCRIPTOR_PARAM_INVALID');
  assert.equal(formattedDate.field, 'dueDate');

  assert.equal(backend.validateNotificationDescriptor({ type: 'unknown', params: {} }).code, 'DESCRIPTOR_UNKNOWN_TYPE');
  assert.equal(backend.validateNotificationDescriptor({ type: 'update.available', params: { extra: 'x' } }).code, 'DESCRIPTOR_PARAM_UNKNOWN');
  assert.equal(backend.validateNotificationDescriptor({ type: 'script.exit', params: { failed: false } }).code, 'DESCRIPTOR_PARAM_REQUIRED');
  assert.equal(backend.validateNotificationDescriptor({ type: 'capture', params: { kind: 'other' } }).code, 'DESCRIPTOR_PARAM_INVALID');
  assert.equal(backend.validateNotificationDescriptor(null).code, 'DESCRIPTOR_INVALID');
});

test('notification descriptors store raw dates and render them at display time', () => {
  const descriptor = backend.makeNotificationDescriptor('deadline', {
    projectId: 'p1',
    projectName: 'Проект',
    dueDate: '2026-12-18',
    diffDays: 1
  });
  assert.deepEqual(descriptor, {
    type: 'deadline',
    params: { projectId: 'p1', projectName: 'Проект', dueDate: '2026-12-18', diffDays: 1 }
  });
  const serialized = JSON.stringify(descriptor);
  assert.equal(serialized.includes('декабря'), false);
  assert.equal(serialized.includes('завтра'), false);
  assert.match(descriptor.params.dueDate, /^\d{4}-\d{2}-\d{2}$/);

  const ru = backend.renderNotificationDescriptor(descriptor, 'ru');
  assert.equal(ru.title, 'Дедлайн завтра');
  assert.equal(ru.body, 'Проект · 18 декабря');

  const en = backend.renderNotificationDescriptor(descriptor, 'en');
  assert.equal(en.body, 'Проект · December 18');

  const overdue = backend.renderNotificationDescriptor({
    type: 'deadline',
    params: { projectId: 'p1', dueDate: '2026-12-10', diffDays: -8 }
  }, 'ru');
  assert.equal(overdue.title, 'Просрочен дедлайн');
  assert.equal(overdue.body, '10 декабря');

  const opaque = backend.validateNotificationDescriptor({
    type: 'deadline',
    params: { projectId: 'project%20with spaces/1', dueDate: '2026-12-18', diffDays: 0 }
  });
  assert.equal(opaque.ok, true);
});

test('script and capture descriptors render from ids, numbers and names only', () => {
  const failed = backend.makeNotificationDescriptor('script.exit', {
    failed: true,
    projectId: 'p1',
    scriptId: 's1',
    scriptName: 'build',
    projectName: 'App',
    exitCode: 2
  });
  assert.equal(JSON.stringify(failed).includes('код 2'), false);
  const renderedFailed = backend.renderNotificationDescriptor(failed, 'ru');
  assert.equal(renderedFailed.title, 'Скрипт завершился с ошибкой');
  assert.equal(renderedFailed.body, 'build · App · код 2');

  const ok = backend.makeNotificationDescriptor('script.exit', {
    failed: false,
    projectId: 'p1',
    scriptId: 's1',
    scriptName: 'dev',
    durationMs: 12400
  });
  const renderedOk = backend.renderNotificationDescriptor(ok, 'ru');
  assert.equal(renderedOk.title, 'Скрипт завершён');
  assert.equal(renderedOk.body, 'dev · 12 с');

  const capture = backend.makeNotificationDescriptor('capture', {
    kind: 'note',
    title: 'Идея',
    projectName: 'App',
    projectId: 'p1',
    itemId: 'n1'
  });
  const renderedCapture = backend.renderNotificationDescriptor(capture, 'ru');
  assert.equal(renderedCapture.title, 'Заметка добавлена');
  assert.equal(renderedCapture.body, 'Идея · App');
});

test('legacy notification history migrates idempotently and keeps old entries readable', () => {
  const legacy = [
    {
      id: 'n1',
      type: 'update',
      title: 'Доступно обновление',
      body: 'Версия 2.4.0 уже готова к установке.',
      createdAt: 3
    },
    {
      id: 'n2',
      type: 'capture',
      title: 'Заметка добавлена',
      body: 'Идея · App',
      action: { view: 'detail', projectId: 'p1', tab: 'notes' },
      dedupeKey: 'capture:n1',
      createdAt: 2
    },
    {
      id: 'n3',
      type: 'script',
      title: 'Скрипт завершился с ошибкой',
      body: 'build · App',
      action: { view: 'detail', projectId: 'p1', scriptId: 's1', tab: 'scripts' },
      createdAt: 1
    },
    {
      id: 'n4',
      type: 'custom',
      title: 'Старое уведомление',
      body: 'Без дескриптора',
      createdAt: 0
    }
  ];

  const migrated = backend.migrateNotificationHistory(legacy);
  assert.equal(migrated.length, 4);
  assert.deepEqual(migrated[0].descriptor, {
    type: 'update.available',
    params: { version: '2.4.0' }
  });
  assert.deepEqual(migrated[1].descriptor, {
    type: 'capture',
    params: { kind: 'note', projectId: 'p1', title: 'Идея', projectName: 'App', itemId: 'n1' }
  });
  assert.deepEqual(migrated[2].descriptor, {
    type: 'script.exit',
    params: { failed: true, projectId: 'p1', scriptId: 's1', scriptName: 'build', projectName: 'App' }
  });
  assert.equal(migrated[3].descriptor, undefined);
  assert.equal(migrated[3].title, 'Старое уведомление');
  assert.equal(migrated[3].body, 'Без дескриптора');

  const again = backend.migrateNotificationHistory(migrated);
  assert.equal(JSON.stringify(again), JSON.stringify(migrated));
});

test('invalid stored descriptors are dropped or rebuilt from legacy data', () => {
  const items = [{
    id: 'n1',
    type: 'capture',
    title: 'Задача добавлена',
    body: 'Сделать · App',
    action: { view: 'detail', projectId: 'p1', tab: 'checklist' },
    dedupeKey: 'capture:task_1',
    descriptor: { type: 'deadline', params: { dueDate: 'завтра' } },
    createdAt: 1
  }];
  const migrated = backend.migrateNotificationHistory(items);
  assert.equal(migrated[0].descriptor.type, 'capture');
  assert.equal(migrated[0].descriptor.params.kind, 'task');
  assert.equal(migrated[0].descriptor.params.title, 'Сделать');
  assert.equal(migrated[0].descriptor.params.itemId, 'task_1');
});
