const { protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const { ensureThumbnail } = require('./lib/thumbnails');

// Типы файлов клиента. Всё, что не перечислено, отдаётся через net.fetch —
// Electron сам определит MIME и обработает range-запросы.
const CLIENT_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function register(paths, electronDir) {
  const clientDir = path.join(electronDir, '..', 'client');

  // Клиентские файлы не меняются в течение жизни процесса: держим их в памяти,
  // а актуальность сверяем по mtime+size, чтобы правки в dev подхватывались
  // без перезапуска приложения.
  const clientCache = new Map();

  function isInside(base, target) {
    const rel = path.relative(base, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  }

  async function getStat(target) {
    try {
      return await fs.promises.stat(target);
    } catch (e) {
      return null;
    }
  }

  async function readClientFile(target) {
    const stat = await getStat(target);
    if (!stat || !stat.isFile()) return null;

    const key = stat.mtimeMs + ':' + stat.size;
    const cached = clientCache.get(target);
    if (cached && cached.key === key) {
      return { body: cached.body, stat: stat };
    }

    let body;
    try {
      body = await fs.promises.readFile(target);
    } catch (e) {
      return null;
    }

    clientCache.set(target, { key: key, body: body });
    return { body: body, stat: stat };
  }

  function etagFor(stat) {
    return 'W/"' + stat.mtimeMs + '-' + stat.size + '"';
  }

  protocol.handle('app', async (request) => {
    let pathname;
    try {
      const u = new URL(request.url);
      pathname = decodeURIComponent(u.pathname || '/');
    } catch (e) {
      return new Response('Bad Request', { status: 400 });
    }

    let abs;

    if (pathname.startsWith('/uploads/')) {
      abs = path.join(paths.uploadsDir, pathname.slice('/uploads/'.length));
      if (!isInside(paths.uploadsDir, abs)) {
        return new Response('Forbidden', { status: 403 });
      }

      let stat = await getStat(abs);

      if (pathname.startsWith('/uploads/photos/')) {
        const base = path.basename(abs);
        if (base.startsWith('thumb_') && base.endsWith('.jpg') && (!stat || !stat.isFile())) {
          const original = base.slice('thumb_'.length, -'.jpg'.length);
          const photosDir = path.join(paths.uploadsDir, 'photos');
          const generated = ensureThumbnail(photosDir, original);
          if (generated) {
            abs = path.join(photosDir, generated);
            stat = await getStat(abs);
          }
        }
      }

      if (!stat || stat.isDirectory()) {
        return new Response('Not Found', { status: 404 });
      }

      const res = await net.fetch(pathToFileURL(abs).toString());
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }

    abs = path.join(clientDir, pathname === '/' ? 'index.html' : pathname.slice(1));
    let file = isInside(clientDir, abs) ? await readClientFile(abs) : null;
    if (!file) {
      abs = path.join(clientDir, 'index.html');
      file = await readClientFile(abs);
    }

    if (!file) {
      return new Response('Not Found', { status: 404 });
    }

    const etag = etagFor(file.stat);
    const ifNoneMatch = request.headers.get('if-none-match');
    if (ifNoneMatch && ifNoneMatch.split(',').map(function(v) { return v.trim(); }).includes(etag)) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }

    const mime = CLIENT_MIME[path.extname(abs).toLowerCase()];
    if (!mime) {
      const res = await net.fetch(pathToFileURL(abs).toString());
      const headers = new Headers(res.headers);
      headers.set('Cache-Control', 'no-cache');
      headers.set('ETag', etag);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers: headers });
    }

    const headers = {
      'Content-Type': mime,
      'Content-Length': String(file.body.length),
      'Cache-Control': 'no-cache',
      'ETag': etag
    };

    return new Response(request.method === 'HEAD' ? null : file.body, {
      status: 200,
      headers: headers
    });
  });
}

module.exports = { register };
