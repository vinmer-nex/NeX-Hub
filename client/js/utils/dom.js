import { getI18n } from '../i18n/runtime.mjs';
import { createLocaleFormatHelpers } from './locale-format.mjs';

export function $(selector, parent) {
  parent = parent || document;
  return parent.querySelector(selector);
}

export function $$(selector, parent) {
  parent = parent || document;
  return Array.from(parent.querySelectorAll(selector));
}

export function create(tag, attrs, children) {
  attrs = attrs || {};
  children = children || [];
  var el = document.createElement(tag);
  Object.keys(attrs).forEach(function(k) {
    var v = attrs[k];
    if (k === 'className') el.className = v;
    else if (k === 'innerHTML') el.innerHTML = v;
    else if (k === 'textContent') el.textContent = v;
    else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v);
  });
  children.forEach(function(c) {
    if (typeof c === 'string') el.appendChild(document.createTextNode(c));
    else el.appendChild(c);
  });
  return el;
}

export function svgIcon(name, size) {
  size = size || '';
  return '<svg class="icon-svg ' + size + '"><use href="#icon-' + name + '"/></svg>';
}

export function escapeHTML(s) {
  if (!s) return '';
  var div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

// Аватар проекта: логотип, либо первая буква названия на плоской цветной плитке
const AVATAR_GRADIENTS = [
  ['#8a6248', '#a97a58'],
  ['#7c6a3f', '#9a8654'],
  ['#5d6f7a', '#7a8d99'],
  ['#5f7a63', '#7d9a80'],
  ['#5f7a72', '#7d9a92'],
  ['#77667f', '#95839c'],
  ['#8c5f5a', '#a97d76']
];

function avatarGradient(key) {
  const s = String(key == null ? '' : key);
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length];
}

export function projectAvatar(proj) {
  proj = proj || {};
  if (proj.logo) {
    return '<img src="' + escapeHTML(proj.logo) + '" alt="" loading="lazy">';
  }
  var name = (proj.name || '').trim();
  var initial = name ? name.charAt(0).toUpperCase() : '?';
  var pair = avatarGradient(proj.id != null ? proj.id : name);
  var bg = pair[0];
  return '<span class="avatar-initial" style="background:' + bg + '">' + escapeHTML(initial) + '</span>';
}

// Аватар пользователя: загруженное изображение либо первая буква имени
export function userAvatar(user, opts) {
  opts = opts || {};
  var name = String((user && user.username) || '').trim();
  var initial = name ? name.charAt(0).toUpperCase() : '?';
  var cls = 'avatar' + (opts.className ? ' ' + opts.className : '');
  var style = opts.style ? ' style="' + opts.style + '"' : '';
  if (user && user.avatar) {
    return '<img class="' + cls + '" src="' + escapeHTML(user.avatar) + '" alt=""' + style + '>';
  }
  return '<span class="' + cls + '"' + style + '>' + escapeHTML(initial) + '</span>';
}

const localeFormat = createLocaleFormatHelpers(getI18n);

// Legacy helpers keep their signatures; formatting follows the active locale.
// The optional `now` argument is read by the date helpers for deterministic
// tests and does not change existing callers.
export const formatDate = localeFormat.formatDate;
export const formatDateShort = localeFormat.formatDateShort;
export const formatRelativeTime = localeFormat.formatRelativeTime;
export const formatDateAbsolute = localeFormat.formatDateAbsolute;
export const formatDateFull = localeFormat.formatDateFull;
export const formatFileSize = localeFormat.formatFileSize;

export function showToast(msg, error) {
  var root = document.getElementById('toast-root');
  if (!root) return;
  var toast = create('div', {
    className: 'toast' + (error ? ' error' : ''),
    textContent: msg
  });
  root.appendChild(toast);

  requestAnimationFrame(function() {
    toast.style.transform = 'translateY(0)';
    toast.style.opacity = '1';
  });

  setTimeout(function() {
    toast.style.transform = 'translateY(8px)';
    toast.style.opacity = '0';
    setTimeout(function() { toast.remove(); }, 300);
  }, 2500);
}