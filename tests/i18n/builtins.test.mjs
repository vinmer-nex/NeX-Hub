import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const backend = require(path.join(ROOT, 'electron', 'lib', 'backend-i18n.js'));
const electronPath = require('electron');

function tempDbFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexhub-i18n-'));
  return path.join(dir, 'test.db');
}

function runDbScript(dbFile, script) {
  const dbModule = path.join(ROOT, 'electron', 'db.js');
  const result = spawnSync(electronPath, ['-e', script], {
    env: Object.assign({}, process.env, {
      DB_PATH: dbFile,
      ELECTRON_RUN_AS_NODE: '1'
    }),
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    throw new Error('child failed: ' + result.stderr + '\n' + result.stdout);
  }
  const lines = String(result.stdout || '').trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]);
}

const requireDb = (dbModule) => `const db = require(${JSON.stringify(dbModule)});`;

test('old schema v2 database migrates builtins to stable ids without touching user values', () => {
  const dbFile = tempDbFile();
  const dbModule = path.join(ROOT, 'electron', 'db.js');

  // Create schema, then downgrade user_version to 2 and put legacy defaults in.
  runDbScript(dbFile, `
    const Database = require(${JSON.stringify(require.resolve('better-sqlite3'))});
    const db = require(${JSON.stringify(dbModule)});
    db.pragma('user_version = 2');
    db.exec("DROP TABLE comments; CREATE TABLE comments (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, author TEXT DEFAULT 'Аноним', text TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE);");
    db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(1, 'tester', 'hash');
    db.prepare('INSERT INTO projects (id, user_id, name, description) VALUES (?, ?, ?, ?)').run('p1', 1, 'Мой проект', 'Пользовательское описание');
    db.prepare('INSERT INTO comments (project_id, author, text) VALUES (?, ?, ?)').run('p1', 'Аноним', 'Первый');
    db.prepare('INSERT INTO comments (project_id, author, text) VALUES (?, ?, ?)').run('p1', 'Иван', 'Второй');
    db.prepare('INSERT INTO versions (id, project_id, number, description) VALUES (?, ?, ?, ?)').run('v1', 'p1', '1.0.0', 'Начальная');
    db.prepare('INSERT INTO versions (id, project_id, number, description) VALUES (?, ?, ?, ?)').run('v2', 'p1', '2.0.0', 'Моя версия');
    db.prepare('INSERT INTO notes (id, project_id, title, text) VALUES (?, ?, ?, ?)').run('n1', 'p1', 'Заметка', 'Текст');
    console.log(JSON.stringify({ ok: true }));
  `);

  const migrated = runDbScript(dbFile, requireDb(dbModule) + `
    const version = db.pragma('user_version', { simple: true });
    const comments = db.prepare('SELECT author, text FROM comments ORDER BY id').all();
    const versions = db.prepare('SELECT id, description FROM versions ORDER BY id').all();
    const project = db.prepare('SELECT name, description FROM projects WHERE id = ?').get('p1');
    const note = db.prepare('SELECT title, text FROM notes WHERE id = ?').get('n1');
    console.log(JSON.stringify({ version, comments, versions, project, note }));
  `);

  assert.equal(migrated.version, 3);
  assert.deepEqual(migrated.comments, [
    { author: 'builtin:comment.authorAnonymous', text: 'Первый' },
    { author: 'Иван', text: 'Второй' }
  ]);
  assert.deepEqual(migrated.versions, [
    { id: 'v1', description: 'builtin:version.initial' },
    { id: 'v2', description: 'Моя версия' }
  ]);
  assert.deepEqual(migrated.project, { name: 'Мой проект', description: 'Пользовательское описание' });
  assert.deepEqual(migrated.note, { title: 'Заметка', text: 'Текст' });

  // Rerun must be idempotent and keep all data intact.
  const rerun = runDbScript(dbFile, requireDb(dbModule) + `
    const version = db.pragma('user_version', { simple: true });
    const counts = {
      comments: db.prepare('SELECT COUNT(*) AS n FROM comments').get().n,
      versions: db.prepare('SELECT COUNT(*) AS n FROM versions').get().n,
      projects: db.prepare('SELECT COUNT(*) AS n FROM projects').get().n,
      notes: db.prepare('SELECT COUNT(*) AS n FROM notes').get().n
    };
    const comments = db.prepare('SELECT author FROM comments ORDER BY id').all().map(r => r.author);
    const versions = db.prepare('SELECT description FROM versions ORDER BY id').all().map(r => r.description);
    console.log(JSON.stringify({ version, counts, comments, versions }));
  `);

  assert.equal(rerun.version, 3);
  assert.deepEqual(rerun.counts, { comments: 2, versions: 2, projects: 1, notes: 1 });
  assert.deepEqual(rerun.comments, ['builtin:comment.authorAnonymous', 'Иван']);
  assert.deepEqual(rerun.versions, ['builtin:version.initial', 'Моя версия']);
});

