// Общая логика ссылок: поиск в тексте, приведение href и открытие
// через браузер, выбранный в настройках приложения.

// http(s)://, www., localhost:PORT и 127.0.0.1:PORT.
export const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'`]+|(?:localhost|127\.0\.0\.1)(?::\d+)(?:[/?#][^\s<>"'`]*)?/gi;

// Отделяет знаки препинания и закрывающие скобки, которые не относятся к ссылке.
export function trimLink(raw) {
  let url = String(raw || '');
  let trailing = '';

  while (url.length) {
    const last = url.charAt(url.length - 1);

    if ('.,;:!?'.indexOf(last) !== -1) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }

    if (last === ')' && (url.match(/\)/g) || []).length > (url.match(/\(/g) || []).length) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }

    if (last === ']' && (url.match(/\]/g) || []).length > (url.match(/\[/g) || []).length) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }

    if (last === '}' && (url.match(/\}/g) || []).length > (url.match(/\{/g) || []).length) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }

    break;
  }

  return { url: url, trailing: trailing };
}

export function normalizeHref(url) {
  const value = String(url || '');
  if (/^www\./i.test(value)) return 'https://' + value;
  if (/^(localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(value)) return 'http://' + value;
  return value;
}

// Превращает ссылки в уже экранированном тексте в кликабельные <a>.
export function linkifyHTML(html) {
  const value = String(html == null ? '' : html);
  if (!value) return '';

  let result = '';
  let lastIndex = 0;
  URL_PATTERN.lastIndex = 0;

  let match;
  while ((match = URL_PATTERN.exec(value)) !== null) {
    const raw = match[0];
    const trimmed = trimLink(raw);

    if (!trimmed.url) continue;

    result += value.slice(lastIndex, match.index);
    result += '<a href="' + normalizeHref(trimmed.url) + '" target="_blank" rel="noopener noreferrer">' +
      trimmed.url + '</a>';
    result += trimmed.trailing;

    lastIndex = match.index + raw.length;
  }

  if (!lastIndex) return value;
  return result + value.slice(lastIndex);
}

// Открывает http(s)-ссылку там, где выбрано в настройках.
// В Electron — через мини-браузер, системный браузер или установленный браузер.
export function openExternalLink(url) {
  const value = String(url || '').trim();
  if (!value) return Promise.resolve(false);

  if (window.nexhub && typeof window.nexhub.openLink === 'function') {
    return Promise.resolve(window.nexhub.openLink(value));
  }

  window.open(value, '_blank', 'noopener');
  return Promise.resolve(true);
}
