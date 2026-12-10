'use strict';

// Приводит релиз на GitHub в порядок после electron-builder.
//
// electron-builder с несколькими целями (nsis + portable) иногда создаёт
// ДВА релиза на один тег: в одном оказывается blockmap, во втором —
// установщик и latest.yml. GitHub в таком случае может отдавать как
// "latest" пустой релиз, и автообновление ломается.
//
// Скрипт оставляет один релиз (тот, где есть latest.yml), удаляет остальные
// и, если есть docs/releases/v<версия>.md, подставляет оттуда название
// и описание.
//
// Переменные окружения:
//   GH_TOKEN            — токен GitHub (в Actions это secrets.GITHUB_TOKEN)
//   GITHUB_REPOSITORY   — owner/repo (в Actions задаётся автоматически)
//   GITHUB_REF_NAME     — тег, например v1.1.0 (в Actions задаётся автоматически)

const fs = require('fs');
const path = require('path');

const API = 'https://api.github.com';

function log(msg) {
  console.log('[release-cleanup] ' + msg);
}

function getRepo() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const pkg = require(path.resolve(__dirname, '..', 'package.json'));
    const url = String((pkg.repository && pkg.repository.url) || '');
    const m = url.match(/github\.com[/:]([^/]+)\/([^/.]+)/i);
    if (m) return m[1] + '/' + m[2];
  } catch (e) {}
  return null;
}

function getTag() {
  const fromEnv = process.env.GITHUB_REF_NAME || process.env.RELEASE_TAG;
  if (fromEnv) return fromEnv;
  try {
    const pkg = require(path.resolve(__dirname, '..', 'package.json'));
    return 'v' + pkg.version;
  } catch (e) {
    return null;
  }
}

async function api(token, method, url, body) {
  const res = await fetch(url, {
    method,
    headers: Object.assign({
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'nex-hub-release-cleanup',
      'X-GitHub-Api-Version': '2022-11-28'
    }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text().catch(function() { return ''; });
    throw new Error(method + ' ' + url + ' -> ' + res.status + ' ' + text.slice(0, 300));
  }
  if (res.status === 204) return null;
  return res.json().catch(function() { return null; });
}

function hasUpdateFile(release) {
  return (release.assets || []).some(function(a) {
    return /\.(yml|yaml)$/i.test(a.name);
  });
}

function pickKeeper(releases) {
  const withUpdateFile = releases.filter(hasUpdateFile);
  const pool = withUpdateFile.length ? withUpdateFile : releases.slice();
  pool.sort(function(a, b) {
    const byAssets = (b.assets || []).length - (a.assets || []).length;
    if (byAssets !== 0) return byAssets;
    return b.id - a.id;
  });
  return pool[0];
}

function notesPath(tag) {
  const version = String(tag || '').replace(/^v/, '');
  return path.resolve(__dirname, '..', 'docs', 'releases', 'v' + version + '.md');
}

async function main() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const repo = getRepo();
  const tag = getTag();

  if (!token) {
    log('нет GH_TOKEN — пропускаю.');
    return;
  }
  if (!repo || !tag) {
    log('не удалось определить репозиторий или тег — пропускаю.');
    return;
  }

  log('репозиторий ' + repo + ', тег ' + tag);

  const releases = (await api(token, 'GET', API + '/repos/' + repo + '/releases?per_page=100')) || [];
  const sameTag = releases.filter(function(r) { return r.tag_name === tag; });

  if (sameTag.length === 0) {
    log('релиз с тегом ' + tag + ' не найден — нечего чистить.');
    return;
  }

  let keeper = sameTag[0];
  if (sameTag.length > 1) {
    keeper = pickKeeper(sameTag);
    log('найдено релизов с тегом ' + sameTag.length + ', оставляю id=' + keeper.id);
    for (const r of sameTag) {
      if (r.id === keeper.id) continue;
      log('удаляю дубликат id=' + r.id + ' (файлы: ' +
        (r.assets || []).map(function(a) { return a.name; }).join(', ') + ')');
      await api(token, 'DELETE', API + '/repos/' + repo + '/releases/' + r.id);
    }
  } else {
    log('дубликатов нет.');
  }

  const file = notesPath(tag);
  if (fs.existsSync(file)) {
    const body = fs.readFileSync(file, 'utf8');
    const name = 'NeX Hub ' + String(tag).replace(/^v/, '');
    await api(token, 'PATCH', API + '/repos/' + repo + '/releases/' + keeper.id, { name: name, body: body });
    log('описание релиза взято из docs/releases/' + path.basename(file));
  } else {
    log('файл с описанием не найден: ' + path.relative(process.cwd(), file));
  }

  const final = await api(token, 'GET', API + '/repos/' + repo + '/releases/' + keeper.id);
  if (final) {
    log('готово: ' + final.tag_name + ' -> ' +
      (final.assets || []).map(function(a) { return a.name; }).join(', '));
  }
}

main().catch(function(err) {
  console.error('[release-cleanup] ошибка:', err.message);
  process.exitCode = 1;
});
