// Иконки файлов по расширению.
// Используем существующие symbol'ы из icons.js, меняя только цвет через класс группы.

const GROUP_BY_EXT = {
  // Код
  js: 'code', mjs: 'code', cjs: 'code', jsx: 'code', ts: 'code', tsx: 'code',
  py: 'code', pyw: 'code', rb: 'code', php: 'code', java: 'code', kt: 'code', kts: 'code',
  c: 'code', h: 'code', cc: 'code', cpp: 'code', cxx: 'code', hpp: 'code', cs: 'code',
  go: 'code', rs: 'code', swift: 'code', dart: 'code', lua: 'code', pl: 'code', r: 'code',
  m: 'code', scala: 'code', groovy: 'code', gradle: 'code', pas: 'code', clj: 'code',
  ex: 'code', exs: 'code', erl: 'code', hs: 'code', ml: 'code', nim: 'code', zig: 'code',
  sol: 'code', vue: 'code', svelte: 'code', astro: 'code', coffee: 'code',

  // Разметка
  html: 'markup', htm: 'markup', xhtml: 'markup', xml: 'markup', svg: 'markup',

  // Стили
  css: 'style', scss: 'style', sass: 'style', less: 'style', styl: 'style',

  // Данные и конфиги
  json: 'data', jsonc: 'data', json5: 'data',
  yaml: 'config', yml: 'config', toml: 'config', ini: 'config', cfg: 'config',
  conf: 'config', env: 'config', properties: 'config',

  // Документы
  md: 'doc', markdown: 'doc', rst: 'doc', txt: 'doc', log: 'doc',
  pdf: 'doc', doc: 'doc', docx: 'doc', rtf: 'doc', srt: 'doc', vtt: 'doc',

  // Изображения
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  bmp: 'image', ico: 'image', avif: 'image', tiff: 'image', tif: 'image',

  // Медиа
  mp4: 'media', webm: 'media', mov: 'media', avi: 'media', mkv: 'media',
  mp3: 'media', wav: 'media', ogg: 'media', flac: 'media', m4a: 'media',

  // Архивы
  zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive',
  gz: 'archive', bz2: 'archive', xz: 'archive',

  // Базы данных
  sql: 'db', db: 'db', sqlite: 'db', sqlite3: 'db',

  // Скрипты оболочки
  sh: 'terminal', bash: 'terminal', zsh: 'terminal', bat: 'terminal',
  cmd: 'terminal', ps1: 'terminal'
};

const ICON_BY_GROUP = {
  code: 'code',
  markup: 'globe',
  style: 'palette',
  data: 'database',
  config: 'settings',
  doc: 'document',
  image: 'image',
  media: 'play',
  archive: 'archive',
  db: 'database',
  terminal: 'terminal',
  file: 'file'
};

export function fileExt(nameOrExt) {
  const value = String(nameOrExt || '');
  if (!value) return '';
  if (value.indexOf('.') === -1) return value.toLowerCase();
  const match = value.match(/\.([a-z0-9]+)$/i);
  return match ? match[1].toLowerCase() : '';
}

export function fileTypeGroup(nameOrExt) {
  return GROUP_BY_EXT[fileExt(nameOrExt)] || 'file';
}

// Возвращает svg-иконку с классом типа файла: <svg class="icon-svg sm ft-code">…
export function fileIcon(nameOrExt, size) {
  const group = fileTypeGroup(nameOrExt);
  const icon = ICON_BY_GROUP[group] || 'file';
  return '<svg class="icon-svg ' + (size || '') + ' ft-' + group + '">' +
    '<use href="#icon-' + icon + '"/></svg>';
}