test('fresh database uses sentinel default for new comments', () => {
  const dbFile = tempDbFile();
  const dbModule = path.join(ROOT, 'electron', 'db.js');
  const result = runDbScript(dbFile, requireDb(dbModule) + `
    db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(1, 'u', 'h');
    db.prepare('INSERT INTO projects (id, user_id, name) VALUES (?, ?, ?)').run('p1', 1, 'P');
    db.prepare('INSERT INTO comments (project_id, text) VALUES (?, ?)').run('p1', 'hi');
    const version = db.pragma('user_version', { simple: true });
    const comment = db.prepare('SELECT author FROM comments').get();
    console.log(JSON.stringify({ version, author: comment.author }));
  `);
  assert.equal(result.version, 3);
  assert.equal(result.author, 'builtin:comment.authorAnonymous');
});

test('builtin ids map to locale catalogs and user values are never rewritten', () => {
  assert.equal(backend.translateBuiltin(backend.BUILTIN_IDS.COMMENT_AUTHOR_ANONYMOUS), 'Аноним');
  assert.equal(backend.translateBuiltin(backend.BUILTIN_IDS.VERSION_INITIAL), 'Начальная');
  assert.equal(backend.translateBuiltin(backend.BUILTIN_IDS.PLACE_HOME), 'Домашняя папка');
  assert.equal(backend.translateBuiltin('builtin:template.web.name'), 'Веб-приложение');
  assert.equal(backend.translateBuiltin('builtin:template.web.description'), 'Фронтенд + бэкенд');

  assert.equal(backend.builtinCatalogKey('builtin:comment.authorAnonymous'), 'builtins:comment.authorAnonymous');
  assert.equal(backend.builtinCatalogKey('builtin:place.home'), 'builtins:place.home');
  assert.equal(backend.builtinCatalogKey('Мой проект'), null);
  assert.equal(backend.translateBuiltin('Мой проект'), 'Мой проект');
  assert.equal(backend.translateBuiltin('builtin:missing.key', 'fallback'), 'fallback');

  const placeKeys = [
    'PLACE_HOME', 'PLACE_DESKTOP', 'PLACE_DOCUMENTS', 'PLACE_DOWNLOADS',
    'PLACE_PICTURES', 'PLACE_VIDEOS', 'PLACE_MUSIC',
    'PLACE_DESKTOP_ONEDRIVE', 'PLACE_DOCUMENTS_ONEDRIVE'
  ];
  for (const name of placeKeys) {
    const id = backend.BUILTIN_IDS[name];
    assert.equal(backend.has(backend.builtinCatalogKey(id)), true, id + ' missing in builtins catalog');
  }

  // Stored ids stay stable when the locale changes; labels are resolved at display time.
  backend.setLocale('en');
  assert.equal(backend.translateBuiltin(backend.BUILTIN_IDS.COMMENT_AUTHOR_ANONYMOUS), 'Anonymous');
  assert.equal(backend.translateBuiltin('Иван'), 'Иван');
  backend.setLocale('ru');
  assert.equal(backend.translateBuiltin(backend.BUILTIN_IDS.COMMENT_AUTHOR_ANONYMOUS), 'Аноним');
  backend.resetLocale();
});

test('legacy default migration helper only converts exact builtin defaults', () => {
  assert.equal(backend.migrateBuiltinValue('Аноним', 'comment.authorAnonymous'), 'builtin:comment.authorAnonymous');
  assert.equal(backend.migrateBuiltinValue('Начальная', 'version.initial'), 'builtin:version.initial');
  assert.equal(backend.migrateBuiltinValue('Иван', 'comment.authorAnonymous'), 'Иван');
  assert.equal(backend.migrateBuiltinValue('Аноним', 'version.initial'), 'Аноним');
  assert.equal(backend.migrateBuiltinValue('builtin:version.initial', 'version.initial'), 'builtin:version.initial');
});

test('client builtin mappings reference stable ids', () => {
  const config = fs.readFileSync(path.join(ROOT, 'client', 'js', 'config.js'), 'utf8');
  for (const id of ['builtin:template.web', 'builtin:template.mobile', 'builtin:template.design', 'builtin:template.research']) {
    assert.equal(config.includes("id: '" + id + "'"), true, 'missing template id ' + id);
  }
  const modal = fs.readFileSync(path.join(ROOT, 'client', 'js', 'components', 'modal-forms.js'), 'utf8');
  assert.equal(modal.includes('builtin:comment.authorAnonymous'), true);
  const picker = fs.readFileSync(path.join(ROOT, 'client', 'js', 'components', 'folder-picker.js'), 'utf8');
  assert.equal(picker.includes("builtin:place."), true);
  const detail = fs.readFileSync(path.join(ROOT, 'client', 'js', 'components', 'project-detail.js'), 'utf8');
  assert.equal(detail.includes("'builtins:'"), true);
});
